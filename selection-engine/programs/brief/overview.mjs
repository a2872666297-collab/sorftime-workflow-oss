// overview.mjs — 今日概览：各平台采了多少、最新是哪天、缺什么
//
// 读者每天最先看这一节，所以顺序是：
//   覆盖表（一眼看清谁有数据、多旧、能拿它看什么）→ 有数据的平台明细（本期最强类目的五个统一字段）
//   → 数据缺口与补齐动作
// 三条规矩：
//   1. 缺就写"缺"，并说清是"平台没有这个字段"还是"我们没采"——两者的补齐动作完全不同，所以分成两行写。
//   2. 每个平台的结论边界写明（供应链平台不参与需求侧判断、社媒只做需求验证）。
//   3. 这里只说"拿它能看到什么"，不说"能不能做"：那是选品 / 深挖程序的事。
import {SNAPSHOT_KINDS} from './store.mjs';
import {FIELD_KEYS, fieldStatus} from './platforms.mjs';
import {unifiedFieldLines} from './metrics.mjs';
import {rankedMarkets, rankedProducts} from './load.mjs';
import {MISSING, fmtAgo, fmtInt, fmtMoney, fmtPct, fmtSignedPct, mdTable} from './format.mjs';
import {salesCaliberOf} from '../../knowledge/data-caliber.mjs';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

const KIND_LABELS = {markets: '类目', products: '商品', keywords: '关键词'};
const FIELD_NAMES = {demand: '需求', competition: '竞争', profit: '利润', entryCost: '进入成本', quality: '质量'};
/** 覆盖表里打标记的四个字段（质量只在明细里看，表里放不下） */
const MARK_FIELDS = ['demand', 'competition', 'profit', 'entryCost'];
/** 平台没有的字段，各自的替代办法；没有替代来源的就直说，不估 */
const GAP_ACTIONS = {
  profit: '用 economics 单件模型反推（需 1688 采购价 + 平台费率）；模型值不进利润看板主榜',
  entryCost: '没有替代来源，日报不估',
  quality: '没有替代来源，日报不估',
  demand: '没有替代来源，日报不估',
  competition: '没有替代来源，日报不估',
};
/** 明细里列几个类目 / 几条样本：概览只要"最强的那几个"，全量在 JSON 和后面几节里 */
const DETAIL_TOP = 3;

/** 某字段本期有没有实测值：✅ 拿到 / 缺 / — 该平台不承担这个指标 */
function fieldMark(platform, day, key) {
  const status = fieldStatus(platform, key).status;
  if (status === 'not_applicable') return '—';
  if (status !== 'native') return MISSING;
  // 平台声称有，但这期数据里没拿到 → 也算缺（不因为"应该有"就画 ✅）
  return rankedMarkets(day).some((x) => x.metrics.hasValue[key]) ? '✅' : MISSING;
}

/** 这个平台的数据能拿来看什么、不能看什么 */
function coverageBoundary(day) {
  const spec = day.spec;
  if (spec.role === 'supply') return '供应链平台：给采购成本，不参与需求侧判断';
  if (spec.role === 'social') return '社媒：只做需求验证，不给市场体量';
  if (!day.date) return '未采集：本期不下任何结论';
  const st = (k) => fieldStatus(day.platform, k).status;
  const demandOk = st('demand') === 'native';
  const profitOk = st('profit') === 'native';
  const anyMarket = day.markets.length > 0;
  if (demandOk && profitOk && anyMarket) return '可算利润；需求/竞争/进入成本可对比';
  if (demandOk && anyMarket) return '只能看需求与竞争，看不出赚不赚钱';
  if (day.products.length) return '只有商品样本，类目结论缺';
  return '未采集';
}

/** 一类数据在覆盖表里的格子："279 行 · 2026-11-26（1 天前） · 实时采集" */
function kindCell(kind) {
  if (!kind.date) return MISSING;
  const ago = fmtAgo(kind.staleDays);
  return [`${kind.count} 行`, kind.date + (ago ? `（${ago}）` : ''), kind.origin, kind.partial ? '**采到一半**' : null]
    .filter(Boolean)
    .join(' · ');
}

