// temu/index.mjs — Temu 适配器
//
// 能力声明理由：
//   market  : temu_category_search（全 Sorftime 类目级筛选最富的工具，20 组维度）给 Top-100 类目统计。
//             ⚠️ 是 Top100 窗口口径；且只给 top10 集中度，schema 要 top3 → 保持 null 不硬凑。
//   product : temu_product_search（多维筛选、按月销降序；2026-11-27 实调服务端筛选生效）/ product_search_from_name /
//             product_request / category_request（类目畅销榜）。
//   trend   : temu_product_trend 月度六指标（2026-11-27 实调验证，见 trend.mjs）。
//   不声明 keyword / content / ads / ip / supply / social：Temu 9 个工具里没有这些数据源。
//   不声明 watchlist：Temu 工具集里没有收藏夹接口（旧声明是错的，2026-11-27 删）。
//
// 本轮补齐的 4 个接口（全部真实调用验证过，夹具在 fixtures/）：
//   category_tree / category_request / product_request / shop_request
//
// ⚠️ 站点只有 US/EU 两站；`temu_category_search_from_name` 实测**大小写敏感**（"kitchen" 无结果，"Kitchen" 有）。
// ⚠️ `temu_shop_request` 的 shop_id **实测可传店铺展示名**（"ZHNC" → shop_id 634418215521756），
//    商品行里的 store_name 因此也能直接复用；不要因为没有数字 shop_id 就放弃这个接口。
import {guardedCall as callTool} from '../core/budget.mjs';
import {provenance} from '../core/schema.mjs';
import {fromCategoryReport, fromCategorySearch, parseCategorySeeds, TEMU_CURRENCY} from './market.mjs';
import {fromProductSearch, productSignals, parseTemuTaxonomy} from './product.mjs';
import {parseCategoryTree, fromCategoryRequest, fromProductRequest, fromShopRequest} from './catalog.mjs';
import {parseTemuTrend, temuMonthlySales, TEMU_TREND_METRICS} from './trend.mjs';

export const notes =
  'Temu 仅 US/EU 两站。关键实测：`temu_category_search_from_name` 只返回 {node_id, category_name}，' +
  '而且**大小写敏感**（"kitchen" 返回 No data available，"Kitchen" 才命中）；选品适配器大盘调 `temu_category_search`，' +
  '2026-12-15 起 market 类目体检另调 `temu_category_report`（平台直报 Top320 统计，口径分开）。' +
  '`temu_category_search` 口径是 **Top-100 窗口**（doc 原文 "Total monthly sales count of Top-100 products"），' +
  '且只给 top10 集中度 → schema 的 top3* 保持 null，旁挂 competition.top10*。' +
  '归一化陷阱：Temu 的 *_ratio / _mom 字段**已经是百分数**（0.43 = 0.43%），必须 num()，不能 pct()（会被放大 100 倍）。' +
  '商品标题字段是 product_name（不是 title），photo 是单张字符串；brand_name/store_name 可能是空串 → 转 null。' +
  'cumulative_sale_count 是累计销量 ≠ 年度 → salesYearly 为 null。' +
  '无 keyword 工具 → 不声明 keyword，不参与利润建模；trend 工具存在但本轮未验证字段 → 不声明。' +
  '本轮补齐：`category_tree`（node_id 是纯数字字符串）/ `category_request`（data={is_sub_category,products[]}，' +
  '类目畅销榜，is_sub_category=true 才是叶子类目）/ `product_request`（data 是单个商品对象）/ ' +
  '`shop_request`（**shop_id 实测可传店铺展示名**；shop_fans_count 才是粉丝数，fans_count 是重复字段；' +
  '空的 max/second/third_sale_category 是占位 → 丢成 null，不是卖了 0 件）。';

export function capabilities() {
  return ['market', 'product', 'trend', 'seller'];
}

// ---------- 真实调用 ----------

/** 种子发现：类目名 → node_id（⚠️ 大小写敏感，小写无结果先改大小写） */
export async function fetchSeeds({name, site = 'US'} = {}) {
  const raw = await callTool('temu_category_search_from_name', {name, site});
  return parseCategorySeeds(raw);
}

/** 类目市场：temu_category_search 一行 = 一个类目；传 node_id 圈定该类目 */
export async function fetchMarket({nodeId, name = null, site = 'US'} = {}) {
  const raw = await callTool('temu_category_search', {
    site,
    ...(nodeId ? {node_id: String(nodeId)} : {}),
  });
  return fromCategorySearch(raw, {nodeId, site, name});
}

