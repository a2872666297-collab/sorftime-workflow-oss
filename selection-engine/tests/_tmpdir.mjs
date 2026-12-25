// _tmpdir.mjs — 测试专用的临时目录：进程正常退出时自己删掉（不是测试文件，node --test 不会跑它）。
//
// 为什么要有它（2026-12-08）：测试每起一个进程，就在系统临时目录里留一个文件夹，从来没人删。
// 攒了四万多个才被发现——占地方是小事；更要紧的是万一测试漏出真实调用，原始回包落在临时目录里，不翻就找不到。
// 现在：跑成功（退出码 0）的当场清；跑失败的留着，方便照着目录查。
// 这里只管临时目录，不碰任何环境变量——不想被离线环境影响的测试也可以放心用（离线隔离在 _offline.mjs）。
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

/** @type {Set<string>} 本进程建的临时目录，退出时一起清 */
const tempDirs = new Set();
let cleanupHookInstalled = false;

function installCleanupHook() {
  if (cleanupHookInstalled) return;
  cleanupHookInstalled = true;
  process.on('exit', (code) => {
    if (code !== 0) return;
    for (const dir of tempDirs) {
      try {
        // Windows 上别的测试进程可能刚松开句柄：多试几次、间隔拉长一点（实测偶有空目录删不掉留下来）
        rmSync(dir, {recursive: true, force: true, maxRetries: 10, retryDelay: 100});
      } catch {
        // 删不掉（文件被别的进程占着）就留着，不影响测试结果
      }
    }
  });
}

/**
 * 建一个临时目录，并在本进程以退出码 0 结束时删掉它。
 * @param {string} prefix 目录名前缀（至少 3 个字符，方便在临时目录里认出来）
 * @returns {string} 新建的临时目录
 */
export function tempDir(prefix = 'sorftime-t-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.add(dir);
  installCleanupHook();
  return dir;
}
