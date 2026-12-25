// signals.mjs — 蓝海选品的"看货信号"（纯计算 + 本地知识，0 积分）
//
// 为什么单独一个（2026-12-11 用户定调"全部补"）：
//   接口早把退货率、平台自营、新品占比、变体数、跟卖、buybox、原价、BSR 这些东西给了，
//   蓝海这条线只用了其中几项，剩下的读进 JSON 就扔了——等于花钱买了一堆没看的证据。
//   这里把"已有数据 → 风险标签"的计算集中成纯函数，方便单测，也避免在流程里散落一堆 if。
//
// 纪律：
//   · 这些线全是**自定线**，不是平台规则；参数在 blueocean 入口可改。
//   · 缺数据写"没采到"，不当 0、不当安全。
//   · 认证/类目审核只提示，不否决（认证是成本，不是禁区）。
//   · 商标/版权没有接口，只能给人工清单，不许假装查过。
import {assessReturnRate} from '../../knowledge/return-rate-benchmarks.mjs';
import {assessCertification, summarizeCertification} from '../../knowledge/certification-matrix.mjs';
import {policyChecks} from '../../knowledge/platform-policies.mjs';
import {nonUsChecks} from '../../knowledge/certification-non-us.mjs';
import {EARLY_GUARDRAILS} from '../select/rules-product.mjs';

const num = (v) => {
  const n = Number(String(v ?? '').replace(/[%,$]/g, ''));
  return Number.isFinite(n) ? n : null;
};
// null / 空串必须保持"没有"：`num(null)` 会回 0，拿它判"缺数据"会全变成 0
const numeric = (v) => (v === null || v === undefined || v === '' ? null : num(v));
const round1 = (v) =>
  v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 10) / 10;

/** 类目级信号的判读线（自定线，用户可改） */
export const MARKET_SIGNAL_LINES = Object.freeze({
  returnRateMaxPct: 10,
  amazonOwnedMaxPct: 35,
  top3BrandMaxPct: 65,
  newProductMinPct: 5,
  // 死水硬门（2026-12-22 用户定调）：与 select 的 EARLY_GUARDRAILS 同一判断源——
  // 平均评论 ≥2500 且近 3 个月新品占比 **严格为 0%** 才算老链接焊死。
  // select 那边对这种类目只降「待核」；蓝海按用户要求做成硬淘汰。
  // 不照搬 2026-12-03 已回滚的「2000 评 / ≤1% 一刀切」：那次回放把猫抓板、文件盒、抽屉分隔、
  // 调料架、护膝等日常类目全杀光，>0% 但很低只记提示，不判死水。
  deadWaterAvgReviews: EARLY_GUARDRAILS.deadWaterAvgReviews,
  deadWaterNewSharePct: EARLY_GUARDRAILS.extremeLowNewSharePct,
});

/** 单品级信号的判读线（自定线，用户可改） */
export const PRODUCT_SIGNAL_LINES = Object.freeze({
  sellerCountMax: 10,
  variationCountMax: 4,
  listPriceGapMaxPct: 25,
  priceVsMarketMaxPct: 50,
});

/**
 * 类目报告里已经买回来的四个信号：退货率、平台自营、前三品牌、近 3 个月新品占比。
 * 退货率用知识库的分档（不是凭空定"5% 就高"），其余三条按自定线。
 * @param {{category?:string, returnRate?:number|null, top3ProductShare?:number|null, top3BrandShare?:number|null,
 *   top3SellerShare?:number|null,
 *   amazonOwnedShare?:number|null, newProduct3mShare?:number|null, chinaSellerShare?:number|null, avgReviewCount?:number|null}} input
 * @param {object} [lines]
 * @returns {{risks:string[], notes:string[], metrics:object}}
 */
