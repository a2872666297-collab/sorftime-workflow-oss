// amazon/index.mjs — Amazon 适配器（参考实现，其他平台照此形状）
// 为什么 Amazon 是先做的样板：45 个工具里既有市场需求、又有退货率/转化率/利润分布、
// 还有 CPC 与竞品广告结构，是唯一能用实测数据把"利润"算出来的平台。
import {guardedCall as callTool} from '../core/budget.mjs';
import {fromCategoryReport, mergeCategorySearch, parsePriceProfitArray, parseForecast} from './market.mjs';
import {
  fromProductSearch,
  fromVariationSalesTrend,
  fetchVariationSalesTrend,
  fromCustomersSay,
  fetchCustomersSay,
  fromCompetitorKeywords,
  fetchCompetitorKeywords,
  fromTrafficTerms,
  fetchTrafficTerms,
  fromRankingTrend,
  fetchRankingTrendByKeyword,
  fromProductSearchHistory,
  fetchProductHistory,
  parseRankPosition,
  normalizeRankType,
} from './product.mjs';
import {
  fromKeywordDetail,
  parseRange,
  parseSlotCompetition,
  parsePageEstimate,
  parseKeywordTrend,
  parseFlatTrend,
  normalizeKeywordRow,
  fromKeywordExtends,
  fromKeywordExtendsRow,
  fromKeywordList,
  fromKeywordListHistory,
  fromKeywordSearchFromName,
  fromKeywordSearchResults,
  nonZeroMoney,
  parseTop3Asin,
  parseBidArray,
  metric,
  rateMetric,
  fetchKeywordTrend,
  fetchKeywordExtends,
  fetchKeywordList,
  fetchKeywordListHistory,
  fetchKeywordSearchFromName,
  fetchKeywordSearchResults,
} from './keyword.mjs';
import {
  fromSellerRow,
  fromSellerSearch,
  fromSellerDetail,
  sellerProfileSignals,
  normalizeNationality,
  cleanAddress,
  fetchSellers,
  fetchSellerDetail,
  fetchSellerByName,
} from './seller.mjs';
import {
  fromCategorySearchRow,
  fromCategorySearch,
  fromCategoryNameSearch,
  fromLowPriceCategoryRow,
  fromLowPriceCategories,
  fromLowPriceProductRow,
  fromLowPriceProducts,
  fromExtendedProductRow,
  fromExtendedProducts,
  fromExtendedReport,
  fromSimilarFeatures,
  fromPotentialProducts,
  share,
  fetchCategoryKeywords,
  fetchCategoryNameSearch,
  fetchTopNodeCategories,
  fetchCategoriesBroadly,
  fetchLowPriceCategories,
  fetchLowPriceProducts,
  fetchExtendedProducts,
  fetchExtendedReport,
  fetchSimilarFeatures,
  fetchPotentialProducts,
} from './catalog.mjs';
import {summarizeAdStructure} from './ads.mjs';

export const notes =
  'Amazon 是唯一能实测到利润侧的平台：category_report 给退货率与利润分布，keyword_detail 给 CPC/点击转化/理论 ACOS/首页广告预算。' +
  'referral 佣金与 FBA 配送费不在 MCP 内，属 economics/config.mjs 假设，不得当实测。' +
  '卖家侧（seller_search/seller_detail）与类目发现侧（top_node/broadly/low_price/extended）也已接通，' +
  '其中宽类目搜索的数值是**字符串**、份额带 %，卖家 *_ratio 是百分数点（0.32=0.32%），不能与 pct() 混用。' +
  'product_report 服务端已于 2026-12-04 下架；单品分析要用 detail/content/reviews 组合。' +
  '2026-12-15 补：category_low_price_products（低价商城产品榜）/ variation_sales_trend（月销序列）/ ' +
  'category_voc、category_voc_basedata、product_financial_analysis、global_consumer_preference_analysis（分析指令与底数）。';

/** 本平台真实具备的能力（不虚报：没有 trend/content 之外的手段就不写） */
export function capabilities() {
  return [
    'market',
    'product',
    'trend',
    'keyword',
    'ads',
    'content',
    // 2026-11 补接的接口新增：找词 / 竞品尽调 / 买家声音 / 价格带 / 历史
    'keywordDiscovery',
    'seller',
    'voice',
    'pricing',
    'history',
    // CLI 独有两条（platforms/amazon/cli.mjs 实现，市场体检 --realtime / 单品深挖 --sales-history）
    'serp',
    'salesHistory',
  ];
}