/** 覆盖表的一行（进 JSON）。只带日期、条数、来源，不带快照行本身——行在全量 JSON 里另有出处 */
function coverageOf(day) {
  const kinds = Object.fromEntries(
    SNAPSHOT_KINDS.map((kind) => {
      const {date, count, partial, superseded, origin, staleDays} = day.kinds[kind];
      return [kind, {date, count, partial, superseded, origin, staleDays}];
    }),
  );
  const staleDays = SNAPSHOT_KINDS.map((kind) => day.kinds[kind].staleDays).filter(isNum);
  return {
    platform: day.platform,
    label: day.label,
    role: day.spec.role,
    live: Boolean(day.spec.live),
    kinds,
    date: day.date,
    staleDays: staleDays.length ? Math.min(...staleDays) : null,
    marks: Object.fromEntries(MARK_FIELDS.map((f) => [f, fieldMark(day.platform, day, f)])),
    fields: Object.fromEntries(FIELD_KEYS.map((f) => [f, fieldStatus(day.platform, f).status])),
    boundary: coverageBoundary(day),
    note: day.spec.notes ?? null,
  };
}

/** 新鲜度说明：采到一半被跳过的日子、只有半截数据将就用的，都要向读者交代 */
function freshnessNotes(all) {
  const notes = [];
  for (const day of all) {
    for (const kind of SNAPSHOT_KINDS) {
      const k = day.kinds[kind];
      for (const s of k.superseded) {
        notes.push(
          `${day.label}的${KIND_LABELS[kind]}：${s.date} 采到一半（${s.count} 行），没用它，往下用的是 ${k.date} 的完整快照。`,
        );
      }
      if (k.partial)
        notes.push(
          `${day.label}的${KIND_LABELS[kind]}：只有采到一半的数据（${k.date}，${k.count} 行），暂按它算，可能不全。`,
        );
    }
  }
  return notes;
}

/** 有数据的平台明细：聚焦类目（月销最高）的五个统一字段 + 前几名；只有商品样本的给样本价带与前几条 */
function platformDetail(day, {top = DETAIL_TOP} = {}) {
  const detail = {platform: day.platform, label: day.label, currency: day.spec.currency ?? null};
  const tops = rankedMarkets(day).slice(0, top);
  if (tops.length) {
    const focus = tops[0].metrics;
    detail.focus = {
      id: focus.id,
      name: focus.displayName,
      scope: focus.scope,
      lines: unifiedFieldLines(day.platform, focus),
    };
    detail.top = tops.map(({metrics: m, view}) => ({
      id: m.id,
      name: m.displayName,
      scope: m.scope,
      monthlySalesVolume: m.demand.monthlySalesVolume,
      monthlyMomPct: view.monthlyMomPct,
      avgPrice: m.demand.avgPrice,
      share: day.platform === 'tiktok' ? view.top10ProductShare : view.top3ProductShare,
      marginPct: m.profit.marginPct,
    }));
  }
  if (!day.markets.length && day.products.length) {
    const all = rankedProducts(day);
    const prices = all
      .map((p) => p.price)
      .filter(isNum)
      .sort((a, b) => a - b);
    detail.samples = {
      count: day.products.length,
      priceMin: prices[0] ?? null,
      priceMax: prices.at(-1) ?? null,
      top: all.slice(0, top).map((p) => ({id: p.id, title: p.title, price: p.price, monthlySales: p.monthlySales})),
    };
  }
  return detail;
}

/**
 * 数据缺口：每个平台按"没采"和"平台没有"分成两行——两者的原因和补齐动作完全不同。
 * 供应链 / 社媒平台的五个字段都是"不适用"，不算缺口，不出现在这里（覆盖表里已写明它们的角色）。
 */
function gapRows(all) {
  const rows = [];
  for (const day of all) {
    const spec = day.spec;
    const byStatus = {not_collected: [], platform_gap: []};
    for (const f of FIELD_KEYS) {
      const {status, via} = fieldStatus(day.platform, f);
      if (byStatus[status]) byStatus[status].push({field: f, via});
    }
    const base = {platform: day.platform, label: day.label, hasData: Boolean(day.date)};
    if (!day.date && spec.live) {
      rows.push({
        ...base,
        kind: 'not_collected',
        missing: '类目/商品/关键词（这个平台还没有任何快照）',
        reason: '采集映射已接，但还没采过',
        action: `brief --collect --platform=${day.platform}${day.platform === 'tiktok' ? '' : ' --categories=… --keywords=…'}`,
      });
    } else if (byStatus.not_collected.length) {
      // 采集映射接了的平台（2026-12-08 起 walmart / shopee / temu 都接了）："没采"说的是这几个字段这一轮没采，不是映射没接
      const live = spec.live === true;
      rows.push({
        ...base,
        kind: 'not_collected',
        missing: byStatus.not_collected.map((x) => FIELD_NAMES[x.field]).join('/'),
        reason: live
          ? `${day.date ? '采集映射已接，这几个字段本期没采' : '采集映射已接，但还没采过'}：${byStatus.not_collected.map((x) => x.via).join('；')}`
          : `${day.date ? '采集映射未接入' : '还没采过'}：${spec.liveNote ?? '无说明'}`,
        action: live
          ? `要补就在 brief/platforms.mjs 里给这个平台加上这几个字段的采集映射（每个字段从哪来见上），再 brief --collect --platform=${day.platform}`
          : `在 brief/collect.mjs 接入 ${day.platform} 的采集映射与归一化，再 brief --collect --platform=${day.platform}`,
      });
    }
    if (byStatus.platform_gap.length) {
      rows.push({
        ...base,
        kind: 'platform_gap',
        missing: byStatus.platform_gap.map((x) => FIELD_NAMES[x.field]).join('/'),
        reason: `平台接口里没有：${byStatus.platform_gap.map((x) => FIELD_NAMES[x.field]).join('、')}`,
        action: [...new Set(byStatus.platform_gap.map((x) => GAP_ACTIONS[x.field]))].join('；'),
      });
    }
  }
  return rows;
}

