// amazon/catalog.mjs — 类目族与发现族：类目搜索、类目关键词、低价商城、扩展商品、特征分析、潜力品
//
// 全部 2026-11-24 真实调用验证（夹具 fixtures/amazon.category_* / amazon.similar_product_feature.* /
// amazon.search_categories_broadly.* / amazon.potential_product.*）。
//
// ⚠️ 实测坑 1（字符串 vs 数字）：同一批类目字段在不同工具里类型不同——
//   category_search_from_product_name（已有 market.mjs）→ 数字
//   category_search_from_top_node / search_categories_broadly → **全是字符串**，且百分数带 "%"：
//     {"top100_monthly_sales_volume":"4010006", "average_price":"33.420000",
//      "top3_product_sales_share":"29.50%", "china_seller_share":"21.428571%"}
//   所以数值走 int()/money()，份额必须走 share()（带 % 的走 pct，纯数字按"已是百分数"走 pctPoints）。
//   用 num() 直接读 "29.50%" 会得 null，用 pct() 读数字 0.295 会放大 100 倍——两种都会静默出错。
//
// ⚠️ 实测坑 2：category_name_search 只回 {node_id, category_name}，**没有任何市场统计**
//   （与 walmart/shopee/temu 的 *_category_search_from_name 同一个毛病）。
//   它只能用于"名字 → node_id"这一步，别指望它给销量；市场数据要再调 category_report / 本文件的类目搜索。
//
// ⚠️ 实测坑 3：category_low_price_search 的行**没有 node_id**，只有类目名 → id 只能是 null，
//   不能拿 category_name 冒充 node_id（下游按 node_id 去重会撞车）。
//
// ⚠️ 实测坑 4：category_products_extended 的 main_image 是**数组**（7 张图），
//   而 product_search 的 main_image 是单张字符串；同一转 productRecord 时不要当成单图。

import {marketRecord, num, int, pct, pctPoints, money, provenance} from '../core/schema.mjs';
import {starOf} from '../../knowledge/data-caliber.mjs';
import {guardedCall as callTool} from '../core/budget.mjs';
import {fromProductSearch, fromProductSearchItem} from './product.mjs';
import {normalizeKeywordRow} from './keyword.mjs';

/**
 * 类目份额：两个"宽类目搜索"工具实测返回 "29.50%" 这种字符串；
 * 若以后回数字，按"已是百分数"处理（pctPoints）。
 * 不能用 num()（"29.50%" → null）也不能无脑用 pct()（数字 0.5 会被当成比例放大）。
 */
export function share(v) {
  return typeof v === 'string' && v.trim().endsWith('%') ? pct(v) : pctPoints(v);
}
export function sumOrNull(rows, key) {
  const vals = rows.map((r) => r?.[key]).filter((v) => typeof v === 'number' && Number.isFinite(v));
  return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
}
/**
 * category_search_from_top_node / search_categories_broadly 的单行 → marketRecord(kind='category')
 *
 * 注意：**把原始值直接交给 marketRecord()**，由它统一做 num/int/pct/money 归一。
 * 不能先 share() 归一再塞进去 —— marketRecord 内部还会再 pct() 一次：
 *   0.54% 先被 share() 读成 0.54，再被 marketRecord.pct(0.54) 放大成 54（真实发生过的双重归一 bug）。
 * 原始值 "0.54%" 交给 pct() 只经一次换算 → 0.54，正确。
 */