// ---------- 真实调用 ----------

/**
 * 种子发现：只调 category_search_from_product_name。
 * 单独一个函数是为了避免走 fetchMarket 里那条"先拉 category_report"的路径——
 * 种子阶段还没有 node_id，先调 report 会白烧一次额度再失败。
 */
export async function fetchSeeds(keyword, {site = 'US'} = {}) {
  const raw = await callTool('category_search_from_product_name', {product_name: keyword, amz_site: site});
  return (raw?.data ?? []).map((row) => ({
    nodeId: String(row.node_id),
    name: row.category_name,
    monthlySalesVolume: row.top100_monthly_sales_volume,
    monthlySalesAmount: row.top100_monthly_sales_amount,
    avgPrice: row.average_price,
    top3ProductShare: row.top3_product_sales_share,
    chinaSellerShare: row.china_seller_share,
    amazonOwnedShare: row.amazon_owned_sales_share,
    newProduct3mShare: row.new_product_3m_sales_share,
    raw: row,
  }));
}

/** 类目市场：优先 category_report（含利润），可选叠加 category_search 的集中度 */
export async function fetchMarket(nodeId, {site = 'US', withSearch = true, keyword} = {}) {
  const report = await callTool('category_report', {node_id: String(nodeId), amz_site: site});
  const rec = fromCategoryReport(report, {platform: 'amazon'});
  // 只在有关键词时补搜集中度；而且只认 node 完全对得上的那条（2026-11-30 修：
  // 以前 keyword 为空也去搜，搜不到同 node 就退到第一条，把别的类目的名字和占比盖过来）
  if (withSearch && keyword) {
    const hits = await callTool('category_search_from_product_name', {product_name: keyword, amz_site: site});
    const row = (hits?.data ?? []).find((r) => String(r.node_id) === String(nodeId)) ?? null;
    mergeCategorySearch(rec, row);
  }
  return rec;
}

/** 关键词市场（利润侧核心） */
export async function fetchKeyword(keyword, {site = 'US'} = {}) {
  const raw = await callTool('keyword_detail', {keyword, keyword_support_site: site});
  return fromKeywordDetail(raw, {platform: 'amazon', keyword});
}

/** 商品列表 */
export async function fetchProducts({
  nodeId,
  keyword,
  site = 'US',
  page = 1,
  minSales,
  priceMin,
  priceMax,
  brand,
  sellerName,
} = {}) {
  const raw = await callTool('product_search', {
    amz_site: site,
    ...(nodeId ? {node_id: String(nodeId)} : {}),
    ...(keyword ? {keyword} : {}),
    ...(page ? {page} : {}),
    ...(minSales ? {month_sale_volume_range_min: minSales} : {}),
    ...(priceMin ? {price_range_min: priceMin} : {}),
    ...(priceMax ? {price_range_max: priceMax} : {}),
    ...(brand ? {brand} : {}),
    ...(sellerName ? {seller_name: sellerName} : {}),
  });
  return fromProductSearch(raw, {platform: 'amazon', site});
}

/** 竞品广告结构 */
export async function fetchAdStructure(asin, {site = 'US', page = 1} = {}) {
  const raw = await callTool('product_sp_ad_structure', {asin, site, page});
  const data = raw?.data ?? raw;
  // 实测：商品没有广告记录时，data 不是数组（可能是 "No data available." 字符串或 null）。
  // 这是"没有广告"这个有效业务信息，不是接口失败——直接抛错会让整条流水线误判成故障。
  if (!Array.isArray(data)) {
    return {
      asin,
      dataAvailable: false,
      campaignCount: 0,
      adGroupCount: 0,
      keywordCount: 0,
      campaigns: [],
      newestCampaigns: [],
      relatedAsins: [],
      reason: typeof data === 'string' ? data : '该商品没有广告记录（data 不是数组）',
      provenance: raw?.provenance ?? null,
    };
  }
  return summarizeAdStructure(data, {asin, site});
}