export function marketSignals(input = {}, lines = MARKET_SIGNAL_LINES) {
  const risks = [];
  const notes = [];
  const rate = numeric(input.returnRate);
  const band = rate === null ? null : assessReturnRate({ratePct: rate, category: String(input.category ?? '')});
  const bandName = band?.band ?? null;
  if (rate === null) notes.push('退货率没采到（category_report 这轮没给）');
  else if (rate > lines.returnRateMaxPct || bandName === '极高') {
    risks.push(`退货率 ${rate}%（${bandName ?? '无类目基准'}，线 ${lines.returnRateMaxPct}%）：退货会把利润吃掉`);
  }
  const owned = numeric(input.amazonOwnedShare);
  if (owned !== null && owned >= lines.amazonOwnedMaxPct) {
    risks.push(`平台自营占 ${owned}%（线 ${lines.amazonOwnedMaxPct}%）：自营压着，白牌别硬碰`);
  }
  const top3Product = numeric(input.top3ProductShare);
  const top3Brand = numeric(input.top3BrandShare);
  // 平台对"前三产品 / 前三品牌"可能回同一个数（2026-11-27 实测杯垫类目三个都是 24.41）：
  // 两个数一样就不重复报，免得看起来像两个独立证据。
  const brandDistinct = top3Brand !== null && (top3Product === null || Math.abs(top3Brand - top3Product) > 0.05);
  if (brandDistinct && top3Brand >= lines.top3BrandMaxPct) {
    risks.push(`前三品牌占 ${top3Brand}%（线 ${lines.top3BrandMaxPct}%）：头部品牌焊死`);
  }
  const newShare = numeric(input.newProduct3mShare);
  if (newShare !== null && newShare < lines.newProductMinPct) {
    risks.push(`近 3 个月新品只占 ${newShare}%（线 ${lines.newProductMinPct}%）：新人挤不进去`);
  }
  // 死水（2026-12-22）：平均评论高 + 近 3 个月新品占比严格为 0 → 老链接焊死。两项必须同时成立；
  // 任一缺数据不判（判不了就不判，不当 0）。是否硬淘汰交给调用方按站点决定，所以只作结构化字段返回。
  const avgRev = numeric(input.avgReviewCount);
  const deadWaterText = isDeadWater({avgReviewCount: avgRev, newProduct3mShare: newShare}, lines)
    ? `老链接焊死（平均评论 ${avgRev} 条、近 3 个月新品占比 ${newShare}%）：新人分不到量`
    : null;
  return {
    risks,
    notes,
    deadWater: deadWaterText,
    metrics: {
      returnRate: rate,
      returnBand: bandName,
      amazonOwnedShare: owned,
      top3BrandShare: top3Brand,
      // 仅落盘供报告展示「前 3 卖家占比」（2026-12-24 用户定调：不进 risks、不进筛选/排序/打分）
      top3SellerShare: numeric(input.top3SellerShare),
      top3BrandDistinct: brandDistinct,
      newProduct3mShare: newShare,
      chinaSellerShare: numeric(input.chinaSellerShare),
      avgReviewCount: numeric(input.avgReviewCount),
    },
  };
}

/**
 * 死水硬门落点（2026-12-22）：US 直接淘汰；GB/DE 该线未校准，只写进 risks 提示。
 * 纯函数，改传入的数组；返回是否已淘汰。
 */
/** 死水判定本身（单一真相源）：平均评论 ≥ 线 且 近 3 个月新品占比 ≤ 线，两项都缺一不可。 */
export function isDeadWater({avgReviewCount = null, newProduct3mShare = null} = {}, lines = MARKET_SIGNAL_LINES) {
  const avg = numeric(avgReviewCount);
  const share = numeric(newProduct3mShare);
  if (avg === null || share === null) return false;
  return avg >= lines.deadWaterAvgReviews && share <= lines.deadWaterNewSharePct;
}

export function applyDeadWaterGate({why = [], site = 'US', marketSig = null} = {}) {
  const hit = marketSig?.deadWater ?? null;
  if (!hit) return false;
  if (site === 'US') {
    why.push(hit);
    return true;
  }
  marketSig.risks = [...(marketSig.risks ?? []), `${hit}（GB/DE 未校准，只提示不淘汰）`];
  return false;
}

/**
 * 商品行自带的便宜信号（不额外花调用）。
 * @param {object} row potential_product 的原始行
 * @param {{categoryAvgPrice?:number|null}} [opts]
 * @returns {object}
 */
