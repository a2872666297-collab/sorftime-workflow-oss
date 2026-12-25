// amazon/seller.mjs — 卖家侧：谁在卖、卖家画像、跟卖结构
//
// 三个工具的分工（全部 2026-11-24 真实调用验证，夹具见 fixtures/amazon.seller_*）：
//   seller_search            → 按类目/条件筛卖家榜单行（销量、跟卖数、无品牌占比、Top3 集中度）
//   seller_search_from_name  → 按卖家名 / ASIN / 品牌反查卖家，**行结构与 seller_search 完全一致**
//   seller_detail            → 卖家主体信息（公司名、省州、城市、反馈数）
//
// ⚠️ 实测坑 1（差 100 倍）：seller_search 里所有 `*_ratio` 字段**已经是百分数**。
//   bestbrandsupply 实测 product_count_ratio=0.32，而 product_count=251 / total_product_count=77560 = 0.32%。
//   所以 0.32 表示 0.32%，必须走 pctPoints()；用 pct() 会被当成比例写法放大成 32%。
//   no_brand_product_count_ratio=0.4 ≡ 1/251、no_brand_product_sales_ratio=0.02 ≡ 5/30590，同一口径互证。
//
// ⚠️ 实测坑 2：seller_detail **不回 seller_id**，只回 seller_name 等主体信息。
//   需要 id 的场景请用 seller_search 的行记录；不要把 seller_name 冒当 id 填进 id 字段。
//
// ⚠️ 实测坑 3：同一卖家在 seller_search 里 nationality 是 "US"，在 seller_detail 里是 "美国"。
//   两个接口的国别是两套编码，统一用 normalizeNationality() 归一，并保留 raw。
import {int, num, pctPoints, money, provenance} from '../core/schema.mjs';
import {guardedCall as callTool} from '../core/budget.mjs';

/** 国别编码：seller_detail 回中文，seller_search 回两位码；未知原样保留，不猜。 */
const NATIONALITY = new Map([
  ['美国', 'US'],
  ['中国', 'CN'],
  ['日本', 'JP'],
  ['德国', 'DE'],
  ['英国', 'GB'],
  ['加拿大', 'CA'],
  ['法国', 'FR'],
  ['意大利', 'IT'],
  ['西班牙', 'ES'],
  ['墨西哥', 'MX'],
  ['印度', 'IN'],
  ['澳大利亚', 'AU'],
]);

export function normalizeNationality(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return null;
  if (NATIONALITY.has(s)) return NATIONALITY.get(s);
  if (/^[A-Za-z]{2}$/.test(s)) return s.toUpperCase();
  return s; // 认不出来就保留原值，不当成已知国别
}

/** 空串/纯空白 → null（seller_detail 的 province/city 实测常是 ""） */
function text(v) {
  const s = typeof v === 'string' ? v.trim() : v;
  return s === '' || s === null || s === undefined ? null : s;
}

/** business_address 实测含 <br/> 分隔：拼成一行，末尾多余分隔去掉 */
export function cleanAddress(v) {
  const s = text(v);
  if (!s) return null;
  return (
    s
      .split(/<br\s*\/?>/i)
      .map((x) => x.trim())
      .filter(Boolean)
      .join(', ') || null
  );
}

/**
 * seller_search / seller_search_from_name 的单行 → 卖家记录。
 * 字段全部允许 null：缺数据显式缺，不填 0。
 */
export function fromSellerRow(row, {platform = 'amazon', site = 'US', source = 'seller_search'} = {}) {
  if (!row || !row.seller_id) throw new Error(`${source} 行缺少 seller_id`);
  const nationality = normalizeNationality(row.seller_nationality);
  return {
    platform,
    id: String(row.seller_id),
    name: text(row.seller_name),
    photo: text(row.photo),
    onlineDate: text(row.seller_online_date),
    nationality,
    nationalityRaw: text(row.seller_nationality),
    isChinaSeller: nationality === 'CN',

    catalog: {
      totalProductCount: int(row.total_product_count),
      totalBrandCount: int(row.total_brand_count),
      // 该卖家在**本类目 Top100** 里的上榜商品/品牌数（不是全店商品数）
      top100ProductCount: int(row.product_count),
      top100BrandCount: int(row.brand_count),
      // 实测 0.32 = 0.32%（251/77560）→ 必须 pctPoints，不能 pct
      top100ProductRatio: pctPoints(row.product_count_ratio),
      categoryCount: int(row.category_count),
      subCategoryCount: int(row.sub_category_count),
      fbmProductCount: int(row.fbm_product_count),
      aPlusProductCount: int(row.a_plus_product_count),
      variationCount: int(row.total_variation_count),
      avgVariationCount: num(row.average_variation_count),
    },

    demand: {
      monthlySalesVolume: int(row.monthly_sale_count),
      monthlySalesAmount: money(row.listing_monthly_sale_amount),
      avgPrice: money(row.average_price),
      avgReviewCount: int(row.average_ratings_count),
    },

    competition: {
      // 该卖家自己的 Top3 商品吃掉本类目多少销量份额（百分数）
      top3ProductSalesShare: pctPoints(row.top3_product_sales_ratio),
      // 无品牌铺货占比：0 是真实的"没有无品牌商品"，不是缺数据（实测 1/251=0.4%）
      noBrandProductCount: int(row.no_brand_product_count),
      noBrandProductRatio: pctPoints(row.no_brand_product_count_ratio),
      noBrandMonthlySales: int(row.no_brand_product_monthly_sales),
      noBrandSalesRatio: pctPoints(row.no_brand_product_sales_ratio),
    },

    feedbackCount: int(row.feedback_count),
    raw: row,
    provenance: provenance(source, {site}),
  };
}

