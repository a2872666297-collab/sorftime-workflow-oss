// auto-patent-deep-run.mjs — 自动按需专利深审的取数与本地对照执行（2026-12-24）
// 只在 verifyCandidate 内被调用：走主流程守卫会话，不另起 startRun；错误/预算线内部兜底记缺口，绝不向上抛丢候选。
import {attachUtilityAutoReviews, effectiveUtilityVerdict} from './utility-claim-review.mjs';
import {composeClaimText, isDependentClaim} from './claims.mjs';
import {addSoftGap} from './grade-gaps.mjs';
import {
  AUTO_PATENT_DEEP_DEFAULT_MAX,
  AUTO_PATENT_DEEP_MAX_TARGETS_PER_ASIN,
  unresolvedUtilityTargets,
  weakBlockingNoSet,
  canAffordExact,
  fullIndependentReviewed,
  resolvedVerdictOf,
  numOr,
} from './auto-patent-deep.mjs';

const isBudgetStopFn = (runtime) => (e) =>
  typeof runtime?.isBudgetStopError === 'function'
    ? runtime.isBudgetStopError(e)
    : e?.name === 'BudgetExceeded' || e?.code === 'BUDGET_EXCEEDED';

/** 补 patent_request 详情前的预算检查：与后续外观关 canSpend('patent') 预留（1200 积分/6 次）同源，防挤占外观预算致整批 unchecked。 */
export function canAffordDetailLookup(runtime, state, unitCredit) {
  const statsCredits = numOr(typeof runtime.stats === 'function' ? () => runtime.stats()?.creditUsed : null, 0);
  const liveUsed = Math.max(numOr(state.credits, 0), numOr(runtime.actualCredits, 0), statsCredits);
  // 本次补详情 1 次 + 查余额/守卫缓冲 1 次 = 2 次调用；积分按本次真实单价 unitCredit 增量算
  const extra = {credits: unitCredit, calls: 2};
  const liveState = {...state, credits: liveUsed};
  if (typeof runtime.canSpend === 'function') {
    const r = runtime.canSpend('patent', liveState, extra);
    return r?.ok ? {ok: true} : {ok: false, reason: r?.reason ?? '后续外观核查预算预留不足，本次不补详情'};
  }
  return canAffordExact(liveState, extra, {credits: 1200, calls: 6});
}

/** 按全部独立权利要求构造送审文本与对应的权利要求编号标签（与 claimsForReview(allIndependent:true) 同序）。 */
function composeAllIndependent(allClaims) {
  const indexed = allClaims.map((c, i) => {
    const m = String(c).match(/^\s*(\d+)/);
    return {claim: String(c), label: m ? `权利要求 ${Number(m[1])}` : `第 ${i + 1} 项`};
  });
  const indep = indexed.filter((x) => !isDependentClaim(x.claim));
  const ordered = indep.length ? indep : indexed;
  const forReview = ordered.map((x) => x.claim);
  const composed = composeClaimText(forReview, 12000);
  const count = composed.included || (composed.text ? 1 : 0);
  return {
    claimText: composed.text || String(forReview[0] ?? '').slice(0, 4500) || null,
    independentCount: indep.length,
    claimsReviewed: count,
    claimsTruncated: composed.truncated,
    claimsOmitted: composed.omitted,
    reviewedClaimNos: ordered.slice(0, count).map((x) => x.label),
  };
}

