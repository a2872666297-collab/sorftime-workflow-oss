// audit/parse-verify-contracts-amazon.mjs — Amazon MCP 工具的多行解析契约（从 audit/parse-verify.mjs 拆出，供入口组装 CONTRACTS）
import {
  fromProductSearch,
  fromProductSearchHistory,
  fromCustomersSay,
  fromRankingTrend,
  fromProductVariations,
  fromProductReviews,
  fromVariationSalesTrend,
} from '../platforms/amazon/product.mjs';
import {productFromDetail} from '../programs/select/adapters/amazon.mjs';
import {
  fromCategorySearch,
  fromExtendedReport,
  fromSimilarFeatures,
  fromPotentialProducts,
  fromCategoryTrend,
  fromLowPriceProducts,
} from '../platforms/amazon/catalog.mjs';
import {fromVocBasedata, instructionFromResponse} from '../platforms/amazon/analysis.mjs';
import {fromCategoryReport} from '../platforms/amazon/market.mjs';
import {
  fromKeywordDetail,
  fromKeywordListHistory,
  fromKeywordExtends,
  fromKeywordSearchFromName,
  fromKeywordSearchResults,
  parseKeywordTrend,
  normalizeKeywordRow,
} from '../platforms/amazon/keyword.mjs';
import {fromSellerSearch, fromSellerDetail} from '../platforms/amazon/seller.mjs';
import {normalizeAdRows, summarizeAdStructure} from '../platforms/amazon/ads.mjs';
import {fromCreditUsage} from '../platforms/core/usage.mjs';
import {site, asin, kw, countOf} from './parse-verify-core.mjs';

