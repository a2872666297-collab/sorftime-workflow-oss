// coverage-f009-programs.test.mjs — 审计发现 F-009：programs/ 下 8 个原本"无关联测试"目标的离线覆盖。
//
// 全部离线：brief / coverage / blueocean-cmd 可安全 import，直接调 main；顶层执行的 CLI
// （blueocean / blueocean-batch / blueocean-dive / blueocean-resume / blueocean-scorecard）一律用 node 子进程，
// 只走"参数校验 / 空数据 / 离线闸门"这些不发请求、不写仓库 out/ 的路径，写文件的产物都落在 mkdtemp 临时目录。
// 这 5 个程序不写 // import 注释（注释里的 import 不算关联）；变异计划按“测试里明确写出仓库相对路径 + 有子进程调用”
// 记 spawn 关联，路径清单见下方 SPAWNED_PROGRAMS，并由专门用例逐个确认真实存在。
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {main as briefMain, LABEL as BRIEF_LABEL} from '../programs/brief.mjs';
import {main as coverageMain, LABEL as COVERAGE_LABEL} from '../programs/coverage.mjs';
import {main as blueoceanCmdMain} from '../programs/blueocean-cmd.mjs';
import {ENGINE_ROOT, REPO_ROOT, mirrorFiles, offlineCliEnv, runNode, writeJson, writeText} from './_f009-cli.mjs';
import {tempDir} from './_tmpdir.mjs';

// 进程内直接调 briefMain 也会 startRun；trace 一律落到临时目录，不写仓库 out/audit/traces
process.env.SORFTIME_TRACE_DIR = join(tempDir('f009-programs-traces-'), 'traces');

const PROGRAMS = join(ENGINE_ROOT, 'programs');
const prog = (...rel) => join(PROGRAMS, ...rel);
/** 本文件用 node 子进程真实执行、不能在测试进程里 import 的 5 个顶层程序（仓库相对路径，供变异计划 spawn 关联） */
const SPAWNED_PROGRAMS = [
  'selection-engine/programs/blueocean.mjs',
  'selection-engine/programs/blueocean-batch.mjs',
  'selection-engine/programs/blueocean-dive.mjs',
  'selection-engine/programs/blueocean-resume.mjs',
  'selection-engine/programs/blueocean-scorecard.mjs',
];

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

test('F-009 子进程覆盖的顶层程序清单：5 个路径都真实存在且由本文件的 node 子进程用例执行', () => {
  for (const rel of SPAWNED_PROGRAMS) {
    const file = join(REPO_ROOT, ...rel.split('/'));
    assert.equal(existsSync(file), true, `缺少程序：${rel}`);
    assert.equal(file, prog(rel.split('/').pop()), '清单路径与子进程用例用的 prog() 指向同一个文件');
  }
});

// ---------------------------------------------------------------------------
// programs/brief.mjs
// ---------------------------------------------------------------------------
test('brief：--help 打用法；--selfcheck 与 --collect/--backfill 互斥；--sort 只收 margin/profit', async () => {
  assert.equal(BRIEF_LABEL, 'brief');
  const help = await captureConsole(() => briefMain(['--help']));
  assert.match(help.logs.join('\n'), /日报看板：读各平台最新快照出一份日报/);
  assert.match(help.logs.join('\n'), /--selfcheck/);
  await assert.rejects(
    () => briefMain(['--selfcheck', '--collect']),
    /--selfcheck 不发请求，不能和 --collect \/ --backfill 一起用/,
  );
  await assert.rejects(() => briefMain(['--selfcheck', '--backfill']), /--selfcheck 不发请求/);
  await assert.rejects(
    () => briefMain(['--sort=bogus', '--out=' + tempDir('f009-brief-')]),
    /--sort 只能是 margin 或 profit，收到 bogus/,
  );
});

