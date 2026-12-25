// @ts-check
// scripts/ci/run-tests.mjs — 统一的测试入口：全量离线测试 + Node 内置覆盖率阈值。
// 覆盖率阈值和测试数量底线统一放在根目录 quality-baseline.json，测试入口和发布闸门共用。
import {readFileSync, readdirSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const baseline = JSON.parse(readFileSync(join(repoRoot, 'quality-baseline.json'), 'utf8'));
const coverage = baseline.coveragePercent ?? {};
const thresholds = {
  lines: Number(coverage.lines),
  branches: Number(coverage.branches),
  functions: Number(coverage.functions),
};
for (const [name, value] of Object.entries(thresholds)) {
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    throw new Error(`quality-baseline.json 的 coveragePercent.${name} 必须是 0–100 的数字，收到：${value}`);
  }
}

const testDir = join(repoRoot, 'selection-engine', 'tests');
const testFiles = readdirSync(testDir)
  .filter((name) => name.endsWith('.test.mjs'))
  .sort()
  .map((name) => join(testDir, name));
if (!testFiles.length) throw new Error('selection-engine/tests 下没有测试文件');

// 2026-12-23 覆盖率抖动根因修复（阈值与统计目录口径不变，仍是 selection-engine + scripts，不降阈值）：
// 1) 测试子进程会被 node --test 写入 NODE_V8_COVERAGE，孙进程（如临时镜像 f009-mirror-* 里跑的 audit 脚本、
//    或嵌套 node --test）继承后会把自己的覆盖率 JSON 写进外层覆盖率目录；外层汇总时镜像目录删没删是竞态，
//    导致同一份代码覆盖率在 92.77 与 85.08 之间漂移（Temp 镜像文件被当成额外被测文件计入）。
// 2) 因此用锚定本仓库根目录的 --test-coverage-include，只统计本仓库 selection-engine/ 与 scripts/ 下的 .mjs：
//    Temp 镜像副本与仓库外注入的 shim（如宿主 node-language-shim.cjs）一律不计入，与目录删没删无关。
// 3) 同时清掉外层继承的 NODE_V8_COVERAGE / NODE_TEST_CONTEXT，让本次 node --test 用独立干净的覆盖率目录。
const repoRootPosix = repoRoot.replace(/\\/g, '/');
const childEnv = {...process.env};
delete childEnv.NODE_V8_COVERAGE;
delete childEnv.NODE_TEST_CONTEXT;

const result = spawnSync(
  process.execPath,
  [
    '--test',
    '--experimental-test-coverage',
    `--test-coverage-include=${repoRootPosix}/selection-engine/**/*.mjs`,
    `--test-coverage-include=${repoRootPosix}/scripts/**/*.mjs`,
    `--test-coverage-lines=${thresholds.lines}`,
    `--test-coverage-branches=${thresholds.branches}`,
    `--test-coverage-functions=${thresholds.functions}`,
    ...testFiles,
  ],
  {cwd: repoRoot, stdio: 'inherit', env: childEnv},
);
process.exit(result.status ?? 1);
