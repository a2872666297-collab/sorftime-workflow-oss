// raw-log-store.test.mjs — 原始留痕"按日 / 按 run 切分"的读写与迁移（2026-12-14）
//
// 守的四条：
//   ① 不丢：迁移后切分文件按顺序拼起来，与遗留文件已搬走的前缀逐字节相同；
//   ② 不重：遗留文件 + 切分文件一起读，每条只出现一次，顺序与写入顺序一致；
//   ③ 可回滚：遗留文件一个字不动，删掉切分目录就退回老行为；
//   ④ 写入行为不变：设了 SORFTIME_RAW_LOG 仍写那一个文件，行格式一个字没改。
// 全程离线：只读临时目录里的合成留痕，不碰真实 demo_raw.jsonl、不发任何请求。
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {appendFileSync, existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {tempDir} from './_tmpdir.mjs';
import {offlineEnv, fakeMcp} from './_offline.mjs';
import {
  appendRawLog,
  countLinesInFile,
  countRawLines,
  listSplitFiles,
  rawLogSources,
  rawLogStatus,
  readRawLines,
  readRawLinesSync,
  resetWriteTargets,
  resolveWriteTarget,
  splitDirFor,
} from '../audit/raw-log-store.mjs';
import {forEachLine, migrate, verify} from '../audit/raw-log-migrate.mjs';
import {backupIfShrunk} from '../audit/rawlog-guard.mjs';
import {resetCurrentRunId, setCurrentRunId} from '../platforms/core/run-scope.mjs';

offlineEnv();

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const rec = (at, tool, extra) =>
  JSON.stringify({collectedAt: at, tool, args: {q: tool}, response: Object.assign({ok: true}, extra || {})});
const nonEmpty = (text) => text.split('\n').filter((l) => l.trim());

async function linesOf(opts) {
  const out = [];
  for await (const line of readRawLines(opts)) out.push(line);
  return out;
}

/** 一份合成留痕：旧格式行、坏行、空行、两天、其中一天分两轮（间隔 3 小时多） */
function fixtureLines() {
  return [
    JSON.stringify({tool: 'legacy_no_time', args: {}, response: {old: true}}),
    'not json at all',
    rec('2026-12-13T02:00:00.000Z', 'category_report'),
    rec('2026-12-13T02:05:00.000Z', 'product_search'),
    '',
    rec('2026-12-13T05:30:00.000Z', 'category_report'),
    rec('2026-12-13T05:40:00.000Z', 'keyword_list'),
    rec('2026-12-14T01:00:00.000Z', 'potential_product'),
    rec('2026-12-14T01:01:00.000Z', 'potential_product'),
  ];
}

function makeLegacy(lines) {
  const dir = tempDir('rawstore-');
  const rawPath = join(dir, 'demo_raw.jsonl');
  writeFileSync(rawPath, lines.join('\n') + '\n');
  return {dir, rawPath, splitDir: splitDirFor(rawPath)};
}

test('只读遗留文件：行顺序与内容不变，空行不计', async () => {
  const lines = fixtureLines();
  const {rawPath, splitDir} = makeLegacy(lines);
  const text = lines.join('\n');
  assert.deepEqual(await linesOf({rawPath, splitDir}), nonEmpty(text));
  assert.equal(countRawLines({rawPath, splitDir}), nonEmpty(text).length);
});

test('同步版与异步版读到的东西一模一样', async () => {
  const lines = fixtureLines();
  const {rawPath, splitDir} = makeLegacy(lines);
  await migrate({rawPath, splitDir});
  appendFileSync(rawPath, rec('2026-12-15T02:00:00.000Z', 'tail_call') + '\n');
  const asyncLines = await linesOf({rawPath, splitDir});
  const syncLines = [...readRawLinesSync({rawPath, splitDir})];
  assert.deepEqual(syncLines, asyncLines);
  assert.equal(syncLines.length, nonEmpty([...lines, rec('2026-12-15T02:00:00.000Z', 'tail_call')].join('\n')).length);
});

test('行内的 U+2028 / U+2029 不算行尾：一条记录仍是一行，异步与同步同口径', async () => {
  const dir = tempDir('rawls-');
  const rawPath = join(dir, 'demo_raw.jsonl');
  const splitDir = splitDirFor(rawPath);
  // 留痕一行一条 JSON：U+2028 / U+2029 在 JSON 字符串里合法、JSON.stringify 也不转义，读取方不得把它们当行尾。
  // 注：Node v22 的 readline 在完整块里不会劈这两个字符（旧实现也通过本用例）；本用例钉的是
  // 「只认 \n 为行尾、异步与同步同一实现」，防止以后换读取方式时口径再分叉。
  const withLs = JSON.stringify({
    collectedAt: '2026-12-23T19:24:13.952Z',
    tool: 'product_content',
    args: {asin: 'B0H2SDX8G4'},
    response: {description: 'Custom Birth Flower Design\u2028Personalize this wooden jewelry box\u2029Quality Wood'},
  });
  const plain = rec('2026-12-23T19:24:14.000Z', 'product_detail');
  writeFileSync(rawPath, [withLs, plain].join('\n') + '\n');

  const asyncLines = await linesOf({rawPath, splitDir});
  const syncLines = [...readRawLinesSync({rawPath, splitDir})];
  assert.equal(asyncLines.length, 2, 'U+2028 / U+2029 不能把一条记录劈成两行');
  assert.deepEqual(asyncLines, [withLs, plain]);
  assert.deepEqual(syncLines, asyncLines, '异步版与同步版口径必须一致');
  assert.equal(JSON.parse(asyncLines[0]).response.description.includes('\u2028'), true);
  assert.equal(countRawLines({rawPath, splitDir}), 2);
});

test('CRLF 只去掉行尾的 \\r：行内容不改，异步 / 同步 / 计数一致', async () => {
  const dir = tempDir('rawls-');
  const rawPath = join(dir, 'demo_raw.jsonl');
  const splitDir = splitDirFor(rawPath);
  const rows = ['{"a":1}', '{"b":2}'];
  writeFileSync(rawPath, rows.join('\r\n') + '\r\n');
  assert.deepEqual(await linesOf({rawPath, splitDir}), rows);
  assert.deepEqual([...readRawLinesSync({rawPath, splitDir})], rows);
  assert.equal(countRawLines({rawPath, splitDir}), 2);
});

test('迁移：按日 / 按 run 切分，逐字节不丢，遗留文件一个字不动', async () => {
  const lines = fixtureLines();
  const {rawPath, splitDir} = makeLegacy(lines);
  const before = sha(readFileSync(rawPath));

  const r = await migrate({rawPath, splitDir, gapMinutes: 30});
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.lines, lines.length, '空行、坏行、旧格式行都要搬');
  assert.equal(sha(readFileSync(rawPath)), before, '遗留文件必须原样留着');

  const days = readdirSync(splitDir, {withFileTypes: true})
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort();
  assert.deepEqual(days, ['0000-unknown-date', '2026-12-13', '2026-12-14']);
  assert.equal(listSplitFiles(splitDir).filter((f) => f.day === '2026-12-13').length, 2, '同一天隔了 3 小时 → 两轮');
  assert.equal(listSplitFiles(splitDir).filter((f) => f.day === '2026-12-14').length, 1);
  assert.equal(listSplitFiles(splitDir).filter((f) => f.day === '0000-unknown-date').length, 1);

  const manifest = JSON.parse(readFileSync(join(splitDir, 'MANIFEST.json'), 'utf8'));
  const joined = Buffer.concat(manifest.files.map((f) => readFileSync(join(splitDir, f.file))));
  assert.equal(sha(joined), before, '切分文件按顺序拼起来必须与遗留文件逐字节相同');
  assert.equal(joined.length, statSync(rawPath).size);

  const v = await verify({rawPath, splitDir});
  assert.equal(v.ok, true, (v.problems || []).join('；'));

  assert.deepEqual(await linesOf({rawPath, splitDir}), nonEmpty(lines.join('\n')), '每条只出现一次，顺序不变');
  assert.equal(
    rawLogSources({rawPath, splitDir}).filter((s) => s.kind === 'legacy').length,
    0,
    '遗留文件已整份搬走 → 不再作为来源',
  );
  const st = rawLogStatus({rawPath, splitDir});
  assert.equal(st.tailBytes, 0);
  assert.equal(st.skew, false);
});

