// capture.mjs — 手动刷新 economics/fixtures 的三份实测快照。
//
// 注意：一次运行 = 3 次真实 MCP 调用（每人的真实调用额度有限，见 docs/UPGRADE-SPEC.md §6.5）。
// 测试不会运行它；只在需要更新实测样本时手动执行：
//   node selection-engine/economics/fixtures/capture.mjs
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
// 2026-11-27 改：原来直接用 mcp.mjs 的 callTool（裸调，铁律 7 禁止）。
// 这个脚本会真花额度，必须走 guardedCall——它管上限、记账、抖动重试，并留痕。
import {startRun, guardedCall} from '../../platforms/core/budget.mjs';

const here = dirname(fileURLToPath(import.meta.url));

const CALLS = [
  ['category_report', {node_id: '3744031', amz_site: 'US'}, 'amazon.category_report.3744031.json'],
  ['keyword_detail', {keyword: 'storage organizer', amz_site: 'US'}, 'amazon.keyword_detail.storage-organizer.json'],
  ['product_search', {keyword: 'storage organizer', amz_site: 'US'}, 'amazon.product_search.storage-organizer.json'],
];

startRun({label: 'capture:economics-fixtures', maxCalls: CALLS.length});

for (const [tool, args, file] of CALLS) {
  try {
    const res = await guardedCall(tool, args, {savePath: join(here, file)});
    const data = res?.data ?? res;
    const size = Array.isArray(data) ? `${data.length} 条` : `${Object.keys(data ?? {}).length} 个字段`;
    console.log(`ok   ${tool} -> ${file}（${size}）`);
  } catch (err) {
    console.error(`FAIL ${tool}: ${err.message}`);
    process.exitCode = 1;
  }
}