export function productRowSignals(row = {}, {categoryAvgPrice = null} = {}) {
  const price = numeric(row.price);
  const list = numeric(row.list_price);
  const coupon = numeric(row.coupon);
  const avgPrice = numeric(categoryAvgPrice);
  const monthly = numeric(row.monthly_sales_volume);
  const listGapPct = list !== null && list > 0 && price !== null && price > 0 ? round1((list / price - 1) * 100) : null;
  const vsMarketPct =
    price !== null && price > 0 && avgPrice !== null && avgPrice > 0
      ? round1(((price - avgPrice) / avgPrice) * 100)
      : null;
  return {
    price,
    listPrice: list !== null && list > 0 ? list : null,
    listPriceGapPct: listGapPct,
    coupon: coupon !== null && coupon > 0 ? coupon : null,
    priceVsMarketPct: vsMarketPct,
    buyboxSeller: row.buybox_seller ?? null,
    amazonBuybox: /amazon/i.test(String(row.buybox_seller ?? '')),
    sellerCount: numeric(row.seller_count),
    variationCount: numeric(row.variation_count),
    sellerCountry: row.seller_country ?? null,
    chineseSeller: typeof row.is_chinese_seller === 'boolean' ? row.is_chinese_seller : null,
    rank: numeric(row.subcategory_rank),
    peakSeason: row.peak_season ?? null,
    aPlus: typeof row.a_plus === 'boolean' ? row.a_plus : null,
    video: typeof row.has_video === 'boolean' ? row.has_video : null,
    yearlySales: numeric(row.yearly_sales_volume),
    monthlySales: monthly,
  };
}

/**
 * 上架后月均（2026-12-11）：用**单品走势的完整月**算，不拿"榜上月销 ÷ 上架月数"糊一个数
 * （实测同一件品：榜上 monthly_sales_volume 415、走势近两个完整月均值只有 110 左右，
 *  两个字段的统计窗口不是一回事，除出来会把动销算高）。
 * 取最后 3 个完整月；上架当月不完整（上架日 > 1 号）就从均值里剔掉。
 * @param {Array<{period:string, value:number}>} seriesPoints
 * @param {{onlineDate?:string|null, maxMonths?:number}} [opts]
 * @returns {number|null}
 */
export function lifeMonthlyAvg(seriesPoints = [], {onlineDate = null, maxMonths = 3} = {}) {
  const pts = (Array.isArray(seriesPoints) ? seriesPoints : [])
    .filter((p) => /^\d{6}$/.test(String(p?.period ?? '')) && Number.isFinite(Number(p?.value)))
    .sort((a, b) => String(a.period).localeCompare(String(b.period)));
  if (!pts.length) return null;
  let use = pts.slice(-Math.max(1, maxMonths));
  const d = onlineDate ? new Date(onlineDate) : null;
  if (d && !Number.isNaN(d.getTime()) && d.getUTCDate() > 1) {
    const ym = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    use = use.filter((p) => p.period !== ym);
  }
  if (!use.length) return null;
  return Math.round(use.reduce((s, p) => s + Number(p.value), 0) / use.length);
}

/**
 * 单品风险标签（自定线）：跟卖多、变体多、buybox 是亚马逊、原价虚高、卖得比类目均价贵太多。
 * @param {object} signals productRowSignals 的产出
 * @param {object} [lines]
 * @returns {{risks:string[], notes:string[]}}
 */
export function productRiskOf(signals = {}, lines = PRODUCT_SIGNAL_LINES) {
  const risks = [];
  const notes = [];
  if (signals.amazonBuybox) risks.push('buybox 是亚马逊自营：这个位置白牌抢不到');
  if (signals.sellerCount !== null && signals.sellerCount >= lines.sellerCountMax) {
    risks.push(`跟卖 ${signals.sellerCount} 个（线 ${lines.sellerCountMax}）：buybox 会被打散`);
  }
  if (signals.variationCount !== null && signals.variationCount > lines.variationCountMax) {
    risks.push(`对手铺了 ${signals.variationCount} 个变体（线 ${lines.variationCountMax}）：规格已被占住`);
  }
  if (signals.listPriceGapPct !== null && signals.listPriceGapPct >= lines.listPriceGapMaxPct) {
    risks.push(`原价比现价高 ${signals.listPriceGapPct}%：现价大概率是促销价，别拿它算利润`);
  }
  if (signals.priceVsMarketPct !== null && signals.priceVsMarketPct >= lines.priceVsMarketMaxPct) {
    risks.push(`售价比赛道均价高 ${signals.priceVsMarketPct}%：要么有溢价理由，要么卖不动`);
  }
  if (signals.coupon !== null) notes.push(`挂着 coupon（${signals.coupon}）：现价不是常态价`);
  if (signals.aPlus === false) notes.push('没有 A+ 内容');
  if (signals.video === false) notes.push('没有视频');
  if (signals.chineseSeller === true) notes.push('卖家是中国卖家：同行竞争，不是壁垒');
  return {risks, notes};
}

