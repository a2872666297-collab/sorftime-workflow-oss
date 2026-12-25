// compare-runs CLI — 用法：node selection-engine/audit/compare-runs.mjs <runDir>...
import fs from 'node:fs';
import {join} from 'node:path';
import {compareRuns} from '../programs/blueocean/compare-runs.mjs';

const dirs = process.argv.slice(2).filter((a) => a && !a.startsWith('--'));
if (!dirs.length) {
  console.error('用法：node selection-engine/audit/compare-runs.mjs <runDir>...');
  process.exit(2);
}
const runs = dirs.map((dir) => {
  const file = join(dir, 'candidates.jsonl');
  const candidates = fs.existsSync(file)
    ? fs
        .readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
  return {dir, label: dir.split(/[\\/]/).filter(Boolean).pop(), candidates};
});
const result = compareRuns(runs);
fs.mkdirSync('out/audit', {recursive: true});
fs.writeFileSync('out/audit/run-compare.json', `${JSON.stringify(result, null, 1)}\n`, 'utf8');
const L = [
  '# 跨轮候选对账',
  '',
  `轮数 ${result.runs}｜不同 ASIN ${result.candidates}`,
  '',
  '| ASIN | 出现 | 工作流状态 | 广告数据 | 库存 | 漂移 |',
  '| --- | ---: | --- | --- | --- | --- |',
];
for (const r of result.rows) {
  const states = [...new Set(r.appearances.map((a) => a.workflow ?? a.queue ?? '?'))].join(' / ');
  const ads = [...new Set(r.appearances.map((a) => a.ad))].map(String).join(' / ');
  const stocks = [...new Set(r.appearances.map((a) => a.stock))].map(String).join(' / ');
  L.push(`| ${r.asin} | ${r.times} | ${states} | ${ads} | ${stocks} | ${r.variability.join('；') || '无'} |`);
}
fs.writeFileSync('out/audit/run-compare.md', `${L.join('\n')}\n`, 'utf8');
console.log(`写入 out/audit/run-compare.md（${result.runs} 轮 / ${result.candidates} 个 ASIN）`);
