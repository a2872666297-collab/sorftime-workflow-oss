// @ts-check
// runtime/trace.mjs — 运行期可观测性：统一事件流追踪（Harness 观测底座）
//
// 职责：把一次运行里的"启动 / 路由 / 节点流转 / 模型调用 / 工具校验与执行 / 人工审批 / 评估 / 结束"
// 串在同一条 run_id + trace_id 下，并自动对参数里的密钥/令牌脱敏。
// 纪律：绝不把密钥或未脱敏敏感字段写入追踪日志。

import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash, randomBytes} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
import {appendFileSync, existsSync, mkdirSync, readFileSync} from 'node:fs';

// @ts-check
export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');
/** 标准最小事件集（排错、轨迹评估、审核共用） */
export const TRACE_EVENTS = Object.freeze([
  'run_started',
  'context_loaded',
  'route_selected',
  'node_started',
  'node_completed',
  'span_started',
  'span_completed',
  'model_called',
  'model_retry',
  'tool_requested',
  'tool_validated',
  'tool_completed',
  'handoff_emitted',
  'approval_requested',
  'approval_received',
  'memory_written',
  'evaluation_completed',
  'run_completed',
  'run_failed',
  'run_escalated',
]);
export const SENSITIVE_KEY_RE =
  /^(authorization|api[_-]?key|secret|password|passwd|cookie|token|credential|bearer|private[_-]?key)$|(authorization|api[_-]?key|secret|password|passwd|cookie|credential|private[_-]?key|(?:access|refresh|auth|api|session|csrf|id|bearer|client)[_-]?token)/i;
export const SENSITIVE_VAL_RE =
  /(Bearer\s+[A-Za-z0-9._~+/=-]{8,}|Basic\s+[A-Za-z0-9+/=]{8,}|sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{10,})/g;
/** 递归脱敏：密钥字段一律替换为 [REDACTED]，字符串中的令牌片段也同步遮蔽 */
export function redactSensitive(value, depth = 0) {
  if (depth > 6) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    const masked = value.replace(SENSITIVE_VAL_RE, '[REDACTED]');
    return masked.length > 500 ? `${masked.slice(0, 500)}…` : masked;
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactSensitive(item, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : redactSensitive(v, depth + 1);
  }
  return out;
}
export function newRunId(prefix = 'run') {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:.TZ]/g, '')
    .slice(0, 14);
  return `${prefix}_${stamp}_${randomBytes(3).toString('hex')}`;
}
export function newTraceId() {
  return `tr_${randomBytes(6).toString('hex')}`;
}
/** 一段可计时的子步骤的 Span id（16 位十六进制，和 OTel 一致） */
export function newSpanId() {
  return randomBytes(8).toString('hex');
}
export const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
/**
 * 解析 W3C Trace Context 的 traceparent（OTel 跨进程同款格式）。
 * @param {string|undefined} header
 * @returns {{traceId:string, parentSpanId:string, flags:string}|null}
 */
export function parseTraceparent(header) {
  if (typeof header !== 'string') return null;
  const m = TRACEPARENT_RE.exec(header.trim().toLowerCase());
  if (!m || m[1] === '0'.repeat(32) || m[2] === '0'.repeat(16)) return null;
  return {traceId: m[1], parentSpanId: m[2], flags: m[3]};
}
/**
 * 父进程通过环境变量传给子进程的关联 traceId（我们自己 fork 时写入）。
 * @param {Record<string,string|undefined>} [env]
 */
export function inheritedTraceId(env = process.env) {
  const id = env.SORFTIME_TRACE_ID;
  return typeof id === 'string' && /^tr_[0-9a-f]{12}$/.test(id) ? id : null;
}
/** @param {string} traceId */
export function otelTraceIdFromTraceId(traceId) {
  return createHash('sha256').update(String(traceId)).digest('hex').slice(0, 32);
}
/** @param {string} runId */
export function otelSpanIdFromRunId(runId) {
  return createHash('sha256').update(String(runId)).digest('hex').slice(0, 16);
}
/**
 * 返回当前追踪的 OTel 关联字段（不存在会话则 null）。
 * @param {any} [session]
 */
export function getTraceContext(session = active) {
  if (!session) return null;
  const otelTraceId = session.otelTraceId ?? otelTraceIdFromTraceId(session.traceId);
  const spanId = session.spanId ?? otelSpanIdFromRunId(session.runId);
  return {
    traceId: session.traceId,
    otelTraceId,
    spanId,
    parentSpanId: session.parentSpanId ?? null,
    traceparent: `00-${otelTraceId}-${spanId}-01`,
  };
}
/**
 * 给子进程合并环境变量用：没有活跃会话但有父 traceparent 时原样透传。
 * @param {any} [session]
 * @returns {Record<string,string>}
 */
