// walmart/trend.mjs — Walmart 历史趋势解析
//
// 实测事实（2026-11-24，fixtures/walmart.product_trend.19400063.sales-volume.json）：
//   1. `walmart_product_trend_by_product_id` **没有 {doc,data} 包裹**，直接返回一个裸数组；
//   2. 数组是扁平的 [date, value, date, value, ...]（730 项 = 365 个日度点）；
//   3. date 是字符串 "YYYY-MM-DD"，value 是**字符串数字**（"3570"），必须过 schema.num()；
//   4. trend_type 必传英文枚举（SalesVolume/SalesAmount/Price/Rank/Reviews/Star），传中文或不传服务端报错。
import {num} from '../core/schema.mjs';
import {seriesSummary} from '../core/series-summary.mjs';
export {seriesSummary};

export const TREND_TYPES = ['SalesVolume', 'SalesAmount', 'Price', 'Rank', 'Reviews', 'Star'];

/**
 * 扁平交错数组 → [{date, value}]。
 * 长度必须是偶数，奇数长度说明服务端回包截断，宁可抛错也不丢最后一对。
 */
export function parseFlatSeries(raw) {
  // 回包有三种形状，都要认（2026-12-08 真跑留痕）：裸数组；{doc, data: [...]}；
  // 以及 12-07 起出现的 {doc, data: {code: 0, data: [...]}}（多套一层）。只认前两种 = 走势全部"取数失败"
  let arr = Array.isArray(raw) ? raw : raw?.data;
  if (!Array.isArray(arr) && arr && typeof arr === 'object' && Array.isArray(arr.data)) arr = arr.data;
  if (!Array.isArray(arr))
    throw new Error(
      'walmart_product_trend_by_product_id 没认出回包形状（既不是扁平数组，也不是 {data: [...]} 或 {data: {code, data: [...]}}）',
    );
  if (arr.length % 2 !== 0) throw new Error(`趋势数组长度为奇数（${arr.length}），无法成对解析`);
  const points = [];
  for (let i = 0; i < arr.length; i += 2) {
    const date = arr[i] == null ? null : String(arr[i]);
    points.push({date, value: num(arr[i + 1])});
  }
  return points;
}

/** 趋势摘要：给监控阶段用；缺值的点不参与 min/max/avg，但仍保留在 points 里 */
