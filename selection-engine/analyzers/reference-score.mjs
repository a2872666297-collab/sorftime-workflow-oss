// reference-score.mjs — 候选统一程序参考分（纯函数，0 接口调用）
//
// 用途（2026-12-23 用户确认接进主流程）：
//   · 本地模型排序（weight-rank / reference-rank）没跑成时，程序兜底顺序不再只看老 margin，
//     而是与本地模型看到的字段口径对齐（月销/月销额/优先档、BSR、券/原价差、类目趋势/集中/余量、
//     评论/评分/上架/运费/广告、阶段 3 竞争结构参考指标、阶段 4 口碑参考分）。
//   · 只做排序参考与透明拆解，不进任何硬门、不删候选。
//   · 阈值全部标「自定参考线」，其中品牌/自营/新品触发线默认复用 MARKET_SIGNAL_LINES（65 / 35 / 5），
//     调用方传入本轮生效值时以传入为准。

export const REF_SCORE_LINES = Object.freeze({
  top3BrandMaxPct: 65, // 沿用 --top3-brand-max 默认
  amazonOwnedMaxPct: 35, // 沿用 --amazon-owned-max 默认
  newProductMinPct: 5, // 沿用 --new-product-min 默认（此处比 Top100 样本近 3 月新品商品数占比，非平台报告口径）
  top3MaxPct: 50, // 沿用 --top3-max 默认
  headroomMinPct: 10, // 沿用 --headroom-min 默认
  lowReviewSalesGoodPct: 25, // 自定线：样本内低评论商品月销占比 ≥25% 视为对新人较友好
  lowReviewSalesWeakPct: 5, // 自定线：<5% 说明低评论商品分到的量很少
});

const numOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const round2 = (v) => Math.round(v * 100) / 100;

/**
 * 单候选参考分（bsrDelta 由外层 cohort 归一化给出，保证函数本身无隐式全局状态）。
 * 返回 {score, parts:[{label, delta}], missing: number}，parts 只含非 0 项，便于报告直接展示加减分依据。
 */
function addDemandBaselineParts(p, floor, add) {
  let missing = 0;
  const salesRaw = numOrNull(p.sales);
  const sales = salesRaw !== null && salesRaw >= 0 ? salesRaw : null; // -1 等负值哨兵不当真实销量
  if (sales === null) missing += 1;
  else if (sales >= 300) add('月销≥300优先档', 2);
  else if (sales >= floor) add(`月销≥${floor}`, 1);

  const rev = numOrNull(p.revenueDerived);
  if (rev !== null) {
    if (rev >= 10000) add('月销额≥1万', 2);
    else if (rev >= 3000) add('月销额≥3000', 1);
    else if (rev >= 1000) add('月销额≥1000', 0.5);
  }

  const yoy = numOrNull(p.trendYoy);
  if (yoy !== null) add(yoy > 0 ? '类目同比上涨' : yoy < 0 ? '类目同比下跌' : '', yoy > 0 ? 1 : yoy < 0 ? -1 : 0);
  return missing;
}

function addCategoryStructureParts(p, L, add) {
  const top3 = numOrNull(p.top3Share);
  if (top3 !== null && L.top3MaxPct !== null) {
    if (top3 > Number(L.top3MaxPct)) add(`类目Top3份额>${L.top3MaxPct}%`, -1);
    else add(`类目Top3份额≤${L.top3MaxPct}%`, 0.5);
  }

  const hr = numOrNull(p.headroomPct);
  if (hr !== null && L.headroomMinPct !== null) {
    const minHr = Number(L.headroomMinPct);
    if (hr < minHr) add(`进入余量<${minHr}%`, -1);
    else if (hr >= minHr * 2) add('进入余量宽', 1);
    else add('进入余量过线', 0.5);
  }
}

function addReviewAndAgingParts(p, add) {
  const reviews = numOrNull(p.reviews);
  if (reviews !== null && reviews >= 0) {
    if (reviews <= 100) add('评论≤100', 1);
    else if (reviews <= 300) add('评论≤300', 0.5);
    else if (reviews > 800) add('评论>800', -1);
  }

  const star = numOrNull(p.star);
  if (star !== null && star >= 1) {
    if (star >= 4.3) add('评分≥4.3', 1);
    else if (star < 4.0) add('评分<4.0', -1);
  }

  const age = numOrNull(p.ageMonths);
  if (age !== null) {
    if (age <= 24) add('上架≤24月', 0.5);
    else if (age > 60) add('上架>60月', -1);
    else if (age > 24) add('上架>24月', -0.5);
  }
}

function addSignalParts(p, bsrDelta, add) {
  // BSR 在不同类目量级差异极大，不做绝对值硬切线；由 cohort 内相对位置给 [-1, +1] 分
  if (numOrNull(bsrDelta) !== null && Number(bsrDelta) !== 0) add('BSR同类池相对位置', round2(Number(bsrDelta)));

  if (p.signals?.coupon === true || p.signals?.coupon === 1) add('有券后价提示（折扣撑起价）', -0.5);
  const gap = numOrNull(p.signals?.listPriceGapPct);
  if (gap !== null && gap >= 30) add('原价差≥30%', -1);

  const cost = numOrNull(p.costPct);
  if (cost !== null && cost > 30) add('履约费占比>30%', -1);
  const ad = numOrNull(p.adSharePct);
  if (ad !== null && ad > 30) add('主词广告占比>30%', -1);

  const warnN = Array.isArray(p.softWarnings) ? p.softWarnings.length : 0;
  if (warnN) add(`软提醒×${warnN}`, -0.5 * Math.min(4, warnN));
}

