// tiktok/index.mjs — TikTok Shop 适配器
//
// 能力声明理由（逐条对应本轮真实调用与夹具，不虚报）：
//   market  : tiktok_category_search 给类目 Top-300 窗口的销量/均价/top10 集中度/店铺数/星级。
//             `tiktok_category_search_from_name` 只给 {node_id, category_name}，只能当种子。
//   product : tiktok_product_search / product_request / product_search_from_name 给商品价格、月销、
//             累计销、评分、类目、发货来源、达人/视频数。
//   trend   : tiktok_category_trend（整数 YYYYMMDD 扁平交错数组）+ tiktok_product_trend
//             （data 对象里 8 条 "yyyy-MM"/"yyyy-MM 第WW周" 扁平交错数组）。
//   content : tiktok_video_search_from_name 已实测到播放/点赞/评论/分享/达人粉丝/发布时间
//             （fixtures/tiktok.video_search.glitter-kit.json 20 条）。
//             ⚠️ 这是**推广短视频内容**，不是 listing A+/买家评论。
//   **不声明 keyword**：TikTok 18 个工具里没有 CPC、点击量、搜索转化率、广告坑位，
//   算不出购买转化率与 ACOS；`tiktok_video_tag_search` 是视频标签统计，不是关键词搜索量。
//   与 Walmart 同一条纪律：宁可停在 partial，也不虚报 keyword 让下游拿半个数据算假 ACOS。
//   不声明 ads / ip / supply / social：本平台工具集里没有这些数据源。
//
// 站点：TikTok Shop 8 个站点（US/GB/JP/MY/PH/TH/VN/ID），没有 SG；site 传错先本地报错。
import {guardedCall as callTool} from '../core/budget.mjs';
import {
  TIKTOK_CURRENCY,
  TIKTOK_SITES,
  assertSite,
  parseCategorySearchFromName,
  parseCategoryTree,
  fromCategoryReport,
  fromCategorySearch,
  fromCategoryTrendEntries,
} from './market.mjs';
import {
  fromProductSearch,
  fromProductDetail,
  fromProductItem,
  productSignals,
  parseTiktokTaxonomy,
  shopTypeOf,
  shippingOriginOf,
} from './product.mjs';
import {
  CATEGORY_TREND_INDEX,
  PRODUCT_TREND_TYPES,
  PRODUCT_TREND_METRICS,
  formatTiktokDate,
  parseCategoryTrendSeries,
  parseMetricSeries,
  parseProductTrend,
  seriesSummary,
} from './trend.mjs';
import {
  fromVideoSearch,
  fromVideoDetail,
  fromVideoItem,
  summarizeVideos,
  fromVideoTagSearch,
  fromAuthorSearch,
  fromAuthorItem,
} from './content.mjs';

export const notes =
  'TikTok Shop 8 站（US/GB/JP/MY/PH/TH/VN/ID，无 SG），site 传错服务端报错，本地先校验。' +
  '关键实测：`tiktok_category_search` 是 **Top-300 窗口**口径（不是整类目），集中度只有 **top10**、没有 top3；' +
  '2026-12-15 起 market 类目体检另调 `tiktok_category_report`（平台直报 Top300 统计，口径分开）；' +
  '`*_share`/`*_mom` 已是百分数（60.88=60.88%），必须 pctPoints，不能走 pct（0.5 会被放大成 50）。' +
  '`tiktok_category_trend` 回**裸扁平交错数组** [YYYYMMDD, value, ...]，日期是**整数**；' +
  '`tiktok_product_trend` 的 data 是**对象**，8 条 "yyyy-MM"/"yyyy-MM 第WW周" 扁平交错数组，值可为 null。' +
  '`tiktok_video_search_from_name` 实测有播放/点赞/评论/达人粉丝，但达人侧 0 与"没采到"不可区分' +
  '（5.5M 播放的视频 author_fans_count=0）→ 归 null。' +
  '**不声明 keyword**：无 CPC/点击/搜索转化/广告坑位，算不出购买转化率与 ACOS；' +
  '也无退货率/转化率/利润字段 → quality 与 profit 面全部 null，不参与利润建模。' +
  'content 指的是推广短视频内容（视频/达人/标签），不是 listing A+ 或买家评论。' +
  'author/shop/brand/video_request/video_tag 本轮未抓到成功回包 → 映射标 verified=false，只回原始数据不硬编结论。';

export function capabilities() {
  return ['market', 'product', 'trend', 'content'];
}

// ---------- 18 个业务工具（名字与 MCP 工具一一对应） ----------