/** 整份日报顶部的一句话结论：谁有快照、谁能算利润、谁只能看需求、跨平台对比成不成立。只陈述事实 */
export function briefConclusion(all, {asOf} = {}) {
  const withData = all.filter((d) => d.date);
  if (!withData.length) {
    return `**数据不足**：截至 ${asOf} 没有任何平台快照。本期不下结论、不排名、不给方向。先用 brief --collect 采快照，再回来看这张日报。`;
  }
  const profitReady = withData.filter((d) => rankedMarkets(d).some((x) => x.metrics.hasValue.profit));
  const demandOnly = withData.filter((d) => !profitReady.includes(d) && d.markets.length);
  const sampleOnly = withData.filter((d) => !d.markets.length && d.products.length);
  const labels = (list) => list.map((d) => d.label).join('、');
  const bits = [`截至 ${asOf}，${withData.length}/${all.length} 个平台有快照`];
  if (profitReady.length) {
    const best = profitReady.map((d) => {
      const top = rankedMarkets(d)[0];
      if (!top) return d.label;
      const m = top.metrics;
      const money = (v) => fmtMoney(v, {currency: m.currency});
      return `${d.label}「${m.displayName ?? m.id}」（利润率 ${fmtPct(m.profit.marginPct)}，利润 ${money(m.profit.avg)}/件）`;
    });
    bits.push(`能算利润的只有 ${best.join('、')}`);
  } else {
    bits.push('没有任何平台拿到利润锚点，本期不评利润');
  }
  if (demandOnly.length) bits.push(`${labels(demandOnly)} 只有需求/竞争，判断不了赚不赚钱`);
  if (sampleOnly.length) bits.push(`${labels(sampleOnly)} 只有商品样本，没有类目结论`);
  if (profitReady.length <= 1) bits.push('跨平台利润对比不成立');
  return `${bits.join('；')}。`;
}

/**
 * 今日概览（纯函数，不读文件不写文件）。入参是 loadPlatforms 的结果。
 * @returns {{conclusion:string, coverage:object[], details:object[], gaps:object[], freshness:string[],
 *            platformsWithData:number, platformsTotal:number, markdown:string}}
 */
