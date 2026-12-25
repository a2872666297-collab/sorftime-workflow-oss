// exploration.mjs — 阶段 2：低排名探索抽查（纯函数，不取数、不花积分）
//
// 目的：给早期便宜指标排到后面的候选一次接受同一套完整核查的机会，并留下抽样框，
// 以后才能比较高排名与低排名的有效候选发现率。比例与上限只是实验起点，不是已验证阈值。

export function explorationSlots(poolSize, {ratio = 0.15, max = 2} = {}) {
  const r = Number(ratio);
  const cap = Math.max(0, Math.floor(Number(max) || 0));
  const pool = Math.max(0, Number(poolSize) || 0);
  if (!Number.isFinite(r) || r <= 0 || cap === 0 || pool === 0) return 0;
  return Math.min(cap, Math.max(1, Math.round(pool * Math.min(1, r))));
}

/** 把模型/规则排序后的候选截成低排名抽样框；originalRank 从 1 开始，minRank 为含端点的名次下限。 */
export function buildLowRankFrame(items, {market = null, minRank = 1} = {}) {
  const start = Math.max(1, Math.floor(Number(minRank) || 1));
  return (Array.isArray(items) ? items : [])
    .map((item, i) => ({item, originalRank: i + 1}))
    .filter(({originalRank}) => originalRank >= start)
    .map(({item, originalRank}) => ({
      asin: String(item?.asin ?? ''),
      market,
      originalRank,
      price: item?.price ?? null,
      sales: item?.monthly_sales_volume ?? null,
      reviews: item?.rating_count ?? null,
      selected: false,
    }))
    .filter((x) => x.asin);
}

function hashScore(seed, asin) {
  const text = `${String(seed ?? '')}:${String(asin ?? '')}`;
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 固定种子、按 ASIN 去重后抽取 count 个；不修改传入的抽样框。 */
export function sampleLowRanked(frame, {count = 1, seed = ''} = {}) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (!n) return [];
  const unique = new Map();
  for (const row of Array.isArray(frame) ? frame : []) {
    const asin = String(row?.asin ?? '');
    if (asin && !unique.has(asin)) unique.set(asin, row);
  }
  return [...unique.values()]
    .map((row) => ({row, score: hashScore(seed, row.asin)}))
    .sort(
      (a, b) =>
        a.score - b.score ||
        Number(a.row.originalRank) - Number(b.row.originalRank) ||
        a.row.asin.localeCompare(b.row.asin),
    )
    .slice(0, n)
    .map((x) => x.row);
}
