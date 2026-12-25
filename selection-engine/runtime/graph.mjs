// @ts-check
// runtime/graph.mjs — 轻量显式图引擎（Graph 层）
//
// 只做图最核心的五件事，零外部依赖：
//   1. 显式节点与边：节点分 code / retrieval / model / policy / tool / reviewer / approval；
//   2. 条件路由 + 允许清单校验：路由选出的下一跳必须在白名单与已注册节点内；
//   3. 扇出与扇入（fanOutJoin）：相互独立的只读分支并发跑、汇合后返回统一类型对象；
//   4. 应用层人在环：节点返回 waitForApproval 时真实停机并保存检查点，收到人工事件后 resumeGraph 续跑；
//   5. 节点间结构化交接 + 全程 Trace 事件记录 + maxSteps 防死循环护栏。
import {
  appendHandoff,
  attachArtifact,
  createRunState,
  defaultStateDir,
  loadCheckpoint,
  mergeFacts,
  resolveApproval,
  saveCheckpoint,
  setWaitingApproval,
} from './state.mjs';
import {finishTrace, getActiveTrace, recordEvent, startTrace} from './trace.mjs';

export const END = '__END__';

export const NODE_KINDS = Object.freeze(['code', 'retrieval', 'model', 'policy', 'tool', 'reviewer', 'approval']);

/**
 * 定义并校验一张工作流图（定义期即拦下断边、未知节点与缺函数）。
 * @param {{name:string, entry:string, nodes:Record<string, {kind:string, run:Function, about?:string}>, edges?:Record<string, string|{route:Function, allowlist:string[]}>, maxSteps?:number}} spec
 */
// 空对象是合法调用形态：下面会由 name / nodes / entry 的运行期校验拒绝。
export function defineGraph(spec = /** @type {any} */ ({})) {
  const {name, entry, nodes, edges = {}, maxSteps = 30} = spec;
  if (!name || typeof name !== 'string') throw new Error('defineGraph 需要 name');
  if (!nodes || typeof nodes !== 'object' || !Object.keys(nodes).length)
    throw new Error(`图 ${name} 的 nodes 不能为空`);
  if (!entry || !nodes[entry]) throw new Error(`图 ${name} 的入口节点不存在：${entry}`);
  if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 200)
    throw new Error(`图 ${name} 的 maxSteps 必须在 1–200 之间`);

  const nodeNames = new Set(Object.keys(nodes));
  for (const [nodeName, def] of Object.entries(nodes)) {
    if (!NODE_KINDS.includes(def?.kind)) {
      throw new Error(`图 ${name} 节点 ${nodeName} 的 kind 非法：${def?.kind}（允许：${NODE_KINDS.join(' / ')}）`);
    }
    if (typeof def.run !== 'function') throw new Error(`图 ${name} 节点 ${nodeName} 缺少 run 函数`);
  }
  for (const [from, edge] of Object.entries(edges)) {
    if (!nodeNames.has(from)) throw new Error(`图 ${name} 的边起点不存在：${from}`);
    if (typeof edge === 'string') {
      if (edge !== END && !nodeNames.has(edge)) throw new Error(`图 ${name} 的边终点不存在：${from} → ${edge}`);
    } else if (edge && typeof edge === 'object' && typeof edge.route === 'function') {
      if (!Array.isArray(edge.allowlist) || !edge.allowlist.length) {
        throw new Error(`图 ${name} 条件边 ${from} 必须显式提供非空 allowlist`);
      }
      for (const target of edge.allowlist) {
        if (target !== END && !nodeNames.has(target)) {
          throw new Error(`图 ${name} 条件边 ${from} allowlist 含未知节点：${target}`);
        }
      }
    } else {
      throw new Error(`图 ${name} 的边 ${from} 定义不合法（应为节点名或 {route, allowlist}）`);
    }
  }
  return Object.freeze({name, entry, nodes: Object.freeze({...nodes}), edges: Object.freeze({...edges}), maxSteps});
}

