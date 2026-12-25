// heartbeat-series-commit.test.mjs — 心跳接线：当天的 series 快照会被自动提交，第二遍不再重复提交。
import {offlineEnv} from './_offline.mjs';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {tempDir} from './_tmpdir.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const tmp = offlineEnv();
const {heartbeat} = await import('../programs/heartbeat.mjs');

function git(root, ...args) {
  return execFileSync('git', ['-C', root, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
}

function write(root, rel, body = '{}\n') {
  const abs = join(root, ...rel.split('/'));
  mkdirSync(dirname(abs), {recursive: true});
  writeFileSync(abs, body);
  return abs;
}

test('heartbeat 默认链路会提交当日 series；第二遍发现没有待提交内容就跳过', async () => {
  const repo = tempDir('sorftime-hb-series-git-');
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.name', 'Heartbeat Test');
  git(repo, 'config', 'user.email', 'heartbeat-test@example.invalid');
  git(repo, 'config', 'commit.gpgsign', 'false');
  write(repo, 'base.txt', 'base\n');
  git(repo, 'add', 'base.txt');
  git(repo, 'commit', '-q', '-m', 'base');
  write(repo, 'series/amazon/data/raw/2026-12-16/raw.json', '{"id":"sample"}\n');
  const series = join(repo, 'series');

  const runHeartbeat = async (extra = []) => {
    const summaryDir = mkdtempSync(join(tmp, 'hb-series-summary-'));
    const out = mkdtempSync(join(tmp, 'hb-series-out-'));
    const watchDir = mkdtempSync(join(tmp, 'hb-series-watch-'));
    const s = await heartbeat(['--series', series, '--out', out, ...extra], {
      summaryDir,
      watchFile: join(watchDir, 'watchlist.json'),
      snapFile: join(watchDir, 'snaps.jsonl'),
      now: new Date('2026-12-16T04:00:00Z'),
      backup: false,
      alert: false,
      retention: false,
      seriesCommit: {root: repo},
      leads: {boardsRoot: mkdtempSync(join(tmp, 'hb-series-boards-'))},
    });
    return {s, summaryDir};
  };

  const first = await runHeartbeat();
  assert.equal(first.s.failed, false, JSON.stringify(first.s.steps));
  assert.equal(first.s.steps.find((x) => x.name === '提交当日系列快照')?.status, 'ok');
  assert.equal(first.s.seriesCommit?.status, 'committed');
  assert.equal(first.s.seriesCommit?.files.length, 1);
  assert.equal(git(repo, 'log', '-1', '--format=%s'), 'data: 2026-12-16 各平台原始留痕与快照');
  assert.equal(git(repo, 'status', '--porcelain'), '', '今日 series 提交后工作区应干净');
  const md = readFileSync(join(first.summaryDir, '2026-12-16.md'), 'utf8');
  assert.match(md, /当日 series 自动提交/);
  assert.match(md, /1 个文件/);

  const second = await runHeartbeat();
  assert.equal(second.s.failed, false, JSON.stringify(second.s.steps));
  assert.equal(second.s.steps.find((x) => x.name === '提交当日系列快照')?.status, 'skip');
  assert.equal(second.s.seriesCommit?.status, 'noop');
  assert.equal(existsSync(join(repo, 'series', 'amazon', 'data', 'raw', '2026-12-16', 'raw.json')), true);
  assert.equal(git(repo, 'rev-list', '--count', 'HEAD'), '2', '第二遍不应该再产生提交');

  write(repo, 'series/amazon/data/raw/2026-12-16/second.json', '{"id":"second"}\n');
  const off = await runHeartbeat(['--no-series-commit']);
  assert.equal(off.s.failed, false, JSON.stringify(off.s.steps));
  assert.equal(
    off.s.steps.find((x) => x.name === '提交当日系列快照'),
    undefined,
    '--no-series-commit 连步骤都不挂',
  );
  assert.equal(git(repo, 'rev-list', '--count', 'HEAD'), '2');
  assert.equal(
    git(repo, 'status', '--porcelain', '--', 'series/amazon/data/raw/2026-12-16/second.json'),
    '?? series/amazon/data/raw/2026-12-16/second.json',
  );
});

test('pre-commit 拦住系列提交时：完整输出写独立错误日志，摘要给路径与头尾且不超长', async () => {
  const repo = tempDir('sorftime-hb-series-hookfail-');
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.name', 'Heartbeat Test');
  git(repo, 'config', 'user.email', 'heartbeat-test@example.invalid');
  git(repo, 'config', 'commit.gpgsign', 'false');
  write(repo, 'base.txt', 'base\n');
  git(repo, 'add', 'base.txt');
  git(repo, 'commit', '-q', '-m', 'base');
  write(repo, 'series/amazon/data/raw/2026-12-16/raw.json', '{"id":"sample"}\n');
  const hookDir = join(repo, '.git', 'hooks');
  mkdirSync(hookDir, {recursive: true});
  const marker = `HOOK-NOISE-${'x'.repeat(3000)}-HOOK-TAIL-END`;
  const hookFile = join(hookDir, 'pre-commit');
  writeFileSync(hookFile, `#!/bin/sh\necho '${marker}'\necho 'HOOK-FAILURE-REASON' >&2\nexit 1\n`);
  if (process.platform !== 'win32') chmodSync(hookFile, 0o755);
  git(repo, 'config', 'core.hooksPath', '.git/hooks');
  const series = join(repo, 'series');
  const summaryDir = mkdtempSync(join(tmp, 'hb-series-fail-summary-'));
  const out = mkdtempSync(join(tmp, 'hb-series-fail-out-'));
  const watchDir = mkdtempSync(join(tmp, 'hb-series-fail-watch-'));
  const s = await heartbeat(['--series', series, '--out', out], {
    summaryDir,
    watchFile: join(watchDir, 'watchlist.json'),
    snapFile: join(watchDir, 'snaps.jsonl'),
    now: new Date('2026-12-16T04:00:00Z'),
    backup: false,
    alert: false,
    retention: false,
    seriesCommit: {root: repo},
    leads: {boardsRoot: mkdtempSync(join(tmp, 'hb-series-fail-boards-'))},
  });
  const step = s.steps.find((x) => x.name === '提交当日系列快照');
  assert.equal(step?.status, 'failed', JSON.stringify(s.steps));
  assert.equal(s.failed, true);
  assert.ok(step.logPath && existsSync(step.logPath), '失败步骤必须有独立错误日志');
  const fullLog = readFileSync(step.logPath, 'utf8');
  assert.ok(fullLog.includes(marker), '完整 pre-commit 输出必须原样落盘，不能被截断');
  assert.ok(fullLog.includes('HOOK-FAILURE-REASON'), 'stderr 里的失败原因也要落盘');
  assert.ok(step.error.length <= 400, `摘要不能超长：${step.error.length}`);
  assert.ok(step.error.includes(step.logPath), '摘要要给出日志文件路径');
  assert.ok(step.error.includes('HOOK-TAIL-END'), '摘要要给出关键尾部');
  assert.equal(s.errorLog, step.logPath);
  const summaryJson = readFileSync(join(summaryDir, '2026-12-16.json'), 'utf8');
  assert.ok(summaryJson.length < 6000, `心跳 JSON 不能塞进完整超长错误：${summaryJson.length}`);
  const saved = JSON.parse(summaryJson);
  assert.equal(saved.steps.find((x) => x.name === '提交当日系列快照')?.logPath, step.logPath);
  assert.equal(saved.errorLog, step.logPath);
  const md = readFileSync(join(summaryDir, '2026-12-16.md'), 'utf8');
  assert.ok(md.includes('完整错误日志：'));
  assert.ok(md.length < 6000);
});
