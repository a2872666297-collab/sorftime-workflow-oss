// chain.mjs — 环节链：按 runtime/graph.mjs 的图，把 workflows.json 里声明的一串环节跑完（2026-12-14）
//
// 背景：graph.mjs 已经是一个真图引擎（扇出扇入、approval 断点、trace、maxSteps），
// 但 programs/*.mjs 各自是 CLI，组合靠人手一个一个跑。这里把"一串环节"变成一张图：
//   · 环节由 workflows.json 的 chains 声明（每一步写 stage / surface / parallel，可带 args 与 approval）；
//   · 每个节点跑的就是各程序现有的 CLI 入口（同一个 main(argv)），入口、参数、产出文件一个字没改；
//   · 图引擎负责顺序、并行汇合、人工确认断点、trace 与 maxSteps 护栏。
//
// 用法（仓库根）：
//   node selection-engine/programs/run.mjs chain                      看有哪些环节链
//   node selection-engine/programs/run.mjs chain <key> --plan         只看计划（不跑、不花积分）
//   node selection-engine/programs/run.mjs chain <key> [--参数…]      真跑
//   node selection-engine/programs/run.mjs chain <key> --resume=<runId> --approve   人工确认后续跑
//
// 两条已知边界（写在这里，免得下次当 bug 查）：
//   ① parallel 只用于互不依赖的只读步骤。各程序共用同一本额度账（platforms/core/budget.mjs
//      的进程内状态），同进程并发跑两个程序会互相踩账——所以仓库里声明的链默认不用 parallel。
//   ② 链里某一步失败，图引擎就停在那一节点（status=failed），后面的步骤不跑。
import {END, defineGraph, fanOutJoin, resumeGraph, runGraph} from '../runtime/graph.mjs';
import {PROGRAMS, loadCatalog, toArgv} from './catalog.mjs';
import {parseArgs} from './shared.mjs';

/** 环节链自己的开关：不许传给环节程序 */
const CONTROL_FLAGS = new Set(['plan', 'resume', 'approve', 'reject', 'note', 'list', 'help']);

export function listChains(doc) {
  return Array.isArray(doc?.chains) ? doc.chains : [];
}

export function findChain(doc, key) {
  return listChains(doc).find((c) => c.key === String(key ?? '')) ?? null;
}

const slug = (ref) =>
  String(ref)
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .slice(0, 40) || 'step';

function titleOf(plan, ref) {
  if (plan.kind === 'stage') return '环节 ' + plan.entry.num + '「' + plan.entry.name + '」';
  if (plan.kind === 'preset') return '选品预设「' + ref + '」';
  return '数据面「' + (plan.entry?.name ?? ref) + '」';
}

/** 一步 → 跑哪个程序、带什么参数；跑不了就把原因写进 error（不抛，开跑前统一报） */
function planOne(doc, ref, user, node, step = {}) {
  const plan = toArgv(doc, ref, {...(step.args ?? {}), ...user});
  if (!plan) return {node, ref, error: '环节链里没有这个环节或数据面：' + ref};
  if (!plan.argv.length) return {node, ref, error: plan.note ?? '环节 ' + ref + ' 还没上线'};
  if (plan.missing.length) {
    return {
      node,
      ref,
      error: ref + ' 还缺参数：' + plan.missing.map((k) => '--' + k + '=…').join(' ') + '（占位符不能直接跑）',
    };
  }
  return {node, ref, kind: plan.kind, program: plan.program, argv: plan.argv, title: titleOf(plan, ref)};
}

/**
 * 把一条链排成计划：每一步解析成"程序 + 参数"，跑不了的地方全部列出来。
 * @returns {{chain:object, steps:Array<object>, errors:string[], ok:boolean}}
 */
export function planChain(doc, chain, user = {}) {
  const steps = [];
  const errors = [];
  (chain?.steps ?? []).forEach((step, i) => {
    if (Array.isArray(step?.parallel)) {
      const group = step.parallel.map((ref) => planOne(doc, ref, user, 'p' + (i + 1) + '-' + slug(ref), step));
      for (const p of group) if (p.error) errors.push(p.error);
      steps.push({kind: 'parallel', node: 'p' + (i + 1), group, approval: step.approval ?? null});
      return;
    }
    const ref = step?.stage ?? step?.surface;
    if (ref === undefined) {
      errors.push('第 ' + (i + 1) + ' 步没写 stage / surface / parallel');
      return;
    }
    const plan = planOne(doc, ref, user, 's' + (i + 1) + '-' + slug(ref), step);
    if (plan.error) errors.push(plan.error);
    steps.push({kind: 'step', node: plan.node, plan, approval: step.approval ?? null});
  });
  if (!steps.length) errors.push('环节链没有步骤');
  return {chain, steps, errors, ok: errors.length === 0};
}