export function fromCategorySearchRow(
  row,
  {platform = 'amazon', site = 'US', source = 'category_search_from_top_node'} = {},
) {
  if (!row || row.node_id === null || row.node_id === undefined) throw new Error(`${source} 行缺少 node_id`);
  return marketRecord({
    platform,
    kind: 'category',
    id: String(row.node_id),
    name: row.category_name ?? null,
    currency: 'USD',
    locale: site,
    demand: {
      monthlySalesVolume: row.top100_monthly_sales_volume,
      monthlySalesAmount: row.top100_monthly_sales_amount,
      avgPrice: row.average_price,
    },
    competition: {
      top3ProductShare: row.top3_product_sales_share,
      top3BrandShare: row.top3_brand_sales_share,
      top3SellerShare: row.top3_seller_sales_share,
      newProduct3mShare: row.new_product_3m_sales_share,
      chinaSellerShare: row.china_seller_share,
      amazonOwnedShare: row.amazon_owned_sales_share,
      avgStar: row.average_star_rating,
      avgReviewCount: row.average_review_count,
    },
    platformPeakSeason: row.peak_season ?? null,
    notes: `口径 = 该类目 Top100 商品窗口（${source}）；avgReviewCount 是 Top100 平均评论数，不是类目总量`,
    raw: row,
    // 注意 provenance 的第三个参数才是 extra（aggregation/window）；写进第二参数会静默落进 args
    provenance: provenance(source, {site}, {aggregation: 'top100_window'}),
  });
}
/** 宽类目搜索整页 → {categories, page, provenance} */
export function fromCategorySearch(
  raw,
  {platform = 'amazon', site = 'US', source = 'category_search_from_top_node'} = {},
) {
  const items = raw?.data ?? [];
  if (!Array.isArray(items)) throw new Error(`${source} 响应的 data 不是数组`);
  return {
    categories: items.map((r) => fromCategorySearchRow(r, {platform, site, source})),
    page: raw?.page ?? null,
    provenance: provenance(source, {site}),
  };
}
/**
 * category_name_search → 只有 node_id + category_name（实测无市场统计）。
 * 返回的是"名字 → 节点"的索引项，字段命名故意与 marketRecord 区分，避免被当成市场记录。
 */
export function fromCategoryNameSearch(raw, {platform = 'amazon', site = 'US'} = {}) {
  const items = raw?.data ?? [];
  if (!Array.isArray(items)) throw new Error('category_name_search 响应的 data 不是数组');
  return {
    matches: items.map((r) => ({platform, nodeId: String(r.node_id ?? ''), name: r.category_name ?? null, raw: r})),
    page: raw?.page ?? null,
    notes: 'category_name_search 只回 node_id + category_name，无市场统计；市场数据需再调 category_report',
    provenance: provenance('category_name_search', {site}),
  };
}
/**
 * category_low_price_search 单行 → 低价商城类目记录。
 * 该接口没有 node_id（实测），所以 id=null；kind 用 'category-low-price' 与普通类目区分。
 */
