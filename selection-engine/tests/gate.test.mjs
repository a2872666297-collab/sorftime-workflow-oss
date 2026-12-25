// gate.test.mjs — 第 6 步验证：一键确定性发布闸门（裸调/密钥/防跳过测试扫描 + 快速闸门端到端）
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';
import {tempDir} from './_tmpdir.mjs';

offlineEnv();
const {scanBareCallTool, scanBareCliSpawn, scanSecrets, scanTestIntegrity, runGate, renderGateReport} =
  await import('../programs/gate.mjs');
const {BRANCH_COMPLEXITY_LIMIT, MODULE_LINE_CEILING, scanModuleHealth} = await import('../audit/module-health.mjs');

test('静态扫描守卫自测：真能抓到裸调、硬编码密钥和 test.skip 钻空子', () => {
  const dir = tempDir('gate-scan-');
  writeFileSync(join(dir, 'bad-call.mjs'), "import {callTool} from '../platforms/core/mcp.mjs';\n");
  writeFileSync(join(dir, 'bad-secret.mjs'), `const k = '${'sk-' + '1234567890abcdef1234567890abcdef'}';\n`);
  writeFileSync(join(dir, 'bad-skip.test.mjs'), `${'test.' + 'skip'}('sneaky', () => {});\n`);

  assert.equal(scanBareCallTool(dir).length, 1, '必须抓到裸调 callTool');
  assert.equal(scanSecrets([dir]).length, 1, '必须抓到硬编码 sk- 密钥');
  assert.equal(scanTestIntegrity(dir).length, 1, '必须抓到 test.skip');
});

test('CLI 出口扫描：绕过 cliCall 起进程要被抓到，光在注释里提一句不算', () => {
  const dir = tempDir('gate-cli-scan-');
  writeFileSync(
    join(dir, 'bad-cli.mjs'),
    "import {execFileSync} from 'node:child_process';\nconst out = execFileSync(process.execPath, [resolveCliEntry(), 'api', 'ProductRequest', '{}'], {encoding: 'utf8'});\n",
  );
  writeFileSync(
    join(dir, 'ok-cli.mjs'),
    "import {cliCall} from '../platforms/core/cli.mjs';\n// 命令行入口 sorftime-cli 由 cliCall 统一起，这里只提一句\nexport const body = () => cliCall('ProductRequest', {asin: 'B0X'}, {domain: 1});\n",
  );
  const findings = scanBareCliSpawn(dir);
  assert.equal(findings.length, 1, JSON.stringify(findings));
  assert.match(findings[0].file, /bad-cli\.mjs$/);
});

test('模块健康门禁：机械拆分 / 模块过大 / 新函数超分支复杂度拦截，存量基线只许降不许涨', () => {
  const dir = tempDir('gate-health-');
  mkdirSync(join(dir, 'selection-engine', 'programs'), {recursive: true});
  mkdirSync(join(dir, 'selection-engine', 'tests'), {recursive: true});
  writeFileSync(join(dir, 'selection-engine', 'programs', 'mech.part-01.mjs'), 'export const x = 1;\n');
  writeFileSync(
    join(dir, 'selection-engine', 'programs', 'huge.mjs'),
    Array.from({length: MODULE_LINE_CEILING + 1}, (_, i) => '// line ' + i).join('\n') + '\n',
  );
  const branches = (n, name) =>
    'export function ' + name + '(x) {\n' + '  if (x > 0) { x -= 1; }\n'.repeat(n) + '  return x;\n}\n';
  writeFileSync(
    join(dir, 'selection-engine', 'programs', 'complex.mjs'),
    branches(BRANCH_COMPLEXITY_LIMIT, 'tooComplex'),
  );
  writeFileSync(
    join(dir, 'selection-engine', 'programs', 'legacy.mjs'),
    branches(40, 'legacyFn') + branches(60, 'grownFn'),
  );
  writeFileSync(join(dir, 'selection-engine', 'tests', 'huge.test.mjs'), 'if (a) { if (b) {} }\n'.repeat(20));
  const baseline = {
    'selection-engine/programs/legacy.mjs::legacyFn': 50,
    'selection-engine/programs/legacy.mjs::grownFn': 55,
  };
  const r = scanModuleHealth({root: dir, baseline});
  const rules = r.findings.map((f) => f.rule).sort();
  assert.deepEqual(
    rules,
    ['branch-complexity-limit', 'branch-complexity-ratchet', 'mechanical-split', 'module-size-limit'],
    JSON.stringify(r.findings),
  );
  assert.ok(r.findings.some((f) => f.file === 'selection-engine/programs/mech.part-01.mjs'));
  assert.ok(r.findings.some((f) => f.file === 'selection-engine/programs/huge.mjs'));
  assert.ok(r.findings.some((f) => f.file === 'selection-engine/programs/complex.mjs'));
  assert.ok(
    r.findings.some((f) => f.file === 'selection-engine/programs/legacy.mjs' && f.rule === 'branch-complexity-ratchet'),
  );
  assert.equal(r.baselined, 2);
  assert.ok(!r.findings.some((f) => f.file === 'selection-engine/tests/huge.test.mjs'), '测试文件不计入');
});

