// card-ranking.mjs — 方案卡排序（类目/产品分层逐维名次）：从 card.mjs 按职责拆出

import {STRATEGIES, STRATEGY_IDS} from '../../knowledge/playbooks.mjs';
import {cardOf} from './card-facts.mjs';

// ── 类目层排序（2026-12-01 第二轮：跟产品层一致，不用综合分）──────────────
//
// 以前类目层用一个加权"蓝海分"排序（需求 0.3 + 竞争 0.25 + 余量 0.15 …）。
// 那正是产品层被否掉的综合分——同一个东西两层用两套做法。
// 现在改成：类目之间也**逐维度给名次**（容量 / 集中度 / 走势 / 进入余量），不藏权衡。
// 业内确实是排序不是筛：类目机会分 = 需求深度 + 份额开放度 + 走势质量 + 新品动能
// − 集中度风险 − 季节性风险。
export const MARKET_DIMENSIONS = Object.freeze([
  {key: 'capacity', label: '容量', better: 'high', unit: '件', from: '类目月销'},
  {key: 'concentration', label: '集中度', better: 'low', unit: '%', from: 'Top3 产品份额'},
  {key: 'trend', label: '走势', better: 'high', unit: '%', from: null},
  {key: 'headroom', label: '进入余量', better: 'high', unit: '%', from: null},
  // 低价压制（2026-12-01 补）：侦察采到低价商城同类数据后，这一维才出现在表里。
  // 不设绝对阈值——同类目池里比，低价段占类目销量越高越压制（越低越好）。
  {key: 'lowPressure', label: '低价压制', better: 'low', unit: '%', from: null},
]);
/** 从类目的 pass/fail/unknown 里按标签取值（那三张表是唯一带数值的地方） */
export function marketValue(m, dim) {
  if (dim.key === 'trend') return Number.isFinite(m?.categoryTrend?.pct) ? m.categoryTrend.pct : null;
  if (dim.key === 'headroom') return Number.isFinite(m?.headroom?.pct) ? m.headroom.pct : null;
  // 低价压制：没采到（没开 --recon / 源报错）→ null（表里显示"缺"）；
  // 采到且"不在低价榜上" → 0，这是真实值（低价带没压到这类目），不能当成缺。
  if (dim.key === 'lowPressure') {
    const b = m?.lowPriceBand;
    if (!b || b.error) return null;
    if (b.notListed) return 0;
    return Number.isFinite(Number(b.lowPriceSalesShare)) ? Number(b.lowPriceSalesShare) : null;
  }
  const all = [...(m?.pass ?? []), ...(m?.fail ?? []), ...(m?.unknown ?? [])];
  const hit = all.find((x) => String(x?.label ?? '').includes(dim.from));
  // ⚠️ 必须先把 null/''/undefined 挡掉再 Number()：Number(null) === 0，
  // 会把"这个数没采到"读成"真的是 0"（Shopee 的类目月销会被读成第 1 名 0 件）。
  // 同类处理见 one-page.mjs 的 num()。
  const raw = hit?.value;
  if (raw === null || raw === undefined || raw === '') return null;
  const v = Number(raw);
  return Number.isFinite(v) ? v : null;
}

/**
 * 类目之间逐维度排名。**只在同类目池内比**，退出池的不参与（那已经不是"排序"能救的）。
 * @returns {Array<{name,nodeId,status,penalty,ranks}>}
 */
export function buildMarketRanks(report) {
  const rows = (report?.markets ?? []).filter((m) => m && !String(m.status ?? '').startsWith('排除'));
  if (!rows.length) return [];
  const maps = {};
  for (const d of MARKET_DIMENSIONS) {
    const usable = rows.filter((m) => Number.isFinite(marketValue(m, d)));
    const sorted = [...usable].sort((a, b) =>
      d.better === 'high' ? marketValue(b, d) - marketValue(a, d) : marketValue(a, d) - marketValue(b, d),
    );
    const map = new Map();
    let last = null;
    let pos = 0;
    sorted.forEach((m, i) => {
      const v = marketValue(m, d);
      if (last === null || v !== last) pos = i + 1;
      last = v;
      map.set(String(m.nodeId), {rank: pos, total: usable.length, value: v});
    });
    maps[d.key] = map;
  }
  return rows
    .map((m) => {
      const ranks = {};
      for (const d of MARKET_DIMENSIONS) {
        const hit = maps[d.key].get(String(m.nodeId));
        if (hit) ranks[d.key] = hit;
      }
      return {
        name: m.name ?? '缺',
        nodeId: String(m.nodeId ?? ''),
        status: m.status ?? null,
        penalty: m.trendPenalty === true,
        ranks,
      };
    })
    .sort((a, b) => {
      // 排序：先看有没有退潮降级（降级的沉底），再按"容量名次 + 集中度名次"的和
      if (a.penalty !== b.penalty) return a.penalty ? 1 : -1;
      const sum = (x) => (x.ranks.capacity?.rank ?? 99) + (x.ranks.concentration?.rank ?? 99);
      return sum(a) - sum(b);
    });
}
// ── 分层排序（2026-12-01 用户纠正后的最终形态）────────────────────────────
//
// 不做"一个综合分统排所有品"（不同类目不可比、综合分会把权衡藏起来）。
// 做法是**类目内、逐维度给名次**：同一个类目里，这个品按评论排第几、按月销额排第几、按价格排第几。
// 并且**被筛掉的品也在名次里**——这才叫排序，不是先筛后剩。
//
// 数据来自 flow 写进 markets[].rankRows（2026-12-01 新增，以前行都被丢掉了）。
export const DIMENSIONS = Object.freeze([
  {key: 'salesMonthly', label: '月销', better: 'high', unit: '件'},
  {key: 'reviewCount', label: '评论', better: 'low', unit: '条'},
  {key: 'price', label: '售价', better: 'low', unit: '美元'},
]);
/**
 * 每个类目内、每个维度各排一次。名次只在类目内有效（跨类目不比）。
 * @returns {Map<string, {market:string, total:number, ranks:Record<string,{rank:number,total:number,value:number}>}>}
 */
