// backup.test.mjs — 本地数据快照的自测：收集范围、增量硬链接、保留份数、校验、恢复、损坏检测。
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {
  backupUsage,
  collectBackupSources,
  createBackup,
  listSnapshots,
  restoreSnapshot,
  restoreTest,
  verifySnapshot,
} from '../audit/backup.mjs';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'sf-backup-'));
  const write = (rel, text) => {
    const abs = join(root, ...rel.split('/'));
    mkdirSync(dirname(abs), {recursive: true});
    writeFileSync(abs, text);
    return abs;
  };
  write('demo_raw/2026-12-15/run-a.jsonl', '{"tool":"category_report","run":"a"}\n');
  write('out/audit/call-ledger.jsonl', '{"id":1,"tool":"category_report"}\n');
  write('out/state/runs/run.json', '{"runId":"r1","status":"completed"}\n');
  write('out/boards/2026-12-15/brief.md', '# brief\n');
  write('out/heartbeat/2026-12-15.md', '# heartbeat\n');
  write('series/amazon/data/raw/2026-12-15/big.json', '{"big":true}\n');
  write('series/amazon/data/snapshots/2026-12-15/s.json', '{"snap":1}\n');
  write('out/selected-ledger.jsonl', '{"id":"B0X"}\n');
  write('.seller-profile.json', '{"capitalUsd":500}\n');
  // 这两个不该进备份：缓存能重算；备份目录自己会随每份快照变化。
  write('out/cache/some-cache.json', '{"cache":true}\n');
  write('out/backup/not-a-snapshot.txt', 'old guard backup\n');
  write('series/amazon/data/panels/panel.json', '{"panel":true}\n');
  return {root, backupDir: join(root, 'out', 'backup')};
}

