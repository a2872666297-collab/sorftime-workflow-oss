// shopee/trend.mjs — Shopee 趋势解析（category_trend 与 product_trend 同格式）
//
// 实测事实（2026-11-24，fixtures/shopee.category_trend.water-bottles.json）：
//   `shopee_category_trend` 回 {doc:{_note}, data:[...]}，data 是**扁平交错数组 [YYYYMMDD, value, ...]**；
//   日期是**整数**（20241201），不是 ISO 字符串也不是字符串数字；值是 float。
//   doc 只有一句 _note，没有逐字段说明（所以维度语义只能靠请求的 trend_index 自己记）。
//   product_trend 按端点文档（2026-10-10 实测）同格式，因此共用这一个解析器。
import {num} from '../core/schema.mjs';
import {seriesSummary} from '../core/series-summary.mjs';
export {seriesSummary};

/** 20241201 → "2024-12-01"；认不出的日期返回 null（不猜） */
export function formatShopeeDate(v) {
  const s = String(v ?? '').trim();
  if (!/^\d{8}$/.test(s)) return null;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/** 扁平交错数组 → [{date, value}]；奇数长度 = 回包截断，直接抛错 */
export function parseShopeeSeries(raw) {
  const arr = Array.isArray(raw) ? raw : raw?.data;
  if (!Array.isArray(arr)) throw new Error('Shopee 趋势回包未返回数组');
  if (arr.length % 2 !== 0) throw new Error(`Shopee 趋势数组长度为奇数（${arr.length}），无法成对解析`);
  const points = [];
  for (let i = 0; i < arr.length; i += 2) {
    points.push({date: formatShopeeDate(arr[i]), value: num(arr[i + 1])});
  }
  return points;
}

/**
 * shopee_product_trend 的月销量（2026-11-27 实调验证）。
 * 实测回包 data：sale_count_trend = **近 30 天滚动销量**的日点（724 项 = 362 天），
 *                sale_total_count_trend = 累计销量的日点，review_count_trend / star_trend = 月点。
 * 滚动的 30 天值不能按月求和（会重复计数）；月销量 = 累计销量在"当月最后一个点"减"上月最后一个点"。
 * 第一个月份没有上月基数 → 不出；累计序列缺失时退回"月内滚动值的平均"（近似，标 approx）。
 * @returns {{points: {period:string, sales:number}[], basis:'cumulative-delta'|'rolling-mean'}}
 */
/**
 * 扁平交错数组 → [{date:'YYYY-MM-DD', value}]，日期两种格式都认：
 * 类目趋势是整数 YYYYMMDD，商品趋势是 "YYYY-MM-DD" 字符串（2026-11-27 实调）。奇数长度 = 回包截断，抛错。
 */
export function parseShopeeDaily(arr, label = 'shopee trend') {
  if (!Array.isArray(arr)) throw new Error(`${label} 未返回数组`);
  if (arr.length % 2 !== 0) throw new Error(`${label} 数组长度为奇数（${arr.length}），无法成对解析`);
  const points = [];
  for (let i = 0; i < arr.length; i += 2) {
    const raw = String(arr[i] ?? '').trim();
    const date = formatShopeeDate(raw) ?? (/^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null);
    points.push({date, value: num(arr[i + 1])});
  }
  return points;
}

/**
 * shopee_product_trend 的月销量（2026-11-27 实调验证）。
 * 实测回包 data：sale_count_trend = **近 30 天滚动销量**的日点（724 项 = 362 天），
 *                sale_total_count_trend = 累计销量的日点，review_count_trend / star_trend = 月点。
 * 滚动的 30 天值不能按月求和（会重复计数）；月销量 = 累计销量在"当月最后一个点"减"上月最后一个点"。
 * 第一个月份没有上月基数 → 不出；累计序列缺失时退回"月内滚动值的平均"（近似，标 approx）。
 * @returns {{points: {period:string, sales:number}[], basis:'cumulative-delta'|'rolling-mean'}}
 */
export function monthlySalesFromTrend(raw) {
  const d = raw?.data ?? raw;
  if (!d || typeof d !== 'object') throw new Error('shopee_product_trend 的 data 不是对象');
  if (Array.isArray(d.sale_total_count_trend)) {
    const lastByMonth = new Map();
    for (const p of parseShopeeDaily(d.sale_total_count_trend, 'shopee_product_trend.sale_total_count_trend')) {
      if (p.date === null || p.value === null) continue;
      const month = p.date.slice(0, 7);
      // 序列按日期升序：后写的覆盖先写的，留下的是该月最后一个点
      if (!lastByMonth.has(month) || lastByMonth.get(month).date <= p.date) lastByMonth.set(month, p);
    }
    const months = [...lastByMonth.keys()].sort();
    if (months.length >= 2) {
      const points = [];
      for (let i = 1; i < months.length; i += 1) {
        points.push({
          period: months[i],
          sales: Math.max(0, Math.round(lastByMonth.get(months[i]).value - lastByMonth.get(months[i - 1]).value)),
        });
      }
      return {points, basis: 'cumulative-delta'};
    }
  }
  const byMonth = new Map();
  for (const p of parseShopeeDaily(d.sale_count_trend, 'shopee_product_trend.sale_count_trend')) {
    if (p.date === null || p.value === null) continue;
    const month = p.date.slice(0, 7);
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month).push(p.value);
  }
  return {
    points: [...byMonth.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([period, xs]) => ({period, sales: Math.round(xs.reduce((a, b) => a + b, 0) / xs.length)})),
    basis: 'rolling-mean',
  };
}
