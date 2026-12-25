// audit/index-price-holdout.mjs — 留出检验：发现层的售价构成能不能提前看出"哪些类目出货少"（0 积分、离线）
//
// 问题：隐赚反推来的类目，排前面的常常是大件类，花了几次类目调用 + 详情才发现全超重。
//       发现层（potential_product）已经把这个类目的品连售价一起带回来了——这个信号在任何付费类目调用之前就看得见。
// 做法：一个类目出货 = 它查过的详情里至少一条过了重量 / 运费线。把类目反复对半切：
//       在一半上从候选线里挑最好的一条，在另一半上看"线上组 − 线下组"的出货类目占比差。
//       挑线用的那一半不算数，所以结果不是照着数据画线。
// 数据来源：demo_raw.jsonl（product_detail + potential_product 原始回包）+ out/audit/call-ledger.jsonl（谁调的、哪个站点）。
//
// 用法（仓库根目录）：
//   node selection-engine/audit/index-price-holdout.mjs
//   node selection-engine/audit/index-price-holdout.mjs --day=2026-12-03 --preset=selection-low-barrier --weight=1 --fee=0.25 --splits=300
// 前提：这条预设当天实际用的线就是 --weight / --fee（默认 1kg / 25%）；只看美国站（USD）。
import fs from 'node:fs';
import {readRawLines} from './raw-log-store.mjs';
import {INDEX_PRICE_SIGNAL, physicalPassOf} from '../programs/select/physical-prior.mjs';

const root = process.cwd().replace(/\\/g, '/') + '/';
const argv = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : dflt;
};
const DAY = flag('day', new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)); // 上海日
const PRESET_LABEL = `select:${flag('preset', 'selection-low-barrier')}`;
const WEIGHT_MAX = Number(flag('weight', 1));
const FEE_MAX = Number(flag('fee', 0.25));
const SPLIT_N = Math.max(30, Math.trunc(Number(flag('splits', 300)) || 300));
const MIN_GROUP = 5; // 一半里线上 / 线下各至少几个类目才肯挑这条线（太小的组说了不算）
const pct = (a, b, d = 1) => (b ? `${((a / b) * 100).toFixed(d)}%` : '—');

// 台账：给详情调用贴"谁调的、哪个站点"
const ledger = [];
for (const line of fs.readFileSync(root + 'out/audit/call-ledger.jsonl', 'utf8').split('\n')) {
  if (!line || !line.includes(`"at":"${DAY}T`)) continue;
  try {
    const r = JSON.parse(line);
    if (r.tool === 'product_detail' && r.label === PRESET_LABEL && r.args?.amz_site === 'US') ledger.push(r);
  } catch {
    // 坏行跳过
  }
}
console.log(`台账：${DAY} 当天「${PRESET_LABEL}」美国站的详情调用 ${ledger.length} 次`);

const details = [];
const indexRows = [];
let scanned = 0;
// 留痕已按日 / 按 run 切成多份：统一入口按写入顺序读全部来源，下面照旧按行首日期先过一遍
for await (const line of readRawLines({rawPath: root + 'demo_raw.jsonl'})) {
  if (!line.startsWith('{"collectedAt":"' + DAY + 'T')) continue;
  let j;
  try {
    j = JSON.parse(line);
  } catch {
    continue;
  }
  scanned += 1;
  const d = j.response?.data;
  if (j.tool === 'product_detail') {
    const asin = String(j.args?.asin ?? '');
    const t = Date.parse(j.collectedAt);
    // 同一个 ASIN 当天可能被别的预设也查过：按时间最近的一次台账记录认"是谁调的"
    let best = null;
    for (const r of ledger) {
      if (String(r?.args?.asin ?? '') !== asin) continue;
      const dd = Math.abs(Date.parse(r.at) - t);
      if (dd < 5000 && (!best || dd < best.d)) best = {d: dd, r};
    }
    if (!best) continue;
    const x = d ?? {};
    const price = Number.isFinite(x.price) && x.price > 0 ? x.price : null;
    const fee = x.is_fba === true ? x.fba_fee : x.ship_cost;
    const share = Number.isFinite(fee) && fee > 0 && price !== null ? fee / price : null;
    const weightKg = Number.isFinite(x.weight_g) && x.weight_g > 0 ? x.weight_g / 1000 : null;
    const passed = physicalPassOf({
      weightKg,
      fulfillmentShare: share,
      weightKgMax: WEIGHT_MAX,
      fulfillmentShareMax: FEE_MAX,
    });
    if (passed === null) continue;
    const sub = Array.isArray(x.sub_category?.[0]) ? x.sub_category[0] : null;
    if (!sub?.[1]) continue;
    details.push({nodeId: String(sub[1]), catName: sub[0] ?? null, passed});
  } else if (j.tool === 'potential_product' && j.args?.amz_site === 'US' && Array.isArray(d)) {
    for (const p of d) {
      const sub = Array.isArray(p.sub_category?.[0]) ? p.sub_category[0] : null;
      if (!sub?.[1] || !(p.price > 0)) continue;
      indexRows.push({asin: String(p.asin ?? ''), nodeId: String(sub[1]), price: Number(p.price)});
    }
  }
}
console.log(
  `留痕：当天 ${scanned} 条记录；重量运费齐全、能判过没过的详情 ${details.length} 次；隐赚榜行 ${indexRows.length} 条`,
);

