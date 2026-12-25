// duty-us.mjs — 美国进口关税分层：基础税率 + 301 清单附加 + 对华 12.5% 附加。
//
// 职责：关税分三层、每层写清出处，缺税号返回 null 而不是 0。
// 默认值 0 等于"没算"，文案里报"关税 30%–60% 没查实"也是因为没走源头。
//
// 已核实的几条（2026-11-26）：
//   6307.90.98（布艺收纳篮等编结/织物制品）：基础 7%（CBP 裁定 N226604 把带绳提手的布艺收纳篮归 6307.90）
//     + 301 List 4A 7.5%（9903.88.15）+ 对华 12.5%（91 FR 47318，2026-07-24 起）= 27%
//   4202.92.xx（包袋类，若误归类）：基础 17.6% + 301 List 3 25%（9903.88.03）+ 对华 12.5% = 55.1%
//   两项各 10% 的 IEEPA "紧急关税" 2026-02-20 被最高法院判无效，不计入。
//   9506.91.00（通用体育锻炼器材：弹力带、健身器材等，统计位 .30 "Other"）：基础 4.6%
//     + 301 List 4A 7.5%（9903.88.15）+ 对华 12.5% = 24.6%
//     核实日期 2026-12-02：基础税率查 https://hts.usitc.gov/reststop/search?keyword=9506.91.00（general 4.6%）；
//     301 归属查 USITC《China Tariffs》（Last Updated July 28, 2026）第 9506.91.00 行 → 9903.88.15；
//     https://hts.usitc.gov/reststop/search?keyword=9903.88.15（"the duty provided in the applicable subheading + 7.5%"）。
//
// 重要边界：
//   - 归类是判断题，不是查表题。本模块只给"候选税号 + 已核实税率"，不替用户定归类；
//   - 表里没有的税号返回 null + missing，绝不按 0 算；
//   - 301 清单归属以美国国际贸易委员会《中国关税清单》为准；本模块内置的映射要随清单更新。
import {HTS_BASE_RATES, SECTION_301, CHINA_SURCHARGES, HTS_CANDIDATES} from './duty-us.data.mjs';
import {toDate} from './date-parse.mjs';
export {HTS_BASE_RATES, SECTION_301, CHINA_SURCHARGES, HTS_CANDIDATES} from './duty-us.data.mjs';
const round2 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

export const DUTY_VERSION = '2026.12-2';
/** 本文件快照的最近核实日期（freshness.mjs 月度复核用）。基础税率与 301 归属每次算账会由 duty-live.mjs 联网重核；对华附加那一层只能靠人工复核 */
export const DUTY_AS_OF = '2026-12-21';

export const DUTY_SOURCES = {
  hts: {
    url: 'https://hts.usitc.gov/reststop/search?keyword=<税号>',
    note: '美国协调关税表（HTSUS）官方查询，看 general 列',
  },
  chinaTariffs: {
    url: 'https://hts.usitc.gov/reststop/file?release=currentRelease&filename=China%20Tariffs',
    note: 'USITC《中国关税清单》，按 8 位税号查 301 清单归属（PDF，pdftotext -layout 后搜税号）',
  },
  forcedLabor: {
    ref: '91 FR 47318',
    effectiveFrom: '2026-07-24',
    note: '对华 12.5% 关税（Section 301 强迫劳动相关），适用于中国原产商品',
  },
  ieepa: {
    note: '两项各 10% 的 IEEPA 紧急关税已于 2026-02-20 被最高法院判无效，不计入',
  },
  rulingN226604: {
    ref: 'CBP N226604（2012）',
    note: '带绳提手的布艺收纳篮归 6307.90，作为布艺收纳用品的归类参照',
  },
};

export function normalizeHts(hts) {
  return String(hts ?? '').replace(/[^0-9]/g, '');
}

/** 按名称给归类候选（不是结论） */
export function suggestHtsFor({title = '', category = ''} = {}) {
  const text = `${title} ${category}`;
  const hits = HTS_CANDIDATES.filter((c) => c.match.test(text)).map((c) => ({...c, match: undefined}));
  // 2026-12-18 审计修 F-016：餐厨具但材质没写清时必须提示（木质 4419.90.91 ≈23.2% vs 陶瓷 6911.10.80 40.8%，差 17.6 个点）
  // 2026-12-18 复核修：排除词不能只看固定词序（"Silicone Dish Mat" 曾漏过）；垫/架/清洁类按组合词排除
  const nonTableware =
    /(drying|dish)[\s-]*(mat|rack)/i.test(text) ||
    /dish\s*(soap|towel|cloth|brush|sponge|drainer)/i.test(text) ||
    /silicone\s+mat/i.test(text) ||
    /(餐垫|沥水|收纳架|置物架)/i.test(text);
  const tableware =
    /(tableware|kitchenware|coaster|tray|cutting board|chopping board|dish|bowl|plate|餐具|杯垫|托盘|砧板|菜板|盘|碗)/i.test(
      text,
    ) && !nonTableware;
  const hasWood = /(wood|wooden|timber|实木|木质|木制|木)/i.test(text);
  const hasCeramic = /(ceramic|porcelain|stoneware|陶瓷|瓷)/i.test(text);
  const materialUnknown = tableware && !hasWood && !hasCeramic;
  const base = hits.length
    ? '候选税号只按名称匹配，不是归类结论；下单前用 HTSUS + 报关行确认'
    : '名称没匹配到候选税号，需人工归类';
  return {
    candidates: hits,
    note: materialUnknown
      ? `${base}；餐具/杯垫类但材质未确认：木质 4419.90.91（约 23.2%）与陶瓷 6911.10.80（40.8%）税差大，先向供应商确认材质，不要直接套陶瓷`
      : base,
  };
}