export function fromLowPriceCategoryRow(row, {platform = 'amazon', site = 'US'} = {}) {
  if (!row || !row.category_name) throw new Error('category_low_price_search 行缺少 category_name');
  const lowVolume = int(row.low_price_category_monthly_sale_count);
  const allVolume = int(row.category_monthly_sale_count);
  return {
    platform,
    kind: 'category-low-price',
    id: null,
    name: row.category_name,
    lowPrice: {
      productCount: int(row.low_price_category_product_count),
      monthlySalesVolume: lowVolume,
      monthlySalesAmount: money(row.low_price_category_monthly_sale_amount),
    },
    category: {
      monthlySalesVolume: allVolume,
      monthlySalesAmount: money(row.category_monthly_sale_amount),
    },
    // 低价段占整类目销量比重：两个分母都实测有值且非 0 才算，否则 null
    lowPriceSalesShare: lowVolume !== null && allVolume ? Math.round((lowVolume / allVolume) * 10000) / 100 : null,
    quality: {
      // average_star=0 是"类目里还没有评分"的哨兵（见 knowledge/data-caliber.mjs），不是 0 分
      avgStar: starOf('amazon', row.average_star),
      avgReviewCount: int(row.average_ratings_count),
      avgPrice: money(row.average_price),
      // 数值可能为 0（新品当天上架），但缺数据时是 -1 → int 已转 null
      avgOnlineDays: int(row.average_online_days),
    },
    // 物流成本要用：实测有平均重量(lb)与平均体积(cu in)
    physical: {avgWeightLb: num(row.average_weight), avgVolumeCuIn: num(row.average_volume)},
    structure: {
      // 这几个是**商品数量占比**（百分数点，实测 97.22 / 0），0 是真实的"没有自营"，
      // 与 return_rate 那种"0=没采到"不同，所以这里保留 0。
      // 用 share() 是因为原始值可能是数字（实测）也可能带 %（同族接口的形态），两种都要能吃。
      amazonOwnedProductRatio: share(row.amazon_owned_product_ratio),
      thirdPartySellerProductRatio: share(row.third_party_seller_product_ratio),
      newProduct3mRatio: share(row.three_month_new_product_ratio),
      newProduct3mSalesRatio: share(row.three_month_new_product_sale_ratio),
    },
    notes: '该接口行内无 node_id（实测），只能按类目名匹配；低价段=价格带筛选后的子集',
    raw: row,
    provenance: provenance('category_low_price_search', {site}),
  };
}
export function fromLowPriceCategories(raw, {platform = 'amazon', site = 'US'} = {}) {
  const items = raw?.data ?? [];
  if (!Array.isArray(items)) throw new Error('category_low_price_search 响应的 data 不是数组');
  const rows = items.map((r) => fromLowPriceCategoryRow(r, {platform, site}));
  return {
    categories: rows,
    page: raw?.page ?? null,
    totals: {
      lowPriceSalesVolume: sumOrNull(
        rows.map((r) => r.lowPrice),
        'monthlySalesVolume',
      ),
    },
    provenance: provenance('category_low_price_search', {site}),
  };
}
/**
 * category_low_price_products（2026-12-15 接入）单行 → 低价商城商品记录。
 * 实测字段：title / asin / listing_monthly_sale_count / listing_monthly_sale_amount / price /
 * ratings_count / ratings / online_date / online_days / variation_count / store_name 等；
 * ratings=0 是"还没有评分"的哨兵，走 starOf 归一成 null。低价商城只支持 US。
 */
export function fromLowPriceProductRow(row, {platform = 'amazon', site = 'US'} = {}) {
  if (!row || typeof row !== 'object') throw new Error('category_low_price_products 行不是对象');
  return {
    platform,
    id: String(row.asin ?? ''),
    asin: String(row.asin ?? ''),
    title: row.title ? String(row.title) : '',
    price: money(row.price),
    salesMonthly: int(row.listing_monthly_sale_count),
    salesMonthlyAmount: money(row.listing_monthly_sale_amount),
    reviewCount: int(row.ratings_count),
    star: starOf('amazon', row.ratings),
    onlineDate: row.online_date ?? null,
    onlineDays: int(row.online_days),
    variationCount: int(row.variation_count),
    storeName: row.store_name && row.store_name !== 'N/A' ? String(row.store_name) : null,
    sellerType: row.buybox_seller_type ?? null,
    saleStatus: row.sale_status ?? null,
    isNewRelease: typeof row.is_new_release === 'boolean' ? row.is_new_release : null,
    lowPriceBadges: {
      bestSeller: typeof row.is_low_price_best_seller === 'boolean' ? row.is_low_price_best_seller : null,
      sellingFast: typeof row.is_low_price_selling_fast === 'boolean' ? row.is_low_price_selling_fast : null,
      crazyLow: typeof row.is_crazy_low === 'boolean' ? row.is_crazy_low : null,
      brandFaves: typeof row.is_brand_faves === 'boolean' ? row.is_brand_faves : null,
    },
    raw: row,
    provenance: provenance('category_low_price_products', {site}),
  };
}
export function fromLowPriceProducts(raw, {site = 'US', nodeId = null} = {}) {
  const items = raw?.data ?? [];
  if (!Array.isArray(items)) throw new Error('category_low_price_products 响应的 data 不是数组');
  const products = items.map((r) => fromLowPriceProductRow(r, {site}));
  return {
    site,
    nodeId: nodeId === null || nodeId === undefined ? null : String(nodeId),
    products,
    count: products.length,
    provenance: provenance('category_low_price_products', {
      site,
      ...(nodeId === null || nodeId === undefined ? {} : {node_id: String(nodeId)}),
    }),
  };
}
/**
 * category_low_price_products：亚马逊低价商城类目商品列表（20 条/页，仅 US）。
 * 与 category_low_price_search（低价商城类目统计，行内没有 node_id）不同，这个接口必须传 node_id。
 */