export function buildOverview(all, {asOf, limit = 10} = {}) {
  const withData = all.filter((d) => d.date);
  const conclusion = briefConclusion(all, {asOf});
  const coverage = all.map(coverageOf);
  const details = withData.map((d) => platformDetail(d, {top: Math.min(Math.max(limit, DETAIL_TOP), 10)}));
  const gaps = gapRows(all);
  const freshness = freshnessNotes(all);

  const lines = [];
  const push = (s = '') => lines.push(s);

  push('## 今日概览');
  push();
  push(
    `覆盖 ${all.length} 个平台：有快照 ${withData.length} 个，未采集 ${all.length - withData.length} 个。` +
      '**缺** = 没有这个数据；**—** = 该平台不承担这个指标；✅ = 本期实测拿到。0 只代表真的 0。',
  );
  push();
  push(`### 各平台采了多少、最新是哪天（截至 ${asOf}）`);
  push();
  push(
    mdTable(
      ['平台', '类目', '商品', '关键词', '需求', '竞争', '利润', '进入成本', '拿它能看到什么'],
      coverage.map((c) => [
        c.label,
        ...SNAPSHOT_KINDS.map((kind) => kindCell(c.kinds[kind])),
        ...MARK_FIELDS.map((f) => c.marks[f]),
        c.boundary,
      ]),
    ),
  );
  push();
  // 新鲜度说明 + 各平台的口径提醒（比如 TikTok 答不了"赚不赚钱"）：只列有数据的平台
  const notes = [...freshness, ...withData.filter((d) => d.spec.notes).map((d) => `${d.label}：${d.spec.notes}`)];
  for (const note of notes) push(`- ${note}`);
  // 月销口径（2026-11-27 接 knowledge/data-caliber.mjs）：日报里各平台的月销不是同一个集合，
  // 不写清就会被拿去横着比。只列有数据的平台。
  const caliberNotes = withData
    .map((d) => ({label: d.label, caliber: salesCaliberOf(d.platform)}))
    .filter((x) => x.caliber);
  if (caliberNotes.length) {
    push();
    push('**各平台月销口径（不可跨平台横比）**');
    push();
    for (const c of caliberNotes) push(`- ${c.label}：${c.caliber}`);
  }
  if (notes.length || caliberNotes.length) push();

  push('### 有数据的平台：本期最强类目');
  push();
  if (!withData.length) {
    push('（没有任何平台有快照，平台明细为空。这不代表市场没需求——只代表我们没采到。）');
    push();
  }
  for (const d of withData) {
    const counted = SNAPSHOT_KINDS.filter((kind) => d.kinds[kind].count).map(
      (kind) => `${KIND_LABELS[kind]} ${d.kinds[kind].count}`,
    );
    const leadKind = d.markets.length ? 'markets' : 'products';
    const lead = d.kinds[leadKind];
    const ago = fmtAgo(lead.staleDays);
    push(
      `#### ${d.label} · ${counted.join('、')}（${KIND_LABELS[leadKind]}数据 ${lead.date}${ago ? `，${ago}` : ''}）`,
    );
    push();
    const tops = rankedMarkets(d).slice(0, DETAIL_TOP);
    if (tops.length) {
      const focus = tops[0].metrics;
      for (const line of unifiedFieldLines(d.platform, focus)) push(`- **${line.label}**：${line.text}`);
      push();
      push(
        `- 聚焦类目（月销最高）：${focus.displayName ?? focus.id}（月销 ${fmtInt(focus.demand.monthlySalesVolume)} 件；${focus.scope ?? '口径未标'}）`,
      );
      push();
      if (tops.length > 1) {
        push(
          mdTable(
            ['类目', '月销件', '月环比', '均价', d.platform === 'tiktok' ? 'top10 商品' : 'top3 商品', '利润率'],
            tops.map(({metrics: m, view}) => [
              m.displayName ?? m.id,
              fmtInt(m.demand.monthlySalesVolume),
              fmtSignedPct(view.monthlyMomPct),
              fmtMoney(m.demand.avgPrice, {currency: m.currency}),
              fmtPct(d.platform === 'tiktok' ? view.top10ProductShare : view.top3ProductShare),
              isNum(m.profit.marginPct) ? fmtPct(m.profit.marginPct) : MISSING,
            ]),
          ),
        );
        push();
      }
    }
    const detail = details.find((x) => x.platform === d.platform);
    if (!d.markets.length && d.products.length) {
      const sample = detail?.samples;
      const money = (v) => fmtMoney(v, {currency: detail?.currency});
      push(
        `- **需求/竞争/利润/进入成本**：**缺** —— 本期只采到 ${d.products.length} 条商品搜索样本，` +
          `没有类目报表（${d.spec.collect?.markets?.tool ?? '类目报表'} 未调用）`,
      );
      if (sample && isNum(sample.priceMin) && isNum(sample.priceMax)) {
        push(
          `- **样本价带**：${sample.count} 条商品，价格 ${money(sample.priceMin)}–${money(sample.priceMax)}（**样本口径，不代表类目**）`,
        );
      }
      if (sample?.top.length) {
        const top3 = sample.top.slice(0, DETAIL_TOP);
        push(
          `- **样本前三（按月销）**：${top3.map((p) => `${p.title.slice(0, 28)}（${money(p.price)}，${fmtInt(p.monthlySales)}/月）`).join('；')}`,
        );
      }
      push();
    }
  }

  push('### 数据缺口与补齐动作');
  push();
  if (gaps.length)
    push(
      mdTable(
        ['平台', '缺什么', '原因', '补齐动作'],
        gaps.map((g) => [g.label, g.missing, g.reason, g.action]),
      ),
    );
  else push('（没有缺口：所有接了采集的平台，五个统一字段本期都拿到了。）');
  push();

  return {
    conclusion,
    coverage,
    details,
    gaps,
    freshness,
    platformsWithData: withData.length,
    platformsTotal: all.length,
    markdown: lines.join('\n'),
  };
}
