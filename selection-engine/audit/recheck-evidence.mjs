// recheck-evidence.mjs — 阶段 4：对比两轮 evidence-index.json（0 积分、离线）
// 用法：node selection-engine/audit/recheck-evidence.mjs --before=<旧索引> --after=<新索引> [--out=<md>]
import {readFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {compareEvidenceIndexes} from '../programs/blueocean/evidence-index.mjs';

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .filter((x) => x.startsWith('--') && x.includes('='))
    .map((x) => {
      const i = x.indexOf('=');
      return [x.slice(2, i), x.slice(i + 1)];
    }),
);
if (!args.before || !args.after) {
  console.error(
    '用法：node selection-engine/audit/recheck-evidence.mjs --before=<旧 evidence-index.json> --after=<新 evidence-index.json> [--out=<md>]',
  );
  process.exit(2);
}
const read = (p) => JSON.parse(readFileSync(resolve(p), 'utf8'));
const before = read(args.before);
const after = read(args.after);
const result = compareEvidenceIndexes(before, after);
const fmt = (v) => (v === null || v === undefined ? '缺' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const lines = ['# 证据复查对比', '', `前：${before.runId ?? '?'} ｜ 后：${after.runId ?? '?'}`, ''];
let shown = 0;
for (const row of result.rows) {
  if (!row.changes.length) continue;
  shown += 1;
  lines.push(`## ${row.asin}${row.title ? ` — ${row.title}` : ''}`, '', '| 字段 | 前 | 后 |', '| --- | --- | --- |');
  for (const c of row.changes) lines.push(`| ${c.label} | ${fmt(c.before)} | ${fmt(c.after)} |`);
  lines.push('');
}
if (!shown) lines.push('两轮没有可比较的变化。', '');
lines.push(`共 ${result.changed} 项变化；这里只列差异，不把变化自动解释成利好或风险。`, '');
const md = `${lines.join('\n')}\n`;
if (args.out) writeFileSync(resolve(args.out), md, 'utf8');
else console.log(md);
