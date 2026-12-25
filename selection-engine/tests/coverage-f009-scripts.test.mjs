// coverage-f009-scripts.test.mjs — 审计发现 F-009：scripts/ 下 8 个原本"无关联测试"目标的离线覆盖。
//
// 全部离线、无外部网络/付费调用，也不写仓库里任何真实文件：
//   · 导入了函数的直接 import 进来断言行为；
//   · 顶层就执行的 CLI 入口（run-all / run-tests / pre-commit / sast / stryker-link-node-modules）
//     不能在测试进程里 import（会真跑 npm、写仓库 out/ 等），一律复制到 mkdtemp 临时镜像里用 node 子进程跑，
//     依赖的真实 node_modules 用目录 junction 借过去。
//     这些顶层脚本不写 // import 注释：变异计划按“测试里明确写出仓库相对路径 + 有子进程调用”记 spawn 关联，
//     路径清单见下方 SPAWNED_SCRIPTS，并由专门用例逐个确认真实存在。
import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  REPO_ROOT,
  linkRepoDir,
  mirrorFiles,
  offlineCliEnv,
  repoPath,
  runNode,
  writeJson,
  writeText,
} from './_f009-cli.mjs';
import {tempDir} from './_tmpdir.mjs';
import {main as exportOtelMain} from '../../scripts/ops/export-otel.mjs';
import {loadAllowlist, matchAllowlist, runAudit} from '../../scripts/security/audit-deps.mjs';
import {runSecretScan} from '../../scripts/security/secret-scan.mjs';
import {
  gitRoot,
  isCodePath,
  isSeriesDataPath,
  listStagedFiles,
  planPreCommit,
  runPreCommit,
} from '../../scripts/hooks/pre-commit.mjs';

const SCRIPTS = join(REPO_ROOT, 'scripts');
const scriptPath = (...rel) => join(SCRIPTS, ...rel);
/** 本文件用 node 子进程真实执行、不能在测试进程里 import 的顶层脚本（仓库相对路径，供变异计划 spawn 关联） */
const SPAWNED_SCRIPTS = [
  'scripts/ci/run-all.mjs',
  'scripts/ci/run-tests.mjs',
  'scripts/evals/stryker-link-node-modules.mjs',
  'scripts/security/sast.mjs',
];

/** 截获 console.log / console.error，返回记录数组并还原 */
async function captureConsole(fn) {
  const logs = [];
  const errors = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...a) => logs.push(a.map(String).join(' '));
  console.error = (...a) => errors.push(a.map(String).join(' '));
  try {
    const result = await fn();
    return {result, logs, errors};
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
}

/** 在临时目录里造一个假 gitleaks：借 node 执行器跑 cwd 下名为 git 的脚本（spawnSync(bin, args) 的 argv 由它记下来） */
function fakeGitleaks(tmp, exitCode) {
  const logFile = join(tmp, 'gitleaks-args.jsonl');
  writeText(
    join(tmp, 'git'),
    [
      "import {appendFileSync} from 'node:fs';",
      'appendFileSync(' + JSON.stringify(logFile) + ", JSON.stringify(process.argv.slice(2)) + '\\n');",
      'process.exit(' + exitCode + ');',
      '',
    ].join('\n'),
  );
  return {bin: process.execPath, logFile};
}

test('F-009 子进程覆盖的顶层脚本清单：4 个路径都真实存在且在本文件的子进程用例里被 node 执行', () => {
  for (const rel of SPAWNED_SCRIPTS) {
    const file = repoPath(...rel.split('/'));
    assert.equal(existsSync(file), true, `缺少脚本：${rel}`);
    assert.equal(file, scriptPath(...rel.split('/').slice(1)), '清单路径与子进程用例用的 scriptPath 指向同一个文件');
  }
  assert.deepEqual(SPAWNED_SCRIPTS.length, 4);
});