export async function fetchLowPriceProducts(nodeId, {site = 'US', page = 1} = {}) {
  if (site !== 'US') throw new Error('category_low_price_products 只支持 US 站');
  if (!nodeId) throw new Error('category_low_price_products 需要 node_id');
  const raw = await callTool('category_low_price_products', {
    node_id: String(nodeId),
    amz_site: 'US',
    page,
  });
  return fromLowPriceProducts(raw, {site, nodeId});
}
/**
 * category_products_extended 单行 → productRecord + 该接口独有的实测字段：
 *   is_fba / fba_fee（真实 FBA 配送费，可进成本）/ delivery_type / main_image 数组 / sales_price
 * ⚠️ fba_fee=0 且 is_fba=false 表示"不走 FBA"，不是"免配送费" → 转 null。
 */
export function fromExtendedProductRow(p, {platform = 'amazon', site = 'US'} = {}) {
  const rec = fromProductSearchItem(p, {platform, site});
  const isFba = typeof p.is_fba === 'boolean' ? p.is_fba : null;
  const fbaFee = money(p.fba_fee);
  const fbmFee = money(p.fbm_delivery_fee);
  return {
    ...rec,
    isFba,
    fbaFee: fbaFee === 0 ? null : fbaFee,
    fbmDeliveryFee: fbmFee === 0 ? null : fbmFee,
    deliveryType: p.delivery_type ?? null,
    salesPrice: money(p.sales_price),
    // main_image 是数组（多图）；保存全量但首图另有字段
    images: Array.isArray(p.main_image) ? p.main_image : p.main_image ? [p.main_image] : null,
    mainImage: Array.isArray(p.main_image) ? (p.main_image[0] ?? null) : (p.main_image ?? null),
    provenance: provenance('category_products_extended', {site}),
  };
}
export function fromExtendedProducts(raw, {platform = 'amazon', site = 'US'} = {}) {
  const items = raw?.data ?? [];
  if (!Array.isArray(items)) throw new Error('category_products_extended 响应的 data 不是数组');
  return {
    products: items.map((p) => fromExtendedProductRow(p, {platform, site})),
    // 实测该接口回包没有 page/page_count（与 product_search 不同），只有 data
    page: raw?.page ?? null,
    pageCount: raw?.page_count ?? null,
    provenance: provenance('category_products_extended', {site}),
  };
}
/**
 * category_products_extended_report → 类目按"月销分层"的快照统计（不是实时列表）。
 * 实测 rank_range=1 表示 Top100 层；各 tier 都是 {monthly_sales_volume, monthly_sales_amount, product_count}。
 */