/** seller_search / seller_search_from_name 整页 → 卖家数组 */
export function fromSellerSearch(raw, {platform = 'amazon', site = 'US', source = 'seller_search'} = {}) {
  const items = raw?.data ?? [];
  if (!Array.isArray(items)) throw new Error(`${source} 响应的 data 不是数组`);
  return {
    sellers: items.map((r) => fromSellerRow(r, {platform, site, source})),
    page: raw?.page ?? null,
    pageCount: raw?.page_count ?? null,
    provenance: provenance(source, {site}),
  };
}

/**
 * seller_detail 的 data → 卖家主体记录。
 * id 恒为 null：实测该接口不回 seller_id（见文件头坑 2）。
 */
export function fromSellerDetail(raw, {platform = 'amazon', site = 'US'} = {}) {
  const d = raw?.data ?? raw;
  if (!d || typeof d !== 'object' || !d.seller_name) throw new Error('seller_detail 响应缺少 data.seller_name');
  const nationality = normalizeNationality(d.seller_nationality);
  return {
    platform,
    id: null,
    name: text(d.seller_name),
    nationality,
    nationalityRaw: text(d.seller_nationality),
    isChinaSeller: nationality === 'CN',
    onlineDate: text(d.seller_online_date),
    totalProductCount: int(d.total_product_count),
    feedbackCount: int(d.feedback_count),
    business: {
      name: text(d.business_name),
      address: cleanAddress(d.business_address),
      province: text(d.province),
      city: text(d.city),
    },
    notes: 'seller_detail 不回 seller_id；需要 id 请用 seller_search 行记录',
    raw: d,
    provenance: provenance('seller_detail', {site}),
  };
}

/**
 * 卖家信号：判断"这个卖家是不是我该避开的对手"。
 * 只做字段直读 + 布尔化，不做主观打分（打分不归适配器）。
 */
export function sellerProfileSignals(s, {wideCatalogThreshold = 1000} = {}) {
  return {
    isAmazon: /^amazon(\.com)?$/i.test(String(s?.name ?? '')),
    isChinaSeller: s?.isChinaSeller ?? null,
    wideCatalog:
      s?.catalog?.totalProductCount === null || s?.catalog?.totalProductCount === undefined
        ? null
        : s.catalog.totalProductCount >= wideCatalogThreshold,
    top100ProductRatio: s?.catalog?.top100ProductRatio ?? null,
    top3ProductSalesShare: s?.competition?.top3ProductSalesShare ?? null,
    noBrandSalesRatio: s?.competition?.noBrandSalesRatio ?? null,
    monthlySalesVolume: s?.demand?.monthlySalesVolume ?? null,
    feedbackCount: s?.feedbackCount ?? null,
  };
}

// ---------- 真实调用 ----------

/** 卖家筛选（类目内卖家榜）：只传有值的筛选条件，避免把默认值当筛选条件发出去 */
export async function fetchSellers({
  site = 'US',
  page = 1,
  nodeId,
  chineseOnly,
  minMonthlySales,
  maxMonthlySales,
  minTop100Products,
  minFeedback,
  minTotalProducts,
  onlineFrom,
  onlineTo,
} = {}) {
  const raw = await callTool('seller_search', {
    amz_seller_site: site,
    page,
    ...(nodeId ? {node_id: String(nodeId)} : {}),
    ...(chineseOnly === true ? {is_chinese_seller: 1} : {}),
    ...(chineseOnly === false ? {is_chinese_seller: 2} : {}),
    ...(minMonthlySales ? {monthly_sale_count_min: minMonthlySales} : {}),
    ...(maxMonthlySales ? {monthly_sale_count_max: maxMonthlySales} : {}),
    ...(minTop100Products ? {product_count_min: minTop100Products} : {}),
    ...(minFeedback ? {feedback_count_min: minFeedback} : {}),
    ...(minTotalProducts ? {total_product_count_min: minTotalProducts} : {}),
    ...(onlineFrom ? {seller_online_date_start: onlineFrom} : {}),
    ...(onlineTo ? {seller_online_date_end: onlineTo} : {}),
  });
  return fromSellerSearch(raw, {site, source: 'seller_search'});
}

/** 卖家详情。byId=true 用 seller_id（query_type=2），否则按卖家全名精确查（query_type=1） */
export async function fetchSellerDetail(name, {site = 'US', byId = false} = {}) {
  const raw = await callTool('seller_detail', {name, query_type: byId ? 2 : 1, amz_seller_site: site});
  return fromSellerDetail(raw, {site});
}

/**
 * 按名字/ASIN/品牌反查卖家：queryType 1=卖家名 2=ASIN 3=品牌（实测 2/3 都走同一张行结构）。
 * 按 ASIN 查最稳（卖家名必须精确全名，实测 bestbrandsupply 能命中）。
 */
export async function fetchSellerByName(name, {site = 'US', page = 1, queryType = 1} = {}) {
  const raw = await callTool('seller_search_from_name', {name, query_type: queryType, amz_seller_site: site, page});
  return fromSellerSearch(raw, {site, source: 'seller_search_from_name'});
}