export const TOOLS = [
  'tiktok_category_tree',
  'tiktok_category_search',
  'tiktok_category_search_from_name',
  'tiktok_category_request',
  'tiktok_category_trend',
  'tiktok_product_search',
  'tiktok_product_search_from_name',
  'tiktok_product_request',
  'tiktok_product_trend',
  'tiktok_video_search_from_name',
  'tiktok_video_request',
  'tiktok_video_tag_search',
  'tiktok_author_search_from_name',
  'tiktok_author_request',
  'tiktok_brand_search_from_name',
  'tiktok_shop_search',
  'tiktok_shop_search_from_name',
  'tiktok_shop_request',
];

/** 未验证字段的工具统一回原始数据 + provenance(verified=false)，不硬编字段名 */
function rawResult(tool, args, raw, {verified = false, note = '字段映射未经成功回包验证，原样返回'} = {}) {
  const data = raw?.data ?? raw;
  const count = Array.isArray(data) ? data.length : data && typeof data === 'object' ? 1 : 0;
  return {
    data,
    count,
    error: typeof raw === 'string' ? {reason: 'no-data-or-not-enabled', detail: raw.slice(0, 80)} : null,
    provenance: {tool, args, fetchedAt: new Date().toISOString(), source: 'mcp', verified, note},
  };
}

/** 1) 类目树（node_id 可省略；不传时工具返回顶层+二级） */
export async function categoryTree({nodeId = null, site = 'US'} = {}) {
  assertSite(site);
  const args = {site, ...(nodeId ? {node_id: String(nodeId)} : {})};
  const raw = await callTool('tiktok_category_tree', args);
  const categories = parseCategoryTree(raw);
  return {
    categories,
    count: categories.length,
    provenance: {tool: 'tiktok_category_tree', args, fetchedAt: new Date().toISOString(), source: 'mcp'},
  };
}

/** 2) 类目统计（Top-300 窗口） */
export async function categorySearch({nodeId, page = 1, site = 'US'} = {}) {
  assertSite(site);
  const args = {node_id: String(nodeId), page, site};
  const raw = await callTool('tiktok_category_search', args);
  return fromCategorySearch(raw, {nodeId: String(nodeId), site});
}

/** 3) 类目名 → node_id（只有 id/name，没有市场统计） */
export async function categorySearchFromName({name, site = 'US'} = {}) {
  assertSite(site);
  if (!name) throw new Error('categorySearchFromName 需要 name');
  const args = {name: String(name), site};
  const raw = await callTool('tiktok_category_search_from_name', args);
  return parseCategorySearchFromName(raw);
}

/** 4) 类目下 Best Seller 商品（20/页）。字段形状未抓夹具 → verified=false */
export async function categoryRequest({nodeId, page = 1, site = 'US'} = {}) {
  assertSite(site);
  const args = {node_id: String(nodeId), page, site};
  const raw = await callTool('tiktok_category_request', args);
  return fromProductSearch(raw, {site, tool: 'tiktok_category_request', verified: false});
}

/** 5) 类目单维趋势（trend_index 0-33，一次一个维度） */
export async function categoryTrend(nodeId, {trendIndex = 0, site = 'US'} = {}) {
  assertSite(site);
  const index = Number(trendIndex);
  if (!Number.isInteger(index) || !(index in CATEGORY_TREND_INDEX)) {
    throw new Error(`trend_index 必须是 0-33 的整数（见 CATEGORY_TREND_INDEX），收到 ${trendIndex}`);
  }
  const args = {node_id: String(nodeId), trend_index: index, site};
  const raw = await callTool('tiktok_category_trend', args);
  const points = parseCategoryTrendSeries(raw);
  return {
    trendIndex: index,
    metric: CATEGORY_TREND_INDEX[index],
    points,
    summary: seriesSummary(points),
    provenance: {tool: 'tiktok_category_trend', args, fetchedAt: new Date().toISOString(), source: 'mcp'},
  };
}

/** 6) 商品搜索（多维筛选；响应 data 是数组） */
export async function productSearch({nodeId = null, page = 1, site = 'US', ...filters} = {}) {
  assertSite(site);
  const args = {page, site, ...(nodeId ? {node_id: String(nodeId)} : {}), ...filters};
  const raw = await callTool('tiktok_product_search', args);
  return fromProductSearch(raw, {site, tool: 'tiktok_product_search'});
}

/** 7) 按名搜商品（同一套商品字段，但本轮未单独抓夹具 → verified=false） */
export async function productSearchFromName({name, page = 1, site = 'US'} = {}) {
  assertSite(site);
  if (!name) throw new Error('productSearchFromName 需要 name');
  const args = {name: String(name), page, site};
  const raw = await callTool('tiktok_product_search_from_name', args);
  return fromProductSearch(raw, {site, tool: 'tiktok_product_search_from_name', verified: false});
}

