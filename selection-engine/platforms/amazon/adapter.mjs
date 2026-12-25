// amazon/adapter.mjs — Amazon 适配器（2026-12-14；只引用，不实现）
//
// 映射理由，一条一句：
//   · market.seeds 用 category_search_from_product_name：给方向词回带 top100 统计的类目候选，是类目发现入口；
//   · market.categorySearch 用 search_categories_broadly：不按名字、按筛选条件批量搜类目，与"名字 → node_id"分开；
//   · market.categoryReport 用 category_report（index.fetchMarket）：只有它带退货率/转化率/利润分布，利润侧锚点；
//   · product.detail 故意空着：平台目录里没有"单品明细取数"函数（CLI 的 ProductRequest 走命令行通道，
//     不在平台目录里）；product_report 已下线（2026-12-04），不能当详情。宁可留空，也不登记一个名不副实的；
//   · keyword.detail 用 keyword_detail：它带 CPC / 点击转化 / 理论 ACOS；keyword_search_from_name 只是按名字找词；
//   · keyword.relation 用 keyword_search_results：它给"这个词下自然位的商品"，也就是词 → 商品的对应关系；
//   · cli.* 指向 amazon/cli.mjs 的八个 CLI 专属端点：实时 SERP、刷新、销量历史、AI 报告、图搜、买家问答、品牌档案。
import * as index from './index.mjs';
import * as ads from './ads.mjs';
import * as analysis from './analysis.mjs';
import * as catalog from './catalog.mjs';
import * as cli from './cli.mjs';
import * as favorites from './favorites.mjs';
import * as keyword from './keyword.mjs';
import * as market from './market.mjs';
import * as product from './product.mjs';
import * as seller from './seller.mjs';
import {definePlatformAdapter} from '../core/protocol.mjs';