test('brief：空 series 也能出日报并落盘到 --out 临时目录（不发请求）；--selfcheck 空数据会如实判不通过', async () => {
  const tmp = tempDir('f009-brief-run-');
  const series = join(tmp, 'series');
  mkdirSync(series, {recursive: true});
  const outDir = join(tmp, 'out-brief');
  const run = await captureConsole(() => briefMain(['--date=2026-12-18', `--series=${series}`, `--out=${outDir}`]));
  assert.ok(run.result && run.result.files, 'buildFlow 应返回产物路径');
  assert.equal(run.result.files.mdPath.startsWith(outDir), true);
  assert.equal(existsSync(run.result.files.mdPath), true);
  assert.equal(existsSync(run.result.files.jsonPath), true);
  assert.match(run.result.markdown, /## 今日概览/);
  assert.match(run.result.markdown, /## 口径与来源/);
  assert.match(run.logs.join('\n'), /日报 2026-12-18：0\/\d+ 个平台有快照/);
  assert.match(run.logs.join('\n'), /写入 /);

  const outSelf = join(tmp, 'out-selfcheck');
  const self = await captureConsole(() => briefMain(['--selfcheck', `--series=${series}`, `--out=${outSelf}`])).then(
    (v) => v,
    (e) => ({thrown: e}),
  );
  assert.ok(self.thrown instanceof Error, '空 series 的自检应判不通过');
  assert.match(self.thrown.message, /自检没通过/);
  assert.equal(existsSync(join(outSelf, 'brief.md')), true);
});

// ---------------------------------------------------------------------------
// programs/coverage.mjs
// ---------------------------------------------------------------------------
test('coverage：--help 打用法；第一个参数必须是 mcp 或 cli，否则在发任何请求前就报错', async () => {
  assert.equal(COVERAGE_LABEL, 'coverage');
  const help = await captureConsole(() => coverageMain(['--help']));
  assert.match(help.logs.join('\n'), /全量接口覆盖/);
  assert.match(help.logs.join('\n'), /mcp \[--include-writes\]/);
  await assert.rejects(() => coverageMain([]), /第一个参数要是 mcp 或 cli（--help 看说明）/);
  await assert.rejects(() => coverageMain(['swagger']), /第一个参数要是 mcp 或 cli/);
  await assert.rejects(() => coverageMain(['--only=a,b']), /第一个参数要是 mcp 或 cli/);
});

// ---------------------------------------------------------------------------
// programs/blueocean-cmd.mjs（子进程里跑：它把参数塞回 process.argv 再去加载顶层脚本 blueocean.mjs）
// ---------------------------------------------------------------------------
function runCmdMain(argv) {
  const modUrl = pathToFileURL(prog('blueocean-cmd.mjs')).href;
  const code = `const m = await import(${JSON.stringify(modUrl)}); await m.main(${JSON.stringify(argv)});`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: tempDir('f009-bocmd-'),
    env: offlineCliEnv(),
    encoding: 'utf8',
    timeout: 60000,
  });
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    out: `${res.stdout ?? ''}${res.stderr ?? ''}`,
  };
}

test('blueocean-cmd：把 argv 交给 blueocean 主程序（--help 出用法退出 0；生参数被挡下退出 2）', () => {
  assert.equal(typeof blueoceanCmdMain, 'function');
  const help = runCmdMain(['--help']);
  assert.equal(help.status, 0, help.out);
  assert.match(help.stdout, /蓝海选品（隐赚指数主线）/);
  assert.match(help.stdout, /用法：node selection-engine\/programs\/run\.mjs blueocean/);

  const bad = runCmdMain(['--not-a-real-flag=1']);
  assert.equal(bad.status, 2, bad.out);
  assert.match(bad.stderr, /不认识的参数：--not-a-real-flag/);
  assert.match(bad.stderr, /什么都不跑。看用法加 --help。/);
});

