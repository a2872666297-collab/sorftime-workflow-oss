// @ts-check
// runtime/state.mjs — 显式共享运行态与检查点持久化（State 层）
//
// 原则：任务状态沉淀在显式结构化对象与检查点文件里，而不是散落在临时变量或对话上下文中。
// 四类存储各归各位：
//   - 运行态（本文件）：当前目标、节点进度、已确认事实、交接单、待审批检查点；
//   - 结构化事实台账：selected-ledger.mjs / .seller-profile.json；
//   - 接口响应缓存与原始留痕：out/cache/ 与 demo_raw.jsonl；
//   - 原始工件：out/boards/、out/dive/、out/stage/ 产出的报告文件（这里只存路径引用）。
import {existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {newRunId, newTraceId, recordEvent, redactSensitive} from './trace.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');

export const STATE_VERSION = 1;

export const RUN_STATUSES = Object.freeze([
  'pending',
  'running',
  'waiting_approval',
  'completed',
  'failed',
  'escalated',
]);

export const HANDOFF_STATUSES = Object.freeze(['completed', 'blocked', 'needs_input', 'skipped']);

export function defaultStateDir() {
  return process.env.SORFTIME_STATE_DIR ?? join(repoRoot, 'out/state/runs');
}

/** 创建带类型的初始运行态 */
export function createRunState({
  workflow = 'unnamed',
  runId = newRunId(),
  traceId = newTraceId(),
  input = {},
  facts = {},
  entryNode = null,
} = {}) {
  const now = new Date().toISOString();
  const cleanFacts = {};
  const factProvenance = {};
  for (const [k, v] of Object.entries(facts ?? {})) {
    if (v === undefined) continue;
    cleanFacts[k] = v;
    factProvenance[k] = {source: 'initial', node: null, at: now};
  }
  return {
    version: STATE_VERSION,
    runId: String(runId),
    traceId: String(traceId),
    workflow: String(workflow),
    status: 'pending',
    createdAt: now,
    updatedAt: now,
    currentNode: entryNode,
    nextNode: entryNode,
    completedNodes: [],
    input: redactSensitive(input),
    facts: cleanFacts,
    factProvenance,
    artifacts: {},
    outputs: {},
    handoffs: [],
    pendingApproval: null,
    approvals: [],
    history: [],
    budget: {calls: 0, localTokens: 0, durationMs: 0},
    stopReason: null,
    error: null,
  };
}

/** 校验运行态对象合法性 */
export function validateRunState(state) {
  const errors = [];
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    return {ok: false, errors: ['RunState 必须是对象']};
  }
  if (Number(state.version) !== STATE_VERSION) errors.push(`version 必须为 ${STATE_VERSION}，收到 ${state.version}`);
  if (!state.runId || typeof state.runId !== 'string') errors.push('缺少合法 runId');
  if (!state.traceId || typeof state.traceId !== 'string') errors.push('缺少合法 traceId');
  if (!RUN_STATUSES.includes(state.status)) errors.push(`非法状态 status=${state.status}`);
  if (!state.facts || typeof state.facts !== 'object' || Array.isArray(state.facts)) errors.push('facts 必须是对象');
  if (!Array.isArray(state.handoffs)) errors.push('handoffs 必须是数组');
  if (!Array.isArray(state.history)) errors.push('history 必须是数组');
  if (state.status === 'waiting_approval' && !state.pendingApproval) {
    errors.push('status=waiting_approval 时必须存在 pendingApproval');
  }
  return {ok: errors.length === 0, errors};
}

/**
 * 合并已确认事实：不覆盖为 undefined，默认也不拿 null 覆盖已有真实值（除非 allowNull=true）。
 * 同步记下每个事实的来源与写入时间。
 */
export function mergeFacts(state, patch = {}, {source = 'node', node = null, allowNull = false} = {}) {
  if (!patch || typeof patch !== 'object') return state;
  const at = new Date().toISOString();
  const nextFacts = {...(state.facts ?? {})};
  const nextProv = {...(state.factProvenance ?? {})};
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (v === null && !allowNull && nextFacts[k] !== undefined && nextFacts[k] !== null) continue;
    nextFacts[k] = v;
    nextProv[k] = {source, node, at};
  }
  return {...state, facts: nextFacts, factProvenance: nextProv, updatedAt: at};
}

/** 校验并追加一张结构化交接单（禁止自由散文交接） */
export function validateHandoff(handoff) {
  const errors = [];
  if (!handoff || typeof handoff !== 'object') return {ok: false, errors: ['交接单必须是对象']};
  if (!handoff.from || typeof handoff.from !== 'string') errors.push('交接单缺 from');
  if (!handoff.to || typeof handoff.to !== 'string') errors.push('交接单缺 to');
  if (!HANDOFF_STATUSES.includes(handoff.status)) errors.push(`交接单 status 非法：${handoff.status}`);
  if (handoff.facts !== undefined && (typeof handoff.facts !== 'object' || Array.isArray(handoff.facts))) {
    errors.push('交接单 facts 必须是对象');
  }
  if (handoff.evidence !== undefined && !Array.isArray(handoff.evidence)) errors.push('交接单 evidence 必须是数组');
  if (handoff.uncertainties !== undefined && !Array.isArray(handoff.uncertainties))
    errors.push('交接单 uncertainties 必须是数组');
  return {ok: errors.length === 0, errors};
}

