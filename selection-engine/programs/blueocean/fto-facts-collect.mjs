// fto-facts-collect.mjs — FTO triage 基础工具与关键词/外观/检索元数据/自有品牌事实收集（从 fto-triage-facts.mjs 拆出，行为不变）
import {PATENT_UTILITY_AUTO_MIN_CONFIDENCE} from '../../local/tasks.patent-utility.mjs';
import {ftoVisionRows} from './fto-vision-rows.mjs';

export const s = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
export const numOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
export const validConfidence = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0.6;
  if (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim())) {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0.6;
  }
  return false;
};
/** ISO 时间 → 北京时间日期（YYYY-MM-DD）；避免 UTC 凌晨把日期退到前一天 */
export const bjDate = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso ?? '').slice(0, 10);
  return new Date(d.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
};

export function collectKeywordFacts(candidate) {
  // ── 关键词 / 实用专利 ──
  const ai =
    candidate.patentRelevanceReview && typeof candidate.patentRelevanceReview === 'object'
      ? candidate.patentRelevanceReview
      : null;
  const aiApplied = ai?.applied === true;
  const judged = numOrNull(ai?.judged) ?? numOrNull(candidate.patentHits) ?? 0;
  const hitsTotal = numOrNull(candidate.patentHits) ?? (judged || null);
  const lookedUpByNo = new Map(
    (Array.isArray(candidate.patentRisk?.lookedUp) ? candidate.patentRisk.lookedUp : [])
      .filter((x) => x?.no)
      .map((x) => [s(x.no), x]),
  );
  const relatedRows = (
    Array.isArray(ai?.rows) ? ai.rows : Array.isArray(candidate.patentWeakSamples) ? candidate.patentWeakSamples : []
  )
    .map((r) => ({
      no: s(r?.no),
      title: s(r?.title),
      verdict: s(r?.verdict) || 'related',
      status: s(lookedUpByNo.get(s(r?.no))?.status) || s(r?.status) || 'unverified',
      reason: s(r?.reason),
    }))
    .filter((r) => r.no || r.title);
  const isActive = (r) => /blocking|active|pending|in-force|在权|审中/i.test(r.status);
  const isExpired = (r) => /expired|过期|失效/i.test(r.status);
  // FTO 底稿比选品等级更保守：自动第二遍暂判“无对应特征”也仍保留真实在权命中给律师看，不能抹掉。
  const autoClaimReviews = (Array.isArray(candidate.patentUtilityClaims) ? candidate.patentUtilityClaims : [])
    .filter(
      (r) =>
        r?.autoReview?.verdict === 'no_corresponding_features' &&
        Number(r.autoReview.confidence) >= PATENT_UTILITY_AUTO_MIN_CONFIDENCE &&
        Array.isArray(r.autoReview.missingFeatures) &&
        r.autoReview.missingFeatures.length > 0,
    )
    .map((r) => ({
      no: s(r.no),
      confidence: Number(r.autoReview.confidence),
      reason: s(r.autoReview.reason),
      missingFeatures: r.autoReview.missingFeatures,
    }));
  const activeRelated = relatedRows.filter(isActive);
  const expiredRelated = relatedRows.filter((r) => !isActive(r) && isExpired(r));
  const unresolvedRelated = relatedRows.filter((r) => !isActive(r) && !isExpired(r));
  const relatedCount = aiApplied ? (numOrNull(ai?.related) ?? relatedRows.length) : relatedRows.length;
  const sameCount = aiApplied ? (numOrNull(ai?.same) ?? 0) : 0;
  const unrelatedCount = aiApplied ? (numOrNull(ai?.unrelated) ?? 0) : 0;
  const strongPending = numOrNull(candidate.patentStrongPending) ?? 0;
  const weakPending = Math.max(0, unresolvedRelated.length - strongPending);
  const keywordLevel = s(candidate.patentKeywordLevel) || null;
  return {
    keywordLevel,
    weakPending,
    strongPending,
    unrelatedCount,
    sameCount,
    relatedCount,
    unresolvedRelated,
    expiredRelated,
    activeRelated,
    autoClaimReviews,
    relatedRows,
    hitsTotal,
    judged,
    aiApplied,
    ai,
  };
}