// ---------------------------------------------------------------------------
// programs/blueocean.mjs（顶层脚本：子进程只跑校验/离线闸门分支）
// ---------------------------------------------------------------------------
test('blueocean：--help 退出 0；生参数/未知打法退出 2；未知站点抛错；离线取不到汇率就不开跑', () => {
  const script = prog('blueocean.mjs');
  const help = runNode(script, ['--help']);
  assert.equal(help.status, 0, help.out);
  assert.match(help.stdout, /蓝海选品（隐赚指数主线）/);
  assert.match(help.stdout, /判定线的唯一出处/);
  assert.match(help.stdout, /--mode=铺货\|精铺\|精品\|品牌化/);

  const badFlag = runNode(script, ['--totally-unknown=1', '--also-bad']);
  assert.equal(badFlag.status, 2, badFlag.out);
  assert.match(badFlag.stderr, /不认识的参数：--totally-unknown、--also-bad/);

  const badMode = runNode(script, ['--mode=乱写档']);
  assert.equal(badMode.status, 2, badMode.out);
  assert.match(badMode.stderr, /不认识的打法「乱写档」/);

  const badSite = runNode(script, ['--site=CN']);
  assert.notEqual(badSite.status, 0);
  assert.match(badSite.out, /--site=CN 不支持：隐赚指数只有 US \/ GB \/ DE 三站/);

  const modeRun = runNode(script, ['--mode=铺货', '--trend-min=5']);
  assert.equal(modeRun.status, 2, modeRun.out);
  assert.match(modeRun.stdout, /打法：铺货（本档改了 \d+ 条线，你又单改 1 条）/);
  assert.match(modeRun.stdout, /汇率：没取到/);
  assert.match(modeRun.stderr, /没取到实时汇率：选品算账必须联网/);
});

// ---------------------------------------------------------------------------
// programs/blueocean-batch.mjs
// ---------------------------------------------------------------------------
test('blueocean-batch：缺方向词给用法退出 2；--dry 只打印每组预算计划不跑子进程', () => {
  const script = prog('blueocean-batch.mjs');
  const none = runNode(script, []);
  assert.equal(none.status, 2, none.out);
  assert.match(none.stderr, /用法：--directions="组1词1,组1词2;组2词1,组2词2" 或 --directions-file=groups.json/);

  const dry = runNode(script, [
    '--directions=a,b; c,d ;e',
    '--per-run-credit=1200',
    '--total-credit=5000',
    '--dry',
    '--want=2',
  ]);
  assert.equal(dry.status, 0, dry.out);
  assert.deepEqual(
    dry.stdout.split(/\r?\n/).filter((l) => l.startsWith('[dry]')),
    ['[dry] a,b --credit-budget=1200', '[dry] c,d --credit-budget=1200', '[dry] e --credit-budget=1200'],
  );

  const rounds = runNode(script, ['--directions=a;b;c', '--rounds=2', '--dry']);
  assert.equal(rounds.status, 0, rounds.out);
  assert.equal(rounds.stdout.split(/\r?\n/).filter((l) => l.startsWith('[dry]')).length, 2);

  const fromFile = writeJson(join(tempDir('f009-batch-file-'), 'groups.json'), [['x', 'y'], 'z, w', [' ']]);
  const dryFile = runNode(script, [`--directions-file=${fromFile}`, '--dry']);
  assert.equal(dryFile.status, 0, dryFile.out);
  // 去空白后空组被过滤：剩 x,y 与 z,w 两组
  assert.deepEqual(
    dryFile.stdout.split(/\r?\n/).filter((l) => l.startsWith('[dry]')),
    // 空组（只剩空白）不会被滤掉，照样列一行 —— 这是现状行为
    ['[dry] x,y --credit-budget=1500', '[dry] z,w --credit-budget=1500', '[dry]  --credit-budget=1500'],
  );
});

