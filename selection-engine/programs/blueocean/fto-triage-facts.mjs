// fto-triage-facts.mjs — FTO triage 事实归集（从 fto-triage.mjs 拆出，行为不变）
// 方法：skills/amazon-ip-review/SKILL.md（本地红线）+ references/method.md
//       + references/upstream/.../fto-triage/SKILL.md + clearance/SKILL.md。
// 只读候选已取证据，不额外调用接口、不花积分。
// 红线：这不是 FTO 法律意见，不写"不侵权/安全/已清权"；缺的证据写进缺口与待律师问题清单。
// 外观设计 D 专利不进实用专利 claim chart，另按整体视觉比对照列。
import {
  bjDate,
  collectDesignFacts,
  collectKeywordFacts,
  collectOwnBrandFacts,
  collectSearchMeta,
  numOrNull,
  s,
} from './fto-facts-collect.mjs';
import {
  buildFtoConclusion,
  imageGapLines,
  keywordDesignGapLines,
  keywordGapLines,
  statusConflictGapLines,
  structureBrandGapLines,
} from './fto-facts-gaps.mjs';

export {numOrNull, s} from './fto-facts-collect.mjs';

export const FTO_DISCLAIMER = Object.freeze({
  short: '非律师研究底稿 · 不是律师—客户保密文件 · 不要外发',
  long:
    '这不是自由实施（FTO）法律意见。正式 FTO 需要注册专利律师做全面检索、完整权利要求解释和逐项侵权分析。' +
    '本底稿只是第一遍 triage：即使本次 triage 没标出阻断项或缺口，也不等于产品可以自由实施。美国专利侵权是严格责任，' +
    '知道具体专利后仍继续，可能影响故意侵权与 35 U.S.C. §284 加重赔偿判断。',
});

/**
 * 从候选快照归集 FTO triage 事实（纯函数，不读写文件、不调接口）。
 * @param {object} candidate 蓝海候选（含 patentRelevanceReview / patentImage / ownBrands 等）
 * @param {{generatedAt?:string, ownBrands?:Array, artifacts?:object}} [opts]
 */
export function analyzeFtoFacts(candidate = {}, opts = {}) {
  const generatedAt = opts.generatedAt ?? new Date().toISOString();
  const asin = s(candidate.asin);
  const title = s(candidate.title);
  const brand = s(candidate.brand) || null;
  const market = s(candidate.market) || null;
  const price = numOrNull(candidate.price);
  const today = bjDate(generatedAt);
  const kw = collectKeywordFacts(candidate);
  const design = collectDesignFacts(candidate);
  const meta = collectSearchMeta(candidate, kw, design);
  const brandFacts = collectOwnBrandFacts(candidate, opts);
  const statusConflicts = Array.isArray(candidate.patentStatusConflicts)
    ? candidate.patentStatusConflicts.filter((x) => x && x.no)
    : [];
  const gaps = [
    ...keywordGapLines(candidate, kw, meta.keywordUsed),
    ...imageGapLines(candidate, design),
    ...structureBrandGapLines(candidate, brandFacts.ownBrandRows),
    ...statusConflictGapLines(statusConflicts),
    ...keywordDesignGapLines(candidate, design),
  ];
  const {red, level, summaryBits, reason} = buildFtoConclusion(candidate, kw, design, brandFacts, gaps);
  const {ai, aiApplied, judged, hitsTotal, relatedRows, autoClaimReviews, activeRelated, expiredRelated} = kw;
  const {unresolvedRelated, relatedCount, sameCount, unrelatedCount, strongPending, weakPending} = kw;
  const {keywordLevel} = kw;
  const {imgRaw, imgHitsNum, imgLevelStr, imageSearched, img, designUnsearchedReason, designHits} = design;
  const {designVerified, designBlocking, designFailures, designLevel, blockingRows, visionRows} = design;
  const {invalidVisionRows, reviewedBlocking, independentOk, blockingReviewed, visionA, visionB} = design;
  const {visionC, allFiguresReviewed, secondPass, unverifiedDesign} = design;
  const {keywordUsed, statusLooked, keywordDateRaw, designDateRaw, keywordDate, designDate} = meta;
  const {ownBrands, ownBrandRows, brandChecked, brandConflict} = brandFacts;
  return {
    generatedAt,
    asin,
    title,
    brand,
    market,
    price,
    today,
    ai,
    aiApplied,
    judged,
    hitsTotal,
    relatedRows,
    autoClaimReviews,
    activeRelated,
    expiredRelated,
    unresolvedRelated,
    relatedCount,
    sameCount,
    unrelatedCount,
    strongPending,
    weakPending,
    keywordLevel,
    imgRaw,
    imgHitsNum,
    imgLevelStr,
    imageSearched,
    img,
    designUnsearchedReason,
    designHits,
    designVerified,
    designBlocking,
    designFailures,
    designLevel,
    blockingRows,
    visionRows,
    invalidVisionRows,
    reviewedBlocking,
    independentOk,
    blockingReviewed,
    visionA,
    visionB,
    visionC,
    allFiguresReviewed,
    secondPass,
    unverifiedDesign,
    keywordUsed,
    statusLooked,
    keywordDateRaw,
    designDateRaw,
    keywordDate,
    designDate,
    ownBrands,
    ownBrandRows,
    brandChecked,
    brandConflict,
    gaps,
    statusConflicts,
    red,
    level,
    summaryBits,
    reason,
  };
}
