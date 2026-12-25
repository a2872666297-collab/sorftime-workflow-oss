// @ts-check
// audit/ops-health.mjs — 轻量运营健康：心跳成功率 SLO + 备份新鲜度 SLO（都是自定线）。
//
// 只看本地事实：out/heartbeat/<日期>.json 和 out/backup/snapshots 的最新清单。
// 目标是让"最近到底有没有人按时跑"和"备份是不是新的"一眼可见，不装监控平台。
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DEFAULT_BACKUP_DIR, listSnapshots} from './backup.mjs';
import {shanghaiDay} from './raw-log-store.mjs';
import {runMainAsExitCode} from '../platforms/core/entry-runner.mjs';

const repoRoot = join(fileURLToPath(new URL('../..', import.meta.url)));
export const DEFAULT_HEARTBEAT_DIR = join(repoRoot, 'out', 'heartbeat');
export const DEFAULT_OPS_WINDOW_DAYS = 30;
export const HEARTBEAT_SLO = 0.95;
export const BACKUP_MAX_AGE_DAYS = 2;

/** @param {string} day @param {number} delta */
function shiftDay(day, delta) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/**
 * @param {{heartbeatDir?:string, backupDir?:string, now?:Date, windowDays?:number}} [opts]
 */
export function computeOperationalHealth({
  heartbeatDir = DEFAULT_HEARTBEAT_DIR,
  backupDir = DEFAULT_BACKUP_DIR,
  now = new Date(),
  windowDays = DEFAULT_OPS_WINDOW_DAYS,
} = {}) {
  if (!Number.isInteger(windowDays) || windowDays < 1) throw new Error(`窗口天数必须是正整数，收到：${windowDays}`);
  const today = shanghaiDay(now.toISOString());
  if (!today) throw new Error('当前时间不合法');
  const start = shiftDay(today, -(windowDays - 1));

  /** @type {string[]} */
  let dates = [];
  if (existsSync(heartbeatDir)) {
    dates = readdirSync(heartbeatDir)
      .map((name) => /^(\d{4}-\d{2}-\d{2})\.json$/.exec(name)?.[1])
      .filter((day) => Boolean(day) && day <= today)
      .sort();
  }
  let heartbeat;
  if (!dates.length) {
    heartbeat = {status: 'no-data', windowDays, today, slo: HEARTBEAT_SLO};
  } else {
    const evalStart = dates[0] < start ? start : dates[0];
    let successDays = 0;
    let failedDays = 0;
    let missingDays = 0;
    /** @type {string[]} */
    const failedDayList = [];
    /** @type {string[]} */
    const missingDayList = [];
    for (let day = evalStart; day <= today; day = shiftDay(day, 1)) {
      const file = join(heartbeatDir, `${day}.json`);
      if (!existsSync(file)) {
        missingDays += 1;
        missingDayList.push(day);
        continue;
      }
      try {
        const summary = JSON.parse(readFileSync(file, 'utf8'));
        if (summary?.failed === false) successDays += 1;
        else {
          failedDays += 1;
          failedDayList.push(day);
        }
      } catch {
        failedDays += 1;
        failedDayList.push(day);
      }
    }
    const evaluatedDays = successDays + failedDays + missingDays;
    const successRate = evaluatedDays ? successDays / evaluatedDays : 0;
    const allowedFailures = Math.floor(evaluatedDays * (1 - HEARTBEAT_SLO) + 1e-9);
    const consumed = failedDays + missingDays;
    heartbeat = {
      status: 'observed',
      today,
      windowDays,
      from: evalStart,
      to: today,
      windowComplete: evaluatedDays >= windowDays,
      evaluatedDays,
      successDays,
      failedDays,
      missingDays,
      failedDayList,
      missingDayList,
      successRate,
      slo: HEARTBEAT_SLO,
      errorBudget: {allowedFailures, consumed, remaining: allowedFailures - consumed},
      sloMet: successRate >= HEARTBEAT_SLO,
    };
  }

  let backup;
  const snapshots = listSnapshots(backupDir);
  if (!snapshots.length) {
    backup = {status: 'no-data', sloMaxAgeDays: BACKUP_MAX_AGE_DAYS};
  } else {
    let manifest = null;
    try {
      manifest = JSON.parse(readFileSync(join(backupDir, 'snapshots', snapshots[0], 'manifest.json'), 'utf8'));
    } catch (e) {
      backup = {
        status: 'unreadable',
        snapshotId: snapshots[0],
        sloMaxAgeDays: BACKUP_MAX_AGE_DAYS,
        sloMet: false,
        error: e instanceof Error ? e.message : String(e),
      };
    }
    if (!backup && manifest) {
      const createdAt = Date.parse(manifest.createdAt);
      if (!Number.isFinite(createdAt)) {
        backup = {
          status: 'bad-timestamp',
          snapshotId: manifest.snapshotId,
          sloMaxAgeDays: BACKUP_MAX_AGE_DAYS,
          sloMet: false,
        };
      } else {
        const ageDays = Math.max(0, (now.getTime() - createdAt) / 86400000);
        backup = {
          status: 'observed',
          snapshotId: snapshots[0],
          createdAt: manifest.createdAt,
          ageDays: Math.round(ageDays * 10) / 10,
          sloMaxAgeDays: BACKUP_MAX_AGE_DAYS,
          sloMet: ageDays <= BACKUP_MAX_AGE_DAYS,
        };
      }
    }
  }

  return {today, windowDays, heartbeat, backup};
}

