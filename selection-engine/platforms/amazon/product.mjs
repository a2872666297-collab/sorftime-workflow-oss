// amazon/product.mjs — 商品 → productRecord

import {productRecord, provenance, amazonTaxonomy, int, num} from '../core/schema.mjs';
import {starOf} from '../../knowledge/data-caliber.mjs';
import {guardedCall as callTool} from '../core/budget.mjs';
import {parseRange, nonZeroMoney, rateMetric} from './keyword.mjs';

/** 单条 product_search 结果 → productRecord */
export function fromProductSearchItem(p, {platform = 'amazon', site = 'US'} = {}) {
  return productRecord({
    platform,
    id: p.asin,
    parentId: p.parent_asin,
    title: p.title,
    brand: p.brand,
    price: p.price,
    listPrice: p.list_price,
    salesMonthly: p.monthly_sales_volume,
    salesMonthlyAmount: p.monthly_sales_amount,
    salesYearly: p.yearly_sales_volume,
    // ratings=0 是"还没有评分"的哨兵（见 knowledge/data-caliber.mjs），不是 0 分
    star: starOf('amazon', p.ratings),
    reviewCount: p.rating_count,
    hasAPlus: p.a_plus,
    hasVideo: p.has_video,
    hasBrandStore: p.has_brand_store,
    badges: p.badges,
    variationCount: p.variation_count,
    sellerCount: p.seller_count,
    buyboxSeller: p.buybox_seller,
    onlineDate: p.online_date,
    rank: p.subcategory_rank,
    taxonomy: amazonTaxonomy(p),
    peakSeason: p.peak_season,
    raw: p,
    provenance: provenance('product_search', {site}),
  });
}
/** 整页结果 → 记录数组 + 分页信息 */
export function fromProductSearch(raw, {platform = 'amazon', site = 'US'} = {}) {
  const items = raw?.data ?? [];
  if (!Array.isArray(items)) throw new Error('product_search 响应的 data 不是数组');
  const products = items.map((p) => fromProductSearchItem(p, {platform, site}));
  return {
    products,
    page: raw?.page ?? null,
    pageCount: raw?.page_count ?? null,
    provenance: provenance('product_search', {site}),
  };
}
/**
 * variation_sales_trend（2026-12-15 接入）→ 单子体月销序列。
 * 实测回包 data 是 [{month:"2024-12", sales_volume:10000}, ...]，按月发布销量；
 * 2026-12-17 口径：单子体月销要传具体子体 ASIN 调这个接口，0 是销量 0（保留），-1 不能当 0。
 * 与 product_trend 的 "2024年08月=347" 文本不是同一种回包；哨兵 / 非法月不参与序列。
 */
export function fromVariationSalesTrend(raw, {asin = null, site = 'US'} = {}) {
  if (typeof raw === 'string') {
    throw new Error(`variation_sales_trend 返回字符串（${raw.slice(0, 80)}）：没有月销序列`);
  }
  const data = raw?.data ?? raw;
  if (!Array.isArray(data)) throw new Error('variation_sales_trend 的 data 不是数组');
  const points = [];
  for (const row of data) {
    const period = String(row?.month ?? '');
    const sales = num(row?.sales_volume);
    if (!/^\d{4}-\d{2}$/.test(period) || sales === null) continue;
    points.push({period, sales});
  }
  points.sort((a, b) => (a.period < b.period ? -1 : a.period > b.period ? 1 : 0));
  return {
    asin: asin === null || asin === undefined ? null : String(asin),
    site,
    points,
    latest: points.length ? points[points.length - 1] : null,
    provenance: provenance('variation_sales_trend', {
      ...(asin === null || asin === undefined ? {} : {asin: String(asin)}),
      amz_site: site,
    }),
  };
}
export async function fetchVariationSalesTrend(asin, {site = 'US'} = {}) {
  if (!asin) throw new Error('variation_sales_trend 需要 asin');
  const raw = await callTool('variation_sales_trend', {asin: String(asin), amz_site: site});
  return fromVariationSalesTrend(raw, {asin: String(asin), site});
}
/**
 * 商品级"能不能挤进去"的三个硬信号，直接来自实测字段：
 *   seller_count  同款跟卖数 → 越高越难独占 buybox
 *   variation_count 变体数 → 越高说明对手已铺开规格
 *   buybox_seller === 'Amazon' → 亚马逊自营压着，别硬碰
 */
