// competitor-scan.mjs — 同款盘点：有多少人在做、头部多强、什么时候火起来、对手投不投广告。
//
// "这个品怎么样"必须至少盘三样：同款数量、头部评论门槛、样式走势；广告投入另算。
// 只凭标题就判"对手弱"不成立：实测常有十几条链接在做，且样式是近期才火的。
//
// 平台无关：平台适配器把原始行交给 normalizeCompetitorRow，本模块只做纯函数统计。
// 不取数、不发请求；取数由调用方（Amazon: node_id + product_search 翻页 / TikTok: product_search /
// Shopee: product_search）注入。product_search 的 keyword 参数不可靠，数同款要用类目 node + 标题筛。
import {styleTrend} from '../economics/sales-caliber.mjs';

// 先判空再转数：Number(null)=0、Number('')=0，不先判空会把"没采到"算成 0（价格 0、评分 0 都这么混进来过）
const num = (v) => {
  if (v === null || v === undefined || v === '' || v === -1 || v === '-1') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
/** 大于 0 才算采到（价格、评分这类不可能是 0 的量） */
const positive = (v) => {
  const n = num(v);
  return n !== null && n > 0 ? n : null;
};
const round1 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const round2 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const median = (arr) => {
  const a = arr.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
};

/**
 * 原始商品行 → 统一竞品行。字段名按平台实测（五个平台都有月销口径）：
 *   amazon:  asin / monthly_sales_volume / rating_count / ratings / online_date
 *   tiktok:  product_id / monthly_sale_count / review_count / star / exposure_time
 *   shopee:  product_id / sales_count（月销） / ratings_count / ratings / sale_time
 *   walmart: product_id / listing_sales_volume_of_month / reviews_count / ratings（不给上架日）
 *   temu:    product_id / monthly_sale_count / review_count / star / sale_time
 * 哨兵：price / star 的 0 是"没采到"（TikTok 文档明说 star=0 表示无评分）；-1 是平台的无数据标记。
 */
export function normalizeCompetitorRow(raw, platform = 'amazon') {
  if (!raw) return null;
  const id = raw.asin ?? raw.product_id ?? raw.id ?? raw.productId ?? null;
  if (!id) return null;
  return {
    platform,
    id: String(id),
    title: String(raw.title ?? raw.product_name ?? raw.productName ?? ''),
    brand: raw.brand ?? raw.brand_name ?? null,
    price: positive(raw.price),
    monthlySales: num(
      raw.monthly_sales_volume ??
        raw.monthly_sale_count ??
        raw.listing_sales_volume_of_month ??
        raw.sales_count ??
        raw.salesMonthly ??
        raw.monthlySales,
    ),
    reviews: num(
      raw.rating_count ?? raw.ratings_count ?? raw.review_count ?? raw.reviews_count ?? raw.reviewCount ?? raw.reviews,
    ),
    rating: positive(raw.ratings ?? raw.rating ?? raw.star),
    launchedAt: raw.online_date ?? raw.exposure_time ?? raw.sale_time ?? raw.launchedAt ?? null,
    raw,
  };
}

export function normalizeCompetitorRows(rows, platform = 'amazon') {
  return (rows ?? []).map((r) => normalizeCompetitorRow(r, platform)).filter(Boolean);
}

function toRegex(style) {
  if (style instanceof RegExp) return style;
  if (!style) return null;
  return new RegExp(String(style), 'i');
}

/**
 * 同款盘点（纯函数）。
 * @param {Array} rows 原始商品行
 * @param {object} p
 * @param {string|RegExp} p.style 样式关键词（标题匹配），不给就全部算同款并警告
 * @param {string|Date} [p.asOf] 观察日（判断"近 12 个月上架"）
 * @param {number} [p.newWithinMonths=12] 新品窗口
 * @param {number} [p.reviewBarrierLow=200] 评论门槛低/中分界（我们的判断线，不是平台定义）
 * @param {number} [p.reviewBarrierHigh=1000]
 */
export function scanCompetitors(
  rows,
  {
    style = null,
    asOf = null,
    newWithinMonths = 12,
    reviewBarrierLow = 200,
    reviewBarrierHigh = 1000,
    platform = 'amazon',
  } = {},
) {
  const all = normalizeCompetitorRows(rows, platform);
  const re = toRegex(style);
  const matched = re ? all.filter((r) => re.test(r.title)) : all;
  const warnings = [];
  if (!re) warnings.push('没给样式关键词：把所有商品都当同款，会高估同款数');
  if (!matched.length) {
    return {
      ok: false,
      totalScanned: all.length,
      sameStyleCount: 0,
      missing: ['sameStyleRows'],
      warnings,
      note: `扫了 ${all.length} 个商品没有标题匹配同款；同款可能排在类目销量榜更后面（加 --pages），也可能是样式词不对`,
    };
  }

  const prices = matched.map((r) => r.price).filter((v) => v !== null && v > 0);
  const sales = matched.map((r) => r.monthlySales).filter((v) => v !== null);
  const reviews = matched.map((r) => r.reviews).filter((v) => v !== null);
  const sortedBySales = [...matched].sort((a, b) => (b.monthlySales ?? -1) - (a.monthlySales ?? -1));
  const totalSales = sales.reduce((s, v) => s + v, 0);
  const top5 = sortedBySales.slice(0, 5).reduce((s, r) => s + (r.monthlySales ?? 0), 0);
  const maxReviews = reviews.length ? Math.max(...reviews) : null;
  const barrier =
    maxReviews === null
      ? null
      : maxReviews <= reviewBarrierLow
        ? 'low'
        : maxReviews <= reviewBarrierHigh
          ? 'medium'
          : 'high';

  const d = asOf ? new Date(asOf) : new Date();
  const cutoff = new Date(d.getTime());
  cutoff.setMonth(cutoff.getMonth() - newWithinMonths);
  const launched = matched.filter((r) => r.launchedAt && !Number.isNaN(new Date(r.launchedAt).getTime()));
  const newEntrants = launched.filter((r) => new Date(r.launchedAt) >= cutoff);

  // 品牌集中度：按同款月销算，不是类目集中度
  const byBrand = new Map();
  for (const r of matched) {
    const key = r.brand ?? '(无品牌)';
    byBrand.set(key, (byBrand.get(key) ?? 0) + (r.monthlySales ?? 0));
  }
  const topBrand = [...byBrand.entries()].sort((a, b) => b[1] - a[1])[0] ?? null;

  return {
    ok: true,
    totalScanned: all.length,
    sameStyleCount: matched.length,
    namedBrandCount: new Set(matched.map((r) => r.brand).filter(Boolean)).size,
    topBrand: topBrand
      ? {
          name: topBrand[0],
          monthlySales: round1(topBrand[1]),
          salesSharePct: totalSales ? round1((topBrand[1] / totalSales) * 100) : null,
        }
      : null,
    price: prices.length
      ? {min: Math.min(...prices), max: Math.max(...prices), median: round2(median(prices)), count: prices.length}
      : null,
    monthlySalesSum: sales.length ? round1(totalSales) : null,
    top5SalesSharePct: totalSales ? round1((top5 / totalSales) * 100) : null,
    maxReviews,
    reviewBarrier: barrier
      ? {
          level: barrier,
          maxReviews,
          basis: `同款最高评论 ${maxReviews} 条；≤${reviewBarrierLow}=低、≤${reviewBarrierHigh}=中、否则高（我们的判断线）`,
        }
      : null,
    newEntrants: {
      windowMonths: newWithinMonths,
      count: newEntrants.length,
      sharePct: matched.length ? round1((newEntrants.length / matched.length) * 100) : null,
      latest: newEntrants
        .map((r) => r.launchedAt)
        .sort()
        .slice(-3),
      note: '上架日期来自平台字段；缺失的行不计入分母判断',
    },
    top: sortedBySales.slice(0, 5).map((r) => ({
      id: r.id,
      title: r.title.slice(0, 80),
      monthlySales: r.monthlySales,
      price: r.price,
      reviews: r.reviews,
      rating: r.rating,
      launchedAt: r.launchedAt,
    })),
    missing: [],
    warnings,
    note: '同款清单只覆盖扫到的类目页；没扫到的可能还有，数量是下限不是全量',
  };
}

/**
 * 流量词里的广告位：Amazon product_traffic_terms 的 exposure_position ∈ Organic / Ad / "Ad,Organic"。
 * 判"投不投广告"要看这条链接的流量词里有没有 Ad，而不是看某个 ASIN 有没有广告记录（另一变体可能在投）。
 */
export function analyzeTrafficTerms(raw) {
  const list = Array.isArray(raw?.data) ? raw.data : Array.isArray(raw) ? raw : [];
  const rows = list
    .map((x) => {
      const exposure = String(x?.exposure_position ?? '');
      const parts = exposure
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      const organicPos = num(x?.latest_organic_position ?? x?.organic_position);
      return {
        keyword: x?.keyword ?? null,
        volume: num(x?.monthly_search_volume ?? x?.search_volume),
        exposure,
        organic: parts.includes('organic'),
        ad: parts.includes('ad'),
        organicPosition: organicPos,
      };
    })
    .filter((r) => r.keyword);
  const organicOnly = rows.filter((r) => r.organic && !r.ad);
  const both = rows.filter((r) => r.organic && r.ad);
  const adOnly = rows.filter((r) => r.ad && !r.organic);
  const adKeywords = rows.filter((r) => r.ad);
  return {
    ok: rows.length > 0,
    keywordCount: rows.length,
    organicOnlyCount: organicOnly.length,
    bothCount: both.length,
    adOnlyCount: adOnly.length,
    adKeywordCount: adKeywords.length,
    hasAds: adKeywords.length > 0,
    adKeywords: adKeywords.map((r) => r.keyword),
    organicTop: [...rows]
      .filter((r) => r.organic)
      .sort((a, b) => (a.organicPosition ?? 1e9) - (b.organicPosition ?? 1e9))
      .slice(0, 10),
    note: 'exposure_position 是这条链接自己的流量词曝光类型；"全是自然位"只能说明这些词没投，不代表整个变体族没投',
  };
}

/** 同款样式走势：rows 里带 trendPoints 的项逐月求和 */
export function competitorStyleTrend(rows, {asOf = null} = {}) {
  const series = (rows ?? [])
    .map((r) => ({id: r.id ?? r.asin ?? r.product_id ?? null, points: r.trendPoints ?? r.points ?? []}))
    .filter((s) => s.points.length);
  return styleTrend(series, {asOf});
}
