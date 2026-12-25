// temu/catalog.mjs — Temu 类目树 / 类目畅销榜 / 商品详情 / 店铺详情
//
// 实测事实（2026-11-24 真实调用，夹具在 fixtures/）：
// 1. `temu_category_tree` 回 {doc, data:[{category_name, node_id, children:[{category_name,node_id}]}]}；
//    node_id 是**纯数字字符串**（"36" / "1723"），不是路径拼接；不传 node_id 返回一级+二级。
// 2. `temu_category_request` 的 data 是**对象** {is_sub_category, products:[商品行×20]}，
//    is_sub_category = 该 node 是否叶子类目（true=叶子）。products 字段与 product_search 行同构
//    （product_name 是标题、price/monthly_sale_amount 是主货币单位不是分）。
//    ⚠️ *_growth 字段**已经是百分数**（0.43 = 0.43%），一律 num()/pctPoints，绝不 pct()。
// 3. `temu_product_request` 的 data 是**单个商品对象**；store_name / brand_name 实测可能是空串 → 必须 null。
// 4. `temu_shop_request` 的 shop_id **实测可以直接传店铺展示名**：传 "ZHNC" 返回
//    shop_id=634418215521756（服务端自己解析），所以别因为 store_name 不是数字就放弃这个接口。
//    回包口径：shop_fans_count 是粉丝数（fans_count 是重复字段，实测返回 0 → 不用它）；
//    seller_star=0.0 在样例里表示未提供 → null；max/second/third_sale_category 里
//    **空的分类是 Name=""/NodeId=""/SaleCount=0 的占位**（不是"卖了 0 件"）→ 必须整块丢成 null；
//    top500_products 实测是空数组（该店只有 1 个商品，不进 Top500）。
import {int, money, num, provenance} from '../core/schema.mjs';
import {fromProductSearchItem, productSignals} from './product.mjs';
import {parseCategoryTreeLevels} from '../core/category-tree.mjs';
import {EMPTY_SENTINEL, nonEmpty, requireSingleRecord} from '../core/records.mjs';

/** 类目树解析（node_id 是纯数字字符串；children 只含 name/node_id） */
export function parseCategoryTree(raw) {
  const tool = 'temu_category_tree';
  const levels = parseCategoryTreeLevels(raw, {tool});
  return {platform: 'temu', kind: 'category-tree', levels, count: levels.length, raw, provenance: provenance(tool, {})};
}

/** 类目畅销榜：data={is_sub_category, products[]}；products 是商品行（20 条/页） */
export function fromCategoryRequest(raw, {nodeId = null, site = 'US'} = {}) {
  const tool = 'temu_category_request';
  const d = raw?.data ?? raw;
  if (typeof d === 'string') {
    if (EMPTY_SENTINEL.test(d)) throw new Error(`${tool} 返回空数据标记「${d}」：node_id/site 可能非法`);
    throw new Error(`${tool} 返回非预期字符串：${d.slice(0, 60)}`);
  }
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error(`${tool} 的 data 不是对象`);
  if (!Array.isArray(d.products)) throw new Error(`${tool} 的 data.products 不是数组`);
  const id = String(nodeId ?? '');
  if (!id) throw new Error(`${tool} 必须显式给 node_id（回包里没有类目 id）`);
  const products = d.products.map((p) => ({
    ...fromProductSearchItem(p, {site}),
    // cumulative_sale_count 是累计 ≠ 年度；schema 有 salesCumulative 就如实填
    salesCumulative: int(p.cumulative_sale_count),
    provenance: provenance(tool, {node_id: id, site}),
  }));
  return {
    platform: 'temu',
    kind: 'category-products',
    id,
    site,
    // true=叶子类目（doc 原文）
    isLeafCategory: typeof d.is_sub_category === 'boolean' ? d.is_sub_category : null,
    products,
    count: products.length,
    noResults: products.length === 0,
    raw: d,
    provenance: provenance(tool, {node_id: id, site}),
  };
}

/** 商品详情：data 是单个商品对象 */
export function fromProductRequest(raw, {site = 'US'} = {}) {
  const tool = 'temu_product_request';
  const d = requireSingleRecord(raw, {tool, idField: 'product_id', invalidHint: 'product_id/site 可能非法'});
  const item = fromProductSearchItem(d, {site});
  return {
    ...item,
    salesCumulative: int(d.cumulative_sale_count),
    raw: d,
    // 托管模式/月销环比（已是百分数）等 Temu 结构性信号，见 product.mjs
    signals: productSignals(d),
    provenance: provenance(tool, {product_id: String(d.product_id), site}),
  };
}

/** 空分类占位（Name=""/NodeId=""/SaleCount=0）→ null，不是"卖了 0 件" */
function categoryShare(c) {
  if (!c || typeof c !== 'object') return null;
  const name = nonEmpty(c.Name ?? c.name);
  const nodeId = nonEmpty(c.NodeId ?? c.node_id);
  const saleCount = int(c.SaleCount ?? c.sale_count);
  if (name === null && nodeId === null) return null;
  return {name, nodeId, saleCount};
}

/**
 * 店铺详情：data 是单个店铺对象；shop_id 可传店铺名（实测 ZHNC → 634418215521756）。
 * provenance.args 记**调用时传的** shopId（可能是店铺名），不是服务端解析后的数字 ID。
 */
export function fromShopRequest(raw, {site = 'US', shopId = null} = {}) {
  const tool = 'temu_shop_request';
  const d = requireSingleRecord(raw, {tool, idField: 'shop_id', invalidHint: 'shop_id/site 可能非法'});
  const star = num(d.shop_star);
  return {
    platform: 'temu',
    kind: 'shop',
    id: String(d.shop_id),
    name: nonEmpty(d.shop_name),
    site,
    shopType: nonEmpty(d.shop_type),
    // 0 在样例里表示未提供 → null
    shopStar: star !== null && star > 0 ? star : null,
    // shop_fans_count 是主字段；fans_count 是重复字段（实测 0），不用
    fansCount: int(d.shop_fans_count),
    productCount: int(d.product_count),
    saleCount: int(d.sale_count),
    saleAmount: money(d.sale_amount),
    managedType: nonEmpty(d.managed_type),
    // 只保留真实存在的分类；空占位整块丢成 null
    categoryShares: [d.max_sale_category, d.second_sale_category, d.third_sale_category]
      .map(categoryShare)
      .filter((x) => x !== null),
    top500ProductIds: Array.isArray(d.top500_products) ? d.top500_products.map((x) => String(x)) : null,
    raw: d,
    provenance: provenance(tool, {shop_id: shopId == null ? String(d.shop_id) : String(shopId), site}),
  };
}