/** @param {ReturnType<typeof computeOperationalHealth>} health */
export function renderOperationalHealth(health) {
  const h = health.heartbeat;
  const b = health.backup;
  const lines = [`# 运营健康 ${health.today}`, ''];
  if (h.status === 'no-data') {
    lines.push(`- 心跳 SLO：还没有心跳记录（目标成功率 ≥${Math.round(h.slo * 100)}%，窗口 ${h.windowDays} 天）`);
  } else {
    const pct = (h.successRate * 100).toFixed(1);
    lines.push(
      `- 心跳 SLO：${h.from} ～ ${h.to}，有记录 ${h.evaluatedDays}/${h.windowDays} 天（成功 ${h.successDays}、失败 ${h.failedDays}、缺 ${h.missingDays}）；成功率 ${pct}% ${h.sloMet ? '✅' : '❌'}（目标 ≥${Math.round(h.slo * 100)}%）`,
    );
    lines.push(
      `- 错误预算：允许失败 ${h.errorBudget.allowedFailures} 天，已用 ${h.errorBudget.consumed} 天，剩 ${h.errorBudget.remaining} 天${h.windowComplete ? '' : '（窗口还没满，先按现有天数算）'}`,
    );
    if (h.failedDays || h.missingDays) {
      const parts = [];
      if (h.failedDays) parts.push(`失败 ${h.failedDayList.join('、')}`);
      if (h.missingDays) parts.push(`缺跑 ${h.missingDayList.join('、')}`);
      lines.push(`- 异常日：${parts.join('；')}`);
    }
  }
  if (b.status === 'no-data') {
    lines.push(`- 备份 SLO：还没有快照（要求最新快照 ≤${b.sloMaxAgeDays} 天）`);
  } else if (b.status === 'observed') {
    lines.push(
      `- 备份 SLO：最新 ${b.snapshotId}，${b.ageDays} 天前 ${b.sloMet ? '✅' : '❌'}（要求 ≤${b.sloMaxAgeDays} 天）`,
    );
  } else {
    lines.push(`- 备份 SLO：最新快照 ${b.snapshotId} 读不出清单 ❌`);
  }
  return lines.join('\n');
}

const HELP = `运营健康（轻量 SLI/SLO）
  node selection-engine/audit/ops-health.mjs [--window=30] [--dir=<heartbeat目录>] [--backup-dir=<备份目录>] [--strict] [--json]

SLI：最近 N 天的心跳成功率（out/heartbeat/<日期>.json：failed===false 算成功，缺文件算缺一天）与最新快照年龄。
SLO：心跳成功率 ≥${Math.round(HEARTBEAT_SLO * 100)}%、最新快照 ≤${BACKUP_MAX_AGE_DAYS} 天（两条都是自定线，改脚本常量）。
错误预算：允许失败 = floor(评估天数 × (1 - SLO))；失败和缺跑都算消耗。
--strict：任一 SLO 没达到就退出 1；不加只看报告、退出 0。`;

/** @param {string[]} argv @param {string} name */
function valueOf(argv, name) {
  const prefix = `--${name}=`;
  const hit = argv.find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

/** @param {string[]} argv */
export async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help')) {
    console.log(HELP);
    return 0;
  }
  const windowArg = valueOf(argv, 'window');
  const health = computeOperationalHealth({
    heartbeatDir: valueOf(argv, 'dir') ?? DEFAULT_HEARTBEAT_DIR,
    backupDir: valueOf(argv, 'backup-dir') ?? DEFAULT_BACKUP_DIR,
    windowDays: windowArg === null ? DEFAULT_OPS_WINDOW_DAYS : Number(windowArg),
  });
  if (argv.includes('--json')) console.log(JSON.stringify(health, null, 2));
  else console.log(renderOperationalHealth(health));
  if (!argv.includes('--strict')) return 0;
  const heartOk = health.heartbeat.status !== 'no-data' && health.heartbeat.sloMet;
  const backupOk = health.backup.status === 'observed' && health.backup.sloMet;
  return heartOk && backupOk ? 0 : 1;
}

runMainAsExitCode(import.meta.url, main, {formatError: (e) => String(e?.message ?? e)});
