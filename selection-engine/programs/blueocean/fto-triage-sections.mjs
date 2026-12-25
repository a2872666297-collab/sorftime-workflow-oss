// fto-triage-sections.mjs — FTO triage 结论组装（TRO 证据表/检索范围/律师问题/下一步/返回对象）
// （2026-12-18 从 fto-triage.mjs 拆出，行为不变）
import {FTO_DISCLAIMER, s} from './fto-triage-facts.mjs';
import {buildNextSteps, buildOpenQuestions, buildSearchScope, buildTroRows} from './fto-triage-section-parts.mjs';

export function buildFtoSections(candidate, opts, f) {
  const {generatedAt, asin, title, brand, market, price, aiApplied, judged, hitsTotal, relatedRows} = f;
  const {autoClaimReviews, activeRelated, expiredRelated, unresolvedRelated, relatedCount, sameCount} = f;
  const {unrelatedCount, strongPending, weakPending, keywordLevel, img, designUnsearchedReason, designHits} = f;
  const {designVerified, designBlocking, designFailures, designLevel, blockingRows, visionRows} = f;
  const {blockingReviewed, visionA, visionB, visionC, allFiguresReviewed, secondPass, unverifiedDesign} = f;
  const {ownBrandRows, brandChecked, gaps, red, level, reason} = f;

  const troRows = buildTroRows(candidate, f);
  const searchScope = buildSearchScope(candidate, f);
  const openQuestions = buildOpenQuestions(f);
  const nextSteps = buildNextSteps(f);
  const artifacts = opts.artifacts ?? {
    legalVerdict: candidate.patentRelevanceReview?.legalVerdictArtifact ?? null,
  };

  return {
    kind: 'fto-triage-first-pass',
    notLegalOpinion: true,
    generatedAt,
    asin,
    title,
    brand,
    market,
    price,
    disclaimer: FTO_DISCLAIMER,
    result: {level, reason, red, gapCount: gaps.length},
    subject: {
      product: `${title || '（未知商品）'}（ASIN ${asin || '—'}）｜${market ?? '类目未知'}｜${
        price !== null ? `售价 $${price}` : '售价未知'
      }`,
      technicalDetailReliedOn:
        '候选标题、类目、主图与已落盘的专利/视觉/商标证据；未拆实物、无材料检测、无供应商材质证明',
      jurisdictions: '美国站销售、许诺销售、进口（35 U.S.C. §271(a)）；制造地/其他法域未查',
      timing: candidate.ftoTiming ?? '选品/拿样阶段（尚未上架）',
    },
    searchScope,
    utility: {
      keyword: s(candidate.patentKeyword) || null,
      hitsTotal,
      judged,
      aiApplied,
      same: sameCount,
      related: relatedCount,
      unrelated: unrelatedCount,
      relatedRows,
      autoClaimReviews: autoClaimReviews ?? [],
      activeRelated,
      expiredRelated,
      unresolvedRelated,
      strongPending,
      weakPending,
      patentStatus: candidate.patentStatus ?? null,
      keywordLevel,
      claimCharts: [],
      claimChartNote: activeRelated.length
        ? autoClaimReviews?.length
          ? `自动第二遍已判 ${autoClaimReviews.length} 件在权发明无对应技术特征（confidence ${autoClaimReviews
              .map((x) => x.confidence)
              .join('/')}）；这不是律师意见，仍保留在权命中，需律师按完整权利要求逐特征确认。`
          : '存在相关在权命中，但本轮未取到完整权利要求/自动复核结论；需先取全文再按 fto-triage 逐特征填表。'
        : '没有在权实用/发明专利需要做 claim chart；相关命中若标记为已过期，仍需律师核同族/继续申请。',
    },
    design: {
      level: designLevel,
      hits: designHits,
      statusLookedUp: designVerified,
      unverifiedHits: unverifiedDesign,
      blocking: designBlocking,
      blockingRows,
      visionRows,
      reviewedBlocking: blockingReviewed,
      visionC: visionC.length,
      visionA: visionA.length,
      visionB: visionB.length,
      independentReview: img?.independentReview === true,
      independentReviewNote: '流程的 independentReview 标记来自同一遍视觉 confirmed，不等于第二遍独立确认',
      allFiguresReviewed,
      secondPassIndependent: secondPass,
      unsearchedReason: designUnsearchedReason,
      failures: designFailures,
      note: '外观设计专利（D 专利）不放进实用专利逐特征 claim chart，按整体视觉比对照列。',
    },
    trademark: {
      listingBrand: brand,
      listingBrandNote: '列表品牌是竞品品牌：只提醒不要复用其名称/logo/跟卖；不是产品风险。',
      ownBrands: ownBrandRows,
      ownBrandChecked: brandChecked,
      notClearance: '公开库初筛不是 clearance；图形、普通法、各州权利未查。',
    },
    troEvidence: troRows,
    gaps,
    openQuestions,
    nextSteps,
    willfulnessNote:
      '本 triage 已接触具体专利（例如上表的过期/在权命中）。知道这些专利后未做进一步律师审查仍继续上架，可能影响故意侵权认定与 35 U.S.C. §284 加重赔偿；后续路径应由专利律师记录，商业决定不能只靠这份 triage。',
    artifacts,
    files: {md: `fto-triage/${asin}.md`, json: `fto-triage/${asin}.json`},
  };
}
