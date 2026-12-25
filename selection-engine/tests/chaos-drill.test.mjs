// chaos-drill.test.mjs — 演练在临时目录里跑，不碰真实数据；检查所有步骤按预期完成。
import test from 'node:test';
import assert from 'node:assert/strict';
import {runBackupChaosDrill} from '../../scripts/ops/chaos-drill.mjs';

test('备份损坏演练：坏快照被发现、拒绝恢复，下一份备份会重抄并恢复成功', async () => {
  const report = await runBackupChaosDrill({reportDir: null});
  assert.equal(report.passed, true);
  assert.deepEqual(
    report.steps.map((s) => s.name),
    [
      'baseline',
      'corruption-detected',
      'bad-restore-rejected',
      'healed-next-backup',
      'restore-roundtrip',
      'overwrite-rejected',
    ],
  );
  assert.ok(report.steps.every((s) => s.ok));
});