test('迁移后旧代码继续往遗留文件追加：新行只出现一次，顺序不乱', async () => {
  const lines = fixtureLines();
  const {rawPath, splitDir} = makeLegacy(lines);
  assert.equal((await migrate({rawPath, splitDir})).ok, true);
  const extra = [rec('2026-12-14T03:00:00.000Z', 'late_call'), rec('2026-12-14T03:01:00.000Z', 'late_call_2')];
  appendFileSync(rawPath, extra.join('\n') + '\n');

  assert.deepEqual(await linesOf({rawPath, splitDir}), nonEmpty([...lines, ...extra].join('\n')));
  assert.equal(rawLogStatus({rawPath, splitDir}).tailBytes, extra.join('\n').length + 1, '尾部 = 追加的那点字节');
});

test('回滚：删掉切分目录，读取退回只读遗留文件', async () => {
  const lines = fixtureLines();
  const {rawPath, splitDir} = makeLegacy(lines);
  await migrate({rawPath, splitDir});
  rmSync(splitDir, {recursive: true, force: true});
  assert.deepEqual(await linesOf({rawPath, splitDir}), nonEmpty(lines.join('\n')));
  assert.equal(rawLogSources({rawPath, splitDir}).length, 1);
});

test('重入：再跑一次只搬尾部，已搬部分不重写', async () => {
  const lines = fixtureLines();
  const {rawPath, splitDir} = makeLegacy(lines);
  await migrate({rawPath, splitDir});
  const first = JSON.parse(readFileSync(join(splitDir, 'MANIFEST.json'), 'utf8'));
  const extra = [rec('2026-12-15T02:00:00.000Z', 'tail_call')];
  appendFileSync(rawPath, extra.join('\n') + '\n');

  const r2 = await migrate({rawPath, splitDir});
  assert.equal(r2.ok, true, r2.reason);
  assert.equal(r2.from, first.sourceBytes);
  assert.equal(r2.lines, 1);
  const second = JSON.parse(readFileSync(join(splitDir, 'MANIFEST.json'), 'utf8'));
  assert.equal(second.files.length, first.files.length + 1);
  assert.deepEqual(second.files.slice(0, first.files.length), first.files, '已搬的记录原样保留');
  assert.equal((await verify({rawPath, splitDir})).ok, true);
  assert.deepEqual(await linesOf({rawPath, splitDir}), nonEmpty([...lines, ...extra].join('\n')));
});