export function fromExtendedReport(raw, {site = 'US', nodeId, rankRange} = {}) {
  const d = raw?.data ?? raw;
  if (!d || typeof d !== 'object' || d.rank_range === undefined)
    throw new Error('category_products_extended_report 响应缺少 data.rank_range');
  const tier = (t) =>
    t == null
      ? null
      : {
          monthlySalesVolume: int(t.monthly_sales_volume),
          monthlySalesAmount: money(t.monthly_sales_amount),
          productCount: int(t.product_count),
        };
  const delivery = d.delivery ?? {};
  return {
    nodeId: nodeId ? String(nodeId) : null,
    rankRange: int(d.rank_range),
    productCount: int(d.product_count),
    variationCount: int(d.variation_count),
    monthlySalesVolume: int(d.monthly_sales_volume),
    monthlySalesAmount: money(d.monthly_sales_amount),
    avgPrice: money(d.avg_price),
    avgRating: num(d.avg_rating),
    avgRatingCount: int(d.avg_rating_count),

    // 新品窗口：3m 实测全 0（该类目近 3 个月没有新品进 Top100），0 是真实值
    newListings: {
      m3: tier(d.new_listings_3m),
      m6: tier(d.new_listings_6m),
      m12: tier(d.new_listings_12m),
    },
    ageStructure: {
      over12m: tier(d.old_listings_12m_plus),
      over24m: tier(d.old_listings_24m_plus),
    },
    delivery: {fba: tier(delivery.fba), fbm: tier(delivery.fbm), other: tier(delivery.other)},
    amazonOwned: tier(d.amazon_owned),
    topBrands: Array.isArray(d.top_brands)
      ? d.top_brands.map((b) => ({
          brand: b.brand ?? null,
          productCount: int(b.product_count),
          monthlySalesVolume: int(b.monthly_sales_volume),
          monthlySalesAmount: money(b.monthly_sales_amount),
        }))
      : null,
    notes: '快照口径（每周更新的类目分层统计），不是实时商品列表；rank_range=1 表示月销 Top100 层',
    raw: d,
    provenance: provenance('category_products_extended_report', {
      site,
      node_id: nodeId ? String(nodeId) : null,
      rank_range: rankRange ?? null,
    }),
  };
}
/**
 * similar_product_feature → 同类商品特征统计（做 listing 卖点与差异化用）。
 * 实测 data={sample_stats:"Statistics sample: top 20 products by sales.",
 *          analysis_results:[{product_feature, product_count_share:"20.0%", monthly_sales_share:"16.85%", feature_description}]}
 * 份额是带 % 的字符串 → share()。
 */
export function fromSimilarFeatures(raw, {site = 'US', productName} = {}) {
  const d = raw?.data ?? raw;
  if (!d || typeof d !== 'object') throw new Error('similar_product_feature 响应缺少 data');
  const items = Array.isArray(d.analysis_results) ? d.analysis_results : [];
  return {
    productName: productName ?? null,
    sample: d.sample_stats ?? null,
    features: items.map((f) => ({
      feature: f.product_feature ?? null,
      // 20.0% 的商品带这个特征 / 该特征商品占 16.85% 月销
      productCountShare: share(f.product_count_share),
      monthlySalesShare: share(f.monthly_sales_share),
      description: f.feature_description ?? null,
    })),
    notes: `样本口径见 sample_stats 原文：${d.sample_stats ?? '(无)'}`,
    provenance: provenance('similar_product_feature', {site, product_name: productName ?? null}),
  };
}
/**
 * potential_product（隐赚指数选品）→ 与 product_search 同构的行结构，多带 subcategory_rank。
 * 直接复用 fromProductSearch 的映射，只把 provenance 换成真正的工具名（否则审计会把它算成 product_search）。
 */
export function fromPotentialProducts(raw, {platform = 'amazon', site = 'US', name} = {}) {
  const res = fromProductSearch(raw, {platform, site});
  return {
    ...res,
    products: res.products.map((p) => ({
      ...p,
      provenance: provenance('potential_product', {site, search_name: name ?? null}),
    })),
    notes: 'potential_product = 隐赚指数选品，行结构与 product_search 同构（实测）；分页字段 page/page_count 都有',
    provenance: provenance('potential_product', {site, search_name: name ?? null}),
  };
}
// ---------- 真实调用 ----------