test('备份只收约定数据，不收缓存和备份目录自己', async () => {
  const {root, backupDir} = fixture();
  try {
    const rels = collectBackupSources(root, backupDir).map((x) => x.rel);
    assert.deepEqual(rels, [
      '.seller-profile.json',
      'demo_raw/2026-12-15/run-a.jsonl',
      'out/audit/call-ledger.jsonl',
      'out/boards/2026-12-15/brief.md',
      'out/heartbeat/2026-12-15.md',
      'out/selected-ledger.jsonl',
      'out/state/runs/run.json',
      'series/amazon/data/raw/2026-12-15/big.json',
      'series/amazon/data/snapshots/2026-12-15/s.json',
    ]);
    assert.ok(rels.every((rel) => !rel.startsWith('out/backup/') && !rel.startsWith('out/cache/')));
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('快照会校验通过，且恢复演练能把文件还原出来再清掉临时目录', async () => {
  const {root, backupDir} = fixture();
  try {
    const b = await createBackup({root, backupDir, now: new Date('2026-12-15T01:02:03Z')});
    assert.equal(b.snapshotId, 'snap-20261215T090203');
    assert.equal(b.files, 9);
    assert.deepEqual(listSnapshots(backupDir), ['snap-20261215T090203']);

    const v = await verifySnapshot({backupDir});
    assert.equal(v.ok, true, JSON.stringify(v.problems));
    assert.equal(v.checked, 9);

    const target = join(root, 'restore-target');
    const r = await restoreSnapshot({backupDir, targetDir: target});
    assert.equal(r.ok, true);
    assert.equal(r.files, 9);
    assert.equal(
      readFileSync(join(target, 'demo_raw', '2026-12-15', 'run-a.jsonl'), 'utf8'),
      '{"tool":"category_report","run":"a"}\n',
    );
    assert.equal(existsSync(join(target, 'out', 'cache', 'some-cache.json')), false);
    await assert.rejects(
      () => restoreSnapshot({backupDir, targetDir: target}),
      /恢复目标必须不存在/,
      '恢复不许覆盖已有目录',
    );

    const t = await restoreTest({backupDir});
    assert.equal(t.ok, true);
    assert.equal(existsSync(t.targetDir), false, '恢复演练完要把临时目录清掉');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('第二次备份链接没变的文件；旧快照不被源文件后续修改污染；保留份数会清掉最旧的', async () => {
  const {root, backupDir} = fixture();
  try {
    const first = await createBackup({root, backupDir, now: new Date('2026-12-15T01:00:00Z')});
    assert.equal(first.copied, 9);
    assert.equal(first.linked, 0);

    const raw = join(root, 'demo_raw', '2026-12-15', 'run-a.jsonl');
    writeFileSync(raw, '{"tool":"category_report","run":"a","changed":true}\n');
    const second = await createBackup({root, backupDir, now: new Date('2026-12-15T01:01:00Z')});
    assert.ok(second.linked >= 1, '没变的文件应该硬链接到上一份');
    assert.equal(second.copied, 1);

    const firstSnapshot = join(
      backupDir,
      'snapshots',
      first.snapshotId,
      'files',
      'demo_raw',
      '2026-12-15',
      'run-a.jsonl',
    );
    const secondSnapshot = join(
      backupDir,
      'snapshots',
      second.snapshotId,
      'files',
      'demo_raw',
      '2026-12-15',
      'run-a.jsonl',
    );
    assert.match(readFileSync(firstSnapshot, 'utf8'), /"run":"a"\}\s*$/);
    assert.match(readFileSync(secondSnapshot, 'utf8'), /"changed":true/);

    const third = await createBackup({root, backupDir, keep: 2, now: new Date('2026-12-15T01:02:00Z')});
    assert.deepEqual(listSnapshots(backupDir), [third.snapshotId, second.snapshotId]);
    assert.equal(existsSync(join(backupDir, 'snapshots', first.snapshotId)), false);
    assert.equal((await verifySnapshot({backupDir})).ok, true, '剪枝后最新快照仍然要完整可校验');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('backupUsage：硬链接去重后的实际占盘小于各份逻辑相加，并给出每份相对上一份的新增', async () => {
  const {root, backupDir} = fixture();
  try {
    const first = await createBackup({root, backupDir, now: new Date('2026-12-15T01:00:00Z')});
    writeFileSync(
      join(root, 'demo_raw', '2026-12-15', 'run-a.jsonl'),
      '{"tool":"category_report","run":"a","changed":true}\n',
    );
    const second = await createBackup({root, backupDir, now: new Date('2026-12-15T01:01:00Z')});
    const u = backupUsage(backupDir);
    assert.equal(u.snapshots, 2);
    assert.ok(u.logicalBytes > u.diskBytes, '逻辑合计是各份相加，必须大于硬链接去重后的实际占盘');
    assert.ok(u.diskBytes > 0);
    assert.equal(u.perSnapshot[0].id, second.snapshotId, '新的排前面');
    assert.ok(u.perSnapshot[0].addedBytes > 0 && u.perSnapshot[0].addedFiles >= 1, '新增/改动的文件算进新增');
    assert.equal(u.perSnapshot[1].id, first.snapshotId);
    assert.ok(u.perSnapshot[1].addedBytes > u.perSnapshot[0].addedBytes, '第一份全是新增');
    assert.equal(backupUsage(join(root, 'no-such-backup')).snapshots, 0);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('快照文件被改坏或被删时校验必须报错，拒绝拿坏快照恢复', async () => {
  const {root, backupDir} = fixture();
  try {
    const b = await createBackup({root, backupDir, now: new Date('2026-12-15T01:02:03Z')});
    const victim = join(backupDir, 'snapshots', b.snapshotId, 'files', 'out', 'state', 'runs', 'run.json');
    writeFileSync(victim, '{"tampered":true}\n');
    const v = await verifySnapshot({backupDir});
    assert.equal(v.ok, false);
    assert.ok(v.problems.some((p) => p.includes('大小不符') || p.includes('哈希不符')));
    await assert.rejects(() => restoreSnapshot({backupDir, targetDir: join(root, 'bad-restore')}), /拒绝恢复/);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('没有可备份的数据时跳过，不造一个空快照', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sf-backup-empty-'));
  try {
    const r = await createBackup({root, backupDir: join(root, 'out', 'backup')});
    assert.equal(r.skipped, true);
    assert.deepEqual(listSnapshots(join(root, 'out', 'backup')), []);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('上一份快照有一个文件被静默改坏（大小没变）：新备份必须重抄，不许把坏文件硬链接进去', async () => {
  const {root, backupDir} = fixture();
  try {
    const first = await createBackup({root, backupDir, now: new Date('2026-12-15T01:00:00Z')});
    const victim = join(backupDir, 'snapshots', first.snapshotId, 'files', 'demo_raw', '2026-12-15', 'run-a.jsonl');
    const bytes = readFileSync(victim);
    bytes[0] ^= 1;
    writeFileSync(victim, bytes);
    const firstVerify = await verifySnapshot({backupDir, snapshotId: first.snapshotId});
    assert.equal(firstVerify.ok, false);

    const second = await createBackup({root, backupDir, now: new Date('2026-12-15T01:01:00Z')});
    assert.equal(second.rejectedLinks, 1, '必须识别并拒绝坏的上一份硬链接');
    assert.equal(second.linked, 8);
    assert.equal(second.copied, 1);
    assert.equal(
      (await verifySnapshot({backupDir, snapshotId: second.snapshotId})).ok,
      true,
      '新快照必须从源文件重抄，不能继承上一份的损坏',
    );
    const secondVictim = join(
      backupDir,
      'snapshots',
      second.snapshotId,
      'files',
      'demo_raw',
      '2026-12-15',
      'run-a.jsonl',
    );
    assert.equal(readFileSync(secondVictim, 'utf8'), '{"tool":"category_report","run":"a"}\n');
    assert.equal(
      (await verifySnapshot({backupDir, snapshotId: first.snapshotId})).ok,
      false,
      '旧快照不被悄悄修改或删掉',
    );
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('out/archive 的归档也进自动备份：临时物归档不是“换个地方丢着”', async () => {
  const {root, backupDir} = fixture();
  try {
    const rel = 'out/archive/scratch/test-batch/files/out/audit/probe.mjs';
    const abs = join(root, ...rel.split('/'));
    mkdirSync(dirname(abs), {recursive: true});
    writeFileSync(abs, 'archived scratch\n');
    const rels = collectBackupSources(root, backupDir).map((x) => x.rel);
    assert.ok(rels.includes(rel), 'out/archive 必须在备份范围内');
    const b = await createBackup({root, backupDir, now: new Date('2026-12-15T01:02:03Z')});
    const inSnapshot = join(backupDir, 'snapshots', b.snapshotId, 'files', ...rel.split('/'));
    assert.equal(readFileSync(inSnapshot, 'utf8'), 'archived scratch\n');
    assert.equal((await verifySnapshot({backupDir})).ok, true);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
