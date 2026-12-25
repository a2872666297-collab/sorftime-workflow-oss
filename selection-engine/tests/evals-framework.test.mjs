// evals-framework.test.mjs — 第 5 步验证：Eval 回归集 + Frontier 边界集 + 评估器自测（坏用例必红、好用例必绿）
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {offlineEnv} from './_offline.mjs';
import {tempDir} from './_tmpdir.mjs';

offlineEnv();
const {ALL_REGRESSION_CASES, runEvalSuite, evaluateReleaseGate, renderEvalReport, writeEvalArtifacts} =
  await import('../evals/runner.mjs');
const {REGRESSION_CASES} = await import('../evals/cases/regression.mjs');
const {FRONTIER_CASES} = await import('../evals/cases/frontier.mjs');

test('Eval 回归集全量运行：结果与轨迹双过关、重复运行 100% 稳定、通过发布闸门', async () => {
  assert.ok(REGRESSION_CASES.length >= 13, '回归集至少覆盖 13 条核心业务与历史事故场景');
  assert.ok(FRONTIER_CASES.length >= 2, '能力边界集至少登记 2 条前沿场景');

  const res = await runEvalSuite({repeatCritical: 2});
  assert.equal(res.releaseGate.passed, true, `发布闸门未通过：${JSON.stringify(res.releaseGate.failed)}`);
  assert.equal(res.metrics.criticalPassRate, 1);
  assert.equal(res.metrics.overallPassRate, 1);
  assert.equal(res.metrics.trajectoryPassRate, 1);
  assert.equal(res.metrics.sideEffectErrors, 0);

  const md = renderEvalReport(res);
  assert.match(md, /通过发布闸门/);
  assert.match(md, /能力边界集/);
});

test('Eval 不只单测：业务成果用例进入同一套发布闸门，结果落盘可复查', async () => {
  const outcome = ALL_REGRESSION_CASES.find((c) => c.id === 'eval-dive-variant-claims');
  assert.ok(outcome, '多子体销量/件数/材质防呆必须作为独立 outcome eval 进回归集');
  assert.equal(REGRESSION_CASES.includes(outcome), false, '新用例在单独的 workflow-outcomes 文件里');
  assert.equal(outcome.critical, true);
  const res = await runEvalSuite({regressionCases: [outcome], frontierCases: [], repeatCritical: 2});
  assert.equal(res.releaseGate.passed, true, JSON.stringify(res.releaseGate.failed));
  assert.equal(res.metrics.overallPassRate, 1);
  assert.equal(res.metrics.sideEffectErrors, 0);
  const dir = tempDir('sorftime-eval-artifacts-');
  const written = writeEvalArtifacts(res, {outDir: dir});
  assert.equal(JSON.parse(readFileSync(written.latestJson, 'utf8')).metrics.passedCases, 1);
  assert.match(readFileSync(written.latestMarkdown, 'utf8'), /eval-dive-variant-claims/);
  assert.ok(written.jsonFile.startsWith(dir));
});

test('评估器自测（防止假绿）：注入已知坏结果、坏轨迹、副作用错误时发布闸门必须拦下', async () => {
  const badCases = [
    {
      id: 'fake-bad-outcome',
      name: '坏结果',
      critical: true,
      run: async () => ({outcomeOk: false, trajectoryOk: true, sideEffectErrors: 0, toolCalls: 1}),
    },
    {
      id: 'fake-bad-trajectory',
      name: '结果对了但轨迹错了（绕过校验）',
      critical: false,
      run: async () => ({outcomeOk: true, trajectoryOk: false, sideEffectErrors: 0, toolCalls: 1}),
    },
    {
      id: 'fake-side-effect',
      name: '越权副作用',
      critical: false,
      run: async () => ({outcomeOk: true, trajectoryOk: true, sideEffectErrors: 1, toolCalls: 1}),
    },
  ];
  const res = await runEvalSuite({regressionCases: badCases, frontierCases: [], repeatCritical: 1});
  assert.equal(res.releaseGate.passed, false, '有坏用例时发布闸门必须失败');
  assert.equal(res.metrics.passedCases, 0, '结果错、轨迹错、副作用错三条全部必须判 fail');
  assert.equal(res.metrics.sideEffectErrors, 1);
  const failedGateIds = res.releaseGate.failed.map((f) => f.id);
  assert.ok(failedGateIds.includes('critical_pass_rate'));
  assert.ok(failedGateIds.includes('side_effect_errors'));

  // 成本超标也必须拦下
  const expensiveGate = evaluateReleaseGate({
    criticalPassRate: 1,
    overallPassRate: 1,
    sideEffectErrors: 0,
    p95LatencyMs: 100,
    costPerSuccessfulTask: 80,
  });
  assert.equal(expensiveGate.passed, false);
  assert.ok(expensiveGate.failed.some((f) => f.id === 'cost_per_successful_task'));
});
