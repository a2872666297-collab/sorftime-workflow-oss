// temu/market.mjs — Temu 类目市场 → marketRecord
//
// 实测事实（2026-11-24，fixtures/temu.category_search.kitchen-storage.json）：
//   `temu_category_search` 是 Temu 唯一类目级数据源（9 个工具里最富），回 {doc,data:[row]}。
//   doc 明确每个字段口径：
//     monthly_sale_count        = Top-100 商品月销量合计（Top100 窗口，不是全类目）
//     monthly_sale_count_share_ratio = Top-100 占 Top-600 月销的比例（%）
//     monthly_sale_count_mom    = Top-100 月销环比（%）
//     monthly_sale_count / monthly_sale_amount / avg_price 都是"主货币单位，不是分"
//     top10_product_sale_count_share_ratio = Top-10 占 Top-100 月销比例（%）
//     new_product_* = 30 天新品口径（≠ schema 的 3 个月新品，不许混算）
// ⚠️ 关键归一化陷阱：这些 *_ratio / _mom 字段**已经是百分数**（0.43 表示 0.43%，不是 43%）。
//    必须走 schema.num()，**不能**走 schema.pct() —— pct() 会把 0.43 当成比例放大成 43。
// ⚠️ schema 的 competition 只有 top3* 字段，Temu 只给 top10*：不许把 top10 塞进 top3（会虚高集中度）。
//    top10 值旁挂在 competition.top10* 上 + raw 里，等 lead 决定是否给 schema 加字段。
import {marketRecord, num, int, money, provenance} from '../core/schema.mjs';
import {fromPlatformCategoryReport} from '../core/category-report.mjs';
import {starOf} from '../../knowledge/data-caliber.mjs';
import {MARKET_COMPETITION_OMITTED, MARKET_DEMAND_OMITTED} from '../core/market-defaults.mjs';

export const TEMU_CURRENCY = {US: 'USD', EU: 'EUR'};

/** 已是百分数的字段：num() 直通，不做 pct() 换算 */
const asPctPoints = (v) => num(v);

export function fromCategorySearch(raw, {platform = 'temu', nodeId = null, site = 'US', name = null} = {}) {
  const rows = raw?.data ?? raw;
  if (typeof rows === 'string')
    throw new Error(`temu_category_search 返回非数组（${rows.slice(0, 40)}）：可能的非法参数`);
  if (!Array.isArray(rows)) throw new Error('temu_category_search 的 data 不是数组');
  if (!rows.length) throw new Error('temu_category_search 返回空数组：当前筛选条件下无类目');

  // 一条 marketRecord 只描述一个类目：优先取与 nodeId 匹配的行，否则取第一行（并在 raw 里保留全部）
  const d = (nodeId && rows.find((r) => String(r.node_id) === String(nodeId))) ?? rows[0];
  const id = String(d.node_id ?? nodeId ?? '');
  if (!id) throw new Error('temu_category_search 响应缺 node_id');

  const priceAvg = money(d.avg_price);
  const rec = marketRecord({
    platform,
    kind: 'category',
    id,
    name: name ?? (d.name ? String(d.name) : null),
    currency: TEMU_CURRENCY[site] ?? null,
    locale: site,
    demand: {
      monthlySalesVolume: int(d.monthly_sale_count),
      monthlySalesAmount: money(d.monthly_sale_amount),
      avgPrice: priceAvg,
      // 平台不给类目商品总数/上架天数
      ...MARKET_DEMAND_OMITTED,
    },
    competition: {
      // Temu 只给 top10，顶不上 top3 —— 保持 null，别让下游误读成 Top3 集中度
      ...MARKET_COMPETITION_OMITTED,
      brandCount: int(d.brand_count),
      sellerCount: int(d.seller_count),
      // avg_star=0 是哨兵不是 0 分（见 knowledge/data-caliber.mjs）：裸 num() 会让无评分类目显示 0 分
      avgStar: starOf('temu', d.avg_star),
      avgReviewCount: int(d.avg_review_count),
      newProduct3mShare: null, // 实测是 30 天新品口径，与 3 个月口径不同，不混算
    },
    quality: {}, // Temu 9 个工具里没有退货率/转化率
    economics: {priceMin: null, priceAvg, priceMax: null, profitAvg: null, profitMax: null, profitMin: null},
    growth: {forecast: null, momPct: asPctPoints(d.monthly_sale_count_mom)},
    keywords: null,
    raw: rows,
    provenance: provenance('temu_category_search', {node_id: id, site}, {aggregation: 'top100_window'}),
  });

  // 旁挂 Temu 独有口径（schema 无对应字段，先不丢）
  rec.competition.top10ProductShare = asPctPoints(d.top10_product_sale_count_share_ratio);
  rec.competition.top10SellerShare = asPctPoints(d.top10_seller_sale_count_share_ratio);
  rec.competition.newProduct30dSalesShare = asPctPoints(d.new_product_sale_count_share_ratio);
  rec.competition.top100ShareOfTop600 = asPctPoints(d.monthly_sale_count_share_ratio);
  rec.platformExtras = {
    semiManagedShopCount: int(d.semi_managed_shop_count),
    semiManagedShopSaleCount: int(d.semi_managed_shop_sale_count),
    starSellerCount: int(d.star_seller_count),
    starSellerMonthlySaleCount: int(d.star_seller_monthly_sale_count),
    newProductCount: int(d.new_product_count),
    newProductSaleCount: int(d.new_product_sale_count),
  };
  return rec;
}

/** 种子发现：类目名 → node_id。⚠️ 实测大小写敏感（"kitchen" 无结果，"Kitchen" 有） */
export function parseCategorySeeds(raw) {
  const rows = raw?.data ?? raw;
  if (typeof rows === 'string') return [];
  if (!Array.isArray(rows)) throw new Error('temu_category_search_from_name 的 data 不是数组');
  return rows.map((r) => ({nodeId: String(r.node_id), name: r.category_name ?? null}));
}

/**
 * temu_category_report（2026-12-15 接入）→ marketRecord。
 * 平台直报的 Top320 窗口统计，不含商品排名；与 temu_category_search 的 Top100 口径不是同一个窗口。
 */
export function fromCategoryReport(raw, {nodeId = null, name = null, site = 'US'} = {}) {
  return fromPlatformCategoryReport(raw, {
    platform: 'temu',
    tool: 'temu_category_report',
    window: 320,
    nodeId,
    name,
    site,
    currency: TEMU_CURRENCY[site] ?? null,
    args: {node_id: String(nodeId ?? ''), temu_site: site},
  });
}
