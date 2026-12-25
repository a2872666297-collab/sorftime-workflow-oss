// econ-precheck.mjs — 入口经济预检（2026-12-19 前移）：不赚钱的品不再花后面的同款/走势/批次钱
//
// 用户定调：先用已有的履约费占比 + 主词广告占比（保守倍数）粗算“佣金 + 履约 + 广告 + 目标毛利”装不装得下，
// 装不下（≥100%，而且还没算拿货成本）的直接在入口淘汰；算得清但不超线的照常往下走。
// 这是自定线预估，不是最终毛利结论：拿货成本、关税、头程要等算账阶段；这里只用已经花过的数据。
// 口径：佣金走 amazon-fee-schedule（缺类目按默认 15%）；主词广告占比 × 1.5 当保守估算（全广告账通常高于主词）。
import {referralFor} from '../../economics/amazon-fee-schedule.mjs';

export const ECON_PRECHECK = Object.freeze({
  adMultiplier: 1.5,
  referralFallbackPct: 15,
  basis:
    '自定线预估：佣金按类目默认（缺省 15%）+ 履约费占售价 + 主词广告占比×1.5 + 目标毛利 ≥ 100% 就淘汰（还没算拿货成本）',
});

const numOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * @param {{price?:number, feePct?:number|null, adSharePct?:number|null, minMarginPct?:number, category?:string|null, adMultiplier?:number}} input
 * @returns {{checked:boolean, pass:boolean, reason:string, referralPct?:number|null, adEstimatePct?:number|null, remainingPct?:number|null}}
 */
export function econPrecheck({
  price,
  feePct,
  adSharePct = null,
  minMarginPct = 20,
  category = null,
  adMultiplier = ECON_PRECHECK.adMultiplier,
} = {}) {
  const p = numOrNull(price);
  if (p === null || p <= 0) {
    return {checked: false, pass: true, reason: '没有有效售价，经济预检不判（后面的硬门会处理）'};
  }
  const fee = numOrNull(feePct);
  if (fee === null) {
    return {checked: false, pass: true, reason: '履约费占比没取到，经济预检判不了'};
  }
  let referral = ECON_PRECHECK.referralFallbackPct;
  try {
    const ref = referralFor({category, salePrice: p});
    const rp = numOrNull(ref?.pct);
    if (rp !== null) referral = rp;
  } catch {
    /* 用默认 15% */
  }
  const ad = numOrNull(adSharePct);
  const margin = numOrNull(minMarginPct) ?? 0;
  // 2026-12-19 复核修正：主词广告占比缺失时不能按 0 当“已检查通过”；
  // 只有佣金+履约+目标毛利已经 ≥100% 才够直接淘汰，否则判不了（checked:false）交给后面。
  const baseUsed = Math.round((referral + fee + margin) * 10) / 10;
  if (ad === null) {
    const baseRemaining = Math.round((100 - baseUsed) * 10) / 10;
    if (baseUsed >= 100) {
      return {
        checked: true,
        pass: false,
        referralPct: referral,
        adEstimatePct: null,
        remainingPct: baseRemaining,
        reason: `经济预检不过：佣金 ${referral}% + 履约 ${Math.round(fee * 10) / 10}% + 目标毛利 ${margin}% = ${baseUsed}% ≥ 100%（还没算拿货成本；主词广告占比没取到，未计）`,
      };
    }
    return {
      checked: false,
      pass: true,
      referralPct: referral,
      adEstimatePct: null,
      remainingPct: null,
      reason: `经济预检判不了：主词广告占比没取到（只算了佣金 ${referral}% + 履约 ${Math.round(fee * 10) / 10}% + 目标毛利 ${margin}% = ${baseUsed}%）；不按 0 广告下结论`,
    };
  }
  const adEstimate = Math.round(Math.max(0, ad) * Number(adMultiplier) * 10) / 10;
  const used = Math.round((referral + fee + adEstimate + margin) * 10) / 10;
  const remaining = Math.round((100 - used) * 10) / 10;
  const parts = [
    `佣金 ${referral}%`,
    `履约 ${Math.round(fee * 10) / 10}%`,
    `主词广告 ${Math.round(ad * 10) / 10}%×${adMultiplier}=${adEstimate}%`,
    `目标毛利 ${margin}%`,
  ];
  if (remaining <= 0) {
    return {
      checked: true,
      pass: false,
      referralPct: referral,
      adEstimatePct: adEstimate,
      remainingPct: remaining,
      reason: `经济预检不过：${parts.join(' + ')} = ${used}% ≥ 100%（还没算拿货成本）`,
    };
  }
  return {
    checked: true,
    pass: true,
    referralPct: referral,
    adEstimatePct: adEstimate,
    remainingPct: remaining,
    reason: `经济预检余量 ${remaining}%（${parts.join(' + ')}）`,
  };
}