/** 按类目 id 取核心关键词（每个词带搜索量/CPC/转化/趋势） */
export async function fetchCategoryKeywords(nodeId, {site = 'US', page = 1, keywordCategory = ''} = {}) {
  const raw = await callTool('category_keywords', {
    node_id: String(nodeId),
    amz_site: site,
    page,
    ...(keywordCategory ? {keyword_category: keywordCategory} : {}),
  });
  const items = raw?.data ?? [];
  if (!Array.isArray(items)) throw new Error('category_keywords 响应的 data 不是数组');
  return {
    nodeId: String(nodeId),
    keywords: items.map((r) => normalizeKeywordRow(r, {site, source: 'category_keywords'})),
    page: raw?.page ?? null,
    provenance: provenance('category_keywords', {site, node_id: String(nodeId)}),
  };
}
/** 名字 → 类目 node_id（只有 id 和名字，没有市场统计） */
export async function fetchCategoryNameSearch(categoryName, {site = 'US'} = {}) {
  const raw = await callTool('category_name_search', {category_name: categoryName, amz_site: site});
  return fromCategoryNameSearch(raw, {site});
}

/** 顶级类目下的所有子类目市场（Top100 窗口口径；参数全部对照 tools/list inputSchema 核验） */
export async function fetchTopNodeCategories(
  topNode,
  {
    site = 'US',
    page = 1,
    minMonthlySales,
    maxMonthlySales,
    priceMin,
    priceMax,
    maxTop3Share,
    maxAmazonOwned,
    maxAvgReviews,
    minRating,
    minNewProductShare,
    seasonal,
  } = {},
) {
  const raw = await callTool('category_search_from_top_node', {
    top_node: String(topNode),
    amz_site: site,
    page,
    ...(minMonthlySales ? {month_sales_volume_min: minMonthlySales} : {}),
    ...(maxMonthlySales ? {month_sales_volume_max: maxMonthlySales} : {}),
    ...(priceMin !== undefined && priceMin !== null ? {price_min: priceMin} : {}),
    ...(priceMax !== undefined && priceMax !== null ? {price_max: priceMax} : {}),
    ...(maxTop3Share !== undefined && maxTop3Share !== null ? {top3_product_sales_share_max: maxTop3Share} : {}),
    ...(maxAmazonOwned !== undefined && maxAmazonOwned !== null ? {amazon_owned_sales_share_max: maxAmazonOwned} : {}),
    ...(maxAvgReviews ? {ratings_count_max: maxAvgReviews} : {}),
    ...(minRating ? {ratings_min: minRating} : {}),
    ...(minNewProductShare !== undefined && minNewProductShare !== null
      ? {newproduct_sales_share_min: minNewProductShare}
      : {}),
    ...(seasonal ? {seasonal_popular_product: seasonal} : {}),
  });
  return fromCategorySearch(raw, {site, source: 'category_search_from_top_node'});
}
/** 多维多约束的宽类目搜索（选品发现用） */
export async function fetchCategoriesBroadly({
  site = 'US',
  page = 1,
  minMonthlySales,
  maxMonthlySales,
  priceMin,
  priceMax,
  maxTop3Share,
  maxAmazonOwned,
  maxAvgReviews,
  minRating,
  minNewProductShare,
  seasonal,
} = {}) {
  const raw = await callTool('search_categories_broadly', {
    amz_site: site,
    page,
    ...(minMonthlySales ? {month_sales_volume_min: minMonthlySales} : {}),
    ...(maxMonthlySales ? {month_sales_volume_max: maxMonthlySales} : {}),
    ...(priceMin ? {price_min: priceMin} : {}),
    ...(priceMax ? {price_max: priceMax} : {}),
    ...(maxTop3Share ? {top3_product_sales_share_max: maxTop3Share} : {}),
    ...(maxAmazonOwned !== undefined && maxAmazonOwned !== null ? {amazon_owned_sales_share_max: maxAmazonOwned} : {}),
    ...(maxAvgReviews ? {ratings_count_max: maxAvgReviews} : {}),
    ...(minRating ? {ratings_min: minRating} : {}),
    ...(minNewProductShare !== undefined && minNewProductShare !== null
      ? {newproduct_sales_share_min: minNewProductShare}
      : {}),
    ...(seasonal ? {seasonal_popular_product: seasonal} : {}),
  });
  return fromCategorySearch(raw, {site, source: 'search_categories_broadly'});
}
/** 低价商城类目统计（价格带子集 vs 整类目） */
export async function fetchLowPriceCategories({site = 'US', page = 1, nodeId, minLowPriceProducts, maxAvgPrice} = {}) {
  const raw = await callTool('category_low_price_search', {
    amz_site: site,
    page,
    ...(nodeId ? {node_id: String(nodeId)} : {}),
    ...(minLowPriceProducts ? {low_price_category_product_count_min: minLowPriceProducts} : {}),
    ...(maxAvgPrice ? {average_price_max: maxAvgPrice} : {}),
  });
  return fromLowPriceCategories(raw, {site});
}
/** 类目商品列表（比 product_search 多 FBA 费/多图/是否 FBA） */
export async function fetchExtendedProducts(nodeId, {site = 'US', page = 1} = {}) {
  const raw = await callTool('category_products_extended', {node_id: String(nodeId), amz_site: site, page});
  return fromExtendedProducts(raw, {site});
}
/** 类目月销分层快照（rankRange 1=1-100 / 2=101-200 / ... / 6=全池） */
export async function fetchExtendedReport(nodeId, {site = 'US', rankRange = 1} = {}) {
  const raw = await callTool('category_products_extended_report', {
    node_id: String(nodeId),
    amz_site: site,
    rank_range: rankRange,
  });
  return fromExtendedReport(raw, {site, nodeId, rankRange});
}
/** 同类商品特征统计（卖点/差异化） */
export async function fetchSimilarFeatures(productName, {site = 'US'} = {}) {
  const raw = await callTool('similar_product_feature', {product_name: productName, amz_site: site});
  return fromSimilarFeatures(raw, {site, productName});
}
/** 隐赚指数选品 */
export async function fetchPotentialProducts({
  name,
  site = 'US',
  page = 1,
  priceMin,
  priceMax,
  minMonthlySales,
  deliveryType,
} = {}) {
  const raw = await callTool('potential_product', {
    amz_site: site,
    page,
    ...(name ? {search_name: name} : {}),
    ...(priceMin ? {price_min: priceMin} : {}),
    ...(priceMax ? {price_max: priceMax} : {}),
    ...(minMonthlySales ? {month_sales_volume_min: minMonthlySales} : {}),
    ...(deliveryType ? {delivery_type: deliveryType} : {}),
  });
  return fromPotentialProducts(raw, {site, name});
}
// ---------- 2026-11-27 晚补齐：类目树 / 类目 Top100 / 类目月销走势 / 按名搜品 ----------

