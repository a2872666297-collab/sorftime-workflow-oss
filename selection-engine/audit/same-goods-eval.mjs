// audit/same-goods-eval.mjs — 同种货判定的自评：拿考题集在真本地模型服务上打分（0 积分）。
// 用法（仓库根，开着 llama-server）：node selection-engine/audit/same-goods-eval.mjs [--min-same=0.8] [--max-false-merge=0.1]
// 看两个数：
//   该并的并了多少（召回）——低一点只是清单里多留几条重复；
//   不该并的并了多少（误并）——更贵，它让一条线索从计数里消失。
// 同时报词面候选对在考题集上的召回：词面没配上的对，模型根本没机会判。
// 改了提示词、换了模型、发现并错或漏并的：先把那一对加进 evals/cases/same-goods-gold.json，再跑这个。
import fs from 'node:fs';
import {runTask} from '../local/tasks.mjs';
import {candidatePairs, judgeSameGoods} from './same-goods.mjs';

const argv = process.argv.slice(2);
const num = (name, dflt) => {
  const flag = argv.find((a) => a.startsWith(`--${name}=`));
  return flag ? Number(flag.slice(name.length + 3)) : dflt;
};
const minSame = num('min-same', 0.8);
const maxFalseMerge = num('max-false-merge', 0.1);
const gold = JSON.parse(fs.readFileSync(new URL('../evals/cases/same-goods-gold.json', import.meta.url), 'utf8'));
if (!gold.length) {
  console.log('考题集是空的');
  process.exit(1);
}

// 词面这一步在考题集上能配上多少（把考题里的标题当成一份清单；标题去重，否则同一对标题在几道题里出现几次，词频就被抬高，"少见的词组"会被当成烂大街）
const uniq = new Map();
for (const g of gold) {
  for (const t of [g.a, g.b]) if (!uniq.has(t)) uniq.set(t, {id: `t${uniq.size}`, title: t});
}
const lexHit = new Set(candidatePairs([...uniq.values()]).map((p) => [p.aTitle, p.bTitle].sort().join('|')));
const lexOf = (g) => lexHit.has([g.a, g.b].sort().join('|'));
const sameGold = gold.filter((g) => g.same);
const lexMissed = sameGold.filter((g) => !lexOf(g));

// 金标要现算：out/local-cache 里的旧答案会让“这次其实没判对/没跑成”看不出来（2026-12-18 实跑 20% 误对口，缓存却留着旧结果）。
const run = (name, input, opts = {}) => runTask(name, input, {...opts, useCache: false});

const {judged, stats} = await judgeSameGoods(
  gold.map((g, i) => ({a: `a${i}`, b: `b${i}`, aTitle: g.a, bTitle: g.b})),
  {run},
);
const pct = (n, d) => (d ? `${Math.round((n / d) * 1000) / 10}%` : '没有这一类');
const verdictOf = (i) => judged.get(`a${i}|b${i}`)?.same ?? null;
let sameMerged = 0;
let falseMerged = 0;
let unanswered = 0;
const wrong = [];
gold.forEach((g, i) => {
  const v = verdictOf(i);
  if (v === null) unanswered += 1;
  else if (g.same && v) sameMerged += 1;
  else if (!g.same && v) falseMerged += 1;
  if (v !== g.same) wrong.push({g, v, lex: lexOf(g)});
});
console.log(
  `考题 ${gold.length} 对：同种货 ${sameGold.length}、不同 ${gold.length - sameGold.length}；本地模型 ${stats.calls} 次调用，${stats.available ? '' : '（本地模型没开）'}`,
);
console.log(
  `词面候选：该并的 ${sameGold.length} 对里配上了 ${sameGold.length - lexMissed.length} 对（${pct(sameGold.length - lexMissed.length, sameGold.length)}）`,
);
console.log(
  `该并的并了：${sameMerged}/${sameGold.length}（${pct(sameMerged, sameGold.length)}，门槛 ≥ ${minSame * 100}%）`,
);
console.log(
  `不该并的并了：${falseMerged}/${gold.length - sameGold.length}（${pct(falseMerged, gold.length - sameGold.length)}，门槛 ≤ ${maxFalseMerge * 100}%）`,
);
console.log(`没拿到结论：${unanswered} 对`);
for (const g of lexMissed) console.log(`  词面漏配：${g.a.slice(0, 60)}  ⟷  ${g.b.slice(0, 60)}`);
for (const {g, lex} of wrong)
  console.log(
    `  ${g.same ? '漏并' : '误并'}${!lex ? '（词面本来也没配上）' : ''}：${g.a.slice(0, 60)}  ⟷  ${g.b.slice(0, 60)}`,
  );
const ok =
  stats.available &&
  unanswered === 0 &&
  sameMerged / sameGold.length >= minSame &&
  falseMerged / (gold.length - sameGold.length) <= maxFalseMerge;
console.log(ok ? '通过' : '不通过');
process.exit(ok ? 0 : 1);
