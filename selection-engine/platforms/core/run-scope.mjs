// run-scope.mjs — 当前进程的 run 标识（2026-12-14 加）
//
// 只做一件事：让"这次调用属于哪一轮"在没有网络、没有异步的情况下拿得到。
// 原始留痕按 run 切文件时用它给文件命名（见 audit/raw-log-store.mjs）。
// 单独成文件是为了不绕成环：budget.mjs → mcp.mjs → raw-log-store.mjs → run-scope.mjs，
// 谁都不回头 import 谁。
//
// 没人显式设过（比如某个脚本没走 startRun）时，给一个进程级的 boot 标识：
// 同一个进程里的所有写入落同一个文件，换个进程就换文件——正好是"按 run 切分"要的效果。
import {randomBytes} from 'node:crypto';

let current = null;

function bootId() {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:.TZ]/g, '')
    .slice(0, 14);
  return `boot_${stamp}_${randomBytes(3).toString('hex')}`;
}

/** 记下当前 run（budget.startRun 里调）；传空则清掉，下次调用重新生成 boot 标识 */
export function setCurrentRunId(id) {
  current = id ? String(id) : null;
  return current;
}

/** 当前 run 标识；没有就现生成一个并记住 */
export function currentRunId() {
  if (!current) current = bootId();
  return current;
}

/** 只给测试用：清掉记住的标识 */
export function resetCurrentRunId() {
  current = null;
}