/**
 * 单品走势：产品趋势接口已经取回来了（判季节用的那一份），顺手判在涨还是在掉。
 * 同比有就同比优先；没有同比（新链接）用近 3 个月环比；都没有就"判不了"。
 * @param {{yoy?:number|null, qoq?:number|null, points?:number}} parsed parseCategoryTrend 的产出
 * @param {{min?:number}} [opts]
 * @returns {{yoy:number|null, qoq:number|null, points:number, declining:boolean, basis:string|null, value:number|null}}
 */
export function trendSignalOf(parsed = {}, {min = 0} = {}) {
  const yoy = numeric(parsed.yoy);
  const qoq = numeric(parsed.qoq);
  const points = numeric(parsed.points) ?? 0;
  const basis = yoy !== null ? '同比' : qoq !== null ? '近 3 个月环比' : null;
  const value = yoy ?? qoq;
  const declining = basis !== null && value !== null && value < min;
  return {yoy, qoq, points, declining, basis, value};
}

/**
 * 专利检索该查哪些受理局：跟着销售站点走，不再一律查美国库。
 * GB/DE 站查本国 + EPO；美国站查 US。
 * @param {string} site
 * @returns {string[]}
 */
export function patentCountriesFor(site = 'US') {
  const s = String(site ?? 'US').toUpperCase();
  if (s === 'GB' || s === 'UK') return ['GB', 'EP'];
  if (s === 'DE') return ['DE', 'EP'];
  return ['US'];
}

/**
 * 认证/合规提示（本地知识，0 积分）。
 * 美国站走认证矩阵；英德走非美国站合规知识（EU / UK）。
 * @param {{title?:string, category?:string, site?:string}} input
 * @returns {{kind:string, text:string, hard:string[], soft:string[], unknown:string[], notes:string[]}}
 */
export function certificationFor({title = '', category = '', site = 'US'} = {}) {
  const s = String(site ?? 'US').toUpperCase();
  if (s === 'US') {
    const r = assessCertification({title, category});
    // certGate=false 的是标签/警示义务（如家纺的 FTC 标签），不是认证硬门；不能用来淘汰。
    const isHard = (h) => h.level === 'official' && h.certGate !== false;
    return {
      kind: 'us',
      text: summarizeCertification(r),
      hard: r.hits.filter(isHard).map((h) => h.label),
      soft: r.hits.filter((h) => !isHard(h)).map((h) => h.label),
      unknown: r.pending ?? [],
      notes: r.notes ?? [],
    };
  }
  const c = nonUsChecks({sites: [s]});
  const hard = c.hard.map((x) => `${x.name}（${x.region}）`);
  const soft = c.soft.map((x) => `${x.name}（${x.region}）`);
  const unknown = c.unknown.map((x) => `${x.name}（${x.region}）`);
  const text = hard.length
    ? `硬线 ${hard.length} 条：${hard.join('、')}${soft.length ? `；另有 ${soft.length} 条待核实` : ''}`
    : soft.length
      ? `只有待核实条目 ${soft.length} 条，不能当硬线`
      : '本文件没覆盖这个站点，认证判不了';
  return {kind: 'non-us', text, hard, soft, unknown, notes: [c.note]};
}

/**
 * 类目审核关卡（本地知识，0 积分）：只取类目审核那一条；品牌审核不取——
 * 蓝海挑的是"贴自己牌做的货"，不是要卖那个样本品牌。
 * @param {{category?:string}} input
 * @returns {Array<{label:string, detail:string, level:string}>}
 */
export function categoryGatingOf({category = ''} = {}) {
  return policyChecks({category})
    .checks.filter((c) => c.id === 'category_gating')
    .map((c) => ({label: c.label, detail: c.detail, level: c.level}));
}

/**
 * 商标/版权的人工清单（没有接口，只能上架前自己查）。
 * @param {string} site
 * @returns {string[]}
 */
export function ipChecklistLines(site = 'US') {
  const s = String(site ?? 'US').toUpperCase();
  const office = s === 'GB' ? 'UKIPO' : s === 'DE' ? 'EUIPO / DPMA' : 'USPTO';
  return [
    `商标：接口查不了。上架前在 ${office} 查品牌名和图形；卖非自有品牌要授权书 + 180 天内的进货发票。`,
    `版权：主图、A+、文案不要用别人的图和 IP；卡通形象、影视游戏联名、名人照片一律不碰。`,
    '已知大牌只按品牌字段拦（名单不完整）；标题里出现别人的品牌词不会自动拦，自己看一眼。',
  ];
}
