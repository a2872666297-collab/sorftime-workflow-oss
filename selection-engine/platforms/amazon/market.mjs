// amazon/market.mjs — 类目市场 → marketRecord
// 两个数据源各管一段，不重叠：
//   category_search_from_product_name → 名字反查 node_id + 集中度/中国卖家占比/新品占比
//   category_report                  → 退货率/转化率/利润分布/上架时长（利润侧锚点）
// 这样分工的原因：category_search 便宜且能做种子发现；category_report 才有利润字段。
import {marketRecord, num, int, pct, money, provenance} from '../core/schema.mjs';
import {entryHeadroom} from '../../analyzers/entry-headroom.mjs';

/**
 * category_report 的 category_products_price 是裸数组，
 * 文档只说"价格统计"。用两条独立证据交叉锁定顺序：
 *   1) 实测 node 3744031 该数组 [0]=17.78，category_search 同节点 average_price=17.74 → [0] 是均价
 *   2) 6 个值里 4.39 < 17.78 < 110.49 单调，且 0.54 < 8.45 < 70.73 单调 → 前三是价格、后三是利润
 * 断言失败即抛错：宁可报错也不要把利润当价格用。
 */
export function parsePriceProfitArray(arr) {
  if (!Array.isArray(arr) || arr.length !== 6) {
    throw new Error(`category_products_price 期望 6 个元素，实际 ${Array.isArray(arr) ? arr.length : typeof arr}`);
  }
  const [priceAvg, priceMin, priceMax, profitAvg, profitMax, profitMin] = arr.map((v) => num(v));
  const priceOk =
    priceMin !== null && priceMax !== null && priceAvg !== null && priceMin <= priceAvg && priceAvg <= priceMax;
  const profitOk =
    profitMin !== null && profitMax !== null && profitAvg !== null && profitMin <= profitAvg && profitAvg <= profitMax;
  if (!priceOk) throw new Error(`价格三元组不单调，顺序假设失效: ${JSON.stringify(arr)}`);
  if (!profitOk) throw new Error(`利润三元组不单调，顺序假设失效: ${JSON.stringify(arr)}`);
  return {priceMin, priceAvg, priceMax, profitMin, profitAvg, profitMax};
}

/**
 * sales_volume_change_rate_forecast 实测两种形态：
 *   字符串 "1月 43.04% 2月 -5.51%"
 *   数组   ["1月","43.04%","2月","-5.51%"]（标签与数值交替）
 * 统一成 [{month:1,pct:43.04},...]；格式不认识返回 null，不猜。
 */
export function parseForecast(v) {
  if (typeof v === 'string') {
    const out = [];
    const re = /(\d{1,2})月\s*(-?\d+(?:\.\d+)?)%/g;
    let m;
    while ((m = re.exec(v)) !== null) out.push({month: Number(m[1]), pct: Number(m[2])});
    return out.length ? out : null;
  }
  if (Array.isArray(v)) {
    const out = [];
    for (let i = 0; i < v.length; i++) {
      const m = String(v[i] ?? '').match(/^(\d{1,2})月$/);
      if (m) out.push({month: Number(m[1]), pct: pct(v[i + 1])});
    }
    return out.length ? out : null;
  }
  return null;
}

