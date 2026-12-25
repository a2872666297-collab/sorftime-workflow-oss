// temu/adapter.mjs — Temu 适配器（2026-12-14；只引用，不实现）
//
// 映射理由：
//   · market.categoryReport 用 temu_category_search：一行 = 一个类目，传 node_id 圈定该类目，
//     这是 Temu 唯一的类目统计来源（类目名 → node_id 那条叫 seeds）；
//   · product.search 用 temu_product_search（fetchProductsFiltered）：多维度筛选比"按名搜"更适合选品；
//     按名搜那条（fetchProducts）没有对应能力名，故意不登记，避免两条路挤一个名字；
//   · product.detail / product.trend 分别对 product_request / product_trend；
//   · 店铺只有单店详情（temu_shop_request），登记成 seller.detail（不是 shops：没有店铺列表接口）；
//   · Temu 没有关键词 / 广告 / 内容 / 社媒接口，这些能力名一个都不登记。
import * as index from './index.mjs';
import * as catalog from './catalog.mjs';
import * as market from './market.mjs';
import * as product from './product.mjs';
import * as trend from './trend.mjs';
import {definePlatformAdapter} from '../core/protocol.mjs';

export const adapter = definePlatformAdapter({
  platform: 'temu',
  dir: 'temu',
  notes: index.notes ?? '',
  modules: {index, catalog, market, product, trend},
  capabilities: {
    'market.seeds': {
      fn: index.fetchSeeds,
      module: 'index',
      export: 'fetchSeeds',
      native: 'temu_category_search_from_name',
      about: '类目名 → node_id（大小写敏感，小写无结果先改大小写）',
    },
    'market.categoryTree': {
      fn: index.fetchCategoryTree,
      module: 'index',
      export: 'fetchCategoryTree',
      native: 'temu_category_tree',
      about: '类目树：不传 nodeId 给一级+二级，传 nodeId 给子类目',
    },
    'market.categoryReport': {
      fn: index.fetchMarket,
      module: 'index',
      export: 'fetchMarket',
      native: 'temu_category_search',
      about: '类目市场（一行一个类目；传 node_id 圈定）',
    },
    'product.search': {
      fn: index.fetchProductsFiltered,
      module: 'index',
      export: 'fetchProductsFiltered',
      native: 'temu_product_search',
      about: '多维筛选商品（node_id / 价格 / 销量 / 评分 / 品牌 / 卖家）',
    },
    'product.detail': {
      fn: index.fetchProductRequest,
      module: 'index',
      export: 'fetchProductRequest',
      native: 'temu_product_request',
      about: '单品详情（product_id 必传）',
    },
    'product.trend': {
      fn: index.fetchProductTrend,
      module: 'index',
      export: 'fetchProductTrend',
      native: 'temu_product_trend',
      about: '商品趋势（不传起止日期 = 近 1 年；跨 1 年以上更贵）',
    },
    'seller.detail': {
      fn: index.fetchShopRequest,
      module: 'index',
      export: 'fetchShopRequest',
      native: 'temu_shop_request',
      about: '单店详情（可以直接传店铺展示名，服务端自己解析成 shop_id）',
    },
  },
  nativeCapabilities: () => (typeof index.capabilities === 'function' ? index.capabilities() : null),
});

export default adapter;