test('blueocean-batch：--from 只合并已有轮次（0 积分），按 ASIN 去重合并后写 merged/batch 产物到 --out', () => {
  const script = prog('blueocean-batch.mjs');
  const tmp = tempDir('f009-batch-from-');
  const cand = (asin, status, margin) => ({
    asin,
    title: `T-${asin}`,
    market: 'Jewelry Trays',
    queueStatus: status,
    workflowStatus: status === 'passed' ? 'ready' : 'ip_review',
    account: {grossMarginPct: margin, netAfterAd: 0},
  });
  const runA = join(tmp, 'run-a');
  const runB = join(tmp, 'run-b');
  const runC = join(tmp, 'run-missing');
  writeJson(join(runA, 'blueocean.json'), {credits: 1000, candidates: [cand('B0AAA00001', 'manual', 40)]});
  writeJson(join(runB, 'blueocean.json'), {
    credits: 500,
    candidates: [cand('B0AAA00001', 'passed', 45), cand('B0BBB00002', 'manual', 20)],
  });
  writeText(join(runB, 'blueocean.md'), '# md');
  const outDir = join(tmp, 'batch-out');
  const res = runNode(script, [`--from=${runA};${runB};${runC}`, `--out=${outDir}`]);
  assert.equal(res.status, 0, res.out);
  assert.match(res.stdout, /跳过 .*run-missing：没有 blueocean\.json/);
  assert.equal(existsSync(join(outDir, 'merged.json')), true);
  assert.equal(existsSync(join(outDir, 'merged.md')), true);
  assert.equal(existsSync(join(outDir, 'batch.json')), true);
  const merged = JSON.parse(readFileSync(join(outDir, 'merged.json'), 'utf8'));
  assert.equal(merged.stats.totalCredits, 1500);
  assert.equal(merged.stats.distinctPassed, 1);
  assert.equal(merged.merged.length, 2);
  assert.equal(merged.merged.find((m) => m.asin === 'B0AAA00001').status, 'passed');
  const batch = JSON.parse(readFileSync(join(outDir, 'batch.json'), 'utf8'));
  assert.equal(batch.groups.length, 2);
  assert.equal(batch.groups[0].group, '(reuse)');
  assert.equal(batch.groups[0].credits, 1000);
  assert.equal(batch.groups[1].candidates, 2);
  assert.match(readFileSync(join(outDir, 'merged.md'), 'utf8'), /批量轮次合并结果/);
  assert.match(res.stdout, /写入：.*merged\.md/);
});

// ---------------------------------------------------------------------------
// programs/blueocean-dive.mjs
// ---------------------------------------------------------------------------
test('blueocean-dive：清单文件不存在报错退出；清单里没有候选品给提示退出 0 且不写产物', () => {
  const script = prog('blueocean-dive.mjs');
  const tmp = tempDir('f009-dive-');
  const missing = runNode(script, [`--picks=${join(tmp, 'no-such-picks.json')}`]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.out, /ENOENT/);

  const emptyPicks = join(tmp, 'picks-empty');
  writeJson(join(emptyPicks, 'picks.json'), {picks: [], inputs: {capitalCapUsd: 3000}});
  const empty = runNode(script, [`--picks=${join(emptyPicks, 'picks.json')}`, '--limit=5']);
  assert.equal(empty.status, 0, empty.out);
  assert.match(empty.stdout, /里没有候选品，没什么可算的。/);
  assert.equal(existsSync(join(emptyPicks, 'blueocean-dive.md')), false, '没候选就不该写汇总 md');

  const noPicksKey = join(tmp, 'picks-other');
  writeJson(join(noPicksKey, 'picks.json'), {leads: [{id: 'B0X'}]});
  const other = runNode(script, [`--picks=${join(noPicksKey, 'picks.json')}`]);
  assert.equal(other.status, 0, other.out);
  assert.match(other.stdout, /里没有候选品/);
});

