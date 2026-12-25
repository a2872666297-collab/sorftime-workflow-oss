// @ts-check
// runtime/bounded-loop.mjs — 有界循环引擎（Bounded Loop 七道护栏）
//
// 每个迭代改进循环都必须同时受七道确定性边界约束：
//   1. maxIterations       轮次上限（到顶必停）
//   2. maxDurationMs       总时长上限（超时必停）
//   3. maxCost             成本/调用上限（超额必停）
//   4. maxTokens           token 上限（超限必停）
//   5. evaluator           外部客观成功判据（模型不能给自己打分）
//   6. actionAllowlist     动作允许清单（越权动作直接拦下，不执行）
//   7. maxRepeatedFailures 重复失败停机规则 + escalateToHuman 人工升级出口
import {recordEvent} from './trace.mjs';

export class LoopBudgetError extends Error {
  constructor(message, {code = 'LOOP_BUDGET', stopReason = 'invalid_budget'} = {}) {
    super(message);
    this.name = 'LoopBudgetError';
    this.code = code;
    this.stopReason = stopReason;
  }
}

/** 校验预算配置：防止无界循环悄悄上线 */
export function validateLoopBudget(budget = {}) {
  const maxIterations = Number(budget.maxIterations);
  const maxDurationMs = Number(budget.maxDurationMs);
  if (!Number.isInteger(maxIterations) || maxIterations < 1 || maxIterations > 100) {
    throw new LoopBudgetError(`maxIterations 必须是 1–100 的整数，收到：${budget.maxIterations}`);
  }
  if (!Number.isFinite(maxDurationMs) || maxDurationMs <= 0) {
    throw new LoopBudgetError(`maxDurationMs 必须是正数毫秒，收到：${budget.maxDurationMs}`);
  }
  const maxCost = budget.maxCost === undefined || budget.maxCost === null ? Infinity : Number(budget.maxCost);
  if (maxCost <= 0 || Number.isNaN(maxCost)) {
    throw new LoopBudgetError(`maxCost 必须为正数或不限，收到：${budget.maxCost}`);
  }
  const maxTokens = budget.maxTokens === undefined || budget.maxTokens === null ? Infinity : Number(budget.maxTokens);
  if (maxTokens <= 0 || Number.isNaN(maxTokens)) {
    throw new LoopBudgetError(`maxTokens 必须为正数或不限，收到：${budget.maxTokens}`);
  }
  const maxRepeatedFailures = budget.maxRepeatedFailures === undefined ? 2 : Number(budget.maxRepeatedFailures);
  if (!Number.isInteger(maxRepeatedFailures) || maxRepeatedFailures < 1) {
    throw new LoopBudgetError(`maxRepeatedFailures 必须是正整数，收到：${budget.maxRepeatedFailures}`);
  }
  return {maxIterations, maxDurationMs, maxCost, maxTokens, maxRepeatedFailures};
}

/** 构建标准化人工升级交接单（循环到顶或连败时不静默糊弄，带齐状态交给人） */
export function buildEscalation({task, stopReason, attempts, cost, tokens, durationMs, lastFailure, history, state}) {
  return {
    escalated: true,
    stopReason,
    task: typeof task === 'string' ? task : (task?.id ?? task?.name ?? 'unnamed-task'),
    attempts,
    usage: {cost, tokens, durationMs},
    lastFailure: lastFailure ?? null,
    recentSteps: history.slice(-3).map((h) => ({
      attempt: h.attempt,
      action: h.action?.name ?? null,
      ok: h.evaluation?.passed ?? false,
      failureSig: h.failureSig ?? null,
      reasons: h.evaluation?.reasons ?? [],
    })),
    stateSnapshot: state,
    recommendedHumanAction:
      stopReason === 'repeated_failure'
        ? '同一错误连续重复，请人工检查输入参数、工具可用性或调整策略后再继续'
        : stopReason === 'action_not_allowed'
          ? '提议了允许清单之外的动作，请人工核查越权原因与策略边界'
          : '已达循环预算上限仍未通过客观验收，请人工复核已收集证据决定是否提高预算或改走人工路径',
  };
}

/**
 * 执行一个带七道护栏的有界循环：Plan/Act → Validate → Execute → Observe → Evaluate → Improve/Stop。
 *
 * @param {object} cfg
 * @param {any} cfg.task 任务定义
 * @param {object} cfg.budget {maxIterations, maxDurationMs, maxCost?, maxTokens?, maxRepeatedFailures?}
 * @param {string[]|Set<string>} cfg.actionAllowlist 允许执行的动作名白名单（必填，非空）
 * @param {(ctx:{task:any, state:object, attempt:number, history:object[]})=>Promise<{action:{name:string, args?:object}, cost?:number, tokens?:number, rationale?:string}>} cfg.propose
 * @param {(action:{name:string, args?:object}, ctx:{task:any, state:object, attempt:number})=>Promise<{ok?:boolean, output?:any, cost?:number, tokens?:number, error?:string}>} cfg.execute
 * @param {(ctx:{task:any, state:object, proposal:object, observation:object, attempt:number})=>Promise<{passed:boolean, score?:number, reasons?:string[], failureSig?:string}>|{passed:boolean, score?:number, reasons?:string[], failureSig?:string}} cfg.evaluator
 * @param {(state:object, step:object)=>object} [cfg.reduceState] 自定义状态归约函数
 * @param {object} [cfg.initialState] 初始状态
 * @param {() => number} [cfg.now] 时钟注入（方便离线测试）
 * @param {object|null} [cfg.traceSession] 可选追踪会话
 */