/** 把 category_report 的 data 归一化成 marketRecord 的组成部分 */
export function fromCategoryReport(raw, {platform = 'amazon', reviewCap = 500} = {}) {
  const d = raw?.data ?? raw;
  if (!d || !d.node_id) throw new Error('category_report 响应缺少 data.node_id');
  const economics = parsePriceProfitArray(d.category_products_price);

  // stars_list / ratings_list 是分层分布。
  // 2026-11-27 改：评论分档不再用写死的正则匹配 "1001+|501-1000"，改成按口径算——
  // 「评论 ≤cap 的品占类目月销多少」才是"新人还有没有位置"（见 analyzers/entry-headroom.mjs）。
  // cap 默认 500，与商品级 reviewMax 对齐；要换口径只改一个数，不用改正则。
  const starTotal = Array.isArray(d.stars_list)
    ? d.stars_list.reduce((s, x) => s + (num(x.monthly_sales_share) ?? 0), 0)
    : null;
  const headroom = entryHeadroom(d.ratings_list, {cap: reviewCap});
  const reviewHeavy = headroom.ok ? headroom.heavySalesPct : null;

  return marketRecord({
    platform,
    kind: 'category',
    id: String(d.node_id),
    name: d.category_name ?? null,
    currency: 'USD',
    locale: 'US',
    demand: {
      monthlySalesVolume: d.top100_monthly_sales_volume,
      monthlySalesAmount: d.top100_monthly_sales_amount,
      avgPrice: economics.priceAvg,
      productCount: d.category_product_number,
      availableProductCount: d.available_product_count,
      avgListingDays: d.avg_listing_days,
      productAgeAvgDays: d.product_age_avg_days,
    },
    competition: {
      top3ProductShare: d.top3_product_sales_volume_share,
      top3BrandShare: d.top3_brand_sales_volume_share,
      top3SellerShare: d.top3_seller_sales_volume_share,
      amazonOwnedShare: d.amazon_owned_sales_volume_share,
      brandCount: Array.isArray(d.brands_list) ? d.brands_list.length : null,
      sellerCount: Array.isArray(d.sellers_list) ? d.sellers_list.length : null,
      // 评论 >cap 的 listing 吃掉多少销量：越高越难挤进去
      reviewHeavyShare: reviewHeavy,
      // 反过来看：评论 ≤cap 的品能分到多少销量 = 新人余量（2026-11-27 新增）
      reviewHeadroomPct: headroom.ok ? headroom.lowReviewSalesPct : null,
      reviewHeadroomTier: headroom.tier?.key ?? null,
      reviewHeadroomNote: headroom.note,
      starShareTotal: starTotal,
    },
    quality: {
      returnRate: d.return_rate,
      conversionRate: d.conversion_rate,
      orderRate: d.order_rate,
    },
    economics,
    growth: {
      forecast: parseForecast(d.sales_volume_change_rate_forecast),
    },
    raw: d,
    provenance: provenance('category_report', {node_id: String(d.node_id)}),
  });
}

/** 把 category_search_from_product_name 的单条结果合并进已有 marketRecord（补集中度/中国卖家占比） */
export function mergeCategorySearch(rec, row) {
  if (!row) return rec;
  // 2026-11-30 修：只允许合并"同一个 node"的搜索结果。
  // 以前 fetchMarket 在找不到同 node 时会退到 hits.data[0]，把**另一个类目**的
  // 中国卖家占比 / 新品占比 / 名字整段盖过来（实测：Soft-Sided Carriers 被写成 Space Saver Bags，
  // 中国卖家占比也被换掉）。名字可以缺，不能拿别人的数据补。
  if (String(row.node_id ?? '') !== String(rec.id ?? '')) return rec;
  rec.demand.monthlySalesVolume ??= int(row.top100_monthly_sales_volume);
  rec.demand.monthlySalesAmount ??= money(row.top100_monthly_sales_amount);
  rec.demand.avgPrice ??= money(row.average_price);
  rec.competition.avgStar ??= num(row.average_star_rating);
  rec.competition.avgReviewCount ??= int(row.average_review_count);
  rec.competition.top3ProductShare ??= pct(row.top3_product_sales_share);
  rec.competition.top3BrandShare ??= pct(row.top3_brand_sales_share);
  rec.competition.top3SellerShare ??= pct(row.top3_seller_sales_share);
  rec.competition.newProduct3mShare = pct(row.new_product_3m_sales_share);
  rec.competition.chinaSellerShare = pct(row.china_seller_share);
  rec.competition.amazonOwnedShare ??= pct(row.amazon_owned_sales_share);
  rec.name ??= row.category_name ?? null;
  rec.platformPeakSeason = row.peak_season ?? null;
  return rec;
}
