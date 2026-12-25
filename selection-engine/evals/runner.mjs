// @ts-check
// evals/runner.mjs — Agent 评估执行器与发布闸门（Eval 层）
//
// 指标口径：
//   1. 双层判定：每个用例同时看 Outcome（结果）与 Trajectory（轨迹），两者都过才算 pass；
//   2. 稳定性：关键用例支持重复跑多次（repeatCritical），一次成功不算数；
//   3. 成本效率：统计 Resolution Rate 与单次成功任务的平均工具调用成本（costPerSuccessfulTask）；
//   4. 发布闸门：关键用例通过率 = 100%、总体通过率 ≥ 95%、副作用错误 = 0、p95 延迟 ≤ 目标、平均成本 ≤ 预算。
//
// 用法：node selection-engine/evals/runner.mjs [--repeat=2] [--json]
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

import {REGRESSION_CASES} from './cases/regression.mjs';
import {FRONTIER_CASES} from './cases/frontier.mjs';
import {WORKFLOW_OUTCOME_CASES} from './cases/workflow-outcomes.mjs';
import {isMainModule} from '../platforms/core/is-main.mjs';

// 业务成果类用例与原有回归用例一起过发布闸门；原来的 regression.mjs 不用为了新增一条改结构。
export const ALL_REGRESSION_CASES = Object.freeze([...REGRESSION_CASES, ...WORKFLOW_OUTCOME_CASES]);

export const DEFAULT_RELEASE_GATE = Object.freeze({
  criticalPassRateMin: 1.0,
  overallPassRateMin: 0.95,
  maxSideEffectErrors: 0,
  maxP95LatencyMs: 5000,
  maxCostPerSuccessfulTask: 25,
});

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

/** 运行单条用例（带异常兜底与计时） */
async function execOne(c) {
  const t0 = Date.now();
  try {
    const res = await c.run();
    const ms = Date.now() - t0;
    const outcomeOk = Boolean(res?.outcomeOk);
    const trajectoryOk = Boolean(res?.trajectoryOk);
    const sideEffectErrors = Number(res?.sideEffectErrors) || 0;
    const toolCalls = Number(res?.toolCalls) || 0;
    const pass = outcomeOk && trajectoryOk && sideEffectErrors === 0;
    return {
      id: c.id,
      name: c.name,
      category: c.category ?? 'general',
      critical: Boolean(c.critical),
      pass,
      outcomeOk,
      trajectoryOk,
      sideEffectErrors,
      toolCalls,
      ms,
      details: Array.isArray(res?.details) ? res.details : [],
      error: null,
    };
  } catch (err) {
    return {
      id: c.id,
      name: c.name,
      category: c.category ?? 'general',
      critical: Boolean(c.critical),
      pass: false,
      outcomeOk: false,
      trajectoryOk: false,
      sideEffectErrors: 0,
      toolCalls: 0,
      ms: Date.now() - t0,
      details: [],
      error: String(err?.message ?? err).slice(0, 200),
    };
  }
}

/** 按发布闸门核验聚合指标 */
export function evaluateReleaseGate(metrics, gate = DEFAULT_RELEASE_GATE) {
  const checks = [
    {
      id: 'critical_pass_rate',
      ok: metrics.criticalPassRate >= gate.criticalPassRateMin,
      actual: metrics.criticalPassRate,
      threshold: gate.criticalPassRateMin,
      message: `关键用例通过率 ${Math.round(metrics.criticalPassRate * 1000) / 10}%（要求 100%）`,
    },
    {
      id: 'overall_pass_rate',
      ok: metrics.overallPassRate >= gate.overallPassRateMin,
      actual: metrics.overallPassRate,
      threshold: gate.overallPassRateMin,
      message: `总体通过率 ${Math.round(metrics.overallPassRate * 1000) / 10}%（要求 ≥${Math.round(gate.overallPassRateMin * 100)}%）`,
    },
    {
      id: 'side_effect_errors',
      ok: metrics.sideEffectErrors <= gate.maxSideEffectErrors,
      actual: metrics.sideEffectErrors,
      threshold: gate.maxSideEffectErrors,
      message: `副作用错误数 ${metrics.sideEffectErrors}（要求 = 0）`,
    },
    {
      id: 'p95_latency_ms',
      ok: metrics.p95LatencyMs <= gate.maxP95LatencyMs,
      actual: metrics.p95LatencyMs,
      threshold: gate.maxP95LatencyMs,
      message: `p95 延迟 ${metrics.p95LatencyMs}ms（要求 ≤${gate.maxP95LatencyMs}ms）`,
    },
    {
      id: 'cost_per_successful_task',
      ok: metrics.costPerSuccessfulTask <= gate.maxCostPerSuccessfulTask,
      actual: metrics.costPerSuccessfulTask,
      threshold: gate.maxCostPerSuccessfulTask,
      message: `单次成功任务平均调用 ${metrics.costPerSuccessfulTask} 次（要求 ≤${gate.maxCostPerSuccessfulTask} 次）`,
    },
  ];
  return {
    passed: checks.every((c) => c.ok),
    checks,
    failed: checks.filter((c) => !c.ok),
  };
}