/**
 * 扇出与扇入：相互独立的读取分支受控并发执行，等待全部完成后汇合成带类型对象。
 * 注意：只用于真正无先后依赖的只读分支；遇到 BudgetExceeded 类错误时停止继续派发未开始分支。
 *
 * @param {Record<string, () => Promise<any>>} branches 具名只读分支映射
 * @param {{concurrency?:number, isStopError?:(err:any)=>boolean}} [opts]
 * @returns {Promise<{ok:boolean, values:Record<string, any>, errors:Array<{branch:string, error:string, stop:boolean}>, skipped:string[], completedCount:number, failedCount:number, budgetStopped:boolean}>}
 */
const STOP_ERROR_NAMES = new Set(['BudgetExceeded', 'CircuitOpenError', 'QuotaExceeded']);

export async function fanOutJoin(
  branches = {},
  {
    concurrency = 4,
    isStopError = (err) =>
      STOP_ERROR_NAMES.has(err?.name) || STOP_ERROR_NAMES.has(err?.constructor?.name) || Boolean(err?.quota),
  } = {},
) {
  const entries = Object.entries(branches).filter(([, fn]) => typeof fn === 'function');
  const limit = Math.max(1, Math.min(Number(concurrency) || 4, entries.length || 1));
  const values = {};
  const errors = [];
  const skipped = [];
  let cursor = 0;
  let budgetStopped = false;

  const worker = async () => {
    for (;;) {
      const idx = cursor;
      cursor += 1;
      if (idx >= entries.length) return;
      const [key, fn] = entries[idx];
      if (budgetStopped) {
        skipped.push(key);
        values[key] = null;
        continue;
      }
      try {
        values[key] = await fn();
      } catch (err) {
        const stop = Boolean(isStopError(err));
        if (stop) budgetStopped = true;
        errors.push({branch: key, error: String(err?.message ?? err).slice(0, 200), stop});
        values[key] = null;
      }
    }
  };

  await Promise.all(Array.from({length: limit}, () => worker()));
  const completedCount = entries.length - errors.length - skipped.length;
  return {
    ok: errors.length === 0 && skipped.length === 0,
    values,
    errors,
    skipped,
    completedCount,
    failedCount: errors.length,
    budgetStopped,
  };
}

function resolveNext(graph, nodeName, state, result) {
  const edge = graph.edges[nodeName];
  if (edge === undefined) {
    if (result?.next !== undefined) {
      if (result.next !== END && !graph.nodes[result.next]) {
        throw new Error(`图 ${graph.name} 节点 ${nodeName} 返回未知下一跳：${result.next}`);
      }
      return result.next;
    }
    return END;
  }
  if (typeof edge === 'string') return edge;
  const chosen = edge.route(state, result);
  if (!edge.allowlist.includes(chosen)) {
    throw new Error(
      `图 ${graph.name} 条件路由 ${nodeName} 返回了允许清单之外的目标：${chosen}（允许：${edge.allowlist.join(' / ')}）`,
    );
  }
  return chosen;
}

function initialStateFor(graph, opts) {
  if (opts.state) return {...opts.state, status: 'running'};
  return createRunState({
    workflow: graph.name,
    runId: opts.runId,
    traceId: opts.traceId,
    input: opts.input ?? {},
    facts: opts.facts ?? {},
    entryNode: graph.entry,
  });
}

function traceSessionFor(graph, state, opts, ownsTrace) {
  return (
    opts.traceSession ??
    (ownsTrace
      ? startTrace({runId: state.runId, traceId: state.traceId, label: `graph:${graph.name}`})
      : getActiveTrace())
  );
}

function abortRun({state, status, patch, stopReason, persist, stateDir, ownsTrace, traceSession, checkpointFile}) {
  state = {...state, status, ...patch, updatedAt: new Date().toISOString()};
  if (persist) checkpointFile = saveCheckpoint(state, {dir: stateDir});
  if (ownsTrace) finishTrace(status, {stopReason, session: traceSession});
  return {status: state.status, state, checkpointFile};
}

function applyNodeEffects(state, result, current, nodeDef) {
  if (result.facts) state = mergeFacts(state, result.facts, {source: nodeDef.kind, node: current});
  if (result.output !== undefined) state = {...state, outputs: {...state.outputs, [current]: result.output}};
  return state;
}

