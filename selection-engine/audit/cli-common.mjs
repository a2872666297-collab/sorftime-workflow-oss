// audit/cli-common.mjs — 审计/运维脚本共用的命令行入口小件（仓库路径、参数解析、候选清单读取）
import path from 'node:path';
import fs from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';

/** 从脚本所在模块定位仓库根（audit/ 下两层上；其它目录需自行传正确层级） */
export function repoRootFrom(metaUrl) {
  return path.resolve(fileURLToPath(new URL('.', metaUrl)), '..', '..');
}

/** 仓库相对路径 → file:// URL（动态 import 用） */
export function repoModuleUrl(repoRoot, rel) {
  return pathToFileURL(path.join(repoRoot, rel)).href;
}

/** --k=v / --flag → 对象（沿用审计脚本的扁平口径：无等号记为 true） */
export function parseCliArgs(argv = process.argv.slice(2)) {
  return Object.fromEntries(
    argv.map((a) => {
      const i = a.indexOf('=');
      return i < 0 ? [a.replace(/^--/, ''), true] : [a.slice(2, i), a.slice(i + 1)];
    }),
  );
}

/** 取 --name=value 的值；找不到返回 dflt */
export function flagValue(name, dflt = null, argv = process.argv.slice(2)) {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : dflt;
}

/** 解析 JSONL 文本：空行跳过，坏行跳过，返回解析后的数组 */
export function parseJsonlText(text) {
  return String(text ?? '')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

/** 清单脚本统一入口：缺 --picks 打用法退出，读不到清单同样退出；读成功回绝对路径与清单对象 */
export function requirePicksCli(readDossier, repoRoot, picksFile, usage, missingNote = '') {
  if (!picksFile) {
    console.log(usage);
    process.exit(1);
  }
  const picksAbs = path.resolve(repoRoot, picksFile);
  const picks = readDossier(picksAbs);
  if (!picks) {
    console.log(`读不到清单：${picksFile}${missingNote}`);
    process.exit(1);
  }
  return {picksAbs, picks};
}

/** 蓝海运行目录列表：显式 --run 优先；否则 out/blueocean 下带 candidates.jsonl 的目录，新到旧 */
export function listBlueoceanRuns(repoRoot, runArg = null) {
  if (runArg) return [String(runArg)];
  const base = path.join(repoRoot, 'out/blueocean');
  return fs
    .readdirSync(base)
    .map((d) => path.join(base, d))
    .filter((d) => fs.existsSync(path.join(d, 'candidates.jsonl')))
    .sort()
    .reverse();
}
