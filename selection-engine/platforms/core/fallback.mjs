// core/fallback.mjs — MCP 不可用时的 CLI 兜底（只覆盖字段能一一对上的接口）
//
// CLI 和 MCP 同源但字段名不同（CLI 是 PascalCase，MCP 是 snake_case），
// 而且不少接口形状差很多。这里只接"字段能明确对上"的：
//   product_search   ↔ CLI ProductSearch
//   keyword_detail   ↔ CLI KeywordRequest
// 兜底结果会转换成 MCP 的形状，再走原来的解析器；来源会写进 demo_raw（tool: cli-fallback:*）。
// 注意：cli.mjs 反向依赖 mcp.mjs 的 repoRoot，所以这里不静态 import，调用时才动态加载（避免循环依赖）。

const rename = (row, table) => {
  const out = {};
  for (const [from, to] of Object.entries(table)) if (row?.[from] !== undefined) out[to] = row[from];
  return out;
};

const PRODUCT_SEARCH_FIELDS = {
  Asin: 'asin',
  ParentAsin: 'parent_asin',
  Title: 'title',
  SubTitle: 'sub_title',
  Brand: 'brand',
  Photo: 'main_image',
  Price: 'price',
  ListPrice: 'list_price',
  Coupon: 'coupon',
  ListingSalesVolumeOfMonth: 'monthly_sales_volume',
  ListingSalesOfMonth: 'monthly_sales_amount',
  ListingSalesVolumeOfYear: 'yearly_sales_volume',
  Ratings: 'ratings',
  RatingsCount: 'rating_count',
  APlus: 'a_plus',
  HasVideo: 'has_video',
  HasBrandStore: 'has_brand_store',
  ProductBadge: 'badges',
  VariationASINCount: 'variation_count',
  SellerCount: 'seller_count',
  BuyboxSeller: 'buybox_seller',
  OnlineDate: 'online_date',
  Category: 'category',
  BsrCategory: 'sub_category',
  Rank: 'subcategory_rank',
  Season: 'peak_season',
};

const KEYWORD_FIELDS = {
  Keyword: 'keyword',
  KeywordCNName: 'keyword_cn_name',
  Images: 'images',
  Rank: 'weekly_search_rank',
  RankChangeOfWeekly: 'rank_change_of_weekly',
  Update: 'update',
  SearchVolume: 'monthly_search_volume',
  SearchConversionRate: 'search_conversion_rate',
  SearchConversionRateD90: 'search_conversion_rate_90d',
  ClickConversionRateD90: 'click_conversion_rate_90d',
  ClickOf90D: 'click_90d',
  SalesVolumeOf90D: 'sales_volume_90d',
  WordCount: 'word_count',
  Cpc: 'cpc',
  CpcRange: 'cpc_range',
  ShareClickRate: 'share_click_rate',
  ShareConversionRate: 'share_conversion_rate',
  Top3asin: 'top3_asin',
  Top3Brand: 'top3_brand',
  Top3Category: 'top3_category',
  Season: 'peak_season',
  SearchResultProductStats: 'search_result_product_stats',
  AssociatedWithCategory: 'associated_with_category',
  AssociatedWithCategoryDetail: 'associated_with_category_detail',
  SearchVolumeYearly: 'search_volume_yearly',
  PageEstimateDailySales: 'page_estimate_daily_sales',
  PageEstimateAdBudget: 'page_estimate_ad_budget',
  CPO: 'cpo',
  CPORange: 'cpo_range',
  PitCompetitionOfFP: 'pit_competition_of_fp',
  KeywordCategory: 'keyword_category',
  TheoreticalACOSD90: 'theoretical_acos_90d',
  ProductCount: 'product_count',
};

/** MCP 参数 → CLI 参数（CLI 用 PascalCase） */
const PRODUCT_SEARCH_ARGS = {
  keyword: 'Keyword',
  node_id: 'NodeId',
  asin: 'Asin',
  brand: 'Brand',
  seller_name: 'SellerName',
  seller_id: 'SellerId',
  page: 'PageIndex',
  price_range_min: 'PriceRangeMin',
  price_range_max: 'PriceRangeMax',
  month_sale_volume_range_min: 'MonthSaleVolumeRangeMin',
  month_sale_volume_range_max: 'MonthSaleVolumeRangeMax',
  star_range_min: 'StarRangeMin',
  star_range_max: 'StarRangeMax',
  comment_count_range_min: 'CommentCountRangeMin',
  comment_count_range_max: 'CommentCountRangeMax',
  online_date_range_min: 'OnlineDateRangeMin',
  online_date_range_max: 'OnlineDateRangeMax',
  sub_category_rank_range_min: 'SubCategoryRankRangeMin',
  sub_category_rank_range_max: 'SubCategoryRankRangeMax',
  variation_count_range_min: 'VariationCountRangeMin',
  variation_count_range_max: 'VariationCountRangeMax',
  attribute_name: 'AttributeName',
  peak_selling_season: 'PeakSellingSeason',
  shipping_type: 'ShippingType',
};

function toCliArgs(args, table) {
  const out = {};
  for (const [from, to] of Object.entries(table)) if (args?.[from] !== undefined) out[to] = args[from];
  return out;
}

export const FALLBACKS = {
  product_search: {
    endpoint: 'ProductSearch',
    siteOf: (args) => args.amz_site ?? 'US',
    args: (args) => toCliArgs(args, PRODUCT_SEARCH_ARGS),
    from: (data) => {
      const products = Array.isArray(data?.Products) ? data.Products : [];
      return {
        data: products.map((p) => rename(p, PRODUCT_SEARCH_FIELDS)),
        page: data?.Page ?? null,
        page_count: data?.PageCount ?? null,
      };
    },
  },
  keyword_detail: {
    endpoint: 'KeywordRequest',
    siteOf: (args) => args.keyword_support_site ?? 'US',
    args: (args) => ({
      Keyword: args.keyword,
      ...(args.page ? {PageIndex: args.page} : {}),
      ...(args.keyword_category ? {KeywordCategory: args.keyword_category} : {}),
    }),
    from: (data) => ({data: rename(Array.isArray(data) ? data[0] : data, KEYWORD_FIELDS)}),
  },
};

export function fallbackFor(tool) {
  return FALLBACKS[tool] ?? null;
}

/**
 * 跑一次 CLI 兜底，返回 MCP 形状的响应。
 * @param {string} tool
 * @param {object} args MCP 参数
 * @param {{call?:Function}} [opts] call 注入（测试用）
 */
export async function runFallback(tool, args, {call = null} = {}) {
  const fb = FALLBACKS[tool];
  if (!fb) throw new Error(`没有 CLI 兜底：${tool}`);
  const {cliCall, domainFor} = await import('./cli.mjs');
  const site = fb.siteOf(args);
  const domain = domainFor('amazon', site);
  const body = (call ?? cliCall)(fb.endpoint, fb.args(args), {domain, platform: 'amazon', site, timeoutMs: 240000});
  const data = body?.Data ?? body?.data;
  if (data === undefined || data === null) throw new Error(`CLI 兜底 ${fb.endpoint} 没有返回 Data`);
  return fb.from(data);
}
