// walmart/product.mjs — Walmart 商品 → productRecord
// 字段全部来自 2026-11-24 真实回包（fixtures/walmart.product_search.*.json 与 walmart.category_report.*.json）
// 实测坑：
//   - price / listing_sales_of_month 是带 "$" 的字符串，必须过 schema.money()
//   - parent_product_id 可能与 product_id 相同（非变体商品），此时 parentId 应为 null
//   - node_tree 可能为空数组（首行就是 []）→ taxonomy 必须 null，不能造类目
//   - 没有上架日期字段（first_reviews_date 是首评日，不是上架日）→ onlineDate 必须 null
import {productRecord, num, int, money, provenance} from '../core/schema.mjs';
import {parseNodeTree} from './market.mjs';

/** 促销/活动标签：实测只有布尔位 + label 数组，没有 badges 字段 */
export function badgesOf(p) {
  const out = [];
  if (Array.isArray(p.label)) out.push(...p.label.filter(Boolean).map(String));
  if (p.popular_pick) out.push('Popular pick');
  if (p.clearance) out.push('Clearance');
  if (p.reduced_price) out.push('Reduced price');
  if (p.rollback) out.push('Rollback');
  if (p.flash_deal) out.push('Flash deal');
  return out.length ? out : null;
}

export function fromProductSearchItem(p, {platform = 'walmart'} = {}) {
  const tree = parseNodeTree(p.node_tree);
  const parentId =
    p.parent_product_id != null && String(p.parent_product_id) !== String(p.product_id)
      ? String(p.parent_product_id)
      : null;
  const star = num(p.ratings);
  return productRecord({
    platform,
    id: p.product_id,
    parentId,
    title: p.title,
    brand: p.brand ? String(p.brand) : null,
    price: money(p.price),
    listPrice: null, // 实测没有 list_price 字段；reduced_price 只是布尔位
    salesMonthly: int(p.listing_sales_volume_of_month),
    salesMonthlyAmount: money(p.listing_sales_of_month),
    salesYearly: null, // 无年度字段
    star: star !== null && star > 0 ? star : null, // ratings=0 表示无评分
    reviewCount: int(p.reviews_count),
    hasAPlus: null,
    hasVideo: null,
    hasBrandStore: null,
    badges: badgesOf(p),
    variationCount: Array.isArray(p.variants) ? p.variants.length : null,
    sellerCount: null, // 无跟卖数
    buyboxSeller: p.seller ? String(p.seller) : null, // walmart 单 listing 单一卖家，seller 即出货方
    onlineDate: null,
    rank: tree.subCategory?.rank ?? null,
    taxonomy: tree.subCategory ? {category: tree.category, subCategory: tree.subCategory} : null,
    peakSeason: null,
    raw: p,
    provenance: provenance('walmart_product_search_from_name', {}),
  });
}

/**
 * product_search_from_name / category_report_by_node_id 的 data 都是商品数组（同构）。
 * 后者固定 100 行，前者 20 行。
 */
export function fromProductSearch(raw, {platform = 'walmart'} = {}) {
  const items = Array.isArray(raw) ? raw : raw?.data;
  if (typeof items === 'string')
    throw new Error(`Walmart 商品响应非数组（${items.slice(0, 40)}）：name/node_id 可能非法`);
  if (!Array.isArray(items)) throw new Error('Walmart 商品响应的 data 不是数组');
  return {
    products: items.map((p) => fromProductSearchItem(p, {platform})),
    count: items.length,
    provenance: provenance('walmart_product_search_from_name', {}),
  };
}

/** 商品级可观测信号（都是实测字段，派生判断留在 scoring 层） */
export function productSignals(p) {
  const rec = {wfs: p.shipedby ? String(p.shipedby) : null, wfsFee: money(p.wfs_fee), weight: num(p.weight)};
  return rec;
}

/**
 * walmart_product_content → Listing 内容（图片/属性/变体）。
 * 实测 2026-11-27：attribute 是扁平数组，每两个元素一对 [属性名, 属性值]；
 * variants 每项 {variant_id, url, property}，property 是键值对对象。
 */
export function fromProductContent(raw) {
  const d = raw?.data ?? raw ?? {};
  const attr = Array.isArray(d.attribute) ? d.attribute : [];
  const attributes = [];
  for (let i = 0; i + 1 < attr.length; i += 2)
    attributes.push({
      name: attr[i] != null ? String(attr[i]) : null,
      value: attr[i + 1] != null ? String(attr[i + 1]) : null,
    });
  const variants = Array.isArray(d.variants) ? d.variants : [];
  return {
    productId: d.product_id != null ? String(d.product_id) : null,
    photoCount: Array.isArray(d.photo) ? d.photo.length : null,
    photos: Array.isArray(d.photo) ? d.photo.slice(0, 6) : [],
    attributes,
    variantCount: variants.length,
    variants: variants.slice(0, 12).map((v) => ({
      id: v.variant_id != null ? String(v.variant_id) : null,
      url: v.url ?? null,
      property: v.property ?? null,
    })),
    provenance: provenance('walmart_product_content', {}),
  };
}
