// shopee/adapter.mjs — Shopee 适配器（2026-12-14；只引用，不实现）
//
// 映射理由：
//   · market.seeds 用 category_search_from_name：只回 node_id / 类目名，没有市场统计；
//   · market.categoryTrend 与 product.trend 指向**同一个** fetchTrend：它按传参分派
//     （给 nodeId 打 shopee_category_trend，给 productId 打 shopee_product_trend），
//     所以两项都登记、about 各自写清该传哪个参数；
//   · product.search 用 shopee_product_search（多维筛选）而不是按名搜那条：选品要的是类目内筛选；
//   · keyword.list 用词热搜榜那条（同一个 shopee_keyword_search，不传 keyword 时按月搜索量降序回榜）；
//   · keyword.detail 用 shopee_keyword_search：搜索量 / CPC / 商品数 / 12 个月走势（没有点击和转化率）；
//   · keyword.relation 用 shopee_keyword_relation_results：该词下卖得好的商品与销量份额；
//   · 店铺只有单店详情（shopee_shop_request，Top500 快照口径），登记成 seller.detail；
//   · Shopee 没有类目统计 / 类目报告 / 广告 / 内容 / 社媒，这些能力名一个都不登记。
import * as index from './index.mjs';
import * as catalog from './catalog.mjs';
import * as favorites from './favorites.mjs';
import * as market from './market.mjs';
import * as product from './product.mjs';
import * as shop from './shop.mjs';
import * as trend from './trend.mjs';
import {definePlatformAdapter} from '../core/protocol.mjs';

export const adapter = definePlatformAdapter({
  platform: 'shopee',
  dir: 'shopee',
  notes: index.notes ?? '',
  modules: {index, catalog, favorites, market, product, shop, trend},
  capabilities: {
    // ---------- 市场 ----------
    'market.seeds': {
      fn: index.fetchSeeds,
      module: 'index',
      export: 'fetchSeeds',
      native: 'shopee_category_search_from_name',
      about: '类目名 → node_id（没有市场统计，别当结论）',
    },
    'market.categoryTree': {
      fn: index.fetchCategoryTree,
      module: 'index',
      export: 'fetchCategoryTree',
      native: 'shopee_category_tree',
      about: '类目树：不传 nodeId 给一级+二级，传 nodeId 给子类目',
    },
    'market.categoryTrend': {
      fn: index.fetchTrend,
      module: 'index',
      export: 'fetchTrend',
      native: 'shopee_category_trend',
      about: '类目走势：传 {nodeId, index} 走类目那条（同一个 fetchTrend，给 productId 就是商品走势）',
    },

    // ---------- 商品 ----------
    'product.search': {
      fn: index.fetchProductsFiltered,
      module: 'index',
      export: 'fetchProductsFiltered',
      native: 'shopee_product_search',
      about: '多维筛选商品（响应是 data.products[] 嵌套）',
    },
    'product.detail': {
      fn: index.fetchProductRequest,
      module: 'index',
      export: 'fetchProductRequest',
      native: 'shopee_product_request',
      about: '单品详情（product_id 必传，data 是单个商品对象）',
    },
    'product.content': {
      fn: index.fetchProductContent,
      module: 'index',
      export: 'fetchProductContent',
      native: 'shopee_product_content',
      about: '商品内容：图片 / 优惠券 / 发货地（补充详情里没有的展示信息）',
    },
    'product.trend': {
      fn: index.fetchTrend,
      module: 'index',
      export: 'fetchTrend',
      native: 'shopee_product_trend',
      about: '商品走势：传 {productId} 走商品那条（同一个 fetchTrend，给 nodeId 就是类目走势）',
    },

    // ---------- 关键词 ----------
    'keyword.list': {
      fn: index.fetchTrendingKeywords,
      module: 'index',
      export: 'fetchTrendingKeywords',
      native: 'shopee_keyword_search（不传 keyword = 热搜词榜）',
      about: '热搜词榜（按月搜索量降序），给方向词用平台自己的词',
    },
    'keyword.detail': {
      fn: index.fetchKeywordSearch,
      module: 'index',
      export: 'fetchKeywordSearch',
      native: 'shopee_keyword_search',
      about: '单词索引：搜索量 / CPC / 商品数 / 12 个月走势（没有点击与转化率）',
    },
    'keyword.relation': {
      fn: index.fetchKeywordRelationResults,
      module: 'index',
      export: 'fetchKeywordRelationResults',
      native: 'shopee_keyword_relation_results',
      about: '该词下卖得好的商品与销量份额（词 → 商品）',
    },

    // ---------- 卖家 ----------
    'seller.detail': {
      fn: index.fetchShopRequest,
      module: 'index',
      export: 'fetchShopRequest',
      native: 'shopee_shop_request',
      about: '单店详情（Top500 快照口径，不是全店统计）',
    },

    // ---------- 收藏夹（会改账号，只在显式写的时候调） ----------
    'favorites.list': {
      fn: favorites.listFavorites,
      module: 'favorites',
      export: 'listFavorites',
      native: 'shopee_get_favorite_keyword',
      about: '按词典列收藏的词',
    },
    'favorites.dicts': {
      fn: favorites.listFavoriteDicts,
      module: 'favorites',
      export: 'listFavoriteDicts',
      native: 'shopee_get_favorite_keyword_dict',
      about: '列收藏词典',
    },
    'favorites.add': {
      fn: favorites.addFavorite,
      module: 'favorites',
      export: 'addFavorite',
      native: 'shopee_favorite_keyword',
      about: '收藏一个词（写操作）',
    },
    'favorites.del': {
      fn: favorites.delFavorite,
      module: 'favorites',
      export: 'delFavorite',
      native: 'shopee_del_favorite_keyword',
      about: '取消收藏（写操作）',
    },
    'favorites.move': {
      fn: favorites.moveFavorite,
      module: 'favorites',
      export: 'moveFavorite',
      native: 'shopee_change_favorite_keyword',
      about: '在词典之间挪词（写操作）',
    },
  },
  nativeCapabilities: () => (typeof index.capabilities === 'function' ? index.capabilities() : null),
});

export default adapter;
