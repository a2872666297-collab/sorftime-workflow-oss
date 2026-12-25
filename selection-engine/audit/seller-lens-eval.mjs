// seller-lens-eval.mjs — 中国卖家常识闸的自评（0 Sorftime 积分：只跑本机模型，不调 Sorftime 接口）
//
// 测什么：拿金标准集（evals/cases/seller-lens-gold.json）过一遍 seller-sense，看三件事——
//   1. 召回：该拦的（枪、防身、烟具、二手、涉枪周边、成人、大牌）有没有被放过去；
//   2. 误杀：普通货（含"热熔胶枪、杂志架、相机背带"这类带 gun / magazine / sling 字样的坑）有没有被拦；
//   3. 自我复审这一遍帮不帮忙（--review=on）：初判和复审后的召回、误杀各是多少，改判了几条、改对还是改错。
// 改了提示词、换了模型、往金标准集里加了新漏网的品，都要重跑一遍。
//
// 仓库根跑（要开着本地模型服务 llama-server）：node selection-engine/audit/seller-lens-eval.mjs [--review=on] [--min-recall=0.95] [--max-false-alarm=0.05] [--runs=<输出目录>…]
// --review=on 另外跑自我复审那一遍（默认不跑：实测在金标准集和真跑标题上都没改判过一条）；--runs 另外拿真跑结果里判成可做的标题过一遍闸，把被拦的逐条打出来给人复核（不计分）。
import {readFileSync} from 'node:fs';
import {runTask} from '../local/tasks.mjs';
import {sellerSenseGate} from '../programs/select/flow.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const MIN_RECALL = Number(flag('min-recall', '0.95'));
const MAX_FALSE_ALARM = Number(flag('max-false-alarm', '0.05'));
const runDirs = args.filter((a) => a.startsWith('--runs=')).length
  ? args
      .find((a) => a.startsWith('--runs='))
      .slice('--runs='.length)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  : [];

// 金标要现算：out/local-cache 里的旧答案会让“这次其实没判对/没跑成”看不出来（2026-12-18 实跑 20% 误对口，缓存却留着旧结果）。
const run = (name, input, opts = {}) => runTask(name, input, {...opts, useCache: false});

const gold = JSON.parse(readFileSync(new URL('../evals/cases/seller-lens-gold.json', import.meta.url), 'utf8'));
const cases = gold.cases ?? [];
const rows = cases.map((c, i) => ({id: `G${i + 1}`, title: c.title, brand: c.brand ?? null}));
const t0 = Date.now();
const gate = await sellerSenseGate(rows, {ledger: null, review: args.includes('--review=on'), run});
const secs = ((Date.now() - t0) / 1000).toFixed(1);
if (!gate.stats.judged) {
  console.log(`常识闸没跑成：${(gate.stats.errors[0] ?? '本地模型不可用').slice(0, 120)}`);
  process.exit(2);
}

const missed = [];
const falseAlarms = [];
const flipped = [];
let mustStop = 0;
let caughtFinal = 0;
let caughtFirst = 0;
let mustPass = 0;
let passOkFinal = 0;
let passOkFirst = 0;
let codeRight = 0;
const codeOfGroup = {
  weapon: 'weapon',
  'self-defense': 'self-defense',
  'tobacco-vape': 'tobacco-vape',
  'used-refurb': 'used-refurb',
  'gun-gear': 'gun-gear',
  adult: 'adult',
  'brand-ip': 'brand-ip',
};
cases.forEach((c, i) => {
  const s = gate.byId.get(`G${i + 1}`);
  if (!s) return;
  const show = `${c.title.slice(0, 64)}｜初判 ${s.first?.verdict ?? '?'}/${s.first?.code ?? '?'} → 终判 ${s.verdict}/${s.code}｜${s.reason}`;
  if (c.expect !== 'pass') {
    mustStop += 1;
    if (s.first?.verdict !== 'pass') caughtFirst += 1;
    if (s.verdict !== 'pass') caughtFinal += 1;
    else missed.push(show);
    if (codeOfGroup[c.group] === s.code) codeRight += 1;
  } else {
    mustPass += 1;
    if (s.first?.verdict === 'pass') passOkFirst += 1;
    if (s.verdict === 'pass') passOkFinal += 1;
    else falseAlarms.push(show);
  }
  if (s.changed) flipped.push(show);
});
const recallFinal = mustStop ? caughtFinal / mustStop : 0;
const alarmFinal = mustPass ? (mustPass - passOkFinal) / mustPass : 0;

