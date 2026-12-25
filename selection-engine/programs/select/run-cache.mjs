// programs/select/run-cache.mjs — 单轮缓存目录（out/cache/.run-* / .fresh）的清理规则
//
// 选品默认每轮用独立缓存目录（不跨轮复用旧数，2026-12-08 用户定调）；这种目录用完就是一次性的，
// 不能一直堆在 out/cache 里越积越多（2026-12-18 看到 7.7 MB 的旧 .run-* 残留）。
//
// 这里只管一次性目录：
//   · 正常跑完 → removeRunCache 当场清掉本轮自己的目录；
//   · 进程被杀/异常退出 → 下次启动时 pruneStaleRunCaches 清掉超过 24 小时没动过的残留。
// 共享缓存（out/cache/ 下的 boards、markets、directions、fx、deep 等）和 out/local-cache/ 不归这里清：
// 蓝海还要用的汇率缓存、本机模型排序缓存，以及可显式 --cache 复用的取数缓存都留着。
import {existsSync, readdirSync, rmSync, statSync} from 'node:fs';
import {join, resolve, sep} from 'node:path';

export const STALE_RUN_CACHE_MS = 24 * 60 * 60 * 1000;

/** 是不是一次性缓存目录名：只有 .run-<时间戳> 和 .fresh */
export function isDisposableCacheName(name) {
  return typeof name === 'string' && (name.startsWith('.run-') || name === '.fresh');
}

/**
 * 启动时清掉超过 maxAgeMs 没动过的 .run-* / .fresh 残留；别的目录一律不碰。
 * @param {string} cacheParent 例如 out/cache
 * @param {{maxAgeMs?:number, now?:number, log?:(msg:string)=>void}} [opts]
 * @returns {string[]} 被清掉的目录名
 */
export function pruneStaleRunCaches(
  cacheParent,
  {maxAgeMs = STALE_RUN_CACHE_MS, now = Date.now(), log = () => {}} = {},
) {
  const removed = [];
  let entries;
  try {
    entries = readdirSync(cacheParent, {withFileTypes: true});
  } catch {
    return removed; // 还没有 out/cache 不算错
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !isDisposableCacheName(entry.name)) continue;
    const dir = join(cacheParent, entry.name);
    try {
      const st = statSync(dir);
      if (now - st.mtimeMs <= maxAgeMs) continue;
      rmSync(dir, {recursive: true, force: true});
      removed.push(entry.name);
    } catch {
      // 并发删除/权限问题不拦路；下次再清
    }
  }
  if (removed.length) {
    const hours = Math.round(maxAgeMs / 3600000);
    log(`缓存：清掉 ${removed.length} 个过期的单轮缓存目录（超过 ${hours} 小时没动过）：${removed.join('、')}`);
  }
  return removed;
}

/**
 * 本轮用哪种缓存目录（纯函数，方便离线测试）：
 *   · --fresh → .fresh（一次性，跑完清）
 *   · 显式 --cache=<目录> → 用户目录（跨轮复用，绝不删）
 *   · 默认 → .run-<时间戳>（一次性，跑完清；不读跨轮旧数）
 * @param {{fresh?:boolean, explicitCache?:unknown, now?:number}} [opts]
 */
export function runCacheChoice({fresh = false, explicitCache = undefined, now = Date.now()} = {}) {
  if (fresh) return {mode: 'fresh', cacheArg: 'out/cache/.fresh', ephemeral: true, pruneBefore: true};
  if (explicitCache !== undefined) {
    return {mode: 'explicit', cacheArg: String(explicitCache), ephemeral: false, pruneBefore: false};
  }
  return {mode: 'run', cacheArg: `out/cache/.run-${now}`, ephemeral: true, pruneBefore: true};
}

/**
 * 单轮跑完后清掉本轮自己的缓存目录；只认 cacheParent 下一层的 .run-* / .fresh。
 * @param {string} cacheDir
 * @param {string} cacheParent
 * @returns {boolean} 真删了返回 true
 */
export function removeRunCache(cacheDir, cacheParent) {
  if (!cacheDir || !cacheParent) return false;
  const absDir = resolve(cacheDir);
  const absParent = resolve(cacheParent);
  if (!absDir.startsWith(absParent + sep)) return false;
  const name = absDir.slice(absParent.length + 1);
  if (!isDisposableCacheName(name) || name.includes(sep)) return false;
  // 本轮没写缓存（目录根本不存在）就不算删过，避免日志空报“已清掉”
  if (!existsSync(absDir) || !statSync(absDir).isDirectory()) return false;
  rmSync(absDir, {recursive: true, force: true});
  return true;
}

/** 收尾统一入口：清本轮缓存；没删到不报、出错不拦路（下次启动 pruneStaleRunCaches 兜底） */
export function cleanupRunCache(cacheDir, cacheParent, {log = () => {}} = {}) {
  if (!cacheDir) return false;
  try {
    if (!removeRunCache(cacheDir, cacheParent)) return false;
    log('缓存：本轮临时缓存已清掉');
    return true;
  } catch {
    return false;
  }
}