export function competitiveSignals(p) {
  return {
    sellerCount: p.sellerCount,
    variationCount: p.variationCount,
    amazonOwnsBuybox: typeof p.buyboxSeller === 'string' && p.buyboxSeller.trim().toLowerCase() === 'amazon',
    hasAPlus: p.hasAPlus,
    hasVideo: p.hasVideo,
    reviewCount: p.reviewCount,
  };
}
// =====================================================================================
// 追加（2026-11-24 真实调用验证）：单品深度 / 评论主题 / 竞品关键词 / 流量词 / 排名趋势 / 历史快照
//
// product_report 已被服务端下架（2026-12-04），旧封装已删；单品分析请用
// product_detail + product_content + product_reviews 组合。
// =====================================================================================

/**
 * "Page 2, Pos 32/67" / 单独 "Pos 11/56" → {page, position, totalOnPage}
 * 实测两种来源：
 *   competitor_product_keywords.exposure_position 是合并串 "Page 2, Pos 32/67"
 *   product_ranking_trend_by_keyword 把 page 与 position 拆成两列
 * 认不出来一律 null，不猜。
 */
export function parseRankPosition(text) {
  const s = typeof text === 'string' ? text : '';
  const pageM = s.match(/Page\s*(\d+)/i);
  const posM = s.match(/Pos\s*(\d+)\s*\/\s*(\d+)/i);
  return {
    page: pageM ? Number(pageM[1]) : null,
    position: posM ? Number(posM[1]) : null,
    totalOnPage: posM ? Number(posM[2]) : null,
    text: s || null,
  };
}
/** 坑位类型归一：实测 position_type="Organic"|"Ad"，position_name="Organic"|"SP Ad" */
export function normalizeRankType(v) {
  const s = String(v ?? '')
    .trim()
    .toLowerCase();
  if (!s) return null;
  if (s.includes('organic')) return 'organic';
  if (s === 'ad' || s.includes('sp ad') || s.includes('brand ad') || s.includes('video ad') || s.includes('广告'))
    return 'ad';
  if (s.includes(' ad')) return 'ad';
  return null;
}
export function sumOf(list, key) {
  const vals = list.map((x) => x?.[key]).filter((v) => typeof v === 'number' && Number.isFinite(v));
  return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
}
/** product_customers_say → {summary, topics[], totals}（评论主题 = 卖点/痛点提炼的原料） */
export function fromCustomersSay(raw, {asin, site = 'US'} = {}) {
  // 2026-12-10 修：这个接口"没数据"时回的是**一句字符串** "No relevant data."，不是空对象。
  // 以前一律报"响应缺少 data 对象"，读起来像接口坏了；实测留痕里 269 次调用有 128 次是这种回法
  // （评论太少的品平台压根不给汇总）。分开说清楚，别让人以为接口出故障。
  if (typeof raw === 'string' && /no relevant data/i.test(raw)) {
    const err = new Error('这个品没有买家原声汇总（接口回 "No relevant data."：评论太少，平台不给汇总）');
    err.code = 'NO_DATA';
    throw err;
  }
  const d = raw?.data ?? raw;
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('product_customers_say 响应缺少 data 对象');
  const details = Array.isArray(d.details) ? d.details : [];
  const topics = details.map((t) => ({
    topic: t.keyword ?? null,
    content: t.content ?? null,
    group: t.group ?? null,
    mention: int(t.mention),
    positive: int(t.positive),
    negative: int(t.negative),
    updateTime: t.update_time ?? null,
  }));
  const totals = {
    mention: sumOf(topics, 'mention'),
    positive: sumOf(topics, 'positive'),
    negative: sumOf(topics, 'negative'),
  };
  // 差评集中度：负向提及占全部提及的比例；分母为 0/缺失时 null（不做除法兜底 0）
  const negativeShare = totals.mention ? Math.round((totals.negative / totals.mention) * 10000) / 100 : null;
  return {
    asin: asin ?? null,
    summary: d.customer_say ?? null,
    topics,
    totals: {...totals, negativeShare},
    provenance: provenance('product_customers_say', {asin, site}),
  };
}
/** competitor_product_keywords → 竞品在哪些词下拿到自然位（曝光位） */
export function fromCompetitorKeywords(raw, {asin, site = 'US'} = {}) {
  const items = raw?.data ?? [];
  if (!Array.isArray(items)) throw new Error('competitor_product_keywords 响应的 data 不是数组');
  const rows = items.map((r) => ({
    keyword: r.keyword ?? null,
    keywordCategory: r.keyword_category ?? null,
    exposurePosition: r.exposure_position ?? null,
    position: parseRankPosition(r.exposure_position),
    monthlySearchVolume: int(r.monthly_search_volume),
    raw: r,
  }));
  return {
    asin: asin ?? null,
    rows,
    page: raw?.page ?? null,
    summary: {
      total: rows.length,
      page1Count: rows.filter((x) => x.position.page === 1).length,
      measuredVolumeTotal: sumOf(rows, 'monthlySearchVolume'),
    },
    provenance: provenance('competitor_product_keywords', {asin, site}),
  };
}
/**
 * product_traffic_terms → 反查流量词（自然位 + 广告位 + 推荐出价）
 * 实测坑：recommended_bid 是**字符串** "1.37"，recommended_bid_range 是 "1.08-1.57"；
 *        exposure_position 是 "Ad,Organic" 这种渠道枚举串。
 */
