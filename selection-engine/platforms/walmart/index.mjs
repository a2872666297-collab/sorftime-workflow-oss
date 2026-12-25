// walmart/index.mjs — Walmart 适配器
//
// 能力声明理由（不虚报，逐条对应实测工具）：
//   market   : walmart_category_report_by_node_id 给类目 Top100 商品数组，可聚合出需求/集中度/价格。
//              ⚠️ 是 Top100 窗口派生，不是平台直供的类目统计。
//   product  : walmart_product_search_from_name / product_detail_by_product_id / product_variation_sales 等。
//   trend    : walmart_product_trend_by_product_id（裸扁平数组，见 trend.mjs）。
//   不声明 keyword：关键词族（keyword_detail/list/search_from_name/extends、product_traffic_terms）全部
//                   只有搜索量/首页均价/曝光位次，**没有 CPC/点击/转化**，算不出 ACOS —— 见 keyword.mjs。
//   不声明 content：walmart_product_content 工具**存在**，但本轮没抓夹具验证字段形状，没有映射模块就不声明
//                   （补 1 次 product_content 探测即可解锁 content）。
//   不声明 ads / ip / supply / social：本平台 19 个工具里没有这些数据源。
//
// 本轮补齐的 7 个接口（全部真实调用验证过，夹具在 fixtures/）：
//   category_tree / keyword_list / keyword_search_from_name / keyword_search_results / keyword_extends /
//   product_traffic_terms / product_variation_sales_by_product_id
//
// 实测硬约束：
//   Walmart 的类目 node_id 是 **NodePath**（父_子 用下划线连，如 "1005862_1001487"），不是纯数字；
//   传回任何类目/趋势接口时必须原样传整个字符串，不能只截最后一段。
import {guardedCall as callTool} from '../core/budget.mjs';
import {provenance} from '../core/schema.mjs';
import {fromCategoryReport, fromTop100, parseCategorySearch, inferNodeId} from './market.mjs';
import {fromProductSearch, fromProductContent, productSignals, badgesOf} from './product.mjs';
import {parseFlatSeries, seriesSummary, TREND_TYPES} from './trend.mjs';
import {
  fromKeywordDetail,
  fromKeywordList,
  fromKeywordSearchResults,
  fromProductTrafficTerms,
  formatWalmartUpdate,
  KEYWORD_EVIDENCE_LIMITS,
} from './keyword.mjs';
import {fromVariationSales, VARIATION_SALES_LIMITS} from './seller.mjs';
import {parseCategoryTreeLevels} from '../core/category-tree.mjs';

export const notes =
  'Walmart 仅 US 单站（19 个业务工具全部无 site 参数）。' +
  '关键实测：`walmart_category_search_from_name` 只返回 {node_id, category_name}，没有市场统计；' +
  '选品适配器的市场数据调 `walmart_category_report_by_node_id`，它返回的是**类目 Top100 商品数组**，' +
  '所以需求/集中度/价格是 Top100 窗口聚合派生（provenance.aggregation=top100_window）；' +
  '2026-12-15 起 market 类目体检另调 `walmart_category_report`（平台直报 Top100 统计，口径分开）。' +
  '趋势接口返回**裸扁平数组** [date,value,...]（无 {doc,data} 包裹），日期 "YYYY-MM-DD"、数值是字符串。' +
  '绝对没有退货率/转化率来源（19 个工具里不存在），quality 一律 null。' +
  'keyword_detail 只有搜索量与首页均价，没有 CPC/点击/转化 → **不声明 keyword 能力，不参与利润建模**；' +
  '本轮补齐的 keyword_list / keyword_search_from_name / keyword_extends / product_traffic_terms 同样没有 CPC，' +
  'product_traffic_terms 是**反向查词**（listing→曝光词），不是 keyword_* 那种词→量的查询。' +
  '`walmart_category_tree` 的 node_id 是 NodePath（父_子 下划线连接），不是纯数字，必须整串传回。' +
  '`walmart_product_variation_sales_by_product_id` 实测回包是裸扁平日度数组（不是逐变体明细），子体商品可能返回 ' +
  '"No data available."。' +
  'content 工具（product_content）存在，但本轮未验证字段形状 → 未声明 content。';

