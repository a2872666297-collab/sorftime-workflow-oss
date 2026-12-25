// runtime-trace-and-loop.test.mjs — 第 1 步验证：统一 Trace 追踪 + Bounded Loop 七道护栏 + budget/local 连败熔断与上限
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {readFileSync, writeFileSync} from 'node:fs';
import {offlineEnv, fakeMcp} from './_offline.mjs';

const tmp = offlineEnv();
const {startTrace, recordEvent, finishTrace, getTraceEvents, readTraceFile, redactSensitive, summarizeTrace} =
  await import('../runtime/trace.mjs');
const {runBoundedLoop, validateLoopBudget, LoopBudgetError} = await import('../runtime/bounded-loop.mjs');
const {startRun, guardedCall, stats, BudgetExceeded, CircuitOpenError} = await import('../platforms/core/budget.mjs');
const {askLocal, LOCAL_MODEL} = await import('../platforms/core/local.mjs');

test('Trace 脱敏：密钥字段与 Bearer/sk- 令牌绝不落盘', () => {
  const cleaned = redactSensitive({
    Authorization: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload',
    apiKey: 'secret-123',
    note: 'raw sk-abc1234567890xyz and safe text',
    nested: {cookie: 'sid=999', ok: 42},
  });
  assert.equal(cleaned.Authorization, '[REDACTED]');
  assert.equal(cleaned.apiKey, '[REDACTED]');
  assert.equal(cleaned.nested.cookie, '[REDACTED]');
  assert.equal(cleaned.nested.ok, 42);
  assert.ok(!cleaned.note.includes('sk-abc1234567890xyz'));
  assert.ok(cleaned.note.includes('[REDACTED]'));
});

test('Trace 全生命周期落盘与汇总：run_id / trace_id 串联事件流', () => {
  const file = join(tmp, 'trace-life.jsonl');
  const sess = startTrace({label: 'trace-demo', file, version: {engine: 'v1'}});
  recordEvent('route_selected', {stages: [1]}, {session: sess});
  recordEvent('tool_requested', {tool: 'category_report', args: {token: 'secret-val', nodeId: '123'}}, {session: sess});
  recordEvent('tool_completed', {tool: 'category_report', ok: true, ms: 45}, {session: sess});
  const sum = finishTrace('completed', {stopReason: 'done', session: sess});

  assert.equal(sum.status, 'completed');
  assert.equal(sum.toolCalls, 1);
  assert.equal(sum.toolFailed, 0);
  const rawText = readFileSync(file, 'utf8');
  assert.ok(!rawText.includes('secret-val'), '敏感字段严禁落盘');
  const parsed = readTraceFile(file);
  assert.equal(parsed.bad, 0);
  assert.equal(parsed.events.length, 5);
  assert.ok(parsed.events.every((e) => e.runId === sess.runId && e.traceId === sess.traceId));
});

test('Bounded Loop：满足客观评估即停，不浪费多余轮次', async () => {
  const res = await runBoundedLoop({
    task: 'refine-query',
    budget: {maxIterations: 5, maxDurationMs: 5000, maxCost: 10, maxRepeatedFailures: 2},
    actionAllowlist: ['search', 'refine'],
    propose: async ({attempt}) => ({
      action: {name: attempt === 1 ? 'search' : 'refine', args: {attempt}},
      cost: 1,
      tokens: 50,
    }),
    execute: async (action) => ({ok: true, output: {count: action.args.attempt * 3}, cost: 1}),
    evaluator: ({observation}) => ({passed: observation.output.count >= 6, score: observation.output.count / 6}),
  });
  assert.equal(res.status, 'completed');
  assert.equal(res.passed, true);
  assert.equal(res.attempts, 2);
  assert.equal(res.stopReason, 'passed');
  assert.equal(res.usage.cost, 4);
  assert.equal(res.escalation, null);
});

test('Bounded Loop：越权动作（不在 allowlist）立刻拦截，绝不调用 execute 并升级人工', async () => {
  let executed = 0;
  const res = await runBoundedLoop({
    task: 'safe-only',
    budget: {maxIterations: 3, maxDurationMs: 5000},
    actionAllowlist: ['read_market'],
    propose: async () => ({action: {name: 'delete_listing', args: {id: 'B01'}}}),
    execute: async () => {
      executed += 1;
      return {ok: true};
    },
    evaluator: () => ({passed: true}),
  });
  assert.equal(executed, 0, '越权动作绝对不能执行');
  assert.equal(res.status, 'escalated');
  assert.equal(res.stopReason, 'action_not_allowed');
  assert.equal(res.escalation.escalated, true);
});