export function traceChildEnv(session = active) {
  /** @type {Record<string,string>} */
  const env = {};
  if (session) {
    const ctx = getTraceContext(session);
    if (ctx) {
      env.TRACEPARENT = ctx.traceparent;
      env.SORFTIME_TRACE_ID = ctx.traceId;
      return env;
    }
  }
  const traceparent = process.env.TRACEPARENT;
  if (traceparent && parseTraceparent(traceparent)) env.TRACEPARENT = traceparent;
  const inherited = inheritedTraceId();
  if (inherited) env.SORFTIME_TRACE_ID = inherited;
  return env;
}
export function defaultTraceDir() {
  return process.env.SORFTIME_TRACE_DIR ?? join(repoRoot, 'out/audit/traces');
}
/** 当前进程内活跃的追踪会话 */
export let active = null;
/** 当前异步调用链的 Span；用 AsyncLocalStorage 隔离并发任务，互相不串父级 */
export const spanContext = new AsyncLocalStorage();
/** @type {Set<any>} */
export const openSessions = new Set();
export let exitHookInstalled = false;
export function installExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', (code) => {
    for (const session of [...openSessions]) {
      try {
        finishTrace(code === 0 ? 'completed' : 'failed', {
          stopReason: session.stopReason ?? (code === 0 ? 'process_exit' : 'process_exit_error'),
          session,
        });
      } catch {
        // 进程退出阶段只做尽力收尾，写不进去也不能改变退出码
      }
    }
  });
}
/**
 * 开启一条新的运行追踪。
 * @param {{runId?:string, traceId?:string, label?:string, version?:object, persist?:boolean, file?:string|null, dir?:string|null, meta?:object}} [opts]
 */
export function startTrace(opts = {}) {
  const inheritedParent = parseTraceparent(process.env.TRACEPARENT);
  const runId = opts.runId ?? newRunId();
  const traceId = opts.traceId ?? inheritedTraceId() ?? newTraceId();
  const otelTraceId = inheritedParent?.traceId ?? otelTraceIdFromTraceId(traceId);
  const spanId = otelSpanIdFromRunId(runId);
  const persist = Boolean(opts.persist || opts.file || opts.dir);
  const file = opts.file ?? (persist ? join(opts.dir ?? defaultTraceDir(), `${runId}.jsonl`) : null);
  const session = {
    runId,
    traceId,
    otelTraceId,
    spanId,
    parentSpanId: inheritedParent?.parentSpanId ?? null,
    label: String(opts.label ?? 'unnamed'),
    version: opts.version ? redactSensitive(opts.version) : null,
    startedAt: new Date().toISOString(),
    startedAtMs: Date.now(),
    endedAt: null,
    status: 'running',
    stopReason: null,
    persist,
    file,
    seq: 0,
    events: [],
  };
  active = session;
  openSessions.add(session);
  installExitHook();
  recordEvent(
    'run_started',
    {meta: opts.meta ?? null, version: session.version, otelTraceId, spanId, parentSpanId: session.parentSpanId},
    {session},
  );
  return session;
}
export function getActiveTrace() {
  return active;
}
/** 当前异步调用链上正在执行的 Span（没有就 null） */
export function getCurrentSpan(session = active) {
  const span = spanContext.getStore();
  return span && (!session || span.session === session) ? span : null;
}
export function makeSpan(name) {
  const session = active;
  if (!session) return null;
  const parent = spanContext.getStore() ?? null;
  return {
    name: String(name),
    spanId: newSpanId(),
    parentSpanId: parent?.spanId ?? session.spanId ?? null,
    session,
    startedAt: new Date().toISOString(),
    startedAtMs: Date.now(),
    previous: parent,
  };
}
export function finishSpanEvent(span, {status = 'ok', data = {}} = {}) {
  return recordEvent(
    'span_completed',
    {name: span.name, status, durationMs: Math.max(0, Date.now() - span.startedAtMs), ...data},
    {session: span.session, span},
  );
}
/**
 * 开一段可计时的阶段 Span，并把它挂到当前 Span（或整轮根 Span）下面。
 * 与 beginSpan/endSpan 配套用于已经写好的线性主流程；新代码优先用 withSpan 自动收尾。
 * @param {string} name
 * @param {Record<string, unknown>} [data]
 */
export function beginSpan(name, data = {}) {
  const span = makeSpan(name);
  if (!span) return null;
  spanContext.enterWith(span);
  recordEvent(
    'span_started',
    {name: span.name, parentSpanId: span.parentSpanId, ...data},
    {session: span.session, span},
  );
  return span;
}
/**
 * 收一段阶段 Span（beginSpan 的配套），恢复父级 Span 上下文。
 * @param {any} span
 * @param {{status?: 'ok'|'error', data?: Record<string, unknown>}} [opts]
 */
