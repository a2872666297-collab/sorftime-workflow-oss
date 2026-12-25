// scratch-archive.test.mjs — 临时物归档：只收明确的临时文件、默认不删、manifest 可验、可恢复、不覆盖。
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {tempDir} from './_tmpdir.mjs';
import {
  SCRATCH_ARCHIVE_SCHEMA,
  SCRATCH_ARCHIVE_INDEX_SCHEMA,
  archiveScratch,
  listScratchBatches,
  restoreScratchArchive,
  scanScratch,
  verifyScratchArchive,
} from '../audit/scratch-archive.mjs';

function write(root, rel, body = 'x\n') {
  const abs = join(root, ...rel.split('/'));
  mkdirSync(dirname(abs), {recursive: true});
  writeFileSync(abs, body);
  return abs;
}

function fixture() {
  const root = tempDir('sorftime-scratch-archive-');
  // 这 9 个应被扫到
  write(root, 'out/_dbgpref.mjs');
  write(root, 'out/audit/probe.mjs', 'probe\n');
  write(root, 'out/audit/probe10.mjs');
  write(root, 'out/audit/debug-lookedup.mjs');
  write(root, 'out/audit/buyer-voice/probe.mjs');
  write(root, 'out/audit/_pref-smoke.log');
  write(root, 'out/audit/audit-err.txt', '');
  write(root, 'out/audit/supply-candidate-111.json', ' "暂无相关数据" ');
  write(root, 'out/audit/evals/_attempts/fail.json', '{"failed":true}');
  // 这些不是/不能扫
  write(root, 'out/audit/monitor-probe.mjs', 'still a tool\n');
  write(root, 'out/audit/supply-candidate-333.json', '{"data":[1]}');
  write(root, 'out/audit/blueocean.log', 'real evidence\n');
  write(root, 'out/audit/run-evidence/run/probe.mjs');
  write(root, 'out/audit/_archive/old/probe.mjs');
  write(root, 'out/cache/probe.mjs');
  write(root, 'out/backup/snapshots/snap/probe.mjs');
  write(root, 'out/archive/old/files/out/audit/probe.mjs');
  write(root, 'out/audit/probe-kept.mjs', 'referenced by manifest\n');
  write(
    root,
    'runs/run-a/manifest.json',
    JSON.stringify({
      schema: 'sorftime.run-manifest/v1',
      artifacts: [{path: 'out/audit/probe-kept.mjs'}],
      evidence: [],
    }),
  );
  return root;
}

test('scratch scan 只命中约定的临时物；manifest 引用、证据、备份、缓存都不碰，且扫描不改文件', () => {
  const root = fixture();
  const plan = scanScratch(root);
  assert.deepEqual(
    plan.items.map((x) => x.path),
    [
      'out/_dbgpref.mjs',
      'out/audit/_pref-smoke.log',
      'out/audit/audit-err.txt',
      'out/audit/buyer-voice/probe.mjs',
      'out/audit/debug-lookedup.mjs',
      'out/audit/evals/_attempts/fail.json',
      'out/audit/probe.mjs',
      'out/audit/probe10.mjs',
      'out/audit/supply-candidate-111.json',
    ],
  );
  assert.equal(plan.count, 9);
  assert.ok(plan.items.every((x) => x.sha256.length === 64));
  assert.ok(plan.skipped.some((x) => x.path === 'out/audit/probe-kept.mjs' && /manifest/.test(x.reason)));
  assert.equal(existsSync(join(root, 'out', 'audit', 'probe.mjs')), true, 'scan 不能动磁盘');
  assert.equal(existsSync(join(root, 'out', 'audit', 'run-evidence', 'run', 'probe.mjs')), true);
  assert.equal(existsSync(join(root, 'out', 'audit', 'monitor-probe.mjs')), true);
  assert.equal(existsSync(join(root, 'out', 'backup', 'snapshots', 'snap', 'probe.mjs')), true);
});

