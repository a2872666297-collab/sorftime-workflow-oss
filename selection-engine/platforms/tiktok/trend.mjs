// tiktok/trend.mjs — TikTok 趋势解析
//
// 实测事实（2026-11-24 真实调用，夹具见 fixtures/）：
//
// 1. `tiktok_category_trend` 回 {doc:{_note}, data:[...]}，data 是**裸扁平交错数组**
//    `[YYYYMMDD, value, YYYYMMDD, value, ...]`，日期是**整数**（20251019），不是 ISO 字符串。
//    这次实测 data 有 116 项 = 58 个点（每 5–7 天一个点），不是接口 doc._note 里写的"截断到前 6 个点"。
//    → 以 data 为准，别按 doc._note 的长度假设写死。
// 2. `tiktok_product_trend` 的 data 是**对象**（不是数组），每个指标各自是一条扁平交错数组：
//    sale_count_trend / cumulative_sale_count_trend / sale_amount_trend / avg_price_trend /
//    review_count_trend / star_trend / video_count_trend / influencer_count_trend。
//    周期标签是字符串：type=2（月更）为 "yyyy-MM"，type=1（周更）为 "yyyy-MM 第WW周"；
//    值可以是 **null**（该周期没采到），不能当 0。
// 3. `avg_price_trend` 只在均价发生变化时记录一个点，最后一条代表记录截止期 →
//    相邻两点之间的空白不是"价格消失"，做差分/环比时不能把标签当连续周期硬算。
//
// 旧代码踩坑记录（已删的 store.mjs、collect-category-stats.mjs）：
//   把 `[date,value,...]` 当二维数组读会把日期和数值拆错位；整数日期直接 String() 也不对
//   （会得到 20251019 而不是 2025-10-19）。这里统一成显式解析器，并用测试钉住。
import {num} from '../core/schema.mjs';
import {seriesSummary} from '../core/series-summary.mjs';
export {seriesSummary};

/**
 * `tiktok_category_trend` 的 trend_index 枚举（来自工具 schema，34 个维度）。
 * 只有 0 号维度（monthly sales count）本轮抓了真实夹具；其余维度语义按 schema 声明，
 * 未逐个调用验证 → fromCategoryTrendEntries 会在 provenance 里标 verifiedDimensions。
 */
export const CATEGORY_TREND_INDEX = {
  0: 'MonthlySalesCount',
  1: 'MonthlySalesCountMom',
  2: 'MonthlySalesAmount',
  3: 'MonthlySalesAmountMom',
  4: 'WeeklySalesCount',
  5: 'WeeklySalesCountWow',
  6: 'WeeklySalesAmount',
  7: 'WeeklySalesAmountWow',
  8: 'CumulativeSalesCount',
  9: 'AveragePrice',
  10: 'AveragePriceMom',
  11: 'MedianPrice',
  12: 'MedianPriceMom',
  13: 'AverageReviewCount',
  14: 'AverageStarRating',
  15: 'Top10ProductMonthlySalesShare',
  16: 'Top10ProductWeeklySalesShare',
  17: 'Top10SellerMonthlySalesShare',
  18: 'Top10SellerWeeklySalesShare',
  19: 'NewProductCount3m',
  20: 'NewProductMonthlySalesCount3m',
  21: 'NewProductMonthlySalesAmount3m',
  22: 'NewProductAveragePrice3m',
  23: 'NewProductMonthlySalesShare3m',
  24: 'NewProductAverageStar3m',
  25: 'NewProductAverageReviewCount3m',
  26: 'NewProductCount6m',
  27: 'NewProductMonthlySalesCount6m',
  28: 'NewProductMonthlySalesAmount6m',
  29: 'NewProductAveragePrice6m',
  30: 'NewProductMonthlySalesShare6m',
  31: 'NewProductAverageStar6m',
  32: 'NewProductAverageReviewCount6m',
  33: 'AverageVariationCount',
};

export const CATEGORY_TREND_INDEX_VALUES = Object.keys(CATEGORY_TREND_INDEX).map(Number);