test('真实仓库模块健康：0 越线，禁止机械拆分，存量复杂度基线全部受控', () => {
  const r = scanModuleHealth({root: process.cwd()});
  assert.equal(r.findings.length, 0, JSON.stringify(r.findings.slice(0, 5)));
  assert.ok(r.checked > 300, '扫描到的生产 .mjs 数量应覆盖全仓');
  // 2026-12-25 存量高分支函数全部降到阈值内，基线清零（baselineTotal 可为 0）；非空时仍要求每条都命中当前代码。
  assert.equal(r.baselined, r.baselineTotal, '基线清单应全部命中当前代码（无过期项）');
});

test('快速发布闸门（catalog + 静态守卫 + 新鲜度 + Agent Eval）全通过', async () => {
  const res = await runGate({fast: true, repeatCritical: 1});
  assert.equal(res.passed, true, `快速闸门失败：${JSON.stringify(res.failedBlocking)}`);
  const md = renderGateReport(res);
  assert.match(md, /全部通过/);
  assert.match(md, /agent-evals/);
  assert.ok(
    res.steps.some((s) => s.id === 'architecture' && s.ok),
    '快速闸门必须带架构依赖检查',
  );
  assert.ok(
    res.steps.some((s) => s.id === 'module-health' && s.ok),
    '快速闸门必须带模块健康门禁',
  );
  assert.ok(
    res.steps.some((s) => s.id === 'contradictions' && s.ok),
    '快速闸门必须带最新蓝海轮次的自相矛盾巡检',
  );
  assert.ok(
    res.steps.some((s) => s.id === 'correction-loop' && s.ok),
    '快速闸门必须带纠错闭环台账校验',
  );
});

test('gate 跑单元测试的环境与 run-tests 直跑一致：不塞离线开关、不继承外部 NODE_V8_COVERAGE', async () => {
  const {readFileSync} = await import('node:fs');
  const {offlineTestEnv} = await import('../programs/gate.mjs');
  const src = readFileSync(new URL('../programs/gate.mjs', import.meta.url), 'utf8');
  assert.match(src, /export function offlineTestEnv/);
  assert.match(src, /env: offlineTestEnv\(\)/);
  const env = offlineTestEnv({
    PATH: 'x',
    SORFTIME_WEB_DISABLED: '1',
    SORFTIME_LOCAL_DISABLED: '1',
    SORFTIME_APPROVE_CREDITS: '1',
    TRACEPARENT: '00-abc',
    NODE_V8_COVERAGE: 'C:/tmp/outer-coverage',
  });
  assert.deepEqual(env, {PATH: 'x'});
});

test('parseTestCounts：TAP（# pass N）与 spec（ℹ pass N，含 ANSI 颜色码）都解析正确', async () => {
  const {parseTestCounts} = await import('../programs/gate.mjs');
  const tap = [
    '1..94',
    '# tests 94',
    '# suites 0',
    '# pass 94',
    '# fail 0',
    '# cancelled 0',
    '# skipped 0',
    '# todo 0',
    '',
  ].join('\n');
  assert.deepEqual(parseTestCounts(tap), {tests: 94, pass: 94, fail: 0, cancelled: 0, skipped: 0, todo: 0});

  const spec = ['ℹ tests 13', 'ℹ pass 10', 'ℹ fail 1', 'ℹ cancelled 2', 'ℹ skipped 0', 'ℹ todo 0'].join('\n');
  assert.deepEqual(parseTestCounts(spec), {tests: 13, pass: 10, fail: 1, cancelled: 2, skipped: 0, todo: 0});

  const colored = '\x1b[32mℹ pass 12\x1b[39m\n\x1b[31mℹ fail 0\x1b[39m\n';
  const c = parseTestCounts(colored);
  assert.equal(c.pass, 12);
  assert.equal(c.fail, 0);
});

test('parseTestCounts：cancelled 单列解析且 gate 判 ok 条件要求 cancelled===0；无摘要时各字段为 null', async () => {
  const {readFileSync} = await import('node:fs');
  const {parseTestCounts} = await import('../programs/gate.mjs');
  const cancelledOut = '# tests 10\n# pass 6\n# fail 0\n# cancelled 4\n# skipped 0\n';
  const counts = parseTestCounts(cancelledOut);
  assert.equal(counts.cancelled, 4);
  assert.equal(counts.pass, 6);
  const src = readFileSync(new URL('../programs/gate.mjs', import.meta.url), 'utf8');
  assert.match(src, /cancelCount === 0/, 'cancelled > 0 时 runOfflineUnitTests 的 ok 必须为 false');

  for (const empty of ['', 'Error: boom\n    at file:///x.mjs:1:1', '# Subtest: xxx\nok 1 - xxx']) {
    assert.deepEqual(parseTestCounts(empty), {
      tests: null,
      pass: null,
      fail: null,
      cancelled: null,
      skipped: null,
      todo: null,
    });
  }
});