/** 8) 单商品详情（product_request 的 data 是对象） */
export async function productRequest(productId, {site = 'US'} = {}) {
  assertSite(site);
  const args = {product_id: String(productId), site};
  const raw = await callTool('tiktok_product_request', args);
  return fromProductDetail(raw, {site});
}

/** 9) 商品趋势（type=1 周更/2 月更；data 是对象，内含 8 条扁平交错数组） */
export async function productTrend(productId, {type = 2, site = 'US'} = {}) {
  assertSite(site);
  const t = Number(type);
  if (!(t in PRODUCT_TREND_TYPES)) throw new Error(`product_trend type 必须是 1（周更）或 2（月更），收到 ${type}`);
  const args = {product_id: String(productId), type: t, site};
  const raw = await callTool('tiktok_product_trend', args);
  return {
    ...parseProductTrend(raw),
    type: PRODUCT_TREND_TYPES[t],
    provenance: {tool: 'tiktok_product_trend', args, fetchedAt: new Date().toISOString(), source: 'mcp'},
  };
}

/** 10) 视频搜索（query_type 1-6） */
export async function videoSearchFromName({queryType = 1, name, page = 1, site = 'US'} = {}) {
  assertSite(site);
  const qt = Number(queryType);
  if (!Number.isInteger(qt) || qt < 1 || qt > 6) throw new Error(`video query_type 必须是 1-6，收到 ${queryType}`);
  if (!name) throw new Error('videoSearchFromName 需要 name');
  const args = {query_type: qt, name: String(name), page, site};
  const raw = await callTool('tiktok_video_search_from_name', args);
  return fromVideoSearch(raw, {site});
}

/** 11) 单条视频（字段与 video_search 同构，未单独抓夹具 → verified=false） */
export async function videoRequest(videoId, {site = 'US'} = {}) {
  assertSite(site);
  const args = {video_id: String(videoId), site};
  const raw = await callTool('tiktok_video_request', args);
  return fromVideoDetail(raw, {site});
}

/** 12) 视频标签统计（未抓成功回包 → verified=false） */
export async function videoTagSearch({tagName, page = 1, site = 'US'} = {}) {
  assertSite(site);
  if (!tagName) throw new Error('videoTagSearch 需要 tagName');
  const args = {tag_name: String(tagName), page, site};
  const raw = await callTool('tiktok_video_tag_search', args);
  return fromVideoTagSearch(raw, {args});
}

/** 13) 达人搜索（query_type 1 名称/2 商品/3 品牌/4 卖家）。2026-11-27 实调：按商品 ID 查回 4 条带货达人，字段映射见 content.mjs */
export async function authorSearchFromName({queryType = 1, name, page = 1, site = 'US'} = {}) {
  assertSite(site);
  const qt = Number(queryType);
  if (![1, 2, 3, 4].includes(qt)) throw new Error(`author query_type 必须是 1-4，收到 ${queryType}`);
  if (!name) throw new Error('authorSearchFromName 需要 name');
  const args = {query_type: qt, name: String(name), page, site};
  const raw = await callTool('tiktok_author_search_from_name', args);
  return fromAuthorSearch(raw, {site, query: args});
}

/** 14) 达人详情 */
export async function authorRequest(authorId, {site = 'US'} = {}) {
  assertSite(site);
  const args = {author_id: String(authorId), site};
  return rawResult('tiktok_author_request', args, await callTool('tiktok_author_request', args));
}

/** 15) 品牌搜索（query_type 1 商品/2 名称/3 卖家） */
export async function brandSearchFromName({queryType = 1, name, page = 1, site = 'US'} = {}) {
  assertSite(site);
  const qt = Number(queryType);
  if (![1, 2, 3].includes(qt)) throw new Error(`brand query_type 必须是 1-3，收到 ${queryType}`);
  if (!name) throw new Error('brandSearchFromName 需要 name');
  const args = {query_type: qt, name: String(name), page, site};
  return rawResult('tiktok_brand_search_from_name', args, await callTool('tiktok_brand_search_from_name', args));
}

/** 16) 卖家搜索（多维筛选，参数原样透传） */
export async function shopSearch({site = 'US', page = 1, ...filters} = {}) {
  assertSite(site);
  const args = {site, page, ...filters};
  return rawResult('tiktok_shop_search', args, await callTool('tiktok_shop_search', args));
}

