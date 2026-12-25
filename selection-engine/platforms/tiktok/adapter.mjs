// tiktok/adapter.mjs — TikTok Shop 适配器（2026-12-14；只引用，不实现）
//
// 映射理由：
//   · market.categoryReport 用 tiktok_category_search：它给类目 **Top-300 窗口**的销量/均价/top10 集中度/店铺数；
//   · market.seeds 用 category_search_from_name：只回 {node_id, category_name}，没有市场统计，只能当种子；
//   · seller.search / seller.shops / seller.detail 分别对 shop_search_from_name / shop_search / shop_request
//     —— TikTok 三个都给（前两个名字像，但一个是按名/商品/品牌搜、一个是不带名字的多维筛选）；
//   · content.* 指向视频 / 达人 / 品牌那一族：TikTok 的"内容"是**推广短视频**，不是 listing A+ 或买家评论；
//   · TikTok **不登记 keyword**：18 个工具里没有 CPC / 点击 / 搜索转化，算不出 ACOS（video_tag 是视频标签，不是搜索量）。
import * as index from './index.mjs';
import * as content from './content.mjs';
import * as market from './market.mjs';
import * as product from './product.mjs';
import * as trend from './trend.mjs';
import {definePlatformAdapter} from '../core/protocol.mjs';

export const adapter = definePlatformAdapter({
  platform: 'tiktok',
  dir: 'tiktok',
  notes: index.notes ?? '',
  modules: {index, content, market, product, trend},
  capabilities: {
    // ---------- 市场 ----------
    'market.seeds': {
      fn: index.categorySearchFromName,
      module: 'index',
      export: 'categorySearchFromName',
      native: 'tiktok_category_search_from_name',
      about: '类目名 → node_id（只有 id / name，没有市场统计）',
    },
    'market.categoryTree': {
      fn: index.categoryTree,
      module: 'index',
      export: 'categoryTree',
      native: 'tiktok_category_tree',
      about: '类目树（不传 nodeId 时回顶层+二级）',
    },
    'market.categoryReport': {
      fn: index.categorySearch,
      module: 'index',
      export: 'categorySearch',
      native: 'tiktok_category_search',
      about: '类目统计（Top-300 窗口口径；集中度只有 top10，没有 top3）',
    },
    'market.categoryTrend': {
      fn: index.categoryTrend,
      module: 'index',
      export: 'categoryTrend',
      native: 'tiktok_category_trend',
      about: '类目单维走势（trend_index 0-33，一次一个维度，每维一次调用）',
    },

    // ---------- 商品 ----------
    'product.search': {
      fn: index.productSearch,
      module: 'index',
      export: 'productSearch',
      native: 'tiktok_product_search',
      about: '多维筛选商品（node_id 可省略，其余筛选原样透传）',
    },
    'product.detail': {
      fn: index.productRequest,
      module: 'index',
      export: 'productRequest',
      native: 'tiktok_product_request',
      about: '单品详情（product_id 必传，data 是对象）',
    },
    'product.trend': {
      fn: index.productTrend,
      module: 'index',
      export: 'productTrend',
      native: 'tiktok_product_trend',
      about: '商品趋势（type=1 周更 / 2 月更，内含多条扁平交错数组）',
    },

    // ---------- 卖家 / 店铺 ----------
    'seller.search': {
      fn: index.shopSearchFromName,
      module: 'index',
      export: 'shopSearchFromName',
      native: 'tiktok_shop_search_from_name',
      about: '按名 / 商品 / 品牌搜卖家（query_type 1-3）',
    },
    'seller.shops': {
      fn: index.fetchShops,
      module: 'index',
      export: 'fetchShops',
      native: 'tiktok_shop_search',
      about: '卖家列表（多维筛选，参数原样透传；不是按名搜）',
    },
    'seller.detail': {
      fn: index.shopRequest,
      module: 'index',
      export: 'shopRequest',
      native: 'tiktok_shop_request',
      about: '单店详情',
    },

    // ---------- 内容（推广短视频 / 达人 / 品牌） ----------
    'content.videos': {
      fn: index.videoSearchFromName,
      module: 'index',
      export: 'videoSearchFromName',
      native: 'tiktok_video_search_from_name',
      about: '视频搜索（query_type 1-6），带播放 / 点赞 / 评论 / 达人粉丝',
    },
    'content.video': {
      fn: index.videoRequest,
      module: 'index',
      export: 'videoRequest',
      native: 'tiktok_video_request',
      about: '单条视频（字段形状未验证，原样透传并标 verified=false）',
    },
    'content.videoTags': {
      fn: index.videoTagSearch,
      module: 'index',
      export: 'videoTagSearch',
      native: 'tiktok_video_tag_search',
      about: '视频标签统计（不是关键词搜索量）',
    },
    'content.authors': {
      fn: index.authorSearchFromName,
      module: 'index',
      export: 'authorSearchFromName',
      native: 'tiktok_author_search_from_name',
      about: '达人搜索（query_type 1 名称 / 2 商品 / 3 品牌 / 4 卖家）',
    },
    'content.author': {
      fn: index.authorRequest,
      module: 'index',
      export: 'authorRequest',
      native: 'tiktok_author_request',
      about: '达人详情（形状未验证，原样透传）',
    },
    'content.brands': {
      fn: index.brandSearchFromName,
      module: 'index',
      export: 'brandSearchFromName',
      native: 'tiktok_brand_search_from_name',
      about: '品牌搜索（query_type 1 商品 / 2 名称 / 3 卖家）',
    },
  },
  nativeCapabilities: () => (typeof index.capabilities === 'function' ? index.capabilities() : null),
});

export default adapter;