function addCompetitionParts(c, L, add) {
  // 阶段 3：Top100 样本竞争结构参考（缺数据不加减分，不把缺当差）
  if (c && c.ok === true) {
    const b3 = numOrNull(c.top3BrandSharePct);
    if (b3 !== null && b3 > Number(L.top3BrandMaxPct)) add(`样本品牌Top3>${L.top3BrandMaxPct}%`, -1.5);
    else if (b3 !== null && b3 <= 45) add('样本品牌Top3≤45%', 1);

    const n3 = numOrNull(c.new3mCountSharePct);
    if (n3 !== null) {
      if (n3 < Number(L.newProductMinPct)) add(`样本近3月新品数占比<${L.newProductMinPct}%`, -1);
      else if (n3 >= 10) add('样本近3月新品活跃', 1);
    }

    const lowS = numOrNull(c.lowReviewSalesSharePct);
    if (lowS !== null) {
      if (lowS >= Number(L.lowReviewSalesGoodPct)) add('低评论商品分到的销量多', 1);
      else if (lowS < Number(L.lowReviewSalesWeakPct)) add('低评论商品分到的销量很少', -0.5);
    }

    const amz = numOrNull(c.amazonOwnedSalesSharePct);
    if (amz !== null && amz >= Number(L.amazonOwnedMaxPct)) add(`样本自营月销占比≥${L.amazonOwnedMaxPct}%`, -1);
  }
}

export function referenceScoreOf(p = {}, {salesMin = 100, lines = {}, bsrDelta = 0} = {}) {
  const L = {...REF_SCORE_LINES, ...(lines ?? {})};
  const floor = numOrNull(salesMin) ?? 100;
  const parts = [];
  const add = (label, delta) => {
    if (Number.isFinite(delta) && delta !== 0) parts.push({label, delta: round2(delta)});
  };

  const missing = addDemandBaselineParts(p, floor, add);
  addCategoryStructureParts(p, L, add);
  addReviewAndAgingParts(p, add);
  addSignalParts(p, bsrDelta, add);
  addCompetitionParts(p.competition, L, add);

  const score = round2(parts.reduce((s, x) => s + x.delta, 0));
  return {score, parts, missing};
}

/** 计算列表内 BSR 相对位置分（最小 BSR 最好 → +1；最大 → -1；只有一个有值或缺 BSR → 0） */
export function bsrCohortDeltas(list = []) {
  const out = new Map();
  const rows = (Array.isArray(list) ? list : [])
    .map((p) => ({asin: String(p?.asin ?? ''), bsr: numOrNull(p?.signals?.rank)}))
    .filter((x) => x.bsr !== null && x.bsr > 0)
    .sort((a, b) => a.bsr - b.bsr);
  if (rows.length < 2) {
    for (const r of rows) out.set(r.asin, 0);
    return out;
  }
  rows.forEach((r, i) => {
    // i=0 最小 → +1；i=last 最大 → -1
    out.set(r.asin, round2(1 - (2 * i) / (rows.length - 1)));
  });
  return out;
}

/**
 * 程序统一参考顺序（返回新数组，不删任何一个候选、不改原数组）。
 * 先过 guardCompare（如软门槛命中扣分比较器，由调用方传入保持原口径），再比参考分，
 * 再比原短板余量 rank.weak，最后用 ASIN 字典序做完全确定性兜底。
 */
export function sortByReferenceScore(list = [], {salesMin = 100, lines = {}, guardCompare = null} = {}) {
  const arr = Array.isArray(list) ? list : [];
  const deltas = bsrCohortDeltas(arr);
  const scoreMap = new Map(
    arr.map((p) => [p, referenceScoreOf(p, {salesMin, lines, bsrDelta: deltas.get(String(p?.asin)) ?? 0}).score]),
  );
  return arr.slice().sort((a, b) => {
    if (typeof guardCompare === 'function') {
      const g = guardCompare(a, b);
      if (g) return g;
    }
    const s = (scoreMap.get(b) ?? 0) - (scoreMap.get(a) ?? 0);
    if (s !== 0) return s;
    const w = (numOrNull(b?.rank?.weak) ?? -9) - (numOrNull(a?.rank?.weak) ?? -9);
    if (w !== 0) return w;
    return String(a?.asin ?? '').localeCompare(String(b?.asin ?? ''));
  });
}

/** 给候选原位挂上精简的 referenceScore（分数 + 加减分因子文案），只作展示与兜底排序依据 */
export function attachReferenceScores(list = [], {salesMin = 100, lines = {}} = {}) {
  const arr = Array.isArray(list) ? list : [];
  const deltas = bsrCohortDeltas(arr);
  for (const p of arr) {
    if (!p || typeof p !== 'object') continue;
    const r = referenceScoreOf(p, {salesMin, lines, bsrDelta: deltas.get(String(p.asin)) ?? 0});
    p.referenceScore = {
      score: r.score,
      factors: r.parts.map((x) => `${x.label}${x.delta > 0 ? '+' : ''}${x.delta}`),
      basis:
        '自定参考分（非平台规则、非硬门）：与本地模型排序输入字段对齐，用于本地模型失败时的兜底排序与透明展示；缺数据的字段不补 0、不加减分。',
    };
  }
  return arr;
}
