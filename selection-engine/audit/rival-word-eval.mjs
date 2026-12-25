// audit/rival-word-eval.mjs — 搜词对口判定的自评：拿考题集在真本地模型服务上打分（0 积分）。
// 用法（仓库根，开着 llama-server）：node selection-engine/audit/rival-word-eval.mjs [--min-on=0.8] [--max-false-off=0.1]
// 看两个数：
//   对口的判对了多少——判成"不对口"会把这个词搜回来的对手全扔掉，线索可能就此没有对手数据；
//   不对口的被当成对口多少——判错在这里，毯子就成了装饰假书的对手，"最高评论 18 万"说的是毯子。
// 考题里 group=prompt-example 的是提示词里举过的例子：单独报、不计分（别拿例题当成绩）。
// 改了提示词、换了模型、发现判对的判错了的：先把那一道加进 evals/cases/rival-word-gold.json，再跑这个。
import fs from 'node:fs';
import {runTask} from '../local/tasks.mjs';
import {judgeRivalWords} from './rival-words.mjs';

const argv = process.argv.slice(2);
const num = (name, dflt) => {
  const flag = argv.find((a) => a.startsWith(`--${name}=`));
  return flag ? Number(flag.slice(name.length + 3)) : dflt;
};
const minOn = num('min-on', 0.8);
const maxFalseOff = num('max-false-off', 0.1);
const gold = JSON.parse(fs.readFileSync(new URL('../evals/cases/rival-word-gold.json', import.meta.url), 'utf8'));
if (!gold.length) {
  console.log('考题集是空的');
  process.exit(1);
}

// 金标要现算：out/local-cache 里的旧答案会让“这次其实没判对/没跑成”看不出来（2026-12-18 实跑 20% 误对口，缓存却留着旧结果）。
const run = (name, input, opts = {}) => runTask(name, input, {...opts, useCache: false});

const results = [];
let ms = 0;
let calls = 0;
let available = true;
for (const g of gold) {
  const {verdicts, stats} = await judgeRivalWords(g.lead, [{word: g.word, results: g.results}], {run});
  ms += stats.ms;
  calls += stats.calls;
  if (!stats.available) available = false;
  const v = verdicts.get(g.word);
  results.push({g, got: v ? v.onTarget : null, why: v?.reason ?? ''});
}

const pct = (n, d) => (d ? `${Math.round((n / d) * 1000) / 10}%` : '没有这一类');
const scored = results.filter((r) => r.g.group !== 'prompt-example');
const examples = results.filter((r) => r.g.group === 'prompt-example');
const on = scored.filter((r) => r.g.onTarget);
const off = scored.filter((r) => !r.g.onTarget);
const missedOn = on.filter((r) => r.got === false);
const falseOn = off.filter((r) => r.got !== false);
const unanswered = scored.filter((r) => r.got === null);
console.log(
  `考题 ${gold.length} 道（计分 ${scored.length} 道，例题 ${examples.length} 道）：对口 ${on.length}、不对口 ${off.length}；本地模型 ${calls} 次调用，用时 ${Math.round(ms / 1000)} 秒${available ? '' : '（本地模型没开）'}`,
);
console.log(
  `对口的判对了：${on.length - missedOn.length - unanswered.filter((r) => r.g.onTarget).length}/${on.length}（门槛 ≥ ${minOn * 100}%）`,
);
console.log(
  `不对口的被当成对口：${falseOn.length}/${off.length}（门槛 ≤ ${maxFalseOff * 100}%，${pct(falseOn.length, off.length)}）`,
);
console.log(`没拿到结论：${unanswered.length} 道（按"对口"算）`);
for (const r of missedOn) console.log(`  对口判成不对口：${r.g.asin}「${r.g.word}」 ${r.why}`);
for (const r of falseOn) console.log(`  不对口被判成对口：${r.g.asin}「${r.g.word}」 ${r.why}`);
for (const r of examples)
  console.log(`  例题：${r.got === r.g.onTarget ? '对' : '错'} ${r.g.asin}「${r.g.word}」 ${r.why}`);
const ok =
  available && (on.length - missedOn.length) / on.length >= minOn && falseOn.length / off.length <= maxFalseOff;
console.log(ok ? '通过' : '不通过');
process.exit(ok ? 0 : 1);
