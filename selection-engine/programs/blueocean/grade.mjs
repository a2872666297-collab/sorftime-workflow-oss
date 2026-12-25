// grade.mjs — 合格候选的 A/B/C/D 等级（2026-12-18 用户定调）
//
// 2026-12-21 用户确认的最终口径：A-D 是“要留意的事项数”，不是“没查清的证据缺口数”。
// 真缺口 + 警示结论各算 1 项（外观 B、弱相关在权、B 级报价、广告账 watch 各至多 1 项）；
// A=0、B=1、C=2、D=3+；外观 A（高度相似）或已确认强相关在权是高风险红牌，直接 D。
// 查实的结论（包括 B 级报价）不叫证据缺口，但仍影响最终等级。真缺口只进 `gaps`；结论进 `conclusions`。
import {canonicalStage, stageOfGapCode} from './stage-review.mjs';
import {normalizeAccountReminders} from './account.mjs';
import {
  collectAdBudgetGaps,
  collectImageCoverageGaps,
  collectImageRiskStatusGaps,
  collectKeywordPatentGaps,
  collectQuoteAccountGaps,
  collectUtilityClaimGaps,
} from './grade-gap-collect.mjs';

export const GRADE_LETTERS = Object.freeze(['A', 'B', 'C', 'D']);

const ACCOUNT_DERIVED_TEXT = Object.freeze({
  MARGIN_UNKNOWN: '毛利',
  NET_AFTER_AD_UNKNOWN: '扣广告后利润',
  FIRST_ORDER_CASH_UNKNOWN: '首单预算',
});
const ACCOUNT_MISSING_TEXT = Object.freeze({
  duty: '关税',
  freight: '头程',
  goods: '拿货价',
  unitPriceCny: '拿货价',
  weightKg: '重量',
  exchangeRate: '汇率',
});
const CONCLUSION_CODES = new Set([
  'QUOTE_B_GRADE',
  'PATENT_IMAGE_RISK',
  'PATENT_NO_RELEVANT_FOUND',
  'PATENT_UTILITY_AUTO_CLEARED',
  'AD_WATCH',
]);

/** 证据等级只数真缺口；结论另列。 */
const isConclusion = (g, weakHits = 0) =>
  CONCLUSION_CODES.has(g.code) ||
  (g.code === 'PATENT_WEAK' && !g.coverageLimited && !g.lookupFailed && !g.keywordUnknown && weakHits > 0);

/**
 * 同一个根因只扣一次等级。
 * 成本算不出时，毛利、扣广告后利润、首单预算会跟着算不出；这些全部保留为根因下面的连带项，
 * 不再各占一个缺口。缺汇率是独立原因，有它就不合并首单预算缺口。
 */
function collapseAccountCascade(gaps, candidate) {
  const cost = gaps.find((g) => g.code === 'COST_INCOMPLETE' && canonicalStage(g.stage) === 'account');
  if (!cost) return gaps;
  const absorbable = new Set(['MARGIN_UNKNOWN', 'NET_AFTER_AD_UNKNOWN']);
  const fx = candidate?.firstOrder?.fx;
  const fxKnown = fx?.ok === true && Number.isFinite(Number(fx?.rate)) && Number(fx.rate) > 0;
  if (fxKnown) absorbable.add('FIRST_ORDER_CASH_UNKNOWN');
  const absorbed = gaps.filter((g) => canonicalStage(g.stage) === 'account' && absorbable.has(g.code));
  if (!absorbed.length) return gaps;
  const missing = (Array.isArray(candidate?.account?.missing) ? candidate.account.missing : [])
    .map((x) => String(x ?? '').trim())
    .filter(Boolean);
  const missingLabel = missing.length ? `（缺${missing.map((x) => ACCOUNT_MISSING_TEXT[x] ?? x).join('、')}）` : '';
  cost.text = `成本算不全${missingLabel}；同一原因连带 ${absorbed
    .map((g) => ACCOUNT_DERIVED_TEXT[g.code] ?? g.code)
    .join('、')}也算不出，只扣 1 项，不重复扣`;
  cost.absorbedCodes = absorbed.map((g) => g.code);
  return gaps.filter((g) => !absorbed.includes(g));
}

/**
 * @param {object} c 蓝海候选（已有 account / adBill / patentStatus / patentImage / supplyStatus / adEstimate 等）
 * @returns {{letter:'A'|'B'|'C'|'D',label:string,estimated:boolean,gapCount:number,gaps:Array<{code:string,text:string}>}}
 */