/**
 * 类目统计报告（temu_category_report，2026-12-15 接入）：平台直报 Top320 窗口，一次一个类目。
 * 与 fetchMarket 的 temu_category_search（Top100 窗口）口径不同，调用方分别标注。
 */
export async function fetchCategoryReport({nodeId, name = null, site = 'US'} = {}) {
  if (!TEMU_CURRENCY[site])
    throw new Error(`temu_category_report 的 site 必须是 ${Object.keys(TEMU_CURRENCY).join('/')}，收到 ${site}`);
  if (!nodeId) throw new Error('temu_category_report 需要 nodeId');
  const raw = await callTool('temu_category_report', {node_id: String(nodeId), temu_site: site});
  return fromCategoryReport(raw, {nodeId: String(nodeId), name, site});
}

/** 商品列表（按名搜索） */
export async function fetchProducts({name, site = 'US', page = 1} = {}) {
  const raw = await callTool('temu_product_search_from_name', {name, site, page});
  return fromProductSearch(raw, {site});
}

/** 多维筛选商品（node_id/价格/销量/评分等） */
export async function fetchProductsFiltered({
  nodeId,
  site = 'US',
  page = 1,
  brand = '',
  sellerName = '',
  ...filters
} = {}) {
  const raw = await callTool('temu_product_search', {
    node_id: String(nodeId ?? ''),
    site,
    page,
    brand: brand ?? '',
    seller_name: sellerName ?? '',
    ...filters,
  });
  return fromProductSearch(raw, {site});
}

// ---------- 本轮补齐：类目树 / 类目畅销榜 / 商品详情 / 店铺详情 ----------

/** 类目树：不传 nodeId 取一级+二级；传 nodeId 取该节点子类目（node_id 是纯数字字符串） */
export async function fetchCategoryTree({nodeId = null, site = 'US'} = {}) {
  const raw = await callTool('temu_category_tree', {
    site,
    ...(nodeId ? {node_id: String(nodeId)} : {}),
  });
  const rec = parseCategoryTree(raw);
  rec.provenance.site = site;
  return rec;
}

/** 类目畅销榜（Best Seller）：node_id 必传；is_sub_category=true 表示叶子类目 */
export async function fetchCategoryRequest({nodeId, site = 'US', page = 1} = {}) {
  if (!nodeId) throw new Error('fetchCategoryRequest 需要 nodeId');
  const raw = await callTool('temu_category_request', {node_id: String(nodeId), site, page});
  return fromCategoryRequest(raw, {nodeId, site});
}

/** 商品详情：product_id 必传（data 是单个商品对象） */
export async function fetchProductRequest(productId, {site = 'US'} = {}) {
  const raw = await callTool('temu_product_request', {product_id: String(productId), site});
  return fromProductRequest(raw, {site});
}

/**
 * 商品月度趋势（2026-11-27 实调验证）：销量/累计销量/销售额/均价/评论数/星级六个月度序列。
 * query_start/query_end 不传 = 近 1 年；跨 1 年以上每次 10 点额度。
 */
export async function fetchProductTrend(productId, {site = 'US', queryStart = null, queryEnd = null} = {}) {
  const args = {
    product_id: String(productId),
    site,
    ...(queryStart ? {query_start: queryStart} : {}),
    ...(queryEnd ? {query_end: queryEnd} : {}),
  };
  return {
    ...parseTemuTrend(await callTool('temu_product_trend', args)),
    provenance: provenance('temu_product_trend', args),
  };
}

/**
 * 店铺详情：shop_id 必传 —— **实测可以直接传店铺展示名**（如商品行里的 store_name "ZHNC"），
 * 服务端会自己解析成数字 shop_id。传数字 ID 同样有效。
 */
export async function fetchShopRequest(shopId, {site = 'US'} = {}) {
  const raw = await callTool('temu_shop_request', {shop_id: String(shopId), site});
  return fromShopRequest(raw, {site, shopId});
}

export {
  fromCategorySearch,
  fromProductSearch,
  productSignals,
  parseCategorySeeds,
  parseTemuTaxonomy,
  TEMU_CURRENCY,
  parseCategoryTree,
  fromCategoryRequest,
  fromProductRequest,
  fromShopRequest,
  parseTemuTrend,
  temuMonthlySales,
  TEMU_TREND_METRICS,
};