test('迁移只出计划时不写任何东西', async () => {
  const lines = fixtureLines();
  const {rawPath, splitDir} = makeLegacy(lines);
  const r = await migrate({rawPath, splitDir, dryRun: true});
  assert.equal(r.ok, true);
  assert.equal(r.dryRun, true);
  assert.equal(r.lines, lines.length);
  assert.equal(existsSync(splitDir), false);
});

test('遗留文件被截断：不搬、不改清单；复核能查出来', async () => {
  const lines = fixtureLines();
  const {rawPath, splitDir} = makeLegacy(lines);
  await migrate({rawPath, splitDir});
  const manifestBefore = readFileSync(join(splitDir, 'MANIFEST.json'), 'utf8');
  writeFileSync(rawPath, 'short\n');
  const r = await migrate({rawPath, splitDir});
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'source-shrank');
  assert.equal(readFileSync(join(splitDir, 'MANIFEST.json'), 'utf8'), manifestBefore);
  assert.equal((await verify({rawPath, splitDir})).ok, false);
});

test('切分文件被改坏：复核报出来', async () => {
  const lines = fixtureLines();
  const {rawPath, splitDir} = makeLegacy(lines);
  await migrate({rawPath, splitDir});
  writeFileSync(listSplitFiles(splitDir)[0].file, 'tampered\n');
  const v = await verify({rawPath, splitDir});
  assert.equal(v.ok, false);
  assert.ok(v.problems.length > 0);
});

