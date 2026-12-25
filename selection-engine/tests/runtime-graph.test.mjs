// runtime-graph.test.mjs — 第 3 步验证：显式图引擎、条件路由允许清单、扇出扇入并发、应用层审批停机与恢复、dive 独立并发
import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mkdtempSync} from 'node:fs';
import {offlineEnv} from './_offline.mjs';

const tmp = offlineEnv();
const {defineGraph, runGraph, fanOutJoin, END} = await import('../runtime/graph.mjs');
const {BudgetExceeded, startRun, CREDIT_APPROVAL_LIMIT} = await import('../platforms/core/budget.mjs');
const {runWorkflowGraph, resumeWorkflowGraph} = await import('../programs/route.mjs');
const {runDeepDive} = await import('../programs/dive/flow.mjs');

test('defineGraph 定义期校验：断边、缺 allowlist、非法 kind 全部立拦', () => {
  assert.throws(
    () => defineGraph({name: 'g1', entry: 'missing', nodes: {a: {kind: 'code', run: () => ({})}}}),
    /入口节点不存在/,
  );
  assert.throws(() => defineGraph({name: 'g2', entry: 'a', nodes: {a: {kind: 'magic', run: () => ({})}}}), /kind 非法/);
  assert.throws(
    () =>
      defineGraph({
        name: 'g3',
        entry: 'a',
        nodes: {a: {kind: 'code', run: () => ({})}},
        edges: {a: {route: () => END}},
      }),
    /非空 allowlist/,
  );
  assert.throws(
    () => defineGraph({name: 'g4', entry: 'a', nodes: {a: {kind: 'code', run: () => ({})}}, edges: {a: 'ghost'}}),
    /终点不存在/,
  );
});

test('条件路由允许清单 + maxSteps 防死循环护栏', async () => {
  const badRouteGraph = defineGraph({
    name: 'bad-route',
    entry: 'a',
    nodes: {
      a: {kind: 'code', run: () => ({output: 1})},
      b: {kind: 'code', run: () => ({output: 2})},
    },
    edges: {
      a: {allowlist: [END], route: () => 'b'}, // 'b' 不在允许清单里
    },
  });
  const rBad = await runGraph(badRouteGraph);
  assert.equal(rBad.status, 'failed');
  assert.equal(rBad.state.stopReason, 'invalid_route');
  assert.match(rBad.state.error, /允许清单之外/);

  // 死循环图被 maxSteps 强制升级停机
  const cycleGraph = defineGraph({
    name: 'cycle',
    entry: 'ping',
    nodes: {
      ping: {kind: 'code', run: () => ({output: 'p'})},
      pong: {kind: 'code', run: () => ({output: 'q'})},
    },
    edges: {ping: 'pong', pong: 'ping'},
    maxSteps: 4,
  });
  const rCycle = await runGraph(cycleGraph);
  assert.equal(rCycle.status, 'escalated');
  assert.equal(rCycle.state.stopReason, 'max_graph_steps');
  assert.equal(rCycle.state.history.length, 4);
});

test('fanOutJoin 扇出/扇入：真正并发执行 + 单支失败隔离 + BudgetExceeded 停止后续分支', async () => {
  let active = 0;
  let peak = 0;
  const delayBranch = (val) => async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 25));
    active -= 1;
    return val;
  };
  const joined = await fanOutJoin(
    {
      a: delayBranch(1),
      b: delayBranch(2),
      c: delayBranch(3),
      bad: async () => {
        throw new Error('boom');
      },
    },
    {concurrency: 4},
  );
  assert.ok(peak >= 2, `独立只读分支应并发执行（实测峰值并发 ${peak}）`);
  assert.equal(joined.values.a, 1);
  assert.equal(joined.values.b, 2);
  assert.equal(joined.values.c, 3);
  assert.equal(joined.values.bad, null);
  assert.equal(joined.failedCount, 1);
  assert.equal(joined.completedCount, 3);

  // concurrency=1 下第一支抛 BudgetExceeded → 后两支直接 skipped 不执行
  let ranTail = 0;
  const stopped = await fanOutJoin(
    {
      first: async () => {
        throw new BudgetExceeded('cap');
      },
      second: async () => {
        ranTail += 1;
        return 2;
      },
      third: async () => {
        ranTail += 1;
        return 3;
      },
    },
    {concurrency: 1},
  );
  assert.equal(stopped.budgetStopped, true);
  assert.equal(ranTail, 0);
  assert.deepEqual(stopped.skipped, ['second', 'third']);
});