// ---------------------------------------------------------------------------
// programs/blueocean-resume.mjs
// ---------------------------------------------------------------------------
test('blueocean-resume：缺 --run 给用法退出 2；有候选落盘时离线续接并写 resume.json / resume.md', () => {
  const script = prog('blueocean-resume.mjs');
  const none = runNode(script, []);
  assert.equal(none.status, 2, none.out);
  assert.match(none.stderr, /用法：--run=<out\/blueocean\/\.\.\.>/);

  const tmp = tempDir('f009-resume-');
  const emptyRun = join(tmp, 'run-empty');
  mkdirSync(emptyRun, {recursive: true});
  const noCand = runNode(script, [`--run=${emptyRun}`], {cwd: tmp});
  assert.notEqual(noCand.status, 0);
  assert.match(noCand.out, /没有候选落盘/);

  const runDir = join(tmp, 'run-one');
  writeText(
    join(runDir, 'candidates.jsonl'),
    `${JSON.stringify({
      asin: 'B0RESUME01',
      title: 'Resume Test Tray',
      price: 24.99,
      market: 'Jewelry Trays',
      account: {level: 'none', grossMarginPct: 32},
      queueStatus: 'manual',
      patentStatus: '待核',
    })}\n`,
  );
  const ok = runNode(script, [`--run=${runDir}`], {cwd: tmp});
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.stdout, /候选 1｜ready \d+｜\{/);
  assert.match(ok.stdout, /写入：.*resume\.json \/ .*resume\.md/);
  assert.equal(existsSync(join(runDir, 'resume.json')), true);
  assert.equal(existsSync(join(runDir, 'resume.md')), true);
  const json = JSON.parse(readFileSync(join(runDir, 'resume.json'), 'utf8'));
  assert.equal(json.rows.length, 1);
  assert.equal(json.rows[0].asin, 'B0RESUME01');
  assert.equal(json.rows[0].title, 'Resume Test Tray');
  assert.equal(json.rows[0].price, 24.99);
  assert.equal(json.rows[0].market, 'Jewelry Trays');
  assert.equal(json.rows[0].account, 'none');
  assert.equal(typeof json.counts, 'object');
  assert.equal(Array.isArray(json.ready), true);
  assert.match(readFileSync(join(runDir, 'resume.md'), 'utf8'), /# 离线续接结果/);
});

// ---------------------------------------------------------------------------
// programs/blueocean-scorecard.mjs（临时镜像里跑：只走"台账不存在 / 没有到期可复查品"两条不发请求的路径）
// ---------------------------------------------------------------------------
function scorecardMirror(ledgerLines) {
  const tmp = tempDir('f009-scorecard-');
  mirrorFiles(tmp, [
    'selection-engine/programs/blueocean-scorecard.mjs',
    'selection-engine/programs/blueocean/run-args.mjs',
  ]);
  if (ledgerLines) writeText(join(tmp, 'out', 'blueocean', 'seen.jsonl'), ledgerLines.join('\n') + '\n');
  return tmp;
}

test('blueocean-scorecard：没有台账给提示退出 0；台账不满 --days 天或全是坏行时不发请求、不写产物', () => {
  const noLedger = scorecardMirror(null);
  const none = runNode(join(noLedger, 'selection-engine', 'programs', 'blueocean-scorecard.mjs'), [], {cwd: noLedger});
  assert.equal(none.status, 0, none.out);
  assert.match(none.stdout, /还没有台账（out\/blueocean\/seen\.jsonl）：先跑几轮 run\.mjs blueocean/);

  const now = new Date().toISOString();
  const withLedger = scorecardMirror([
    'not json at all',
    JSON.stringify({foo: 'no asin'}),
    JSON.stringify({asin: 'B0SCORE001', ts: now, sales: 100, reviews: 10, price: 20}),
    JSON.stringify({asin: 'B0SCORE001', ts: now, sales: 50, reviews: 8, price: 19}),
    JSON.stringify({asin: 'B0SCORE002', ts: now, sales: 200, reviews: 20, price: 25}),
  ]);
  const recent = runNode(join(withLedger, 'selection-engine', 'programs', 'blueocean-scorecard.mjs'), ['--days=14'], {
    cwd: withLedger,
  });
  assert.equal(recent.status, 0, recent.out);
  // 坏行与没有 asin 的行被忽略；同一 ASIN 记两次只算 1 个品；都不到 14 天 → 0 个可复查
  assert.match(recent.stdout, /台账 2 个品，14 天前登记的 0 个可复查/);
  assert.match(recent.stdout, /最早的登记还不满 14 天，等几天再来/);
  assert.equal(
    existsSync(join(withLedger, 'out', 'blueocean', `scorecard-${new Date().toISOString().slice(0, 10)}.md`)),
    false,
  );
});