/** 真实具备的能力；keyword 故意缺席（理由见 keyword.mjs） */
export function capabilities() {
  // keywordDiscovery：keyword_list/search_from_name/extends 能给搜索量与首页均价，但**没有 CPC/转化**
  // seller：product_traffic_terms 是反向查词
  return ['market', 'product', 'trend', 'keywordDiscovery', 'seller'];
}

// ---------- 真实调用 ----------

/** 种子发现：类目名 → [{nodeId,name}]。这一步没有市场统计，别当结论。 */
export async function fetchSeeds(name) {
  const raw = await callTool('walmart_category_search_from_name', {name});
  return parseCategorySearch(raw);
}

/** 类目市场：Top100 → marketRecord（自动从 node_tree 反推 node_id/类目名） */
export async function fetchMarket(nodeId, {name = null, withRaw = true} = {}) {
  const raw = await callTool('walmart_category_report_by_node_id', {node_id: String(nodeId)});
  const rec = fromTop100(raw, {nodeId: String(nodeId), name});
  if (!withRaw) rec.raw = null;
  return rec;
}

/** 类目市场（未持 node_id 时先用名字反查） */
export async function fetchMarketByName(name) {
  const seeds = await fetchSeeds(name);
  if (!seeds.length) throw new Error(`walmart_category_search_from_name 无结果: ${name}`);
  return fetchMarket(seeds[0].nodeId, {name: seeds[0].name});
}

/**
 * 类目统计报告（walmart_category_report，2026-12-15 接入）：平台直报 Top100 统计，不含商品排名。
 * 与 fetchMarket 的 walmart_category_report_by_node_id（返回 Top100 商品数组）是两件事。
 */
export async function fetchCategoryReport({nodeId, name = null} = {}) {
  if (!nodeId) throw new Error('walmart_category_report 需要 nodeId');
  const raw = await callTool('walmart_category_report', {node_id: String(nodeId)});
  return fromCategoryReport(raw, {nodeId: String(nodeId), name});
}

/** 商品列表 */
export async function fetchProducts({name, page = 1} = {}) {
  const raw = await callTool('walmart_product_search_from_name', {name, page});
  return fromProductSearch(raw);
}

/** 商品级详情（价格/销量/评分/属性，含 NodeTree） */
export async function fetchProductDetail(productId) {
  const raw = await callTool('walmart_product_detail_by_product_id', {product_id: String(productId)});
  const d = raw?.data ?? raw;
  const list = Array.isArray(d) ? d : [d];
  return fromProductSearch(list);
}

/** Listing 内容（图片/属性/变体）：walmart_product_content，2026-11-27 实测可用 */
export async function fetchProductContent(productId) {
  const raw = await callTool('walmart_product_content', {product_id: String(productId)});
  return fromProductContent(raw);
}

/** 趋势：trend_type 必传英文枚举 */
export async function fetchTrend(productId, {trendType = 'SalesVolume', beginDate, endDate} = {}) {
  if (!TREND_TYPES.includes(trendType))
    throw new Error(`trend_type 必须是 ${TREND_TYPES.join('/')}，收到 ${trendType}`);
  const raw = await callTool('walmart_product_trend_by_product_id', {
    product_id: String(productId),
    trend_type: trendType,
    ...(beginDate ? {begin_date: beginDate} : {}),
    ...(endDate ? {end_date: endDate} : {}),
  });
  const points = parseFlatSeries(raw);
  return {trendType, points, summary: seriesSummary(points)};
}

/** 关键词证据（不是 keyword 能力：无 CPC/转化） */
export async function fetchKeywordEvidence(keyword) {
  const raw = await callTool('walmart_keyword_detail', {keyword});
  return fromKeywordDetail(raw);
}