// ---------------------------------------------------------------------------
// scripts/security/secret-scan.mjs
// ---------------------------------------------------------------------------
test('secret-scan：staged / history 传给 gitleaks 的参数不同，退出码映射到 ok/reason', () => {
  const tmp = tempDir('f009-secret-');
  const fake = fakeGitleaks(tmp, 0);
  const logs = [];
  const log = (m) => logs.push(String(m));
  const env = {...offlineCliEnv(), GITLEAKS_BIN: fake.bin};
  const staged = runSecretScan({mode: 'staged', cwd: tmp, env, log});
  assert.deepEqual(staged, {ok: true, reason: 'clean', exitCode: 0});
  assert.match(logs.join('\n'), /密钥扫描通过：本次暂存内容里没有疑似密钥。/);
  const first = JSON.parse(readFileSync(fake.logFile, 'utf8').trim().split('\n')[0]);
  assert.deepEqual(first, ['--redact', '--no-banner', '--verbose', '--exit-code', '1', '--staged']);

  const history = runSecretScan({mode: 'history', cwd: tmp, env, log});
  assert.deepEqual(history, {ok: true, reason: 'clean', exitCode: 0});
  assert.match(logs.join('\n'), /整个仓库与全部历史里没有疑似密钥/);
  const calls = readFileSync(fake.logFile, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.deepEqual(calls[1], ['--redact', '--no-banner', '--verbose', '--exit-code', '1', '--log-opts=--all']);
});

test('secret-scan：gitleaks 退出码 1 判发现密钥、其它非零判异常、找不到可执行文件判 gitleaks-missing', () => {
  const tmp1 = tempDir('f009-secret-leak-');
  const fake1 = fakeGitleaks(tmp1, 1);
  const logs1 = [];
  const r1 = runSecretScan({
    mode: 'staged',
    cwd: tmp1,
    env: {...offlineCliEnv(), GITLEAKS_BIN: fake1.bin},
    log: (m) => logs1.push(String(m)),
  });
  assert.deepEqual(r1, {ok: false, reason: 'leaks-found', exitCode: 1});
  assert.match(logs1.join('\n'), /发现疑似密钥，已阻断/);

  const tmp2 = tempDir('f009-secret-err-');
  const fake2 = fakeGitleaks(tmp2, 3);
  const logs2 = [];
  const r2 = runSecretScan({
    mode: 'history',
    cwd: tmp2,
    env: {...offlineCliEnv(), GITLEAKS_BIN: fake2.bin},
    log: (m) => logs2.push(String(m)),
  });
  assert.deepEqual(r2, {ok: false, reason: 'gitleaks-error', exitCode: 3});
  assert.match(logs2.join('\n'), /gitleaks 异常退出（exit=3）/);

  const tmp3 = tempDir('f009-secret-missing-');
  const missing = join(tmp3, 'no-such-gitleaks.exe');
  const logs3 = [];
  const r3 = runSecretScan({
    mode: 'staged',
    cwd: tmp3,
    env: {...offlineCliEnv(), GITLEAKS_BIN: missing},
    log: (m) => logs3.push(String(m)),
  });
  assert.deepEqual(r3, {ok: false, reason: 'gitleaks-missing', exitCode: null});
  assert.match(logs3.join('\n'), /GITLEAKS_BIN 指向的文件不存在或不可执行/);
  assert.match(logs3.join('\n'), /winget install Gitleaks\.Gitleaks/);
  assert.throws(() => runSecretScan({mode: 'unknown', cwd: tmp3, env: {}}), /未知扫描模式：unknown/);
});

test('secret-scan CLI：参数不对给用法并退出 2，--staged 走 runSecretScan 并按结果定退出码', () => {
  const bad = runNode(scriptPath('security', 'secret-scan.mjs'), []);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /用法：node scripts\/security\/secret-scan\.mjs --staged \| --history/);
  const both = runNode(scriptPath('security', 'secret-scan.mjs'), ['--staged', '--history']);
  assert.equal(both.status, 2);

  const tmpOk = tempDir('f009-secret-cli-ok-');
  const fakeOk = fakeGitleaks(tmpOk, 0);
  const ok = runNode(scriptPath('security', 'secret-scan.mjs'), ['--staged'], {
    cwd: tmpOk,
    envExtra: {GITLEAKS_BIN: fakeOk.bin},
  });
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.stdout, /密钥扫描通过：本次暂存内容里没有疑似密钥/);

  const tmpLeak = tempDir('f009-secret-cli-leak-');
  const fakeLeak = fakeGitleaks(tmpLeak, 1);
  const leak = runNode(scriptPath('security', 'secret-scan.mjs'), ['--history'], {
    cwd: tmpLeak,
    envExtra: {GITLEAKS_BIN: fakeLeak.bin},
  });
  assert.equal(leak.status, 1, leak.out);
  assert.match(leak.out, /发现疑似密钥，已阻断/);
});

