// economics/target-cost.mjs — 倒推拿货价天花板（2026-12-02）
//
// 职责：缺 1688 同款报价或未开深挖时，不把卖家晾在"到岸成本算不出"上——
// 直接按「售价 − 平台佣金 − 履约费 − 退货损耗 − 假设广告与目标净利」倒推出
// 去 1688 问价的红线（拿货价 + 头程运费合计上限，美元 + 人民币）。
//
// 纪律：
//   - 佣金直接取本仓库已有费率表（amazon-fee-schedule / platform-fee-schedules），不新编费率；
//   - 汇率与退货损耗比例取 economics/config.mjs，随 CONFIG 同步；
//   - 缺实测履约费时不编 FBA/WFS 费，明确标注「未扣履约费」；
//   - 广告占比与目标净利是显式情景假设（常规广告 25%+15% 净利 / 轻广告 15%+15% 净利），
//     报告里必须写清假设口径，换假设结论就变。
import {CONFIG, cnyPerUsdNow, usdOf} from './config.mjs';
import {referralFor} from './amazon-fee-schedule.mjs';
import {walmartReferral} from './platform-fee-schedules.mjs';

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const r2 = (v) => Math.round(v * 100) / 100;

/** 两档情景假设（全部标为显式假设，不是实测 ACOS） */
export const TARGET_COST_SCENARIOS = Object.freeze({
  standard: Object.freeze({key: 'standard', label: '常规广告', adPct: 25, profitPct: 15}),
  lightAd: Object.freeze({key: 'lightAd', label: '轻广告/自然流', adPct: 15, profitPct: 15}),
});

export const DEFAULT_ASSUMED_RETURN_RATE_PCT = 5;

function platformReferral({platform, site, currency, category, usdPrice}) {
  const p = String(platform ?? 'amazon').toLowerCase();
  if (p === 'amazon') {
    const r = referralFor({category, salePrice: usdPrice});
    if (r.feeUsd === null) return {ok: false, reason: r.basis};
    return {ok: true, pct: r.pct, feeUsd: r.feeUsd, basis: `Amazon ${r.pct}% 佣金（${r.basis}）`};
  }
  if (p === 'walmart') {
    const r = walmartReferral({category, salePrice: usdPrice});
    if (!r.known || r.amountUsd === null) return {ok: false, reason: r.basis};
    return {ok: true, pct: r.pct, feeUsd: r.amountUsd, basis: `Walmart ${r.pct}% 佣金`};
  }
  if (p === 'tiktok') {
    const pct = 6;
    return {ok: true, pct, feeUsd: r2((usdPrice * pct) / 100), basis: `TikTok US ${pct}% 平台佣金（未含达人佣金）`};
  }
  if (p === 'shopee') {
    const isSg = String(site ?? '').toUpperCase() === 'SG' || String(currency ?? '').toUpperCase() === 'SGD';
    if (!isSg) return {ok: false, reason: `Shopee ${site ?? '非SG'} 站官方佣金率未核，不倒推`};
    const pct = 17.44; // 14.17% 佣金 + 3.27% 交易费（FEE_SOURCES.shopeeSg）
    return {
      ok: true,
      pct,
      feeUsd: r2((usdPrice * pct) / 100),
      basis: `Shopee SG ${pct}%（非Mall非PXP 14.17% + 交易费 3.27%）`,
    };
  }
  return {ok: false, reason: `${p} 平台缺少统一官方佣金费率，不倒推`};
}

/**
 * 倒推拿货+头程成本天花板。
 * @param {object} input
 * @param {number|null} [input.price] 站点本币售价
 * @param {number|null} [input.priceUsd] 已折算美元售价（优先使用）
 * @param {string|null} [input.currency='USD'] 站点币种
 * @param {string} [input.platform='amazon'] 平台
 * @param {string|null} [input.site=null] 站点代码
 * @param {string|null} [input.category=''] 类目名（用于佣金档位）
 * @param {number|null} [input.fulfillmentFee=null] 实测单件平台履约费（美元）
 * @param {number|null} [input.returnRate=null] 实测类目退货率（%，如 4.5）
 * @param {number|null} [input.fxCnyPerUsd=null] 覆盖汇率，默认用 CONFIG.fx.cnyPerUsd
 */