export function fromTrafficTerms(raw, {asin, site = 'US'} = {}) {
  const items = raw?.data ?? [];
  if (!Array.isArray(items)) throw new Error('product_traffic_terms 响应的 data 不是数组');
  const rows = items.map((r) => {
    const channels = String(r.exposure_position ?? '')
      .split(',')
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean);
    const range = parseRange(r.recommended_bid_range);
    const clicks90d = int(r.click_of_90d);
    const sales90d = int(r.sales_volume_of_90d);
    return {
      keyword: r.keyword ?? null,
      keywordCategory: r.keyword_category ?? null,
      monthlySearchVolume: int(r.monthly_search_volume),
      // 实测字符串 "1.37" 美元 → money；0/空 → null（0 不是免费）
      recommendedBid: nonZeroMoney(r.recommended_bid),
      recommendedBidMin: range.min,
      recommendedBidMax: range.max,
      hasAd: channels.includes('ad'),
      hasOrganic: channels.includes('organic'),
      organic: {
        position: parseRankPosition(r.latest_organic_position),
        exposureTime: r.latest_organic_exposure_time ?? null,
      },
      ad: {position: parseRankPosition(r.latest_ad_position), exposureTime: r.latest_ad_exposure_time ?? null},
      // 2026-12-10 补三样：这个品在这个词上吃到的流量占比 + 平台自己算的理论 ACOS。
      // 蓝海选品的广告闸就拿它判"这个品的词付不付得起"——比用类目名瞎猜准。
      shareClickRate: num(r.share_click_rate),
      organicTrafficRatio: num(r.organic_traffic_ratio),
      adTrafficRatio: num(r.ad_traffic_ratio),
      // traffic_terms 的真实字段名是 click_conversion_rate_d90（没有 purchaseCvr）；
      // 实测它等于 sales_volume_of_90d / click_of_90d 现算值。0/-1 视为没有。
      clickConversionRate90d: rateMetric(r.click_conversion_rate_d90),
      theoreticalAcos: num(r.theoretical_acos_90d),
      // 转化率自己现算，不复用同名字段：两个接口的 click_conversion_rate 不是一个东西
      // （keyword_detail 回 0.95、traffic_terms 回 3.36，同一件商品）。sales_volume_90d / click_of_90d 现算才自洽。
      // 2026-12-10 补 `derivedCvrReliable`：小样本算出来的转化率会离谱——实测有个词 90 天只有十几次点击、
      // 一两单，折算成 50% 转化，广告费只剩售价的 2.7%，把最该杀的品算成最便宜。样本不够就不当可信。
      derivedCvr:
        clicks90d && clicks90d > 0 && sales90d !== null ? Math.round((sales90d / clicks90d) * 10000) / 100 : null,
      derivedCvrReliable: Boolean(clicks90d && clicks90d >= 500 && sales90d !== null && sales90d >= 20),
      raw: r,
    };
  });
  return {
    asin: asin ?? null,
    rows,
    page: raw?.page ?? null,
    summary: {
      total: rows.length,
      withAd: rows.filter((x) => x.hasAd).length,
      withOrganic: rows.filter((x) => x.hasOrganic).length,
      organicPage1: rows.filter((x) => x.organic.position.page === 1).length,
    },
    provenance: provenance('product_traffic_terms', {asin, site}),
  };
}
/**
 * product_ranking_trend_by_keyword → 某 ASIN 在某关键词下的曝光位变化（按时间倒序）
 * 实测行：{page:"Page 2", position:"Pos 11/56", position_type:"Organic", position_name:"Organic", time:"2026-11-24 01:45"}
 */