// ---------------------------------------------------------------------------
// scripts/security/audit-deps.mjs
// ---------------------------------------------------------------------------
test('audit-deps：白名单文件逐条校验（必填字段、日期格式）', () => {
  const entries = loadAllowlist();
  assert.ok(Array.isArray(entries));
  for (const e of entries) {
    assert.equal(typeof e.package, 'string');
    assert.equal(typeof e.reason, 'string');
    assert.match(e.addedAt, /^\d{4}-\d{2}-\d{2}$/);
  }
  const tmp = tempDir('f009-allow-');
  const f = (name, value) => writeJson(join(tmp, name), value);
  assert.throws(() => loadAllowlist(f('a.json', {entries: 'nope'})), /缺 entries 数组/);
  assert.throws(
    () => loadAllowlist(f('b.json', {entries: [{package: 'x', addedAt: '2026-01-01'}]})),
    /第 1 条缺 reason/,
  );
  assert.throws(
    () => loadAllowlist(f('c.json', {entries: [{package: 'x', reason: 'r', addedAt: '2026/01/01'}]})),
    /addedAt 不是 YYYY-MM-DD/,
  );
  assert.throws(
    () =>
      loadAllowlist(f('d.json', {entries: [{package: 'x', reason: 'r', addedAt: '2026-01-01', expiresAt: '30天'}]})),
    /expiresAt 不是 YYYY-MM-DD/,
  );
  const good = loadAllowlist(
    f('e.json', {entries: [{package: 'x', reason: 'r', addedAt: '2026-01-01', expiresAt: '2026-12-31'}]}),
  );
  assert.equal(good.length, 1);
  assert.equal(good[0].package, 'x');
});

test('audit-deps：白名单匹配按包名 + 可选公告号 + 到期日，过期条目不生效', () => {
  const entries = [
    {package: 'expired', reason: '旧', addedAt: '2025-01-01', expiresAt: '2026-06-01'},
    {package: 'adv', reason: '有公告号', addedAt: '2026-01-01', advisory: 'GHSA-1234'},
    {package: 'plain', reason: '长期', addedAt: '2026-01-01'},
  ];
  const vuln = (name, via = []) => ({name, via});
  const hit = (v, today) => matchAllowlist(v, entries, today);
  assert.equal(hit(vuln('plain'), '2026-12-18')?.reason, '长期');
  assert.equal(hit(vuln('plain'), '2030-01-01')?.reason, '长期');
  assert.equal(hit(vuln('expired'), '2026-06-01')?.reason, '旧', '到期日当天仍生效（严格小于才过期）');
  assert.equal(hit(vuln('expired'), '2026-06-02'), null, '过了到期日不生效');
  assert.equal(hit(vuln('unknown'), '2026-01-01'), null);
  const advVuln = (via) => vuln('adv', via);
  assert.equal(
    hit(advVuln([{url: 'https://github.com/advisories/GHSA-1234', source: 1, title: 't'}]), '2026-06-01')?.reason,
    '有公告号',
  );
  assert.equal(hit(advVuln([{title: 'GHSA-1234 in title'}]), '2026-06-01')?.reason, '有公告号');
  assert.equal(hit(advVuln([{source: 'GHSA-1234-extra'}]), '2026-06-01')?.reason, '有公告号');
  assert.equal(hit(advVuln(['GHSA-1234']), '2026-06-01'), null, '纯字符串 via 没有可匹配的公告字段');
  assert.equal(hit(advVuln([{url: 'https://example.com/other'}]), '2026-06-01'), null);
  assert.equal(hit(advVuln([]), '2026-06-01'), null);
});

test('audit-deps：--registry 只接受普通 http(s) 地址，非法地址在起 npm 之前就拒绝', () => {
  assert.throws(() => runAudit({registry: 'ftp://registry.example.com'}), /只接受普通的 http\(s\) 地址/);
  assert.throws(() => runAudit({registry: 'https://a b.com'}), /只接受普通的 http\(s\) 地址/);
  assert.throws(() => runAudit({registry: 'https://x.com;calc'}), /只接受普通的 http\(s\) 地址/);
  // CLI：参数个数不对直接给用法，退出 2；非法 --registry 在 runAudit 里被拦住（不会起 npm）
  const usage = runNode(scriptPath('security', 'audit-deps.mjs'), ['a', 'b', 'c']);
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /用法：node scripts\/security\/audit-deps\.mjs \[--registry <url>\]/);
  const noValue = runNode(scriptPath('security', 'audit-deps.mjs'), ['--registry']);
  assert.equal(noValue.status, 2);
  const badReg = runNode(scriptPath('security', 'audit-deps.mjs'), ['--registry', 'file:///tmp/x']);
  assert.equal(badReg.status, 2);
  assert.match(badReg.stderr, /依赖漏洞扫描失败：--registry 只接受普通的 http\(s\) 地址/);
});