async function processAutoDeepTarget(t, ctx) {
  const {p, runtime, state, summary, shared, claimMap, processedRows, notes, stats, unitCredit, isBudgetStop, control} =
    ctx;
  const existing = claimMap.get(t.no);
  // 只有已抽过全部独立权利要求且未截断的行才复用文本；只看过 claim 1 的行必须重抽全部独立项
  if (fullIndependentReviewed(existing)) {
    processedRows.push(existing);
    return;
  }
  let pdfUrl = t.pdfUrl;
  if (!pdfUrl) {
    if (control.paidStopped) {
      claimMap.set(t.no, {
        no: t.no,
        claimsAnalyzed: false,
        deepSource: 'auto_patent_deep',
        reason: '预算线已停，未取详情',
      });
      return;
    }
    if (typeof runtime.guardedCall !== 'function') {
      claimMap.set(t.no, {
        no: t.no,
        claimsAnalyzed: false,
        deepSource: 'auto_patent_deep',
        reason: '缺 PDF 链接且未接入详情查询通道',
      });
      return;
    }
    const afford = canAffordDetailLookup(runtime, state, unitCredit);
    if (!afford.ok) {
      claimMap.set(t.no, {no: t.no, claimsAnalyzed: false, deepSource: 'auto_patent_deep', reason: afford.reason});
      notes.push(afford.reason);
      return;
    }
    try {
      const res = await runtime.guardedCall('patent_request', {publication_no: t.no, refresh: true});
      summary.detailCalls += 1;
      shared.detailCalls += 1;
      try {
        runtime.recordEvidence?.({
          asin: p.asin,
          tool: 'patent_request',
          args: {publication_no: t.no, refresh: true},
          response: res,
          cost: unitCredit,
          runId: stats?.runId ?? null,
          note: 'auto patent deep: pdf detail',
        });
      } catch {
        /* 证据账本失败不拦判定 */
      }
      const det = res?.data ?? res;
      pdfUrl = det?.pdf_url ?? det?.pdfUrl ?? null;
      if (!pdfUrl) {
        claimMap.set(t.no, {
          no: t.no,
          claimsAnalyzed: false,
          deepSource: 'auto_patent_deep',
          reason: 'patent_request 没返回 PDF 链接',
        });
        return;
      }
    } catch (e) {
      const msg = String(e?.message ?? e).slice(0, 120);
      if (isBudgetStop(e)) control.paidStopped = true;
      claimMap.set(t.no, {
        no: t.no,
        claimsAnalyzed: false,
        deepSource: 'auto_patent_deep',
        reason: `patent_request 失败：${msg}`,
      });
      notes.push(`专利详情补取失败（${t.no}）：${msg}`);
      return;
    }
  }

  try {
    if (typeof runtime.claimsFromPdf !== 'function') throw new Error('权利要求 PDF 解析未接入');
    const r = await runtime.claimsFromPdf({
      pdfUrl,
      outDir: runtime.evidenceDir ? runtime.evidenceDir(p.asin) : undefined,
      asin: p.asin,
      no: t.no,
    });
    if (!r?.ok || !r.text) {
      claimMap.set(t.no, {
        no: t.no,
        claimsAnalyzed: false,
        deepSource: 'auto_patent_deep',
        reason: r?.reason ?? 'PDF 里没抽出权利要求',
      });
      return;
    }
    const allClaims = (runtime.splitClaims ? runtime.splitClaims(r.text) : []) ?? [];
    const composed = composeAllIndependent(allClaims);
    const productWords = String(p.title ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4);
    const maxOverlap = runtime.featureOverlap
      ? Math.max(
          0,
          ...allClaims
            .slice(0, 4)
            .map((c) => runtime.featureOverlap({claim: c, productFeatures: productWords}).overlap ?? 0),
        )
      : 0;
    const row = {
      no: t.no,
      claimsAnalyzed: Boolean(composed.claimText),
      claimCount: allClaims.length,
      claimsReviewed: composed.claimsReviewed,
      independentCount: composed.independentCount,
      claimsMode: 'all_independent',
      claimsTruncated: composed.claimsTruncated,
      claimsOmitted: composed.claimsOmitted,
      reviewedClaimNos: composed.reviewedClaimNos,
      maxOverlap,
      claimText: composed.claimText,
      textPath: r.textPath ?? null,
      cached: r.cached ?? false,
      deepSource: 'auto_patent_deep',
    };
    claimMap.set(t.no, row);
    if (row.claimsAnalyzed) processedRows.push(row);
    try {
      runtime.recordEvidence?.({
        asin: p.asin,
        tool: 'claims_pdf',
        args: {no: t.no, pdfUrl},
        response: {
          claimCount: allClaims.length,
          claimsReviewed: row.claimsReviewed,
          claimsTruncated: row.claimsTruncated,
        },
        cost: 0,
        runId: stats?.runId ?? null,
        note: 'auto patent deep: all independent claims from pdf (free)',
      });
    } catch {
      /* 留痕失败不拦判定 */
    }
  } catch (e) {
    claimMap.set(t.no, {
      no: t.no,
      claimsAnalyzed: false,
      deepSource: 'auto_patent_deep',
      reason: `权利要求抽取失败：${String(e?.message ?? e).slice(0, 100)}`,
    });
  }
}

