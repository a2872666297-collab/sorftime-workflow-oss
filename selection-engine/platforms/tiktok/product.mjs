// tiktok/product.mjs — TikTok 商品 → productRecord
//
// 实测字段（2026-11-24 真实调用，fixtures/tiktok.product_search.nail-art.json 与
// tiktok.product_request.historical.json）：
//   product_id, product_name, photo, store_name, shop_type, seller_id, brand_name,
//   cumulative_sale_count, monthly_sale_count, monthly_sale_amount, weekly_sale_count,
//   weekly_sale_amount, price, author_count, video_count, category{name,node_id},
//   sub_category[{name,node_id}], review_count, star, is_free_shipping, shipping_fee,
//   location, exposure_time
//
// 口径（工具 doc 原文）：
//   - monthly_sale_count = 月销；weekly_sale_count = 周销；
//   - cumulative_sale_count = **累计**销量 ≠ 年度销量 → salesYearly 必须 null，不许混算；
//   - star / review_count "returns 0 when there are no reviews" → star=0 是"无评分"哨兵，
//     必须归 null；review_count=0 是真实的"还没有评价"，保留 0；
//   - brand_name / location 可能返回空串 → null；
//   - shop_type 可能返回 "0" 这种占位码 → null；
//   - exposure_time = 商品首次曝光日期（yyyy-MM-dd），可当 onlineDate，但它不是"上架审核日"；
//   - 没有 list_price / 父体 / 跟卖数 / 变体数 / 排名字段 → 一律 null，不猜。
import {productRecord, num, int, money, provenance} from '../core/schema.mjs';
import {unwrapListResponse} from '../core/records.mjs';

/** 子类目实测是对象数组 [{name,node_id}]，不是 Amazon 的嵌套数组 */
export function parseTiktokTaxonomy(category, subCategory) {
  const cat =
    category && typeof category === 'object' && (category.name || category.node_id !== undefined)
      ? {
          name: category.name ?? null,
          nodeId: category.node_id === null || category.node_id === undefined ? null : String(category.node_id),
        }
      : null;
  const subs = Array.isArray(subCategory)
    ? subCategory
        .filter((s) => s && typeof s === 'object')
        .map((s) => ({
          name: s.name ?? null,
          nodeId: s.node_id === null || s.node_id === undefined ? null : String(s.node_id),
        }))
    : [];
  if (!cat && !subs.length) return null;
  return {category: cat, subCategory: subs[0] ?? null, subCategories: subs};
}

/**
 * shop_type：实测有 "普通商家" / "金星商家"，也有 "0" 这种无意义占位。
 * "0"/空串/-1 → null，避免下游把 "0" 当店铺等级。
 */
export function shopTypeOf(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s || s === '0' || s === '-1') return null;
  return s;
}

/** location 实测是 "海外"/"本土"（发货来源）；空串 → null */
export function shippingOriginOf(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s || null;
}

/** 单个商品对象 → productRecord（product_search / product_request / from_name 同构） */
export function fromProductItem(p, {site = 'US', tool = 'tiktok_product_search', verified = true} = {}) {
  const taxonomy = parseTiktokTaxonomy(p.category, p.sub_category);
  const star = num(p.star);
  return productRecord({
    platform: 'tiktok',
    id: p.product_id,
    parentId: null, // 实测无父体字段
    title: p.product_name,
    brand: p.brand_name ? String(p.brand_name) : null,
    price: money(p.price),
    listPrice: null, // 实测无 list_price
    salesMonthly: int(p.monthly_sale_count),
    salesMonthlyAmount: money(p.monthly_sale_amount),
    salesYearly: null, // cumulative_sale_count 是累计，不是年度
    salesCumulative: int(p.cumulative_sale_count),
    // doc 明说 star=0 表示"还没有评价"，是哨兵不是 0 星
    star: star !== null && star > 0 ? star : null,
    reviewCount: int(p.review_count),
    hasAPlus: null,
    hasVideo: null, // video_count 是推广短视频数，不是 listing 自带视频标记，别冒充 hasVideo
    hasBrandStore: null,
    badges: null,
    variationCount: null, // 搜索/详情都不给变体数
    sellerCount: null, // 不给跟卖/竞品 listing 数
    buyboxSeller: p.store_name ? String(p.store_name) : null,
    onlineDate: p.exposure_time ? String(p.exposure_time) : null,
    rank: null, // 商品级没有类目排名
    taxonomy,
    peakSeason: null,
    // channel 只放实测字段；location 是"发货来源"不是"店铺注册地"，不塞进 shopLocType
    channel: {
      managedType: null,
      shopLocType: null,
      shopType: shopTypeOf(p.shop_type),
      shopName: p.store_name ? String(p.store_name) : null,
      discount: null,
      discountText: null,
    },
    raw: p,
    provenance: provenance(tool, {site}, {verified}),
  });
}

