// audit/parse-verify-contracts-other.mjs — 非 Amazon 平台 MCP 工具的多行解析契约（从 audit/parse-verify.mjs 拆出，供入口组装 CONTRACTS）
import {fromCategorySearch} from '../platforms/amazon/catalog.mjs';
import {instructionFromResponse} from '../platforms/amazon/analysis.mjs';
import {fromProductSearch as fromWalmartSearch} from '../platforms/walmart/product.mjs';
import {fromKeywordSearchResults as fromWalmartKeywordSearchResults} from '../platforms/walmart/keyword.mjs';
import {fromVariationSales} from '../platforms/walmart/seller.mjs';
import {fromTop100, fromCategoryReport as fromWalmartCategoryReport} from '../platforms/walmart/market.mjs';
import {
  fromProductRequest as fromShopeeProductRequest,
  fromKeywordRelationResults,
} from '../platforms/shopee/catalog.mjs';
import {fromProductSearch as fromShopeeSearch} from '../platforms/shopee/product.mjs';
import {parseShopeeDaily} from '../platforms/shopee/trend.mjs';
import {
  fromCategoryTrend as fromShopeeCategoryTrend,
  fromCategoryReport as fromShopeeCategoryReport,
} from '../platforms/shopee/market.mjs';
import {fromCategoryRequest as fromTemuCategoryRequest} from '../platforms/temu/catalog.mjs';
import {
  fromCategorySearch as fromTemuCategorySearch,
  fromCategoryReport as fromTemuCategoryReport,
} from '../platforms/temu/market.mjs';
import {fromProductSearch as fromTemuSearch} from '../platforms/temu/product.mjs';
import {fromAuthorSearch} from '../platforms/tiktok/content.mjs';
import {fromProductSearch as fromTiktokSearch} from '../platforms/tiktok/product.mjs';
import {
  fromCategorySearch as fromTiktokCategorySearch,
  fromCategoryReport as fromTiktokCategoryReport,
} from '../platforms/tiktok/market.mjs';
import {
  fromProductSearch as fromAliSearch,
  fromImageSearch,
  fromSimilarProduct,
} from '../platforms/ali1688/product.mjs';
import {fromSocialResponse, fromRedditPosts} from '../platforms/social/index.mjs';
import {fromPatentKeywordSearch} from '../compliance/patent-keyword.mjs';
import {hitsFromResponse} from '../compliance/ip-check.mjs';
import {site, kw, countOf} from './parse-verify-core.mjs';

