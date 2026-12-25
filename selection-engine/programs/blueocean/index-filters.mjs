// index-filters.mjs — 隐赚榜（potential_product）服务端筛选参数（2026-12-24）
//
// 由头：2026-12-23 诊断发现扫描默认不传 price_min/max、month_sales_volume_min 根本没接线，
// 隐赚榜先把大批低价小配件、上架多年的老品、月销不达标的品拉回来，再在本地淘汰——榜的积分花了，货却注定被砍。
// 这里只负责算出「这次实际要传给接口的参数」并渲染报告口径；不改本地任何硬门。
// 口径（自定线）：未显式指定时，服务端筛选跟随本轮生效的品级线（P_PRICE_* / P_SALES_*）；
// --index-price-min/--index-price-max 仍可单独覆盖（0 = 这一项不传）。销量只跟随，不另设覆盖参数。

const num = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

/**
 * @param {{effective?: {priceMin?:number|null, priceMax?:number|null, salesMin?:number|null, salesMax?:number|null},
 *          overrides?: {priceMin?:number|null, priceMax?:number|null}, modes?: {priceBand?:string, salesBand?:string}}} [opts]
 * @returns {{priceMin:number, priceMax:number, salesMin:number, salesMax:number, args:object}}
 */
export function resolveIndexFilters({effective = {}, overrides = {}, modes = {}} = {}) {
  const pick = (override, active) => {
    const o = num(override);
    if (o !== null) return Math.max(0, o);
    const e = num(active);
    return e !== null && e > 0 ? e : 0;
  };
  // 入口策略把售价带/月销带标成 soft（只打标签、不淘汰）时，接口层不能把它当硬筛先砍掉。
  const priceHard = modes.priceBand !== 'soft';
  const salesHard = modes.salesBand !== 'soft';
  const priceMin = priceHard ? pick(overrides.priceMin, effective.priceMin) : 0;
  const priceMax = priceHard ? pick(overrides.priceMax, effective.priceMax) : 0;
  let salesMin = salesHard ? pick(overrides.salesMin, effective.salesMin) : 0;
  let salesMax = salesHard ? pick(overrides.salesMax, effective.salesMax) : 0;
  if (salesMin > 0) salesMin = Math.ceil(salesMin);
  if (salesMax > 0) salesMax = Math.floor(salesMax);
  if (salesMax > 0 && salesMin > salesMax) salesMax = 0;
  return {
    priceMin,
    priceMax,
    salesMin,
    salesMax,
    // 实际 spread 进 potential_product 请求的键（0 / 空值不传）
    args: {
      ...(priceMin > 0 ? {price_min: priceMin} : {}),
      ...(priceMax > 0 ? {price_max: priceMax} : {}),
      ...(salesMin > 0 ? {month_sales_volume_min: salesMin} : {}),
      ...(salesMax > 0 ? {month_sales_volume_max: salesMax} : {}),
    },
  };
}

/**
 * 一行报告口径：让读者能核对本轮到底把哪些服务端筛选传给了 potential_product。
 * @param {{priceMin?:number, priceMax?:number, salesMin?:number, salesMax?:number}|null|undefined} filters
 * @param {string} [CUR]
 * @returns {string|null}
 */
export function indexFilterReportLine(filters, CUR = '$') {
  if (!filters || typeof filters !== 'object') return null;
  const pMin = Number(filters.priceMin) || 0;
  const pMax = Number(filters.priceMax) || 0;
  const sMin = Number(filters.salesMin) || 0;
  const sMax = Number(filters.salesMax) || 0;
  if (!pMin && !pMax && !sMin && !sMax) return '隐赚榜服务端筛选：这一轮没传（本地仍按品级线判）';
  const parts = [];
  if (pMin && pMax) parts.push(`价格 ${CUR}${pMin}–${CUR}${pMax}`);
  else if (pMin) parts.push(`价格 ≥ ${CUR}${pMin}`);
  else if (pMax) parts.push(`价格 ≤ ${CUR}${pMax}`);
  if (sMin && sMax) parts.push(`月销 ${sMin}–${sMax}`);
  else if (sMin) parts.push(`月销 ≥ ${sMin}`);
  else if (sMax) parts.push(`月销 ≤ ${sMax}`);
  return `隐赚榜服务端筛选（potential_product 实传）：${parts.join('、')}｜默认跟着本轮生效的品级线走，--index-price-min/max 可单独覆盖`;
}

/** 报告用：有内容才返回 [line, '']。 */
export function indexFilterReportLines(filters, CUR = '$') {
  const line = indexFilterReportLine(filters, CUR);
  return line ? [`- ${line}`, ''] : [];
}
