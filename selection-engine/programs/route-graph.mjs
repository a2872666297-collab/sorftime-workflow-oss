// route-graph.mjs — 路由工作流图（构建/运行/续跑/对账表与 runChain）（从 route.mjs 按职责拆出）

import {CREDIT_APPROVAL_LIMIT} from '../platforms/core/budget.mjs';
import {defineGraph, END, resumeGraph, runGraph} from '../runtime/graph.mjs';
import {defaultStateDir} from '../runtime/state.mjs';
import {BLOCK_LABELS} from './route-language.mjs';

/**
 * 诊断链：按顺序跑，前面判不过就停。
 * @param {object[]} steps plan() 出来的步骤
 * @param {{runner:(step:object)=>Promise<object>}} opts runner 注入（测试用假的，线上用 run.mjs）
 * @returns {{ran:string[], stopped:boolean, at:string|null, reason:string|null, results:object[]}}
 */
export async function runChain(steps = [], {runner} = {}) {
  const ran = [];
  const results = [];
  for (const step of steps) {
    const label = step.stage.name;
    let out;
    try {
      out = runner ? await runner(step) : null;
    } catch (err) {
      // 单步失败不拖垮整条链：记成"执行失败"，后面的还能继续/停下由结论决定
      out = {label: '执行失败', error: String(err?.message ?? err).slice(0, 120)};
    }
    results.push({step, out});
    // 跳过的、报错的不算"跑了"：否则一步没跑也会打印"跑了 1 个环节"
    if (out?.skipped !== true && out?.label !== '执行失败') ran.push(label);
    const block = BLOCK_LABELS[step.stage.blockKey];
    const got = out?.label ?? null;
    if (block && got === block) {
      return {ran, stopped: true, at: label, reason: `${label} 判"不过"（${got}）：先修它，后面的先不看`, results};
    }
  }
  return {ran, stopped: false, at: null, reason: null, results};
}
/**
 * 上一步交下来的"品类词"：辅助分析（趋势 / 类目体检）按它查。
 * 只在唯一的时候给——体检类数据面自己报了 term 就用它；选品要等可做的品都落在同一个类目，或者整轮只有一个类目。
 * 没有唯一答案就返回 null，那一步会跳过并说明，不替卖家挑一个。
 */
export function termOfOutput(out) {
  if (out?.term) return String(out.term);
  const markets = Array.isArray(out?.markets) ? out.markets : [];
  if (!markets.length) return null;
  const pickNodes = new Set(
    (Array.isArray(out?.picklist) ? out.picklist : [])
      .filter((p) => p?.verdict === '可做' || p?.verdict === '擦线')
      .map((p) => String(p?.nodeId ?? ''))
      .filter((x) => x && x !== 'undefined'),
  );
  if (pickNodes.size === 0) return markets.length === 1 && markets[0]?.name ? String(markets[0].name) : null;
  const yielded = markets.filter((m) => pickNodes.has(String(m?.nodeId)));
  return yielded.length === 1 && yielded[0]?.name ? String(yielded[0].name) : null;
}

/**
 * 把计划编译成显式工作流图（Graph 层）：
 *   credit_gate（高积分审批停机点） → step_0 → step_1 → … → END
 * 特性：
 *   1. 高预估积分未授权时在应用层真实停机（status=waiting_approval）并存盘，不靠提示词模拟等待；
 *   2. 节点间通过结构化 handoff 交接事实（例如上一步找到的 id / keyword 自动补给下游）；
 *   3. 条件边带 allowlist：命中 BLOCK_LABELS 立刻路由到 END 短路停机。
 */
