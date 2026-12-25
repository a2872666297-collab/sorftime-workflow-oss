// keyword-patent-utility-branch.mjs — 强相关在权发明/实用新型：读权利要求 → 自动第二遍 → 淘汰/通过/记缺口
// 2026-12-22 从 run-keyword-patent.mjs 拆出；同时接 --ip-depth：
//   · 读几件权利要求由 depth.blueoceanClaimsTop 决定（quick 2 / standard 2 = 接线前 / deep 10 / max 全部）；
//   · deep/max 把该专利的**全部独立权利要求**合并送自动第二遍；quick/standard 仍看权利要求 1。
//   · 权利要求 PDF 解析免费，只有 patent_request 的状态核验计费。
import {attachUtilityAutoReviews, effectiveUtilityVerdict} from './utility-claim-review.mjs';
import {claimsForReview, composeClaimText} from './claims.mjs';

export async function handleStrongUtilityBlocking(input) {
  const {p, risk, depth, utilityReview} = input;
  const {funnel, log, claimsFromPdf, evidenceDir} = input;
  const {splitClaims, featureOverlap, recordEvidence, stats} = input;
  const {runUtilityReview, isBudgetStop, workflowStatusOf} = input;
  const utilHits = (risk.lookedUp ?? [])
    .filter((x) => x?.patentType === 'utility' && x?.status === 'blocking' && x?.pdfUrl)
    .slice(0, Math.max(1, Math.trunc(Number(depth.blueoceanClaimsTop ?? depth.top) || 1)));
  const claimRows = [];
  for (const h of utilHits) {
    try {
      const pubNo = h.no ?? h.publicationNo ?? null;
      const r = await claimsFromPdf({pdfUrl: h.pdfUrl, outDir: evidenceDir(p.asin), asin: p.asin, no: pubNo});
      if (!r.ok) {
        claimRows.push({no: pubNo, claimsAnalyzed: false, reason: r.reason});
        continue;
      }
      const allClaims = splitClaims(r.text);
      // 2026-12-22 深度：quick/standard 仍只看权利要求 1；deep/max 把该专利的全部独立权利要求
      // 合并成一段 claimText 送自动第二遍（任务提示词按"多项独立权利要求"口径改）。
      const allIndependent = depth.independentClaims === true;
      const {forReview, overlapClaims, independentCount} = claimsForReview(allClaims, {allIndependent});
      const productWords = String(p.title ?? '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4);
      // 词面重合：quick/standard 仍是旧口径（前 4 项）；deep/max 看送审的独立权利要求。
      const overlaps = overlapClaims.map((c) => featureOverlap({claim: c, productFeatures: productWords}));
      const maxOverlap = Math.max(0, ...overlaps.map((o) => o.overlap ?? 0));
      let claimText = null;
      let claimsReviewed = forReview.length;
      let claimsTruncated = false;
      let claimsOmitted = 0;
      if (forReview.length) {
        if (allIndependent) {
          // 全部独立权利要求合并送审；超 12000 字符时显式截断并报告漏了几项（不静默）。
          const composed = composeClaimText(forReview, 12000);
          claimText = composed.text || null;
          claimsReviewed = composed.included;
          claimsTruncated = composed.truncated;
          claimsOmitted = composed.omitted;
          if (claimsTruncated)
            log(
              `   ⚠ ${p.asin} ${pubNo} 独立权利要求太长：送审 ${claimsReviewed}/${forReview.length} 项（漏 ${claimsOmitted} 项）`,
            );
        } else {
          // 旧行为：只看权利要求 1，原文最多 4500 字（一直如此，不属于"全部独立权利要求"档）。
          claimText = String(forReview[0]).slice(0, 4500);
        }
      }
      claimRows.push({
        no: pubNo,
        claimsAnalyzed: true,
        claimCount: allClaims.length,
        claimsReviewed,
        independentCount,
        claimsMode: allIndependent ? 'all_independent' : 'claim_1',
        claimsTruncated,
        claimsOmitted,
        maxOverlap,
        claimText,
        textPath: r.textPath,
        cached: r.cached,
      });
      try {
        recordEvidence({
          asin: p.asin,
          tool: 'claims_pdf',
          args: {no: pubNo, pdfUrl: h.pdfUrl},
          response: {claimCount: allClaims.length, claimsReviewed, claimsTruncated, maxOverlap},
          cost: 0,
          runId: stats().runId,
          note: 'claims from pdf (free)',
        });
      } catch {
        /* 留痕失败不拦判定 */
      }
    } catch (e) {
      claimRows.push({no: h.no ?? null, claimsAnalyzed: false, reason: String(e?.message ?? e).slice(0, 80)});
    }
  }
  p.patentUtilityClaims = claimRows;
  const analyzed = claimRows.filter((r) => r.claimsAnalyzed).length;
  // 2026-12-22 二次复评：权利要求原文太长被显式截断时，未送审的那部分根本没核过——
  // 不能因为"送进去的那部分返回无对应特征"就 cleared。按未核完处理（pending），转 graded 缺口。
  const truncatedClaims = claimRows.filter((r) => r.claimsTruncated === true);
  await attachUtilityAutoReviews({candidate: p, claimRows, runUtilityReview, isBudgetStop});
  const anyOverlap = claimRows.some((r) => Number(r.maxOverlap) > 0);
  const overlapCount = claimRows.filter((r) => Number(r.maxOverlap) > 0).length;
  p.patentUtilityPending = analyzed < Number(risk.strongBlockingUtility ?? 0) || truncatedClaims.length > 0;
  const allAnalyzed = analyzed > 0 && !p.patentUtilityPending;
  const utilAll = (risk.lookedUp ?? []).filter((x) => x?.patentType === 'utility' && x?.status === 'blocking');
  const autoByNo = new Map(claimRows.filter((r) => r.autoReview).map((r) => [String(r.no), r.autoReview]));
  const reviewOf = (h) => utilityReview?.[h.no] ?? autoByNo.get(String(h.no)) ?? null;
  const verdictOf = (h) => effectiveUtilityVerdict(reviewOf(h));
  const reviewedOk =
    allAnalyzed &&
    !truncatedClaims.length &&
    utilAll.length > 0 &&
    utilAll.every((h) => verdictOf(h) === 'no_corresponding_features');
  const reviewedStrong = utilAll.some((h) => verdictOf(h) === 'strong');
  p.evidenceStatus = allAnalyzed ? 'complete' : 'partial';
  p.aiReviewStatus = reviewedOk && allAnalyzed ? 'low_risk' : 'uncertain';
  p.workflowStatus = workflowStatusOf({
    commercial: p.commercialStatus ?? 'unknown',
    evidence: p.evidenceStatus,
    ai: p.aiReviewStatus,
  });
  const autoReviewed = claimRows.filter((r) => r.autoReview).map((r) => r.autoReview);
  const autoNote = autoReviewed.length
    ? `；自动第二遍：${autoReviewed.map((r) => `${r.verdict}(${r.confidence})`).join('/')}`
    : '';
  log(
    `   发明专利 ${p.asin}：抽到权利要求 ${analyzed}/${claimRows.length} 件${anyOverlap ? '，有词面重合' : '，无词面重合'}${reviewedOk ? '；复核：无对应技术特征' : ''}${autoNote}`,
  );
  if (p.aiReviewStatus === 'low_risk') {
    p.patentConfirmedBlocking = false;
    p.patentStatus = 'cleared';
    p.patentKeywordLevel = 'low';
    if (p.patentRisk) p.patentRisk.level = 'low';
    return {status: 'pass', stage: 'keyword'};
  }
  if (reviewedStrong) {
    funnel.keywordBlocked += 1;
    p.patentConfirmedBlocking = true;
    p.patentStatus = 'paused';
    return {
      status: 'rejected',
      stage: 'keyword',
      reason: `命中 ${risk.strongBlockingUtility} 件强相关在权发明/实用新型，独立复核认为有对应技术特征，自动淘汰`,
      reasonCodes: ['PATENT_CONFIRMED_BLOCKING'],
    };
  }
  p.patentConfirmedBlocking = false;
  p.patentStatus = 'graded';
  const detail = !allAnalyzed
    ? analyzed === 0
      ? `权利要求没抽出来${claimRows[0]?.reason ? `（${claimRows[0].reason}）` : ''}`
      : `权利要求只抽到 ${analyzed}/${risk.strongBlockingUtility} 件${anyOverlap ? '、已抽到的有词面重合' : ''}`
    : anyOverlap
      ? `已抽看权利要求 ${analyzed}/${risk.strongBlockingUtility} 件，其中 ${overlapCount} 件有词面重合`
      : `已抽看权利要求 ${analyzed}/${risk.strongBlockingUtility} 件，没有词面重合`;
  const autoWeak = autoReviewed.length
    ? `；自动第二遍：${autoReviewed.map((r) => `${r.verdict}（置信度 ${r.confidence}，${r.reason}）`).join('；')}`
    : p.patentUtilityAutoReviewError
      ? `；自动复核没跑成：${p.patentUtilityAutoReviewError}`
      : '';
  const truncatedNote = truncatedClaims.length
    ? `；权利要求原文太长：${truncatedClaims
        .map(
          (r) =>
            `${r.no} 只送审了 ${r.claimsReviewed ?? '?'}/${(r.claimsReviewed ?? 0) + (r.claimsOmitted ?? 0)} 项独立权利要求`,
        )
        .join('；')}，未送审的部分没核过`
    : '';
  return {
    status: 'manual',
    stage: 'keyword',
    reason: `命中 ${risk.strongBlockingUtility} 件强相关在权发明/实用新型，${detail}${autoWeak}${truncatedNote}；${
      autoReviewed.length ? '自动复核仍不能确定是否对应' : '缺自动复核确认对应特征'
    }，不直接淘汰，记证据缺口继续`,
    reasonCodes: truncatedClaims.length ? ['PATENT_UTILITY_CLAIMS_TRUNCATED'] : ['PATENT_UTILITY_REVIEW_REQUIRED'],
  };
}