/** category_tree：一级类目 + 各自的二级类目（node_id 可能是数字串，也可能是 amazon-devices 这类标识） */
export function fromCategoryTree(raw, {site = 'US', platform = 'amazon'} = {}) {
  const rows = raw?.data ?? [];
  if (!Array.isArray(rows)) throw new Error('category_tree 响应的 data 不是数组');
  const categories = rows.map((r) => ({
    id: String(r.node_id ?? ''),
    name: r.category_name ?? null,
    children: (r.children ?? []).map((c) => ({id: String(c.node_id ?? ''), name: c.category_name ?? null})),
  }));
  return {platform, site, categories, provenance: provenance('category_tree', {site})};
}
export async function fetchCategoryTree({site = 'US', nodeId = null} = {}) {
  // 2026-11-30 补 nodeId：传了就是"这个节点的子类目"，没传是一级+二级。
  // 垂类展开要靠它：Storage & Organization → 它下面十几个细分类目，比方向词碰运气稳。
  const raw = await callTool('category_tree', nodeId ? {amz_site: site, node_id: String(nodeId)} : {amz_site: site});
  return fromCategoryTree(raw, {site});
}
/** category_products：类目 Top100（字段与 product_search 同形，直接复用解析器） */
export function fromCategoryProducts(raw, {site = 'US'} = {}) {
  const res = fromProductSearch(raw, {site});
  res.provenance = provenance('category_products', {site});
  return res;
}
export async function fetchCategoryProducts(nodeId, {site = 'US', page = 1} = {}) {
  const raw = await callTool('category_products', {node_id: String(nodeId), amz_site: site, page});
  return fromCategoryProducts(raw, {site});
}
/**
 * category_trend → [{period: "yyyy-MM", value}]；-1 哨兵不算点。
 * 两种形状都要认（2026-12-04 实测接口换了形状，doc 还写着文本）：
 *   ① ["2024-11=498373", …] 或 "202411=498373" 文本；
 *   ② [202411, 498373, 202412, 520100, …] 数字对（和 product_trend 同形）。
 * 只认一种的后果：另一种形状整条走势读成 0 个点，这一调用（实测 25 额度一次）白花，报告里只写"判不了"。
 */