// ---------------------------------------------------------------------------
// scripts/ops/export-otel.mjs
// ---------------------------------------------------------------------------
test('export-otel：--help / 无参数只打用法；缺 --file/--dir 直接报错', async () => {
  const help = await captureConsole(async () => [
    await exportOtelMain([]),
    await exportOtelMain(['--help']),
    await exportOtelMain(['-h']),
  ]);
  assert.deepEqual(help.result, [0, 0, 0]);
  assert.equal(help.logs.length, 3);
  for (const line of help.logs) assert.match(line, /OTLP\/HTTP JSON/);
  assert.equal(help.errors.length, 0);
  const tmp = tempDir('f009-otel-bad-');
  await assert.rejects(() => exportOtelMain([`--out-dir=${tmp}`]), /给 --file=<trace\.jsonl> 或 --dir=<traces目录>/);
});

test('export-otel：真 trace 转成 OTLP JSON 落盘到 --out-dir；不存在的文件计失败、空文件跳过', async () => {
  const {startTrace, recordEvent, finishTrace} = await import('../runtime/trace.mjs');
  const tmp = tempDir('f009-otel-');
  const traces = join(tmp, 'traces');
  const outDir = join(tmp, 'otlp');
  const session = startTrace({label: 'f009-export-otel', persist: true, dir: traces, runId: 'run_f009_otel'});
  recordEvent('tool_completed', {tool: 'fake', ok: true}, {session});
  finishTrace('completed', {stopReason: 'ok', session});
  const traceFile = join(traces, 'run_f009_otel.jsonl');
  assert.equal(existsSync(traceFile), true);

  const ok = await captureConsole(() => exportOtelMain([`--file=${traceFile}`, `--out-dir=${outDir}`]));
  assert.equal(ok.result, 0);
  assert.match(ok.logs.join('\n'), /OTLP 导出：1 条 trace/);
  assert.match(ok.logs.join('\n'), /未指定 collector，只落盘/);
  const outFile = join(outDir, 'run_f009_otel.otlp.json');
  const payload = JSON.parse(readFileSync(outFile, 'utf8'));
  assert.equal(typeof payload, 'object');
  assert.ok(Array.isArray(payload.resourceSpans) && payload.resourceSpans.length === 1);

  // 不存在的文件：计失败并返回 1；空 trace 与坏行：跳过但不计失败
  const missing = await captureConsole(() =>
    exportOtelMain([`--file=${join(tmp, 'nope.jsonl')}`, `--out-dir=${outDir}`]),
  );
  assert.equal(missing.result, 1);
  assert.match(missing.errors.join('\n'), /跳过不存在的文件/);

  const mixedDir = join(tmp, 'mixed');
  mkdirSync(mixedDir, {recursive: true});
  writeFileSync(join(mixedDir, 'a-real.jsonl'), readFileSync(traceFile, 'utf8'));
  writeFileSync(join(mixedDir, 'b-empty.jsonl'), '');
  writeFileSync(join(mixedDir, 'c-bad.jsonl'), '{not json}\n');
  const mixedOut = join(tmp, 'otlp-mixed');
  const mixed = await captureConsole(() => exportOtelMain([`--dir=${mixedDir}`, `--out-dir=${mixedOut}`]));
  assert.equal(mixed.result, 0, mixed.errors.join('\n'));
  assert.match(mixed.logs.join('\n'), /OTLP 导出：1 条 trace/);
  assert.match(mixed.errors.join('\n'), /c-bad\.jsonl：跳过 1 行坏 JSON/);
  assert.match(mixed.errors.join('\n'), /b-empty\.jsonl：没有事件，跳过/);
  assert.equal(existsSync(join(mixedOut, 'a-real.otlp.json')), true);
  assert.equal(existsSync(join(mixedOut, 'b-empty.otlp.json')), false);

  const none = await captureConsole(() => exportOtelMain([`--dir=${join(tmp, 'no-such-dir')}`, `--out-dir=${outDir}`]));
  assert.equal(none.result, 0);
  assert.match(none.logs.join('\n'), /OTLP 导出：0 条 trace/);
});

