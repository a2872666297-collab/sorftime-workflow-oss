// @ts-check
// 在 Stryker sandbox 里补一个到仓库根 node_modules 的 junction。
// 为什么：Stryker 的 symlinkNodeModules 会递归遍历整个 process.cwd() 找 node_modules，
// 并发 shard 删除自己临时目录时会 ENOENT；关掉它后由本脚本只建根依赖即可。
import {existsSync, symlinkSync} from 'node:fs';
import {join, resolve} from 'node:path';

const repoRoot = process.env.SORFTIME_REPO_ROOT ?? process.cwd();
const target = resolve(process.argv[2] ?? join(repoRoot, 'node_modules'));
if (!existsSync(target)) throw new Error(`找不到 node_modules：${target}`);
if (!existsSync('node_modules')) {
  symlinkSync(resolve(target), 'node_modules', 'junction');
}