// 空对象是合法调用形态：下面会由 validateLoopBudget / propose / execute 的运行期校验拒绝。
export async function runBoundedLoop(cfg = /** @type {any} */ ({})) {
  const {
    task,
    budget: rawBudget,
    actionAllowlist,
    propose,
    execute,
    evaluator,
    reduceState = (prev, step) => ({...prev, lastObservation: step.observation, lastScore: step.evaluation}),
    initialState = {},
    now = () => Date.now(),
    traceSession = undefined,
  } = cfg;

  const budget = validateLoopBudget(rawBudget);
  const allowSet = new Set(
    Array.isArray(actionAllowlist) ? actionAllowlist : actionAllowlist instanceof Set ? [...actionAllowlist] : [],
  );
  if (!allowSet.size) throw new LoopBudgetError('actionAllowlist 不能为空：必须显式声明允许的动作白名单');
  if (typeof propose !== 'function') throw new LoopBudgetError('runBoundedLoop 缺少 propose 函数');
  if (typeof execute !== 'function') throw new LoopBudgetError('runBoundedLoop 缺少 execute 函数');
  if (typeof evaluator !== 'function') throw new LoopBudgetError('runBoundedLoop 缺少外部 evaluator 函数');

  const t0 = now();
  let state = {...initialState};
  let totalCost = 0;
  let totalTokens = 0;
  let repeatedFailures = 0;
  let lastFailureSig = null;
  let stopReason = 'max_iterations';
  const history = [];

  for (let attempt = 1; attempt <= budget.maxIterations; attempt += 1) {
    if (now() - t0 >= budget.maxDurationMs) {
      stopReason = 'max_duration';
      break;
    }
    if (totalCost >= budget.maxCost) {
      stopReason = 'max_cost';
      break;
    }
    if (totalTokens >= budget.maxTokens) {
      stopReason = 'max_tokens';
      break;
    }

    const proposal = await propose({task, state, attempt, history});
    totalCost += Number(proposal?.cost) || 0;
    totalTokens += Number(proposal?.tokens) || 0;
    const action = proposal?.action ?? null;
    const actionName = String(action?.name ?? '');

    recordEvent('tool_requested', {attempt, action: actionName, args: action?.args ?? null}, {session: traceSession});

    // 白名单护栏：未在允许清单内的动作，绝不执行
    if (!actionName || !allowSet.has(actionName)) {
      const failureSig = `disallowed_action:${actionName || 'empty'}`;
      recordEvent(
        'tool_validated',
        {attempt, action: actionName, allowed: false, reason: '不在动作允许清单内'},
        {session: traceSession},
      );
      const step = {
        attempt,
        action,
        observation: {ok: false, blocked: true, error: `动作不在允许清单内：${actionName || '(空)'}`},
        evaluation: {passed: false, score: 0, reasons: [`越权动作被拦截：${actionName || '(空)'}`], failureSig},
        failureSig,
      };
      history.push(step);
      state = reduceState(state, step);
      stopReason = 'action_not_allowed';
      break;
    }
    recordEvent('tool_validated', {attempt, action: actionName, allowed: true}, {session: traceSession});

    let observation;
    try {
      observation = await execute(action, {task, state, attempt});
      totalCost += Number(observation?.cost) || 0;
      totalTokens += Number(observation?.tokens) || 0;
      recordEvent(
        'tool_completed',
        {attempt, tool: actionName, ok: observation?.ok !== false},
        {session: traceSession},
      );
    } catch (err) {
      const msg = String(err?.message ?? err).slice(0, 200);
      observation = {ok: false, error: msg};
      recordEvent('tool_completed', {attempt, tool: actionName, ok: false, error: msg}, {session: traceSession});
    }

    const evaluation = (await evaluator({task, state, proposal, observation, attempt})) ?? {
      passed: false,
      reasons: ['评估器未返回结果'],
    };
    const failureSig = evaluation.passed
      ? null
      : String(evaluation.failureSig ?? observation?.error ?? evaluation.reasons?.[0] ?? 'unknown_failure');
    recordEvent(
      'evaluation_completed',
      {attempt, passed: Boolean(evaluation.passed), score: evaluation.score ?? null, failureSig},
      {session: traceSession},
    );

    const step = {attempt, proposal, action, observation, evaluation, failureSig};
    history.push(step);
    state = reduceState(state, step);

    if (evaluation.passed) {
      return {
        status: 'completed',
        passed: true,
        stopReason: 'passed',
        attempts: attempt,
        usage: {cost: totalCost, tokens: totalTokens, durationMs: now() - t0},
        state,
        history,
        escalation: null,
      };
    }

    // 重复失败停机规则：同一失败信号连续出现达阈值，立刻停并升级人工
    if (failureSig && failureSig === lastFailureSig) {
      repeatedFailures += 1;
    } else {
      lastFailureSig = failureSig;
      repeatedFailures = 1;
    }
    if (repeatedFailures >= budget.maxRepeatedFailures) {
      stopReason = 'repeated_failure';
      break;
    }
    if (totalCost >= budget.maxCost) {
      stopReason = 'max_cost';
      break;
    }
    if (totalTokens >= budget.maxTokens) {
      stopReason = 'max_tokens';
      break;
    }
    if (now() - t0 >= budget.maxDurationMs) {
      stopReason = 'max_duration';
      break;
    }
  }

  const durationMs = now() - t0;
  const escalation = buildEscalation({
    task,
    stopReason,
    attempts: history.length,
    cost: totalCost,
    tokens: totalTokens,
    durationMs,
    lastFailure: lastFailureSig,
    history,
    state,
  });
  recordEvent(
    'run_escalated',
    {stopReason, attempts: history.length, lastFailure: lastFailureSig},
    {session: traceSession},
  );
  return {
    status: 'escalated',
    passed: false,
    stopReason,
    attempts: history.length,
    usage: {cost: totalCost, tokens: totalTokens, durationMs},
    state,
    history,
    escalation,
  };
}
