// @ts-check
// audit/series-commit.mjs — 心跳收口：把当天已经采好的 series 快照提交进 git。
//
// 只处理 series/<平台>/data/{raw,snapshots}/<day>/；
// 只暂存这些天目录，绝不 git add -A，绝不把用户已暂存的其他改动卷进自动提交；
// 当天目录被 .gitignore 挡住时直接报错，不能用 -f 绕过。
import {existsSync, readdirSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

export const SERIES_DATA_KINDS = Object.freeze(['raw', 'snapshots']);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * @param {string} root
 * @param {string[]} args
 * @param {{allowCodes?: number[]}} [options]
 */
function git(root, args, {allowCodes = [0]} = {}) {
  const r = spawnSync('git', ['-C', root, ...args], {encoding: 'utf8', maxBuffer: 16 * 1024 * 1024});
  if (r.error) throw new Error(`git 启动失败：${r.error.message}`);
  if (!allowCodes.includes(Number(r.status))) {
    // 2026-12-18 审计 F-012：不再截到 500 字符——pre-commit 被拦下的完整输出由心跳写到独立错误日志
    const raw = `${r.stderr ?? ''}\n${r.stdout ?? ''}`.trim();
    const detail = raw || `exit ${r.status}`;
    const err = new Error(`git ${args[0] ?? ''} 失败（exit ${r.status}）：${detail}`);
    // @ts-ignore 附带原始输出，方便调用方/测试需要时单独取用
    err.gitOutput = detail;
    throw err;
  }
  return String(r.stdout ?? '');
}

/**
 * 找到当天的 series 数据目录（存在的目录才返回）。
 * @param {string} root
 * @param {string} day
 */
export function listSeriesDayPaths(root, day) {
  if (!DAY_RE.test(day)) throw new Error(`series-commit：day 必须是 yyyy-MM-dd，收到：${day}`);
  const seriesDir = join(root, 'series');
  if (!existsSync(seriesDir)) return [];
  /** @type {string[]} */
  const paths = [];
  for (const ent of readdirSync(seriesDir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (!ent.isDirectory()) continue;
    for (const kind of SERIES_DATA_KINDS) {
      const rel = `series/${ent.name}/data/${kind}/${day}`;
      const abs = join(root, ...rel.split('/'));
      if (existsSync(abs) && statSync(abs).isDirectory()) paths.push(rel);
    }
  }
  return paths;
}

/**
 * 查明日有哪些未提交内容、有没有被忽略或被别人的暂存区挡住。
 * @param {string} root
 * @param {{day: string}} options
 */
export function planSeriesAutoCommit(root, {day}) {
  const paths = listSeriesDayPaths(root, day);
  if (!paths.length) {
    return {root, day, paths: [], pending: [], ignored: [], stagedOutside: [], staged: []};
  }
  const inside = (/** @type {string} */ path) => paths.some((dir) => path === dir || path.startsWith(`${dir}/`));
  const status = git(root, [
    '-c',
    'core.quotepath=false',
    'status',
    '--porcelain=v1',
    '--ignored=matching',
    '--untracked-files=all',
    '--',
    ...paths,
  ]);
  /** @type {{status:string,path:string}[]} */
  const pending = [];
  /** @type {string[]} */
  const ignored = [];
  for (const line of status.split(/\r?\n/).filter(Boolean)) {
    const code = line.slice(0, 2);
    const path = line.slice(3);
    if (code === '!!') ignored.push(path);
    else pending.push({status: code, path});
  }
  const staged = git(root, ['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only'])
    .split(/\r?\n/)
    .filter(Boolean);
  return {
    root,
    day,
    paths,
    pending,
    ignored,
    staged,
    stagedOutside: staged.filter((path) => !inside(path)),
  };
}

/**
 * 有未提交的当日 series 快照就自动提交；没有就 noop。
 * 有已被暂存但不在当日目录里的文件时拒绝提交，避免把别的改动带进来。
 * @param {string} root
 * @param {{day: string, message?: string}} options
 */
export function commitSeriesSnapshots(root, {day, message}) {
  if (!DAY_RE.test(day)) throw new Error(`series-commit：day 必须是 yyyy-MM-dd，收到：${day}`);
  const plan = planSeriesAutoCommit(root, {day});
  if (!plan.paths.length) return {status: 'noop', reason: '当天还没有 series 快照目录', files: []};
  if (plan.ignored.length) {
    throw new Error(
      `当日 series 快照被 .gitignore 挡住（${plan.ignored.length} 个文件，如 ${plan.ignored[0]}）；不会用 -f 硬加，请先改忽略规则`,
    );
  }
  if (!plan.pending.length) return {status: 'noop', reason: '没有未提交的当日 series 快照', files: []};
  if (plan.stagedOutside.length) {
    throw new Error(
      `git 暂存区里有 ${plan.stagedOutside.length} 个与当日 series 无关的文件（如 ${plan.stagedOutside[0]}）；拒绝自动提交以免混入，先处理暂存区`,
    );
  }

  git(root, ['add', '-A', '--', ...plan.paths]);
  const stagedNow = git(root, ['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only'])
    .split(/\r?\n/)
    .filter(Boolean);
  const stray = stagedNow.filter((path) => !plan.paths.some((dir) => path === dir || path.startsWith(`${dir}/`)));
  if (stray.length) throw new Error(`暂存当日 series 后出现了无关文件（如 ${stray[0]}），拒绝自动提交`);
  if (!stagedNow.length) return {status: 'noop', reason: '没有可提交的改动', files: []};

  const commitMessage = message ?? `data: ${day} 各平台原始留痕与快照`;
  git(root, ['commit', '-m', commitMessage]);
  const commit = git(root, ['rev-parse', '--short', 'HEAD']).trim();
  return {
    status: 'committed',
    commit,
    message: commitMessage,
    files: stagedNow,
    day,
  };
}
