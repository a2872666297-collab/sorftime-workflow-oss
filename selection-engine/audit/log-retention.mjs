// @ts-check
// audit/log-retention.mjs — trace 日志保留：默认留最近 90 天的事件流。
//
// 只有 out/audit/traces/*.jsonl 按时间清理；调用台账、原始留痕、告警台账是审计/计费/证据，
// 长期保留并进备份，不在这里删。默认只出计划，--run 才真删。
import {existsSync, readdirSync, statSync, unlinkSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isMainModule} from '../platforms/core/is-main.mjs';

const repoRoot = join(fileURLToPath(new URL('../..', import.meta.url)));
export const DEFAULT_TRACE_DIR = join(repoRoot, 'out', 'audit', 'traces');
export const DEFAULT_TRACE_RETENTION_DAYS = 90;

/**
 * @param {{traceDir?:string, days?:number, now?:Date}} [opts]
 */
export function planTraceRetention({
  traceDir = DEFAULT_TRACE_DIR,
  days = DEFAULT_TRACE_RETENTION_DAYS,
  now = new Date(),
} = {}) {
  if (!Number.isInteger(days) || days < 1) throw new Error(`trace 保留天数必须是 ≥1 的整数，收到：${days}`);
  const cutoff = now.getTime() - days * 86400000;
  /** @type {Array<{name:string, bytes:number, mtimeMs:number, old:boolean}>} */
  let files = [];
  if (existsSync(traceDir)) {
    files = readdirSync(traceDir, {withFileTypes: true})
      .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
      .map((entry) => {
        const file = join(traceDir, entry.name);
        const st = statSync(file);
        return {name: entry.name, bytes: st.size, mtimeMs: st.mtimeMs, old: st.mtimeMs < cutoff};
      })
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
  }
  const oldFiles = files.filter((f) => f.old);
  return {
    traceDir: resolve(traceDir),
    days,
    cutoff: new Date(cutoff).toISOString(),
    total: files.length,
    keep: files.length - oldFiles.length,
    oldFiles: oldFiles.map((f) => f.name),
    bytes: files.reduce((sum, f) => sum + f.bytes, 0),
    oldBytes: oldFiles.reduce((sum, f) => sum + f.bytes, 0),
  };
}

/**
 * @param {{traceDir?:string, days?:number, now?:Date, run?:boolean}} [opts]
 */
export function pruneTraceRetention({
  traceDir = DEFAULT_TRACE_DIR,
  days = DEFAULT_TRACE_RETENTION_DAYS,
  now = new Date(),
  run = false,
} = {}) {
  const plan = planTraceRetention({traceDir, days, now});
  const removed = [];
  if (run) {
    for (const name of plan.oldFiles) {
      unlinkSync(join(plan.traceDir, name));
      removed.push(name);
    }
  }
  return {...plan, removed};
}

const HELP = `trace 日志保留
  node selection-engine/audit/log-retention.mjs [--days=90] [--dir=<traces目录>]  # 只看计划
  node selection-engine/audit/log-retention.mjs --run [--days=90] [--dir=<traces目录>]  # 真删

只清 out/audit/traces/*.jsonl 里超过保留天数的文件；调用台账、原始留痕、告警台账长期保留。`;

/** @param {string[]} argv @param {string} name */
function valueOf(argv, name) {
  const hit = argv.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

/** @param {string[]} argv */
export function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help')) {
    console.log(HELP);
    return 0;
  }
  const daysArg = valueOf(argv, 'days');
  const plan = pruneTraceRetention({
    traceDir: valueOf(argv, 'dir') ?? DEFAULT_TRACE_DIR,
    days: daysArg === null ? DEFAULT_TRACE_RETENTION_DAYS : Number(daysArg),
    run: argv.includes('--run'),
  });
  console.log(
    `trace 保留 ${plan.days} 天：共 ${plan.total} 个 / ${plan.bytes} 字节；本次${argv.includes('--run') ? `删除 ${plan.removed.length}` : `将删除 ${plan.oldFiles.length}`} 个 / ${plan.oldBytes} 字节，保留 ${plan.keep} 个（截止 ${plan.cutoff}）`,
  );
  return 0;
}

const isMain = isMainModule(import.meta.url);
if (isMain) {
  try {
    process.exitCode = main();
  } catch (e) {
    console.error(String(e?.message ?? e));
    process.exitCode = 1;
  }
}
