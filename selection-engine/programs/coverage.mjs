// coverage.mjs — 全量接口覆盖程序的入口：每个 MCP 工具 / 每个 CLI 端点各真调一次，出报告。
//
// 用法（仓库根目录）：
//   node selection-engine/programs/coverage.mjs mcp                       跑全部只读 MCP 工具（116 个）
//   node selection-engine/programs/coverage.mjs mcp --include-writes      连收藏夹写接口一起跑（加 → 验 → 删）
//   node selection-engine/programs/coverage.mjs cli                       跑全部只读 CLI 端点
//   node selection-engine/programs/coverage.mjs cli --include-writes      连收藏夹写接口
//   node selection-engine/programs/coverage.mjs cli --include-billing     连订阅类（会创建持续扣额度的监控任务，谨慎）
//   node selection-engine/programs/coverage.mjs mcp --only=category_tree,keyword_detail
// 其它：--max=<调用上限，默认 MCP 200 / CLI 160>  --out=<输出目录，默认 out/coverage/<上海日期>>
//
// 默认不跑的两类：write（收藏夹，会改账号）与 billing（订阅，会持续扣额度）。
// 跑完看报告：out/coverage/<日期>/coverage.md；原始返回在 demo_raw.jsonl（CLI 由本程序补写）。
import {mkdirSync} from 'node:fs';
import {resolve as resolvePath} from 'node:path';

import {repoRoot} from '../platforms/core/mcp.mjs';
import {intArg, parseArgs, shanghaiDay} from './shared.mjs';
import {runCliSweep, runMcpSweep, writeCoverage} from './coverage/run.mjs';
import {runMainOrExit} from '../platforms/core/entry-runner.mjs';

export const LABEL = 'coverage';

const HELP = `全量接口覆盖：MCP 133 个工具（2026-12-15 现读）/ CLI 155 个平台×端点（按 cli-plan.json），各真调一次。
  node selection-engine/programs/coverage.mjs mcp [--include-writes] [--only=a,b] [--max=200]
  node selection-engine/programs/coverage.mjs cli [--include-writes] [--include-billing] [--only=a,b] [--max=160]
默认跳过：write 收藏夹写操作（--include-writes 加"加→验→删"闭环）与 billing 订阅类（--include-billing 才建任务）。
产物：out/coverage/<日期>/coverage.{md,json}；原始返回逐条进 demo_raw.jsonl。`;

/** 程序主体；argv 一律从参数进（统一入口 run.mjs 会直接调它） */
export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) return console.log(HELP);
  const channel = String(args.view ?? argv.find((a) => typeof a === 'string' && !a.startsWith('--')) ?? '');
  if (!['mcp', 'cli'].includes(channel)) throw new Error('第一个参数要是 mcp 或 cli（--help 看说明）');
  const only = args.only
    ? String(args.only)
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean)
    : null;
  const day = shanghaiDay(new Date());
  const outDir = resolvePath(repoRoot, args.out ?? `out/coverage/${day}`);
  mkdirSync(outDir, {recursive: true});
  const log = (msg) => console.log(`[${LABEL}] ${msg}`);

  const result =
    channel === 'mcp'
      ? await runMcpSweep({only, includeWrites: Boolean(args['include-writes']), maxCalls: intArg(args.max, 200), log})
      : await runCliSweep({
          only,
          includeWrites: Boolean(args['include-writes']),
          includeBilling: Boolean(args['include-billing']),
          maxCalls: intArg(args.max, 160),
          log,
        });

  const files = writeCoverage([result], {day, outDir, name: channel});
  const stats = Object.entries(result.stats)
    .map(([k, v]) => `${k} ${v}`)
    .join('｜');
  log(`${channel} 共 ${result.items.length} 条：${stats}`);
  log(`写入 ${files.mdPath}`);
  return result;
}

runMainOrExit(import.meta.url, main);