const isApproved = (state, node) => (state?.approvals ?? []).some((a) => a.node === node && a.approved === true);

function approvalPause(node, approval, detail) {
  return {
    waitForApproval: {
      reason: approval.reason,
      riskLevel: approval.riskLevel ?? 'high',
      summary: {node, ...detail},
      resumeNode: node,
    },
    facts: {[node + '.awaitingApproval']: true},
  };
}

async function runStepNode(step, next, runStage, state) {
  const {node, plan} = step;
  if (step.approval && !isApproved(state, node))
    return approvalPause(node, step.approval, {title: plan.title, program: plan.program, argv: plan.argv});
  await runStage(plan, {state, node});
  return {
    output: {program: plan.program, argv: plan.argv, title: plan.title},
    facts: {[node + '.done']: true},
    handoff: {
      to: next === END ? 'end' : next,
      status: 'completed',
      facts: {program: plan.program, argv: plan.argv, title: plan.title},
      requestedNextAction: next === END ? 'finish' : next,
    },
  };
}

async function runParallelNode(step, next, runStage, state) {
  if (step.approval && !isApproved(state, step.node))
    return approvalPause(step.node, step.approval, {parallel: step.group.map((p) => p.ref)});
  const branches = {};
  for (const p of step.group) branches[p.node] = () => runStage(p, {state, node: p.node});
  const res = await fanOutJoin(branches, {concurrency: 4});
  if (res.errors.length) {
    throw new Error('并行步骤有失败：' + res.errors.map((e) => e.branch + '：' + e.error).join('；'));
  }
  return {
    output: {parallel: step.group.map((p) => ({node: p.node, program: p.program, argv: p.argv}))},
    facts: {[step.node + '.done']: true},
    handoff: {
      to: next === END ? 'end' : next,
      status: 'completed',
      facts: {parallel: step.group.map((p) => p.ref)},
      requestedNextAction: next === END ? 'finish' : next,
    },
  };
}

/** 默认执行器：和 run.mjs 一样，把参数交给各程序现有的 CLI 入口 */
export async function defaultRunStage(plan) {
  const mod = await import(PROGRAMS[plan.program].entry);
  return mod.main(plan.argv);
}

/**
 * 把一条链搭成图（defineGraph 在定义期就校验断边、未知节点与缺函数）。
 * @returns {{graph:object, plan:object}}
 */
export function buildChainGraph(doc, chain, {user = {}, runStage = defaultRunStage, maxSteps} = {}) {
  const plan = planChain(doc, chain, user);
  if (!plan.ok) throw new Error('环节链 ' + (chain?.key ?? '?') + ' 跑不了：\n' + plan.errors.join('\n'));
  const order = plan.steps.map((s) => s.node);
  const nodes = {};
  const edges = {};
  plan.steps.forEach((step, i) => {
    const next = order[i + 1] ?? END;
    edges[step.node] = next;
    if (step.kind === 'parallel') {
      nodes[step.node] = {
        kind: 'code',
        about: '并行：' + step.group.map((p) => p.ref).join(' / '),
        run: (state) => runParallelNode(step, next, runStage, state),
      };
      return;
    }
    nodes[step.node] = {
      kind: 'tool',
      about: step.plan.title,
      run: (state) => runStepNode(step, next, runStage, state),
    };
  });
  const limit = Number.isInteger(maxSteps)
    ? maxSteps
    : Number.isInteger(chain.maxSteps)
      ? chain.maxSteps
      : Math.max(4, order.length + 2);
  const graph = defineGraph({name: 'chain:' + chain.key, entry: order[0], nodes, edges, maxSteps: limit});
  return {graph, plan};
}

/** 跑一条链。只有声明了人工确认的链才落检查点（否则不产生新文件）。 */
export async function runChain(
  doc,
  chain,
  {user = {}, runStage = defaultRunStage, persist, stateDir, maxSteps, traceSession} = {},
) {
  const {graph, plan} = buildChainGraph(doc, chain, {user, runStage, maxSteps});
  const needsApproval = plan.steps.some((s) => Boolean(s.approval));
  const res = await runGraph(graph, {
    input: {chain: chain.key, user},
    persist: persist ?? needsApproval,
    stateDir,
    maxSteps,
    traceSession,
  });
  return {...res, plan, graph};
}