test('archive 把文件移入 out/archive/scratch/<batch>/files，写 manifest/索引，原件消失、保留文件还在', () => {
  const root = fixture();
  const now = new Date('2026-12-16T05:40:50.788Z');
  const r = archiveScratch(root, {now});
  assert.equal(r.changed, true);
  assert.equal(r.batchId, '2026-12-16T054050Z-scratch');
  assert.equal(r.count, 9);
  assert.equal(existsSync(join(root, 'out', 'audit', 'probe.mjs')), false);
  assert.equal(existsSync(join(root, 'out', 'audit', 'probe-kept.mjs')), true, 'manifest 引用的不许搬走');
  assert.equal(existsSync(join(root, 'out', 'audit', 'run-evidence', 'run', 'probe.mjs')), true);
  const archivedProbe = join(r.archiveDir, 'files', 'out', 'audit', 'probe.mjs');
  assert.equal(readFileSync(archivedProbe, 'utf8'), 'probe\n');
  const manifest = JSON.parse(readFileSync(r.manifestPath, 'utf8'));
  assert.equal(manifest.schema, SCRATCH_ARCHIVE_SCHEMA);
  assert.equal(manifest.batchId, r.batchId);
  assert.equal(manifest.total.count, 9);
  assert.equal(manifest.items.find((x) => x.path === 'out/audit/probe.mjs').sha256.length, 64);
  const index = JSON.parse(readFileSync(join(root, 'out', 'archive', 'scratch', 'INDEX.json'), 'utf8'));
  assert.equal(index.schema, SCRATCH_ARCHIVE_INDEX_SCHEMA);
  assert.deepEqual(
    index.batches.map((b) => b.batchId),
    [r.batchId],
  );
  assert.deepEqual(verifyScratchArchive(root), {ok: true, errors: [], checked: 9, batches: 1});

  // 同一秒再归档一个新临时文件：不能覆盖已有批次，自动加 -2
  write(root, 'out/audit/probe2.mjs');
  const r2 = archiveScratch(root, {now});
  assert.equal(r2.batchId, '2026-12-16T054050Z-scratch-2');
  assert.equal(r2.count, 1);
  assert.equal(listScratchBatches(root).length, 2);
});

test('verify 能抓住归档内容被改坏；restore 只恢复到全新目录、不覆盖、不改归档', () => {
  const root = fixture();
  const r = archiveScratch(root, {now: new Date('2026-12-16T05:40:50Z')});
  const target = join(root, 'restored-copy');
  const rr = restoreScratchArchive(root, {batchId: r.batchId, to: target});
  assert.equal(rr.ok, true);
  assert.equal(rr.count, 9);
  assert.equal(readFileSync(join(target, 'out', 'audit', 'probe.mjs'), 'utf8'), 'probe\n');
  assert.throws(() => restoreScratchArchive(root, {batchId: r.batchId, to: target}), /必须不存在/);
  assert.equal(verifyScratchArchive(root).ok, true, '恢复副本不影响对归档的校验');

  const file = join(r.archiveDir, 'files', 'out', 'audit', 'probe.mjs');
  writeFileSync(file, 'tampered\n');
  const v = verifyScratchArchive(root, {batchId: r.batchId});
  assert.equal(v.ok, false);
  assert.ok(
    v.errors.some((e) => e.includes('probe.mjs') && /sha256|字节数/.test(e)),
    v.errors.join('\n'),
  );
  assert.throws(() => restoreScratchArchive(root, {batchId: r.batchId, to: join(root, 'restored-copy-2')}), /校验没过/);
});

test('batchId 拒绝路径穿越；没有候选时是空操作', () => {
  const root = fixture();
  assert.throws(() => archiveScratch(root, {batchId: '../escape'}), /批次名不合法/);
  assert.equal(existsSync(join(root, 'out', 'audit', 'probe.mjs')), true, '非法批次名不能动原件');
  const r = archiveScratch(root, {now: new Date('2026-12-16T05:40:50Z'), batchId: 'manual-safe-batch'});
  assert.equal(r.changed, true);
  const again = archiveScratch(root, {now: new Date('2026-12-16T05:40:51Z')});
  assert.equal(again.changed, false);
  assert.equal(again.batchId, null);
  assert.equal(existsSync(join(root, 'out', 'archive', 'scratch', 'manual-safe-batch', 'manifest.json')), true);
});