export function fromRankingTrend(raw, {asin, keyword, site = 'US'} = {}) {
  const items = raw?.data ?? [];
  if (!Array.isArray(items)) throw new Error('product_ranking_trend_by_keyword 响应的 data 不是数组');
  const rows = items.map((r) => {
    const pos = parseRankPosition(`${r.page ?? ''} ${r.position ?? ''}`);
    return {
      page: pos.page,
      position: pos.position,
      totalOnPage: pos.totalOnPage,
      type: normalizeRankType(r.position_type),
      typeName: r.position_name ?? null,
      time: r.time ?? null,
      raw: r,
    };
  });
  const organic = rows.filter((x) => x.type === 'organic' && x.page !== null && x.position !== null);
  // 最好排名 = 页码最小、其次页内位次最小
  const best = organic.length
    ? organic.reduce((a, b) => (a.page < b.page || (a.page === b.page && a.position <= b.position) ? a : b))
    : null;
  return {
    asin: asin ?? null,
    keyword: keyword ?? null,
    rows,
    summary: {
      total: rows.length,
      organic: rows.filter((x) => x.type === 'organic').length,
      ad: rows.filter((x) => x.type === 'ad').length,
      bestOrganic: best ? {page: best.page, position: best.position, time: best.time} : null,
      latestTime: rows[0]?.time ?? null,
    },
    provenance: provenance('product_ranking_trend_by_keyword', {asin, keyword, site}),
  };
}
/**
 * product_search_from_history → 历史月份商品快照。
 * ⚠️ 实测坑（2026-10 快照 20/20 条）：price=0、yearly_sales_volume=0，而 list_price 有值。
 *   历史归档没采到这两个字段，0 不是"免费/零销量" → 必须转 null，否则会把"没采到"算成"零元商品"。
 *   monthly_sales_volume 同期有真值（20/20 非 0），所以销量本身可用。
 */
export function fromProductSearchHistory(raw, {site = 'US', searchTime} = {}) {
  const res = fromProductSearch(raw, {platform: 'amazon', site});
  const products = res.products.map((p) => ({
    ...p,
    price: p.price === 0 ? null : p.price,
    salesYearly: p.salesYearly === 0 ? null : p.salesYearly,
    provenance: provenance('product_search_from_history', {site, search_time: searchTime}),
    historicalSnapshot: true,
  }));
  return {
    ...res,
    products,
    searchTime: searchTime ?? null,
    provenance: provenance('product_search_from_history', {site, search_time: searchTime}),
  };
}
// ---------- 真实调用 ----------

/** product_variations 响应 → 变体列表。销量/销售额实测会回 -1（哨兵），归一成 null。
 *
 * 2026-12-16：现读 schema 的销量字段是 `sales_volume` + `sales_amount_date`（不是旧夹具里的
 * `SalesAmount`）。以前只读 SalesAmount，真实回包全变成 null，把“某一个子体有 100 的页面销量
 * 快照”也丢了。两种字段都读。2026-12-17 口径：sales_volume 只是页面销售快照，近 7 天更新过
 * 才返回；超过 7 天没更新返回 -1（不是 0），0 就是销量 0。单子体月销要看 variation_sales_trend，
 * 并把具体的子体 ASIN 传给它；不能把这张快照或父体详情月销当月销。
 */
