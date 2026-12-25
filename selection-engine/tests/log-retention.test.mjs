// log-retention.test.mjs — trace 保留策略：按 mtime 分新旧，默认只出计划，--run 才真删。
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {planTraceRetention, pruneTraceRetention} from '../audit/log-retention.mjs';

test('trace 保留：90 天前的文件列出来但不自动删，--run 才真删；其它文件不碰', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-retention-'));
  try {
    const now = new Date('2026-12-15T04:00:00Z');
    const oldDate = new Date('2026-09-01T00:00:00Z'); // 105 天前
    const newDate = new Date('2026-12-14T00:00:00Z');
    writeFileSync(join(dir, 'old.jsonl'), '{"event":"old"}\n');
    writeFileSync(join(dir, 'new.jsonl'), '{"event":"new"}\n');
    writeFileSync(join(dir, 'keep.txt'), 'not a trace\n');
    utimesSync(join(dir, 'old.jsonl'), oldDate, oldDate);
    utimesSync(join(dir, 'new.jsonl'), newDate, newDate);
    const plan = planTraceRetention({traceDir: dir, days: 90, now});
    assert.equal(plan.total, 2);
    assert.deepEqual(plan.oldFiles, ['old.jsonl']);
    assert.equal(plan.keep, 1);
    assert.equal(plan.oldBytes, 16);
    assert.equal(existsSync(join(dir, 'old.jsonl')), true, '只看计划不能删文件');
    const ran = pruneTraceRetention({traceDir: dir, days: 90, now, run: true});
    assert.deepEqual(ran.removed, ['old.jsonl']);
    assert.equal(existsSync(join(dir, 'old.jsonl')), false);
    assert.equal(existsSync(join(dir, 'new.jsonl')), true);
    assert.equal(existsSync(join(dir, 'keep.txt')), true, '不是 .jsonl 的文件不碰');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('目录不存在时返回空计划；非法保留天数直接报错', () => {
  const missing = join(tmpdir(), 'sf-retention-no-such-dir');
  const plan = planTraceRetention({traceDir: missing, days: 90});
  assert.equal(plan.total, 0);
  assert.deepEqual(plan.oldFiles, []);
  assert.throws(() => planTraceRetention({days: 0}), /保留天数/);
});
