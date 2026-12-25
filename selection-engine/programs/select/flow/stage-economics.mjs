// 从 flow.mjs 拆出的子模块（F-008 文件规模治理）：stage-economics.mjs
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {BudgetExceeded, stats as budgetStats} from '../../../platforms/core/budget.mjs';
import {runBatch} from '../../../analyzers/supply-batch.mjs';
import {styleTrend} from '../../../economics/sales-caliber.mjs';
import {liveDutyFor, resolveHtsForProduct} from '../../../economics/duty-live.mjs';
import {adGate, round} from '../rules.mjs';
import {applyTemuSupplyAccount} from '../../../economics/temu-supply-account.mjs';
import {readJson, writeJson} from '../../shared.mjs';
import {assumedReturnRateFor} from '../../../knowledge/return-rate-benchmarks.mjs';
import {numOrNull} from './capital.mjs';

/**
 * 初筛补重量的判定层（2026-12-09 用户定调：运费占售价和重量两条都看）：把详情里的重量/履约费写回 pick 行，再重判。
 * 降待核的三条（取并集，任何一条踩到都降）：
 *   ① 履约费占售价超过 feeShareMax（默认 25%）：行业口径 15–25% 健康、25% 是警戒线（2026-12-09 核实）；
 *   ② 单件超过 weightKgMax（默认 2kg）：头程、仓储、退货都比轻货贵，运费占比低也一样扛不住；
 *   ③ 重量轻得像解析错（<0.05kg）：按没采到处理。
 * 两条硬线可调：--weight-topup-fee-share / --weight-topup-weight-max。
 * 单独拆出来是为了能离线测——runFlow 太重，判定层不该只能靠真跑验证。
 * @param {object[]} targets pick 行（带 row / verdict / pending）
 * @param {Map<string, object>} found stageDetails 返回的详情
 * @param {{feeShareMax?: number, weightKgMax?: number}} [opts]
 * @returns {{filled:number, downgraded:number}}
 */
export function applyWeightTopup(targets = [], found = new Map(), {feeShareMax = 0.25, weightKgMax = 2} = {}) {
  let filled = 0;
  let downgraded = 0;
  for (const x of targets ?? []) {
    if (!x?.row) continue;
    const id = String(x.row.id ?? '');
    const d = found && typeof found.get === 'function' ? found.get(id) : null;
    if (!d || d.missing) continue;
    if (d.weightKg !== null && d.weightKg !== undefined) {
      x.row.weightKg = d.weightKg;
      filled += 1;
    }
    if (d.fulfillmentFee !== null && d.fulfillmentFee !== undefined) x.row.fulfillmentFee = d.fulfillmentFee;
    const w = Number(x.row.weightKg);
    const price = Number(x.row.priceUsd ?? x.row.price);
    const fee = Number(x.row.fulfillmentFee);
    const share = Number.isFinite(price) && price > 0 && Number.isFinite(fee) && fee > 0 ? fee / price : null;
    const why =
      Number.isFinite(w) && w > 0 && w < 0.05
        ? `重量 ${Math.round(w * 1000) / 1000}kg 明显偏轻（像解析错），按没采到处理（补查详情后才拿到重量）`
        : share !== null && share > feeShareMax
          ? `履约费 $${Math.round(fee * 100) / 100} 占售价 $${Math.round(price * 100) / 100} 的 ${Math.round(share * 100)}%，超 ${Math.round(feeShareMax * 100)}%（补查详情后才发现）`
          : Number.isFinite(w) && w > weightKgMax
            ? `单件 ${Math.round(w * 10) / 10}kg，超 ${weightKgMax}kg：头程、仓储、退货都比轻货贵（补查详情后才拿到重量）`
            : null;
    if (why) {
      x.verdict = '待核';
      x.pending = [...(x.pending ?? []), why];
      downgraded += 1;
    }
  }
  return {filled, downgraded};
}