export function collectDesignFacts(candidate) {
  // ── 外观设计专利 ──
  const imgRaw = candidate.patentImage && typeof candidate.patentImage === 'object' ? candidate.patentImage : null;
  const imgHitsNum = numOrNull(imgRaw?.hits);
  const imgLevelStr = s(imgRaw?.level) || null;
  // 真做过图搜的证据：有命中数、checkedAt、核状态/在权字段，或 level 是 low/medium/high；
  // 只有 level:'unknown'+reason 的占位对象（无主图/图搜失败/额度到线）不算做过图搜。
  const imageSearched = Boolean(
    imgRaw &&
    (imgHitsNum !== null ||
      imgRaw.checkedAt ||
      numOrNull(imgRaw.verified) !== null ||
      numOrNull(imgRaw.blocking) !== null ||
      ['low', 'medium', 'high'].includes(imgLevelStr)),
  );
  const img = imageSearched ? imgRaw : null;
  const designUnsearchedReason = !imageSearched && imgRaw ? s(imgRaw.reason) || null : null;
  const designHits = numOrNull(img?.hits);
  const designVerified = numOrNull(img?.verified);
  const designBlocking = numOrNull(img?.blocking);
  const designFailures = numOrNull(img?.failures) ?? 0;
  const designLevel = s(img?.level) || null;
  const blockingRows = (
    Array.isArray(img?.allBlocking) ? img.allBlocking : Array.isArray(img?.blockingHits) ? img.blockingHits : []
  )
    .map((h) => ({
      no: s(h?.no ?? h?.publicationNo),
      title: s(h?.title),
      date: s(h?.date ?? h?.publicationDate),
      similarity: numOrNull(h?.similarity),
      status: s(h?.status) || null,
    }))
    .filter((h) => h.no);
  // 2026-12-22 三次复评：旧 SORFTIME_VISION_* 的行在 patentImage.vision（level 字段），FTO 以前只读
  // visionReview 会当没看过图。两处都读、同号先用 visionReview；归一/去重拆到 fto-vision-rows.mjs。
  const visionRows = ftoVisionRows(img);
  const invalidVisionRows = visionRows.filter(
    (v) => ['A', 'B', 'C'].includes(v.verdict) && !validConfidence(v.confidence),
  );
  const reviewedBlocking = blockingRows.filter((h) =>
    visionRows.some((v) => v.no === h.no && ['A', 'B', 'C'].includes(v.verdict) && validConfidence(v.confidence)),
  );
  const independentOk = img?.independentReview === true && invalidVisionRows.length === 0;
  const blockingReviewed = independentOk
    ? Math.max(reviewedBlocking.length, designBlocking ?? blockingRows.length)
    : reviewedBlocking.length;
  const visionA = visionRows.filter((v) => v.verdict === 'A' && validConfidence(v.confidence));
  const visionB = visionRows.filter((v) => v.verdict === 'B' && validConfidence(v.confidence));
  const visionC = reviewedBlocking.filter((h) => visionRows.some((v) => v.no === h.no && v.verdict === 'C'));
  const allFiguresReviewed = img?.allFiguresReviewed === true;
  const secondPass = img?.secondPassIndependent === true;
  const unverifiedDesign =
    designHits !== null && designVerified !== null ? Math.max(0, designHits - designVerified) : null;
  return {
    unverifiedDesign,
    secondPass,
    allFiguresReviewed,
    visionC,
    visionB,
    visionA,
    blockingReviewed,
    independentOk,
    reviewedBlocking,
    invalidVisionRows,
    visionRows,
    blockingRows,
    designLevel,
    designFailures,
    designBlocking,
    designVerified,
    designHits,
    designUnsearchedReason,
    img,
    imageSearched,
    imgLevelStr,
    imgHitsNum,
    imgRaw,
  };
}

export function collectSearchMeta(candidate, kw, design) {
  const {ai, aiApplied, expiredRelated, relatedRows} = kw;
  const {designVerified, img} = design;
  // 检索工具/日期按实际落盘证据说，没查就写没查（不用生成日顶检索日）；
  // 不把裸 patentKeyword / patentStatus 当"查过"的证据（这两个在没查的分支也会被写入）。
  const keywordUsed = Boolean(
    aiApplied ||
    (numOrNull(ai?.judged) ?? 0) > 0 ||
    numOrNull(candidate.patentHits) !== null ||
    candidate.patentKeywordCheckedAt ||
    (candidate.patentRisk && numOrNull(candidate.patentRisk.hits) !== null) ||
    ['low', 'medium', 'high'].includes(s(candidate.patentKeywordLevel)),
  );
  const statusLooked =
    expiredRelated.length > 0 ||
    relatedRows.some((r) => r.status && r.status !== 'unverified') ||
    (designVerified ?? 0) > 0;
  const keywordDateRaw = candidate.patentRelevanceReview?.at ?? candidate.patentKeywordCheckedAt ?? null;
  const designDateRaw = img?.checkedAt ?? candidate.patentImageCheckedAt ?? null;
  const keywordDate = keywordDateRaw ? bjDate(keywordDateRaw) : keywordUsed ? '日期未记录' : null;
  const designDate = designDateRaw ? bjDate(designDateRaw) : img ? '日期未记录' : null;
  return {keywordUsed, statusLooked, keywordDateRaw, designDateRaw, keywordDate, designDate};
}

export function collectOwnBrandFacts(candidate, opts) {
  // ── 自有品牌商标 ──
  const ownBrands = Array.isArray(opts.ownBrands)
    ? opts.ownBrands
    : Array.isArray(candidate.ownBrands)
      ? candidate.ownBrands
      : [];
  const ownBrandRows = ownBrands.map((b) => {
    const note = s(b?.note) || s(b?.error) || null;
    return {
      brand: s(b?.brand) || null,
      ok: b?.ok === true,
      liveCount: numOrNull(b?.liveCount),
      exactLive: (Array.isArray(b?.exactLive) ? b.exactLive : [])
        .map((x) => s(x?.wordmark || x?.serial || ''))
        .filter(Boolean),
      note,
      conflict: Boolean(note && /同名|竞品/.test(note)),
    };
  });
  const brandChecked = ownBrandRows.some((b) => b.ok);
  const brandConflict = ownBrandRows.some((b) => b.ok && b.exactLive.length > 0);
  return {ownBrands, ownBrandRows, brandChecked, brandConflict};
}