export function targetCostOf({
  price = null,
  priceUsd = null,
  currency = 'USD',
  platform = 'amazon',
  site = null,
  category = '',
  fulfillmentFee = null,
  returnRate = null,
  fxCnyPerUsd = null,
} = {}) {
  const cur = currency ? String(currency).toUpperCase() : 'USD';
  let usd = num(priceUsd);
  let fxApplied = null;
  if (usd === null || usd <= 0) {
    const rawPrice = num(price);
    if (rawPrice === null || rawPrice <= 0) {
      return {ok: false, reason: '售价缺失，无法倒推拿货天花板', line: '缺（售价未采到）'};
    }
    if (cur === 'USD') {
      usd = rawPrice;
    } else {
      const conv = usdOf(rawPrice, cur);
      if (!conv.ok || !conv.usd) {
        return {ok: false, reason: conv.basis, line: '缺（币种未折美元）'};
      }
      usd = conv.usd;
      fxApplied = conv.basis;
    }
  }

  const ref = platformReferral({platform, site, currency: cur, category, usdPrice: usd});
  if (!ref.ok) {
    return {ok: false, reason: ref.reason, line: `未倒推（${ref.reason}）`};
  }

  const fba = num(fulfillmentFee);
  const fulfillmentIncluded = fba !== null && fba >= 0 && cur === 'USD';
  const fulfillmentUsd = fulfillmentIncluded ? r2(fba) : 0;

  const rrRaw = num(returnRate);
  const returnRateAssumed = rrRaw === null || rrRaw < 0;
  const returnRatePct = returnRateAssumed ? DEFAULT_ASSUMED_RETURN_RATE_PCT : rrRaw;
  // 对齐 economics/config.mjs 的退货损耗系数：不可二次销售比例 + 处理费占售价比
  const lossFactor = 1 - CONFIG.returns.resellableRate.value + CONFIG.returns.handlingPctOfPrice.value / 100;
  const returnAllowanceUsd = r2(usd * (returnRatePct / 100) * lossFactor);

  const fxRes = cnyPerUsdNow(num(fxCnyPerUsd));
  const fx = fxRes.value;
  const calc = (sc) => {
    const reserveUsd = usd * ((sc.adPct + sc.profitPct) / 100);
    const maxLandedUsd = r2(usd - ref.feeUsd - fulfillmentUsd - returnAllowanceUsd - reserveUsd);
    const maxLandedCny = fx === null ? null : Math.round(maxLandedUsd * fx);
    return {
      ...sc,
      maxLandedUsd,
      maxLandedCny,
      viable: maxLandedUsd > 0,
    };
  };

  const standard = calc(TARGET_COST_SCENARIOS.standard);
  const lightAd = calc(TARGET_COST_SCENARIOS.lightAd);
  const suffix = fulfillmentIncluded ? '' : '（未扣履约费）';

  let line;
  if (fx === null) {
    // 没实时汇率：美元侧还算得出，人民币侧算不出——直说，不拿旧汇率顶
    line = `扣费后境内空间 $${standard.maxLandedUsd}${suffix}；没有实时汇率，人民币算不出（要联网）`;
  } else if (!lightAd.viable) {
    line = `扣费后无空间${suffix}`;
  } else if (!standard.viable) {
    line = `常规广告无空间 / 轻广 ≤¥${lightAd.maxLandedCny}${suffix}`;
  } else {
    line = `常规 ≤¥${standard.maxLandedCny} / 轻广 ≤¥${lightAd.maxLandedCny}${suffix}`;
  }

  return {
    ok: true,
    priceUsd: r2(usd),
    fxCnyPerUsd: fx,
    fxAsOf: fxRes.date ?? null,
    fxMissing: fx === null,
    fxApplied,
    referralPct: ref.pct,
    referralUsd: ref.feeUsd,
    referralBasis: ref.basis,
    fulfillmentIncluded,
    fulfillmentUsd: fulfillmentIncluded ? fulfillmentUsd : null,
    returnRatePct,
    returnRateAssumed,
    returnAllowanceUsd,
    standard,
    lightAd,
    line,
  };
}