export function fromProductVariations(raw, {asin, site = 'US'} = {}) {
  const items = Array.isArray(raw?.data) ? raw.data : Array.isArray(raw) ? raw : [];
  const variants = items.map((r) => {
    const volume = num(r.sales_volume ?? r.SalesVolume ?? r.SalesAmount ?? r.sales_amount);
    return {
      asin: String(r.Asin ?? r.asin ?? ''),
      property: r.Property ?? r.property ?? null,
      salesAmount: num(r.SalesAmount ?? r.sales_amount),
      salesVolume: volume !== null && volume >= 0 ? volume : null,
      salesVolumeDate: r.sales_amount_date ?? r.salesVolumeDate ?? null,
      index: r.ItemIndex ?? r.item_index ?? null,
      total: r.ItemTotal ?? r.item_total ?? null,
    };
  });
  return {asin, variants, count: variants.length, provenance: provenance('product_variations', {asin, site})};
}

/**
 * product_content 响应 → Listing 内容（深挖档案 / 环节剧本读的那几个字段）。
 *
 * 实测字段形状（2026-12-08 真跑回包，与 2026-11-24 的夹具 B0BC8VSWC7 一致）：
 *   main_image / a_plus_images 是图片 URL 数组；property、product_info 是字符串化的 JSON 数组，
 *   parse 后"键,值,键,值"交替；feature 是对象；save_label 实测是空串。
 *
 * 2026-12-08 修：这条以前只把原始 data 往外递，深挖档案按统一字段（photoCount / attributes）去读，
 * 一个都读不到，于是亚马逊档案的"Listing 内容"一节一直写"接口没给可读内容"——数据其实早回来了。
 * 统一字段和原始字段都带着：环节剧本（stageValue）直接读原始字段，不能只留一种。
 */
export function fromProductContent(raw, {site = 'US'} = {}) {
  const d = raw?.data ?? raw ?? {};
  const flat = (v) => {
    if (Array.isArray(v)) return v;
    if (typeof v !== 'string' || !v.trim()) return [];
    try {
      const p = JSON.parse(v);
      return Array.isArray(p) ? p : [];
    } catch {
      return [];
    }
  };
  const toPairs = (arr) => {
    const out = [];
    for (let i = 0; i + 1 < arr.length; i += 2) {
      out.push({name: arr[i] == null ? null : String(arr[i]), value: arr[i + 1] == null ? null : String(arr[i + 1])});
    }
    return out;
  };
  return {
    asin: d.asin != null ? String(d.asin) : null,
    photoCount: Array.isArray(d.main_image) ? d.main_image.length : null,
    photos: Array.isArray(d.main_image) ? d.main_image.slice(0, 6) : [],
    aPlusCount: Array.isArray(d.a_plus_images) ? d.a_plus_images.length : null,
    attributes: [...toPairs(flat(d.property)), ...toPairs(flat(d.product_info))],
    // 原始字段原样带着（环节剧本直接读它们：图片数 / A+ 图 / 五点数 / 属性对数）
    main_image: d.main_image ?? null,
    a_plus_images: d.a_plus_images ?? null,
    property: d.property ?? null,
    product_info: d.product_info ?? null,
    description: d.description ?? null,
    feature: d.feature ?? null,
    save_label: d.save_label ?? null,
    provenance: provenance('product_content', {amz_site: site}),
  };
}
/** 商品变体（亚马逊）：父子变体族里有几个子体、各自什么规格 */
export async function fetchProductVariations(asin, {site = 'US', page = 1} = {}) {
  const raw = await callTool('product_variations', {asin, page, amz_site: site});
  return fromProductVariations(raw, {asin, site});
}
/** 买家"客户之声"主题汇总（卖点/痛点提炼） */
export async function fetchCustomersSay(asin, {site = 'US'} = {}) {
  const raw = await callTool('product_customers_say', {asin, site});
  return fromCustomersSay(raw, {asin, site});
}
/**
 * 评论原文（2026-12-01）：product_reviews 一次最多回近一年 100 条（Negative / Positive / Both）。
 * 实测字段：variant_attribute / review_date(yyyyMMdd) / star_rating / title / content。
 * 口径：这**不是全量评论**，只代表这次取到的一页；评分分布不能当整体评分用。
 */
