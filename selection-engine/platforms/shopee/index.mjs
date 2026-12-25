// shopee/index.mjs — Shopee 适配器
//
// 能力声明理由：
//   market  : 但**没有市场快照工具**。类目级指标只能从 shopee_category_trend 逐维度取（一次一维），
//             本适配器把"最新点"填进 marketRecord，多维度需要多次调用（见 market.mjs SUGGESTED_METRICS）。
//   product : shopee_product_search / product_search_from_name / product_request。
//   trend   : shopee_category_trend + shopee_product_trend，同一扁平交错数组格式。
//   不声明 keyword：只有关键词**索引**（shopee_keyword_search）+ 关键词相关商品（keyword_relation_results，
//                   给销量份额不给 CPC/点击/转化）→ 算不出 ACOS，声明了会让 profit 阶段拿半个数据编结论。
//   不声明 content：shopee_product_content 工具**存在**，但本轮没抓夹具验证字段形状、没写映射 → 不声明；
//                   也没有评论工具（17 个工具里无 product_reviews）。
//   不声明 ads / ip / supply / social：17 个工具里没有对应数据源。
//
// 本轮补齐的 4 个接口（全部真实调用验证过，夹具在 fixtures/）：
//   category_tree / product_request / shop_request / keyword_relation_results
//
// ⚠️ 站点参数实测硬约束（端点文档 2026-10-10 + 本次实测）：8 站 VN/ID/SG/TH/MY/TW/PH/BR，
//    不传 site 报 "Please specify the site"，传 US 报错。所有调用必须显式传合法 site。
import {guardedCall as callTool} from '../core/budget.mjs';
import {
  fromCategoryReport,
  fromCategoryTrend,
  SHOPEE_CURRENCY,
  TREND_METRIC_MAP,
  SUGGESTED_METRICS,
} from './market.mjs';
import {fromProductSearch, fromKeywordSearch, fromProductContent, shopSignals} from './product.mjs';
import {parseShopeeSeries, seriesSummary, formatShopeeDate} from './trend.mjs';
import {parseCategoryTree, fromProductRequest, fromKeywordRelationResults} from './catalog.mjs';
import {fromShopRequest} from './shop.mjs';

export const notes =
  'Shopee 8 站（VN/ID/SG/TH/MY/TW/PH/BR），site 实测必传合法枚举，不传/传 US 直接报错。' +
  '关键实测：`shopee_category_search_from_name` 只给 {node_id, category_name}；2026-12-15 起有 `shopee_category_report`' +
  '（平台直报 Top500 统计，供 market 类目体检单列），但选品适配器的大盘仍从 `shopee_category_trend` 取，' +
  '`shopee_category_request` 是"类目下产品"不是市场，`shopee_category_trend` ' +
  '而且**一次只返回一个 trend_index 维度**（72+ 枚举），回包是扁平交错数组 [YYYYMMDD, value, ...]，日期是整数。' +
  '因此 market 能力是"逐维度取最新点"，抓 N 个维度 = N 次真实调用；缺的维度保持 null。' +
  '`shopee_product_search_from_name` 的 data 是裸数组，而多维筛选版 `shopee_product_search` 是 data.products[] 嵌套，两种都兼容。' +
  '本轮补齐：`category_tree`（node_id 是纯数字字符串，不是 NodePath）/ `product_request`（data 是**单个商品对象**）/ ' +
  '`shop_request`（**Top500 快照**口径，shop_star=0 表示未评分，shop_location 可能是空串）/ ' +
  '`keyword_relation_results`（关键词→畅销商品，saleshare 已是百分数，用 pctPoints）。' +
  '口径：sales_count = 月销，his_sales_count = **累计**销量（≠年度，故 salesYearly 为 null）。' +
  '无 CPC/转化数据 → 不声明 keyword，不参与利润建模。' +
  'content 工具（product_content）存在，但本轮未验证字段形状 → 未声明 content。';

export function capabilities() {
  // keywordDiscovery：keyword_relation_results 给关键词关联商品（无 CPC→仍不声明 keyword）
  // seller：shop_request 给店铺 Top500 快照
  return ['market', 'product', 'trend', 'keywordDiscovery', 'seller'];
}

// ---------- 真实调用 ----------

/** 种子发现：类目名 → node_id（没有市场统计，别当结论） */
export async function fetchSeeds({name, site = 'SG'} = {}) {
  const raw = await callTool('shopee_category_search_from_name', {name, site});
  const rows = raw?.data ?? raw;
  if (!Array.isArray(rows)) throw new Error('shopee_category_search_from_name 的 data 不是数组');
  return rows.map((r) => ({nodeId: String(r.node_id), name: r.category_name ?? null}));
}

/**
 * 类目市场：逐维度拉 trend_index 再取最新点。
 * @param {string} nodeId
 * @param {{site?:string, name?:string, metrics?:string[]}} opts
 *   metrics 默认只拉 1 个维度（1 次调用）；要多维就显式传，成本线性。
 */
export async function fetchMarket(nodeId, {site = 'SG', name = null, metrics = ['MonthlySalesVolume']} = {}) {
  for (const m of metrics) {
    if (!(m in TREND_METRIC_MAP) && !/^[A-Za-z0-9]+$/.test(m)) throw new Error(`非法 trend_index: ${m}`);
  }
  const entries = [];
  for (const index of metrics) {
    const raw = await callTool('shopee_category_trend', {node_id: String(nodeId), site, trend_index: index});
    entries.push({index, raw});
  }
  return fromCategoryTrend({nodeId: String(nodeId), name, site, entries});
}

