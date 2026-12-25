// @ts-check
// scripts/ops/chaos-drill.mjs — 备份损坏演练：在临时目录里故意改坏上一份快照，确认
// 校验会报错、拒绝拿坏快照恢复、下一次备份会重抄而不是把坏文件硬链接进新快照。
// 不读取也不修改真实 out/backup 或真实数据；临时目录跑完就删，只把报告写 out/audit/chaos-drill/。
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createBackup, restoreSnapshot, verifySnapshot} from '../../selection-engine/audit/backup.mjs';
import {isMainModule} from '../../selection-engine/platforms/core/is-main.mjs';

const repoRoot = join(fileURLToPath(new URL('../..', import.meta.url)));
const DEFAULT_REPORT_DIR = join(repoRoot, 'out', 'audit', 'chaos-drill');

const HELP = `备份损坏演练（只用临时目录，不碰真实数据 / 真实 out/backup）
  npm run drill:backup

演练：造临时源数据 → 备份 A → 校验 → 改坏 A 里一个文件（大小不变）→ 校验必须报错 →
      A 不能用于恢复 → 再做备份 B → B 必须从源文件重抄、不接受坏硬链接 → 从 B 恢复并对比源文件。
报告：out/audit/chaos-drill/latest.json；退出码 0=演练全部按预期，1=有一步不在预期。`;

/** @param {string} root @param {string} rel @param {string} text */
function writeSource(root, rel, text) {
  const file = join(root, ...rel.split('/'));
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, text);
}

/**
 * @param {{reportDir?:string|null}} [opts]
 */
export async function runBackupChaosDrill({reportDir = DEFAULT_REPORT_DIR} = {}) {
  const base = mkdtempSync(join(tmpdir(), 'sorftime-chaos-drill-'));
  const root = join(base, 'source');
  const backupDir = join(base, 'backup');
  const steps = [];
  const record = (name, detail) => steps.push({name, ok: true, detail});
  try {
    writeSource(root, 'demo_raw/a.jsonl', '{"tool":"category_report","drill":true}\n');
    writeSource(root, 'out/selected-ledger.jsonl', '{"id":"DRILL-1"}\n');

    const first = await createBackup({root, backupDir, now: new Date('2026-12-15T01:00:00Z')});
    const firstVerify = await verifySnapshot({backupDir, snapshotId: first.snapshotId});
    if (!firstVerify.ok) throw new Error(`基线快照校验失败：${firstVerify.problems.join('；')}`);
    record('baseline', `基线快照 ${first.snapshotId} 校验通过（${first.files} 个文件）`);

    const victim = join(backupDir, 'snapshots', first.snapshotId, 'files', 'demo_raw', 'a.jsonl');
    const bytes = readFileSync(victim);
    bytes[0] ^= 1;
    writeFileSync(victim, bytes);
    const broken = await verifySnapshot({backupDir, snapshotId: first.snapshotId});
    if (broken.ok) throw new Error('改坏上一份快照后校验仍通过');
    record('corruption-detected', `改坏一个字节后校验失败：${broken.problems[0] ?? '（无问题描述）'}`);

    let rejected = false;
    try {
      await restoreSnapshot({backupDir, snapshotId: first.snapshotId, targetDir: join(base, 'bad-restore')});
    } catch (e) {
      rejected = /拒绝恢复/.test(String(e));
    }
    if (!rejected) throw new Error('坏快照没有被拒绝恢复');
    record('bad-restore-rejected', '坏快照仍被拒绝用于恢复');

    const second = await createBackup({root, backupDir, now: new Date('2026-12-15T01:01:00Z')});
    const secondVerify = await verifySnapshot({backupDir, snapshotId: second.snapshotId});
    if (!secondVerify.ok) throw new Error(`下一次备份继承了坏文件：${secondVerify.problems.join('；')}`);
    if (!second.rejectedLinks) throw new Error('下一次备份没有识别/拒绝上一份的坏硬链接');
    record(
      'healed-next-backup',
      `下一次备份 ${second.snapshotId} 拒绝 ${second.rejectedLinks} 个坏硬链接、重抄后校验通过`,
    );

    const restoreDir = join(base, 'restored');
    const restored = await restoreSnapshot({backupDir, snapshotId: second.snapshotId, targetDir: restoreDir});
    if (!restored.ok) throw new Error('好快照恢复失败');
    const restoredRaw = readFileSync(join(restoreDir, 'demo_raw', 'a.jsonl'), 'utf8');
    if (restoredRaw !== '{"tool":"category_report","drill":true}\n') throw new Error('恢复后的内容与原文件不一致');
    record('restore-roundtrip', `从 ${second.snapshotId} 恢复到新目录并核对内容一致（${restored.files} 个文件）`);

    let overwriteRejected = false;
    try {
      await restoreSnapshot({backupDir, snapshotId: second.snapshotId, targetDir: restoreDir});
    } catch (e) {
      overwriteRejected = /恢复目标必须不存在/.test(String(e));
    }
    if (!overwriteRejected) throw new Error('恢复到已有目录没有被拒绝');
    record('overwrite-rejected', '已有恢复目录被拒绝覆盖');
  } finally {
    rmSync(base, {recursive: true, force: true});
  }
  const report = {kind: 'backup-chaos-drill', at: new Date().toISOString(), passed: true, steps};
  if (reportDir) {
    mkdirSync(reportDir, {recursive: true});
    writeFileSync(join(reportDir, 'latest.json'), `${JSON.stringify(report, null, 2)}\n`);
  }
  return report;
}

const isEntry = isMainModule(import.meta.url);

if (isEntry) {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log(HELP);
  } else {
    try {
      const report = await runBackupChaosDrill();
      for (const step of report.steps) console.log(`✓ ${step.name}：${step.detail}`);
      console.log('备份损坏演练全部按预期。');
      console.log(`报告：${relative(repoRoot, join(DEFAULT_REPORT_DIR, 'latest.json'))}`);
    } catch (e) {
      console.error(`演练没通过：${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 1;
    }
  }
}
