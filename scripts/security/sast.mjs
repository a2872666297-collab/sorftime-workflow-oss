// @ts-check
// scripts/security/sast.mjs — 静态安全分析（ESLint + eslint-plugin-security，配置见 eslint.security.config.mjs）。
// 高危（error）阻断；中低危（warn）只报告：按规则汇总数量与前几处位置，完整明细写到 out/security/sast-report.json。
import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ESLint} from 'eslint';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOP_N = 5;

const eslint = new ESLint({cwd: repoRoot, overrideConfigFile: join(repoRoot, 'eslint.security.config.mjs')});
const results = await eslint.lintFiles(['.']);

const byRule = new Map();
const errors = [];
let warnTotal = 0;
for (const r of results) {
  const file = relative(repoRoot, r.filePath).replace(/\\/g, '/');
  for (const m of r.messages) {
    const rule = m.ruleId ?? '(解析错误)';
    const where = `${file}:${m.line}:${m.column}`;
    if (m.severity === 2) {
      errors.push(`${where} [${rule}] ${m.message}`);
      continue;
    }
    warnTotal++;
    if (!byRule.has(rule)) byRule.set(rule, []);
    byRule.get(rule).push(where);
  }
}

const reportFile = join(repoRoot, 'out', 'security', 'sast-report.json');
mkdirSync(dirname(reportFile), {recursive: true});
writeFileSync(reportFile, JSON.stringify(results, null, 2) + '\n');

console.log(`静态安全分析：高危 ${errors.length} 处（阻断），中低危 ${warnTotal} 处（只报告）`);
for (const [rule, where] of [...byRule.entries()].sort((a, b) => b[1].length - a[1].length)) {
  console.log(`  [warn] ${rule}：${where.length} 处`);
  for (const w of where.slice(0, TOP_N)) console.log(`      ${w}`);
  if (where.length > TOP_N) console.log(`      …另有 ${where.length - TOP_N} 处`);
}
if (errors.length) {
  console.log('');
  console.log('高危问题，阻断：');
  for (const e of errors) console.log(`  ${e}`);
  process.exit(1);
}
console.log(`完整明细：${relative(repoRoot, reportFile).replace(/\\/g, '/')}`);
