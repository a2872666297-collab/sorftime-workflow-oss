// shopee/catalog.mjs — Shopee 类目树 / 商品详情 / 关键词相关商品
//
// 实测事实（2026-11-24 真实调用，夹具在 fixtures/）：
// 1. `shopee_category_tree` 回 {doc, data:[{category_name, node_id, children:[{category_name,node_id}]}]}；
//    与 Walmart 不同，Shopee 的 node_id 是**纯数字字符串**（"11012819"），没有路径拼接。
//    不传 node_id 返回一级+二级；传 node_id 返回该节点的子类目。
// 2. `shopee_product_request` 的 data 是**单个商品对象**（不是数组），字段与 product_search 行同构：
//    title/price/list_price/sales_count/sales_amount/his_sales_count/shop_*/brand/discount/
//    ratings/ratings_count/sale_time/rating_detail/bsr_category。
//    口径同前：sales_count=月销、his_sales_count=**累计**（≠年度）、ratings=0 表示无评分。
//    实测 id 必须是 Shopee product_id（示例 24279371580）；传错会返回非对象/报错。
// 3. `shopee_keyword_relation_results` 的 data 是商品数组（20 条/页），每行比 product_search 多：
//    saleshare（doc 原文 "decimal percentage value (e.g. 22.94 = 22.94%)" → 已是百分数，用 pctPoints）、
//    like_count、has_main_video、is_official_store、category（可能空串）、variation_count。
// 4. 站点参数 site 必传合法枚举（本模块默认 SG），不传/传 US 直接报错（见 notes）。
import {int, pctPoints, provenance} from '../core/schema.mjs';
import {fromProductSearchItem} from './product.mjs';
import {parseCategoryTreeLevels} from '../core/category-tree.mjs';
import {EMPTY_SENTINEL, nonEmpty, requireSingleRecord} from '../core/records.mjs';

/** 类目树解析（node_id 是纯数字字符串；children 只含 name/node_id，本身不再嵌套） */
export function parseCategoryTree(raw) {
  const tool = 'shopee_category_tree';
  const levels = parseCategoryTreeLevels(raw, {tool});
  return {
    platform: 'shopee',
    kind: 'category-tree',
    levels,
    count: levels.length,
    raw,
    provenance: provenance(tool, {}),
  };
}

/** 商品详情：data 是单个对象 → productRecord（补上 schema 的 salesCumulative） */
export function fromProductRequest(raw, {site = 'SG'} = {}) {
  const tool = 'shopee_product_request';
  const d = requireSingleRecord(raw, {tool, idField: 'product_id', invalidHint: 'product_id/site 可能非法'});
  const item = fromProductSearchItem(d, {site});
  return {
    ...item,
    // his_sales_count 是**累计**销量（doc 原文），填 salesCumulative；salesYearly 保持 null
    salesCumulative: int(d.his_sales_count),
    brandId: nonEmpty(d.brand_id),
    listingDate: nonEmpty(d.sale_time),
    raw: d,
    provenance: provenance(tool, {product_id: String(d.product_id), site}),
  };
}

/**
 * 关键词相关商品（反向：关键词 → 卖得好的商品）。
 * saleshare 是"该商品在这词下的销量份额(%)"，已是百分数 → pctPoints。
 */
export function fromKeywordRelationResults(raw, {site = 'SG', keyword = null} = {}) {
  const tool = 'shopee_keyword_relation_results';
  if (typeof raw === 'string') {
    if (EMPTY_SENTINEL.test(raw)) throw new Error(`${tool} 返回空数据标记「${raw}」：keyword/site 可能非法`);
    throw new Error(`${tool} 返回非预期字符串：${raw.slice(0, 60)}`);
  }
  const rows = raw?.data ?? raw;
  if (!Array.isArray(rows)) throw new Error(`${tool} 的 data 不是数组`);
  const products = rows.map((p) => {
    const base = fromProductSearchItem(p, {site});
    return {
      ...base,
      salesCumulative: int(p.his_sales_count),
      variationCount: int(p.variation_count),
      keywordSignals: {
        // doc: "Sales share ... as a decimal percentage value (e.g. 22.94 = 22.94%)"
        salesSharePct: pctPoints(p.saleshare),
        likeCount: int(p.like_count),
        hasMainVideo: typeof p.has_main_video === 'boolean' ? p.has_main_video : null,
        isOfficialStore: typeof p.is_official_store === 'boolean' ? p.is_official_store : null,
        categoryName: nonEmpty(p.category),
        variationCount: int(p.variation_count),
      },
      provenance: provenance(tool, {keyword: keyword == null ? null : String(keyword), site}),
    };
  });
  return {
    platform: 'shopee',
    kind: 'keyword-related-products',
    keyword: keyword == null ? null : String(keyword),
    site,
    products,
    count: products.length,
    noResults: products.length === 0,
    raw,
    provenance: provenance(tool, {keyword: keyword == null ? null : String(keyword), site}),
  };
}
