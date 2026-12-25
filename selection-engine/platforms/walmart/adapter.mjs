// walmart/adapter.mjs — Walmart 适配器（2026-12-14；只引用，不实现）
//
// 映射理由：
//   · market.categoryReport 用 category_report_by_node_id：它回的是**类目 Top100 商品数组**，
//     需求/集中度/价格全是 Top100 窗口聚合派生（不是平台直供的类目统计）；
//   · market.seeds 只能是 category_search_from_name：只回 {node_id, category_name}，没有市场统计；
//   · keyword.detail 用 keyword_detail：只有搜索量与首页均价，**没有 CPC / 点击 / 转化**，算不出 ACOS；
//   · keyword.relation 用 keyword_search_results：它给"这个词下自然位的商品"，是词 → 商品的对应关系；
//   · product.trafficTerms 是反向查词（listing → 曝光词），方向与 keyword.* 相反，所以单独一项；
//   · seller.variationSales 用 variation_sales_by_product_id：命名在 seller，回包却是日销序列，不是逐变体明细；
//   · Walmart 没有类目走势 / 店铺接口 / 广告结构 / 社媒，所以这些能力名一个都不登记。
import * as index from './index.mjs';
import * as favorites from './favorites.mjs';
import * as keyword from './keyword.mjs';
import * as market from './market.mjs';
import * as product from './product.mjs';
import * as seller from './seller.mjs';
import * as trend from './trend.mjs';
import {definePlatformAdapter} from '../core/protocol.mjs';

export const adapter = definePlatformAdapter({
  platform: 'walmart',
  dir: 'walmart',
  notes: index.notes ?? '',
  modules: {index, favorites, keyword, market, product, seller, trend},
  capabilities: {
    // ---------- 市场 ----------
    'market.seeds': {
      fn: index.fetchSeeds,
      module: 'index',
      export: 'fetchSeeds',
      native: 'walmart_category_search_from_name',
      about: '类目名 → [{nodeId, name}]，只有 id 和名字，别当结论',
    },
    'market.categoryTree': {
      fn: index.fetchCategoryTree,
      module: 'index',
      export: 'fetchCategoryTree',
      native: 'walmart_category_tree',
      about: '类目树；node_id 是 NodePath（父_子 下划线连接），必须整串传回',
    },
    'market.categoryReport': {
      fn: index.fetchMarket,
      module: 'index',
      export: 'fetchMarket',
      native: 'walmart_category_report_by_node_id',
      about: '类目市场：Top100 商品数组聚合出需求 / 集中度 / 价格（Top100 窗口口径）',
    },

    // ---------- 商品 ----------
    'product.search': {
      fn: index.fetchProducts,
      module: 'index',
      export: 'fetchProducts',
      native: 'walmart_product_search_from_name',
      about: '按名字搜商品列表',
    },
    'product.detail': {
      fn: index.fetchProductDetail,
      module: 'index',
      export: 'fetchProductDetail',
      native: 'walmart_product_detail_by_product_id',
      about: '单品详情（价格 / 销量 / 评分 / 属性，含 NodeTree）',
    },
    'product.content': {
      fn: index.fetchProductContent,
      module: 'index',
      export: 'fetchProductContent',
      native: 'walmart_product_content',
      about: 'Listing 内容（图片 / 属性 / 变体）',
    },
    'product.trend': {
      fn: index.fetchTrend,
      module: 'index',
      export: 'fetchTrend',
      native: 'walmart_product_trend_by_product_id',
      about: '商品趋势；trend_type 必传英文枚举（见 trend.mjs 的 TREND_TYPES）',
    },
    'product.trafficTerms': {
      fn: index.fetchProductTrafficTerms,
      module: 'index',
      export: 'fetchProductTrafficTerms',
      native: 'walmart_product_traffic_terms',
      about: '反向查词：这个 listing 最近曝光在哪些词下、份额与位次',
    },

    // ---------- 关键词（有意没有 CPC / 转化，不参与利润建模） ----------
    'keyword.detail': {
      fn: index.fetchKeywordEvidence,
      module: 'index',
      export: 'fetchKeywordEvidence',
      native: 'walmart_keyword_detail',
      about: '关键词证据：搜索量与首页均价，没有 CPC / 点击 / 转化',
    },
    'keyword.list': {
      fn: index.fetchKeywordList,
      module: 'index',
      export: 'fetchKeywordList',
      native: 'walmart_keyword_list',
      about: '关键词周榜（rank_min / rank_max 必传）',
    },
    'keyword.search': {
      fn: index.fetchKeywordSearchFromName,
      module: 'index',
      export: 'fetchKeywordSearchFromName',
      native: 'walmart_keyword_search_from_name',
      about: '按名字搜词（20 条/页，只有需求侧与首页统计）',
    },
    'keyword.extends': {
      fn: index.fetchKeywordExtends,
      module: 'index',
      export: 'fetchKeywordExtends',
      native: 'walmart_keyword_extends',
      about: '长尾扩展词（同样只有搜索量 / 首页统计）',
    },
    'keyword.relation': {
      fn: index.fetchKeywordSearchResults,
      module: 'index',
      export: 'fetchKeywordSearchResults',
      native: 'walmart_keyword_search_results',
      about: '这个词下自然位的**商品行**（词 → 商品），不是关键词行',
    },

    // ---------- 卖家 ----------
    'seller.variationSales': {
      fn: index.fetchVariationSales,
      module: 'index',
      export: 'fetchVariationSales',
      native: 'walmart_product_variation_sales_by_product_id',
      about: '变体销量：回包是日销序列而非逐变体明细（不传日期 = 近 30 天）',
    },

    // ---------- 收藏夹（会改账号，只在显式写的时候调） ----------
    'favorites.list': {
      fn: favorites.listFavorites,
      module: 'favorites',
      export: 'listFavorites',
      native: 'walmart_get_favorite_keyword',
      about: '按词典列收藏的词',
    },
    'favorites.dicts': {
      fn: favorites.listFavoriteDicts,
      module: 'favorites',
      export: 'listFavoriteDicts',
      native: 'walmart_get_favorite_keyword_dict',
      about: '列收藏词典',
    },
    'favorites.add': {
      fn: favorites.addFavorite,
      module: 'favorites',
      export: 'addFavorite',
      native: 'walmart_favorite_keyword',
      about: '收藏一个词（写操作）',
    },
    'favorites.del': {
      fn: favorites.delFavorite,
      module: 'favorites',
      export: 'delFavorite',
      native: 'walmart_del_favorite_keyword',
      about: '取消收藏（写操作）',
    },
    'favorites.move': {
      fn: favorites.moveFavorite,
      module: 'favorites',
      export: 'moveFavorite',
      native: 'walmart_change_favorite_keyword',
      about: '在词典之间挪词（写操作）',
    },
  },
  nativeCapabilities: () => (typeof index.capabilities === 'function' ? index.capabilities() : null),
});

export default adapter;
