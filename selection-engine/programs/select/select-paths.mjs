// programs/select/select-paths.mjs — 选品输出目录顺延
import {existsSync} from 'node:fs';
import {resolve as resolvePath} from 'node:path';

// 导出给统一入口 run.mjs 调；直接运行时 argv 就是 process.argv.slice(2)
/**
 * 默认输出目录里已经有 select.json 就顺延到下一个编号（select-<预设>-2、-3 …），每一轮的结果都留着。
 * 2026-12-08：默认目录是"当天 + 打法"，同一天再跑一轮就把上一轮的结果盖了。并清单是从磁盘上各轮的输出重并的，
 * 被盖掉那轮出的线索跟着从清单里掉（当天四条沃尔玛层板线索就这么掉的，记分牌里还登记着、清单里没了）。
 * 只提醒不管用，所以改成默认不盖；要盖的人显式给 --out。
 * @param {string} dir 默认输出目录（绝对路径）
 * @returns {string} 该写的目录（绝对路径）
 */
export function nextFreeOutDir(dir) {
  if (!existsSync(resolvePath(dir, 'select.json'))) return dir;
  for (let n = 2; n < 1000; n += 1) {
    const cand = `${dir}-${n}`;
    if (!existsSync(resolvePath(cand, 'select.json'))) return cand;
  }
  return dir;
}