/**
 * 关税分层计算。
 * @param {object} p
 * @param {string} p.hts 税号（8/10 位，点或空格可有可无）
 * @param {string} [p.origin='CN'] 原产国
 * @param {string|Date} [p.date] 进口/下单日（决定附加税是否生效）
 * @param {number} [p.baseRatePct] 覆盖基础税率（报关行给了确定值）
 * @param {boolean} [p.includeChinaSurcharges=true]
 * @param {object} [p.live] 联网核实结果（duty-live.mjs 的 liveDutyFor）：{checkedAt, base:{ratePct,htsno,url}, section301:{authority,ratePct,url}|null}
 *   有就用最新的（标"联网核实 + 日期"）；没有或没查到就用本文件的快照（标来源与核实状态）。对华附加那一层没有结构化来源，始终用快照。
 * @param {number|null} [p.unitValueUsd] 单件报关货值（美元）；只用来把“3¢/件”这种从量税折成等额从价。不给就无法算复合税，不能漏掉从量部分只算百分比。
 * @returns {{ok:boolean, hts:string|null, origin:string, totalPct:number|null, layers:Array, missing:string[], warnings:string[], source:object}}
 */
export function dutyLayersUS({
  hts,
  origin = 'CN',
  date = null,
  baseRatePct = null,
  includeChinaSurcharges = true,
  live = null,
  unitValueUsd = null,
} = {}) {
  const norm = normalizeHts(hts);
  const warnings = [];
  const missing = [];
  const layers = [];
  if (!norm) {
    return {
      ok: false,
      hts: null,
      origin,
      totalPct: null,
      layers: [],
      missing: ['hts'],
      warnings: ['没给税号：关税按"未计"处理，不能当 0%'],
      source: DUTY_SOURCES,
    };
  }

  const baseKey = Object.keys(HTS_BASE_RATES)
    .map((k) => ({k, digits: normalizeHts(k)}))
    .filter(({digits}) => norm.startsWith(digits) || digits.startsWith(norm))
    .sort((a, b) => b.digits.length - a.digits.length)[0];
  // 注意：Number(null)=0，这里必须先判空；否则"没给基础税率"会被当成"报关行说 0%"。
  const hasExplicitBase = baseRatePct !== null && baseRatePct !== undefined && baseRatePct !== '';
  const explicitBase = hasExplicitBase ? Number(baseRatePct) : null;
  const liveBase = live?.base && Number.isFinite(Number(live.base.ratePct)) ? live.base : null;
  const unitValue = Number(unitValueUsd);
  if (Number.isFinite(explicitBase) && explicitBase >= 0) {
    layers.push({
      kind: 'MFN',
      label: '基础税率（调用方给定）',
      ratePct: round2(explicitBase),
      source: '调用方/报关行',
      verified: true,
    });
  } else if (liveBase) {
    layers.push({
      kind: 'MFN',
      label: `基础税率（HTS ${liveBase.htsno ?? hts}，${live.checkedAt} 联网核实）`,
      ratePct: round2(Number(liveBase.ratePct)),
      source: liveBase.url,
      verified: true,
      live: true,
      ...(Number(liveBase.specificUsdPerUnit) > 0 ? {specificUsdPerUnit: Number(liveBase.specificUsdPerUnit)} : {}),
    });
  } else if (baseKey) {
    const r = HTS_BASE_RATES[baseKey.k];
    layers.push({
      kind: 'MFN',
      label: `基础税率（HTS ${baseKey.k}）`,
      ratePct: r.ratePct,
      source: r.source,
      verified: r.verified,
      ...(Number(r.specificUsdPerUnit) > 0 ? {specificUsdPerUnit: Number(r.specificUsdPerUnit)} : {}),
    });
    if (live) warnings.push(`基础税率没联网核实成（${live.baseError ?? '原因未记录'}），用的是本地快照`);
  } else {
    missing.push('hts-base-rate');
    warnings.push(
      live
        ? `税号 ${hts} 不在已核实表里，联网也没查到（${live.baseError ?? '原因未记录'}）：基础税率未知，不能用 0 代替`
        : `税号 ${hts} 不在已核实表里：基础税率未知，不能用 0 代替`,
    );
  }
  const baseLayer = layers.find((l) => l.kind === 'MFN');
  const specific = Number(baseLayer?.specificUsdPerUnit);
  if (Number.isFinite(specific) && specific > 0) {
    if (Number.isFinite(unitValue) && unitValue > 0) {
      const specificPct = round2((specific / unitValue) * 100);
      layers.push({
        kind: 'specific-duty',
        label: `从量税（$${specific}/件，按货值 $${unitValue} 折合 ${specificPct}%）`,
        ratePct: specificPct,
        specificUsdPerUnit: specific,
        source: baseLayer.source,
        verified: baseLayer.verified,
        ...(baseLayer.live ? {live: true} : {}),
      });
    } else {
      missing.push('hts-specific-duty');
      warnings.push(`HTS ${hts} 含从量税 $${specific}/件：没给单件货值，折不成百分比，不能只算从价部分`);
    }
  }

  if (String(origin).toUpperCase() === 'CN') {
    const live301 = live?.section301 ?? null;
    const hit301 = SECTION_301.find((r) => norm.startsWith(r.htsPrefix));
    if (live301 && live301.authority) {
      layers.push({
        kind: '301',
        label: `301 关税（${live301.authority}，${live.checkedAt} 联网核实）`,
        ratePct: Number(live301.ratePct),
        source: live301.url,
        authority: live301.authority,
        verified: true,
        live: true,
      });
    } else if (live301 && live301.authority === null) {
      // 官方清单里没有这个税号：这是"确认没有"，不是"没查到"
      if (hit301)
        warnings.push(
          `本地快照记着 ${hit301.list} ${hit301.ratePct}%，但 USITC《China Tariffs》（${live.checkedAt} 抓取）里已没有 ${dotsOf(norm)}：按无 301 附加算，快照过期了，去 duty-us.mjs 更新`,
        );
      warnings.push(`USITC《China Tariffs》（${live.checkedAt} 抓取）里没有 ${dotsOf(norm)}：按无 301 附加算`);
    } else {
      if (hit301) {
        layers.push({
          kind: '301',
          label: `301 关税（${hit301.list}）`,
          ratePct: hit301.ratePct,
          source: hit301.source,
          authority: hit301.authority,
          verified: hit301.verified,
        });
      } else if (includeChinaSurcharges) {
        warnings.push('该税号没匹配到 301 清单：可能不在清单内，也可能清单已更新，需用 USITC 中国关税清单复核');
      }
      if (live) warnings.push(`301 归属没联网核实成（${live.section301Error ?? '原因未记录'}），用的是本地快照`);
    }
    if (includeChinaSurcharges) {
      const d = toDate(date ?? new Date());
      for (const s of CHINA_SURCHARGES) {
        if (d >= new Date(`${s.effectiveFrom}T00:00:00Z`)) {
          layers.push({
            kind: 'china-surcharge',
            label: `对华附加（${s.effectiveFrom} 起）`,
            ratePct: s.ratePct,
            source: s.source,
            verified: s.verified,
          });
        }
      }
    }
  } else {
    warnings.push(`原产国 ${origin}：301 与对华附加不适用（本模块只内置中国原产规则）`);
  }

  // 基础税率缺失时 totalPct=null；把已知层（301/对华附加）单列 knownPct，供算账按下限计，不把缺失当 0
  const knownPct = layers.length ? round2(layers.reduce((s, l) => s + (Number(l.ratePct) || 0), 0)) : null;
  const ok = !missing.includes('hts-base-rate') && !missing.includes('hts-specific-duty');
  const totalPct = ok ? knownPct : null;
  return {
    ok,
    hts: String(hts),
    origin: String(origin).toUpperCase(),
    totalPct,
    knownPct,
    layers,
    missing,
    warnings,
    source: DUTY_SOURCES,
    live: live ? {checkedAt: live.checkedAt ?? null, sources: live.sources ?? [], ok: live.ok === true} : null,
    note: '关税是分层相加，不是相乘；归类以报关行为准，最终税率以清关单据为准',
  };
}

/** 8 位数字 → 带点写法（写提示用） */
const dotsOf = (d) => `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6, 8)}`;

/** 从 1688 采购价算单件关税额（人民币），缺税号返回 null */
export function dutyAmountCny({unitPriceCny, duty}) {
  const p = Number(unitPriceCny);
  if (!Number.isFinite(p) || p <= 0 || duty?.totalPct === null || duty?.totalPct === undefined) return null;
  return Math.round(p * (duty.totalPct / 100) * 10000) / 10000;
}
