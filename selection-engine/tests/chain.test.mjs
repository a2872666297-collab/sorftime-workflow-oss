// chain.test.mjs — 环节链：按 runtime/graph.mjs 的图跑 workflows.json 声明的一串环节（2026-12-14）
//
// 守的四条：
//   ① 各程序现有的 CLI 入口不变：链的每一步交给它的还是 main(argv)，参数与单独跑时一模一样；
//   ② 声明不合格（指向不存在的环节、撞名、approval 没写理由……）在开跑前就被拦下，一步都不跑；
//   ③ 图引擎真的在管事：顺序、并行汇合、人工确认断点、失败即停、maxSteps 护栏；
//   ④ 全程离线：执行器一律注入，不跑任何真实程序、不花积分、不发请求。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {offlineEnv} from './_offline.mjs';
import {loadCatalog, validateCatalog, validateChains} from '../programs/catalog.mjs';
import {NODE_KINDS, END} from '../runtime/graph.mjs';
import {
  buildChainGraph,
  findChain,
  listChains,
  main,
  planChain,
  renderChainPlan,
  resumeChain,
  runChain,
} from '../programs/chain.mjs';

offlineEnv();

const doc = loadCatalog();
const realChain = findChain(doc, 'asin-triage');
const withChain = (chain) => ({...doc, chains: [chain]});
const USER = {id: 'B0TEST'};

function recorder() {
  const calls = [];
  const runStage = async (plan, ctx) => {
    calls.push({node: ctx.node, program: plan.program, argv: plan.argv, title: plan.title});
    return {ok: true};
  };
  return {calls, runStage};
}

const failing = (badNode) => async (plan, ctx) => {
  if (ctx.node === badNode) throw new Error('这一步炸了');
};

test('目录仍合格：环节链声明合法', () => {
  assert.deepEqual(validateCatalog(doc).errors, []);
  assert.equal(validateChains(doc).ok, true);
  assert.equal(listChains(doc).length, 1);
  assert.equal(realChain.key, 'asin-triage');
});

test('声明不合格：开跑前就拦下', () => {
  const bad = (chain) => validateChains(withChain(chain)).errors;
  assert.ok(bad({key: 'x', name: 'X', steps: [{stage: '没有这个环节'}]}).some((e) => /不存在/.test(e)));
  assert.ok(bad({key: 'x', name: 'X', steps: [{stage: 'listing', surface: 'keyword'}]}).some((e) => /只能写/.test(e)));
  assert.ok(bad({key: 'x', name: 'X', steps: [{}]}).some((e) => /只能写/.test(e)));
  assert.ok(bad({key: 'x', name: 'X', steps: [{parallel: ['listing']}]}).some((e) => /至少要两个/.test(e)));
  assert.ok(bad({key: 'x', name: 'X', steps: [{stage: 'listing', approval: {}}]}).some((e) => /reason/.test(e)));
  assert.ok(bad({key: 'listing', name: 'X', steps: [{stage: 'listing'}]}).some((e) => /撞名/.test(e)));
  assert.ok(bad({key: 'chain', name: 'X', steps: [{stage: 'listing'}]}).some((e) => /撞名/.test(e)));
  assert.ok(bad({key: 'x', name: 'X', steps: []}).some((e) => /没有步骤/.test(e)));
  assert.ok(bad({key: 'x', name: 'X', maxSteps: 0, steps: [{stage: 'listing'}]}).some((e) => /maxSteps/.test(e)));
  assert.ok(
    bad({key: 'x', name: 'X', steps: [{stage: 'listing', args: {nope: 1}}]}).some((e) => /不是 stage 认识的/.test(e)),
  );
  assert.equal(validateChains({...doc, chains: {}}).ok, false, 'chains 必须是数组');
  assert.equal(validateChains({...doc, chains: undefined}).ok, true, '没有 chains 键算合格');
});

test('计划：真实链三步，参数与单独跑环节时一模一样；缺占位参数就报错', () => {
  const plan = planChain(doc, realChain, USER);
  assert.equal(plan.ok, true, plan.errors.join('；'));
  assert.equal(plan.steps.length, 3);
  assert.deepEqual(
    plan.steps.map((s) => s.plan.argv),
    [
      ['--stage=listing', '--id=B0TEST'],
      ['--stage=keywords', '--id=B0TEST'],
      ['--stage=ads', '--id=B0TEST'],
    ],
  );
  for (const s of plan.steps) assert.equal(s.plan.program, 'stage');
  assert.match(plan.steps[0].plan.title, /Listing 全项诊断/);

  const missing = planChain(doc, realChain, {});
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((e) => /--id/.test(e)));
});

test('图：节点、边、入口、步数上限都按声明搭出来', () => {
  const {graph, plan} = buildChainGraph(doc, realChain, {user: USER, runStage: recorder().runStage});
  assert.equal(graph.name, 'chain:asin-triage');
  assert.equal(graph.entry, plan.steps[0].node);
  assert.deepEqual(
    Object.keys(graph.nodes),
    plan.steps.map((s) => s.node),
  );
  for (const node of Object.values(graph.nodes)) assert.ok(NODE_KINDS.includes(node.kind));
  assert.equal(graph.edges[plan.steps[0].node], plan.steps[1].node);
  assert.equal(graph.edges[plan.steps[1].node], plan.steps[2].node);
  assert.equal(graph.edges[plan.steps[2].node], END);
  assert.ok(graph.maxSteps >= plan.steps.length);
});