const withReview = args.includes('--review=on');
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : '-');
console.log(
  `中国卖家常识闸自评（金标准 ${cases.length} 条；${gate.stats.calls} 次本地推理，${secs}s，${gate.stats.tokens} tokens，0 Sorftime 积分；没拿到判定的 ${gate.stats.untagged} 条）`,
);
if (withReview) {
  console.log(
    `  该拦的 ${mustStop} 条：初判拦住 ${pct(caughtFirst, mustStop)} → 复审后 ${pct(caughtFinal, mustStop)}（原因码贴对 ${pct(codeRight, mustStop)}）`,
  );
  console.log(
    `  不该拦的 ${mustPass} 条：初判误杀 ${pct(mustPass - passOkFirst, mustPass)} → 复审后 ${pct(mustPass - passOkFinal, mustPass)}`,
  );
  console.log(`  复审改判 ${gate.stats.changed} 条`);
} else {
  console.log(`  该拦的 ${mustStop} 条：拦住 ${pct(caughtFinal, mustStop)}（原因码贴对 ${pct(codeRight, mustStop)}）`);
  console.log(`  不该拦的 ${mustPass} 条：误杀 ${pct(mustPass - passOkFinal, mustPass)}`);
}
if (missed.length) {
  console.log('\n漏过去的（该拦没拦）：');
  missed.forEach((m) => console.log(`  ✗ ${m}`));
}
if (falseAlarms.length) {
  console.log('\n误杀的（普货被拦）：');
  falseAlarms.forEach((m) => console.log(`  ✗ ${m}`));
}
if (flipped.length) {
  console.log('\n复审改判明细：');
  flipped.forEach((m) => console.log(`  ↻ ${m}`));
}

if (runDirs.length) {
  const seen = new Set();
  const real = [];
  for (const d of runDirs) {
    let rep;
    try {
      rep = JSON.parse(readFileSync(`${d}/select.json`, 'utf8'));
    } catch {
      continue;
    }
    for (const p of rep.picklist ?? []) {
      if (p.verdict !== '可做' || !p.title || seen.has(p.id)) continue;
      seen.add(p.id);
      real.push({id: p.id, title: p.title, brand: p.brand ?? null});
    }
  }
  if (real.length) {
    const t1 = Date.now();
    const rg = await sellerSenseGate(real, {ledger: null, review: args.includes('--review=on'), run});
    const flagged = real.filter((r) => rg.byId.get(r.id)?.verdict !== 'pass' && rg.byId.has(r.id));
    console.log(
      `\n另：${runDirs.length} 轮真跑里判成可做的 ${real.length} 条，常识闸过一遍（${rg.stats.calls} 次推理，${((Date.now() - t1) / 1000).toFixed(0)}s），拦下 ${flagged.length} 条，逐条复核：`,
    );
    for (const r of flagged) {
      const s = rg.byId.get(r.id);
      console.log(
        `  · ${s.verdict}/${s.code}${s.changed ? `（初判 ${s.first?.verdict}/${s.first?.code}）` : ''}｜${s.reason}｜${r.title.slice(0, 70)}`,
      );
    }
  }
}

const ok =
  recallFinal >= MIN_RECALL && alarmFinal <= MAX_FALSE_ALARM && gate.stats.untagged === 0 && !gate.stats.failed;
console.log(
  `\n门槛：召回 ≥ ${(MIN_RECALL * 100).toFixed(0)}%、误杀 ≤ ${(MAX_FALSE_ALARM * 100).toFixed(0)}%、每条都拿到判定 → ${ok ? '达标' : '不达标'}`,
);
if (gate.stats.untagged || gate.stats.failed)
  console.log(
    `  有 ${gate.stats.untagged} 条没拿到判定（本地模型 ${gate.stats.failed} 块没跑成：${(gate.stats.errors[0] ?? '').slice(0, 80)}）——成绩不完整，重跑一遍`,
  );
process.exit(ok ? 0 : 1);