/**
 * 商品列表响应（data 可能是数组、单个对象或 "No data available."）。
 * 无数据时返回空列表 + 显式 error，**不返回空数组冒充"该市场没有商品"**（对齐 Mercado 纪律）。
 */
export function fromProductSearch(raw, {site = 'US', tool = 'tiktok_product_search', verified = true} = {}) {
  const prov = provenance(tool, {site}, {verified});
  const shape = unwrapListResponse(raw);
  if (!shape.ok) return {products: [], count: 0, error: shape.error, provenance: prov};
  return {
    products: shape.items.map((p) => fromProductItem(p, {site, tool, verified})),
    count: shape.items.length,
    error: null,
    provenance: prov,
  };
}

/** product_request 单商品详情：data 是对象，不是数组 */
export function fromProductDetail(raw, {site = 'US', tool = 'tiktok_product_request'} = {}) {
  if (typeof raw === 'string') {
    return {
      products: [],
      count: 0,
      error: {reason: 'no-data-or-not-enabled', detail: raw.slice(0, 80)},
      provenance: provenance(tool, {site}),
    };
  }
  const d = raw?.data ?? raw;
  if (!d || typeof d !== 'object' || Array.isArray(d)) {
    return {
      products: [],
      count: 0,
      error: {reason: 'unexpected-shape', detail: JSON.stringify(raw ?? null).slice(0, 80)},
      provenance: provenance(tool, {site}),
    };
  }
  return {products: [fromProductItem(d, {site, tool})], count: 1, error: null, provenance: provenance(tool, {site})};
}

/**
 * 商品级可观测信号（实测字段 + 明确标注的派生布尔位）：
 *   author_count / video_count 是内容侧供给；is_free_shipping/shipping_fee 是跨境可行性；
 *   location 是发货来源（海外/本土），isCrossBorder 只是它的直接映射，不是新结论。
 */
export function productSignals(p) {
  const authorCount = int(p.author_count);
  const videoCount = int(p.video_count);
  const loc = shippingOriginOf(p.location);
  return {
    sellerId: p.seller_id ? String(p.seller_id) : null,
    shopType: shopTypeOf(p.shop_type),
    shippingOrigin: loc,
    isCrossBorder: loc === '海外' ? true : loc === '本土' ? false : null,
    isFreeShipping: typeof p.is_free_shipping === 'boolean' ? p.is_free_shipping : null,
    shippingFee: money(p.shipping_fee),
    authorCount,
    videoCount,
    // 内容供给证据：有人带货或有推广视频。派生布尔位，原始数字保留在上面
    hasContentSupply:
      authorCount === null && videoCount === null ? null : (authorCount ?? 0) > 0 || (videoCount ?? 0) > 0,
    cumulativeSales: int(p.cumulative_sale_count),
    weeklySales: int(p.weekly_sale_count),
    weeklySalesAmount: money(p.weekly_sale_amount),
  };
}