export const AMAZON_CONTRACTS = {
  // ---- Amazon 单品 ----
  product_detail: {
    parser: (raw) => productFromDetail(raw),
    count: (p) => (p?.id ? 1 : 0),
    must: ['id', 'title', 'price'],
  },
  product_search: {
    parser: (raw, a) => fromProductSearch(raw, {platform: 'amazon', site: site(a)}),
    must: ['id', 'title', 'price'],
  },
  potential_product: {
    parser: (raw, a) => fromPotentialProducts(raw, {platform: 'amazon', site: site(a), name: a?.search_name ?? null}),
    must: ['id', 'title', 'price'],
  },
  product_search_from_history: {
    parser: (raw, a) => fromProductSearchHistory(raw, {site: site(a), searchTime: a?.search_time ?? null}),
  },
  variation_sales_trend: {
    parser: (raw, a) => fromVariationSalesTrend(raw, {asin: a?.asin ?? null, site: site(a)}),
    count: (p) => p?.points?.length ?? 0,
    must: ['period', 'sales'],
  },
  product_customers_say: {
    parser: (raw, a) => fromCustomersSay(raw, {asin: asin(a), site: site(a)}),
    count: (p) => (p?.topics?.length ?? 0) + (p?.summary ? 1 : 0),
  },
  product_reviews: {
    parser: (raw, a) => fromProductReviews(raw, {asin: asin(a), site: site(a)}),
    count: (p) => p?.count ?? 0,
  },
  product_variations: {
    parser: (raw, a) => fromProductVariations(raw, {asin: asin(a), site: site(a)}),
    count: (p) => p?.count ?? 0,
  },
  product_ranking_trend_by_keyword: {
    parser: (raw, a) => fromRankingTrend(raw, {asin: asin(a), keyword: kw(a), site: site(a)}),
    count: (p) => p?.rows?.length ?? p?.points?.length ?? 0,
    must: ['page', 'position'],
  },
  product_sp_ad_structure: {
    parser: (raw) => summarizeAdStructure(normalizeAdRows(raw?.data ?? raw)),
    count: (p) => p?.keywordCount ?? 0,
    must: ['campaignId'],
  },
  // ---- Amazon 类目 / 榜单 ----
  category_report: {
    parser: (raw) => fromCategoryReport(raw, {platform: 'amazon'}),
    count: (p) => (p?.id ? 1 : 0),
    must: ['id', 'demand.monthlySalesVolume'],
  },
  category_search_from_product_name: {
    parser: (raw, a) => fromCategorySearch(raw, {platform: 'amazon', site: site(a)}),
    must: ['id', 'name'],
  },
  category_search_from_top_node: {
    parser: (raw, a) =>
      fromCategorySearch(raw, {platform: 'amazon', site: site(a), source: 'category_search_from_top_node'}),
    must: ['id', 'name'],
  },
  category_low_price_products: {
    parser: (raw, a) => fromLowPriceProducts(raw, {site: site(a), nodeId: a?.node_id ?? null}),
    count: (p) => p?.products?.length ?? 0,
    must: ['id', 'title', 'price'],
  },
  category_voc: {
    parser: (raw) => instructionFromResponse(raw, {tool: 'category_voc'}),
    count: (p) => (p?.text ? 1 : 0),
    must: ['text'],
  },
  category_voc_basedata: {
    parser: (raw, a) => fromVocBasedata(raw, {nodeId: a?.node_id ?? null, site: site(a)}),
    count: (p) => p?.products?.length ?? 0,
    must: ['asin', 'title'],
  },
  category_products_extended_report: {
    parser: (raw, a) =>
      fromExtendedReport(raw, {site: site(a), nodeId: String(a?.node_id ?? ''), rankRange: a?.rank_range ?? null}),
  },
  category_trend: {
    parser: (raw, a) => fromCategoryTrend(raw, {nodeId: a?.node_id ?? null, site: site(a)}),
    count: (p) => p?.points?.length ?? 0,
    must: ['period', 'value'],
  },
  category_keywords: {
    parser: (raw, a) =>
      (raw?.data ?? []).map((r) => normalizeKeywordRow(r, {site: site(a), source: 'category_keywords'})),
    must: ['keyword', 'searchVolume30d'],
  },
  similar_product_feature: {
    parser: (raw, a) => fromSimilarFeatures(raw, {site: site(a), productName: a?.product_name ?? null}),
  },
  // ---- Amazon 关键词 ----
  keyword_detail: {
    parser: (raw, a) => fromKeywordDetail(raw, {platform: 'amazon', keyword: kw(a)}),
    count: (p) => countOf(p),
    must: ['id', 'demand.monthlySalesVolume'],
  },
  keyword_trend: {
    parser: (raw, a) => parseKeywordTrend(raw, {keyword: kw(a), site: site(a)}),
    count: (p) => p?.searchVolumeTrend?.length ?? p?.points?.length ?? 0,
    must: ['period', 'value'],
  },
  keyword_extends: {
    parser: (raw, a) => fromKeywordExtends(raw, {platform: 'amazon', site: site(a)}),
    must: ['keyword'],
  },
  keyword_list_from_history: {
    parser: (raw, a) => fromKeywordListHistory(raw, {platform: 'amazon', site: site(a), date: a?.date ?? null}),
  },
  keyword_search_from_name: {
    parser: (raw, a) => fromKeywordSearchFromName(raw, {platform: 'amazon', site: site(a), name: a?.name ?? null}),
  },
  keyword_search_results: {
    parser: (raw, a) => fromKeywordSearchResults(raw, {platform: 'amazon', site: site(a), keyword: kw(a)}),
    must: ['asin', 'title'],
  },
  seller_search_from_name: {
    parser: (raw, a) => fromSellerSearch(raw, {platform: 'amazon', site: site(a), source: 'seller_search_from_name'}),
  },
  seller_detail: {
    parser: (raw, a) => fromSellerDetail(raw, {platform: 'amazon', site: site(a)}),
    count: (p) => (p?.name ? 1 : 0),
    must: ['name'],
  },
  common_usage_query: {
    parser: (raw) => fromCreditUsage(raw),
    count: (p) => (p?.creditLeft != null ? 1 : 0),
    must: ['creditLeft'],
  },
};