export function endSpan(span, {status = 'ok', data = {}} = {}) {
  if (!span) return null;
  const ev = finishSpanEvent(span, {status, data});
  if (spanContext.getStore() === span) spanContext.enterWith(span.previous ?? undefined);
  return ev;
}
/** 向活跃追踪（或指定 session）追加一条事件 */
export function recordEvent(event, data = {}, opts = {}) {
  const session = opts.session ?? active;
  if (!session) return null;
  session.seq += 1;
  const current = opts.span ?? getCurrentSpan(session);
  const entry = {
    at: new Date().toISOString(),
    seq: session.seq,
    runId: session.runId,
    traceId: session.traceId,
    spanId: current?.spanId ?? session.spanId ?? null,
    ...(current ? {parentSpanId: current.parentSpanId ?? null, spanName: current.name} : {}),
    label: session.label,
    event: String(event),
    ms: opts.ms !== undefined ? opts.ms : Date.now() - session.startedAtMs,
    data: redactSensitive(data),
  };
  session.events.push(entry);
  if (session.persist && session.file) {
    try {
      mkdirSync(dirname(session.file), {recursive: true});
      appendFileSync(session.file, `${JSON.stringify(entry)}\n`);
    } catch {
      // 追踪落盘失败不能拖垮主流程
    }
  }
  return entry;
}
/** 结束追踪：只认 completed / failed / escalated 三种终态 */
export function finishTrace(status = 'completed', {stopReason = null, summary = null, session = active} = {}) {
  if (!session) return null;
  const normalized = status === 'failed' ? 'failed' : status === 'escalated' ? 'escalated' : 'completed';
  session.status = normalized;
  session.stopReason = stopReason;
  session.endedAt = new Date().toISOString();
  const eventName =
    normalized === 'failed' ? 'run_failed' : normalized === 'escalated' ? 'run_escalated' : 'run_completed';
  recordEvent(eventName, {stopReason, summary, durationMs: Date.now() - session.startedAtMs}, {session});
  openSessions.delete(session);
  return summarizeTrace(session);
}
/** 从 JSONL 文件读回追踪事件（坏行跳过并计数） */
export function readTraceFile(file) {
  if (!file || !existsSync(file)) return {events: [], bad: 0};
  const events = [];
  let bad = 0;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try {
      events.push(JSON.parse(s));
    } catch {
      bad += 1;
    }
  }
  return {events, bad};
}
/** 汇总一条追踪：事件数、工具调用数、模型调用数、失败数、耗时、停机原因 */
export function summarizeTrace(sessionOrEvents) {
  const isSession = sessionOrEvents && !Array.isArray(sessionOrEvents) && Array.isArray(sessionOrEvents.events);
  const events = isSession ? sessionOrEvents.events : Array.isArray(sessionOrEvents) ? sessionOrEvents : [];
  const byEvent = {};
  let toolCalls = 0;
  let toolFailed = 0;
  let modelCalls = 0;
  let localTokens = 0;
  const toolsUsed = [];
  for (const e of events) {
    byEvent[e.event] = (byEvent[e.event] ?? 0) + 1;
    if (e.event === 'tool_completed') {
      toolCalls += 1;
      if (e.data?.ok === false) toolFailed += 1;
      if (e.data?.tool) toolsUsed.push(String(e.data.tool));
    }
    if (e.event === 'model_called') {
      modelCalls += 1;
      localTokens += (Number(e.data?.promptTokens) || 0) + (Number(e.data?.evalTokens) || 0);
    }
  }
  const last = events.at(-1) ?? null;
  const first = events[0] ?? null;
  return {
    runId: isSession ? sessionOrEvents.runId : (first?.runId ?? null),
    traceId: isSession ? sessionOrEvents.traceId : (first?.traceId ?? null),
    label: isSession ? sessionOrEvents.label : (first?.label ?? null),
    status: isSession
      ? sessionOrEvents.status
      : last?.event === 'run_failed'
        ? 'failed'
        : last?.event === 'run_escalated'
          ? 'escalated'
          : last?.event === 'run_completed'
            ? 'completed'
            : 'running',
    stopReason: isSession ? sessionOrEvents.stopReason : (last?.data?.stopReason ?? null),
    eventCount: events.length,
    byEvent,
    toolCalls,
    toolFailed,
    toolsUsed,
    modelCalls,
    localTokens,
    durationMs: isSession ? Date.now() - sessionOrEvents.startedAtMs : (last?.ms ?? 0),
    file: isSession ? sessionOrEvents.file : null,
  };
}

// @ts-check
/**
 * 跑一段代码并自动开/收 Span；回调里的工具/模型事件会自动挂到这段 Span 上。
 * @template T
 * @param {string} name
 * @param {Record<string, unknown>} data
 * @param {() => Promise<T>|T} fn
 * @returns {Promise<T>}
 */
export async function withSpan(name, data, fn) {
  const span = makeSpan(name);
  if (!span) return fn();
  return spanContext.run(span, async () => {
    recordEvent(
      'span_started',
      {name: span.name, parentSpanId: span.parentSpanId, ...data},
      {session: span.session, span},
    );
    try {
      const result = await fn();
      finishSpanEvent(span, {status: 'ok'});
      return result;
    } catch (err) {
      finishSpanEvent(span, {status: 'error', data: {error: String(err?.message ?? err).slice(0, 300)}});
      throw err;
    }
  });
}
/** 额度/时长/连败等护栏在抛出前把停止原因记到当前追踪会话，进程退出时能带上终态原因 */
/** @param {string|null} reason @param {any} [session] */
export function setTraceStopReason(reason, session = active) {
  if (session) session.stopReason = reason ?? null;
}
/** 读取当前或指定追踪的事件数组副本 */
export function getTraceEvents(session = active) {
  return session ? [...session.events] : [];
}