/** 深挖·算账：逐品走 1688 报价 → 单件经济。缓存键把所有会影响结果的参数都带上（2026-11-26 修：旧键不含采购量/报价数/退货率） */
export async function stageEconomics(
  adapter,
  picks,
  marketRec,
  keywordRec,
  {
    qty,
    maxOffers,
    maxCalls,
    hts = null,
    origin = 'CN',
    returnRate = null,
    returnBenchmark = true,
    assumeFulfillmentUsd = null,
    assumeAdShare = null,
    useLocal = false,
    log = null,
    dutyWeb = null,
    temuSupply = null,
    temuSemi = false,
    temuCommissionPct = null,
  },
) {
  const ids = picks.map((x) => x.row.id);
  // 税号（2026-12-02，与深挖档案同一套）：没给 --hts 就自动联网查美国海关官网完整税表（本地模型定 4 位品目 → 拉官表 → 挑 8 位）；
  // 离线 / 没开本地模型时退回本地快捷表。查到的都是候选，归类以报关行为准。
  const dutyCacheDir = join(adapter.cacheRoot, 'duty');
  const resolvedHts = [];
  for (const x of picks) {
    resolvedHts.push(
      // Temu 全托管走供货价账（跨境段归平台，卖家不出进口关税）：不查税号、不查税率
      temuSupply
        ? {hts: null, basis: 'given', note: ''}
        : await resolveHtsForProduct({
            hts,
            title: String(x.row.title ?? ''),
            category: marketRec?.name ?? '',
            keyword: keywordRec?.name ?? keywordRec?.keyword ?? '',
            cacheDir: dutyCacheDir,
            useLocal,
            ...(dutyWeb ?? {}),
            log,
          }),
    );
  }
  const autoHts = resolvedHts.map((r) => (r.basis === 'given' ? null : r.hts));
  // 税号定了就联网核实当前税率（2026-12-02）：官方税表公开接口、不花积分；同一个税号一轮只查一次（缓存 7 天）
  const htsInUse = [...new Set(resolvedHts.map((r) => r.hts).filter(Boolean))];
  const liveByHts = new Map();
  for (const code of htsInUse) {
    liveByHts.set(code, await liveDutyFor({hts: code, origin, cacheDir: dutyCacheDir, ...(dutyWeb ?? {}), log}));
  }
  const dutyOf = (i) => {
    const code = resolvedHts[i]?.hts ?? null;
    return code ? {hts: code, origin, live: liveByHts.get(code) ?? null} : null;
  };
  // 退货率（2026-12-08）：卖家给的（--return-rate）> 平台实测（类目记录里的）> 行业基准假设。
  // 沃尔玛 / TikTok / Shopee / Temu 的接口不回退货率，以前净收入与毛利就永远算不出、分档永远空。现在默认按类目的行业基准
  // 共识带上沿估一个（行业口径，不是平台实测；--no-return-benchmark 关掉）。没有对应类目基准的、基准分歧太大的，照旧不给。
  const platformReturnRate = numOrNull(marketRec?.quality?.returnRate);
  const assumedReturn =
    returnRate === null && platformReturnRate === null && returnBenchmark
      ? assumedReturnRateFor(marketRec?.name ?? picks[0]?.row?.market ?? '')
      : null;
  const returnRateKey = returnRate ?? platformReturnRate ?? assumedReturn?.ratePct ?? 'x';
  // 每单广告费：模型没算（没给广告输入）时，用主词的建议点击价 ÷ 购买转化率补上，口径同深挖档案与广告闸；
  // 假设每一单都靠广告带来（保守），自然单不花这笔钱
  const kwAd = keywordRec?.keywords ?? {};
  const hasKwAd = numOrNull(kwAd.cpc) !== null && numOrNull(kwAd.purchaseCvr) !== null;
  const fillAdCost = (rowsIn) => {
    // 平台不给广告数据、卖家也没给占比假设：原样返回
    if (!hasKwAd && assumeAdShare === null) return rowsIn;
    return rowsIn.map((r) => {
      if (!r || r.status !== 'ok' || numOrNull(r.priceUsd) === null || numOrNull(r.adCostPerOrderUsd) !== null)
        return r;
      if (hasKwAd) {
        const g = adGate({cpc: kwAd.cpc, cvr: kwAd.purchaseCvr, price: numOrNull(r.priceUsd), maxShare: 0.5});
        return g.adCostPerOrder === null
          ? r
          : {
              ...r,
              adCostPerOrderUsd: g.adCostPerOrder,
              adCostBasis: `主词「${keywordRec?.name ?? keywordRec?.keyword ?? ''}」建议点击价 ÷ 购买转化率；假设每单都靠广告带来`,
            };
      }
      // 2026-12-08：沃尔玛 / TikTok / Shopee / Temu 不给点击价与购买转化率，卖家给了 --assume-ad-share 就按
      // "每单广告费 = 售价 × 这个比例" 估（人工假设，不是平台数据）。同时给隐含 ACOS，广告余量才分得出档。
      return {
        ...r,
        adCostPerOrderUsd: round((numOrNull(r.priceUsd) * assumeAdShare) / 100, 2),
        impliedAcosPct: assumeAdShare,
        adCostAssumed: true,
        adCostBasis: `按你给的假设：每单广告费 = 售价 × ${assumeAdShare}%（这个平台不给点击价 / 转化率）`,
        caveats: [
          ...(r.caveats ?? []),
          `广告费按你给的假设算：每单 = 售价 × ${assumeAdShare}%（这个平台不给点击价 / 转化率，上架后要实测）`,
        ],
      };
    });
  };
  // 缓存键必须带税号：不带的话，先跑一次无税号（关税未计）的结果会被带税号的下一轮直接复用，
  // 毛利永远停在"未扣关税"上，而且看起来像算过了。（2026-11-30 与 capital-cycle 对齐时发现）
  // 2026-12-01：同理必须带"单品事实"与币种。修好重量取数之后同一天重跑，旧键把"缺重量→算不出"
  // 的结果原样复用，看着像修复没生效。到岸成本的输入变了，键就得变。
  const factsKey = picks
    .map(
      (x) =>
        `${x.row.id}:w${x.row.weightKg ?? 'x'}:d${(x.row.dimsCm ?? []).map((n) => Math.round(n)).join('x') || 'x'}:p${x.row.priceUsd ?? x.row.price ?? 'x'}`,
    )
    .join(',');
  const key = [
    factsKey,
    keywordRec?.name ?? keywordRec?.keyword ?? '',
    `qty${qty}`,
    `offers${maxOffers}`,
    `rr${returnRateKey}`,
    // 履约费的人工假设也进键：换一个数就是另一笔账
    `af${assumeFulfillmentUsd ?? 'x'}`,
    // 广告占比的人工假设同理
    `as${assumeAdShare ?? 'x'}`,
    `hts${hts ?? (autoHts.some(Boolean) ? `auto:${autoHts.map((h) => h ?? '-').join('.')}` : 'none')}`,
    `origin${origin}`,
    `cur${adapter.currency ?? 'x'}`,
    // Temu 的账（2026-12-09）：全托管供货价账的四个数、半托管手填的佣金，换一个数就是另一笔账
    `tm${temuSupply ? `full:${[temuSupply.supplyPriceCny, temuSupply.commissionPct, temuSupply.shippingFeeUsd, temuSupply.domesticFreightPerKgCny].join('/')}` : temuSemi ? `semi:${temuCommissionPct ?? 'x'}` : 'off'}`,
  ].join('|');
  const file = join(
    adapter.cacheRoot,
    'supply',
    adapter.day,
    `${createHash('sha1').update(key).digest('hex').slice(0, 12)}.json`,
  );
  try {
    const hit = readJson(file);
    return {
      ...hit,
      rows: fillAdCost(hit.rows),
      cached: true,
      assumptions: hit.assumptions ?? {
        returnRate: assumedReturn,
        fulfillmentUsd: assumeFulfillmentUsd,
        adShare: assumeAdShare,
      },
    };
  } catch {
    // 没缓存就算
  }
  const callsBefore = budgetStats().calls;
  let rows = picks.map(() => null);
  let stoppedBy;
  try {
    ({rows, stoppedBy} = await runBatch({
      products: picks.map((x, i) => ({
        ...x.row.product,
        // 用单品实测的重量/包装尺寸给到岸成本与履约费兜底（1688 报价常缺整包重量）
        ...(x.row.weightKg ? {weightKg: x.row.weightKg} : {}),
        ...(x.row.dimsCm ? {dimsCm: x.row.dimsCm} : {}),
        // 非美元站：售价折成美元后再算账（见 runFlow 里 usdOf 那段）
        ...(x.row.priceUsd ? {priceUsd: x.row.priceUsd} : {}),
        // 税号：显式给才传，不给就是"关税未计"，不按 0 冒充免税；按标题猜到唯一候选时也传（行上标明是候选）。
        // 税率带着联网核实结果一起传（dutyOf），算账时用官方税表的最新值
        ...(dutyOf(i) ? {duty: dutyOf(i)} : {}),
        // 退货率：卖家显式给了才传，带来源说明。平台实测的走类目记录（marketRec），不用在这里传
        ...(returnRate !== null && returnRate !== undefined
          ? {returnRate, returnRateSource: '卖家按自己类目经验填（--return-rate），不是平台实测'}
          : {}),
        // 平台不回退货率时的行业基准假设（来源写清楚：行业口径，不是平台实测）
        ...(returnRate === null && assumedReturn
          ? {returnRate: assumedReturn.ratePct, returnRateSource: assumedReturn.source}
          : {}),
        // 履约费的人工假设（平台没有核实过的履约费率时卖家给的一个数，美元/单）
        ...(assumeFulfillmentUsd ? {fulfillmentUsd: assumeFulfillmentUsd} : {}),
        // Temu 半托管：按跨境模板算，类目佣金用卖家按后台填的费率（平台没有公开的统一费率表）
        ...(temuSemi ? {mode: 'semi', manualCommissionPct: temuCommissionPct} : {}),
        // 这笔账用到的人工假设，跟着行走（报告里每个品都看得到用了什么假设）
        costCaveats: [
          ...(returnRate === null && assumedReturn ? [`退货率按${assumedReturn.source}`] : []),
          ...(assumeFulfillmentUsd
            ? [`履约费按你给的假设 $${assumeFulfillmentUsd}/单 算（平台没有核实过的履约费率）`]
            : []),
          ...(temuSemi && temuCommissionPct !== null && temuCommissionPct !== undefined
            ? [`半托管类目佣金按你填的后台费率 ${temuCommissionPct}% 算`]
            : []),
        ],
      })),
      join: (p) => adapter.quoteSupply({...p, id: p.asin ?? p.id, useLocal, log}),
      marketRec,
      keywordRec,
      qty,
      maxOffers,
      maxCalls,
      getCalls: () => budgetStats().calls,
    }));
  } catch (err) {
    if (!(err instanceof BudgetExceeded)) throw err;
    stoppedBy = '调用上限';
  }
  rows = fillAdCost(rows).map((r, i) =>
    r && r.status === 'ok' && autoHts[i]
      ? {...r, dutyHts: autoHts[i], dutyHtsBasis: resolvedHts[i]?.note ?? 'candidate（归类以报关行为准）'}
      : r,
  );
  // Temu 全托管：跨境模板的数换成供货价账（收入是供货价、不是零售价；不扣海运、关税、履约、广告）
  if (temuSupply) rows = rows.map((r) => applyTemuSupplyAccount(r, temuSupply));
  const out = {
    rows,
    stoppedBy,
    qty,
    maxOffers,
    ids,
    callsUsed: budgetStats().calls - callsBefore,
    // 这笔账用到的人工假设（跟着缓存走：读缓存时报告照样知道当时按什么估的）
    assumptions: {returnRate: assumedReturn, fulfillmentUsd: assumeFulfillmentUsd, adShare: assumeAdShare},
  };
  writeJson(file, out);
  return {...out, cached: false};
}

/** 销量走势 → 近 3 个完整月对比前 3 个完整月（本月至今不算） */
export function trendSummary(points, now) {
  const s = styleTrend([{id: 'x', points}], {asOf: now});
  if (!s.ok) {
    return {points: s.months?.length ?? 0, growthPct: null, note: '走势点不足，判断不了稳定性'};
  }
  if (!s.latestFull || s.growthPct === null)
    return {points: s.months.length, growthPct: null, note: '完整月不足 4 个，判断不了稳定性'};
  return {
    points: s.months.length,
    growthPct: s.growthPct,
    latestFull: s.latestFull,
    priorAvg: s.priorAvg,
    takeoffPeriod: s.takeoffPeriod,
    note: null,
  };
}
