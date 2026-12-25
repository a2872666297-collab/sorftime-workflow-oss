// run-pipeline-stage.mjs — 蓝海：批次候选收尾（探索抽查并入、合格名单排序、参考物排序、候选快照）
// （2026-12-18 从 blueocean.mjs 拆出；行为不变）
import {analyzeDemand} from './demand-analysis.mjs';
import {analyzeEntryPath} from './entry-path.mjs';
import {mod} from './run-paths.mjs';
import {compareSoftGateHits} from './entry-policy.mjs';
import {sortByReferenceScore} from '../../analyzers/reference-score.mjs';
import {stage34ScoreLines} from './stage34-config.mjs';
import {emptyRankingStatus} from './local-rank.mjs';

export async function finishPipelineStage(ctx, pipeline, poolSizeTotal) {
  const {
    EXPLORE_SLOTS,
    EXPLORE_RATIO,
    EXPLORE_MAX,
    SEED_TAG,
    EXPLORE_FRAME,
    EXPLORE_SELECTED,
    stats,
    actualCredits,
    runBatches,
    PATENT_BATCH,
    CREDIT_BUDGET,
    assertQualifiedCandidate,
    assertOnlyReordered,
    verifyCandidate,
    PROFILE,
    EARLY_PENDING,
    log,
  } = ctx;
  const explorationCandidates = ctx.explorationCandidates;
  const primaryQualified = pipeline.qualified.length;
  const exploration = {
    enabled: EXPLORE_SLOTS > 0,
    ratio: EXPLORE_RATIO,
    max: EXPLORE_MAX,
    slots: EXPLORE_SLOTS,
    seed: SEED_TAG,
    frame: EXPLORE_FRAME,
    sampled: EXPLORE_SELECTED,
    attempted: 0,
    decisions: null,
    primaryQualified,
    qualified: 0,
    calls: 0,
    credits: 0,
    stop: null,
  };
  if (explorationCandidates.length) {
    const callsBefore = stats().calls;
    const creditsBefore = actualCredits();
    const exp = await runBatches({
      queue: explorationCandidates,
      want: explorationCandidates.length,
      batchSize: PATENT_BATCH,
      verify: verifyCandidate,
      state: {credits: () => actualCredits(), callsLeft: () => stats().remaining, budget: CREDIT_BUDGET},
      stopLoss: {maxAccountFailures: 0},
      evaluateAll: true,
      log,
    });
    Object.assign(exploration, {
      attempted: exp.batches.reduce((n, b) => n + (b.outcomes?.length ?? 0), 0),
      decisions: exp.decisions,
      qualified: exp.qualified.length,
      calls: stats().calls - callsBefore,
      credits: actualCredits() - creditsBefore,
      stop: exp.stop,
    });
    for (const key of ['qualified', 'pending', 'paused', 'manual', 'rejected', 'unchecked']) {
      pipeline[key].push(...(exp[key] ?? []));
    }
    for (const b of exp.batches) {
      b.exploration = true;
      b.index = pipeline.batches.length + 1;
      pipeline.batches.push(b);
    }
    pipeline.decisions = {
      passed: pipeline.qualified.length,
      pending: pipeline.pending.length,
      rejected: pipeline.rejected.length,
      undecided: pipeline.unchecked.length,
    };
    log(
      `   探索抽查：抽样框 ${EXPLORE_FRAME.length} 个，抽中 ${EXPLORE_SELECTED.length} 个，核查 ${exploration.attempted} 个，通过 ${exploration.qualified} 个，花费 ${exploration.credits} 积分`,
    );
  }
  let picks = pipeline.qualified;
  for (const p of picks) assertQualifiedCandidate(p);
  // 同款和单品走势已经在入口硬门查过，这里只基于已有字段刷新需求汇总，
  // 不再重复调用 product_search_from_name / product.trend；重复查会多花积分，还会把已过闸的品改回软警告。
  for (const p of picks) p.demand = analyzeDemand(p);
  // cleared 优先、cleared_with_notes 排后（2026-12-11 用户定调：弱相关提示的产品不能和正式候选同级）
  picks.sort(
    (a, b) => (a.patentStatus === 'cleared_with_notes' ? 1 : 0) - (b.patentStatus === 'cleared_with_notes' ? 1 : 0),
  );
  // 硬门都过完后，参考物先后交给本地模型；它只排序和写一句理由，不改数字、不删候选。
  let referenceRanking = emptyRankingStatus();
  if (picks.length > 1) {
    const {rankBlueoceanReferences} = await import(mod('selection-engine/programs/blueocean/reference-rank.mjs'));
    const beforeReferenceRank = picks.slice();
    const ranked = await rankBlueoceanReferences(picks, {
      sortFallback: (chunk) =>
        sortByReferenceScore(chunk, {
          salesMin: ctx.P_SALES_MIN ?? ctx.POLICY?.salesMin ?? 100,
          lines: stage34ScoreLines(ctx),
          guardCompare: compareSoftGateHits,
        }),
    });
    assertOnlyReordered(beforeReferenceRank, ranked.order);
    picks = ranked.order;
    // 缺证据的 cleared_with_notes 仍排在有完整证据的 cleared 后面（本地模型不覆写这个风险顺序）。
    picks.sort(
      (a, b) => (a.patentStatus === 'cleared_with_notes' ? 1 : 0) - (b.patentStatus === 'cleared_with_notes' ? 1 : 0),
    );
    for (const [i, p] of picks.entries()) {
      p.referenceRank = i + 1;
      p.rankingReason = ranked.notes.get(String(p.asin)) ?? null;
    }
    referenceRanking = {...ranked.stats, notes: Object.fromEntries(ranked.notes)};
    log(
      ranked.stats.ok
        ? `   本地模型 ${ranked.stats.model ?? 'qwen4'} 排了 ${picks.length} 个参考物（${referenceRanking.calls} 次）`
        : `   本地模型排序没跑成：${String(ranked.stats.errors?.[0] ?? '未知原因').slice(0, 120)}；按统一程序参考分兜底排序`,
    );
  } else {
    for (const [i, p] of picks.entries()) {
      p.referenceRank = i + 1;
      p.rankingReason = null;
    }
  }
  // 2026-12-19 复核补：参考排序（模型成功/失败/只有单个候选）之后都按“cleared 优先 + 软门槛命中少在前”
  // 做一次稳定排序，保证软门槛命中一定有确定性降权，不依赖可选模型。
  picks = [...picks].sort(
    (a, b) =>
      (a.patentStatus === 'cleared_with_notes' ? 1 : 0) - (b.patentStatus === 'cleared_with_notes' ? 1 : 0) ||
      compareSoftGateHits(a, b),
  );
  for (const [i, p] of picks.entries()) p.referenceRank = i + 1;
  for (const p of picks) p.entryPath = analyzeEntryPath({profile: PROFILE, candidate: p});
  // PR-A：所有批次候选（含 manual/paused/unchecked）的完整数据落盘，续接/复核不再重跑接口
  const candidateData = [
    ...pipeline.qualified,
    ...pipeline.paused,
    ...pipeline.manual,
    ...pipeline.unchecked,
    ...pipeline.rejected,
  ].map((c) => ({
    asin: c.asin,
    title: c.title,
    brand: c.brand ?? null,
    market: c.market,
    direction: c.direction ?? null,
    price: c.price,
    costPct: c.costPct ?? null,
    adSharePct: c.adSharePct ?? null,
    econPrecheck: c.econPrecheck ?? null,
    // 月销来源（2026-12-17）：多子体候选的 sales 是代表子体最高月销，salesChild 记来源，下游复核可追溯
    sales: c.sales ?? null,
    salesFrom: c.salesFrom ?? null,
    salesChild: c.salesChild ?? null,
    weightSource: c.weightSource ?? null,
    // 2026-12-22 评审：候选快照要能重建报告里的评论/评分/上架月数与类目信号，续跑也不再靠"缺"。
    reviews: c.reviews ?? null,
    star: c.star ?? null,
    ageMonths: c.ageMonths ?? null,
    onlineDate: c.onlineDate ?? null,
    marketSignals: c.marketSignals ?? null,
    marketRisks: Array.isArray(c.marketRisks) ? c.marketRisks : null,
    freshFace: c.freshFace ?? null,
    weightKg: c.weightKg ?? null,
    dimsCm: c.dimsCm ?? null,
    dimWeightKg: c.dimWeightKg ?? null,
    chargeableWeightKg: c.chargeableWeightKg ?? null,
    bulkyLight: c.bulkyLight ?? null,
    productFacts: c.productFacts ?? null,
    adShareSource: c.adShareSource ?? null,
    mainKeywordShare: c.mainKeywordShare ?? null,
    inheritedFrom: c.inheritedFrom ?? null,
    image: c.image ?? null,
    patentKeyword: c.patentKeyword ?? null,
    patentKeywordFallback: c.patentKeywordFallback ?? null,
    // 2026-12-22 深度接线：档位、每轮检索记录、状态矛盾复核结果（续跑/FTO 底稿都要用）
    patentIpDepth: c.patentIpDepth ?? null,
    patentSearchLog: Array.isArray(c.patentSearchLog) ? c.patentSearchLog : null,
    patentSearchExpansion: c.patentSearchExpansion ?? null,
    patentKeywordDesigns: Array.isArray(c.patentKeywordDesigns) ? c.patentKeywordDesigns : null,
    patentKeywordDesignsTotal: c.patentKeywordDesignsTotal ?? null,
    patentStatusConflicts: Array.isArray(c.patentStatusConflicts) ? c.patentStatusConflicts : null,
    patentStatusConflictError: c.patentStatusConflictError ?? null,
    patentKeywordBlocked: Boolean(c.patentKeywordBlocked),
    patentConfirmedBlocking: c.patentConfirmedBlocking === true,
    patentNoHits: Boolean(c.patentNoHits),
    patentWeakHits: c.patentWeakHits ?? 0,
    patentWeakPending: c.patentWeakPending ?? 0,
    patentStrongPending: c.patentStrongPending ?? 0,
    patentRelevanceReview: c.patentRelevanceReview ?? null,
    patentKeywordCheckedAt: c.patentKeywordCheckedAt ?? null,
    patentHits: c.patentHits ?? null,
    patentRisk: c.patentRisk ?? null,
    patentWeakSamples: Array.isArray(c.patentWeakSamples) ? c.patentWeakSamples : [],
    patentUtilityPending: Boolean(c.patentUtilityPending),
    patentDeepReview: c.patentDeepReview ?? null,
    patentStatus: c.patentStatus ?? null,
    patentKeywordLevel: c.patentKeywordLevel ?? null,
    patentNoRelevant: c.patentNoRelevant === true,
    patentKeywordNote: c.patentKeywordNote ?? null,
    patentDesignLevels: c.patentDesignLevels ?? null,
    supplyStatus: c.supplyStatus ?? null,
    commercialStatus: c.commercialStatus ?? null,
    economicsStatus: c.economicsStatus ?? null,
    gradingGaps: Array.isArray(c.gradingGaps) ? c.gradingGaps : [],
    patentUtilityClaims: Array.isArray(c.patentUtilityClaims) ? c.patentUtilityClaims : null,
    evidenceStatus: c.evidenceStatus ?? null,
    aiReviewStatus: c.aiReviewStatus ?? null,
    workflowStatus: c.workflowStatus ?? null,
    patentImage: c.patentImage ?? null,
    queueStatus: c.queueStatus ?? null,
    queueStage: c.queueStage ?? null,
    queueReason: c.queueReason ?? null,
    adValidation: c.adValidation ?? null,
    decisionStatus: c.decisionStatus ?? null,
    flowStatus: c.flowStatus ?? null,
    reasonCodes: Array.isArray(c.reasonCodes) ? c.reasonCodes : [],
    exploration: c.exploration ?? null,
    originalRank: c.originalRank ?? null,
    economics: c.economics ?? null,
    account: c.account ?? null,
    firstOrder: c.firstOrder ?? null,
    commercialBudget: c.commercialBudget ?? null,
    capital: c.capital ?? null,
    adBill: c.adBill ?? null,
    adEstimate: c.adEstimate ?? null,
    grade: c.grade ?? null,
    stageReviews: Array.isArray(c.stageReviews) ? c.stageReviews : [],
    demand: c.demand ?? null,
    entryPath: c.entryPath ?? null,
    softWarnings: c.softWarnings ?? [],
    marketNodeId: c.marketNodeId ?? null,
    competition: c.competition ?? null,
    referenceScore: c.referenceScore ?? null,
    voicePack: c.voicePack ?? null,
    referenceRank: c.referenceRank ?? null,
    rankingReason: c.rankingReason ?? null,
    ftoTriage: c.ftoTriage ?? null,
  }));
  candidateData.push(...EARLY_PENDING);
  log(
    `   批次：${pipeline.batches.length} 批｜合格 ${pipeline.qualified.length}｜暂停 ${pipeline.paused.length}｜待人工 ${pipeline.manual.length}｜被拒 ${pipeline.rejected.length}｜没轮到 ${pipeline.unchecked.length}｜入口待核 ${EARLY_PENDING.length}｜停因：${pipeline.stop}`,
  );
  return {picks, exploration, primaryQualified, referenceRanking, candidateData, poolSizeTotal};
}
