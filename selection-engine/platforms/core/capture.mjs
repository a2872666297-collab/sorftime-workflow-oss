// capture.mjs — 真实调用抓夹具，抓到的原始响应既可离线开发也可当回归基线
//
// 夹具放在"用它的适配器旁边"，不是集中堆在 core/：
//   按名字前缀自动决定目录，walmart.xxx → platforms/walmart/fixtures/walmart.xxx.json
//   认不出前缀才落到 core/fixtures/。
// 这样每个平台自包含，删一个平台不会留下一堆孤儿夹具。
//
// 用法:
//   node selection-engine/platforms/core/capture.mjs <平台>.<工具>.<标签> <tool> @args.json
//   node selection-engine/platforms/core/capture.mjs <平台>.<工具>.<标签> <tool> '<json-args>'
import {writeFileSync, mkdirSync, existsSync, readFileSync, readdirSync} from 'node:fs';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
// 2026-11-27：不再直连 mcp.mjs 的 callTool（裸调会绕过额度台账，铁律 7 禁止）。
// 抓夹具也是真调接口真花额度，统一走 budget.mjs 的 guardedCall。
import {startRun} from './budget.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const coreFixtureDir = join(here, 'fixtures');

/** 前缀 → 目录。patent/reddit/quora 没有独立平台目录，分别归到合规与社媒适配器。 */
const DIRS = {
  amazon: () => join(here, '..', 'amazon', 'fixtures'),
  walmart: () => join(here, '..', 'walmart', 'fixtures'),
  shopee: () => join(here, '..', 'shopee', 'fixtures'),
  temu: () => join(here, '..', 'temu', 'fixtures'),
  tiktok: () => join(here, '..', 'tiktok', 'fixtures'),
  ali1688: () => join(here, '..', 'ali1688', 'fixtures'),
  social: () => join(here, '..', 'social', 'fixtures'),
  patent: () => join(here, '..', '..', 'compliance', 'fixtures'),
};

export function fixturePath(name) {
  const prefix = String(name).split('.')[0];
  const dir = DIRS[prefix] ? DIRS[prefix]() : coreFixtureDir;
  return join(dir, `${name}.json`);
}

/** 搜遍所有夹具目录 */
export function listFixtures() {
  const out = [];
  const dirs = [coreFixtureDir, ...Object.values(DIRS).map((f) => f())];
  const seen = new Set();
  for (const dir of dirs) {
    if (!existsSync(dir) || seen.has(dir)) continue;
    seen.add(dir);
    for (const f of readdirSync(dir)) {
      if (f.endsWith('.json')) out.push(f.replace(/\.json$/, ''));
    }
  }
  return [...new Set(out)].sort();
}

/**
 * @param {string} name 夹具名（不含 .json）
 * @param {string} tool MCP 工具名
 * @param {object} args 参数
 * @param {{force?:boolean}} [opts] 默认已存在就不重复抓，避免浪费额度
 */
export async function capture(name, tool, args, opts = {}) {
  const file = fixturePath(name);
  if (existsSync(file) && !opts.force) {
    return {file, skipped: true, bytes: JSON.stringify(loadFixture(name)).length};
  }
  // 2026-11-27 改：原来直接调 mcp.mjs 的 callTool（裸调，铁律 7 禁止）。
  // 抓夹具也是真调接口、真花额度，必须走 guardedCall（上限 / 记账 / 抖动重试 / 留痕）。
  const {guardedCall, stats} = await import('./budget.mjs');
  if (!stats().startedAt) startRun({label: `capture:${name}`, maxCalls: 1});
  const response = await guardedCall(tool, args);
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, JSON.stringify(response, null, 2) + '\n');
  return {file, skipped: false, bytes: JSON.stringify(response).length};
}

export function loadFixture(name) {
  const p = fixturePath(name);
  if (!existsSync(p)) throw new Error(`夹具不存在: ${p}（可用: ${listFixtures().slice(0, 8).join(', ')}…）`);
  return JSON.parse(readFileSync(p, 'utf8'));
}

// CLI：只有"直接运行本文件"才走 CLI。
// 不能用 endsWith('capture.mjs')——tmp-capture.mjs 也以它结尾，会误触发。
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [name, tool, argsJson] = process.argv.slice(2);
  if (!name || !tool) {
    console.error("usage: node capture.mjs <name> <tool> '<json-args>'");
    console.error('  或:  node capture.mjs <name> <tool> @args.json   （参数含空格时用文件，避开 shell 引号问题）');
    process.exit(1);
  }
  // PowerShell 会把含空格的 JSON 参数拆开，所以支持 @文件
  let args;
  if (argsJson && argsJson.startsWith('@')) {
    args = JSON.parse(readFileSync(argsJson.slice(1), 'utf8'));
  } else {
    args = argsJson ? JSON.parse(argsJson) : {};
  }
  const r = await capture(name, tool, args, {force: true});
  console.log(r.skipped ? `已存在，跳过 ${r.file}` : `已保存 ${r.file}（${r.bytes} 字节）`);
}
