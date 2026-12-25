// mutation-all.test.mjs — 全仓库变异计划：只保留有直接/子进程测试的目标；剔除 gate.test.mjs 与源码断言用例；0 变异体标 skipped-no-mutants。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  GATE_TEST,
  buildMutationPlan,
  commandFor,
  hashTarget,
  isZeroMutantRun,
  skipPatternFor,
} from '../../scripts/evals/mutation-all.mjs';
import {findSourceAssertionCases} from '../../scripts/evals/mutation-source-asserts.mjs';

test('全仓库变异计划只保留直接/子进程测试目标，仅传递覆盖与无可用测试如实归类', () => {
  const plan = buildMutationPlan();
  assert.ok(plan.scope.totalTargets > 300, `生产目标太少：${plan.scope.totalTargets}`);
  assert.equal(
    plan.stats.direct + plan.stats.spawn + plan.stats.transitive + plan.stats.noTests,
    plan.scope.totalTargets,
  );
  assert.equal(plan.targets.length + plan.stats.transitive, plan.scope.totalTargets);
  assert.equal(plan.scope.plannedTargets, plan.targets.length);
  assert.equal(plan.targets.filter((t) => t.mode === 'transitive').length, 0);
  assert.equal(plan.stats.transitive, plan.scope.totalTargets - plan.targets.length);
  assert.ok(plan.stats.transitive > 0, '只有传递覆盖的模块不应作为独立变异目标');
  const byTarget = new Map(plan.targets.map((t) => [t.target, t]));
  const backup = byTarget.get('selection-engine/audit/backup.mjs');
  assert.equal(backup?.mode, 'direct');
  assert.ok(backup?.tests.includes('selection-engine/tests/backup.test.mjs'));
  const chargeable = byTarget.get('selection-engine/economics/chargeable-weight.mjs');
  assert.equal(chargeable?.mode, 'direct');
  assert.ok(chargeable?.tests.includes('selection-engine/tests/property-contracts.test.mjs'));
  // gate.test.mjs 依赖沙箱忽略的 out/ 产物，任何目标的测试列表都不再带它；文件名带 -gate 的测试不能误伤。
  assert.equal(
    plan.targets.some((t) => t.tests.includes(GATE_TEST)),
    false,
  );
  assert.ok(
    byTarget
      .get('selection-engine/compliance/legal-bucket.mjs')
      ?.tests.includes('selection-engine/tests/blueocean-patent-gate.test.mjs'),
    '只剔除 gate.test.mjs，不能误伤 *-gate.test.mjs',
  );
  // 只剩 gate.test.mjs 的模块归 no-tests（不假装覆盖），其余目标必须 tests 非空。
  const noTests = plan.targets.filter((t) => t.mode === 'no-tests');
  assert.deepEqual(
    noTests.map((t) => t.target),
    ['selection-engine/programs/gate.mjs'],
  );
  assert.equal(plan.stats.noTests, 1);
  assert.ok(plan.stats.spawn > 0, '顶层 CLI 目标应有子进程执行型测试关联');
  for (const t of plan.targets) {
    if (t.mode === 'no-tests') {
      assert.equal(t.tests.length, 0);
      continue;
    }
    assert.ok(t.tests.length > 0, `${t.target}（${t.mode}）没有关联测试`);
    assert.ok(t.mode === 'direct' || t.mode === 'spawn');
  }
  assert.ok(plan.targets.every((t) => /^(selection-engine|scripts)\//.test(t.target)));
  assert.notEqual(hashTarget('selection-engine/audit/backup.mjs'), hashTarget('selection-engine/audit/notify.mjs'));
});

test('测试 helper 模块的依赖仍计入直接覆盖（拆分测试后不丢 mutation 映射）', () => {
  const plan = buildMutationPlan();
  const byTarget = new Map(plan.targets.map((t) => [t.target, t]));
  const dive = byTarget.get('selection-engine/programs/dive.mjs');
  assert.equal(dive?.mode, 'direct');
  assert.ok(dive?.tests.includes('selection-engine/tests/dive.test.mjs'));
  const flow = byTarget.get('selection-engine/programs/dive/flow.mjs');
  assert.ok(flow?.tests.includes('selection-engine/tests/dive.test.mjs'));
  const autoPatent = byTarget.get('selection-engine/programs/blueocean/auto-patent-deep.mjs');
  assert.ok(autoPatent?.tests.includes('selection-engine/tests/blueocean-auto-patent-deep.test.mjs'));
});

test('源码断言用例按目标映射跳过，读文档的用例不误伤', () => {
  const plan = buildMutationPlan();
  const runConfig = plan.targets.find((t) => t.target === 'selection-engine/programs/blueocean/run-config-core.mjs');
  assert.ok(runConfig?.tests.includes('selection-engine/tests/blueocean-entry-policy.test.mjs'));
  assert.ok(runConfig?.skipTests?.includes('接线：配置阶段先跑画像策略 agent，报告写出策略表'));
  const account = plan.targets.find((t) => t.target === 'selection-engine/programs/blueocean/account.mjs');
  assert.ok(account?.skipTests?.includes('blueocean 算账后确实调用了硬门，不是只留了纯函数'));
  // 只断言文档/配置文本的用例（读 AGENTS.md 等）不应进入 skip 名单。
  assert.equal(
    plan.targets.some((t) => (t.skipTests ?? []).some((name) => name.includes('AGENTS.md'))),
    false,
  );
});

test('findSourceAssertionCases：只挑出读生产源码并拿文本断言的用例', () => {
  const root = mkdtempSync(join(tmpdir(), 'mutation-source-assert-'));
  try {
    const testsDir = join(root, 'selection-engine', 'tests');
    mkdirSync(testsDir, {recursive: true});
    writeFileSync(
      join(testsDir, 'sample.test.mjs'),
      [
        "import {readFileSync} from 'node:fs';",
        "import {fileURLToPath} from 'node:url';",
        "test('源码断言用例', () => {",
        "  const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');",
        "  const core = read('../programs/x.mjs');",
        '  assert.match(core, /runTask: \\(name, input, opts\\) => runPolicyTask\\(name, input, opts\\)/);',
        '});',
        "test('行为用例', () => {",
        '  assert.match(String(1 + 1), /2/);',
        '});',
      ].join('\n'),
    );
    const cases = findSourceAssertionCases({root, prod: ['selection-engine/programs/x.mjs']});
    assert.deepEqual(cases, [
      {
        file: 'selection-engine/tests/sample.test.mjs',
        name: '源码断言用例',
        targets: ['selection-engine/programs/x.mjs'],
      },
    ]);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('commandFor 用精确匹配的 --test-skip-pattern 跳过源码断言用例，并转义引号/%', () => {
  assert.equal(skipPatternFor(['a "b" %c']), '^(?:a \\x22b\\x22 \\x25c)$');
  assert.equal(
    commandFor(['selection-engine/tests/x.test.mjs'], ['接线：配置阶段先跑画像策略 agent，报告写出策略表']),
    'node --test --test-skip-pattern="^(?:接线：配置阶段先跑画像策略 agent，报告写出策略表)$" "selection-engine/tests/x.test.mjs"',
  );
  assert.equal(commandFor(['selection-engine/tests/x.test.mjs']), 'node --test "selection-engine/tests/x.test.mjs"');
  assert.equal(isZeroMutantRun({files: {}}, 'INFO Instrumented 1 source file(s) with 0 mutant(s)'), true);
  assert.equal(isZeroMutantRun({files: {}}, 'INFO Instrumented 1 source file(s) with 12 mutant(s)'), false);
  assert.equal(isZeroMutantRun({files: {a: {mutants: []}}}, 'with 0 mutant(s)'), false);
});