function applyNodeArtifacts(state, result) {
  if (result.artifact && typeof result.artifact === 'object') {
    for (const [k, v] of Object.entries(result.artifact)) state = attachArtifact(state, k, v);
  }
  return state;
}

function buildHandoff(result, current, nextNode) {
  return {
    from: current,
    to: result.handoff.to ?? (nextNode === END ? 'end' : nextNode),
    status: result.handoff.status ?? 'completed',
    facts: result.handoff.facts ?? {},
    evidence: result.handoff.evidence ?? [],
    uncertainties: result.handoff.uncertainties ?? [],
    requestedNextAction: result.handoff.requestedNextAction ?? (nextNode === END ? 'finish' : nextNode),
  };
}

function advanceCompletedState(state, {current, nodeDef, result, nextNode, ms}) {
  return {
    ...state,
    completedNodes: state.completedNodes.includes(current) ? state.completedNodes : [...state.completedNodes, current],
    nextNode,
    stopReason: result.stopReason ?? state.stopReason,
    history: [
      ...state.history,
      {node: current, kind: nodeDef.kind, ok: true, next: nextNode, ms, at: new Date().toISOString()},
    ],
    updatedAt: new Date().toISOString(),
  };
}

function finishCompletedRun(state, {persist, stateDir, ownsTrace, traceSession, checkpointFile}) {
  state = {
    ...state,
    status: 'completed',
    currentNode: END,
    nextNode: null,
    stopReason: state.stopReason ?? 'completed',
    updatedAt: new Date().toISOString(),
  };
  if (persist) checkpointFile = saveCheckpoint(state, {dir: stateDir});
  if (ownsTrace) finishTrace('completed', {stopReason: state.stopReason, session: traceSession});
  return {status: 'completed', state, checkpointFile};
}

/**
 * 运行一张工作流图（支持全新启动或从检查点 RunState 恢复）。
 *
 * @param {object} graph defineGraph 返回的图
 * @param {{input?:object, facts?:object, runId?:string, traceId?:string, state?:object, stateDir?:string, persist?:boolean, maxSteps?:number, traceSession?:object}} [opts]
 * @returns {Promise<{status:string, state:object, checkpointFile:string|null}>}
 */
