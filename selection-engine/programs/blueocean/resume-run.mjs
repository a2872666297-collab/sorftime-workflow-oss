// resume-run.mjs — 从上一轮落盘的候选接续，不重扫方向词/类目；旧证据能复用就复用，缺的关才补查。
import {existsSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {gradeCandidate} from './grade.mjs';
import {addSoftGap} from './grade-gaps.mjs';
import {grantEntryGate, qualificationOf} from './qualification.mjs';
import {hydrateResumeCandidate, pickFactsFromRow, resumePendingEntry} from './resume-entry-gate.mjs';
import {localHardRecheck} from './completion-closure.mjs';

const HARD_QUOTE = new Set([
  'QUOTE_MISSING',
  'QUOTE_PLACEHOLDER',
  'QUOTE_IMPLAUSIBLE',
  'QUOTE_MISMATCH',
  'QUOTE_GRADE_C',
  'QUOTE_GRADE_D',
]);

const reasonOfCodes = (codes, fallback) => ({
  status: 'manual',
  stage: 'account',
  reason: fallback || codes.join('；') || '算账证据还没闭合',
  reasonCodes: codes,
});

function weakPendingFromSnapshot(raw) {
  const m = /另有\s*(\d+)\s*条相关命中状态未核/.exec(String(raw?.patentRisk?.reason ?? ''));
  if (m) return Number(m[1]);
  const weak = Number(raw?.patentWeakHits ?? 0);
  const samples = Array.isArray(raw?.patentWeakSamples) ? raw.patentWeakSamples : [];
  if (weak > 0 && weak <= samples.length) return samples.filter((x) => x?.status === 'undetermined').length;
  return null;
}

/** 重跑前清掉旧派生结果，保留原始来源字段和准备复用的关。 */
function resetRetryEvidence(p, {keepAccount = false, keepAds = false} = {}) {
  p.grade = null;
  p.gradingGaps = [];
  p.stageReviews = undefined;
  p.qualification = undefined;
  p.decisionStatus = undefined;
  p.flowStatus = undefined;
  p.reasonCodes = [];
  Object.assign(p, {
    patentStatus: undefined,
    patentKeywordLevel: undefined,
    patentRisk: undefined,
    patentKnownLookups: undefined,
    patentWeakHits: 0,
    patentWeakPending: 0,
    patentWeakSamples: [],
    patentStrongPending: 0,
    patentKeywordCheckedAt: undefined,
    patentKeywordFallback: undefined,
    patentRelevanceReview: undefined,
    // 2026-12-22：深度档位/扩展记录/状态矛盾/关键词 USD 外观也属于旧派生结果，重跑不能留着冒充本轮。
    patentIpDepth: undefined,
    patentSearchLog: undefined,
    patentSearchExpansion: undefined,
    patentKeywordDesigns: undefined,
    patentKeywordDesignsTotal: undefined,
    patentStatusConflicts: undefined,
    patentStatusConflictError: undefined,
    patentHits: null,
    patentSample: [],
    patentDense: false,
    patentRelevant: false,
    patentFlagged: false,
    patentNoHits: false,
    patentConfirmedBlocking: false,
    patentKeywordBlocked: false,
    patentImage: undefined,
    patentDesignLevels: undefined,
    patentUtilityClaims: undefined,
    patentUtilityPending: false,
    patentUtilityAutoReviewError: undefined,
    patentNoRelevant: false,
    patentKeywordNote: undefined,
    workflowStatus: undefined,
    evidenceStatus: undefined,
    aiReviewStatus: undefined,
    supplyStatus: undefined,
    commercialStatus: undefined,
    adEstimate: undefined,
    adValidation: undefined,
    demand: undefined,
  });
  if (!keepAds) p.adBill = undefined;
  if (!keepAccount) {
    p.account = undefined;
    p.firstOrder = undefined;
    p.capital = undefined;
  }
  p.economicsStatus = keepAccount ? (keepAds ? 'passed' : 'pending') : undefined;
  if (!(keepAccount && keepAds)) p.commercialBudget = undefined;
}

function buildResumeIndexes(old, oldCandidates) {
  // 旧 picks（完整对象）与旧榜单行（原始事实）按 ASIN 建索引，续跑重建候选时用来补 candidates 白名单没存的字段。
  const oldPickByAsin = new Map((Array.isArray(old.picks) ? old.picks : []).map((x) => [String(x?.asin ?? ''), x]));
  const rowByAsin = new Map();
  const marketByName = new Map();
  for (const m of Array.isArray(old.passedMarkets) ? old.passedMarkets : []) {
    if (m?.name) marketByName.set(String(m.name), m);
    for (const row of Array.isArray(m?.rows) ? m.rows : []) {
      if (row?.asin) rowByAsin.set(String(row.asin), row);
    }
  }
  const earlyAsins = new Set(
    [
      ...(Array.isArray(old.evidencePending) ? old.evidencePending : []),
      ...oldCandidates.filter((c) => c.source === 'early_scan'),
    ]
      .map((x) => String(x?.asin ?? x))
      .filter(Boolean),
  );
  return {oldPickByAsin, rowByAsin, marketByName, earlyAsins};
}

function resumeEntryRecheck(p, ctx, oldStatus, market, row) {
  // 已经拒绝过的候选不重判（2026-12-22 复评）：原拒绝理由（拿货价不可信、1688 没报价…）是真实结论，
  // 不能被"入口重判"顶掉；这类候选在下面按旧结论原样沿用。
  if (oldStatus === 'rejected') return null;
  // 2026-12-24：续跑快捷复用前先过现行本地硬门（含重量计费重门），旧放宽期超重/超龄品不准凭旧 passed 直通溜回
  const hardExtra = localHardRecheck(p, ctx, {strictMissing: false});
  if (hardExtra) return {kind: 'reject', reason: hardExtra};
  return hydrateResumeCandidate({
    p,
    market,
    row,
    site: ctx.SITE,
    newFaceGate: ctx.NEW_FACE_GATE,
    newFaceMonths: ctx.NEW_FACE_MONTHS,
    lines: ctx.MARKET_LINES,
  });
}

function applyEntryReject({p, asin, market, entryRecheck, plan, queue, resumeDrops}) {
  // 拒绝后必须清掉旧 picks 带过来的 A/B/C/D 等级与资格通过标记，否则 rejected 挂 A 级会触发 contradictions/consistency 红灯
  p.grade = null;
  p.qualification = undefined;
  p.gradingGaps = [];
  p.stageReviews = undefined;
  resumeDrops.push({
    asin,
    title: String(p.title ?? '').slice(0, 90),
    market: market?.name ?? null,
    direction: p.__dir ?? null,
    gate: entryRecheck.gate,
    tags: [entryRecheck.reason],
    source: 'resume_entry_recheck',
  });
  plan.set(asin, {
    result: {status: 'rejected', stage: 'entry', reason: entryRecheck.reason, reasonCodes: ['ENTRY_GATE_RECHECK']},
  });
  queue.push(p);
}

function restoreResumeFacts(p, raw) {
  // 旧版 candidateData 白名单没有这两个字段；从已落盘的 patentRisk / visionReview 还原，避免重算等级时漏缺口。
  if (p.patentKeywordLevel == null && raw.patentRisk?.level) p.patentKeywordLevel = raw.patentRisk.level;
  if (p.patentWeakPending == null) {
    const weakPending = weakPendingFromSnapshot(raw);
    if (weakPending != null) p.patentWeakPending = weakPending;
  }
  if (!Array.isArray(p.patentDesignLevels)) {
    const levels = (raw.patentImage?.visionReview ?? [])
      .map((r) => String(r?.verdict ?? ''))
      .filter((v) => ['A', 'B', 'C'].includes(v));
    if (levels.length) p.patentDesignLevels = [...new Set(levels)].sort();
  }
  if (p.supplyStatus == null && raw.grade?.gaps?.some((g) => g?.code === 'SUPPLY_PENDING')) {
    p.supplyStatus = 'pending';
  }
  grantEntryGate(p);
}

function resumeQuoteInfo(raw, ctx) {
  const hardQuote = [
    ...(raw.account?.missingCodes ?? []),
    ...(raw.account?.failureCodes ?? []),
    ...(raw.account?.quote?.grade === 'C' ? ['QUOTE_GRADE_C'] : []),
    ...(raw.account?.quote?.grade === 'D' ? ['QUOTE_GRADE_D'] : []),
  ].filter((code) => HARD_QUOTE.has(String(code)));
  const oldReasonCodes = (Array.isArray(raw.reasonCodes) ? raw.reasonCodes : []).map(String);
  const claims = Array.isArray(raw.patentUtilityClaims) ? raw.patentUtilityClaims : [];
  const hasStrongReview = claims.some((x) => ctx.UTILITY_REVIEW?.[x?.no]?.verdict === 'strong');
  return {hardQuote, oldReasonCodes, claims, hasStrongReview};
}

function planRejectedByQuote(p, raw, oldStage, hardQuote) {
  if (hardQuote.length) {
    p.economicsStatus = 'rejected';
    p.account = {
      ...(p.account ?? {}),
      level: 'bad',
      failureCodes: [...new Set([...(p.account?.failureCodes ?? []), ...hardQuote])],
    };
  }
  return {
    result: {
      status: 'rejected',
      stage: oldStage ?? 'account',
      reason: hardQuote.length
        ? (raw.account?.reasons ?? []).join('；') || '1688 没有可用报价或报价明显不可信'
        : raw.queueReason,
      reasonCodes: hardQuote.length ? hardQuote : (raw.reasonCodes ?? ['HARD_GATE_FAILED']),
    },
  };
}

function pendingLegalInfo(p, raw, ctx) {
  const pendingLegal = Number(p.patentStrongPending ?? 0) + Number(p.patentWeakPending ?? 0);
  const lookupCap = Number(ctx.PATENT_LEGAL_LOOKUPS ?? Number.POSITIVE_INFINITY);
  const capAllowsMore = !Number.isFinite(lookupCap) || lookupCap > Number(raw.patentRisk?.verified ?? 0);
  return {pendingLegal, capAllowsMore};
}

function applyPatentTopUp(p, raw, asin, plan, queue) {
  const savedImage = raw.patentImage ? structuredClone(raw.patentImage) : undefined;
  const savedDesignLevels = Array.isArray(raw.patentDesignLevels) ? structuredClone(raw.patentDesignLevels) : undefined;
  const savedPatentStatus = raw.patentStatus;
  resetRetryEvidence(p, {keepAccount: true, keepAds: true});
  p.patentKnownLookups = Array.isArray(raw.patentRisk?.lookedUp) ? structuredClone(raw.patentRisk.lookedUp) : [];
  if (savedImage) p.patentImage = savedImage;
  if (savedDesignLevels) p.patentDesignLevels = savedDesignLevels;
  if (savedPatentStatus) p.patentStatus = savedPatentStatus;
  plan.set(asin, {
    skipAccount: true,
    skipAds: true,
    ...(savedImage ? {skipImage: true} : {}),
    topUpPatents: true,
  });
  queue.push(p);
}

function applyPassedRegrade(p, raw, asin, plan, queue) {
  p.qualification = undefined;
  p.stageReviews = undefined;
  p.gradingGaps = structuredClone(Array.isArray(raw.gradingGaps) ? raw.gradingGaps : []);
  p.grade = gradeCandidate(p);
  if (!qualificationOf(p).qualified) return false;
  plan.set(asin, {
    result: {
      status: 'passed',
      stage: raw.queueStage ?? 'account',
      reason: p.grade.label,
    },
  });
  queue.push(p);
  return true;
}

function applyCompletedPatentRegrade(p, raw, asin, plan, queue) {
  p.gradingGaps = structuredClone(Array.isArray(raw.gradingGaps) ? raw.gradingGaps : []);
  p.economicsStatus = raw.account?.level === 'ok' ? 'passed' : 'pending';
  p.commercialBudget = raw.commercialBudget ?? null;
  p.commercialStatus = p.economicsStatus === 'passed' && p.commercialBudget?.status === 'passed' ? 'pass' : 'graded';
  p.patentStatus = 'graded';
  p.grade = gradeCandidate(p);
  plan.set(asin, {
    result: {
      status: 'passed',
      stage: 'account',
      reason: p.grade.label,
    },
  });
  queue.push(p);
}

function applyCompletedAccountRetry(p, raw, asin, plan, queue) {
  resetRetryEvidence(p, {keepAccount: true});
  const codes = (raw.account?.missingCodes ?? []).map(String);
  if (codes.length) addSoftGap(p, reasonOfCodes(codes, (raw.account?.reasons ?? []).join('；')));
  plan.set(asin, {skipAccount: true, gaps: p.gradingGaps});
  queue.push(p);
}

export function prepareResumeRun(ctx, runDir) {
  const root = resolve(ctx.REPO, String(runDir ?? ''));
  const jsonPath = join(root, 'blueocean.json');
  if (!runDir || !existsSync(jsonPath)) throw new Error(`接续要上一轮的 blueocean.json：${jsonPath}`);
  const old = JSON.parse(readFileSync(jsonPath, 'utf8'));
  const oldCandidates = Array.isArray(old.candidates) ? old.candidates : [];
  if (!oldCandidates.length) throw new Error(`上一轮没有可接续的候选：${jsonPath}`);
  const plan = new Map();
  const queue = [];
  let reused = 0;
  let full = 0;
  // 续跑重判产生的新淘汰/新待核（入口的 DROP_LOG/EARLY_PENDING 在续跑里是空的，得自己记）。
  const resumeDrops = [];
  const resumePending = [];
  const {oldPickByAsin, rowByAsin, marketByName, earlyAsins} = buildResumeIndexes(old, oldCandidates);
  for (const raw of oldCandidates) {
    const oldStatus = raw.queueStatus;
    const oldStage = raw.queueStage;
    const asin = String(raw.asin ?? '');
    if (earlyAsins.has(asin)) continue;
    // 2026-12-22：以前直接 structuredClone(candidates 白名单)，评论/评分/上架月数这些只在 picks 里有，
    // 续跑后全变“缺”，上架月数相关的软门槛与新面孔硬门直接判不了。用旧 picks + 旧榜单行做底，再用本轮候选覆盖。
    const p = {
      ...(oldPickByAsin.get(asin) ? structuredClone(oldPickByAsin.get(asin)) : {}),
      ...pickFactsFromRow(rowByAsin.get(asin)),
      ...structuredClone(raw),
    };
    const market = marketByName.get(String(raw.market ?? '')) ?? null;
    // 2026-12-22 评审阻断：续跑跳过入口，新硬门（死水/新面孔）必须在这里重判，不能绕过。
    const entryRecheck = resumeEntryRecheck(p, ctx, oldStatus, market, rowByAsin.get(asin));
    if (entryRecheck?.kind === 'reject') {
      applyEntryReject({p, asin, market, entryRecheck, plan, queue, resumeDrops});
      reused += 1;
      continue;
    }
    if (entryRecheck?.kind === 'pending') {
      // 与入口对齐：上架月数判不了就转待核，不放进候选池（入口不放行的，续跑也不放行）。
      resumePending.push(resumePendingEntry({p, market, reason: entryRecheck.reason}));
      continue;
    }
    restoreResumeFacts(p, raw);
    const {hardQuote, oldReasonCodes, claims, hasStrongReview} = resumeQuoteInfo(raw, ctx);
    // 旧规则：强相关在权发明/实用新型只要缺“无对应技术特征”的独立复核就 rejected。
    // 新规则只对明确 strong 的独立复核淘汰；这类旧拒绝不能原样沿用，否则续跑会一直保留误杀。
    // 只重做还没走完的关键词/外观阶段，已完成的算账和广告证据照旧复用。
    const legacyUtilityReject =
      oldStatus === 'rejected' &&
      oldStage === 'keyword' &&
      oldReasonCodes.includes('PATENT_CONFIRMED_BLOCKING') &&
      claims.length > 0 &&
      !hasStrongReview &&
      hardQuote.length === 0;
    if (legacyUtilityReject) {
      resetRetryEvidence(p, {keepAccount: true, keepAds: true});
      plan.set(asin, {skipAccount: true, skipAds: true});
      reused += 2;
      queue.push(p);
      continue;
    }
    if (oldStatus === 'rejected' || hardQuote.length) {
      plan.set(asin, planRejectedByQuote(p, raw, oldStage, hardQuote));
      reused += 1;
      queue.push(p);
      continue;
    }
    // 2026-12-21 用户定调取消默认“只核 3 条”：旧 passed 若还有相关命中没核法律状态，
    // 只重查关键词专利（保留已落盘的外观证据，不重复花图搜/视觉的钱），直到全部核完。
    const {pendingLegal, capAllowsMore} = pendingLegalInfo(p, raw, ctx);
    if (oldStatus === 'passed' && raw.grade?.letter && pendingLegal > 0 && capAllowsMore) {
      applyPatentTopUp(p, raw, asin, plan, queue);
      continue;
    }
    if (oldStatus === 'passed' && raw.grade?.letter) {
      if (applyPassedRegrade(p, raw, asin, plan, queue)) {
        reused += 1;
        continue;
      }
    }
    const completed = oldStatus === 'manual' || oldStatus === 'paused';
    if (completed && oldStage === 'patent' && raw.patentImage) {
      applyCompletedPatentRegrade(p, raw, asin, plan, queue);
      reused += 1;
      continue;
    }
    if (
      completed &&
      raw.account?.level === 'ok' &&
      raw.commercialBudget?.status === 'passed' &&
      raw.adBill?.level === 'ok'
    ) {
      resetRetryEvidence(p, {keepAccount: true, keepAds: true});
      plan.set(asin, {skipAccount: true, skipAds: true});
      reused += 2;
      queue.push(p);
      continue;
    }
    if (completed && oldStage === 'account' && raw.account) {
      applyCompletedAccountRetry(p, raw, asin, plan, queue);
      reused += 1;
      continue;
    }
    resetRetryEvidence(p);
    full += 1;
    queue.push(p);
  }
  const passed = Array.isArray(old.passedMarkets) ? old.passedMarkets : [];
  const blocked = Array.isArray(old.blockedMarkets) ? old.blockedMarkets : [];
  const totalMarkets = Number(old.categoryRanking?.total ?? passed.length + blocked.length);
  const byMarket = new Map(Array.from({length: Math.max(0, totalMarkets)}, (_, i) => [String(i), {}]));
  // 先把已能下结论的（旧证据重分级 / 旧硬拒）跑完，别因为预算先用完连不用花钱的候选都标成 unchecked。
  const rank = (asin) => {
    const status = plan.get(asin)?.result?.status;
    return status === 'passed' ? 0 : status === 'rejected' ? 1 : 2;
  };
  queue.sort((a, b) => rank(a.asin) - rank(b.asin));
  ctx.log(
    `⏯️ 接续上一轮：${oldCandidates.length} 条候选，跳过发现/类目/入口；复用已查结果约 ${reused} 项，待补的直通 ${full} 条`,
  );
  if (resumeDrops.length || resumePending.length)
    ctx.log(
      `⏯️ 入口硬门重判：新淘汰 ${resumeDrops.length} 条（死水/新面孔），上架月数缺待核 ${resumePending.length} 条（不进候选池）`,
    );
  const earlierCredits = Number(old.resumedFrom?.credits ?? 0) + Number(old.resumedFrom?.priorRoundsCredits ?? 0);
  return {
    RESUME_PLAN: plan,
    RESUMED_FROM: {
      runDir: root,
      generatedAt: old.generatedAt ?? null,
      runId: old.evidenceIndex?.runId ?? null,
      credits: old.credits ?? null,
      ...(Number.isFinite(earlierCredits) && earlierCredits > 0 ? {priorRoundsCredits: earlierCredits} : {}),
    },
    pickedPool: queue,
    poolOverflow: old.queue?.poolOverflow ?? 0,
    poolScanned: old.queue?.poolScanned ?? oldCandidates.length,
    poolShortfall: Math.max(0, Number(ctx.WANT) - queue.length),
    directions: old.directions ?? ctx.directions,
    byMarket,
    candidates: [...passed, ...blocked],
    passed,
    blocked,
    categoryRanking: old.categoryRanking ?? null,
    categoryCache: old.categoryValidation ?? null,
    weightRanking: old.weightRanking ?? {attempted: false},
    entryRankings: old.entryRankings ?? [],
    senseBlocks: old.sellerSense ?? [],
    sellerSenseWarnings: old.sellerSenseWarnings ?? [],
    DROP_LOG: [...(Array.isArray(old.drops) ? old.drops : []), ...resumeDrops],
    EARLY_PENDING: [...(Array.isArray(old.evidencePending) ? old.evidencePending : []), ...resumePending],
    FUNNEL: structuredClone(old.funnel ?? {}),
    trafficByAsin: new Map(),
    budgetStop: null,
    scanStopped: null,
    EXPLORE_SLOTS: 0,
    EXPLORE_FRAME: [],
    EXPLORE_SELECTED: [],
    explorationCandidates: [],
  };
}
