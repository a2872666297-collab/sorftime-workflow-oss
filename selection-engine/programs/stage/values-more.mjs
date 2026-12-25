// programs/stage/values-more.mjs — 环节线取数（广告/评论/定价/跨平台/合规/站外）
import {num, growthPctOf, ageMonthsOf} from './metrics.mjs';

// 强制认证/受限类目的关键词（2026-12-02）：电器、儿童、化妆品、食品接触、电池、医疗、玩具、化学品
const REGULATED_PATTERN =
  /(charger|battery|lithium|power bank|toy|kids|children|baby|cosmetic|skin|serum|cream|food|contact|supplement|vitamin|medical|thermometer|mask|sanitizer|chemical|pesticide|electronic|bluetooth|usb|led|lamp|heater|fan)/i;
// 标题里的功效/绝对化宣称（内容合规；只查明确违规词，不做语义判断）
const CLAIM_PATTERN = /(cure|treat|heal|fda|clinically proven|100%|best|#1|number one|guaranteed|no\.?\s*1)/gi;

const MISS = Symbol('stageValueMore.unhandled');

function adValues(ctx, path, p) {
  switch (path) {
    // ── 广告（96） ────────────────────────────────────────────────────
    case 'hasOrganic':
      return Array.isArray(ctx?.traffic) && ctx.traffic.length ? ctx.traffic.some((x) => x.hasOrganic) : null;
    case 'adKeywordCount':
      return Number.isFinite(num(ctx?.adStructure?.keywordCount)) ? num(ctx.adStructure.keywordCount) : null;
    case 'adCampaignCount':
      return Number.isFinite(num(ctx?.adStructure?.campaignCount)) ? num(ctx.adStructure.campaignCount) : null;
    case 'adRecords':
      return Number.isFinite(num(ctx?.adStructure?.records)) ? num(ctx.adStructure.records) : null;
    case 'cpc':
      return num(ctx?.keywordDetail?.keywords?.cpc) ?? num(ctx?.traffic?.[0]?.bid);
    case 'cvr': {
      // keyword_detail 的 purchaseCvr 是百分数（3.61 = 3.61%）：统一折成小数再算
      const raw = num(ctx?.keywordDetail?.keywords?.purchaseCvr);
      if (raw === null || raw <= 0) return null;
      return raw > 1 ? Math.round((raw / 100) * 10000) / 10000 : raw;
    }
    case 'adCostShare': {
      // 每单广告费 ÷ 售价：cpc ÷ cvr ÷ price × 100（百分数）
      const cpc = num(ctx?.keywordDetail?.keywords?.cpc) ?? num(ctx?.traffic?.[0]?.bid);
      const rawCvr = num(ctx?.keywordDetail?.keywords?.purchaseCvr);
      const price = num(p?.price);
      if (cpc === null || rawCvr === null || rawCvr <= 0 || price === null || price <= 0) return null;
      const cvr = rawCvr > 1 ? rawCvr / 100 : rawCvr;
      return Math.round((cpc / cvr / price) * 1000) / 10;
    }
    // ── 评论（97） ────────────────────────────────────────────────────
    default:
      return MISS;
  }
}

function reviewValues(ctx, path) {
  switch (path) {
    case 'reviewNegativeShare':
      return Number.isFinite(num(ctx?.reviews?.analysis?.negativeSharePct))
        ? num(ctx.reviews.analysis.negativeSharePct)
        : null;
    case 'reviewTopThemeShare': {
      const a = ctx?.reviews?.analysis;
      const total = num(a?.totalMentions);
      if (!a?.ok || !total || a.thinSample) return null; // 样本薄：排名不稳，判不了
      const top = (a.topNegative ?? []).reduce((m, x) => Math.max(m, num(x.negative) ?? 0), 0);
      return Math.round((top / total) * 1000) / 10;
    }
    case 'reviewThemeCount':
      return Array.isArray(ctx?.reviews?.analysis?.topNegative) ? ctx.reviews.analysis.topNegative.length : null;
    case 'reviewNegativeCount':
      return Number.isFinite(num(ctx?.reviews?.raw?.count)) ? num(ctx.reviews.raw.count) : null;
    case 'reviewSampleMentions':
      return Number.isFinite(num(ctx?.reviews?.analysis?.totalMentions))
        ? num(ctx.reviews.analysis.totalMentions)
        : null;
    // ── 定价（98） ────────────────────────────────────────────────────
    default:
      return MISS;
  }
}

function pricingValues(ctx, path, p) {
  switch (path) {
    case 'price':
      return num(p?.price);
    case 'marketAvgPrice':
      return num(ctx?.market?.demand?.avgPrice);
    case 'priceVsAvgPct': {
      const price = num(p?.price);
      const avg = num(ctx?.market?.demand?.avgPrice);
      if (price === null || avg === null || avg <= 0) return null;
      return Math.round((Math.abs(price - avg) / avg) * 1000) / 10;
    }
    case 'marketAvgReview':
      return num(ctx?.market?.competition?.avgReviewCount);
    case 'marketNewShare':
      return num(ctx?.market?.competition?.newProduct3mShare);
    case 'marketChinaShare':
      return num(ctx?.market?.competition?.chinaSellerShare);
    case 'marketTop3SellerShare':
      return num(ctx?.market?.competition?.top3SellerShare);
    case 'marketTop3BrandShare':
      return num(ctx?.market?.competition?.top3BrandShare);
    case 'sellerCount':
      return Number.isFinite(num(ctx?.sellerProfile?.total)) ? num(ctx.sellerProfile.total) : null;
    case 'sellerChinaShare':
      return Number.isFinite(num(ctx?.sellerProfile?.chinaShareOfSellers))
        ? num(ctx.sellerProfile.chinaShareOfSellers)
        : null;
    case 'topSellerSku':
      return Number.isFinite(num(ctx?.sellerProfile?.top?.[0]?.top100ProductCount))
        ? num(ctx.sellerProfile.top[0].top100ProductCount)
        : null;
    case 'salesMonthly':
      return num(p?.salesMonthly);
    case 'managedTypeKnown': {
      const mt = ctx?.sellerProfile?.managedType ?? ctx?.product?.shopProfile?.managedType ?? null;
      if (mt === null || mt === undefined) return null;
      return String(mt).trim().length > 0;
    }
    default:
      return MISS;
  }
}

function demandValues(ctx, path, p) {
  switch (path) {
    case 'hasBrand': {
      // 商品记录里有没有品牌名：没有就是白牌位子（事实），字段压根没给才算没采到
      const b = p?.brand;
      if (b === undefined) return null;
      return typeof b === 'string' ? b.trim().length > 0 : Boolean(b);
    }
    case 'ageMonths':
      return ageMonthsOf(p, ctx?.now);
    case 'recentDeltaPct': {
      // 只有 2–5 个月数据时，用"最后一个月 vs 上一个月"，并在 note 里写清样本月数（别冒充 3v3）
      const list = (Array.isArray(ctx?.trendPoints) ? ctx.trendPoints : [])
        .map((x) => ({period: String(x?.period ?? ''), sales: num(x?.sales)}))
        .filter((x) => /^\d{4}-\d{2}$/.test(x.period) && x.sales !== null)
        .sort((a, b) => a.period.localeCompare(b.period));
      if (list.length < 2) return null;
      const last = list.at(-1).sales;
      const prev = list.at(-2).sales;
      if (!prev) return null;
      return Math.round(((last - prev) / prev) * 1000) / 10;
    }
    case 'trendGrowthPct':
      return growthPctOf(ctx?.trendPoints);
    case 'marketMonthlySales':
      return num(ctx?.market?.demand?.monthlySalesVolume);
    case 'marketTop3Share':
      return num(ctx?.market?.competition?.top3ProductShare);
    case 'lowPriceShare': {
      const b = ctx?.lowPrice;
      if (!b || b.error) return null;
      if (b.notListed) return 0;
      return num(b.lowPriceSalesShare);
    }
    case 'serpLowReviewShare': {
      const s = ctx?.serp;
      const organic = num(s?.organic);
      const low = num(s?.lowReview100);
      if (organic === null || !organic || low === null) return null;
      return Math.round((low / organic) * 1000) / 10;
    }
    // ── 跨平台（10） ─────────────────────────────────────────────────
    default:
      return MISS;
  }
}

function crossValues(ctx, path, p) {
  switch (path) {
    case 'crossPlatformListed': {
      if (!Array.isArray(ctx?.crossPlatform)) return null;
      return ctx.crossPlatform.filter((x) => !x.error && (x.count ?? 0) > 0).length;
    }
    // 扩到 Temu 的价带比：Temu 前端价中位 ÷ 主力平台价（接口没有核价，只能拿价带当代理）
    case 'crossTemuPriceRatio': {
      const home = num(p?.price);
      const row = (ctx?.crossPlatform ?? []).find((x) => x.platform === 'temu');
      const temu = num(row?.priceMedian);
      if (home === null || home <= 0 || temu === null || temu <= 0) return null;
      return Math.round((temu / home) * 1000) / 10;
    }
    // 扩到 TikTok 的内容能力：带货视频中位数、达人中位数
    case 'crossTiktokVideoMedian': {
      const row = (ctx?.crossPlatform ?? []).find((x) => x.platform === 'tiktok');
      return num(row?.videoMedian);
    }
    case 'crossTiktokAuthorMedian': {
      const row = (ctx?.crossPlatform ?? []).find((x) => x.platform === 'tiktok');
      return num(row?.authorMedian);
    }
    case 'crossPriceGapPct': {
      const home = num(p?.price);
      const others = (ctx?.crossPlatform ?? []).map((x) => num(x.priceMedian)).filter((med) => med !== null && med > 0);
      if (home === null || !others.length) return null;
      const sorted = [...others].sort((a, b) => a - b);
      const med = sorted[Math.floor(sorted.length / 2)];
      return Math.round((Math.abs(home - med) / med) * 1000) / 10;
    }
    case 'crossOtherSalesMedian': {
      const vals = (ctx?.crossPlatform ?? [])
        .map((x) => num(x.salesMedian))
        .filter((med) => med !== null)
        .sort((a, b) => a - b);
      return vals.length ? vals[Math.floor(vals.length / 2)] : null;
    }
    case 'crossOtherReviewMedian': {
      const vals = (ctx?.crossPlatform ?? [])
        .map((x) => num(x.reviewMedian))
        .filter((med) => med !== null)
        .sort((a, b) => a - b);
      return vals.length ? vals[Math.floor(vals.length / 2)] : null;
    }
    // ── 合规（12） ──────────────────────────────────────────────────
    // 类目是否在"强制认证清单"外（true=不在清单里，可正常上架）
    default:
      return MISS;
  }
}

function complianceValues(ctx, path, p) {
  switch (path) {
    case 'notRegulated': {
      const text = [p?.title, p?.category, p?.subCategory, p?.raw?.category?.name, p?.raw?.sub_category?.name]
        .flatMap((x) =>
          Array.isArray(x)
            ? x.map((y) => (typeof y === 'string' ? y : y?.name))
            : [typeof x === 'string' ? x : x?.name],
        )
        .filter((x) => typeof x === 'string' && x.trim())
        .join(' ')
        .toLowerCase();
      if (!text) return null;
      const hit = REGULATED_PATTERN.test(text);
      return !hit;
    }
    // 标题里的功效/绝对化宣称命中数（内容合规：医疗功效、100%、治愈等）
    case 'titleClaimHits': {
      const title = typeof p?.title === 'string' ? p.title : '';
      if (!title.trim()) return null;
      const hits = title.toLowerCase().match(CLAIM_PATTERN);
      return hits ? hits.length : 0;
    }
    case 'patentSafe': {
      const r = ctx?.patent;
      if (!r) return null;
      const level = String(r.riskLevel ?? '').toLowerCase();
      if (!level) return null;
      return !['medium', 'high'].includes(level);
    }
    case 'patentCount': {
      const counts = ctx?.patent?.counts ?? null;
      if (counts === null || counts === undefined) return null;
      if (typeof counts === 'number') return counts;
      const n = Object.values(counts).reduce((s, val) => s + (num(val) ?? 0), 0);
      return Number.isFinite(n) ? n : null;
    }
    // certRequired / restricted：知识库人工维护，接口不返回 → 一律 unknown，进"去核"
    case 'certRequired':
    case 'restricted':
      return null;
    // ── 站外（13） ──────────────────────────────────────────────────
    default:
      return MISS;
  }
}

function socialValues(ctx, path) {
  switch (path) {
    case 'socialPostCount':
      return Number.isFinite(num(ctx?.social?.posts)) ? num(ctx.social.posts) : null;
    case 'socialEngagedCount':
      return Number.isFinite(num(ctx?.social?.engaged)) ? num(ctx.social.engaged) : null;
    case 'quoraQuestionCount':
      return Number.isFinite(num(ctx?.social?.questions)) ? num(ctx.social.questions) : null;
    default:
      return MISS;
  }
}

export function stageValueMore(ctx, path, p, c, v, notHandled) {
  let out = adValues(ctx, path, p);
  if (out !== MISS) return out;
  out = reviewValues(ctx, path);
  if (out !== MISS) return out;
  out = pricingValues(ctx, path, p);
  if (out !== MISS) return out;
  out = demandValues(ctx, path, p);
  if (out !== MISS) return out;
  out = crossValues(ctx, path, p);
  if (out !== MISS) return out;
  out = complianceValues(ctx, path, p);
  if (out !== MISS) return out;
  out = socialValues(ctx, path);
  if (out !== MISS) return out;
  return notHandled;
}
