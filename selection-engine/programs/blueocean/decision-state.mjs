// decision-state.mjs — 蓝海候选的三个独立维度（2026-12-17 阶段 1）
//
// 决策结果只回答“证据结论是什么”，流程状态只回答“这一步执行到哪”，原因代码解释缺口。
// 旧的 queueStatus / patentStatus / economicsStatus 保留为细分账本，不再承担“最终结论”的含义。

export const DECISION = Object.freeze({
  REJECTED: 'rejected',
  PENDING: 'pending',
  PASSED: 'passed',
  UNDECIDED: 'undecided',
});

export const FLOW = Object.freeze({
  NOT_QUEUED: 'not_queued',
  QUEUED: 'queued',
  CHECKING: 'checking',
  PAUSED: 'paused',
  COMPLETED: 'completed',
});

const DECISION_BY_OUTCOME = Object.freeze({
  passed: DECISION.PASSED,
  rejected: DECISION.REJECTED,
  manual: DECISION.PENDING,
  paused: DECISION.PENDING,
  pending: DECISION.PENDING,
  unchecked: DECISION.UNDECIDED,
  undecided: DECISION.UNDECIDED,
});

const FLOW_BY_OUTCOME = Object.freeze({
  passed: FLOW.COMPLETED,
  rejected: FLOW.COMPLETED,
  manual: FLOW.PAUSED,
  paused: FLOW.PAUSED,
  pending: FLOW.PAUSED,
  unchecked: FLOW.NOT_QUEUED,
  undecided: FLOW.NOT_QUEUED,
});

export function decisionFromOutcome(outcome) {
  return DECISION_BY_OUTCOME[String(outcome ?? '')] ?? DECISION.UNDECIDED;
}

export function flowFromOutcome(outcome) {
  return FLOW_BY_OUTCOME[String(outcome ?? '')] ?? FLOW.NOT_QUEUED;
}

/** 没有显式原因代码时，按停在哪一步给一个可检索的默认代码。 */
export function defaultReasonCodes(outcome, {stage = null, reason = ''} = {}) {
  const s = String(outcome ?? '');
  if (s === 'passed') return [];
  if (s === 'rejected') return ['HARD_GATE_FAILED'];
  if (s === 'manual' || s === 'paused' || s === 'pending') {
    const byStage = {
      account: 'ACCOUNT_EVIDENCE_PENDING',
      ads: 'AD_EVIDENCE_PENDING',
      keyword: 'PATENT_REVIEW_REQUIRED',
      patent: 'PATENT_REVIEW_REQUIRED',
      ip_merge: 'PATENT_REVIEW_REQUIRED',
      supply: 'STOCK_UNCONFIRMED',
    };
    return [byStage[stage] ?? 'REVIEW_REQUIRED'];
  }
  if (/预算|积分|额度|调用上限/.test(String(reason))) return ['BUDGET_LIMIT'];
  if (/没轮到|合格数到/.test(String(reason))) return ['TARGET_REACHED'];
  return ['NOT_CHECKED'];
}

/** 进入队列时先给“尚未判定 + 排队中”；执行 verify 时置 checking。 */
export function prepareCandidate(candidate) {
  if (!candidate) return candidate;
  candidate.decisionStatus = DECISION.UNDECIDED;
  candidate.flowStatus = FLOW.QUEUED;
  candidate.reasonCodes = [];
  return candidate;
}

/** 把一次 verify 的旧 outcome 映射到新三维；旧的 queueStatus 仍由调用方保留为细节。 */
export function applyAttemptOutcome(candidate, result = {}) {
  const outcome = String(result.status ?? 'unchecked');
  const explicit = Array.isArray(result.reasonCodes) ? result.reasonCodes.filter(Boolean) : [];
  candidate.decisionStatus = decisionFromOutcome(outcome);
  candidate.flowStatus = flowFromOutcome(outcome);
  candidate.reasonCodes = [
    ...new Set(explicit.length ? explicit : defaultReasonCodes(outcome, {stage: result.stage, reason: result.reason})),
  ];
  return candidate;
}

/** 没轮到执行的候选：不冒充“查过”，决策仍是尚未判定。 */
export function markNotReached(candidate, code) {
  candidate.decisionStatus = DECISION.UNDECIDED;
  candidate.flowStatus = FLOW.NOT_QUEUED;
  candidate.reasonCodes = [String(code || 'NOT_CHECKED')];
  return candidate;
}
