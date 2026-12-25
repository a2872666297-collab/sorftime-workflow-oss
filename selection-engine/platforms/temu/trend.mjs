// temu/trend.mjs — Temu 商品月度趋势解析
//
// 实测事实（2026-11-27 真实调用 temu_product_trend，product_id 606597539559600）：
//   回 {doc, data:{product_id, sale_count_trend, cumulative_sale_count_trend, sale_amount_trend, avg_price_trend,
//   review_count_trend, star_trend}}；每个指标是**扁平交错数组** ["2026-09", null, "2026-10", 9000, "2026-11", 34100]，
//   周期是 "YYYY-MM"（月度），值可以是 null（该月没采到），不能当 0。
//   口径（doc 原文）：sale_count_trend = Monthly sales count trend。
import {num} from '../core/schema.mjs';

/** temu_product_trend 的指标（实调回包的全部键，product_id 除外） */
export const TEMU_TREND_METRICS = Object.freeze([
  'sale_count_trend',
  'cumulative_sale_count_trend',
  'sale_amount_trend',
  'avg_price_trend',
  'review_count_trend',
  'star_trend',
]);

/** 扁平交错数组 → [{period:'YYYY-MM', value}]；奇数长度 = 回包截断，宁可抛错也不丢最后一对 */
export function parseTemuSeries(arr, label = 'temu_product_trend') {
  if (!Array.isArray(arr)) throw new Error(`${label} 未返回数组`);
  // 2026-12-02 实跑：review_count_trend 回包长度是奇数（末尾可能多一个 null）——
  // 不能因为一个指标残缺就把整条趋势链条抛掉；按成对解析，落单的尾巴忽略。
  const points = [];
  for (let i = 0; i + 1 < arr.length; i += 2) {
    const period = arr[i] === null || arr[i] === undefined ? null : String(arr[i]);
    if (!/^\d{4}-\d{2}$/.test(period ?? '')) continue;
    points.push({period, value: num(arr[i + 1])});
  }
  return points;
}

/** temu_product_trend → {productId, metrics:{名:点[]}} */
export function parseTemuTrend(raw) {
  const d = raw?.data ?? raw;
  if (!d || typeof d !== 'object' || Array.isArray(d)) {
    throw new Error('temu_product_trend 的 data 不是对象（预期 6 条月度扁平交错数组）');
  }
  const metrics = {};
  for (const key of TEMU_TREND_METRICS) {
    if (Array.isArray(d[key])) metrics[key] = parseTemuSeries(d[key], `temu_product_trend.${key}`);
  }
  if (!Object.keys(metrics).length) throw new Error('temu_product_trend 的 data 里没有任何趋势数组');
  return {productId: d.product_id === null || d.product_id === undefined ? null : String(d.product_id), metrics};
}

/** 月销量 [{period, sales}]：只留有值的月份（null = 该月没采到，不补 0） */
export function temuMonthlySales(raw) {
  return parseTemuTrend(raw)
    .metrics.sale_count_trend.filter((p) => p.value !== null)
    .map((p) => ({period: p.period, sales: p.value}));
}