export const adapter = definePlatformAdapter({
  platform: 'amazon',
  dir: 'amazon',
  notes: index.notes ?? '',
  // 十个 .mjs 全在册（ads / analysis / market 是纯解析/指令模块，没有对得上的能力名，但仍然是这个平台的模块）
  modules: {index, ads, analysis, catalog, cli, favorites, keyword, market, product, seller},
  capabilities: {
    // ---------- 市场 ----------
    'market.seeds': {
      fn: index.fetchSeeds,
      module: 'index',
      export: 'fetchSeeds',
      native: 'category_search_from_product_name',
      about: '方向词/产品名 → 类目候选（带 top100 销量与集中度），没有 node_id 也能起步',
    },
    'market.categoryTree': {
      fn: catalog.fetchCategoryTree,
      module: 'catalog',
      export: 'fetchCategoryTree',
      native: 'category_tree',
      about: '类目树：不传 nodeId 给一级+二级，传 nodeId 给该节点的子类目',
    },
    'market.categorySearch': {
      fn: catalog.fetchCategoriesBroadly,
      module: 'catalog',
      export: 'fetchCategoriesBroadly',
      native: 'search_categories_broadly',
      about: '按筛选条件宽搜类目（月销/价格/评分/新品占比），与按名字查 node_id 是两条路',
    },
    'market.categoryReport': {
      fn: index.fetchMarket,
      module: 'index',
      export: 'fetchMarket',
      native: 'category_report（给了 keyword 时叠加 category_search_from_product_name）',
      about: '类目市场：退货率 / 转化率 / 利润分布 / 进入余量，利润建模的锚点',
    },
    'market.categoryTrend': {
      fn: catalog.fetchCategoryTrend,
      module: 'catalog',
      export: 'fetchCategoryTrend',
      native: 'category_trend',
      about: '类目走势（单次 25 积分，最贵的一个接口）',
    },
    'market.categoryTopProducts': {
      fn: catalog.fetchCategoryProducts,
      module: 'catalog',
      export: 'fetchCategoryProducts',
      native: 'category_products',
      about: '类目 BestSeller Top100 一页商品行（阶段 3 竞争结构分析货源；2026-12-23 实测 10 积分/次）',
    },

    // ---------- 商品 ----------
    'product.search': {
      fn: index.fetchProducts,
      module: 'index',
      export: 'fetchProducts',
      native: 'product_search',
      about: '商品列表：node_id 或 keyword 都可以，另带销量/价格/品牌/卖家筛选',
    },
    'product.content': {
      fn: index.fetchProductContent,
      module: 'index',
      export: 'fetchProductContent',
      native: 'product_content',
      about: 'Listing 内容（主图 / 属性 / A+），只这一项，不顺带拉评论',
    },
    'product.trend': {
      fn: index.fetchProductTrend,
      module: 'index',
      export: 'fetchProductTrend',
      native: 'product_trend',
      about: '商品趋势（销量/价格/排名/评论/星级），type 决定指标',
    },
    'product.trafficTerms': {
      fn: product.fetchTrafficTerms,
      module: 'product',
      export: 'fetchTrafficTerms',
      native: 'product_traffic_terms',
      about: '反查流量词：这个 ASIN 曝光在哪些词下、份额与自然/广告位',
    },
    'product.variations': {
      fn: product.fetchProductVariations,
      module: 'product',
      export: 'fetchProductVariations',
      native: 'product_variations',
      about: '父子变体族：几个子体、各自什么规格',
    },
    'product.variationSalesTrend': {
      fn: product.fetchVariationSalesTrend,
      module: 'product',
      export: 'fetchVariationSalesTrend',
      native: 'variation_sales_trend',
      about: '单子体月销序列（必须传具体子体 ASIN；0 是销量 0，月度发布销量口径）',
    },
    'product.reviews': {
      fn: product.fetchProductReviews,
      module: 'product',
      export: 'fetchProductReviews',
      native: 'product_reviews',
      about: '评论原文（默认只要差评：改款线索看差评才有用）',
    },
    'product.customersSay': {
      fn: product.fetchCustomersSay,
      module: 'product',
      export: 'fetchCustomersSay',
      native: 'product_customers_say',
      about: '买家"客户之声"主题汇总（卖点 / 痛点）',
    },
    'product.similarFeatures': {
      fn: catalog.fetchSimilarFeatures,
      module: 'catalog',
      export: 'fetchSimilarFeatures',
      native: 'similar_product_feature',
      about: '同类畅销品卖点分布（商品数占比与月销占比；2026-12-23 实测 5 积分/次）',
    },
    'product.rankingTrend': {
      fn: product.fetchRankingTrendByKeyword,
      module: 'product',
      export: 'fetchRankingTrendByKeyword',
      native: 'product_ranking_trend_by_keyword',
      about: '某关键词下该 ASIN 的曝光排名趋势',
    },
    'product.history': {
      fn: product.fetchProductHistory,
      module: 'product',
      export: 'fetchProductHistory',
      native: 'product_search_from_history',
      about: '历史月份的商品快照（searchTime: yyyy-MM，最早 2024-01）',
    },

    // ---------- 关键词 ----------
    'keyword.list': {
      fn: keyword.fetchKeywordList,
      module: 'keyword',
      export: 'fetchKeywordList',
      native: 'keyword_list',
      about: '实时热词榜（keywordCategory 必传，实测"核心词"可用）',
    },
    'keyword.search': {
      fn: keyword.fetchKeywordSearchFromName,
      module: 'keyword',
      export: 'fetchKeywordSearchFromName',
      native: 'keyword_search_from_name',
      about: '按名字搜词（不是搜商品）',
    },
    'keyword.extends': {
      fn: keyword.fetchKeywordExtends,
      module: 'keyword',
      export: 'fetchKeywordExtends',
      native: 'keyword_extends',
      about: '长尾扩展词',
    },
    'keyword.detail': {
      fn: index.fetchKeyword,
      module: 'index',
      export: 'fetchKeyword',
      native: 'keyword_detail',
      about: '单个词的 CPC / 点击转化 / 理论 ACOS / 首页广告预算',
    },
    'keyword.trend': {
      fn: keyword.fetchKeywordTrend,
      module: 'keyword',
      export: 'fetchKeywordTrend',
      native: 'keyword_trend',
      about: '搜索量/排名/CPC 历史趋势（type 1=周 2=月）',
    },
    'keyword.competitor': {
      fn: product.fetchCompetitorKeywords,
      module: 'product',
      export: 'fetchCompetitorKeywords',
      native: 'competitor_product_keywords',
      about: '竞品自然位关键词（按曝光位置排序）',
    },
    'keyword.relation': {
      fn: keyword.fetchKeywordSearchResults,
      module: 'keyword',
      export: 'fetchKeywordSearchResults',
      native: 'keyword_search_results',
      about: '这个词下自然位的商品列表（词 → 商品），不是词本身的量',
    },

    // ---------- 卖家 ----------
    'seller.search': {
      fn: seller.fetchSellers,
      module: 'seller',
      export: 'fetchSellers',
      native: 'seller_search',
      about: '类目内卖家榜（只传有值的筛选条件，不把默认值当条件发出去）',
    },
    'seller.detail': {
      fn: seller.fetchSellerDetail,
      module: 'seller',
      export: 'fetchSellerDetail',
      native: 'seller_detail',
      about: '卖家详情：byId=true 用 seller_id，否则按卖家全名精确查',
    },

    // ---------- 广告 ----------
    'ads.structure': {
      fn: index.fetchAdStructure,
      module: 'index',
      export: 'fetchAdStructure',
      native: 'product_sp_ad_structure',
      about: '竞品广告结构（campaign / ad group / 押的词），没广告记录也是有效信息',
    },

    // ---------- 收藏夹（会改账号，只在该显式写的时候调） ----------
    'favorites.list': {
      fn: favorites.listFavorites,
      module: 'favorites',
      export: 'listFavorites',
      native: 'get_favorite_keyword',
      about: '按词典列收藏的词',
    },
    'favorites.dicts': {
      fn: favorites.listFavoriteDicts,
      module: 'favorites',
      export: 'listFavoriteDicts',
      native: 'get_favorite_keyword_dict',
      about: '列收藏词典',
    },
    'favorites.add': {
      fn: favorites.addFavorite,
      module: 'favorites',
      export: 'addFavorite',
      native: 'favorite_keyword',
      about: '收藏一个词（写操作）',
    },
    'favorites.del': {
      fn: favorites.delFavorite,
      module: 'favorites',
      export: 'delFavorite',
      native: 'del_favorite_keyword',
      about: '取消收藏（写操作）',
    },
    'favorites.move': {
      fn: favorites.moveFavorite,
      module: 'favorites',
      export: 'moveFavorite',
      native: 'change_favorite_keyword',
      about: '在词典之间挪词（写操作）',
    },

    // ---------- CLI 独有 ----------
    'cli.realtimeSerp': {
      fn: cli.fetchRealtimeSerp,
      module: 'cli',
      export: 'fetchRealtimeSerp',
      native: 'cli:KeywordSearchRealtimeRequest（+ StatusQuery / Collection）',
      about: '实时自然位 SERP：提交任务 → 轮询 → 取结果',
    },
    'cli.realtimeStatus': {
      fn: cli.queryRealtimeStatus,
      module: 'cli',
      export: 'queryRealtimeStatus',
      native: 'cli:KeywordSearchRealtimeRequestStatusQuery',
      about: '查实时 SERP 任务状态',
    },
    'cli.refreshProduct': {
      fn: cli.refreshProductRealtime,
      module: 'cli',
      export: 'refreshProductRealtime',
      native: 'cli:ProductRealtimeRequest（+ StatusQuery）',
      about: '触发单品实时刷新并等完成',
    },
    'cli.salesHistory': {
      fn: cli.fetchAsinSalesHistory,
      module: 'cli',
      export: 'fetchAsinSalesHistory',
      native: 'cli:AsinSalesVolume',
      about: 'ASIN 历史销量',
    },
    'cli.aiReport': {
      fn: cli.fetchAiReport,
      module: 'cli',
      export: 'fetchAiReport',
      native: 'cli:ProductAssistant（+ AIResult）',
      about: 'AI 选品报告：提交 → 等结果，有最低月销门槛',
    },
    'cli.imageSimilar': {
      fn: cli.fetchImageSimilar,
      module: 'cli',
      export: 'fetchImageSimilar',
      native: 'cli:SimilarProductRealtimeRequest（+ StatusQuery / Collection）',
      about: '主图搜同款（外观专利那道闸用的就是它）',
    },
    'cli.buyerQuestions': {
      fn: cli.fetchBuyerQuestions,
      module: 'cli',
      export: 'fetchBuyerQuestions',
      native: 'cli:AlexaQuestionsCollection（+ StatusQuery / ResultQuery）',
      about: '买家问答（下单前在纠结什么）',
    },
    'cli.brandProfile': {
      fn: cli.fetchBrandProfile,
      module: 'cli',
      export: 'fetchBrandProfile',
      native: 'cli:BrandRequest',
      about: '品牌档案（深挖前 0 成本排品牌坑）',
    },

    // ---------- 其它 ----------
    'meta.serverTime': {
      fn: index.fetchServerTime,
      module: 'index',
      export: 'fetchServerTime',
      native: 'get_time',
      about: '服务器时间（不带时区标记，别当 UTC 用）',
    },
    'meta.creditLeft': {
      fn: index.fetchCreditLeft,
      module: 'index',
      export: 'fetchCreditLeft',
      native: 'common_usage_query',
      about: '账户剩余额度（与平台无关，实现在 core/usage，这里只是出口）',
    },
  },
  nativeCapabilities: () => (typeof index.capabilities === 'function' ? index.capabilities() : null),
});

export default adapter;
