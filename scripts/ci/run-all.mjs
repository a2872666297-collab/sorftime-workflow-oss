// @ts-check
// scripts/ci/run-all.mjs — 在本地把云端检查（.github/workflows/ci.yml）从头到尾跑一遍。
// 步骤和 ci.yml 里各 job 用的 npm 脚本一一对应：改了 ci.yml 记得同步这里。
// gitleaks：PATH 里要有 gitleaks，或用环境变量 GITLEAKS_BIN 指到可执行文件。
// npm audit：镜像站没实现 audit 接口时，用 NPM_AUDIT_REGISTRY=https://registry.npmjs.org 指定官方源。
import {spawnSync} from 'node:child_process';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const STEPS = [
  {script: 'lint', what: 'ESLint 全库（0 错才过）'},
  {script: 'format:check', what: 'Prettier 全库（0 差异才过）'},
  {script: 'typecheck', what: '核心模块类型检查'},
  {script: 'arch:check', what: '架构依赖约束（dependency-cruiser）'},
  {script: 'lint:security', what: '静态安全分析（高危阻断）'},
  {script: 'secrets:history', what: '密钥扫描（整仓库 + 全部历史，阻断）'},
  {script: 'audit:deps', what: '依赖漏洞扫描（高危 / 严重级阻断）'},
  {script: 'test', what: '单元测试 + 覆盖率阈值'},
  {script: 'gate:fast', what: '发布闸门快速档'},
];

const env = {...process.env};
if (env.NPM_AUDIT_REGISTRY) env.npm_config_registry = env.NPM_AUDIT_REGISTRY;

const results = [];
for (const step of STEPS) {
  console.log(`\n================ npm run ${step.script} — ${step.what} ================`);
  const t0 = Date.now();
  // Windows 上直接 spawn .cmd 会被 Node 拒绝（EINVAL），必须走 shell；脚本名是下面写死的固定值。
  const res = spawnSync(npmCmd, ['run', '--silent', step.script], {
    cwd: repoRoot,
    stdio: 'inherit',
    env,
    shell: process.platform === 'win32',
  });
  const ok = res.status === 0;
  results.push({...step, ok, seconds: Math.round((Date.now() - t0) / 100) / 10});
  console.log(ok ? `---- ${step.script} 通过` : `---- ${step.script} 失败（exit=${res.status}）`);
}

console.log('\n================ 汇总 ================');
for (const r of results) console.log(`${r.ok ? '通过' : '失败'}  ${r.script.padEnd(16)} ${r.what}（${r.seconds}s）`);
const failed = results.filter((r) => !r.ok);
if (failed.length) {
  console.log(`\n${failed.length} 步未通过：${failed.map((r) => r.script).join('、')}`);
  process.exit(1);
}
console.log('\n云端检查全绿。');