export function buildRanks(report) {
  const out = new Map();
  for (const m of report?.markets ?? []) {
    const rows = (m?.rankRows ?? []).filter((r) => r && r.id);
    if (!rows.length) continue;
    // 每个维度一张名次表——不能共用一张，共用最后只会剩下最后一个维度
    const rankMaps = {};
    for (const d of DIMENSIONS) {
      const usable = rows.filter((r) => Number.isFinite(r[d.key]));
      const sorted = [...usable].sort((a, b) => (d.better === 'high' ? b[d.key] - a[d.key] : a[d.key] - b[d.key]));
      const map = new Map();
      let last = null;
      let pos = 0;
      sorted.forEach((r, i) => {
        if (last === null || r[d.key] !== last) pos = i + 1; // 同值并列，不占位
        last = r[d.key];
        map.set(String(r.id).toUpperCase(), {rank: pos, total: usable.length, value: r[d.key]});
      });
      rankMaps[d.key] = map;
    }
    for (const r of rows) {
      const id = String(r.id).toUpperCase();
      const ranks = {};
      for (const d of DIMENSIONS) {
        const hit = rankMaps[d.key].get(id);
        if (hit) ranks[d.key] = hit;
      }
      out.set(id, {
        market: m.name ?? null,
        total: rows.length,
        ranks,
        verdict: r.verdict ?? null,
        title: r.title ?? null,
      });
    }
  }
  return out;
}
/** 把名次印成一句人话："月销 3/42 · 评论 8/42 · 售价 20/42" */
export function ranksLine(rankData, {currency = '$'} = {}) {
  if (!rankData?.ranks) return null;
  const parts = [];
  for (const d of DIMENSIONS) {
    const r = rankData.ranks[d.key];
    if (!r) continue;
    const v = d.unit === '美元' ? `${currency}${Math.round(r.value * 100) / 100}` : `${Math.round(r.value)}`;
    parts.push(`${d.label} ${r.rank}/${r.total}（${v}）`);
  }
  return parts.length ? parts.join(' · ') : null;
}
/** 排序：按分数从高到低——**排序优先，不是先筛后剩**（2026-12-01 用户纠正）。
 *  同分时"能做"排前、"擦线"次之、"不做"最后。 */
export function rank(a, b) {
  const order = {能做: 0, 擦线: 1, 不做: 2};
  const sa = a.score ?? -1;
  const sb = b.score ?? -1;
  if (sb !== sa) return sb - sa;
  return (order[a.verdict] ?? 9) - (order[b.verdict] ?? 9);
}
/**
 * 整份报告 → 每个选品策略一张汇总。
 * @returns {Array<{id,name,thesis,whoFor,winBy,skuBand,cards,doable,total,exhausted}>}
 */
export function strategyCards(report, {ids = STRATEGY_IDS} = {}) {
  // 非亚马逊平台跑完以后 `candidates` 是**空的**，结果全在 `picklist` 里。
  // 卡片只读 candidates → 一张卡都渲染不出来，报告里静默少掉一整段。
  // 所以两个都认：有候选行用候选行，没有就退回 picklist。
  const rows =
    Array.isArray(report?.candidates) && report.candidates.length
      ? report.candidates
      : Array.isArray(report?.picklist)
        ? report.picklist
        : [];
  const candidates = rows;
  const markets = Array.isArray(report?.markets) ? report.markets : [];
  const byNode = new Map(markets.map((m) => [String(m.nodeId), m]));
  const settings = report?.meta?.settings ?? {};
  const meta = report?.meta ?? {};
  const platform = meta.platform ?? 'amazon';
  const out = [];
  const ranks = buildRanks(report);
  const marketRanks = buildMarketRanks(report);
  for (const id of ids) {
    const st = STRATEGIES[id];
    if (!st) continue;
    const cards = candidates
      .map((c) => cardOf(c, {strategy: st, market: byNode.get(String(c.nodeId)) ?? null, settings, meta, platform}))
      // 类目内的多维名次：被筛掉的品也有名次，这才是排序（2026-12-01）
      .map((c) => ({...c, rankInfo: ranks.get(String(c.id).toUpperCase()) ?? null}))
      .sort(rank);
    out.push({
      ...st,
      cards,
      doable: cards.filter((c) => c.verdict === '能做').length,
      borderline: cards.filter((c) => c.verdict === '擦线').length,
      total: cards.length,
      // 类目层排序表（只挂在第一张上，避免重复打印）
      marketRanks,
      // 一个都过不了时明说，不拿"不做"的凑（2026-12-01 用户反复强调过）
      exhausted: cards.filter((c) => c.verdict !== '不做').length === 0,
    });
  }
  return out;
}