test('route.mjs 工作流图：超积分硬线在应用层真停机并落盘，人工批准后从断点续跑并透传交接事实', async () => {
  const stateDir = join(tmp, 'route-graph-state');
  const fakePlan = {
    intent: {id: 'select-then-listing'},
    budget: {credits: CREDIT_APPROVAL_LIMIT + 100, calls: 108, per: 6},
    steps: [
      {stage: {num: 1, name: '选品', program: 'select', blockKey: 'select'}, args: {}},
      {stage: {num: 2, name: 'Listing 诊断', program: 'stage', blockKey: 'listing'}, args: {}},
      {stage: {num: 3, name: '关键词布局', program: 'stage', blockKey: 'keywords'}, args: {}},
    ],
  };

  const seenArgs = [];
  const runner = async (step) => {
    seenArgs.push({name: step.stage.name, args: {...step.args}});
    if (step.stage.blockKey === 'select') return {label: '通过', id: 'B0HANDOFF1', keyword: 'bamboo tray'};
    if (step.stage.blockKey === 'listing') return {label: '重做'}; // 命中 BLOCK_LABELS.listing → 短路停机
    return {label: '合格'};
  };

  // 未批准：停在 credit_gate，一步业务都没跑
  const paused = await runWorkflowGraph(fakePlan, {
    runner,
    approveCredits: false,
    persist: true,
    stateDir,
    runId: 'run_route_apr',
  });
  assert.equal(paused.status, 'waiting_approval');
  assert.equal(seenArgs.length, 0, '未拿到人工批准前绝不能跑业务节点');
  assert.ok(paused.checkpointFile);

  // 人工批准后从断点恢复：跑完 step_0（交接 B0HANDOFF1）→ step_1 自动补齐 id/keyword → step_1 判重做短路，不跑 step_2
  const resumed = await resumeWorkflowGraph(
    fakePlan,
    'run_route_apr',
    {approved: true, actor: 'seller'},
    {runner, persist: true, stateDir},
  );
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.stopped, true);
  assert.equal(resumed.at, 'Listing 诊断');
  assert.deepEqual(
    seenArgs.map((x) => x.name),
    ['选品', 'Listing 诊断'],
  );
  assert.equal(seenArgs[1].args.id, 'B0HANDOFF1', '上游交接的 id 必须自动注入下游步骤');
  assert.equal(seenArgs[1].args.keyword, 'bamboo tray', '上游交接的 keyword 必须自动注入下游步骤');
  assert.ok(resumed.state.handoffs.length >= 2, '每一步流转必须留下结构化交接单');
});

test('dive/flow.mjs 扇出并发验证：独立只读接口在深挖时并发执行', async () => {
  startRun({label: 'dive-parallel-check', maxCalls: 20});
  let inFlight = 0;
  let maxInFlight = 0;
  const slow = (val) => async () => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 25));
    inFlight -= 1;
    return val;
  };
  const adapter = {
    platform: 'walmart',
    site: 'US',
    currency: 'USD',
    cacheRoot: mkdtempSync(join(tmp, 'dive-par-')),
    day: '2026-12-03',
    pageSize: 20,
    caps: {supplyQuote: false, patent: true, signals: true, keywords: true},
    getProduct: async () => ({id: 'WM001', title: 'Simple Bamboo Desk Tray', price: 24.99, currency: 'USD'}),
    getDetail: slow({id: 'WM001', weightKg: 0.4, fulfillmentFee: 4.5}),
    getListingContent: slow({photoCount: 6, attributes: []}),
    getMarket: slow({id: 'M1', name: 'Desk Organizers', quality: {returnRate: 3.5}}),
    keywordDetail: slow({name: 'bamboo tray', keywords: {cpc: 0.6, purchaseCvr: 12}}),
    getTrend: slow([
      {period: '2026-09', sales: 120},
      {period: '2026-10', sales: 130},
      {period: '2026-11', sales: 140},
    ]),
    searchProducts: slow([]),
    signals: slow({ads: {keywordCount: 5}}),
    checkPatent: slow({riskLevel: 'low', reason: '无命中'}),
  };
  const res = await runDeepDive({
    platform: 'walmart',
    id: 'WM001',
    nodeId: 'M1',
    keyword: 'bamboo tray',
    adapter,
    options: {noSocial: true, noSupply: true},
  });
  assert.ok(maxInFlight >= 2, `深挖独立只读阶段应并发执行（实测峰值并发 ${maxInFlight}）`);
  assert.equal(res.errors.length, 0);
  assert.equal(res.dossier.patent.riskLevel, 'low');
});
