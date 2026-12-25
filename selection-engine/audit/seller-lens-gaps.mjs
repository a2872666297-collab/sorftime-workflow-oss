// audit/seller-lens-gaps.mjs — 中国卖家常识闸的"漏网台账"（0 积分、离线；只读台账）。
//
// 干什么：常识闸（seller-sense）每一行的判定都会落进 out/audit/seller-lens-ledger.jsonl，连同当时关键词规则拦没拦。
// 这个脚本把"模型拦了、关键词没覆盖"的行挑出来，按原因码归堆、数标题里的高频词——这些就是黑名单的候选词。
// 关键词黑名单是开放集合，靠人想永远补不完；让它从模型的判定里长出来，再由人批准写进 seller-taboos.mjs。
//
// 纪律：脚本只列候选，不改任何规则。批准与否由人定（自我改进要人拍板）；批了以后同步往金标准集
// （evals/cases/seller-lens-gold.json）加一条，并跑一遍 node selection-engine/audit/seller-lens-eval.mjs。
//
// 仓库根跑：node selection-engine/audit/seller-lens-gaps.mjs [--ledger=<路径>] [--since=YYYY-MM-DD]
// 台账还没记录时（没真跑过），可以先拿已有的选品结果喂一遍：加 --from=<输出目录>…（要开着本地模型服务 llama-server，0 积分）
import fs from 'node:fs';
import {SELLER_SENSE_LABELS} from '../local/tasks.mjs';

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const ledger = flag('ledger', 'out/audit/seller-lens-ledger.jsonl');
const since = flag('since', '');
const from = argv
  .filter((a) => a.startsWith('--from='))
  .map((a) => a.slice('--from='.length))
  .flatMap((s) => s.split(','));

if (from.length) {
  const {sellerSenseGate} = await import('../programs/select/flow.mjs');
  const seen = new Set();
  const rows = [];
  for (const d of from) {
    let rep;
    try {
      rep = JSON.parse(fs.readFileSync(`${d}/select.json`, 'utf8'));
    } catch {
      console.log(`跳过 ${d}：读不到 select.json`);
      continue;
    }
    for (const p of rep.picklist ?? []) {
      if (!p.title || seen.has(p.id)) continue;
      seen.add(p.id);
      rows.push({id: p.id, title: p.title, brand: p.brand ?? null});
    }
  }
  const gate = await sellerSenseGate(rows, {ledger, note: 'gaps-seed'});
  console.log(
    `拿 ${from.length} 轮结果里的 ${rows.length} 条标题过了一遍常识闸，判定已追加进 ${ledger}（普货 ${gate.stats.pass}、不做 ${gate.stats.veto}、待核 ${gate.stats.check}）`,
  );
}

if (!fs.existsSync(ledger)) {
  console.log(`台账 ${ledger} 还没有记录：真跑一轮选品（常识闸默认开）就会有；或者加 --from=<输出目录> 先喂一遍。`);
  process.exit(0);
}
const records = fs
  .readFileSync(ledger, 'utf8')
  .split('\n')
  .filter(Boolean)
  .flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  })
  .filter((r) => r.title && (!since || String(r.at ?? '') >= since));
const latest = new Map();
for (const r of records) latest.set(`${r.id}|${r.title}`, r);
const all = [...latest.values()];
const caught = all.filter((r) => r.verdict !== 'pass');
// 模型拦了、关键词当时没拦：关键词层的缺口
const gaps = caught.filter((r) => !(r.keywordVeto ?? []).length);
// 关键词拦了、模型放过的：模型的缺口（这些品关键词已经兜住了，记下来提醒别太信模型）
const missedByModel = all.filter((r) => r.verdict === 'pass' && (r.keywordVeto ?? []).length);

const STOP = new Set(
  'for with and the set of pack pcs inch in x to on a your our you all new hot sale free shipping black white small large size'.split(
    ' ',
  ),
);
const wordsOf = (t) =>
  String(t)
    .toLowerCase()
    .match(/[a-z][a-z-]{2,}/g)
    ?.filter((w) => !STOP.has(w))
    .map((w) => w.replace(/s$/, '')) ?? [];

console.log(
  `台账 ${ledger}：去重后 ${all.length} 条，模型拦下 / 判待核 ${caught.length} 条，放过 ${all.length - caught.length} 条`,
);
console.log(`其中关键词没覆盖的 ${gaps.length} 条（黑名单候选），关键词拦了而模型放过的 ${missedByModel.length} 条`);
const byCode = new Map();
for (const r of gaps) byCode.set(r.code, [...(byCode.get(r.code) ?? []), r]);
for (const [code, list] of [...byCode].sort((a, b) => b[1].length - a[1].length)) {
  const count = new Map();
  for (const r of list) for (const w of wordsOf(r.title)) count.set(w, (count.get(w) ?? 0) + 1);
  const top = [...count]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([w, n]) => `${w}(${n})`)
    .join('、');
  console.log(`\n【${SELLER_SENSE_LABELS[code] ?? code}】${list.length} 条｜高频词：${top}`);
  for (const r of list.slice(0, 8)) console.log(`  · ${r.title.slice(0, 70)}｜${r.reason}`);
  if (list.length > 8) console.log(`  …还有 ${list.length - 8} 条`);
}
if (missedByModel.length) {
  console.log('\n【关键词拦了、模型放过】模型判不准的靠关键词兜底，这些别当成模型的功劳：');
  for (const r of missedByModel.slice(0, 8))
    console.log(`  · ${r.title.slice(0, 70)}｜关键词：${(r.keywordVeto ?? []).join('、')}`);
}
if (gaps.length)
  console.log(
    '\n下一步：挑出确实是"中国卖家不做"的词，批准后写进 selection-engine/programs/select/seller-taboos.mjs，并在金标准集里加一条考题。',
  );