async function attachAutoDeepReviews(p, processedRows, runtime, notes) {
  // 只对"全独立项已抽且还没有有效结论"的行调本地模型；只看了 claim 1 的旧 autoReview 不沿用
  const toReview = processedRows.filter((r) => r.claimsAnalyzed && !effectiveUtilityVerdict(r.autoReview));
  if (toReview.length) {
    try {
      const ar = await attachUtilityAutoReviews({
        candidate: p,
        claimRows: toReview,
        runUtilityReview: runtime.runUtilityReview,
        isBudgetStop: () => false,
      });
      if (!ar?.ok) {
        notes.push(
          `本地权利要求对照未完成：${String(p.patentUtilityAutoReviewError ?? ar?.reason ?? '未知原因').slice(0, 120)}`,
        );
      }
    } catch (e) {
      notes.push(`本地权利要求对照出错：${String(e?.message ?? e).slice(0, 120)}`);
    }
  }
}

function finalizeAutoDeepVerdicts({batch, overflow, claimMap, utilityReview, summary}) {
  // 固化合并了 UTILITY_REVIEW 人工覆盖后的有效 verdict，执行层与四选一/离线重算完全同源
  for (const row of claimMap.values()) {
    row.resolvedVerdict = effectiveUtilityVerdict(utilityReview?.[row.no] ?? row.autoReview);
  }

  const verdictForTarget = (no) => {
    const row = claimMap.get(no);
    return fullIndependentReviewed(row) ? resolvedVerdictOf(row, utilityReview) : null;
  };
  const strongNos = batch.map((t) => t.no).filter((no) => verdictForTarget(no) === 'strong');
  summary.clearedNos = batch.map((t) => t.no).filter((no) => verdictForTarget(no) === 'no_corresponding_features');
  summary.openNos = [
    ...batch.map((t) => t.no).filter((no) => !strongNos.includes(no) && !summary.clearedNos.includes(no)),
    ...overflow.map((t) => t.no),
  ];
  return strongNos;
}

function finalizeAutoDeepState(p, {summary, overflow, notes, utilityReview, initialWeakHits}) {
  // 无全覆盖阻断：弱相关计数保持 weakHits = 在权未排除 + weakPending 恒等式，与 grade.mjs 原生算法一致。
  const weakSet = weakBlockingNoSet(p);
  const weakPending = Number(p.patentWeakPending) || 0;
  const origWeakBlocking = Math.max(0, initialWeakHits - weakPending);
  const clearedWeakCount = summary.clearedNos.filter((no) => weakSet.has(no)).length;
  const remainingWeakBlocking = Math.max(0, origWeakBlocking - clearedWeakCount);
  p.patentWeakHits = remainingWeakBlocking + weakPending;

  const stillUnresolved = unresolvedUtilityTargets(p, utilityReview);
  const openNonWeak = stillUnresolved.map((t) => t.no).filter((no) => !weakSet.has(no));
  p.patentUtilityPending = stillUnresolved.length > 0;

  if (openNonWeak.length) {
    const alreadyPending = Number(p.patentStrongPending) > 0 || weakPending > 0;
    if (!alreadyPending) {
      addSoftGap(p, {
        stage: 'keyword',
        reason: `在权发明/实用新型经自动深审仍未按全部独立权利要求确认排除（${openNonWeak.slice(0, 5).join('、')}），按缺口继续不直接淘汰`,
        reasonCodes: ['PATENT_UTILITY_REVIEW_REQUIRED'],
      });
    }
    if (p.patentStatus !== 'paused') p.patentStatus = 'graded';
  } else {
    // 非弱相关的在权权利要求缺口已全部闭合：清掉旧的通用权利要求待核软缺口（弱相关与状态未核由 PATENT_WEAK 原生承担）。
    p.gradingGaps = (Array.isArray(p.gradingGaps) ? p.gradingGaps : []).filter(
      (g) => g?.code !== 'PATENT_UTILITY_REVIEW_REQUIRED',
    );
    if (p.patentStatus === 'cleared_with_notes' && p.patentWeakHits === 0 && weakPending === 0) {
      p.patentStatus = 'cleared';
    }
  }

  if (overflow.length) notes.push(`另有 ${overflow.length} 件在权专利超单候选自定深审上限未逐件读权利要求`);
  summary.note = [
    summary.clearedNos.length ? `${summary.clearedNos.length} 件经全独立权利要求确认无对应技术特征` : null,
    summary.openNos.length ? `${summary.openNos.length} 件仍未完全闭合` : null,
    ...notes,
  ]
    .filter(Boolean)
    .join('；');
}