export function appendHandoff(state, handoff) {
  const v = validateHandoff(handoff);
  if (!v.ok) throw new Error(`结构化交接单不合格：${v.errors.join('；')}`);
  const at = new Date().toISOString();
  const clean = {
    taskId: handoff.taskId ?? state.runId,
    from: handoff.from,
    to: handoff.to,
    status: handoff.status,
    facts: redactSensitive(handoff.facts ?? {}),
    evidence: (handoff.evidence ?? []).map(String),
    uncertainties: (handoff.uncertainties ?? []).map(String),
    requestedNextAction: handoff.requestedNextAction ?? null,
    at,
  };
  recordEvent('handoff_emitted', {
    from: clean.from,
    to: clean.to,
    status: clean.status,
    factKeys: Object.keys(clean.facts),
  });
  return {...state, handoffs: [...(state.handoffs ?? []), clean], updatedAt: at};
}

/** 登记原始工件路径引用（报告/文件不塞进运行态正文，只存引用） */
export function attachArtifact(state, name, pathOrRef) {
  const at = new Date().toISOString();
  return {
    ...state,
    artifacts: {...(state.artifacts ?? {}), [String(name)]: {ref: pathOrRef, at}},
    updatedAt: at,
  };
}

/**
 * 应用层停机：进入 WAITING_FOR_APPROVAL，写入待审批单
 * @param {any} state
 * @param {{node?: string, reason?: string, riskLevel?: string, summary?: any, options?: string[], resumeNode?: string|null}} [opts]
 */
export function setWaitingApproval(
  state,
  {node, reason, riskLevel = 'high', summary = null, options = ['approve', 'reject'], resumeNode = null} = {},
) {
  const at = new Date().toISOString();
  const pendingApproval = {
    id: `apr_${state.runId}_${(state.approvals?.length ?? 0) + 1}`,
    node: node ?? state.currentNode,
    resumeNode: resumeNode ?? node ?? state.currentNode,
    reason: String(reason ?? '高风险或高消耗操作需要人工确认'),
    riskLevel,
    summary: redactSensitive(summary),
    options,
    requestedAt: at,
  };
  recordEvent('approval_requested', {
    approvalId: pendingApproval.id,
    node: pendingApproval.node,
    riskLevel,
    reason: pendingApproval.reason,
  });
  return {
    ...state,
    status: 'waiting_approval',
    pendingApproval,
    stopReason: 'waiting_approval',
    updatedAt: at,
  };
}

/**
 * 应用层恢复：收到人工决定，记录审批轨迹并准备从断点续跑
 * @param {any} state
 * @param {{approved?: boolean, actor?: string, note?: string|null, overrides?: any}} [opts]
 */
export function resolveApproval(state, {approved, actor = 'human', note = null, overrides = null} = {}) {
  if (state?.status !== 'waiting_approval' || !state.pendingApproval) {
    throw new Error(`当前运行 ${state?.runId ?? '?'} 不处于等待审批状态（status=${state?.status ?? 'unknown'}）`);
  }
  const at = new Date().toISOString();
  const decision = {
    ...state.pendingApproval,
    approved: Boolean(approved),
    actor: String(actor),
    note: note ? String(note) : null,
    overrides: overrides ? redactSensitive(overrides) : null,
    resolvedAt: at,
  };
  recordEvent('approval_received', {approvalId: decision.id, approved: decision.approved, actor: decision.actor});
  const base =
    overrides && typeof overrides === 'object'
      ? mergeFacts(state, overrides, {source: 'human_approval', node: decision.node})
      : state;
  return {
    ...base,
    status: decision.approved ? 'running' : 'escalated',
    pendingApproval: null,
    approvals: [...(state.approvals ?? []), decision],
    nextNode: decision.approved ? decision.resumeNode : null,
    stopReason: decision.approved ? null : 'approval_rejected',
    updatedAt: at,
  };
}

function checkpointFile(runId, dir = defaultStateDir()) {
  const safeId = String(runId ?? '').replace(/[^A-Za-z0-9._-]/g, '_');
  if (!safeId) throw new Error('runId 不能为空');
  return join(dir, `${safeId}.json`);
}

/** 持久化运行态检查点（自动脱敏，写入校验） */
export function saveCheckpoint(state, {dir = defaultStateDir()} = {}) {
  const v = validateRunState(state);
  if (!v.ok) throw new Error(`拒绝保存不合格的运行态：${v.errors.join('；')}`);
  const file = checkpointFile(state.runId, dir);
  mkdirSync(dirname(file), {recursive: true});
  const safe = redactSensitive(state);
  writeFileSync(file, `${JSON.stringify(safe, null, 2)}\n`);
  recordEvent('memory_written', {kind: 'checkpoint', runId: state.runId, status: state.status, file});
  return file;
}

/** 从检查点文件读回运行态并校验结构 */
export function loadCheckpoint(runId, {dir = defaultStateDir()} = {}) {
  const file = checkpointFile(runId, dir);
  if (!existsSync(file)) return null;
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  const v = validateRunState(parsed);
  if (!v.ok) throw new Error(`检查点文件损坏（${file}）：${v.errors.join('；')}`);
  return parsed;
}

/** 列出全部运行态检查点摘要（按更新时间倒序） */
export function listCheckpoints({dir = defaultStateDir(), status = null} = {}) {
  if (!existsSync(dir)) return [];
  const rows = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const st = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      if (status && st.status !== status) continue;
      rows.push({
        runId: st.runId,
        workflow: st.workflow,
        status: st.status,
        currentNode: st.currentNode,
        updatedAt: st.updatedAt,
        stopReason: st.stopReason ?? null,
        waitingApproval: Boolean(st.pendingApproval),
      });
    } catch {
      // 跳过损坏文件，不阻塞列表
    }
  }
  return rows.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
}

/** 删除指定运行态检查点（支持用户清理） */
export function deleteCheckpoint(runId, {dir = defaultStateDir()} = {}) {
  const file = checkpointFile(runId, dir);
  if (!existsSync(file)) return false;
  unlinkSync(file);
  return true;
}