export async function runGraph(graph, opts = {}) {
  const persist = Boolean(opts.persist);
  const stateDir = opts.stateDir ?? defaultStateDir();
  const maxSteps = Number.isInteger(opts.maxSteps) ? opts.maxSteps : graph.maxSteps;
  const ownsTrace = !opts.traceSession && !getActiveTrace();
  let state = initialStateFor(graph, opts);
  const traceSession = traceSessionFor(graph, state, opts, ownsTrace);
  state = {...state, status: 'running', updatedAt: new Date().toISOString()};

  let current = state.nextNode ?? graph.entry;
  let stepsExecuted = 0;
  let checkpointFile = null;

  while (current && current !== END) {
    if (stepsExecuted >= maxSteps) {
      return abortRun({
        state,
        status: 'escalated',
        patch: {currentNode: current, nextNode: current, stopReason: 'max_graph_steps'},
        stopReason: 'max_graph_steps',
        persist,
        stateDir,
        ownsTrace,
        traceSession,
        checkpointFile,
      });
    }

    const nodeDef = graph.nodes[current];
    if (!nodeDef) {
      return abortRun({
        state,
        status: 'failed',
        patch: {currentNode: current, stopReason: 'unknown_node', error: `未知节点：${current}`},
        stopReason: 'unknown_node',
        persist,
        stateDir,
        ownsTrace,
        traceSession,
        checkpointFile,
      });
    }

    const t0 = Date.now();
    state = {...state, currentNode: current, updatedAt: new Date().toISOString()};
    recordEvent('node_started', {workflow: graph.name, node: current, kind: nodeDef.kind}, {session: traceSession});

    let result;
    try {
      result = (await nodeDef.run(state, {node: current, graph: graph.name, traceSession})) ?? {};
    } catch (err) {
      const msg = String(err?.message ?? err).slice(0, 300);
      recordEvent(
        'node_completed',
        {workflow: graph.name, node: current, ok: false, ms: Date.now() - t0, error: msg},
        {session: traceSession},
      );
      return abortRun({
        state,
        status: 'failed',
        patch: {
          stopReason: 'node_error',
          error: `${current}: ${msg}`,
          history: [
            ...state.history,
            {
              node: current,
              kind: nodeDef.kind,
              ok: false,
              ms: Date.now() - t0,
              error: msg,
              at: new Date().toISOString(),
            },
          ],
        },
        stopReason: 'node_error',
        persist,
        stateDir,
        ownsTrace,
        traceSession,
        checkpointFile,
      });
    }

    // 应用层真停机：节点请求人工审批 → 落盘检查点并立刻返回 waiting_approval
    if (result.waitForApproval) {
      const apr =
        typeof result.waitForApproval === 'object' ? result.waitForApproval : {reason: String(result.waitForApproval)};
      state = applyNodeEffects(state, result, current, nodeDef);
      state = setWaitingApproval(state, {
        node: current,
        resumeNode: apr.resumeNode ?? current,
        reason: apr.reason,
        riskLevel: apr.riskLevel ?? 'high',
        summary: apr.summary ?? null,
        options: apr.options ?? ['approve', 'reject'],
      });
      state = {
        ...state,
        history: [
          ...state.history,
          {
            node: current,
            kind: nodeDef.kind,
            ok: true,
            paused: true,
            ms: Date.now() - t0,
            at: new Date().toISOString(),
          },
        ],
      };
      if (persist || opts.stateDir) checkpointFile = saveCheckpoint(state, {dir: stateDir});
      recordEvent(
        'node_completed',
        {workflow: graph.name, node: current, ok: true, paused: true, ms: Date.now() - t0},
        {session: traceSession},
      );
      return {status: 'waiting_approval', state, checkpointFile};
    }

    state = applyNodeEffects(state, result, current, nodeDef);
    state = applyNodeArtifacts(state, result);

    let nextNode;
    try {
      nextNode = resolveNext(graph, current, state, result);
    } catch (err) {
      const msg = String(err?.message ?? err).slice(0, 300);
      return abortRun({
        state,
        status: 'failed',
        patch: {stopReason: 'invalid_route', error: msg},
        stopReason: 'invalid_route',
        persist,
        stateDir,
        ownsTrace,
        traceSession,
        checkpointFile,
      });
    }

    if (result.handoff) {
      state = appendHandoff(state, buildHandoff(result, current, nextNode));
    }

    const ms = Date.now() - t0;
    recordEvent(
      'node_completed',
      {workflow: graph.name, node: current, ok: true, next: nextNode, ms},
      {session: traceSession},
    );
    recordEvent('route_selected', {workflow: graph.name, from: current, to: nextNode}, {session: traceSession});

    state = advanceCompletedState(state, {current, nodeDef, result, nextNode, ms});
    if (persist) checkpointFile = saveCheckpoint(state, {dir: stateDir});

    stepsExecuted += 1;
    current = nextNode;
  }

  return finishCompletedRun(state, {persist, stateDir, ownsTrace, traceSession, checkpointFile});
}

/**
 * 从已落盘检查点恢复图执行（收到人工审批决定后从断点续跑，不重跑已完成节点）。
 */
export async function resumeGraph(
  graph,
  runId,
  approvalDecision,
  {stateDir = defaultStateDir(), persist = true, traceSession = undefined} = {},
) {
  const loaded = loadCheckpoint(runId, {dir: stateDir});
  if (!loaded) throw new Error(`找不到运行态检查点：${runId}`);
  const nextState = resolveApproval(loaded, approvalDecision);
  if (nextState.status !== 'running') {
    const checkpointFile = persist ? saveCheckpoint(nextState, {dir: stateDir}) : null;
    return {status: nextState.status, state: nextState, checkpointFile};
  }
  return runGraph(graph, {state: nextState, stateDir, persist, traceSession});
}
