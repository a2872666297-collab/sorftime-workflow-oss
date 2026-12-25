// adapters/amazon.mjs — 亚马逊选品适配器：把流程要的每个方法接到具体的 Sorftime 工具上。
//
// 这里的东西都只对亚马逊成立：工具名与参数名（amz_site）、原始字段（sub_category / fba_fee / weight_g …）、
// 隐赚榜名次的含义、FBA 占比、中国卖家占比、1688 图搜报价、四类对手信号。别的平台各写各的适配器，流程不认识这些。
//
// 取数缓存（response-cache.mjs，文件格式 {savedAt, payload}）：方向词 30 天、类目关键词 7 天、榜单/大盘/单品/深挖按当天分桶。
// 同一天再跑一轮几乎不花额度；跨天自动重拉。原始返回仍逐条追加 demo_raw.jsonl（guardedCall 的铁律）。
import {join} from 'node:path';
import {BudgetExceeded, guardedCall} from '../../../platforms/core/budget.mjs';
import {fetchCreditLeft} from '../../../platforms/core/usage.mjs';
import {
  fetchCategoryKeywords,
  fetchCategoryProducts,
  fetchLowPriceCategories,
  fromCategorySearch,
  fromPotentialProducts,
  fromProductSearchFromName,
} from '../../../platforms/amazon/catalog.mjs';
import {fetchKeywordSearchResults} from '../../../platforms/amazon/keyword.mjs';
import {fromProductSearch} from '../../../platforms/amazon/product.mjs';
import {
  fetchAsinSalesHistory,
  fetchBrandProfile,
  fetchBuyerQuestions,
  fetchImageSimilar,
  refreshProductRealtime,
  submitAiReport,
  waitAiReport,
} from '../../../platforms/amazon/cli.mjs';
import {
  fetchCustomersSay,
  fetchProductReviews,
  fetchProductVariations,
  fetchTrafficTerms,
  fetchVariationSalesTrend,
  fromProductContent,
} from '../../../platforms/amazon/product.mjs';
import {fetchSellers} from '../../../platforms/amazon/seller.mjs';
import {analyzeCustomersSay} from '../../../analyzers/demand-evidence.mjs';
import {
  fetchAdStructure,
  fetchKeyword,
  fetchMarket,
  fetchProductFinancialInstructions,
  fetchProductTrend,
} from '../../../platforms/amazon/index.mjs';
import {normalizeAdRows} from '../../../platforms/amazon/ads.mjs';
import {mergeCategorySearch} from '../../../platforms/amazon/market.mjs';
import {joinSupply} from '../../../economics/supply-join.mjs';
import {screenIpRisk} from '../../../compliance/ip-check.mjs';
import {slug, readFresh} from '../../../platforms/core/response-cache.mjs';
import {dropCachedDetail, fileSafe, makeCache} from './common.mjs';
import {fromCategoryTrend} from '../../../platforms/amazon/catalog.mjs';
import {CURRENCY_SYMBOL} from '../../../platforms/core/schema.mjs';
import {
  ORDER_NOTE,
  RANK_NOTE,
  SOURCE_NOTE,
  PAGE_SIZE,
  SAFE_AMAZON_TOP_NODES,
  fromProductDetail,
  productFromDetail,
  trendPoints,
  summarizeAdsWith,
  summarizeTraffic,
  summarizeRank,
  summarizeSeller,
  normalizeKeywordRows,
} from './amazon-helpers.mjs';
import {amazonDiscoveryMethods} from './amazon-adapter-discovery.mjs';
import {amazonBoardMethods} from './amazon-adapter-boards.mjs';
import {amazonReviewMethods} from './amazon-adapter-review.mjs';

export {
  ORDER_NOTE,
  RANK_NOTE,
  SOURCE_NOTE,
  PAGE_SIZE,
  SAFE_AMAZON_TOP_NODES,
  fromProductDetail,
  productFromDetail,
  trendPoints,
  summarizeTraffic,
  summarizeRank,
  summarizeSeller,
  normalizeKeywordRows,
};

export function summarizeAds(raw) {
  return summarizeAdsWith(raw, normalizeAdRows);
}