export async function runAutoPatentUtilityDeep(p, runtime = {}, {state = {}} = {}) {
  const utilityReview = runtime.UTILITY_REVIEW ?? null;
  const initialWeakHits = Number(p.patentWeakHits) || 0;
  const summary = {
    triggered: false,
    capped: false,
    targetNos: [],
    clearedNos: [],
    openNos: [],
    blocked: false,
    blockedNos: [],
    initialWeakHits,
    detailCalls: 0,
    note: '',
  };
  const allTargets = unresolvedUtilityTargets(p, utilityReview);
  if (!allTargets.length) {
    // 单一判断源：没有未排除闭合的在权权利要求目标时同步清权利要求 pending 标记（与四选一/contradictions 一致）
    p.patentUtilityPending = false;
    summary.note = '没有未按全部独立权利要求闭合的发明/实用新型疑点，不触发深审';
    return summary;
  }
  const rawMax = Number(runtime.AUTO_PATENT_DEEP_MAX);
  const maxPerRun = Number.isFinite(rawMax) && rawMax >= 0 ? Math.floor(rawMax) : AUTO_PATENT_DEEP_DEFAULT_MAX;
  runtime.AUTO_PATENT_DEEP_STATE ??= {utilityUsed: 0, detailCalls: 0};
  const shared = runtime.AUTO_PATENT_DEEP_STATE;
  shared.detailCalls ??= 0;
  if (shared.utilityUsed >= maxPerRun) {
    summary.capped = true;
    summary.openNos = allTargets.map((t) => t.no);
    summary.note = `本轮自动发明深审名额已满（自定上限 ${maxPerRun} 个），未自动新查，按原证据缺口继续`;
    return summary;
  }
  shared.utilityUsed += 1;
  summary.triggered = true;

  const batch = allTargets.slice(0, AUTO_PATENT_DEEP_MAX_TARGETS_PER_ASIN);
  const overflow = allTargets.slice(AUTO_PATENT_DEEP_MAX_TARGETS_PER_ASIN);
  summary.targetNos = batch.map((t) => t.no);

  const claimMap = new Map((p.patentUtilityClaims ?? []).map((r) => [String(r.no), r]));
  const processedRows = [];
  const notes = [];
  const isBudgetStop = isBudgetStopFn(runtime);
  const unitCredit = Number(runtime.CREDIT_PER_TOOL?.patent_request) || 150;
  const stats = typeof runtime.stats === 'function' ? runtime.stats() : {};
  const log = typeof runtime.log === 'function' ? runtime.log : () => {};
  const control = {paidStopped: false};

  for (const t of batch) {
    await processAutoDeepTarget(t, {
      p,
      runtime,
      state,
      summary,
      shared,
      claimMap,
      processedRows,
      notes,
      stats,
      unitCredit,
      isBudgetStop,
      control,
    });
  }

  p.patentUtilityClaims = [...claimMap.values()];
  await attachAutoDeepReviews(p, processedRows, runtime, notes);
  const strongNos = finalizeAutoDeepVerdicts({batch, overflow, claimMap, utilityReview, summary});

  if (strongNos.length) {
    p.patentConfirmedBlocking = true;
    p.patentStatus = 'paused';
    summary.blocked = true;
    summary.blockedNos = strongNos;
    summary.note = `权利要求全文对照：${strongNos.join('、')} 判为特征全覆盖（strong）`;
    summary.blockReason = `自动专利深审：在权专利 ${strongNos.join('、')} 经全部独立权利要求对照，判商品具备对应必要技术特征，建议放弃/避开（本地模型对照结论，非法律意见）`;
    return summary;
  }
  finalizeAutoDeepState(p, {summary, overflow, notes, utilityReview, initialWeakHits});
  log(`   自动专利深审 ${p.asin}：${summary.note || '已完成权利要求对照'}`);
  return summary;
}