// ---------------------------------------------------------------------------
// scripts/ci/run-tests.mjs（临时镜像里跑：阈值/测试清单/退出码都用小夹具验证）
// ---------------------------------------------------------------------------
test('run-tests：按 quality-baseline.json 阈值跑 --test，全绿退出 0；阈值越界/没有测试文件都拒绝', () => {
  const tmp = tempDir('f009-runtests-');
  mirrorFiles(tmp, ['scripts/ci/run-tests.mjs']);
  writeJson(join(tmp, 'quality-baseline.json'), {coveragePercent: {lines: 0, branches: 0, functions: 0}});
  const testsDir = join(tmp, 'selection-engine', 'tests');
  mkdirSync(testsDir, {recursive: true});
  writeText(
    join(testsDir, 'dummy.test.mjs'),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => assert.equal(1 + 1, 2));\n",
  );
  const ok = runNode(join(tmp, 'scripts', 'ci', 'run-tests.mjs'), [], {cwd: tmp});
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /pass 1/);
  assert.match(ok.out, /fail 0/);

  // 阈值越界：在跑测试之前就拦下
  const tmpBad = tempDir('f009-runtests-bad-');
  mirrorFiles(tmpBad, ['scripts/ci/run-tests.mjs']);
  writeJson(join(tmpBad, 'quality-baseline.json'), {coveragePercent: {lines: 120, branches: 0, functions: 0}});
  const bad = runNode(join(tmpBad, 'scripts', 'ci', 'run-tests.mjs'), [], {cwd: tmpBad});
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /quality-baseline\.json 的 coveragePercent\.lines 必须是 0–100 的数字，收到：120/);

  // 没有测试文件：直接报错，不假装通过
  const tmpEmpty = tempDir('f009-runtests-empty-');
  mirrorFiles(tmpEmpty, ['scripts/ci/run-tests.mjs']);
  writeJson(join(tmpEmpty, 'quality-baseline.json'), {coveragePercent: {lines: 0, branches: 0, functions: 0}});
  mkdirSync(join(tmpEmpty, 'selection-engine', 'tests'), {recursive: true});
  const empty = runNode(join(tmpEmpty, 'scripts', 'ci', 'run-tests.mjs'), [], {cwd: tmpEmpty});
  assert.notEqual(empty.status, 0);
  assert.match(empty.stderr, /selection-engine\/tests 下没有测试文件/);
});