test('Bounded Loop：连续重复失败触发熔断、时长/成本/Token 上限均生效', async () => {
  // 1) 连续相同失败 2 次即停（不跑完 5 轮）
  const rFail = await runBoundedLoop({
    task: 'repeat-fail',
    budget: {maxIterations: 5, maxDurationMs: 5000, maxRepeatedFailures: 2},
    actionAllowlist: ['fetch'],
    propose: async () => ({action: {name: 'fetch'}}),
    execute: async () => ({ok: false, error: 'HTTP 403'}),
    evaluator: ({observation}) => ({passed: false, failureSig: observation.error}),
  });
  assert.equal(rFail.status, 'escalated');
  assert.equal(rFail.stopReason, 'repeated_failure');
  assert.equal(rFail.attempts, 2);
  assert.match(rFail.escalation.recommendedHumanAction, /同一错误连续重复/);

  // 2) 时长上限生效（虚拟时钟）
  let clock = 1000;
  const rDur = await runBoundedLoop({
    task: 'timeout-loop',
    budget: {maxIterations: 5, maxDurationMs: 100, maxRepeatedFailures: 5},
    actionAllowlist: ['step'],
    now: () => clock,
    propose: async () => ({action: {name: 'step'}}),
    execute: async () => {
      clock += 60;
      return {ok: true};
    },
    evaluator: ({attempt}) => ({passed: false, failureSig: `miss-${attempt}`}),
  });
  assert.equal(rDur.status, 'escalated');
  assert.equal(rDur.stopReason, 'max_duration');
  assert.equal(rDur.attempts, 2);

  // 3) Token 上限生效
  const rTok = await runBoundedLoop({
    task: 'token-cap',
    budget: {maxIterations: 5, maxDurationMs: 5000, maxTokens: 150, maxRepeatedFailures: 5},
    actionAllowlist: ['step'],
    propose: async () => ({action: {name: 'step'}, tokens: 100}),
    execute: async () => ({ok: true}),
    evaluator: ({attempt}) => ({passed: false, failureSig: `tok-${attempt}`}),
  });
  assert.equal(rTok.status, 'escalated');
  assert.equal(rTok.stopReason, 'max_tokens');
  assert.equal(rTok.attempts, 2);

  // 4) 非法预算直接拒跑
  assert.throws(() => validateLoopBudget({maxIterations: 0, maxDurationMs: 1000}), LoopBudgetError);
});

test('budget.mjs：连续失败熔断（CircuitOpenError）+ 总时长上限 + runId/traceId 贯通追踪', async () => {
  fakeMcp((tool) => {
    if (tool === 'always_fail') throw new Error('HTTP 400 bad request');
    return {ok: true};
  });
  startRun({label: 'breaker-test', maxCalls: 20, maxConsecutiveFailures: 2});
  await assert.rejects(guardedCall('always_fail', {k: 1}), /HTTP 400/);
  await assert.rejects(guardedCall('always_fail', {k: 2}), /HTTP 400/);
  await assert.rejects(guardedCall('always_fail', {k: 3}), (err) => {
    assert.ok(err instanceof CircuitOpenError);
    assert.ok(err instanceof BudgetExceeded, '必须继承 BudgetExceeded 以便既有流水线优雅停机');
    return /熔断停机/.test(err.message);
  });
  assert.equal(stats().calls, 2, '第 3 次被熔断拦下，不白烧额度');
  assert.equal(stats().stopReason, 'repeated_failure');
  const traceSum = summarizeTrace(getTraceEvents());
  assert.equal(traceSum.runId, stats().runId);
  assert.equal(traceSum.toolCalls, 2);
  assert.equal(traceSum.toolFailed, 2);

  // 总时长上限：用 1ms 配合延迟触发
  startRun({label: 'dur-test', maxCalls: 10, maxDurationMs: 1});
  await new Promise((r) => setTimeout(r, 10));
  await assert.rejects(
    guardedCall('any_tool', {}),
    (err) => err instanceof BudgetExceeded && /最长时长上限/.test(err.message),
  );
  assert.equal(stats().stopReason, 'max_duration');
});

