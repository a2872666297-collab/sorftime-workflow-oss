// @ts-check
// scripts/evals/model-goldens.mjs — 三套模型金标的一键入口（只走本机本地模型 llama-server，0 Sorftime 积分）。
//
// 托管 CI 没有用户的本地模型服务，因此这个入口不接 gate/CI；本地或发布前人工跑。
// 模型/服务不可用时退出码 2，套件失败退出码 1，全部通过才 0；结果写 out/audit/model-goldens/。
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {LOCAL_MODEL, localAvailable} from '../../selection-engine/platforms/core/local.mjs';
import {runMainAsExitCode} from '../../selection-engine/platforms/core/entry-runner.mjs';

const repoRoot = join(fileURLToPath(new URL('../..', import.meta.url)));

export const SUITES = Object.freeze([
  {
    id: 'rival-word',
    label: '搜词对口（rival-word）',
    script: 'selection-engine/audit/rival-word-eval.mjs',
  },
  {
    id: 'same-goods',
    label: '同种货判定（same-goods）',
    script: 'selection-engine/audit/same-goods-eval.mjs',
  },
  {
    id: 'seller-lens',
    label: '中国卖家常识闸（seller-lens）',
    script: 'selection-engine/audit/seller-lens-eval.mjs',
  },
]);

const HELP = `三套模型金标一键自评（只走本机 llama-server 本地模型，0 Sorftime 积分）
  npm run eval:models
  npm run eval:models -- --check              # 只看本地模型服务/模型在不在，不跑题
  npm run eval:models -- --suite=same-goods   # 只跑一套（逗号可列多套）

套件：rival-word（搜词对口） / same-goods（同种货判定） / seller-lens（中国卖家常识闸）。
默认阈值在各评估脚本里（如 same-goods 门槛 ≥80% 召回、≤10% 误并）；全部套件通过才退出 0。
退出码：0 全过；1 有套件不通过；2 本机模型不可用（没有假装通过）。
结果：out/audit/model-goldens/model-goldens-<时间>.json 与 latest.json。
这个入口不进 gate/CI：托管 runner 没有用户的本地模型服务，也不该把本地推理变成云端成本。`;

/** @param {string[]} argv */
export function selectSuites(argv) {
  const flag = argv.find((arg) => arg.startsWith('--suite='));
  if (!flag) return [...SUITES];
  const ids = flag
    .slice('--suite='.length)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!ids.length) throw new Error('--suite= 后面至少要写一个套件 id');
  const known = new Set(SUITES.map((s) => s.id));
  for (const id of ids) if (!known.has(id)) throw new Error(`不认识的模型金标套件：${id}`);
  return SUITES.filter((s) => ids.includes(s.id));
}

/**
 * 入口函数；测试不调用它（需要真本地模型服务），只测纯的 selectSuites。
 * @param {string[]} argv
 */
export async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(HELP);
    return 0;
  }
  for (const arg of argv) {
    if (arg !== '--check' && !arg.startsWith('--suite=')) throw new Error(`不认识的参数：${arg}`);
  }
  const suites = selectSuites(argv);
  for (const suite of suites) {
    if (!existsSync(join(repoRoot, suite.script))) throw new Error(`缺评估脚本：${suite.script}`);
  }
  if (process.env.SORFTIME_OFFLINE === '1' || process.env.SORFTIME_LOCAL_DISABLED === '1') {
    console.error('模型金标未运行：当前是离线环境，不能调用本机本地模型服务。');
    return 2;
  }
  const status = await localAvailable({refetch: true});
  if (!status.available || !status.modelInstalled) {
    console.error(
      `模型金标未运行：${status.reason ?? (status.available ? `本地模型服务里没有 ${LOCAL_MODEL}` : '本地模型服务不可用')}`,
    );
    console.error(`需要本机 llama-server 和模型 ${LOCAL_MODEL}（默认 http://127.0.0.1:8081）；没有假装通过。`);
    return 2;
  }
  console.log(`本地模型可用：${status.model}（${status.endpoint}）`);
  if (argv.includes('--check')) return 0;

  const startedAt = new Date();
  /** @type {Array<{id:string,label:string,exitCode:number|null,seconds:number,stdout:string,stderr:string,error:string|null}>} */
  const results = [];
  for (const suite of suites) {
    console.log(`\n===== ${suite.label} =====`);
    const t0 = Date.now();
    const res = spawnSync(process.execPath, [join(repoRoot, suite.script)], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: process.env,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);
    if (res.error) console.error(`启动失败：${res.error.message}`);
    const item = {
      id: suite.id,
      label: suite.label,
      exitCode: res.status,
      seconds: Math.round((Date.now() - t0) / 100) / 10,
      stdout: res.stdout ?? '',
      stderr: res.stderr ?? '',
      error: res.error ? res.error.message : null,
    };
    results.push(item);
    console.log(`${suite.id}：${item.exitCode === 0 ? '通过' : `未通过（exit=${item.exitCode}）`}，${item.seconds}s`);
  }
  const finishedAt = new Date();
  const passed = results.length > 0 && results.every((r) => r.exitCode === 0 && !r.error);
  console.log('\n===== 模型金标汇总 =====');
  for (const r of results) console.log(`${r.exitCode === 0 ? '通过' : '失败'}  ${r.id}  ${r.seconds}s`);
  console.log(passed ? '三套模型金标全部通过。' : '有模型金标未通过，详见上方输出。');

  const report = {
    kind: 'model-goldens',
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationSeconds: Math.round((finishedAt.getTime() - startedAt.getTime()) / 100) / 10,
    model: status.model,
    endpoint: status.endpoint,
    passed,
    results,
  };
  const reportDir = join(repoRoot, 'out', 'audit', 'model-goldens');
  mkdirSync(reportDir, {recursive: true});
  const stamp = startedAt.toISOString().replace(/[:.]/g, '-');
  const reportFile = join(reportDir, `model-goldens-${stamp}.json`);
  writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(reportDir, 'latest.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`报告：${relative(repoRoot, reportFile)}`);
  return passed ? 0 : 1;
}

runMainAsExitCode(import.meta.url, main);