/**
 * `tiktok_product_trend` 的 type：1=周更（消耗 10 点）、2=月更（默认，5 点）。
 * 非此二值服务端会报错，本地先拦，省一次调用。
 */
export const PRODUCT_TREND_TYPES = {1: 'weekly', 2: 'monthly'};

/** 商品趋势的 8 个指标（实测 data 的全部键，product_id 除外） */
export const PRODUCT_TREND_METRICS = [
  'sale_count_trend',
  'cumulative_sale_count_trend',
  'sale_amount_trend',
  'avg_price_trend',
  'review_count_trend',
  'star_trend',
  'video_count_trend',
  'influencer_count_trend',
];

/**
 * TikTok 的日期字段：类目趋势是整数 YYYYMMDD；商品/其他接口可能是 ISO 字符串。
 * 认不出时返回 null（不猜、不 String() 硬转）。
 */
export function formatTiktokDate(v) {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim();
  if (/^\d{8}$/.test(s)) {
    const y = Number(s.slice(0, 4));
    const m = Number(s.slice(4, 6));
    const d = Number(s.slice(6, 8));
    if (!y || m < 1 || m > 12 || d < 1 || d > 31) return null;
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return null;
}

/** 扁平交错数组的公共校验：必须是偶数长度（奇数 = 回包截断，宁可抛错也不丢最后一对） */
function assertPairs(arr, label) {
  if (!Array.isArray(arr)) throw new Error(`${label} 未返回数组`);
  if (arr.length % 2 !== 0) throw new Error(`${label} 数组长度为奇数（${arr.length}），无法成对解析`);
  return arr;
}

/**
 * `tiktok_category_trend` 的 data → [{date, value}]。
 * 日期转 "YYYY-MM-DD"；日期认不出时 date=null，但保留 rawDate 供排查。
 */
export function parseCategoryTrendSeries(raw) {
  const arr = assertPairs(Array.isArray(raw) ? raw : raw?.data, 'tiktok_category_trend');
  const points = [];
  for (let i = 0; i < arr.length; i += 2) {
    points.push({
      date: formatTiktokDate(arr[i]),
      rawDate: arr[i] ?? null,
      value: num(arr[i + 1]),
    });
  }
  return points;
}

/**
 * `tiktok_product_trend` 里单个指标的扁平交错数组 → [{label, value}]。
 * 标签保留原样（"2026-04" 或 "2026-04 第01周"）；null 值保留，不转 0。
 */
export function parseMetricSeries(arr, label = 'tiktok_product_trend') {
  const list = assertPairs(arr, label);
  const points = [];
  for (let i = 0; i < list.length; i += 2) {
    points.push({label: list[i] === null || list[i] === undefined ? null : String(list[i]), value: num(list[i + 1])});
  }
  return points;
}

/**
 * `tiktok_product_trend` → {productId, metrics:{名:点[]}, summaries:{名:摘要}}。
 * data 是对象而非数组；实测含 8 个指标。未知的数组字段也照常解析，不静默丢。
 */
export function parseProductTrend(raw) {
  const d = raw?.data ?? raw;
  if (!d || typeof d !== 'object' || Array.isArray(d)) {
    throw new Error('tiktok_product_trend 的 data 不是对象（预期 8 条扁平交错数组）');
  }
  const metrics = {};
  const summaries = {};
  for (const [key, value] of Object.entries(d)) {
    if (key === 'product_id') continue;
    if (!Array.isArray(value)) continue;
    metrics[key] = parseMetricSeries(value, `tiktok_product_trend.${key}`);
    summaries[key] = seriesSummary(metrics[key]);
  }
  if (!Object.keys(metrics).length) throw new Error('tiktok_product_trend 的 data 里没有任何趋势数组');
  return {
    productId: d.product_id === null || d.product_id === undefined ? null : String(d.product_id),
    metrics,
    summaries,
  };
}

/**
 * 趋势摘要：缺值点保留在 points 里但不参与统计。
 * latest 取"最后一个有值的点"，不是数组最后一项（尾部可能是 null）。
 */