// 隐赚榜行按 节点 + asin 去重
const byNode = new Map();
for (const r of indexRows) {
  if (!byNode.has(r.nodeId)) byNode.set(r.nodeId, new Map());
  byNode.get(r.nodeId).set(r.asin, r.price);
}
const det = new Map();
for (const x of details) {
  if (!det.has(x.nodeId)) det.set(x.nodeId, []);
  det.get(x.nodeId).push(x);
}
const cats = [];
for (const [id, rows] of det) {
  if (rows.length < 3) continue; // 详情太少的类目说明不了它出不出货
  const prices = [...(byNode.get(id)?.values() ?? [])];
  if (prices.length < INDEX_PRICE_SIGNAL.minRows) continue;
  const sorted = [...prices].sort((a, b) => a - b);
  cats.push({
    id,
    name: rows[0].catName,
    n: prices.length,
    cheap: prices.filter((p) => p < INDEX_PRICE_SIGNAL.cheapBelowUsd).length / prices.length,
    pricey: prices.filter((p) => p >= 30).length / prices.length,
    median: sorted[Math.floor(sorted.length / 2)],
    probed: rows.length,
    passed: rows.filter((r) => r.passed).length,
    yield: rows.some((r) => r.passed),
  });
}
console.log(
  `能对上的类目 ${cats.length} 个（隐赚榜行 ≥${INDEX_PRICE_SIGNAL.minRows}、详情 ≥3）；其中出过货的 ${cats.filter((c) => c.yield).length} 个`,
);
if (cats.length < MIN_GROUP * 4) {
  console.log('类目太少，检验没有意义：多跑几轮再来。');
  process.exit(0);
}

const yieldOf = (g) => (g.length ? g.filter((c) => c.yield).length / g.length : NaN);
// 固定种子的伪随机：同一个输入每次跑出同一个结果
let seed = 20261203;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const SIGNALS = {
  '便宜行(<$24)占比': {get: (c) => c.cheap, better: 'high', grid: [0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5]},
  '贵行(≥$30)占比': {get: (c) => c.pricey, better: 'low', grid: [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]},
  榜内中位价: {get: (c) => c.median, better: 'low', grid: [24, 26, 28, 30, 32, 35, 38]},
};
const side = (sig, c, th, good) => (sig.better === 'high' ? sig.get(c) >= th : sig.get(c) < th) === good;
for (const [label, sig] of Object.entries(SIGNALS)) {
  const gaps = [];
  const picked = {};
  let goodY = 0;
  let goodN = 0;
  let badY = 0;
  let badN = 0;
  for (let t = 0; t < SPLIT_N; t += 1) {
    const order = shuffle(cats);
    const a = order.slice(0, Math.floor(order.length / 2));
    const b = order.slice(Math.floor(order.length / 2));
    let best = null;
    for (const th of sig.grid) {
      const g = a.filter((c) => side(sig, c, th, true));
      const bd = a.filter((c) => side(sig, c, th, false));
      if (g.length < MIN_GROUP || bd.length < MIN_GROUP) continue;
      const gap = yieldOf(g) - yieldOf(bd);
      if (!best || gap > best.gap) best = {th, gap};
    }
    if (!best) continue;
    picked[best.th] = (picked[best.th] ?? 0) + 1;
    const g = b.filter((c) => side(sig, c, best.th, true));
    const bd = b.filter((c) => side(sig, c, best.th, false));
    if (!g.length || !bd.length) continue;
    gaps.push(yieldOf(g) - yieldOf(bd));
    goodY += g.filter((c) => c.yield).length;
    goodN += g.length;
    badY += bd.filter((c) => c.yield).length;
    badN += bd.length;
  }
  gaps.sort((x, y) => x - y);
  const pos = gaps.filter((x) => x > 0).length;
  const neg = gaps.filter((x) => x < 0).length;
  console.log(`\n${label}：${SPLIT_N} 次对半切，在另一半上「好组 − 差组」的出货类目占比差`);
  console.log(
    `  差 >0 的 ${pos} 次，<0 的 ${neg} 次，=0 的 ${gaps.length - pos - neg} 次；中位差 ${(gaps[Math.floor(gaps.length / 2)] * 100).toFixed(1)} 个百分点`,
  );
  console.log(
    `  另一半合并：好组出货 ${pct(goodY, goodN)}（${goodN} 次类目）｜差组出货 ${pct(badY, badN)}（${badN} 次）`,
  );
  console.log(
    `  最常被挑中的阈值：${Object.entries(picked)
      .sort((x, y) => y[1] - x[1])
      .slice(0, 3)
      .map(([k, v]) => `${k}（${v} 次）`)
      .join('、')}`,
  );
}

// 按程序实际用的那条线（INDEX_PRICE_SIGNAL）看：沉底组里有没有本来能出货的类目、它们的详情花了多少
const low = cats.filter((c) => c.cheap < INDEX_PRICE_SIGNAL.demoteBelow);
const allProbed = cats.reduce((n, c) => n + c.probed, 0);
console.log(
  `\n按便宜行占比 <${INDEX_PRICE_SIGNAL.demoteBelow} 沉底（全样本）：${low.length} 个类目里 ${low.filter((c) => c.yield).length} 个其实出了货；` +
    `它们的详情 ${low.reduce((n, c) => n + c.probed, 0)} 条（全部 ${allProbed} 条）`,
);
for (const c of low.filter((x) => x.yield))
  console.log(`  ${c.name}：便宜行 ${pct(c.cheap, 1, 0)}，详情 ${c.passed}/${c.probed} 过`);
console.log(
  '\n提醒：这是同一天、同一预设、同一站点的样本；类目之间不独立（好几个"架"类目共用一个名词）。只用来排先后，不改判定。',
);
