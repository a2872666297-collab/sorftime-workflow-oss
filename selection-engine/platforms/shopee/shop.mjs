// shopee/shop.mjs — Shopee 店铺详情
//
// 实测事实（2026-11-24 真实调用，夹具在 fixtures/）：
// `shopee_shop_request` 的 data 是**单个店铺对象**（不是数组），字段：
// shop_id / shop_name（取不到时是 "N/A"）/ shop_location（**可能是空串**）/
// shop_type（普通店/优选店/旗舰店）/ shop_star（**0 = 未评分或未提供**，不是 0 星）/
// top500_product_count / top500_sales_count / top500_sales_amount / top500_products（**商品 ID 字符串数组**）。
// 所以店铺数据只能当 "该店 Top500 快照"，不是全店统计（字段名本身就写明了 Top500）。
import {int, money, num, provenance} from '../core/schema.mjs';
import {SHOPEE_CURRENCY} from './market.mjs';
import {nonEmpty, requireSingleRecord} from '../core/records.mjs';

/** 店铺详情：data 是单个对象；Top500 快照口径，不是全店统计 */
export function fromShopRequest(raw, {site = 'SG'} = {}) {
  const tool = 'shopee_shop_request';
  const d = requireSingleRecord(raw, {tool, idField: 'shop_id', invalidHint: 'shop_id/site 可能非法'});
  const star = num(d.shop_star);
  return {
    platform: 'shopee',
    kind: 'shop',
    id: String(d.shop_id),
    name: nonEmpty(d.shop_name) === 'N/A' ? null : nonEmpty(d.shop_name),
    site,
    currency: SHOPEE_CURRENCY[site] ?? null,
    location: nonEmpty(d.shop_location),
    shopType: nonEmpty(d.shop_type),
    // doc: "0 if not rated or not yet provided" → 0 是缺数据，必须 null
    shopStar: star !== null && star > 0 ? star : null,
    // Top500 快照（doc 明确是店铺进入 Shopee Top500 的商品，不是全店）
    top500ProductCount: int(d.top500_product_count),
    top500SalesCount: int(d.top500_sales_count),
    top500SalesAmount: money(d.top500_sales_amount),
    top500ProductIds: Array.isArray(d.top500_products) ? d.top500_products.map((x) => String(x)) : null,
    raw: d,
    provenance: provenance(tool, {shop_id: String(d.shop_id), site}),
  };
}