// ---------- 本轮补齐：类目树 / 关键词族 / 反向查词 / 变体销量 ----------

/**
 * 类目树解析。实测回包 {doc, data:[{category_name, node_id, children:[{category_name,node_id}]}]}。
 * ⚠️ node_id 是 NodePath（"1005862_1001487" 这种父_子拼接），不是纯数字。
 */
export function parseCategoryTree(raw) {
  const tool = 'walmart_category_tree';
  const levels = parseCategoryTreeLevels(raw, {tool, invalidHint: 'node_id 可能非法'});
  return {
    platform: 'walmart',
    kind: 'category-tree',
    levels,
    count: levels.length,
    raw,
    provenance: provenance(tool, {}),
  };
}

/** 类目树：不传 nodeId 取一级+二级；传 nodeId 取该节点的子类目 */
export async function fetchCategoryTree({nodeId = null} = {}) {
  const raw = await callTool('walmart_category_tree', nodeId ? {node_id: String(nodeId)} : {});
  return parseCategoryTree(raw);
}

/** 关键词周榜（按周搜索量排序；rank_min/rank_max 必传） */
export async function fetchKeywordList({rankMin = 1, rankMax = 100, page = 1} = {}) {
  const raw = await callTool('walmart_keyword_list', {rank_min: rankMin, rank_max: rankMax, page});
  return fromKeywordList(raw, {tool: 'walmart_keyword_list'});
}

/** 按名字搜热词（返回 20 条/页；只给需求侧与首页统计，无 CPC） */
export async function fetchKeywordSearchFromName(name, {page = 1} = {}) {
  const raw = await callTool('walmart_keyword_search_from_name', {name, page});
  return fromKeywordList(raw, {tool: 'walmart_keyword_search_from_name', keyword: name});
}

/** 某关键词的自然位商品列表（data 是**商品行**，不是关键词行） */
export async function fetchKeywordSearchResults(keyword, {page = 1} = {}) {
  const raw = await callTool('walmart_keyword_search_results', {keyword, page});
  return fromKeywordSearchResults(raw, {keyword});
}

/** 扩展词（长尾词挖掘；同样只有搜索量/首页统计） */
export async function fetchKeywordExtends(keyword, {page = 1} = {}) {
  const raw = await callTool('walmart_keyword_extends', {keyword, page});
  return fromKeywordList(raw, {tool: 'walmart_keyword_extends', keyword});
}

/** 反向查词：该 listing 最近曝光在哪些词下、份额多少、位次如何 */
export async function fetchProductTrafficTerms(productId, {page = 1} = {}) {
  const raw = await callTool('walmart_product_traffic_terms', {product_id: String(productId), page});
  const rec = fromProductTrafficTerms(raw);
  rec.provenance = provenance('walmart_product_traffic_terms', {product_id: String(productId)});
  return rec;
}

/**
 * 变体销量：product_id 必传，begin/end 可选（不传 = 近 30 天）。
 * ⚠️ 回包是日销序列而非逐变体明细，见 seller.mjs。
 */
export async function fetchVariationSales(productId, {beginDate = null, endDate = null, page = 1} = {}) {
  const raw = await callTool('walmart_product_variation_sales_by_product_id', {
    product_id: String(productId),
    ...(beginDate ? {begin_date: beginDate} : {}),
    ...(endDate ? {end_date: endDate} : {}),
    page,
  });
  return fromVariationSales(raw, {productId});
}

export {
  fromTop100,
  parseCategorySearch,
  fromProductSearch,
  productSignals,
  badgesOf,
  parseFlatSeries,
  seriesSummary,
  inferNodeId,
  fromKeywordDetail,
  fromKeywordList,
  fromKeywordSearchResults,
  fromProductTrafficTerms,
  formatWalmartUpdate,
  fromVariationSales,
  KEYWORD_EVIDENCE_LIMITS,
  VARIATION_SALES_LIMITS,
};