export function fromProductReviews(raw, {asin, site = 'US', reviewType = 'Negative'} = {}) {
  const rows = Array.isArray(raw?.data) ? raw.data : Array.isArray(raw) ? raw : [];
  const reviews = rows
    .map((r) => {
      const d = String(r?.review_date ?? '');
      return {
        date: /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null,
        // 评分一律走 starOf：哨兵 0 / -1 不能变成"0 星"（knowledge-data-caliber.test 会拦）
        star: starOf('amazon', r?.star_rating),
        title: r?.title ?? null,
        body: r?.content ?? null,
        variant: r?.variant_attribute ?? null,
      };
    })
    .filter((r) => r.title || r.body);
  return {
    asin: String(asin ?? ''),
    reviewType,
    count: reviews.length,
    lowStarCount: reviews.filter((r) => Number.isFinite(r.star) && r.star <= 3).length,
    reviews,
    provenance: provenance('product_reviews', {site, asin: String(asin ?? ''), review_type: reviewType}),
  };
}
/** 拉评论原文（默认只要差评：改款线索看差评才有用） */
export async function fetchProductReviews(
  asin,
  {site = 'US', reviewType = 'Negative', page = 1, star = null, queryStartdt = null} = {},
) {
  // 2026-12-15：服务端 current schema 把 page 列为必填（每页最多 100 条）；star / query_startdt 是可选过滤
  const args = {asin, page, amz_site: site, review_type: reviewType};
  if (star !== null && star !== undefined) args.star = String(star);
  if (queryStartdt) args.query_startdt = String(queryStartdt);
  const raw = await callTool('product_reviews', args);
  return fromProductReviews(raw, {asin, site, reviewType});
}
/** 竞品自然位关键词（按曝光位置排序） */
export async function fetchCompetitorKeywords(asin, {site = 'US', page = 1} = {}) {
  const raw = await callTool('competitor_product_keywords', {asin, keyword_support_site: site, page});
  return fromCompetitorKeywords(raw, {asin, site});
}
/** 反查流量词（含推荐出价与自然/广告位） */
export async function fetchTrafficTerms(asin, {site = 'US', page = 1} = {}) {
  const raw = await callTool('product_traffic_terms', {asin, amz_site: site, page});
  return fromTrafficTerms(raw, {asin, site});
}
/** 某关键词下该 ASIN 的曝光排名趋势 */
export async function fetchRankingTrendByKeyword(asin, keyword, {site = 'US', page = 1} = {}) {
  const raw = await callTool('product_ranking_trend_by_keyword', {asin, keyword, amz_site: site, page});
  return fromRankingTrend(raw, {asin, keyword, site});
}
/** 历史月份商品快照（searchTime: yyyy-MM，最早 2024-01，最多回溯约 2 年） */
export async function fetchProductHistory({
  searchTime,
  site = 'US',
  page = 1,
  nodeId,
  keyword,
  brand,
  sellerName,
  minSales,
  priceMin,
  priceMax,
} = {}) {
  if (!searchTime) throw new Error('fetchProductHistory: searchTime 必传（yyyy-MM）');
  const raw = await callTool('product_search_from_history', {
    search_time: searchTime,
    amz_site: site,
    page,
    ...(nodeId ? {node_id: String(nodeId)} : {}),
    ...(keyword ? {keyword} : {}),
    ...(brand ? {brand} : {}),
    ...(sellerName ? {seller_name: sellerName} : {}),
    ...(minSales ? {month_sale_volume_range_min: minSales} : {}),
    ...(priceMin ? {price_range_min: priceMin} : {}),
    ...(priceMax ? {price_range_max: priceMax} : {}),
  });
  return fromProductSearchHistory(raw, {site, searchTime});
}
