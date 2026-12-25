// series-commit.test.mjs — 当日 series 快照自动提交：只提交当天目录、不卷走无关暂存、被忽略就报错。
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {tempDir} from './_tmpdir.mjs';
import {commitSeriesSnapshots, listSeriesDayPaths, planSeriesAutoCommit} from '../audit/series-commit.mjs';

function write(root, rel, body = '{}\n') {
  const abs = join(root, ...rel.split('/'));
  mkdirSync(dirname(abs), {recursive: true});
  writeFileSync(abs, body);
  return abs;
}

function git(root, ...args) {
  return execFileSync('git', ['-C', root, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
}

function gitRepo() {
  const root = tempDir('sorftime-series-commit-');
  git(root, 'init', '-q');
  git(root, 'config', 'user.name', 'Series Test');
  git(root, 'config', 'user.email', 'series-test@example.invalid');
  git(root, 'config', 'commit.gpgsign', 'false');
  write(root, 'base.txt', 'base\n');
  git(root, 'add', 'base.txt');
  git(root, 'commit', '-q', '-m', 'base');
  return root;
}

test('listSeriesDayPaths 只认 raw/snapshots 的指定日期目录，day 不合法直接拒绝', () => {
  const root = tempDir('sorftime-series-paths-');
  write(root, 'series/amazon/data/raw/2026-12-16/a.json');
  write(root, 'series/amazon/data/snapshots/2026-12-16/manifest.json');
  write(root, 'series/amazon/data/raw/2026-12-15/old.json');
  write(root, 'series/amazon/data/panels/2026-12-16/panel.json');
  write(root, 'series/amazon/refs/2026-12-16/note.md');
  assert.deepEqual(listSeriesDayPaths(root, '2026-12-16'), [
    'series/amazon/data/raw/2026-12-16',
    'series/amazon/data/snapshots/2026-12-16',
  ]);
  assert.deepEqual(listSeriesDayPaths(root, '2026-12-17'), []);
  assert.throws(() => listSeriesDayPaths(root, '../../外面'), /yyyy-MM-dd/);
});

test('自动提交只收当日 series：其他未跟踪文件不动；同一天第二遍 noop', () => {
  const root = gitRepo();
  const files = [
    'series/amazon/data/raw/2026-12-16/raw.json',
    'series/temu/data/snapshots/2026-12-16/manifest.json',
    'series/temu/data/snapshots/2026-12-16/products.jsonl',
  ];
  for (const f of files) write(root, f);
  write(root, 'unrelated-untracked.txt', 'do not commit\n');
  write(root, 'series/amazon/data/raw/2026-12-15/old.json');
  git(root, 'add', 'series/amazon/data/raw/2026-12-15/old.json');
  git(root, 'commit', '-q', '-m', 'old day');
  const before = git(root, 'rev-parse', 'HEAD');

  const plan = planSeriesAutoCommit(root, {day: '2026-12-16'});
  assert.equal(plan.paths.length, 2, '当天命中的是 raw 与 snapshots 两个目录');
  assert.equal(plan.pending.length, 3);
  assert.deepEqual(plan.stagedOutside, []);

  const r = commitSeriesSnapshots(root, {day: '2026-12-16'});
  assert.equal(r.status, 'committed');
  assert.equal(r.files.length, 3);
  assert.equal(r.message, 'data: 2026-12-16 各平台原始留痕与快照');
  assert.equal(git(root, 'log', '-1', '--format=%s'), r.message);
  assert.notEqual(git(root, 'rev-parse', 'HEAD'), before);

  const committed = git(root, 'show', '--format=', '--name-only', 'HEAD').split(/\r?\n/).filter(Boolean).sort();
  assert.deepEqual(committed, [...files].sort(), '提交里只能有当日那 3 个 series 文件');
  assert.equal(git(root, 'status', '--porcelain', '--', 'unrelated-untracked.txt'), '?? unrelated-untracked.txt');
  assert.equal(existsSync(join(root, 'unrelated-untracked.txt')), true);
  assert.deepEqual(planSeriesAutoCommit(root, {day: '2026-12-16'}).pending, []);
  assert.deepEqual(commitSeriesSnapshots(root, {day: '2026-12-16'}), {
    status: 'noop',
    reason: '没有未提交的当日 series 快照',
    files: [],
  });
});

test('暂存区有其他文件时拒绝自动提交，不改 HEAD、不动用户暂存内容', () => {
  const root = gitRepo();
  write(root, 'series/amazon/data/raw/2026-12-16/raw.json');
  write(root, 'my-unrelated-edit.txt', 'user staged this\n');
  git(root, 'add', 'my-unrelated-edit.txt');
  const before = git(root, 'rev-parse', 'HEAD');
  assert.throws(() => commitSeriesSnapshots(root, {day: '2026-12-16'}), /暂存区.*无关/);
  assert.equal(git(root, 'rev-parse', 'HEAD'), before);
  assert.equal(git(root, 'status', '--porcelain', '--', 'my-unrelated-edit.txt'), 'A  my-unrelated-edit.txt');
  assert.equal(
    git(root, 'status', '--porcelain', '--', 'series/amazon/data/raw/2026-12-16/raw.json'),
    '?? series/amazon/data/raw/2026-12-16/raw.json',
  );
});

test('当日 series 已经提交完但暂存区有别的改动：记 noop，不能反过来让心跳报错', () => {
  const root = gitRepo();
  write(root, 'series/amazon/data/snapshots/2026-12-16/manifest.json');
  git(root, 'add', 'series/amazon/data/snapshots/2026-12-16/manifest.json');
  git(root, 'commit', '-q', '-m', 'already committed today');
  write(root, 'user-staged.txt', 'unrelated staged\n');
  git(root, 'add', 'user-staged.txt');
  const head = git(root, 'rev-parse', 'HEAD');
  assert.equal(commitSeriesSnapshots(root, {day: '2026-12-16'}).status, 'noop');
  assert.equal(git(root, 'rev-parse', 'HEAD'), head);
  assert.equal(git(root, 'status', '--porcelain', '--', 'user-staged.txt'), 'A  user-staged.txt');
});

test('当日目录被 .gitignore 挡住时直接失败，不用 -f 偷跑', () => {
  const root = gitRepo();
  write(root, '.gitignore', 'series/**/data/raw/2026-12-16/\n');
  git(root, 'add', '.gitignore');
  git(root, 'commit', '-q', '-m', 'ignore today');
  write(root, 'series/amazon/data/raw/2026-12-16/raw.json');
  const plan = planSeriesAutoCommit(root, {day: '2026-12-16'});
  assert.equal(plan.ignored.length, 1);
  assert.match(plan.ignored[0], /series\/amazon\/data\/raw\/2026-12-16\//);
  const before = git(root, 'rev-parse', 'HEAD');
  assert.throws(() => commitSeriesSnapshots(root, {day: '2026-12-16'}), /gitignore/);
  assert.equal(git(root, 'rev-parse', 'HEAD'), before);
  assert.equal(existsSync(join(root, 'series', 'amazon', 'data', 'raw', '2026-12-16', 'raw.json')), true);
});

test('pre-commit：只暂存 series 数据时放行（不跑全库 ESLint/Prettier），暂存代码文件仍要检查', () => {
  const preCommit = fileURLToPath(new URL('../../scripts/hooks/pre-commit.mjs', import.meta.url));
  // 假 gitleaks：GITLEAKS_BIN 指向 node 时，secret-scan 传的第一个参数是 'git'，node 会执行 cwd 下的 git 脚本并退出 0
  const fakeGitleaks = (root) => writeFileSync(join(root, 'git'), 'process.exit(0);\n');
  const runHook = (root) => {
    fakeGitleaks(root);
    return spawnSync(process.execPath, [preCommit], {
      cwd: root,
      encoding: 'utf8',
      env: {...process.env, GITLEAKS_BIN: process.execPath},
    });
  };

  // 只有 series 数据（含 Prettier 解析不了的 .jsonl 原始留痕）→ 放行
  const dataRepo = gitRepo();
  write(dataRepo, 'series/amazon/data/raw/2026-12-18/category.jsonl', '{"id":"a"}\n');
  write(dataRepo, 'series/amazon/data/snapshots/2026-12-18/products.jsonl', '{"id":"p"}\n');
  git(
    dataRepo,
    'add',
    'series/amazon/data/raw/2026-12-18/category.jsonl',
    'series/amazon/data/snapshots/2026-12-18/products.jsonl',
  );
  const dataOnly = runHook(dataRepo);
  assert.equal(dataOnly.status, 0, `data-only hook 应放行:\n${dataOnly.stdout}\n${dataOnly.stderr}`);
  assert.match(dataOnly.stdout, /只暂存了 2 个 series 数据文件/);
  assert.match(dataOnly.stdout, /只保留密钥扫描/);
  assert.doesNotMatch(dataOnly.stdout, /ESLint|Prettier/);

  // 暂存了代码文件（哪怕同时有 series 数据）→ 代码检查照跑，坏代码被拦
  const codeRepo = gitRepo();
  write(codeRepo, 'series/amazon/data/raw/2026-12-18/raw.jsonl', '{"id":"a"}\n');
  write(codeRepo, 'bad.js', 'var x=1\n');
  git(codeRepo, 'add', 'series/amazon/data/raw/2026-12-18/raw.jsonl', 'bad.js');
  const withCode = runHook(codeRepo);
  assert.notEqual(withCode.status, 0, '坏代码必须被拦下');
  assert.match(withCode.stdout + withCode.stderr, /ESLint|Prettier/);
  assert.match(withCode.stdout + withCode.stderr, /未通过/);

  // 规范的好代码照常放行（只检查那 1 个暂存代码文件）
  const goodRepo = gitRepo();
  write(goodRepo, 'good.mjs', 'export const ok = 1;\n');
  git(goodRepo, 'add', 'good.mjs');
  const good = runHook(goodRepo);
  assert.equal(good.status, 0, `好代码应通过:\n${good.stdout}\n${good.stderr}`);
  assert.match(good.stdout, /暂存代码 1 个文件/);
  assert.doesNotMatch(good.stdout, /ESLint（全库）|Prettier（全库）/);
});

test('已经有人只暂存了当日 series 时可以收口；没有当天目录则 noop', () => {
  const root = gitRepo();
  const f = 'series/amazon/data/snapshots/2026-12-16/manifest.json';
  write(root, f);
  git(root, 'add', f);
  assert.equal(git(root, 'status', '--porcelain', '--', f), 'A  ' + f);
  const r = commitSeriesSnapshots(root, {day: '2026-12-16'});
  assert.equal(r.status, 'committed');
  assert.deepEqual(r.files, [f]);
  assert.equal(commitSeriesSnapshots(root, {day: '2026-12-17'}).status, 'noop');
});
