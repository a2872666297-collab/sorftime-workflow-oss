// rawlog-guard.test.mjs — 留痕被外部清掉时的自检与备份（2026-12-01）。
// 背景：crossborder-notes 的 demo_runner.py 每次演示前会 unlink 本仓库的 demo_raw.jsonl，
// 跑完只剩那一场演示的几百行。这里保证"被清过"至少不会被静默吞掉。
import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync, readFileSync, existsSync, readdirSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {backupIfShrunk} from '../audit/rawlog-guard.mjs';
import {tempDir} from './_tmpdir.mjs';

const setup = (lines, highWater) => {
  const dir = tempDir('rawguard-');
  const rawPath = join(dir, 'demo_raw.jsonl');
  const highWaterPath = join(dir, 'highwater.json');
  writeFileSync(rawPath, Array.from({length: lines}, (_, i) => JSON.stringify({i})).join('\n') + '\n');
  writeFileSync(highWaterPath, JSON.stringify({count: highWater}));
  return {dir, rawPath, highWaterPath, backupDir: join(dir, 'backup')};
};

test('留痕没被清：不备份、ok=true', () => {
  const p = setup(10, 10);
  const r = backupIfShrunk({...p, stamp: 'fixed'});
  assert.equal(r.ok, true);
  assert.equal(r.backedUp, null);
  assert.equal(existsSync(p.backupDir), false);
});

test('留痕被清：先备份现存内容，再报少了几行', () => {
  const p = setup(3, 100);
  const r = backupIfShrunk({...p, stamp: 'fixed'});
  assert.equal(r.ok, false);
  assert.equal(r.lines, 3);
  assert.equal(r.missing, 97);
  const files = readdirSync(p.backupDir);
  assert.equal(files.length, 1);
  assert.match(files[0], /demo_raw\.short-fixed\.jsonl/);
  const saved = readFileSync(join(p.backupDir, files[0]), 'utf8').trim().split('\n');
  assert.equal(saved.length, 3, '备份的是"被清后剩下的"，不是空文件');
});

test('留痕文件不存在：行数 0，照样判被清（备份可能失败但不抛）', () => {
  const p = setup(1, 50);
  rmSync(p.rawPath);
  const r = backupIfShrunk({...p, stamp: 'gone'});
  assert.equal(r.ok, false);
  assert.equal(r.lines, 0);
  assert.equal(r.backedUp, null, '文件都没了就没有可备份的');
});
