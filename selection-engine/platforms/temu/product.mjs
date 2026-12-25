// temu/product.mjs — Temu 商品 → productRecord
// 实测字段（2026-11-24，fixtures/temu.product_search.kitchen-organizer.json）：
//   product_id, product_name, photo(单张字符串), store_name, brand_name,
//   cumulative_sale_count, monthly_sale_count, monthly_sale_amount, monthly_sale_count_growth,
//   price, managed_type, review_count, star, sale_time, department{name,node_id}, bsr_category[{name,node_id}]
// 陷阱：
//   - 标题字段叫 **product_name**（不是 title）；photo 是字符串不是数组
//   - brand_name / store_name 可能是空串 "" → 必须转 null，不能留空串冒充品牌
//   - cumulative_sale_count 是**累计**销量 ≠ 年度 → salesYearly 必须 null（不许混算）
//   - bsr_category 只有 name/node_id，**没有排名** → rank 必须 null
// 2026-12-08 接口行为变化（demo_raw.jsonl 留痕）：畅销榜商品行 monthly_sale_count 从 12 月初起全部回 0
// （同一行 cumulative_sale_count 有数；12-01 之前有数）——这个 0 是"没采到"，读成 null 不当真 0，
// 规则在 knowledge/data-caliber.mjs 的 temuProductMonthlySales。类目级（temu_category_search）月销不受影响。
import {productRecord, num, int, money, provenance} from '../core/schema.mjs';
import {starOf, temuProductMonthlySales} from '../../knowledge/data-caliber.mjs';

/** department + bsr_category → taxonomy（与 amazon 的 {category, subCategory} 同构） */
export function parseTemuTaxonomy(department, bsrCategory) {
  const category =
    department && department.node_id != null
      ? {name: department.name ?? null, nodeId: String(department.node_id), rank: null}
      : null;
  const first = Array.isArray(bsrCategory) ? bsrCategory.find((x) => x && x.node_id != null) : null;
  const subCategory = first ? {name: first.name ?? null, nodeId: String(first.node_id), rank: null} : null;
  if (!category && !subCategory) return null;
  return {category, subCategory};
}

const nonEmpty = (v) => (v == null || String(v).trim() === '' ? null : String(v));

export function fromProductSearchItem(p, {platform = 'temu', site = 'US'} = {}) {
  return productRecord({
    platform,
    id: p.product_id,
    parentId: null, // Temu 无父体/变体概念
    title: p.product_name,
    brand: nonEmpty(p.brand_name),
    price: money(p.price),
    listPrice: null, // 无划线价字段
    // 月销 0 且同一行累计销量有数 = 平台没给月销（哨兵，2026-12-08 起），读成 null 不当真 0
    salesMonthly: temuProductMonthlySales(p.monthly_sale_count, p.cumulative_sale_count),
    salesMonthlyAmount: money(p.monthly_sale_amount),
    salesYearly: null, // cumulative_sale_count 是累计，不是年度
    // star=0 是"还没有评分"的哨兵（见 knowledge/data-caliber.mjs），不是 0 分
    star: starOf('temu', p.star),
    reviewCount: int(p.review_count),
    hasAPlus: null,
    hasVideo: null,
    hasBrandStore: null,
    badges: null,
    variationCount: null,
    sellerCount: null, // 单店一个 listing
    buyboxSeller: nonEmpty(p.store_name),
    onlineDate: p.sale_time ? String(p.sale_time) : null,
    rank: null, // bsr_category 无排名
    taxonomy: parseTemuTaxonomy(p.department, p.bsr_category),
    peakSeason: null,
    raw: p,
    provenance: provenance('temu_product_search_from_name', {site}),
  });
}

export function fromProductSearch(raw, {platform = 'temu', site = 'US'} = {}) {
  const items = Array.isArray(raw) ? raw : raw?.data;
  if (typeof items === 'string') throw new Error(`Temu 商品响应非数组（${items.slice(0, 40)}）：name/site 可能非法`);
  if (!Array.isArray(items)) throw new Error('Temu 商品响应的 data 不是数组');
  return {
    products: items.map((p) => fromProductSearchItem(p, {platform, site})),
    count: items.length,
    provenance: provenance('temu_product_search_from_name', {site}),
  };
}

/**
 * Temu 独有的经营信号（schema 无对应字段，旁挂用）：
 *   managed_type 全托管/半托管 —— 决定定价权与履约主体，是 Temu 最关键的结构性差异
 *   monthly_sale_count_growth 月销环比（已是百分数：0.43 = 0.43%）
 *   cumulative_sale_count 累计销量
 */
export function productSignals(p) {
  return {
    managedType: p.managed_type ? String(p.managed_type) : null,
    isSemiManaged: typeof p.managed_type === 'string' ? p.managed_type.includes('半托管') : null,
    monthlyGrowthPct: num(p.monthly_sale_count_growth),
    cumulativeSales: int(p.cumulative_sale_count),
  };
}
