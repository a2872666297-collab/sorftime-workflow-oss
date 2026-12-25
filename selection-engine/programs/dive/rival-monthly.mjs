// programs/dive/rival-monthly.mjs — 同月对比：它自己 vs 同款 vs 整类目（从 dive/flow.mjs 拆出）
import {guardedCall} from '../../platforms/core/budget.mjs';
import {normalizeTrendPoints} from '../../economics/sales-caliber.mjs';

/**
 * 同月对比（2026-12-10 补，用户定调"这本来就该是深挖的内容"）：
 * 只看它自己的销量序列，分不清"在涨"是季节/大盘，还是它自己在抢量。这里把三样并排放：
 * 它自己、同款前几名、整类目，都比最后两个完整月的增幅。
 * 成本：1 次类目走势 + 最多 3 次单品走势；哪一条失败就少一格，不拖垮这一节。
 */
export async function compareRivalMonthly({
  asin,
  selfSeries = [],
  rows = [],
  node = null,
  site = 'US',
  asOf = null,
} = {}) {
  const self = normalizeTrendPoints(selfSeries ?? []);
  // asOf 可能是 Date、也可能是 'yyyy-MM' 串：Date 直接 String() 会变成 "Wed Dec 10 ..."，
  // 拿前 7 位当月份就会把 12 月也当成"已完成的月"（第一次真跑就是这么把同款全取成"缺"的）。
  const current = (
    asOf instanceof Date ? asOf.toISOString().slice(0, 7) : String(asOf ?? new Date().toISOString().slice(0, 7))
  ).slice(0, 7);
  const months = [...new Set(self.map((p) => p.period))]
    .filter((m) => m < current)
    .sort()
    .slice(-2);
  if (months.length < 2) return null;
  const take = (pts) => months.map((m) => pts.find((p) => p.period === m)?.sales ?? null);
  const growth = (vals) =>
    vals[0] && vals[1] !== null && vals[0] > 0 ? Math.round(((vals[1] - vals[0]) / vals[0]) * 1000) / 10 : null;
  const flatToPoints = (raw) => {
    const flat = raw?.data?.data ?? raw?.data ?? [];
    const pts = [];
    if (!Array.isArray(flat)) return pts;
    for (let i = 0; i + 1 < flat.length; i += 2) {
      const m = String(flat[i]);
      // 接口回 '202610'，而 normalizeTrendPoints 统一成 '2026-10'；两种不统一就会整列取空
      // （第一次真跑同款全"缺"就是这个：月份格式对不上）。
      if (/^\d{6}$/.test(m)) pts.push({period: `${m.slice(0, 4)}-${m.slice(4)}`, sales: Number(flat[i + 1])});
    }
    return normalizeTrendPoints(pts);
  };
  const selfVals = take(self);
  // 同款 3 条 + 类目走势彼此独立：以前一条等完再下一条，最坏串行 4 个慢请求。
  // 2026-12-16 改成同时发、各自 catch：一条失败仍只少一格，不影响其余结果。
  const rivalRows = (rows ?? []).filter((x) => x?.asin && String(x.asin) !== String(asin)).slice(0, 3);
  const rivalJobs = rivalRows.map(async (r) => {
    try {
      const raw = await guardedCall('product_trend', {asin: String(r.asin), amz_site: site, type: 'SalesVolume'});
      return {
        asin: String(r.asin),
        title: r.title ?? null,
        reviews: r.rating_count ?? null,
        values: take(flatToPoints(raw)),
      };
    } catch {
      return null; /* 单条失败不影响这一节 */
    }
  });
  const categoryJob = node
    ? (async () => {
        try {
          return take(
            flatToPoints(await guardedCall('category_trend', {node_id: String(node), amz_site: site, trend_index: 0})),
          );
        } catch {
          return null; /* 没类目走势就只比同款 */
        }
      })()
    : Promise.resolve(null);
  const [rivalResults, categoryValues] = await Promise.all([Promise.all(rivalJobs), categoryJob]);
  const rivals = rivalResults.filter(Boolean);
  let category = null;
  if (node) category = categoryValues;
  const gSelf = growth(selfVals);
  const rivalGs = rivals
    .map((r) => growth(r.values))
    .filter((x) => x !== null)
    .sort((a, b) => a - b);
  const gRival = rivalGs.length ? rivalGs[Math.floor(rivalGs.length / 2)] : null;
  const gCat = category ? growth(category) : null;
  let verdict = null;
  const pctText = (x) => (x === null || x === undefined ? '没取到' : `${x}%`);
  if (gSelf !== null) {
    if (gRival !== null && gSelf <= Math.max(gRival, 0) * 1.5) {
      verdict = `同款也在涨（同款中位 ${gRival}%）：这一波主要是季节或大盘推的，备货要按淡季算`;
    } else if (gCat !== null && gSelf <= Math.max(gCat, 0) * 1.5) {
      verdict = `跟着整类目涨（类目 ${gCat}%），不是它自己的本事`;
    } else {
      verdict = `它自己涨 ${pctText(gSelf)}，同款 ${pctText(gRival)}、类目 ${pctText(gCat)}：像在抢量；但基数小，数字容易飘`;
    }
  }
  return {
    months,
    self: selfVals,
    rivals,
    category,
    growth: {self: gSelf, rivalMedian: gRival, category: gCat},
    verdict,
  };
}