export const OTHER_CONTRACTS = {
  walmart_product_detail_by_product_id: {
    parser: (raw) => fromWalmartSearch(Array.isArray(raw?.data) ? raw.data : [raw?.data ?? raw]),
  },
  walmart_product_variation_sales_by_product_id: {
    parser: (raw, a) => fromVariationSales(raw, {productId: a?.product_id ?? null}),
    count: (p) => countOf(p),
  },
  walmart_category_report_by_node_id: {
    parser: (raw, a) => fromTop100(raw, {platform: 'walmart', nodeId: a?.node_id ?? null}),
    count: (p) => countOf(p),
  },
  walmart_category_report: {
    parser: (raw, a) => fromWalmartCategoryReport(raw, {nodeId: a?.node_id ?? null}),
    count: (p) => (p?.id ? 1 : 0),
    must: ['id', 'name'],
  },
  walmart_keyword_search_results: {
    parser: (raw, a) => fromWalmartKeywordSearchResults(raw, {keyword: a?.keyword ?? null}),
    count: (p) => countOf(p),
  },
  // ---- Shopee ----
  shopee_category_request: {
    parser: (raw, a) => fromShopeeSearch(raw, {platform: 'shopee', site: site(a)}),
    count: (p) => countOf(p),
  },
  shopee_category_report: {
    parser: (raw, a) => fromShopeeCategoryReport(raw, {nodeId: a?.node_id ?? null, site: a?.shopee_site ?? site(a)}),
    count: (p) => (p?.id ? 1 : 0),
    must: ['id', 'name'],
  },
  shopee_category_trend: {
    parser: (raw, a) => {
      const data = raw?.data ?? [];
      // 两种形态：整段扁平数组（一个指标一次调用）或 [{trend_index, points}]
      const rows =
        Array.isArray(data) && data.some((x) => x && typeof x === 'object' && !Array.isArray(x))
          ? data.map((r, i) => ({index: r?.trend_index ?? r?.index ?? String(i), raw: r?.points ?? r?.data ?? r}))
          : [{index: a?.trend_index ?? String(0), raw: data}];
      return fromShopeeCategoryTrend({nodeId: a?.node_id ?? null, site: site(a), entries: rows});
    },
    count: (p) => countOf(p),
  },
  shopee_keyword_relation_results: {
    parser: (raw, a) => fromKeywordRelationResults(raw, {site: site(a), keyword: kw(a)}),
    count: (p) => countOf(p),
  },
  shopee_product_request: {
    parser: (raw, a) => fromShopeeProductRequest(raw, {site: site(a)}),
    count: (p) => countOf(p),
  },
  shopee_product_search: {
    parser: (raw, a) => fromShopeeSearch(raw, {platform: 'shopee', site: site(a)}),
    count: (p) => countOf(p),
  },
  shopee_product_search_from_name: {
    parser: (raw, a) => fromShopeeSearch(raw, {platform: 'shopee', site: site(a)}),
    count: (p) => countOf(p),
  },
  shopee_product_trend: {
    parser: (raw) => parseShopeeDaily(raw?.data?.sale_count_trend ?? []),
    count: (p) => countOf(p),
  },
  // ---- Temu ----
  temu_category_request: {
    parser: (raw, a) => fromTemuCategoryRequest(raw, {nodeId: a?.node_id ?? null, site: site(a)}),
    count: (p) => countOf(p),
  },
  temu_category_report: {
    parser: (raw, a) => fromTemuCategoryReport(raw, {nodeId: a?.node_id ?? null, site: a?.temu_site ?? site(a)}),
    count: (p) => (p?.id ? 1 : 0),
    must: ['id', 'name'],
  },
  temu_category_search: {
    parser: (raw, a) => fromTemuCategorySearch(raw, {platform: 'temu', site: site(a)}),
    count: (p) => countOf(p),
  },
  temu_product_search: {
    parser: (raw, a) => fromTemuSearch(raw, {platform: 'temu', site: site(a)}),
    count: (p) => countOf(p),
  },
  temu_product_search_from_name: {
    parser: (raw, a) => fromTemuSearch(raw, {platform: 'temu', site: site(a)}),
    count: (p) => countOf(p),
  },
  tiktok_author_search_from_name: {
    parser: (raw, a) => fromAuthorSearch(raw, {tool: 'tiktok_author_search_from_name', query: a ?? {}}),
    count: (p) => countOf(p),
  },
  tiktok_category_request: {
    parser: (raw, a) => fromTiktokCategorySearch(raw, {nodeId: a?.node_id ?? null, site: site(a)}),
    count: (p) => countOf(p),
  },
  tiktok_category_report: {
    parser: (raw, a) => fromTiktokCategoryReport(raw, {nodeId: a?.node_id ?? null, site: a?.tiktok_site ?? site(a)}),
    count: (p) => (p?.id ? 1 : 0),
    must: ['id', 'name'],
  },
  tiktok_category_search: {
    parser: (raw, a) => fromTiktokCategorySearch(raw, {nodeId: a?.node_id ?? null, site: site(a)}),
    count: (p) => countOf(p),
  },
  tiktok_product_search_from_name: {
    parser: (raw) => fromTiktokSearch(raw, {tool: 'tiktok_product_search_from_name'}),
    count: (p) => countOf(p),
  },
  // ---- 1688 / 社媒 / 专利 / 其它 ----
  ali1688_product_search: {
    parser: (raw, a) => fromAliSearch(raw, {tool: 'ali1688_product_search', page: a?.page ?? null}),
    count: (p) => countOf(p),
  },
  ali1688_product_search_from_image: {
    parser: (raw, a) => fromImageSearch(raw, {page: a?.page ?? null}),
    count: (p) => countOf(p),
  },
  ali1688_similar_product: {
    parser: (raw, a) => fromSimilarProduct(raw, {page: a?.page ?? null}),
    count: (p) => countOf(p),
  },
  search_categories_broadly: {
    parser: (raw, a) => fromCategorySearch(raw, {platform: 'amazon', site: site(a)}),
    count: (p) => countOf(p),
  },
  reddit_post_search: {
    parser: (raw, a) => fromRedditPosts(raw, {keyword: a?.search_name ?? a?.keyword ?? ''}),
    count: (p) => countOf(p),
  },
  reddit_post_request: {
    parser: (raw, a) => fromSocialResponse(raw, {tool: 'reddit_post_request', args: a ?? {}, kind: 'post'}),
    count: (p) => countOf(p),
  },
  reddit_comment_request: {
    parser: (raw, a) => fromSocialResponse(raw, {tool: 'reddit_comment_request', args: a ?? {}, kind: 'comment'}),
    count: (p) => countOf(p),
  },
  quora_question_search: {
    parser: (raw, a) => fromSocialResponse(raw, {tool: 'quora_question_search', args: a ?? {}, kind: 'question'}),
    count: (p) => countOf(p),
  },
  quora_question_request: {
    parser: (raw, a) => fromSocialResponse(raw, {tool: 'quora_question_request', args: a ?? {}, kind: 'question'}),
    count: (p) => countOf(p),
  },
  quora_answer_request: {
    parser: (raw, a) => fromSocialResponse(raw, {tool: 'quora_answer_request', args: a ?? {}, kind: 'answer'}),
    count: (p) => countOf(p),
  },
  patent_search_from_keyword: {
    parser: (raw, a) => fromPatentKeywordSearch(raw, {keyword: a?.keyword ?? ''}),
    count: (p) => countOf(p),
  },
  patent_search_from_image: {
    parser: (raw) => hitsFromResponse(raw, {tool: 'patent_search_from_image'}),
    count: (p) => p?.hits?.length ?? 0,
  },
  product_financial_analysis: {
    parser: (raw) => instructionFromResponse(raw, {tool: 'product_financial_analysis'}),
    count: (p) => (p?.text ? 1 : 0),
    must: ['text'],
  },
  global_consumer_preference_analysis: {
    parser: (raw, a) =>
      instructionFromResponse(raw, {
        tool: 'global_consumer_preference_analysis',
        substitutions: {product_name: a?.product_name ?? '', product_definition: a?.product_definition ?? ''},
      }),
    count: (p) => (p?.text ? 1 : 0),
    must: ['text'],
  },
};