test('parseTestCounts：行首锚定——忽略缩进子测试汇总、正文引用，取末尾顶层总计（不取首个匹配）', async () => {
  const {parseTestCounts} = await import('../programs/gate.mjs');
  const messy = [
    '# Subtest: outer',
    '    # pass 888',
    '    # fail 7',
    '    # Subtest: inner',
    '# pass 2',
    '日志正文里写着 "# pass 999" 和 "ℹ pass 888" 都不能算',
    '1..94',
    '# tests 94',
    '# pass 94',
    '# fail 0',
    '# cancelled 0',
    '# skipped 0',
  ].join('\n');
  const c = parseTestCounts(messy);
  assert.equal(c.pass, 94, '不被缩进的 888 或首个 # pass 2 干扰，取末尾顶层 # pass 94');
  assert.equal(c.fail, 0, '缩进的 # fail 7 不算顶层 fail');
});

test('覆盖率范围防污染（2026-12-23 根因回归）：孙进程把仓库外脚本写进 NODE_V8_COVERAGE 也不计入报告', async () => {
  const {spawnSync} = await import('node:child_process');
  const {offlineCliEnv} = await import('./_f009-cli.mjs');
  // _f009-cli 的子进程环境也不许把当前测试进程的 NODE_V8_COVERAGE 传下去
  const prev = process.env.NODE_V8_COVERAGE;
  process.env.NODE_V8_COVERAGE = 'C:/tmp/fake-parent-cov';
  try {
    assert.equal(offlineCliEnv().NODE_V8_COVERAGE, undefined, 'offlineCliEnv 必须删掉 NODE_V8_COVERAGE');
  } finally {
    if (prev === undefined) delete process.env.NODE_V8_COVERAGE;
    else process.env.NODE_V8_COVERAGE = prev;
  }

  // 在真实临时目录造一个小型仓库（run-tests.mjs 按自身位置推 repoRoot）：
  // 测试里 spawn 一个位于「仓库外」的脚本并继承 process.env（内含 node --test 塞的 NODE_V8_COVERAGE）。
  // 没有 --test-coverage-include 锚定本仓库时，outside-pollute.mjs 必然进覆盖率报告（原 85.08 的成因）。
  const tmp = tempDir('gate-cov-scope-');
  const outsideDir = tempDir('gate-cov-outside-');
  mkdirSync(join(tmp, 'scripts', 'ci'), {recursive: true});
  mkdirSync(join(tmp, 'selection-engine', 'tests'), {recursive: true});
  mkdirSync(join(tmp, 'selection-engine', 'src'), {recursive: true});
  const {copyFileSync} = await import('node:fs');
  const {fileURLToPath} = await import('node:url');
  copyFileSync(
    fileURLToPath(new URL('../../scripts/ci/run-tests.mjs', import.meta.url)),
    join(tmp, 'scripts', 'ci', 'run-tests.mjs'),
  );
  writeFileSync(
    join(tmp, 'quality-baseline.json'),
    JSON.stringify({coveragePercent: {lines: 0, branches: 0, functions: 0}}),
  );
  writeFileSync(
    join(tmp, 'selection-engine', 'src', 'add.mjs'),
    'export const add = (a, b) => a + b;\nexport const unused = () => 0;\n',
  );
  writeFileSync(
    join(outsideDir, 'outside-pollute.mjs'),
    'const x = Number(process.argv[2] ?? 0);\nif (x > 100) { console.log("never"); }\nconsole.log(x + 1);\n',
  );
  writeFileSync(
    join(tmp, 'selection-engine', 'tests', 'ok.test.mjs'),
    [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import {spawnSync} from 'node:child_process';",
      "import {add} from '../src/add.mjs';",
      "test('ok', () => {",
      '  assert.equal(add(1, 2), 3);',
      '  const r = spawnSync(process.execPath, [process.env.OUTSIDE_SCRIPT, "1"], {env: {...process.env}, encoding: "utf8"});',
      '  assert.equal(r.status, 0);',
      '});',
    ].join('\n'),
  );
  const res = spawnSync(process.execPath, [join(tmp, 'scripts', 'ci', 'run-tests.mjs')], {
    cwd: tmp,
    env: offlineCliEnv({OUTSIDE_SCRIPT: join(outsideDir, 'outside-pollute.mjs')}),
    encoding: 'utf8',
    timeout: 60000,
  });
  const out = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  assert.equal(res.status, 0, `小镜像 run-tests 应通过：${out.slice(-1500)}`);
  assert.match(out, /add\.mjs/, '仓库内源码文件必须进覆盖率报告');
  assert.doesNotMatch(out, /outside-pollute\.mjs/, '仓库外孙进程脚本即使继承 NODE_V8_COVERAGE 也绝不能进覆盖率报告');
});