test('逐字节读行：CRLF 与末尾没有换行都原样保留', async () => {
  const dir = tempDir('rawline-');
  const file = join(dir, 'x.jsonl');
  writeFileSync(file, 'a\r\nb\n\nc');
  const seen = [];
  const total = await forEachLine(file, (line) => {
    seen.push({text: line.buf.toString('utf8'), start: line.start, bytes: line.bytes, hasNewline: line.hasNewline});
  });
  assert.deepEqual(
    seen.map((s) => s.text),
    ['a\r', 'b', '', 'c'],
  );
  assert.deepEqual(
    seen.map((s) => s.hasNewline),
    [true, true, true, false],
  );
  assert.deepEqual(
    seen.map((s) => s.start),
    [0, 3, 5, 6],
  );
  assert.equal(total, 7);
});

test('写入：设了 SORFTIME_RAW_LOG 仍写单文件；没设就按日 / 按 run 落盘；MODE=legacy 切回单文件', () => {
  const dir = tempDir('rawwrite-');
  const envFile = join(dir, 'demo_raw.jsonl');
  const entry = {collectedAt: '2026-12-14T02:00:00.000Z', tool: 'category_report', args: {a: 1}, response: {ok: true}};
  const saved = process.env.SORFTIME_RAW_LOG;
  try {
    process.env.SORFTIME_RAW_LOG = envFile;
    const t1 = appendRawLog(entry);
    assert.equal(t1.mode, 'legacy');
    assert.equal(t1.file, envFile);
    assert.equal(readFileSync(envFile, 'utf8'), JSON.stringify(entry) + '\n', '行格式与旧写法逐字节相同');

    delete process.env.SORFTIME_RAW_LOG;
    process.env.SORFTIME_RAW_LOG_MODE = 'legacy';
    const t2 = resolveWriteTarget();
    assert.equal(t2.mode, 'legacy');
    assert.ok(t2.file.endsWith('demo_raw.jsonl'));
    delete process.env.SORFTIME_RAW_LOG_MODE;

    setCurrentRunId('run_A');
    const splitDir = join(dir, 'demo_raw');
    const t3 = appendRawLog(entry, {splitDir, at: '2026-12-14T02:00:00.000Z'});
    assert.equal(t3.mode, 'split');
    assert.equal(t3.day, '2026-12-14');
    assert.ok(t3.file.endsWith(join('2026-12-14', 'run-20261214T100000-run_A.jsonl')), t3.file);
    assert.equal(readFileSync(t3.file, 'utf8'), JSON.stringify(entry) + '\n');
  } finally {
    if (saved === undefined) delete process.env.SORFTIME_RAW_LOG;
    else process.env.SORFTIME_RAW_LOG = saved;
    delete process.env.SORFTIME_RAW_LOG_MODE;
    resetCurrentRunId();
    resetWriteTargets();
  }
});