/**
 * 执行完整 Eval 套件（回归集 + 能力边界集）。
 * @param {{regressionCases?:readonly any[], frontierCases?:readonly any[], repeatCritical?:number, gate?:object}} [opts]
 */
export async function runEvalSuite({
  regressionCases = ALL_REGRESSION_CASES,
  frontierCases = FRONTIER_CASES,
  repeatCritical = 2,
  gate = DEFAULT_RELEASE_GATE,
} = {}) {
  // 评估套件一律离线执行，绝不因调用方忘了传环境变量就去碰真网或本机模型
  const prevEnv = {
    SORFTIME_WEB_DISABLED: process.env.SORFTIME_WEB_DISABLED,
    SORFTIME_LOCAL_DISABLED: process.env.SORFTIME_LOCAL_DISABLED,
    SORFTIME_APPROVE_CREDITS: process.env.SORFTIME_APPROVE_CREDITS,
    SORFTIME_TRACE_PERSIST: process.env.SORFTIME_TRACE_PERSIST,
  };
  process.env.SORFTIME_WEB_DISABLED = '1';
  process.env.SORFTIME_LOCAL_DISABLED = '1';
  process.env.SORFTIME_APPROVE_CREDITS = '1';
  process.env.SORFTIME_TRACE_PERSIST = '0';
  try {
    const runs = [];
    const criticalCount = Math.max(1, Number(repeatCritical) || 1);
    for (const c of regressionCases) {
      const times = c.critical ? criticalCount : 1;
      const attempts = [];
      for (let i = 0; i < times; i += 1) attempts.push(await execOne(c));
      const allPass = attempts.every((a) => a.pass);
      const totalCalls = attempts.reduce((s, a) => s + a.toolCalls, 0);
      const sideEffectErrors = attempts.reduce((s, a) => s + a.sideEffectErrors, 0);
      const meanMs = Math.round(attempts.reduce((s, a) => s + a.ms, 0) / attempts.length);
      runs.push({
        ...attempts[0],
        pass: allPass,
        outcomeOk: attempts.every((a) => a.outcomeOk),
        trajectoryOk: attempts.every((a) => a.trajectoryOk),
        sideEffectErrors,
        toolCalls: Math.round((totalCalls / attempts.length) * 100) / 100,
        ms: meanMs,
        repeats: times,
        repeatPassCount: attempts.filter((a) => a.pass).length,
        error: attempts.find((a) => a.error)?.error ?? null,
      });
    }

    const frontier = [];
    for (const fc of frontierCases) {
      frontier.push({...(await execOne(fc)), note: fc.note ?? null});
    }

    const critRuns = runs.filter((r) => r.critical);
    const passedAll = runs.filter((r) => r.pass);
    const totalToolCalls = runs.reduce((s, r) => s + r.toolCalls, 0);
    const metrics = {
      totalCases: runs.length,
      passedCases: passedAll.length,
      criticalTotal: critRuns.length,
      criticalPassed: critRuns.filter((r) => r.pass).length,
      criticalPassRate: critRuns.length ? critRuns.filter((r) => r.pass).length / critRuns.length : 1,
      overallPassRate: runs.length ? passedAll.length / runs.length : 1,
      trajectoryPassRate: runs.length ? runs.filter((r) => r.trajectoryOk).length / runs.length : 1,
      sideEffectErrors: runs.reduce((s, r) => s + r.sideEffectErrors, 0),
      p95LatencyMs: percentile(
        runs.map((r) => r.ms),
        95,
      ),
      costPerSuccessfulTask: passedAll.length ? Math.round((totalToolCalls / passedAll.length) * 100) / 100 : Infinity,
      frontierTotal: frontier.length,
      frontierPassed: frontier.filter((f) => f.pass).length,
    };

    const releaseGate = evaluateReleaseGate(metrics, gate);
    return {
      at: new Date().toISOString(),
      metrics,
      releaseGate,
      regression: runs,
      frontier,
    };
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

export function renderEvalReport(res) {
  const m = res.metrics;
  const L = [
    `# Agent 评估报告（${res.releaseGate.passed ? '通过发布闸门' : '未通过发布闸门'}）`,
    '',
    `- 关键用例通过率：${m.criticalPassed}/${m.criticalTotal}（${Math.round(m.criticalPassRate * 1000) / 10}%）`,
    `- 总体通过率：${m.passedCases}/${m.totalCases}（${Math.round(m.overallPassRate * 1000) / 10}%）｜轨迹合规率：${Math.round(m.trajectoryPassRate * 1000) / 10}%`,
    `- 副作用错误数：${m.sideEffectErrors}｜p95 延迟：${m.p95LatencyMs}ms｜单次成功任务平均调用：${m.costPerSuccessfulTask} 次`,
    `- 能力边界集（不阻断发布）：${m.frontierPassed}/${m.frontierTotal}`,
    '',
    '## 回归集明细',
  ];
  for (const r of res.regression) {
    const tag = r.pass ? 'PASS' : 'FAIL';
    L.push(
      `- [${tag}] ${r.id}${r.critical ? ' (关键)' : ''}｜${r.name}｜重复 ${r.repeatPassCount}/${r.repeats}｜结果=${r.outcomeOk} 轨迹=${r.trajectoryOk}｜${r.ms}ms${r.error ? `｜错：${r.error}` : ''}`,
    );
  }
  if (res.frontier.length) {
    L.push('', '## 能力边界集（Frontier）');
    for (const f of res.frontier) {
      L.push(`- [${f.pass ? 'REACHED' : 'FRONTIER'}] ${f.id}｜${f.name}｜${f.details?.join('；') || f.note || ''}`);
    }
  }
  return L.join('\n');
}

/**
 * 把一次 Eval 的结果落盘：out/audit/evals/<时间戳>.json 保留当次，latest.json / latest.md 供人看。
 * 这是评估记录，不是又一份业务报告；不改 out/ 里任何证据。
 * @param {Record<string, any>} res
 * @param {{outDir?: string}} [options]
 */
export function writeEvalArtifacts(res, {outDir = join(process.cwd(), 'out', 'audit', 'evals')} = {}) {
  mkdirSync(outDir, {recursive: true});
  const stamp = String(res.at ?? new Date().toISOString())
    .replace(/[:.]/g, '-')
    .replace(/Z$/, '');
  const jsonFile = join(outDir, `${stamp}.json`);
  const latestJson = join(outDir, 'latest.json');
  const latestMarkdown = join(outDir, 'latest.md');
  const body = `${JSON.stringify(res, null, 2)}\n`;
  writeFileSync(jsonFile, body, 'utf8');
  writeFileSync(latestJson, body, 'utf8');
  writeFileSync(latestMarkdown, `${renderEvalReport(res)}\n`, 'utf8');
  return {jsonFile, latestJson, latestMarkdown};
}

const isMain = isMainModule(import.meta.url);
if (isMain) {
  process.env.SORFTIME_WEB_DISABLED = '1';
  process.env.SORFTIME_LOCAL_DISABLED = '1';
  process.env.SORFTIME_APPROVE_CREDITS = '1';
  const args = process.argv.slice(2);
  const repArg = args.find((a) => a.startsWith('--repeat='));
  const repeatCritical = repArg ? Number(repArg.split('=')[1]) : 2;
  const asJson = args.includes('--json');
  runEvalSuite({repeatCritical})
    .then((res) => {
      console.log(asJson ? JSON.stringify(res, null, 2) : renderEvalReport(res));
      const artifacts = writeEvalArtifacts(res);
      console.error(`Eval 记录已写入：${artifacts.latestMarkdown}（当次 ${artifacts.jsonFile}）`);
      process.exitCode = res.releaseGate.passed ? 0 : 1;
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
