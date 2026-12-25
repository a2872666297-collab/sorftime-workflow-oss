// rules-viability.mjs — 品级判定 viabilityOf（2026-12-18 由 rules.mjs 拆出，F-008；2026-12-25 分组检查拆到 rules-viability-checks.mjs，行为不变）
import {NARROW, isMissing, round} from './rules-data.mjs';
import {productVetoReasons} from './product-rules.mjs';
import {
  applyAccessoryHiddenChecks,
  applyAdAndFeeChecks,
  applyBasicChecks,
  applyPremiumChecks,
  applyRedOceanChecks,
  applySeasonalityAndCueChecks,
  applyWeightAgeChecks,
  applyWhiteLabelPressure,
} from './rules-viability-checks.mjs';

/**
 * 品级"能不能做"（程序判，不靠模型）。分三层：
 *   硬线（不做）：共识否决、月销低于下限、售价出带、评论超 500、评分低于 4.0、广告费占售价比超上限；
 *   待核（人看）：关键数据缺、上架不足 3 个月或超过 12 个月、配件/多件装、广告费算不出；
 *   其余为"可做"。
 * 每条原因都写出来；这不是最终结论，是"值不值得开模/备货"的第一道闸。
 */

export function viabilityOf(
  row,
  {
    adShare = null,
    adShareMax = 0.5,
    adShareSoft = true,
    regulated = 'block',
    narrow = NARROW.product,
    reviewMax = null,
    requireAdShare = true,
    rankKnown = true,
    marketAvgPrice = null,
    marketMedianPrice = null,
    marketAvgReviews = null,
    marketNewSharePct = null,
    adCostPerOrder = null,
    marketReferralPct = 15,
    siteCountry = null,
    mainKeyword = null,
    marketSeasonality = null,
    productSeasonality = null,
    allowSeasonal = false,
  } = {},
) {
  const veto = productVetoReasons(row.title);
  const sym = narrow.symbol ?? '$';
  const hard = [];
  const pending = [];
  const notes = [];
  applyBasicChecks(row, {veto, narrow, regulated, reviewMax, sym}, {hard, pending, notes});
  const {adHeavy, feeHeavy, refPrice, refLabel, genericBroadAdTerm} = applyAdAndFeeChecks(
    {
      row,
      narrow,
      adShare,
      adShareMax,
      adShareSoft,
      requireAdShare,
      marketAvgPrice,
      marketMedianPrice,
      adCostPerOrder,
      mainKeyword,
    },
    {hard, pending, notes},
  );
  applyWeightAgeChecks(row, narrow, {hard, pending, notes});
  const hidden = applyAccessoryHiddenChecks(row, narrow, rankKnown, {pending, notes});
  const prem = applyPremiumChecks(
    {row, refPrice, refLabel, adCostPerOrder, marketReferralPct, siteCountry, sym},
    {notes},
  );
  applyRedOceanChecks({marketAvgReviews, marketNewSharePct}, {pending, notes});
  const pressurePremium = applyWhiteLabelPressure(
    {row, refPrice, refLabel, whiteLabelHardLeft: prem.whiteLabelHardLeft, genericBroadAdTerm, adCostPerOrder, sym},
    {notes},
  );
  applySeasonalityAndCueChecks({row, allowSeasonal, productSeasonality, marketSeasonality}, {pending, notes});
  const {premiumRatio, whiteLabelHardLeft} = prem;
  const premium = prem.premium || pressurePremium;
  const verdict = hard.length ? '不做' : pending.length ? '待核' : '可做';
  return {
    verdict,
    hard,
    pending,
    notes,
    soft: [...pending, ...notes],
    veto,
    hidden,
    adShare: isMissing(adShare) ? null : round(adShare, 3),
    // 主词广告费占售价超线（见上）：只是提醒，不改判定；报告和"同类目留哪个"用它把带提醒的排在后面
    adHeavy,
    // 履约费占售价超线（见上）：只是提醒
    feeHeavy,
    // 卖得比同类贵一截，或按类目正常价卖会倒贴（见下"高溢价"）：只是提醒
    premium,
    pricePremium:
      premiumRatio !== null ? {ratio: premiumRatio, refPrice: round(refPrice, 2), refLabel, whiteLabelHardLeft} : null,
  };
}