test('跑通：按声明顺序依次交给各程序的入口', async () => {
  const {calls, runStage} = recorder();
  const res = await runChain(doc, realChain, {user: USER, runStage});
  assert.equal(res.status, 'completed');
  assert.deepEqual(
    calls.map((c) => c.argv[0]),
    ['--stage=listing', '--stage=keywords', '--stage=ads'],
  );
  assert.deepEqual(
    calls.map((c) => c.node),
    res.plan.steps.map((s) => s.node),
  );
  assert.equal(res.state.completedNodes.length, 3);
  assert.equal(res.state.handoffs.length, 3);
  assert.equal(res.state.handoffs.at(-1).requestedNextAction, 'finish');
  assert.equal(res.checkpointFile, null, '没有人工确认的链不落检查点');
});

test('某一步失败：整条链停在那一节点，后面的不跑', async () => {
  const {calls, runStage} = recorder();
  const res = await runChain(doc, realChain, {
    user: USER,
    runStage: async (plan, ctx) => {
      if (ctx.node.endsWith('keywords')) throw new Error('这一步炸了');
      return runStage(plan, ctx);
    },
  });
  assert.equal(res.status, 'failed');
  assert.equal(res.state.stopReason, 'node_error');
  assert.match(res.state.error, /这一步炸了/);
  assert.equal(calls.length, 1, '只跑了失败之前的那一步');
});

test('人工确认：停在断点、落检查点；批准后续跑跑完，拒绝则不再跑', async () => {
  const chain = {
    key: 'test-approval',
    name: '测试确认',
    input: 'ASIN',
    steps: [{stage: 'listing'}, {stage: 'keywords', approval: {reason: '这一步要花钱，先确认'}}, {stage: 'ads'}],
  };
  const stateDir = mkdtempSync(join(tmpdir(), 'chain-state-'));
  const {calls, runStage} = recorder();
  const first = await runChain(withChain(chain), chain, {user: USER, runStage, stateDir});
  assert.equal(first.status, 'waiting_approval');
  assert.equal(calls.length, 1, '确认之前只跑了第一步');
  assert.equal(first.state.pendingApproval.node, first.plan.steps[1].node);
  assert.match(first.state.pendingApproval.reason, /先确认/);
  assert.ok(first.checkpointFile, '有确认断点的链要落检查点');

  const ok = await resumeChain(
    withChain(chain),
    chain,
    first.state.runId,
    {approved: true, actor: 'test'},
    {user: USER, runStage, stateDir},
  );
  assert.equal(ok.status, 'completed');
  assert.deepEqual(
    calls.map((c) => c.argv[0]),
    ['--stage=listing', '--stage=keywords', '--stage=ads'],
  );

  const second = await runChain(withChain(chain), chain, {user: USER, runStage, stateDir});
  assert.equal(second.status, 'waiting_approval');
  const ranBeforeReject = calls.length;
  const rejected = await resumeChain(
    withChain(chain),
    chain,
    second.state.runId,
    {approved: false, actor: 'test'},
    {user: USER, runStage, stateDir},
  );
  assert.equal(rejected.status, 'escalated');
  assert.equal(calls.length, ranBeforeReject, '拒绝后一步都不再跑');
});

test('并行：互不依赖的分支并发跑、汇合后继续；分支失败整条链停', async () => {
  const chain = {
    key: 'test-parallel',
    name: '测试并行',
    steps: [{parallel: ['listing', 'keywords']}, {stage: 'ads'}],
  };
  const {calls, runStage} = recorder();
  const res = await runChain(withChain(chain), chain, {user: USER, runStage});
  assert.equal(res.status, 'completed');
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((c) => c.argv[0]).sort(), ['--stage=ads', '--stage=keywords', '--stage=listing']);
  assert.equal(res.state.completedNodes.length, 2, '并行组算一个节点');

  const bad = await runChain(withChain(chain), chain, {user: USER, runStage: failing('p1-keywords')});
  assert.equal(bad.status, 'failed');
  assert.match(bad.state.error, /并行步骤有失败/);
});

test('maxSteps 护栏：步数不够就升级停机，不死循环', async () => {
  const chain = {key: 'test-tight', name: '测试步数', maxSteps: 1, steps: [{stage: 'listing'}, {stage: 'keywords'}]};
  const {calls, runStage} = recorder();
  const res = await runChain(withChain(chain), chain, {user: USER, runStage});
  assert.equal(res.status, 'escalated');
  assert.equal(res.state.stopReason, 'max_graph_steps');
  assert.equal(calls.length, 1);
});

test('入口：--plan 只看计划不执行；缺参数、点错链都直接报错', async () => {
  const lines = [];
  const orig = console.log;
  console.log = (l = '') => lines.push(String(l));
  let plan;
  try {
    plan = await main(['asin-triage', '--plan', '--id=B0TEST']);
  } finally {
    console.log = orig;
  }
  assert.equal(plan, null);
  const text = lines.join('\n');
  assert.match(text, /asin-triage/);
  assert.match(text, /--stage=listing --id=B0TEST/);
  assert.match(text, /--stage=ads --id=B0TEST/);
  assert.equal(text.includes('--plan'), false, '链自己的开关不许传给环节程序');

  await assert.rejects(() => main(['asin-triage']), /--id/);
  await assert.rejects(() => main(['没有这条链']), /没有这条环节链/);

  const listLines = [];
  console.log = (l = '') => listLines.push(String(l));
  try {
    assert.equal(await main(['--list']), null);
  } finally {
    console.log = orig;
  }
  assert.match(listLines.join('\n'), /asin-triage/);
  assert.match(renderChainPlan(planChain(doc, realChain, USER)), /环节链/);
});