export function buildWorkflowGraph(planObj, {runner, creditApprovalLimit = CREDIT_APPROVAL_LIMIT} = {}) {
  const steps = Array.isArray(planObj?.steps) ? planObj.steps : [];
  const nodes = {};
  const edges = {};
  const firstStep = steps.length ? 'step_0' : END;

  nodes.credit_gate = {
    kind: 'policy',
    about: '跑前积分审批闸门',
    run: async (state) => {
      const est = Number(planObj?.budget?.credits ?? 0);
      const approved = Boolean(state.facts?.approveCredits || state.approvals?.some((a) => a.approved));
      if (est > creditApprovalLimit && !approved) {
        return {
          waitForApproval: {
            reason: `预估消耗 ${est} 积分超过审批线 ${creditApprovalLimit}，需人工确认后继续`,
            riskLevel: 'high',
            summary: {estimatedCredits: est, creditApprovalLimit, steps: steps.map((s) => s.stage?.name)},
            resumeNode: firstStep,
          },
          output: {approved: false, estimatedCredits: est},
        };
      }
      return {
        facts: {estimatedCredits: est},
        output: {approved: true, estimatedCredits: est},
        handoff: {
          to: firstStep === END ? 'end' : firstStep,
          status: 'completed',
          facts: {estimatedCredits: est, approveCredits: approved},
          evidence: ['policy:credit_gate'],
          uncertainties: [],
          requestedNextAction: firstStep === END ? 'finish' : `run_${firstStep}`,
        },
      };
    },
  };
  edges.credit_gate = firstStep;

  steps.forEach((step, idx) => {
    const nodeName = `step_${idx}`;
    const nextStep = idx + 1 < steps.length ? `step_${idx + 1}` : END;
    const label = step.stage?.name ?? nodeName;
    nodes[nodeName] = {
      kind: 'tool',
      about: label,
      run: async (state) => {
        // 上游交接的已确认事实可补全下游缺失参数（不覆盖用户显式给的参数）
        const enrichedArgs = {...(step.args ?? {})};
        // 商品编号只喂给"拿一个品来查"的步骤（诊断 / 深挖 / 剧本）。选品是自己找品，不收上游的品——
        // 2026-12-08 链上真跑：亚马逊选品出的编号被挂到了沃尔玛选品的命令上（--id=B0…），命令和报告里都带着，是误导
        if (!enrichedArgs.id && state.facts?.id && step.stage?.program !== 'select')
          enrichedArgs.id = String(state.facts.id);
        if (!enrichedArgs.keyword && state.facts?.keyword) enrichedArgs.keyword = String(state.facts.keyword);
        // 辅助分析要的品类词（2026-12-08）：上游交下来了才补，不替卖家挑
        if (!enrichedArgs.term && state.facts?.term) enrichedArgs.term = String(state.facts.term);
        const effStep = {...step, args: enrichedArgs};

        let out;
        try {
          out = runner ? await runner(effStep, state) : null;
        } catch (err) {
          out = {label: '执行失败', error: String(err?.message ?? err).slice(0, 120)};
        }

        const block = BLOCK_LABELS[step.stage?.blockKey];
        const got = out?.label ?? null;
        const blocked = Boolean(block && got === block);
        const extractedFacts = {};
        if (out?.id) extractedFacts.id = String(out.id);
        else {
          // 选品交下去的品只认线索（可做 / 擦线）。待核的品是"没过初筛"，拿它的编号喂给后面的深挖 / 诊断，查的是一个本来就不建议做的品
          //（2026-12-08 链上真跑：线索 0 条，交下去的却是第一条待核的编号）
          const lead = (Array.isArray(out?.picklist) ? out.picklist : []).find(
            (p) => p?.verdict === '可做' || p?.verdict === '擦线',
          );
          if (lead?.id) extractedFacts.id = String(lead.id);
        }
        if (out?.keyword) extractedFacts.keyword = String(out.keyword);
        if (out?.nodeId) extractedFacts.node = String(out.nodeId);
        // 类目词：选品出的可做品都落在同一个类目时，那个类目就是这一轮的方向；散在几个类目里就不替卖家挑
        const term = termOfOutput(out);
        if (term) extractedFacts.term = term;

        const handoffStatus = out?.skipped ? 'skipped' : blocked || out?.label === '执行失败' ? 'blocked' : 'completed';
        return {
          facts: extractedFacts,
          output: {
            step: effStep,
            out,
            blocked,
            blockReason: blocked ? `${label} 判"不过"（${got}）：先修它，后面的先不看` : null,
          },
          stopReason: blocked ? 'blocked_stage' : undefined,
          handoff: {
            to: blocked || nextStep === END ? 'end' : nextStep,
            status: handoffStatus,
            facts: extractedFacts,
            evidence: [`stage:${step.stage?.blockKey ?? step.stage?.program ?? nodeName}`],
            uncertainties: Array.isArray(out?.verify)
              ? out.verify
                  .map((v) => v?.label ?? v?.key)
                  .filter(Boolean)
                  .slice(0, 5)
              : [],
            requestedNextAction: blocked
              ? `fix_${step.stage?.blockKey ?? nodeName}`
              : nextStep === END
                ? 'finish'
                : `run_${nextStep}`,
          },
        };
      },
    };
    edges[nodeName] = {
      allowlist: nextStep === END ? [END] : [nextStep, END],
      route: (_state, result) => (result?.output?.blocked ? END : nextStep),
    };
  });

  return defineGraph({
    name: `route:${planObj?.intent?.id ?? 'workflow'}`,
    entry: 'credit_gate',
    nodes,
    edges,
    maxSteps: Math.max(10, steps.length + 4),
  });
}
/** 把图运行态归约回与 runChain 兼容的链结果对象（无缝对接 renderStopGuidance） */
export function chainFromGraphState(planObj, state) {
  const steps = Array.isArray(planObj?.steps) ? planObj.steps : [];
  const ran = [];
  const results = [];
  let stopped = false;
  let at = null;
  let reason = null;
  for (let i = 0; i < steps.length; i += 1) {
    const rec = state?.outputs?.[`step_${i}`];
    if (!rec) break;
    results.push({step: rec.step ?? steps[i], out: rec.out});
    const label = rec.step?.stage?.name ?? steps[i].stage?.name ?? `step_${i}`;
    if (rec.out?.skipped !== true && rec.out?.label !== '执行失败') ran.push(label);
    if (rec.blocked) {
      stopped = true;
      at = label;
      reason = rec.blockReason;
      break;
    }
  }
  return {ran, stopped, at, reason, results, status: state?.status ?? 'completed', runId: state?.runId ?? null, state};
}
/** 用显式图执行计划：支持检查点落盘与高积分应用层停机等待人工批准 */
export async function runWorkflowGraph(
  planObj,
  {
    runner,
    approveCredits = false,
    creditApprovalLimit = CREDIT_APPROVAL_LIMIT,
    persist = false,
    stateDir = defaultStateDir(),
    runId = undefined,
  } = {},
) {
  const graph = buildWorkflowGraph(planObj, {runner, creditApprovalLimit});
  const res = await runGraph(graph, {
    runId,
    input: {intent: planObj?.intent?.id ?? null, steps: (planObj?.steps ?? []).map((s) => s.stage?.name)},
    facts: {approveCredits: Boolean(approveCredits)},
    persist,
    stateDir,
  });
  return {...chainFromGraphState(planObj, res.state), checkpointFile: res.checkpointFile, status: res.status};
}
/** 收到人工批准/拒绝后，从已保存检查点恢复工作流图继续执行 */
export async function resumeWorkflowGraph(
  planObj,
  runId,
  decision,
  {runner, creditApprovalLimit = CREDIT_APPROVAL_LIMIT, persist = true, stateDir = defaultStateDir()} = {},
) {
  const graph = buildWorkflowGraph(planObj, {runner, creditApprovalLimit});
  const res = await resumeGraph(graph, runId, decision, {stateDir, persist});
  return {...chainFromGraphState(planObj, res.state), checkpointFile: res.checkpointFile, status: res.status};
}
/** 从行动清单里抠出对比表（给单独导出用） */
export function extractCompareTable(guidance = '') {
  const s = String(guidance ?? '');
  const start = s.indexOf('**对比表：**');
  if (start < 0) return null;
  const end = s.indexOf('**为什么不能直接说');
  return s.slice(start, end > 0 ? end : undefined).trim();
}