/** 商品趋势（销量/价格/排名/评论/星级） */
export async function fetchProductTrend(asin, {site = 'US', type = 'SalesVolume'} = {}) {
  const raw = await callTool('product_trend', {asin, amz_site: site, type});
  return raw?.data ?? raw;
}

/** 只取 listing 内容（主图 + 属性表）：供应链串联只需要这些，不必顺带拉评论省一次调用 */
export async function fetchProductContent(asin, {site = 'US'} = {}) {
  return callTool('product_content', {asin, amz_site: site});
}

/** listing 内容与买家关注点（卖点/痛点提炼用） */
export async function fetchContent(asin, {site = 'US'} = {}) {
  const [content, reviews] = await Promise.all([
    callTool('product_content', {asin, amz_site: site}),
    callTool('product_reviews', {asin, page: 1, amz_site: site}),
  ]);
  return {content: content?.data ?? content, reviews: reviews?.data ?? reviews};
}

// ---------- 工具类（无业务语义，直接包装） ----------

/** get_time：服务器时间，格式 yyyy-MM-dd HH:mm:ss（服务器本地时区，不带时区标记，别当 UTC 用） */
export function fromServerTime(raw) {
  const d = raw?.data ?? raw;
  return {currentTime: d?.current_time ?? null, raw: d};
}

export async function fetchServerTime() {
  const raw = await callTool('get_time', {});
  return fromServerTime(raw);
}

// 账户额度与平台无关：实现在 core/usage.mjs，这里留出口是为了不动老调用方
export {fromCreditUsage, fetchCreditLeft} from '../core/usage.mjs';

export {
  parsePriceProfitArray,
  parseForecast,
  parseRange,
  parseSlotCompetition,
  parsePageEstimate,
  summarizeAdStructure,
  // 单品深度（2026-11-24 追加）
  fromVariationSalesTrend,
  fetchVariationSalesTrend,
  fromCustomersSay,
  fetchCustomersSay,
  fromCompetitorKeywords,
  fetchCompetitorKeywords,
  fromTrafficTerms,
  fetchTrafficTerms,
  fromRankingTrend,
  fetchRankingTrendByKeyword,
  fromProductSearchHistory,
  fetchProductHistory,
  parseRankPosition,
  normalizeRankType,
  // 关键词族
  parseKeywordTrend,
  parseFlatTrend,
  normalizeKeywordRow,
  fromKeywordExtends,
  fromKeywordExtendsRow,
  fromKeywordList,
  fromKeywordListHistory,
  fromKeywordSearchFromName,
  fromKeywordSearchResults,
  nonZeroMoney,
  parseTop3Asin,
  parseBidArray,
  metric,
  rateMetric,
  fetchKeywordTrend,
  fetchKeywordExtends,
  fetchKeywordList,
  fetchKeywordListHistory,
  fetchKeywordSearchFromName,
  fetchKeywordSearchResults,
  // 卖家族
  fromSellerRow,
  fromSellerSearch,
  fromSellerDetail,
  sellerProfileSignals,
  normalizeNationality,
  cleanAddress,
  fetchSellers,
  fetchSellerDetail,
  fetchSellerByName,
  // 类目族与发现族
  fromCategorySearchRow,
  fromCategorySearch,
  fromCategoryNameSearch,
  fromLowPriceCategoryRow,
  fromLowPriceCategories,
  fromLowPriceProductRow,
  fromLowPriceProducts,
  fromExtendedProductRow,
  fromExtendedProducts,
  fromExtendedReport,
  fromSimilarFeatures,
  fromPotentialProducts,
  share,
  fetchCategoryKeywords,
  fetchCategoryNameSearch,
  fetchTopNodeCategories,
  fetchCategoriesBroadly,
  fetchLowPriceCategories,
  fetchLowPriceProducts,
  fetchExtendedProducts,
  fetchExtendedReport,
  fetchSimilarFeatures,
  fetchPotentialProducts,
};

// 2026-12-15 接的分析类工具（指令模板 + VOC 底数）；出口放在 index 里，
// 上层（market/flow）已通过 amazon 命名空间引用平台，不用再多开一条静态直连
export {
  instructionFromResponse,
  fetchCategoryVoc,
  fromVocBasedata,
  fetchCategoryVocBasedata,
  fetchProductFinancialInstructions,
  fetchGlobalPreferenceInstructions,
} from './analysis.mjs';