test('startRun 默认把时长/连败/本地 token 三条护栏打开（不用调用方逐处传）', () => {
  startRun({label: 'default-guards', maxCalls: 3});
  const s = stats();
  assert.ok(s.maxDurationMs > 0, '要有默认总时长上限');
  assert.ok(s.maxConsecutiveFailures > 0, '要有默认连续失败熔断线');
  assert.ok(s.maxLocalTokens > 0, '要有默认本地 token 上限');
});

test('进程自然退出时，没来得及 finishTrace 的会话必须补上终态事件', () => {
  const dir = join(tmp, 'exit-hook-traces');
  const script = join(tmp, 'exit-hook-child.mjs');
  writeFileSync(
    script,
    `import {startTrace, recordEvent} from ${JSON.stringify(new URL('../runtime/trace.mjs', import.meta.url).href)};
const s = startTrace({runId: 'run_exit_hook_test', label: 'exit-hook', persist: true, dir: ${JSON.stringify(dir)}});
recordEvent('tool_requested', {tool: 'x'}, {session: s});
`,
  );
  const res = spawnSync(process.execPath, [script], {encoding: 'utf8'});
  assert.equal(res.status, 0, res.stderr);
  const {events} = readTraceFile(join(dir, 'run_exit_hook_test.jsonl'));
  const last = events.at(-1);
  assert.equal(last?.event, 'run_completed');
  assert.equal(last?.data?.stopReason, 'process_exit');
});

test('local.mjs：支持 maxLocalTokens 上限与连续同错早停，且写入 Trace model_called', async () => {
  const json = (body) =>
    new Response(JSON.stringify(body), {status: 200, headers: {'Content-Type': 'application/json'}});
  let chatCalls = 0;
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/v1/models')) return json({object: 'list', data: [{id: LOCAL_MODEL}]});
    chatCalls += 1;
    return json({
      choices: [{index: 0, message: {role: 'assistant', content: 'not json'}, finish_reason: 'stop'}],
      usage: {prompt_tokens: 80, completion_tokens: 20, total_tokens: 100},
    });
  };
  const dummyTask = {
    name: 'dummy-local',
    version: 1,
    build: () => [{role: 'user', content: 'hi'}],
    validate: (o) => ({ok: Boolean(o?.ok), value: o, errors: ['缺 ok']}),
  };

  startRun({label: 'local-guard-test', maxCalls: 10, maxLocalTokens: 250});
  const r1 = await askLocal(
    dummyTask,
    {x: 1},
    {
      fetchImpl,
      retries: 4,
      maxRepeatedErrors: 2,
      useCache: false,
      ledger: join(tmp, 'local-guard.jsonl'),
      cacheDir: join(tmp, 'local-cache-guard'),
    },
  );
  assert.equal(r1.ok, false);
  assert.equal(r1.attempts, 2, '同一错误连续 2 次立刻早停，不白跑 5 次');
  assert.equal(r1.stopReason, 'repeated_failure');
  assert.equal(chatCalls, 2);

  // 再跑一次命中本轮 maxLocalTokens（前一次用了 200，本次第 1 次后到 300 >= 250 直接停）
  const r2 = await askLocal(
    dummyTask,
    {x: 2},
    {
      fetchImpl,
      retries: 4,
      useCache: false,
      ledger: join(tmp, 'local-guard.jsonl'),
      cacheDir: join(tmp, 'local-cache-guard'),
    },
  );
  assert.equal(r2.ok, false);
  assert.equal(r2.stopReason, 'max_tokens');
  assert.equal(r2.attempts, 1);

  const traceSum = summarizeTrace(getTraceEvents());
  assert.equal(traceSum.modelCalls, 2);
  assert.equal(traceSum.localTokens, 300);
  const localActions = getTraceEvents()
    .filter((e) => e.event === 'tool_requested' && e.data?.action === 'local_chat')
    .map((e) => e.data.action);
  assert.ok(localActions.length >= 3, '本地模型重试必须走 runBoundedLoop 的 tool_requested 轨迹');
});
