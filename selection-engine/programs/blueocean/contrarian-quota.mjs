// contrarian-quota.mjs — 逆势类目小配额（2026-12-24 用户批准）
//
// 由头：2026-12-23 诊断发现「类目一票否决」连坐——类目同比为负，整个类目里上架≤24月、月销≥100 的品全不进池；
// 被拦的 58 个类目里有 180 个年轻过百销品。大盘下跌不等于里头的新链接起不来（结构性换血）。
// 口径（自定线，--contrarian-quota 可改，0 = 关）：
//   · 主通道照旧：类目闸全过才进 passed；
//   · 另开一个小配额，只放「只输在类目同比这一项」的类目（同比跌破线，或轻微负增长但没有增长的兄弟类目）；
//     近 3 月仍跌/缺数据/兄弟数据缺、走势没查到、前三份额/进入余量/强季节/死水未过的一律不放；
//   · 名额按「便宜字段能过品级线的榜上行数」排，多的先放（只是排序，不是判定）；
//   · 放进来的类目打 contrarian 标记；里面的品照旧过全部品级/入口硬门，报告单列并写同比为负。
import {ageMonthsOf} from './rules.mjs';

export const CONTRARIAN_DEFAULT_QUOTA = 5;
// 只认 trendVerdict 的结构化 code，不再拿中文原因字符串做语义判断。
// yoy_below_min = 同比 < -5%；no_sibling_growth = 轻微负增长但没有增长的兄弟类目（trendVerdict 的口径）。
export const CONTRARIAN_TREND_CODES = new Set(['yoy_below_min', 'no_sibling_growth']);
const n = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

/** 是否「只输在类目同比这一项」：走势真的查到了+结构化 code 在允许集合+why 只有这一条。 */
export function isTrendOnlyBlocked(m) {
  if (!m || m.trend?.ok !== true) return false;
  if (!CONTRARIAN_TREND_CODES.has(m.trendCode)) return false;
  const why = Array.isArray(m.why) ? m.why.filter(Boolean) : [];
  return why.length === 1;
}

/** 仅作配额排序的粗略计数：榜上行在价格/月销/上架/评分/评论上像不像一个可达标的候选（不代替任何硬门判定）。 */
export function cheapRowCount(rows, limits = {}) {
  const salesMin = n(limits.salesMin);
  const salesMax = n(limits.salesMax);
  const priceMin = n(limits.priceMin);
  const priceMax = n(limits.priceMax);
  const ageMaxMonths = n(limits.ageMaxMonths);
  const ratingMin = n(limits.ratingMin);
  const reviewMax = n(limits.reviewMax);
  const now = limits.now ?? new Date();
  let count = 0;
  for (const r of rows ?? []) {
    const price = n(r?.price);
    const sales = n(r?.monthly_sales_volume);
    if (price === null || sales === null) continue;
    if (salesMin !== null && salesMin > 0 && sales < salesMin) continue;
    if (salesMax !== null && salesMax > 0 && sales > salesMax) continue;
    if (priceMin !== null && priceMin > 0 && price < priceMin) continue;
    if (priceMax !== null && priceMax > 0 && price > priceMax) continue;
    if (ageMaxMonths !== null && ageMaxMonths > 0) {
      const age = ageMonthsOf(r?.online_date, {now});
      if (age === null || age > ageMaxMonths) continue;
    }
    if (ratingMin !== null && ratingMin > 0) {
      const rating = n(r?.ratings);
      if (rating === null || rating < ratingMin) continue; // 缺数不当 0，不算达标行
    }
    if (reviewMax !== null && reviewMax > 0) {
      const reviews = n(r?.rating_count);
      if (reviews === null || reviews > reviewMax) continue; // 缺数不当 0
    }
    count += 1;
  }
  return count;
}

/**
 * 从 blocked 里挑出至多 quota 个逆势类目（不修改入参）。
 * @returns {Array<{market:object, cheapRows:number}>}
 */
export function pickContrarianMarkets(blocked = [], opts = {}) {
  const quota = opts.quota ?? opts.CONTRARIAN_QUOTA ?? CONTRARIAN_DEFAULT_QUOTA;
  const q = Math.max(0, Math.floor(Number(quota) || 0));
  if (!q) return [];
  // 对应的入口带是 soft（只打标签不淘汰）时，排序计数也不拿它当资格用（缺数/软线不能当硬线）。
  const modes = opts.POLICY?.entryGateModes ?? opts.modes ?? {};
  const limits = {
    salesMin: modes.salesBand === 'soft' ? null : (opts.salesMin ?? opts.P_SALES_MIN),
    salesMax: modes.salesBand === 'soft' ? null : (opts.salesMax ?? opts.P_SALES_MAX),
    priceMin: modes.priceBand === 'soft' ? null : (opts.priceMin ?? opts.P_PRICE_MIN),
    priceMax: modes.priceBand === 'soft' ? null : (opts.priceMax ?? opts.P_PRICE_MAX),
    ageMaxMonths: opts.ageMaxMonths ?? opts.P_AGE_MAX_MONTHS,
    ratingMin: opts.ratingMin ?? opts.P_RATING_MIN,
    reviewMax: opts.reviewMax ?? opts.P_REVIEW_MAX,
    now: opts.now,
  };
  const picked = [];
  for (const m of blocked) {
    if (!isTrendOnlyBlocked(m)) continue;
    const cheapRows = cheapRowCount(m.rows, limits);
    if (cheapRows > 0) picked.push({market: m, cheapRows});
  }
  picked.sort(
    (a, b) =>
      b.cheapRows - a.cheapRows ||
      (b.market.hits ?? 0) - (a.market.hits ?? 0) ||
      String(a.market.nodeId ?? '').localeCompare(String(b.market.nodeId ?? '')),
  );
  return picked.slice(0, q);
}

/** 过闸类目按「最弱那一项余量」排（2026-12-10 用户定调），原样从 run-discovery 抽出。 */
export function sortPassedByWeakest(
  passed = [],
  {trendMin = 0, top3Max = 50, headroomMin = 10, marginOver, marginUnder, rankOf, weakestOf, log = () => {}} = {},
) {
  const yoyMargin = (yoy) =>
    yoy === null || yoy === undefined || !Number.isFinite(Number(yoy))
      ? null
      : Math.round(((Number(yoy) - trendMin) / 10) * 1000) / 1000;
  const marketMargins = (m) => [
    {name: '进入余量', value: marginOver(m.headroomPct, headroomMin)},
    {name: '前三集中度', value: marginUnder(m.top3ProductShare, top3Max)},
    {name: '类目同比', value: yoyMargin(m.trend?.yoy)},
  ];
  for (const m of passed) {
    m.rank = rankOf(marketMargins(m));
    m.weakest = weakestOf(marketMargins(m));
  }
  passed.sort(
    (a, b) =>
      (a.marketRisks?.length ?? 0) - (b.marketRisks?.length ?? 0) ||
      (b.rank.weak ?? -9) - (a.rank.weak ?? -9) ||
      b.hits - a.hits,
  );
  if (passed.length) {
    log('   过闸类目按短板排序（最弱那一项余量）：');
    for (const m of passed) {
      log(`     ${m.weakest ? `${m.weakest.name} 余 ${m.weakest.value}` : '判不了'}  ${m.name}`);
    }
  }
  return passed;
}
