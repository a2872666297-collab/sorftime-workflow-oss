// @ts-check
// scripts/hooks/pre-commit.mjs — 提交前检查，由 scripts/git-hooks/pre-commit 调用。
// 顺序：密钥扫描（本次暂存内容，阻断）→ ESLint（只查暂存的代码文件）→ Prettier（只查暂存的代码文件）。
// 2026-12-18 审计 F-012：自动提交 series 数据快照时不再跑全库 ESLint/Prettier（原始 .jsonl 会让全库 Prettier 拦截）；
// 只有 series/<平台>/data/{raw,snapshots}/ 的纯数据提交只保留密钥扫描；提交里带代码文件时照旧对暂存代码文件做 ESLint/Prettier。
// 任何一步不过就退出非 0，提交被拦下。
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runSecretScan} from '../security/secret-scan.mjs';

const scriptRepoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const SERIES_DATA_RE = /^series\/[^/]+\/data\/(?:raw|snapshots)\//;
const CODE_FILE_RE = /\.(?:[cm]?js|jsx|tsx?|mts|cts)$/i;

/** 当前 git 仓库根：优先取当前工作目录所属仓库（测试/临时仓库也能跑），拿不到再用脚本所在仓库。 */
export function gitRoot(cwd = process.cwd()) {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], {cwd, encoding: 'utf8'});
  const top = String(r.stdout ?? '').trim();
  return r.status === 0 && top ? top : scriptRepoRoot;
}

/** series 当天的原始留痕/快照数据（不是代码，不交给 ESLint/Prettier） */
export function isSeriesDataPath(file) {
  return SERIES_DATA_RE.test(String(file).replace(/\\/g, '/'));
}

/** 暂存的代码文件（排除 series 数据路径） */
export function isCodePath(file) {
  const posix = String(file).replace(/\\/g, '/');
  return CODE_FILE_RE.test(posix) && !isSeriesDataPath(posix);
}

/** 暂存区里本次要提交的文件（posix 相对路径；含删除，调用方检查文件是否存在） */
export function listStagedFiles(root) {
  const r = spawnSync('git', ['-C', root, '-c', 'core.quotepath=false', 'diff', '--cached', '--name-only'], {
    encoding: 'utf8',
  });
  if (r.status !== 0) return null;
  return String(r.stdout ?? '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => s.replace(/\\/g, '/'));
}

/**
 * 根据暂存文件决定要跑哪些检查：
 *   · 只有 series 数据快照 → data-only：只保留密钥扫描；
 *   · 其它提交 → 只对暂存的代码文件跑 ESLint / Prettier，不再跑全库；
 *   · 拿不到暂存清单（手工直接跑、不在 git 仓库里）→ 回退全库检查。
 */
export function planPreCommit(stagedFiles) {
  if (!Array.isArray(stagedFiles)) {
    return {kind: 'fallback', lintFiles: null, prettierFiles: null, note: '拿不到暂存文件清单，回退全库检查'};
  }
  const nonData = stagedFiles.filter((f) => !isSeriesDataPath(f));
  if (stagedFiles.length > 0 && nonData.length === 0) {
    return {
      kind: 'data-only',
      lintFiles: [],
      prettierFiles: [],
      note: `本次只暂存了 ${stagedFiles.length} 个 series 数据文件：只保留密钥扫描，不跑代码检查`,
    };
  }
  const codeFiles = stagedFiles.filter(isCodePath);
  return {
    kind: codeFiles.length ? 'scoped' : 'no-code',
    lintFiles: codeFiles,
    prettierFiles: codeFiles,
    note: codeFiles.length
      ? `本次只对 ${codeFiles.length} 个暂存代码文件跑代码检查（不再跑全库，避免无关/生成文件拦住）`
      : '本次暂存里没有代码文件：只保留密钥扫描',
  };
}

/** 找本地装的工具入口（node_modules 缺、也就是没跑 npm ci 时返回 null）。 */
function resolveTool(pkg, binRel) {
  try {
    return join(dirname(require.resolve(`${pkg}/package.json`)), binRel);
  } catch {
    return null;
  }
}

function runNodeTool(root, pkg, binRel, args) {
  const entry = resolveTool(pkg, binRel);
  if (!entry) {
    console.error(`没找到 ${pkg}，先在仓库根目录跑 npm ci 再提交。`);
    return false;
  }
  const res = spawnSync(process.execPath, [entry, ...args], {cwd: root, stdio: 'inherit'});
  return res.status === 0;
}

/** 计划 + 执行提交前检查（返回 {plan, failed}；stdout/stderr 照常打印） */
export function runPreCommit({root = gitRoot(), stagedFiles = listStagedFiles(root), secretScan = runSecretScan} = {}) {
  const plan = planPreCommit(stagedFiles);
  if (plan.note) console.log(`\n== 提交前检查计划：${plan.note}`);
  // 临时仓库/嵌套仓库里没有自己的配置时，复用脚本所在仓库的 ESLint/Prettier 配置；真实仓库不加额外参数
  const eslintConfig = existsSync(join(root, 'eslint.config.mjs'))
    ? []
    : existsSync(join(scriptRepoRoot, 'eslint.config.mjs'))
      ? ['--config', join(scriptRepoRoot, 'eslint.config.mjs')]
      : [];
  const prettierConfig = existsSync(join(root, '.prettierrc.json'))
    ? []
    : existsSync(join(scriptRepoRoot, '.prettierrc.json'))
      ? ['--config', join(scriptRepoRoot, '.prettierrc.json')]
      : [];
  /** @type {{name: string, run: () => boolean}[]} */
  const steps = [{name: '密钥扫描（gitleaks，本次暂存内容）', run: () => secretScan({mode: 'staged', cwd: root}).ok}];
  if (plan.kind === 'fallback') {
    steps.push({
      name: 'ESLint（全库）',
      run: () => runNodeTool(root, 'eslint', 'bin/eslint.js', [...eslintConfig, '.']),
    });
    steps.push({
      name: 'Prettier（全库）',
      run: () => runNodeTool(root, 'prettier', 'bin/prettier.cjs', [...prettierConfig, '--check', '.']),
    });
  } else {
    const lintFiles = (plan.lintFiles ?? []).filter((f) => existsSync(join(root, ...f.split('/'))));
    const prettierFiles = (plan.prettierFiles ?? []).filter((f) => existsSync(join(root, ...f.split('/'))));
    if (lintFiles.length)
      steps.push({
        name: `ESLint（暂存代码 ${lintFiles.length} 个文件）`,
        run: () => runNodeTool(root, 'eslint', 'bin/eslint.js', [...eslintConfig, ...lintFiles]),
      });
    if (prettierFiles.length)
      steps.push({
        name: `Prettier（暂存代码 ${prettierFiles.length} 个文件）`,
        run: () => runNodeTool(root, 'prettier', 'bin/prettier.cjs', [...prettierConfig, '--check', ...prettierFiles]),
      });
  }
  let failed = 0;
  for (const step of steps) {
    console.log(`\n== 提交前检查：${step.name}`);
    let ok = false;
    try {
      ok = step.run();
    } catch (err) {
      console.error(String(err?.stack ?? err));
    }
    if (!ok) {
      failed++;
      console.error(`✗ ${step.name} 未通过`);
    } else {
      console.log(`✓ ${step.name} 通过`);
    }
  }
  return {plan, failed};
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]).toLowerCase() === resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) {
  const {failed} = runPreCommit();
  if (failed) {
    console.error(`\n提交被拦下：${failed} 项检查未通过。修好再提交。`);
    process.exit(1);
  }
  console.log('\n提交前检查全部通过。');
}