export function fromCategoryTrend(raw, {nodeId = null, site = 'US'} = {}) {
  const rows = raw?.data ?? [];
  if (!Array.isArray(rows)) throw new Error('category_trend 响应的 data 不是数组');
  const points = [];
  const push = (ym, v) => {
    const p = String(ym ?? '').trim();
    const period = /^\d{6}$/.test(p) ? `${p.slice(0, 4)}-${p.slice(4)}` : p;
    const value = Number(v);
    if (/^\d{4}-\d{2}$/.test(period) && Number.isFinite(value) && value >= 0) points.push({period, value});
  };
  const bareNumber = (x) => typeof x === 'number' || (typeof x === 'string' && /^\d+$/.test(x.trim()));
  if (rows.length > 0 && rows.every(bareNumber)) {
    for (let i = 0; i + 1 < rows.length; i += 2) push(rows[i], rows[i + 1]);
  } else {
    for (const row of rows) {
      const m = /^(\d{4}-?\d{2})=(-?\d+(?:\.\d+)?)$/.exec(String(row ?? '').trim());
      if (m) push(m[1], m[2]);
    }
  }
  return {nodeId, site, points, provenance: provenance('category_trend', {site})};
}
export async function fetchCategoryTrend(nodeId, {site = 'US'} = {}) {
  const raw = await callTool('category_trend', {node_id: String(nodeId), amz_site: site});
  return fromCategoryTrend(raw, {nodeId: String(nodeId), site});
}
/**
 * product_search_from_name：字段名与 product_search 不同（monthly_sale_volume / star_rating / review_count），
 * main_image 是单张字符串。先转成 product_search 的形状，再走同一个解析器。
 */
export function fromProductSearchFromName(raw, {site = 'US'} = {}) {
  const rows = raw?.data ?? [];
  if (!Array.isArray(rows)) throw new Error('product_search_from_name 响应的 data 不是数组');
  const mapped = rows.map((p) => ({
    ...p,
    monthly_sales_volume: p.monthly_sale_volume,
    ratings: p.star_rating,
    rating_count: p.review_count,
    main_image: Array.isArray(p.main_image) ? p.main_image : p.main_image ? [p.main_image] : [],
  }));
  const res = fromProductSearch({...raw, data: mapped}, {site});
  res.provenance = provenance('product_search_from_name', {site});
  return res;
}
export async function fetchProductsByName(name, {site = 'US', page = 1, queryType = 1} = {}) {
  const raw = await callTool('product_search_from_name', {
    name: String(name),
    query_type: queryType,
    amz_site: site,
    page,
  });
  return fromProductSearchFromName(raw, {site});
}