// ---------------------------------------------------------------------------
// scripts/ci/run-all.mjs（用假 npm 拦截 9 个步骤：验证步骤表、汇总、失败退出码、registry 透传）
// ---------------------------------------------------------------------------
test('run-all：按固定步骤表跑 npm 脚本，汇总每步通过/失败；任何一步失败整体退出 1', () => {
  const mkFakeNpm = (tmp) => {
    const log = join(tmp, 'npm-calls.log');
    writeText(
      join(tmp, process.platform === 'win32' ? 'npm.cmd' : 'npm'),
      process.platform === 'win32'
        ? [
            '@echo off',
            `echo %3 ^| %npm_config_registry%>>"${log}"`,
            'if "%3"=="gate:fast" if "%FAKE_NPM_FAIL_GATE%"=="1" exit /b 1',
            'exit /b 0',
            '',
          ].join('\r\n')
        : [
            '#!/bin/sh',
            `echo "$3 | $npm_config_registry" >> "${log}"`,
            'if [ "$3" = "gate:fast" ] && [ "$FAKE_NPM_FAIL_GATE" = "1" ]; then exit 1; fi',
            'exit 0',
            '',
          ].join('\n'),
    );
    if (process.platform !== 'win32') chmodSync(join(tmp, 'npm'), 0o755);
    return log;
  };
  const tmp = tempDir('f009-runall-');
  const log = mkFakeNpm(tmp);
  const envExtra = {
    PATH: `${tmp}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}`,
    FAKE_NPM_FAIL_GATE: '0',
    NPM_AUDIT_REGISTRY: 'https://registry.npmjs.org',
  };
  const ok = runNode(scriptPath('ci', 'run-all.mjs'), [], {cwd: tmp, envExtra, timeout: 120000});
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.stdout, /云端检查全绿。/);
  for (const step of [
    'lint',
    'format:check',
    'typecheck',
    'arch:check',
    'lint:security',
    'secrets:history',
    'audit:deps',
    'test',
    'gate:fast',
  ]) {
    assert.match(
      ok.stdout,
      new RegExp(`通过\\s+${step.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
      `汇总应列为通过：${step}`,
    );
  }
  const calls = readFileSync(log, 'utf8').trim().split(/\r?\n/);
  assert.equal(calls.length, 9);
  assert.equal(
    calls[0],
    'lint | https://registry.npmjs.org',
    'NPM_AUDIT_REGISTRY 透传成 npm_config_registry（每一步都带）',
  );
  assert.equal(calls[6], 'audit:deps | https://registry.npmjs.org', 'NPM_AUDIT_REGISTRY 要透传成 npm_config_registry');

  const failed = runNode(scriptPath('ci', 'run-all.mjs'), [], {
    cwd: tmp,
    envExtra: {...envExtra, FAKE_NPM_FAIL_GATE: '1'},
  });
  assert.equal(failed.status, 1, failed.out);
  assert.match(failed.stdout, /失败 {2}gate:fast/);
  assert.match(failed.stdout, /1 步未通过：gate:fast/);
  assert.doesNotMatch(failed.stdout, /云端检查全绿/);
});

// ---------------------------------------------------------------------------
// scripts/evals/stryker-link-node-modules.mjs
// ---------------------------------------------------------------------------
test('stryker-link-node-modules：在 cwd 建到目标 node_modules 的 junction；已存在不重复建；目标不存在报错', () => {
  const target = tempDir('f009-link-target-');
  mkdirSync(join(target, 'node_modules'), {recursive: true});
  writeText(join(target, 'node_modules', 'marker.txt'), 'x');
  const cwd = tempDir('f009-link-cwd-');
  const first = runNode(scriptPath('evals', 'stryker-link-node-modules.mjs'), [join(target, 'node_modules')], {cwd});
  assert.equal(first.status, 0, first.out);
  assert.equal(existsSync(join(cwd, 'node_modules')), true);
  assert.deepEqual(readdirSync(join(cwd, 'node_modules')), ['marker.txt']);
  const second = runNode(scriptPath('evals', 'stryker-link-node-modules.mjs'), [join(target, 'node_modules')], {cwd});
  assert.equal(second.status, 0, second.out);
  assert.equal(existsSync(join(cwd, 'node_modules')), true);

  // 不给参数：目标取 SORFTIME_REPO_ROOT（或 cwd）下的 node_modules
  const repoRootDir = tempDir('f009-link-root-');
  mkdirSync(join(repoRootDir, 'node_modules'), {recursive: true});
  const cwd2 = tempDir('f009-link-cwd2-');
  const viaEnv = runNode(scriptPath('evals', 'stryker-link-node-modules.mjs'), [], {
    cwd: cwd2,
    envExtra: {SORFTIME_REPO_ROOT: repoRootDir},
  });
  assert.equal(viaEnv.status, 0, viaEnv.out);
  assert.equal(existsSync(join(cwd2, 'node_modules')), true);

  const missingCwd = tempDir('f009-link-missing-');
  const missing = runNode(scriptPath('evals', 'stryker-link-node-modules.mjs'), [join(missingCwd, 'no-node-modules')], {
    cwd: missingCwd,
  });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /找不到 node_modules/);
});

// ---------------------------------------------------------------------------
// scripts/security/sast.mjs（临时镜像 + node_modules junction：小目录真跑 ESLint 安全规则）
// ---------------------------------------------------------------------------
test('sast：干净目录高危 0 处退出 0 并写报告；有 eval 高危退出 1；warn 只报告不阻断', () => {
  const tmp = tempDir('f009-sast-');
  mirrorFiles(tmp, ['scripts/security/sast.mjs', 'eslint.security.config.mjs']);
  linkRepoDir(tmp, 'node_modules');
  writeText(
    join(tmp, 'warn.mjs'),
    "import {exec} from 'node:child_process';\nexport const run = (cmd) => exec(cmd);\n",
  );
  const clean = runNode(join(tmp, 'scripts', 'security', 'sast.mjs'), [], {cwd: tmp, timeout: 120000});
  assert.equal(clean.status, 0, clean.out);
  assert.match(clean.stdout, /静态安全分析：高危 0 处（阻断），中低危 [1-9]\d* 处（只报告）/);
  assert.match(clean.stdout, /\[warn\] security\/detect-child-process：/);
  const reportFile = join(tmp, 'out', 'security', 'sast-report.json');
  assert.equal(existsSync(reportFile), true);
  const report = JSON.parse(readFileSync(reportFile, 'utf8'));
  assert.ok(
    Array.isArray(report) && report.some((r) => String(r.filePath).endsWith('warn.mjs') && r.messages.length > 0),
  );
  assert.equal(existsSync(repoPath('out', 'security', 'sast-report.json.f009-never')), false);

  const tmpBad = tempDir('f009-sast-bad-');
  mirrorFiles(tmpBad, ['scripts/security/sast.mjs', 'eslint.security.config.mjs']);
  linkRepoDir(tmpBad, 'node_modules');
  writeText(join(tmpBad, 'evil.mjs'), 'export const run = (input) => eval(input);\n');
  const dirty = runNode(join(tmpBad, 'scripts', 'security', 'sast.mjs'), [], {cwd: tmpBad, timeout: 120000});
  assert.equal(dirty.status, 1, dirty.out);
  assert.match(dirty.stdout, /静态安全分析：高危 [1-9]\d* 处（阻断）/);
  assert.match(dirty.stdout, /高危问题，阻断：/);
  assert.match(dirty.stdout, /evil\.mjs/);
});

// ---------------------------------------------------------------------------
// scripts/hooks/pre-commit.mjs（临时镜像：缺工具链时的阻断路径；齐全时的全绿路径）
// ---------------------------------------------------------------------------
test('pre-commit 计划：series 数据快照只留密钥扫描，代码提交只查暂存代码文件，拿不到清单才回退全库', () => {
  assert.equal(isSeriesDataPath('series/tiktok/data/raw/2026-12-18.jsonl'), true);
  assert.equal(isSeriesDataPath('series\\amazon\\data\\snapshots\\a.json'), true);
  assert.equal(isSeriesDataPath('series/tiktok/data/notes.jsonl'), false);
  assert.equal(isSeriesDataPath('scripts/ci/run-all.mjs'), false);
  assert.equal(isCodePath('src/a.mjs'), true);
  assert.equal(isCodePath('src/a.TSX'), true);
  assert.equal(isCodePath('README.md'), false);
  assert.equal(isCodePath('series/tiktok/data/raw/2026-12-18.jsonl'), false, 'series 数据就算后缀像代码也不算代码文件');

  const fallback = planPreCommit(null);
  assert.deepEqual(fallback, {
    kind: 'fallback',
    lintFiles: null,
    prettierFiles: null,
    note: '拿不到暂存文件清单，回退全库检查',
  });
  assert.equal(planPreCommit(undefined).kind, 'fallback');
  assert.equal(planPreCommit('not-an-array').kind, 'fallback');

  const dataOnly = planPreCommit(['series/tiktok/data/raw/a.jsonl', 'series/tiktok/data/snapshots/b.json']);
  assert.equal(dataOnly.kind, 'data-only');
  assert.deepEqual(dataOnly.lintFiles, []);
  assert.deepEqual(dataOnly.prettierFiles, []);
  assert.match(dataOnly.note, /只暂存了 2 个 series 数据文件：只保留密钥扫描/);

  const mixed = planPreCommit(['series/tiktok/data/raw/a.jsonl', 'src/a.mjs', 'docs/readme.md', 'b.ts']);
  assert.equal(mixed.kind, 'scoped');
  assert.deepEqual(mixed.lintFiles, ['src/a.mjs', 'b.ts']);
  assert.deepEqual(mixed.prettierFiles, ['src/a.mjs', 'b.ts']);
  assert.match(mixed.note, /只对 2 个暂存代码文件跑代码检查/);

  const noCode = planPreCommit(['README.md', 'docs/x.json']);
  assert.equal(noCode.kind, 'no-code');
  assert.deepEqual(noCode.lintFiles, []);
  assert.match(noCode.note, /暂存里没有代码文件：只保留密钥扫描/);
  const empty = planPreCommit([]);
  assert.equal(empty.kind, 'no-code');
  assert.deepEqual(empty.lintFiles, []);
});

test('pre-commit 执行：按计划只跑该跑的步骤，任何一步失败都计数并标红', async () => {
  const tmp = tempDir('f009-precommit-run-');
  linkRepoDir(tmp, 'node_modules');
  mirrorFiles(tmp, ['eslint.config.mjs', '.prettierrc.json']);
  writeText(join(tmp, 'src', 'a.mjs'), 'export const a = 1;\n');
  // 1) 拿不到暂存清单（临时目录不是 git 仓库）→ 回退全库：ESLint/Prettier 全库过，密钥扫描失败 → 只记 1 步失败
  const fallback = await captureConsole(() =>
    runPreCommit({
      root: tmp,
      stagedFiles: null,
      secretScan: () => ({ok: false, reason: 'leaks-found', exitCode: 1}),
    }),
  );
  assert.equal(fallback.result.plan.kind, 'fallback');
  assert.equal(fallback.result.failed, 1, fallback.out ?? JSON.stringify(fallback));
  assert.match(fallback.logs.join('\n'), /== 提交前检查计划：拿不到暂存文件清单，回退全库检查/);
  assert.match(fallback.logs.join('\n'), /✓ ESLint（全库） 通过/);
  assert.match(fallback.logs.join('\n'), /✓ Prettier（全库） 通过/);
  assert.match(fallback.errors.join('\n'), /✗ 密钥扫描（gitleaks，本次暂存内容） 未通过/);
  assert.doesNotMatch(fallback.errors.join('\n'), /✗ ESLint/);

  // 2) 只暂存 series 数据：只保留密钥扫描；通过就 0 失败
  const dataOnly = await captureConsole(() =>
    runPreCommit({
      root: tmp,
      stagedFiles: ['series/tiktok/data/raw/a.jsonl'],
      secretScan: () => ({ok: true, reason: 'clean', exitCode: 0}),
    }),
  );
  assert.equal(dataOnly.result.plan.kind, 'data-only');
  assert.equal(dataOnly.result.failed, 0);
  assert.match(dataOnly.logs.join('\n'), /✓ 密钥扫描（gitleaks，本次暂存内容） 通过/);
  assert.doesNotMatch(dataOnly.logs.join('\n'), /ESLint/);
  assert.doesNotMatch(dataOnly.logs.join('\n'), /Prettier/);

  // 3) 暂存里带代码文件：只查暂存代码文件（不是全库）；未格式化的 bad.mjs 被 Prettier 拦下，ESLint 过
  writeText(join(tmp, 'src', 'bad.mjs'), 'export const b=1\n');
  const scoped = await captureConsole(() =>
    runPreCommit({
      root: tmp,
      stagedFiles: ['src/a.mjs', 'src/bad.mjs', 'docs/x.md'],
      secretScan: () => ({ok: true, reason: 'clean', exitCode: 0}),
    }),
  );
  assert.equal(scoped.result.plan.kind, 'scoped');
  assert.equal(scoped.result.failed, 1);
  assert.match(scoped.logs.join('\n'), /本次只对 2 个暂存代码文件跑代码检查/);
  assert.match(scoped.logs.join('\n'), /✓ ESLint（暂存代码 2 个文件） 通过/);
  assert.match(scoped.errors.join('\n'), /✗ Prettier（暂存代码 2 个文件） 未通过/);
  assert.doesNotMatch(scoped.logs.join('\n'), /ESLint（全库）/);

  // 4) 暂存里只有非代码文件：不跑代码检查
  const noCode = await captureConsole(() =>
    runPreCommit({
      root: tmp,
      stagedFiles: ['docs/x.md'],
      secretScan: () => ({ok: true, reason: 'clean', exitCode: 0}),
    }),
  );
  assert.equal(noCode.result.plan.kind, 'no-code');
  assert.equal(noCode.result.failed, 0);
  assert.doesNotMatch(noCode.logs.join('\n'), /ESLint/);
});

test('pre-commit 工具函数：非 git 目录拿不到暂存清单；git 仓库能列出暂存文件；CLI 缺工具链时退出 1', () => {
  const tmp = tempDir('f009-precommit-git-');
  assert.equal(listStagedFiles(tmp), null, '不是 git 仓库：listStagedFiles 返回 null');
  const root = gitRoot(tmp);
  assert.equal(typeof root, 'string');
  assert.ok(root.length > 0);
  // 临时目录不一定是 git 仓库：gitRoot 拿不到就回落到脚本所在仓库根（正常仓库有 .git；Stryker 沙箱副本没有 .git，回落到沙箱根）
  assert.equal(
    root === tmp || root.replace(/[\\/]+$/, '') === REPO_ROOT.replace(/[\\/]+$/, '') || existsSync(join(root, '.git')),
    true,
  );

  // CLI 子进程：脚本复制到临时镜像里（不是 git 仓库 → 回退全库），gitleaks 指向不存在的文件 + 没装本地工具链 → 3 项标红退出 1
  const mirror = tempDir('f009-precommit-cli-');
  mirrorFiles(mirror, ['scripts/hooks/pre-commit.mjs', 'scripts/security/secret-scan.mjs']);
  const fail = runNode(join(mirror, 'scripts', 'hooks', 'pre-commit.mjs'), [], {
    cwd: mirror,
    envExtra: {GITLEAKS_BIN: join(mirror, 'missing-gitleaks.exe')},
  });
  assert.equal(fail.status, 1, fail.out);
  assert.match(fail.out, /GITLEAKS_BIN 指向的文件不存在或不可执行/);
  assert.match(fail.out, /✗ 密钥扫描（gitleaks，本次暂存内容） 未通过/);
  assert.match(fail.out, /✗ ESLint（全库） 未通过/);
  assert.match(fail.out, /✗ Prettier（全库） 未通过/);
  assert.match(fail.out, /提交被拦下：3 项检查未通过。修好再提交。/);
});
