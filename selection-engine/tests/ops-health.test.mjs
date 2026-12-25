// ops-health.test.mjs — 轻量 SLO：心跳成功率、错误预算、缺跑日、备份新鲜度。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createBackup} from '../audit/backup.mjs';
import {computeOperationalHealth, renderOperationalHealth} from '../audit/ops-health.mjs';

const NOW = new Date('2026-12-15T04:00:00Z');

function tempRoot() {
  return mkdtempSync(join(tmpdir(), 'sf-ops-health-'));
}

function writeSummary(dir, day, failed) {
  mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, `${day}.json`), JSON.stringify({day, failed, steps: []}));
}

async function freshBackup(root, backupDir, now) {
  mkdirSync(join(root, 'demo_raw'), {recursive: true});
  writeFileSync(join(root, 'demo_raw', 'sample.jsonl'), '{"tool":"x"}\n');
  return createBackup({root, backupDir, now});
}

test('心跳成功率、错误预算和备份新鲜度都能从本地文件算出来', async () => {
  const root = tempRoot();
  try {
    const heartbeatDir = join(root, 'heartbeat');
    writeSummary(heartbeatDir, '2026-12-13', false);
    writeSummary(heartbeatDir, '2026-12-14', true);
    writeSummary(heartbeatDir, '2026-12-15', false);
    const backupDir = join(root, 'backup');
    await freshBackup(join(root, 'source'), backupDir, NOW);
    const h = computeOperationalHealth({heartbeatDir, backupDir, now: NOW, windowDays: 30});
    assert.equal(h.heartbeat.status, 'observed');
    assert.equal(h.heartbeat.from, '2026-12-13');
    assert.equal(h.heartbeat.evaluatedDays, 3);
    assert.equal(h.heartbeat.successDays, 2);
    assert.equal(h.heartbeat.failedDays, 1);
    assert.equal(h.heartbeat.missingDays, 0);
    assert.deepEqual(h.heartbeat.failedDayList, ['2026-12-14']);
    assert.deepEqual(h.heartbeat.missingDayList, []);
    assert.equal(h.heartbeat.sloMet, false);
    assert.deepEqual(h.heartbeat.errorBudget, {allowedFailures: 0, consumed: 1, remaining: -1});
    assert.equal(h.backup.status, 'observed');
    assert.equal(h.backup.ageDays, 0);
    assert.equal(h.backup.sloMet, true);
    const text = renderOperationalHealth(h);
    assert.match(text, /成功率 66\.7% ❌/);
    assert.match(text, /异常日：失败 2026-12-14/);
    assert.match(text, /备份 SLO：最新/);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('第一批心跳记录之前不按缺跑算；之后缺文件的日子算缺', () => {
  const root = tempRoot();
  try {
    const heartbeatDir = join(root, 'heartbeat');
    writeSummary(heartbeatDir, '2026-12-14', false);
    const h = computeOperationalHealth({
      heartbeatDir,
      backupDir: join(root, 'no-backup'),
      now: new Date('2026-12-16T04:00:00Z'),
      windowDays: 30,
    });
    assert.equal(h.heartbeat.from, '2026-12-14');
    assert.equal(h.heartbeat.evaluatedDays, 3, '12-14 / 12-15 / 12-16');
    assert.equal(h.heartbeat.successDays, 1);
    assert.equal(h.heartbeat.failedDays, 0);
    assert.equal(h.heartbeat.missingDays, 2);
    assert.deepEqual(h.heartbeat.missingDayList, ['2026-12-15', '2026-12-16']);
    assert.equal(h.heartbeat.sloMet, false);
    assert.equal(h.backup.status, 'no-data');
    assert.match(renderOperationalHealth(h), /还没有快照/);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('超过 2 天没做备份时备份 SLO 标红；没有任何心跳记录时如实写 no-data', async () => {
  const root = tempRoot();
  try {
    const backupDir = join(root, 'backup');
    await freshBackup(join(root, 'source'), backupDir, new Date('2026-12-12T04:00:00Z'));
    const h = computeOperationalHealth({heartbeatDir: join(root, 'empty'), backupDir, now: NOW, windowDays: 30});
    assert.equal(h.heartbeat.status, 'no-data');
    assert.equal(h.backup.ageDays, 3);
    assert.equal(h.backup.sloMet, false);
    const text = renderOperationalHealth(h);
    assert.match(text, /还没有心跳记录/);
    assert.match(text, /备份 SLO：.*3 天前 ❌/);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
