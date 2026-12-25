// core/category-report.mjs — 平台类目统计报告（*_category_report）的统一映射。
//
// 2026-12-15 接入：Walmart / Shopee / Temu / TikTok 的 *_category_report 都返回
// {doc, data: {node_id, category_name, monthly_sales_volume, ..., top_n_sales_volume_share: [...]}}，
// 不是商品数组、也不含产品排名。字段名各平台一致，差异只在有的平台多给卖方/品牌/自营/WFS 费。
//
// 口径要写清楚：这些数按 TopN 窗口统计（Walmart Top100、Shopee Top500、Temu Top320、TikTok Top300），
// 不是整类目总量；和适配器自己从商品榜聚合出来的大盘可能对不上，两份数各自标口径，不能混着用。
import {marketRecord, int, num, pct, money, provenance} from './schema.mjs';

/** 在 top_n_sales_volume_share 里按 sample_count 取某一档的某个字段 */
function topValue(shares, sampleCount, field) {
  if (!Array.isArray(shares)) return null;
  const row = shares.find((r) => Number(r?.sample_count) === Number(sampleCount));
  if (!row) return null;
  const v = row[field];
  return v === undefined ? null : pct(v);
}

/**
 * @param {any} raw 工具原始回包（{doc,data}）
 * @param {{platform:string, tool:string, window:number, nodeId?:string|null, name?:string|null,
 *          site?:string|null, currency?:string|null, args?:object|null}} o
 */
export function fromPlatformCategoryReport(
  raw,
  {platform, tool, window, nodeId = null, name = null, site = null, currency = null, args = null} = {},
) {
  if (typeof raw === 'string') {
    throw new Error(`${tool} 返回字符串（${raw.slice(0, 80)}）：没有可读的类目统计（可能 node/site 非法或该站无数据）`);
  }
  const d = raw?.data ?? raw;
  if (!d || typeof d !== 'object' || Array.isArray(d)) {
    throw new Error(`${tool} 响应缺少 data 对象`);
  }
  const id = String(d.node_id ?? nodeId ?? '');
  if (!id) throw new Error(`${tool} 响应缺 node_id，调用方也没给 nodeId`);

  const shares = Array.isArray(d.top_n_sales_volume_share) ? d.top_n_sales_volume_share : [];
  const rec = marketRecord({
    platform,
    kind: 'category',
    id,
    name: name ?? (d.category_name ? String(d.category_name) : null),
    currency,
    locale: site,
    demand: {
      monthlySalesVolume: int(d.monthly_sales_volume),
      monthlySalesAmount: money(d.monthly_sales_amount),
      avgPrice: money(d.average_price),
      productCount: int(d.product_count),
      availableProductCount: int(d.available_product_count),
      avgListingDays: int(d.avg_listing_days),
      productAgeAvgDays: null,
    },
    competition: {
      // 份额字段本来就是百分数（20.41 = 20.41%），schema 的 pct() 已不再放大 0–1 小数，直通
      top3ProductShare: topValue(shares, 3, 'product_sales_volume_share'),
      top3BrandShare: topValue(shares, 3, 'brand_sales_volume_share'),
      top3SellerShare: topValue(shares, 3, 'seller_sales_volume_share'),
      top10ProductShare: topValue(shares, 10, 'product_sales_volume_share'),
      top10SellerShare: topValue(shares, 10, 'seller_sales_volume_share'),
      brandCount: int(d.brand_count),
      sellerCount: int(d.seller_count),
      avgStar: d.average_star === undefined ? null : d.average_star,
      avgReviewCount: d.average_ratings_count === undefined ? null : int(d.average_ratings_count),
      newProduct3mShare: null,
    },
    quality: {},
    economics: {
      priceMin: money(d.min_price),
      priceAvg: money(d.average_price),
      priceMax: money(d.max_price),
      profitAvg: null,
      profitMax: null,
      profitMin: null,
    },
    growth: {forecast: null, momPct: null},
    keywords: null,
    raw: d,
    provenance: provenance(tool, args ?? {node_id: id, ...(site ? {site} : {})}, {
      aggregation: 'platform_category_report',
      window,
      note: `平台直报的 Top${window} 窗口统计；不含商品排名，不等于整类目总量`,
    }),
    notes: `${tool}：平台直报的 Top${window} 窗口统计（不含商品排名）；与适配器从商品榜自算的大盘口径不同，两份数不能混用`,
  });

  // 平台独有口径旁挂：schema 没有对应字段，丢了可惜；报表里按窗口数单列
  rec.platformExtras = {
    reportTool: tool,
    reportWindow: window,
    topShares: shares.map((r) => ({
      sampleCount: int(r?.sample_count),
      productShare: r?.product_sales_volume_share === undefined ? null : pct(r.product_sales_volume_share),
      brandShare: r?.brand_sales_volume_share === undefined ? null : pct(r.brand_sales_volume_share),
      sellerShare: r?.seller_sales_volume_share === undefined ? null : pct(r.seller_sales_volume_share),
    })),
    averageMonthlySalesVolume: num(d.average_monthly_sales_volume),
    averageMonthlySalesAmount: money(d.average_monthly_sales_amount),
    averageVariationCount: num(d.average_variation_count),
    averageWfsFee: money(d.average_wfs_fee),
    // Walmart 的"自营"是 Walmart 自营，不是 Amazon 自营；不塞进 competition.amazonOwnedShare
    platformOwnedSalesVolumeShare:
      d.walmart_owned_sales_volume_share === undefined ? null : pct(d.walmart_owned_sales_volume_share),
  };
  return rec;
}