/**
 * 类目统计报告（shopee_category_report，2026-12-15 接入）：平台直报 Top500 窗口，一次一个类目。
 * 与 fetchMarket 的逐维度趋势并行存在，口径不同，调用方分别标注。
 */
export async function fetchCategoryReport({nodeId, name = null, site = 'SG'} = {}) {
  if (!SHOPEE_CURRENCY[site])
    throw new Error(`shopee_category_report 的 site 必须是 ${Object.keys(SHOPEE_CURRENCY).join('/')}，收到 ${site}`);
  if (!nodeId) throw new Error('shopee_category_report 需要 nodeId');
  const raw = await callTool('shopee_category_report', {node_id: String(nodeId), shopee_site: site});
  return fromCategoryReport(raw, {nodeId: String(nodeId), name, site});
}

/** 商品列表（按名搜索，data 为裸数组） */
export async function fetchProducts({name, site = 'SG', page = 1} = {}) {
  const raw = await callTool('shopee_product_search_from_name', {name, site, page});
  return fromProductSearch(raw, {site});
}

/** 多维筛选商品（响应是 data.products[] 嵌套） */
export async function fetchProductsFiltered({nodeId, site = 'SG', page = 1, ...filters} = {}) {
  const raw = await callTool('shopee_product_search', {
    site,
    page,
    ...(nodeId ? {node_id: String(nodeId)} : {}),
    ...filters,
  });
  return fromProductSearch(raw, {site});
}

/** 单维趋势（类目或商品同格式） */
export async function fetchTrend({nodeId, productId, site = 'SG', index = 'MonthlySalesVolume'} = {}) {
  const raw = nodeId
    ? await callTool('shopee_category_trend', {node_id: String(nodeId), site, trend_index: index})
    : await callTool('shopee_product_trend', {product_id: String(productId), site});
  const points = parseShopeeSeries(raw);
  return {index, points, summary: seriesSummary(points)};
}

// ---------- 本轮补齐：类目树 / 商品详情 / 店铺 / 关键词相关商品 ----------

/** 类目树：不传 nodeId 取一级+二级；传 nodeId 取该节点子类目（node_id 是纯数字字符串） */
export async function fetchCategoryTree({nodeId = null, site = 'SG'} = {}) {
  const raw = await callTool('shopee_category_tree', {
    site,
    ...(nodeId ? {node_id: String(nodeId)} : {}),
  });
  const rec = parseCategoryTree(raw);
  rec.provenance.site = site;
  return rec;
}

/** 商品详情：product_id 必传（data 是单个商品对象，不是数组） */
export async function fetchProductRequest(productId, {site = 'SG'} = {}) {
  const raw = await callTool('shopee_product_request', {product_id: String(productId), site});
  return fromProductRequest(raw, {site});
}

/** 店铺详情：shop_id 必传；数据是 Top500 快照口径，不是全店统计 */
export async function fetchShopRequest(shopId, {site = 'SG'} = {}) {
  const raw = await callTool('shopee_shop_request', {shop_id: String(shopId), site});
  return fromShopRequest(raw, {site});
}

/** 关键词相关商品：给该词下卖得好的商品与销量份额（saleshare 已是百分数） */
export async function fetchKeywordRelationResults(keyword, {site = 'SG', page = 1} = {}) {
  if (!keyword) throw new Error('fetchKeywordRelationResults 需要 keyword');
  const raw = await callTool('shopee_keyword_relation_results', {keyword, site, page});
  return fromKeywordRelationResults(raw, {site, keyword});
}

// ---------- 2026-11-27 晚补齐：类目 Top 榜 / 关键词索引 / Listing 内容 ----------

/** 类目 Best Seller 榜：data={sub_category, products[]}，页面大小与排序由平台定 */
export async function fetchCategoryRequest(nodeId, {site = 'SG', page = 1} = {}) {
  const raw = await callTool('shopee_category_request', {node_id: String(nodeId), site, page});
  return fromProductSearch(raw, {site});
}

/** 关键词索引：搜索量 / CPC / 商品数 / 12 个月走势（没有点击和转化率） */
export async function fetchKeywordSearch(keyword, {site = 'SG', page = 1} = {}) {
  if (!keyword) throw new Error('fetchKeywordSearch 需要 keyword');
  const raw = await callTool('shopee_keyword_search', {keyword, site, page});
  return fromKeywordSearch(raw, {site});
}

/**
 * 热搜词榜：不传 keyword 时接口按月搜索量降序回榜（2026-12-01 实测 SG 站首页 rank 1-20）。
 * 用途是给「方向词」——每个平台必须用平台自己的热词，拿亚马逊那套方向词在 Shopee 搜类目全不命中。
 */
export async function fetchTrendingKeywords({site = 'SG', page = 1} = {}) {
  const raw = await callTool('shopee_keyword_search', {site, page});
  return fromKeywordSearch(raw, {site});
}

/** 商品内容：图片、优惠券、发货地（补充 product_request 不含的展示信息） */
export async function fetchProductContent(productId, {site = 'SG'} = {}) {
  const raw = await callTool('shopee_product_content', {product_id: String(productId), site});
  return fromProductContent(raw, {site});
}

export {
  fromCategoryTrend,
  fromProductSearch,
  fromKeywordSearch,
  fromProductContent,
  shopSignals,
  parseShopeeSeries,
  seriesSummary,
  formatShopeeDate,
  SHOPEE_CURRENCY,
  TREND_METRIC_MAP,
  SUGGESTED_METRICS,
  parseCategoryTree,
  fromProductRequest,
  fromKeywordRelationResults,
  fromShopRequest,
};