/**
 * 造亚马逊适配器。
 * @param {object} o
 * @param {string} [o.site='US']
 * @param {string} o.cacheRoot  取数缓存根目录（out/cache）
 * @param {string} o.day        当天（上海时区 yyyy-MM-dd），榜单/大盘/深挖按它分桶
 * @param {number} [o.salesFloor] [o.salesCeiling] [o.priceMin] [o.priceMax]  月销榜取数带（进缓存键）
 * @param {string|null} [o.hts] [o.origin]  关税：给了税号才按官方分层算
 */
export function createAmazonAdapter({
  site = 'US',
  cacheRoot,
  day,
  salesFloor = 100,
  salesCeiling = 3000,
  priceMin = 15,
  priceMax = 40,
  hts = null,
  origin = 'CN',
} = {}) {
  if (!cacheRoot || !day) throw new Error('createAmazonAdapter 需要 cacheRoot 与 day');
  // 亚马逊是第一个平台，缓存直接落在 cacheRoot 根下（directions / keywords / markets / boards / detail / deep / supply）；
  // 别的平台落在 <cacheRoot>/<platform>/<site>/ 下，互不覆盖
  const {cache, cachedTask, deep} = makeCache(cacheRoot);
  const env = {
    site,
    cacheRoot,
    day,
    salesFloor,
    salesCeiling,
    priceMin,
    priceMax,
    hts,
    origin,
    cache,
    cachedTask,
    deep,
  };
  const deps = {
    join,
    fileSafe,
    slug,
    readFresh,
    guardedCall,
    BudgetExceeded,
    fromCategorySearch,
    fromPotentialProducts,
    fromProductSearch,
    fromProductSearchFromName,
    mergeCategorySearch,
    fetchMarket,
    fetchCategoryKeywords,
    normalizeKeywordRows,
    fetchKeywordSearchResults,
    fetchKeyword,
    fetchCategoryProducts,
    fetchLowPriceCategories,
    fetchProductTrend,
    fetchProductFinancialInstructions,
    fetchVariationSalesTrend,
    fetchAsinSalesHistory,
    fetchImageSimilar,
    fetchBuyerQuestions,
    fetchBrandProfile,
    submitAiReport,
    waitAiReport,
    refreshProductRealtime,
    fetchCustomersSay,
    analyzeCustomersSay,
    fetchProductReviews,
    fetchProductVariations,
    fetchTrafficTerms,
    fromProductContent,
    fetchSellers,
    fetchAdStructure,
    dropCachedDetail,
    fromCategoryTrend,
    screenIpRisk,
    joinSupply,
    fetchCreditLeft,
  };
  const helpers = {
    summarizeAds,
    summarizeTraffic,
    summarizeRank,
    summarizeSeller,
    fromProductDetail,
    productFromDetail,
    trendPoints,
    normalizeKeywordRows,
  };

  return {
    platform: 'amazon',
    site,
    currency: 'USD',
    // 程序级的缓存落点（算账结果按天分桶）
    cacheRoot,
    day,
    pageSize: PAGE_SIZE,
    labels: {id: 'ASIN', product: 'listing', fulfillment: 'FBA', currency: CURRENCY_SYMBOL.USD},
    boardNote: ORDER_NOTE,
    rankNote: RANK_NOTE,
    sourceNote: SOURCE_NOTE,
    caps: {
      opportunityBoard: true,
      bestSellers: true,
      keywords: true,
      keywordCpc: true,
      adData: true,
      fulfillmentShare: true,
      // 2026-12-01：能不能取到单品事实（重量/尺寸），和用不用它做判据是两件事——见 adapter.mjs 的 productFacts
      productFacts: true,
      chinaSeller: true,
      ownedShare: true,
      launchDate: true,
      seasonFlag: true,
      subCategoryRank: true,
      supplyQuote: true,
      patent: true,
      signals: true,
      // 时间轴（2026-11-30）：日销快照走 CLI（MCP 没有），类目月走势走 MCP category_trend
      salesHistory: true,
      categoryTrend: true,
      // 入围复检（2026-11-30）：贵，只对最后 3-5 个品查
      reviews: true,
      variations: true,
      patentImage: true,
      // 侦察（2026-12-01）：SERP 前两页 / 低价商城类目带；默认关闭，--recon=N 才跑
      serpSlots: true,
      lowPriceBand: true,
    },
    safeTopNodes: SAFE_AMAZON_TOP_NODES,
    ...amazonDiscoveryMethods({...env, deps}),
    ...amazonBoardMethods({...env, deps, helpers}),
    ...amazonReviewMethods({...env, deps, helpers}),
  };
}
