// shopee/product.mjs — Shopee 商品 → productRecord
// 实测字段（2026-11-24，fixtures/shopee.product_search.tumbler.json）：
//   title, photo[], product_id, price, list_price, sales_count, sales_amount, his_sales_count,
//   shop_id, shop_name, shop_loc_type(本土店/跨境店), shop_type, discount, brand,
//   ratings, ratings_count, sale_time, coupon_str, rating_detail, bsr_category[[name,node,rank]],
//   sales_calc_time, sale_is_correction
// 口径（doc 原文）：sales_count = Monthly sales volume，sales_amount = Monthly sales amount，
//   his_sales_count = **Cumulative** sales volume。累计≠年度，所以 salesYearly 必须 null（不许混算）。
// 陷阱：product_search 的 data 是**裸数组**；但 `shopee_product_search`（多维筛选版）的响应是 `data.products[]`
//   嵌套（端点文档 2026-10-10 实测），两种都要能吃。
import {productRecord, num, int, money, provenance} from '../core/schema.mjs';
import {starOf} from '../../knowledge/data-caliber.mjs';

/** bsr_category 实测 [["Water Bottles","11012052","11"]] → taxonomy */
export function parseBsrCategory(bsr) {
  if (!Array.isArray(bsr) || !bsr.length) return {category: null, subCategory: null};
  const levels = bsr
    .filter((x) => Array.isArray(x) && x.length >= 2)
    .map((x) => ({
      name: x[0] ?? null,
      nodeId: x[1] != null ? String(x[1]) : null,
      rank: num(x[2]),
    }));
  if (!levels.length) return {category: null, subCategory: null};
  return {category: levels[levels.length - 1], subCategory: levels[0]};
}

export function fromProductSearchItem(p, {platform = 'shopee', site = 'SG'} = {}) {
  const tax = parseBsrCategory(p.bsr_category);
  return productRecord({
    platform,
    id: p.product_id,
    parentId: null, // Shopee 无父体概念
    title: p.title,
    brand: p.brand ? String(p.brand) : null,
    price: money(p.price),
    listPrice: money(p.list_price),
    salesMonthly: int(p.sales_count),
    salesMonthlyAmount: money(p.sales_amount),
    salesYearly: null, // his_sales_count 是累计，不是年度 → 不混算
    // ratings=0 是"还没有评分"的哨兵（见 knowledge/data-caliber.mjs），不是 0 分
    star: starOf('shopee', p.ratings),
    reviewCount: int(p.ratings_count),
    hasAPlus: null,
    hasVideo: null,
    hasBrandStore: null,
    badges: null,
    variationCount: null, // 搜索结果不带变体数
    sellerCount: null, // 单 shop 一个 listing，无跟卖概念
    buyboxSeller: p.shop_name && p.shop_name !== 'N/A' ? String(p.shop_name) : null,
    // 2026-12-01 实测：Shopee 榜行**带 shop_id / shop_name**，以前一个都没映射 →
    // productRecord.shopId 永远是 null → 选品里的店铺画像（--recon）永远"没有卖家可查"。
    shopId: p.shop_id ? String(p.shop_id) : null,
    channel: {
      shopId: p.shop_id ? String(p.shop_id) : null,
      shopName: p.shop_name && p.shop_name !== 'N/A' ? String(p.shop_name) : null,
      shopLocType: p.shop_loc_type ? String(p.shop_loc_type) : null,
      shopType: p.shop_type ? String(p.shop_type) : null,
    },
    onlineDate: p.sale_time ? String(p.sale_time) : null,
    rank: tax.subCategory?.rank ?? null,
    taxonomy: tax.subCategory ? tax : null,
    peakSeason: null,
    raw: p,
    provenance: provenance('shopee_product_search_from_name', {site}),
  });
}

/** 兼容 data[]（from_name）与 data.products[]（多维筛选 / category_request）两种形态 */
export function fromProductSearch(raw, {platform = 'shopee', site = 'SG'} = {}) {
  const nested = raw?.data?.products;
  const items = Array.isArray(nested) ? nested : Array.isArray(raw) ? raw : raw?.data;
  if (typeof items === 'string') throw new Error(`Shopee 商品响应非数组（${items.slice(0, 40)}）：name/site 可能非法`);
  if (!Array.isArray(items)) throw new Error('Shopee 商品响应的 data 不是数组（也没找到 data.products）');
  return {
    products: items.map((p) => fromProductSearchItem(p, {platform, site})),
    count: items.length,
    provenance: provenance('shopee_product_search_from_name', {site}),
  };
}

/**
 * 跨境可行性信号（实测字段，非派生结论）：
 *   shop_loc_type 本土店/跨境店  —— 判断该 listing 是否跨境店在卖
 *   shop_type 普通店/旗舰店
 *   discount 0.35 = 35% off 的小数写法
 */
export function shopSignals(p) {
  return {
    shopLocType: p.shop_loc_type ? String(p.shop_loc_type) : null,
    isCrossBorder: typeof p.shop_loc_type === 'string' ? p.shop_loc_type.includes('跨境') : null,
    shopType: p.shop_type ? String(p.shop_type) : null,
    discount: num(p.discount),
    shopId: p.shop_id ? String(p.shop_id) : null,
    coupon: p.coupon_str ? String(p.coupon_str) : null,
    cumulativeSales: int(p.his_sales_count),
    salesCalcTime: p.sales_calc_time ? String(p.sales_calc_time) : null,
  };
}

/**
 * shopee_keyword_search 的关键词行 → 统一关键词记录。
 * 实测字段：keyword / keyword_cn_name / rank / search_volume / search_volume_trend（扁平 [yyyyMM, v, ...]）/
 *          product_count / cpc / season。没有点击/转化率，所以只能回答"量多大、贵不贵"。
 */
export function fromKeywordSearch(raw, {site = 'SG'} = {}) {
  const rows = raw?.data ?? [];
  if (!Array.isArray(rows)) throw new Error('shopee_keyword_search 响应的 data 不是数组');
  const trend = (arr) => {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (let i = 0; i + 1 < arr.length; i += 2) {
      const period = String(arr[i] ?? '');
      const value = num(arr[i + 1]);
      if (/^\d{6}$/.test(period) && value !== null && value >= 0)
        out.push({period: `${period.slice(0, 4)}-${period.slice(4, 6)}`, value});
    }
    return out;
  };
  return {
    site,
    keywords: rows.map((r) => ({
      keyword: r.keyword ?? null,
      keywordCn: r.keyword_cn_name ?? null,
      rank: int(r.rank),
      searchVolume: int(r.search_volume),
      productCount: int(r.product_count),
      cpc: num(r.cpc),
      season: r.season ?? null,
      trend: trend(r.search_volume_trend),
      raw: r,
    })),
    provenance: provenance('shopee_keyword_search', {site}),
  };
}

/** shopee_product_content → Listing 内容（图片数/优惠券/发货地）；字段实测 2026-11-27 */
export function fromProductContent(raw, {site = 'SG'} = {}) {
  const d = raw?.data ?? raw ?? {};
  return {
    productId: d.product_id ? String(d.product_id) : null,
    photoCount: Array.isArray(d.photo) ? d.photo.length : null,
    photos: Array.isArray(d.photo) ? d.photo.slice(0, 6) : [],
    coupon: d.coupon_str ? String(d.coupon_str) : null,
    shopLocation: d.shop_location ? String(d.shop_location) : null,
    provenance: provenance('shopee_product_content', {site}),
  };
}