export function gradeCandidate(c = {}) {
  const gaps = [];
  const add = (code, text, stage = null, extra = null) => {
    const where = canonicalStage(stage) ?? stageOfGapCode(code);
    const existing = gaps.find((g) => g.code === code && canonicalStage(g.stage) === where);
    if (existing) {
      if (!existing.stage && where) existing.stage = where;
      return;
    }
    gaps.push({code, text, ...(extra ?? {}), ...(where ? {stage: where} : {})});
  };
  const adLevel = c.adBill?.level ?? 'unknown';
  const adEstimateValue = Number(c.adEstimate?.adCostPerOrderUsd);
  const adEstimateOk =
    c.adEstimate?.estimated === true &&
    c.adEstimate?.adCostPerOrderUsd !== null &&
    c.adEstimate?.adCostPerOrderUsd !== undefined &&
    Number.isFinite(adEstimateValue) &&
    adEstimateValue > 0;
  // 完整广告账 unknown 且主词没给出正数估算：后面只记一条 AD_NOT_ESTIMABLE，
  // 不再把“扣广告后利润算不出”当第二个缺口重复扣（同一根因）。
  // addSoftGap(finalAcc) 会先把它写进 gradingGaps，所以早先的 gradingGaps 也要跳过。
  const adEstimateUnavailable = adLevel === 'unknown' && c.adEstimate != null && !adEstimateOk;
  // 2026-12-21 用户定调：缺证据不再转人工，也不一刀切淘汰；每一步留下的缺口都带进等级。
  for (const gap of Array.isArray(c.gradingGaps) ? c.gradingGaps : []) {
    if (!gap?.code) continue;
    // 这两项由下面按当前证据重算；旧快照里的文案（“写进证据缺口”）不能带回来。
    if (gap.code === 'QUOTE_B_GRADE' || gap.code === 'PATENT_IMAGE_RISK') continue;
    if (gap.code === 'NET_AFTER_AD_UNKNOWN' && adEstimateUnavailable) continue;
    add(String(gap.code), String(gap.text ?? gap.reason ?? gap.code), gap.stage);
  }

  collectQuoteAccountGaps(c, add, gaps, adEstimateUnavailable);
  collectAdBudgetGaps(c, add, gaps, {adEstimateOk, adEstimateUnavailable, adLevel});
  const weakHits = collectKeywordPatentGaps(c, add, gaps);
  const image = collectImageCoverageGaps(c, add);
  collectImageRiskStatusGaps(c, add, gaps, image);
  collectUtilityClaimGaps(c, add);

  // 2026-12-25 用户定调：1688 接口显示库存 0 不作为评级项，只作提醒（不计 gapCount/warningCount）
  const reminders = normalizeAccountReminders(c?.account?.reminders);
  const conclusions = gaps.filter((g) => isConclusion(g, weakHits));
  const unresolved = gaps.filter((g) => !isConclusion(g, weakHits));
  const collapsed = collapseAccountCascade(unresolved, c);
  const gapCount = collapsed.length;
  const rawGapCount = unresolved.length;
  const evidenceLetter = gapCount === 0 ? 'A' : gapCount === 1 ? 'B' : gapCount === 2 ? 'C' : 'D';
  const highRisk =
    conclusions.some((g) => g.riskLevel === 'high') ||
    c.patentConfirmedBlocking === true ||
    c.patentStatus === 'paused';
  const warnings = conclusions.filter(
    (g) =>
      g.riskLevel !== 'high' &&
      (g.code === 'QUOTE_B_GRADE' ||
        g.code === 'PATENT_WEAK' ||
        g.code === 'AD_WATCH' ||
        (g.code === 'PATENT_IMAGE_RISK' && g.riskLevel === 'medium')),
  );
  const warningCount = warnings.length;
  const totalFlags = gapCount + warningCount;
  const letter = highRisk ? 'D' : totalFlags === 0 ? 'A' : totalFlags === 1 ? 'B' : totalFlags === 2 ? 'C' : 'D';
  const label = highRisk
    ? 'D级（高风险，不推荐）'
    : totalFlags === 0
      ? 'A级（证据齐全）'
      : `${letter}级（${totalFlags} 项要留意）`;
  return {
    letter,
    evidenceLetter,
    highRisk,
    label,
    estimated: gapCount > 0,
    gapCount,
    warningCount,
    totalFlags,
    ...(rawGapCount !== gapCount ? {rawGapCount} : {}),
    gaps: collapsed,
    conclusionCount: conclusions.length,
    conclusions,
    warnings,
    reminders,
  };
}