test('同一个 run 落同一个文件，换 run 换文件', () => {
  const dir = tempDir('rawrun-');
  const splitDir = join(dir, 'demo_raw');
  const saved = process.env.SORFTIME_RAW_LOG;
  delete process.env.SORFTIME_RAW_LOG;
  try {
    setCurrentRunId('run_1');
    const a = appendRawLog({tool: 'x', args: {}, response: 1}, {splitDir, at: '2026-12-14T02:00:00.000Z'});
    const b = appendRawLog({tool: 'y', args: {}, response: 2}, {splitDir, at: '2026-12-14T02:00:01.000Z'});
    assert.equal(a.file, b.file, '同一轮的写入落同一个文件');
    setCurrentRunId('run_2');
    const c = appendRawLog({tool: 'z', args: {}, response: 3}, {splitDir, at: '2026-12-14T02:00:02.000Z'});
    assert.notEqual(c.file, a.file);
    assert.equal(countRawLines({rawPath: join(dir, 'demo_raw.jsonl'), splitDir}), 3);
  } finally {
    if (saved !== undefined) process.env.SORFTIME_RAW_LOG = saved;
    resetCurrentRunId();
    resetWriteTargets();
  }
});

test('计数与高水位：按全部来源合计，少了会把每个来源都备份', async () => {
  const lines = fixtureLines();
  const {rawPath, splitDir} = makeLegacy(lines);
  await migrate({rawPath, splitDir});
  const naive = nonEmpty(readFileSync(rawPath, 'utf8')).length;
  assert.equal(countRawLines({rawPath, splitDir}), naive);
  assert.equal(countLinesInFile(rawPath), naive);
  assert.equal(countLinesInFile(join(dirname(rawPath), 'nope.jsonl')), 0);

  const sources = rawLogSources({rawPath, splitDir});
  const backupDir = join(dirname(rawPath), 'backup');
  const hw = join(dirname(rawPath), 'highwater.json');
  writeFileSync(hw, JSON.stringify({count: naive + 5}));
  const r = backupIfShrunk({rawPath, highWaterPath: hw, backupDir, stamp: 'fixed', sources});
  assert.equal(r.ok, false);
  assert.equal(r.lines, naive);
  assert.equal(r.missing, 5);
  assert.equal(r.backedUpFiles.length, sources.length, '每个来源都要有一份备份');
  for (const f of r.backedUpFiles) assert.ok(existsSync(f));

  writeFileSync(hw, JSON.stringify({count: naive}));
  const ok = backupIfShrunk({rawPath, highWaterPath: hw, backupDir, stamp: 'fixed', sources});
  assert.equal(ok.ok, true);
  assert.equal(ok.backedUp, null);
});

test('MCP 主通道走新落点：行格式不变，落在按日 / 按 run 的文件里', async () => {
  const dir = tempDir('rawmcp-');
  const splitDir = join(dir, 'demo_raw');
  const savedRaw = process.env.SORFTIME_RAW_LOG;
  const savedDir = process.env.SORFTIME_RAW_LOG_DIR;
  delete process.env.SORFTIME_RAW_LOG;
  process.env.SORFTIME_RAW_LOG_DIR = splitDir;
  const calls = fakeMcp((tool) => ({tool, ok: true}));
  try {
    const {callTool} = await import('../platforms/core/mcp.mjs');
    setCurrentRunId('run_mcp');
    const res = await callTool('category_report', {node_id: '1'});
    assert.equal(res.ok, true);
    assert.equal(calls.length, 1);
    const files = listSplitFiles(splitDir);
    assert.equal(files.length, 1);
    const rows = nonEmpty(readFileSync(files[0].file, 'utf8'));
    assert.equal(rows.length, 1);
    const parsed = JSON.parse(rows[0]);
    assert.deepEqual(Object.keys(parsed).sort(), ['args', 'collectedAt', 'response', 'tool']);
    assert.equal(parsed.tool, 'category_report');
    assert.equal(existsSync(join(dir, 'demo_raw.jsonl')), false, '默认落点不再是单文件');
  } finally {
    if (savedRaw === undefined) delete process.env.SORFTIME_RAW_LOG;
    else process.env.SORFTIME_RAW_LOG = savedRaw;
    if (savedDir === undefined) delete process.env.SORFTIME_RAW_LOG_DIR;
    else process.env.SORFTIME_RAW_LOG_DIR = savedDir;
    resetCurrentRunId();
    resetWriteTargets();
  }
});
