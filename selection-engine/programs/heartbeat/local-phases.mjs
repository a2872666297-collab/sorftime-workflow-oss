// programs/heartbeat/local-phases.mjs — 心跳的 series 提交/日报/备份/trace 清理阶段（顺序与行为不变）
import {repoRoot} from '../../platforms/core/mcp.mjs';
import {createBackup} from '../../audit/backup.mjs';
import {pruneTraceRetention} from '../../audit/log-retention.mjs';
import {commitSeriesSnapshots} from '../../audit/series-commit.mjs';
import {buildFlow} from '../brief/flow.mjs';

export async function runSeriesCommitPhase(ctx) {
  const {autoCommitSeriesRoot, dry, steps, step, log, day} = ctx;
  let seriesCommitResult = null;
  // ⑤.8 当日 series 快照自动提交（0 积分）：采集/回填写完后，把今天未提交的 raw / snapshots
  // 按天提交；只暂存当天目录，暂存区有无关改动或路径被 .gitignore 挡住就失败并告警，绝不硬加。
  if (autoCommitSeriesRoot) {
    const commitStepName = '提交当日系列快照';
    if (dry) {
      steps.push({name: commitStepName, status: 'dry'});
    } else {
      const result = await step(commitStepName, {
        run: () => {
          const out = commitSeriesSnapshots(autoCommitSeriesRoot, {day});
          if (out.status === 'committed')
            log(`当日 series 已自动提交 ${out.commit}：${out.files.length} 个文件（${out.message}）`);
          return out;
        },
      });
      if (result) {
        seriesCommitResult = result;
        if (result.status === 'noop') {
          const last = steps.at(-1);
          if (last?.name === commitStepName) {
            last.status = 'skip';
            last.note = result.reason;
          }
        }
      }
    }
  }
  return seriesCommitResult;
}

export async function runReportPhase(ctx) {
  const {series, args, day, step} = ctx;
  // ⑥ 出日报（0 积分）：排在采集之后，日报里才带得上今天的快照；不带 --collect 时它就是第三步
  const board = await step('出日报', {
    run: () =>
      buildFlow(
        {...(series ? {series} : {}), ...(args.out ? {out: args.out} : {})},
        {day, log: (m) => console.log(`  ${m}`)},
      ),
  });
  return board;
}

export async function runBackupPhase(ctx) {
  const {backup, dry, steps, step, log, now} = ctx;
  let backupOut = null;
  // ⑥.5 本地数据快照（0 积分；--dry 不落盘）：原始留痕/审计台账/状态都在本机，不能只靠随手的临时备份
  if (backup !== false) {
    if (dry) {
      steps.push({name: '本地数据备份', status: 'dry'});
    } else {
      backupOut = await step('本地数据备份', {
        run: async () => {
          const opts = typeof backup === 'object' && backup ? backup : {};
          const out = await createBackup({
            root: opts.root ?? repoRoot,
            backupDir: opts.backupDir,
            keep: opts.keep,
            now: now ?? new Date(),
            log: (m) => console.log(`  ${m}`),
          });
          if (out.rejectedLinks) {
            throw new Error(
              `上一份快照有 ${out.rejectedLinks} 个文件哈希不符；本次已从源文件重抄并生成 ${out.snapshotId}。请跑 audit/backup.mjs --verify 检查（旧快照保留）`,
            );
          }
          if (out.skipped) log(`本地数据备份跳过：${out.message}`);
          else log(`本地数据备份：${out.snapshotId}（${out.files} 个文件，保留最近 ${out.keep} 份）`);
          return out;
        },
      });
    }
  }
  return backupOut;
}

export async function runRetentionPhase(ctx) {
  const {retention, dry, steps, step, log, now} = ctx;
  let traceRetention = null;
  // ⑥.6 trace 保留（0 积分；默认 90 天，只清旧 trace，台账/原始留痕不碰）
  if (retention !== false) {
    if (dry) {
      steps.push({name: '清理旧 trace', status: 'dry'});
    } else {
      traceRetention = await step('清理旧 trace', {
        run: () => {
          const opts = typeof retention === 'object' && retention ? retention : {};
          const removed = pruneTraceRetention({
            traceDir: opts.traceDir,
            days: opts.days,
            now: now ?? new Date(),
            run: true,
          });
          log(`旧 trace 清理：共 ${removed.total} 个，删 ${removed.removed.length} 个，留 ${removed.keep} 个`);
          return removed;
        },
      });
    }
  }
  return traceRetention;
}