/** 17) 按名/商品/品牌搜卖家（query_type 1-3） */
export async function shopSearchFromName({queryType = 1, name, page = 1, site = 'US'} = {}) {
  assertSite(site);
  const qt = Number(queryType);
  if (![1, 2, 3].includes(qt)) throw new Error(`shop query_type 必须是 1-3，收到 ${queryType}`);
  if (!name) throw new Error('shopSearchFromName 需要 name');
  const args = {query_type: qt, name: String(name), page, site};
  return rawResult('tiktok_shop_search_from_name', args, await callTool('tiktok_shop_search_from_name', args));
}

/** 18) 卖家详情 */
export async function shopRequest(shopId, {site = 'US'} = {}) {
  assertSite(site);
  const args = {shop_id: String(shopId), site};
  return rawResult('tiktok_shop_request', args, await callTool('tiktok_shop_request', args));
}

// ---------- 程序入口用的四个取数函数 ----------

/** 种子发现：接受字符串或 {name}；没有市场统计，只返回 node_id/name */
export async function fetchSeeds(input, {site = 'US'} = {}) {
  const name = typeof input === 'string' ? input : (input?.name ?? input?.keyword);
  if (!name) return [];
  return categorySearchFromName({name, site});
}

/**
 * 类目市场：始终以 tiktok_category_search 为主。
 * trendIndices 可选（每个 index = 一次额外真实调用）；给了就旁挂 trendSeries，
 * 不用趋势值覆盖类目快照的实测字段（两者采样时间/口径可能不同）。
 */
export async function fetchMarket(nodeId, {site = 'US', name = null, trendIndices = []} = {}) {
  assertSite(site);
  const rec = await categorySearch({nodeId, site});
  if (name) rec.name = name;
  if (trendIndices.length) {
    const entries = [];
    for (const index of trendIndices) {
      const args = {node_id: String(nodeId), trend_index: Number(index), site};
      entries.push({index, raw: await callTool('tiktok_category_trend', args)});
    }
    const trendRec = fromCategoryTrendEntries({nodeId: String(nodeId), name: rec.name, site, entries});
    rec.trendSeries = trendRec.trendSeries;
    rec.provenance.trend = trendRec.provenance;
  }
  return rec;
}

/**
 * 类目统计报告（tiktok_category_report，2026-12-15 接入）：平台直报 Top300 窗口，一次一个类目。
 * 与 categorySearch（tiktok_category_search）各自的字段口径独立，调用方分别标注。
 */
export async function fetchCategoryReport(nodeId, {site = 'US', name = null} = {}) {
  assertSite(site);
  if (!nodeId) throw new Error('tiktok_category_report 需要 nodeId');
  const raw = await callTool('tiktok_category_report', {node_id: String(nodeId), tiktok_site: site});
  return fromCategoryReport(raw, {nodeId: String(nodeId), name, site});
}

/** 商品列表：给 nodeId 走多维筛选；只给 name 走按名搜索 */
export async function fetchProducts({nodeId = null, name = null, site = 'US', page = 1, ...filters} = {}) {
  if (!nodeId && name) return productSearchFromName({name, page, site});
  if (!nodeId) throw new Error('fetchProducts 需要 nodeId 或 name');
  return productSearch({nodeId, page, site, ...filters});
}

export const fetchProduct = productRequest;
export const fetchProductTrend = productTrend;
export const fetchCategoryTrend = categoryTrend;
export const fetchCategoryTree = categoryTree;
export const fetchCategoryProducts = categoryRequest;
export const fetchVideos = videoSearchFromName;
export const fetchVideo = videoRequest;
export const fetchVideoTags = videoTagSearch;
export const fetchAuthors = authorSearchFromName;
export const fetchAuthor = authorRequest;
export const fetchBrands = brandSearchFromName;
export const fetchShops = shopSearch;
export const fetchShop = shopRequest;
export const fetchMarketTrend = fromCategoryTrendEntries;

export {
  TIKTOK_CURRENCY,
  TIKTOK_SITES,
  assertSite,
  fromCategorySearch,
  fromCategoryTrendEntries,
  parseCategorySearchFromName,
  parseCategoryTree,
  fromProductSearch,
  fromProductDetail,
  fromProductItem,
  productSignals,
  parseTiktokTaxonomy,
  shopTypeOf,
  shippingOriginOf,
  CATEGORY_TREND_INDEX,
  PRODUCT_TREND_TYPES,
  PRODUCT_TREND_METRICS,
  formatTiktokDate,
  parseCategoryTrendSeries,
  parseMetricSeries,
  parseProductTrend,
  seriesSummary,
  fromVideoSearch,
  fromVideoDetail,
  fromVideoItem,
  summarizeVideos,
  fromVideoTagSearch,
  fromAuthorSearch,
  fromAuthorItem,
};