/** 人工确认后续跑（从检查点接着跑，不重跑已完成的节点） */
export async function resumeChain(
  doc,
  chain,
  runId,
  decision,
  {user = {}, runStage = defaultRunStage, stateDir, maxSteps} = {},
) {
  const {graph, plan} = buildChainGraph(doc, chain, {user, runStage, maxSteps});
  const res = await resumeGraph(graph, runId, decision, {stateDir, persist: true});
  return {...res, plan, graph};
}

export function renderChainPlan(plan) {
  const L = ['环节链「' + plan.chain.name + '」（' + plan.chain.key + '）'];
  for (const s of plan.steps) {
    if (s.kind === 'parallel') {
      L.push(
        '  ' +
          s.node +
          '（并行）：' +
          s.group.map((p) => p.ref + ' → ' + p.program + ' ' + p.argv.join(' ')).join(' ｜ '),
      );
      continue;
    }
    L.push(
      '  ' +
        s.node +
        '：' +
        s.plan.title +
        ' → ' +
        s.plan.program +
        ' ' +
        s.plan.argv.join(' ') +
        (s.approval ? '（要先人工确认）' : ''),
    );
  }
  return L.join('\n');
}

function printChains(doc) {
  const chains = listChains(doc);
  console.log('环节链（' + chains.length + ' 条）：环节由 workflows.json 的 chains 声明，用 runtime/graph.mjs 的图跑');
  for (const c of chains) {
    const flow = (c.steps ?? [])
      .map((s) => (Array.isArray(s.parallel) ? '[' + s.parallel.join(' + ') + ']' : (s.stage ?? s.surface)))
      .join(' → ');
    console.log('  ' + String(c.key).padEnd(28) + ' ' + c.name + '｜要：' + (c.input ?? '') + '｜' + flow);
  }
  console.log('跑法：run.mjs chain <key> [--参数]；只看计划不花积分：run.mjs chain <key> --plan');
}

function report(res) {
  const done = res.state?.completedNodes?.length ?? 0;
  const total = res.plan.steps.length;
  if (res.status === 'completed') {
    console.log('[chain] ' + res.plan.chain.key + ' 跑完：' + done + '/' + total + ' 步');
    return;
  }
  if (res.status === 'waiting_approval') {
    const apr = res.state.pendingApproval;
    console.log('[chain] 停在人工确认：' + apr?.node + '（' + apr?.reason + '）');
    console.log(
      '[chain] 续跑：run.mjs chain ' +
        res.plan.chain.key +
        ' --resume=' +
        res.state.runId +
        ' --approve（或 --reject）',
    );
    return;
  }
  console.log('[chain] 没跑完（' + res.status + '）：' + (res.state?.error ?? res.state?.stopReason ?? '未知原因'));
}

export async function main(argv = process.argv.slice(2)) {
  const doc = loadCatalog();
  const [first, ...rest] = argv;
  if (first === undefined || first === '--list' || first === '--help') {
    printChains(doc);
    return null;
  }
  const raw = parseArgs(rest);
  const user = Object.fromEntries(Object.entries(raw).filter(([k]) => !CONTROL_FLAGS.has(k)));
  const chain = findChain(doc, first);
  if (!chain) throw new Error('没有这条环节链：' + first + '。用 `run.mjs chain` 看有哪些链。');

  if (raw.resume) {
    const approved = raw.approve === true || raw.approve === 'true' || raw.approve === '1';
    const rejected = raw.reject === true || raw.reject === 'true';
    if (!approved && !rejected) throw new Error('续跑要写明 --approve 或 --reject');
    const res = await resumeChain(
      doc,
      chain,
      String(raw.resume),
      {approved, actor: 'cli', note: raw.note ? String(raw.note) : null},
      {user},
    );
    report(res);
    return res;
  }

  const plan = planChain(doc, chain, user);
  if (!plan.ok) throw new Error('环节链 ' + chain.key + ' 跑不了：\n' + plan.errors.join('\n'));
  if (raw.plan) {
    console.log(renderChainPlan(plan));
    return null;
  }
  const res = await runChain(doc, chain, {user});
  report(res);
  return res;
}
