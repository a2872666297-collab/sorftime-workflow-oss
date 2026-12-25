// audit/yield-by-history.mjs — 一个类目这一轮出不出"可做"，和它以前的战绩有没有关系（0 积分、离线）
//
// 数据：调用台账（out/audit/call-ledger.jsonl：每一轮验过哪些类目）+ 选品台账（out/selected-ledger.jsonl：每一轮每个类目出了几个可做 / 待核）。
// 按时间顺序给每个类目累计战绩，再分四类看这一轮的出货率：从没查过的 / 以前出过可做的 / 查过没出过且待核已多的 / 查过没出过待核少的。
// 用途：类目先后的依据（rules.mjs 的 rankMarkets：出过可做的排前、空手的沉底）。改排序前先跑一遍，别凭印象。
//
// 用法（仓库根目录）：node selection-engine/audit/yield-by-history.mjs [起始日期，默认 2026-12-01]
// 注意：两份台账的轮次按"类目重合度"配对，同一调用轮被多个选品轮共用时会重复计数；判据在这期间也改过多次。
// 结论只看方向（谁高谁低），别把具体百分比当定数。

import {readFileSync} from 'node:fs';
import {parseJsonlText} from './cli-common.mjs';

const jsonl = (f) => parseJsonlText(readFileSync(f, 'utf8'));

const sel = jsonl('out/selected-ledger.jsonl');
const calls = jsonl('out/audit/call-ledger.jsonl').sort((a, b) => a.at.localeCompare(b.at));

// 选品台账按 runId 归堆
const selRuns = new Map();
for (const r of sel) {
  const k = String(r.runId ?? '');
  if (!selRuns.has(k)) selRuns.set(k, {runId: k, day: r.day, nodes: new Map()});
  const run = selRuns.get(k);
  const node = String(r.nodeId ?? '');
  if (!node) continue;
  if (!run.nodes.has(node)) run.nodes.set(node, {可做: 0, 待核: 0, name: r.market});
  const n = run.nodes.get(node);
  if (r.verdict === '可做' || r.verdict === '擦线') n.可做 += 1;
  else if (r.verdict === '待核') n.待核 += 1;
}

// 调用台账按 runId 归堆
const callRuns = new Map();
for (const r of calls) {
  if (!callRuns.has(r.runId))
    callRuns.set(r.runId, {
      runId: r.runId,
      at: r.at,
      reported: new Set(),
      details: new Set(),
      keywords: new Set(),
      label: r.label,
    });
  const run = callRuns.get(r.runId);
  if (r.tool === 'category_report') run.reported.add(String(r.args?.node_id ?? ''));
  if (r.tool === 'category_keywords') run.keywords.add(String(r.args?.node_id ?? r.args?.category_id ?? ''));
  if (r.tool === 'product_detail') run.details.add(String(r.args?.asin ?? ''));
}
const cruns = [...callRuns.values()].filter((r) => r.reported.size > 0);

// 选品轮 ↔ 调用轮：按类目重合度配对（同一轮验过的类目 = 选品台账里出现的类目）
const pairs = [];
for (const s of selRuns.values()) {
  let best = null;
  for (const c of cruns) {
    const cDay = c.at.slice(0, 10);
    // 日期允许差一天（台账是 UTC，选品按上海日期）
    const dd = Math.abs(Date.parse(cDay) - Date.parse(s.day)) / 86400000;
    if (dd > 1) continue;
    let overlap = 0;
    for (const n of s.nodes.keys()) if (c.reported.has(n)) overlap += 1;
    if (!best || overlap > best.overlap) best = {c, overlap};
  }
  if (best && best.overlap >= Math.min(2, s.nodes.size))
    pairs.push({s, c: best.c, overlap: best.overlap, selNodes: s.nodes.size});
}
console.log(`选品轮 ${selRuns.size}，调用轮（验过类目）${cruns.length}，配上对 ${pairs.length}`);
for (const p of pairs.slice(-12))
  console.log(
    `  ${p.s.day} ${String(p.s.runId).slice(0, 34).padEnd(34)} → ${p.c.runId}  类目重合 ${p.overlap}/${p.selNodes}`,
  );

// 按时间顺序累计战绩
const state = new Map(); // node → {scans, viable, picks}
const bucket = () => ({n: 0, yield: 0, viableSum: 0, picksSum: 0});
const B = {first: bucket(), everViable: bucket(), flop: bucket(), scannedNoViableFewPicks: bucket()};
const rows = [];
for (const {s, c} of pairs) {
  const at = c.at;
  for (const node of c.reported) {
    const st = state.get(node) ?? {scans: 0, viable: 0, picks: 0};
    const out = s.nodes.get(node) ?? {可做: 0, 待核: 0};
    const reachedProducts = s.nodes.has(node); // 选品台账里出现过 = 这个类目这一轮判过品（有可做或待核）
    const rec = {
      at,
      node,
      name: out.name ?? '',
      scansBefore: st.scans,
      viableBefore: st.viable,
      picksBefore: st.picks,
      viable: out.可做,
      picks: out.可做 + out.待核,
      reachedProducts,
    };
    rows.push(rec);
    st.scans += 1;
    st.viable += out.可做;
    st.picks += out.可做 + out.待核;
    state.set(node, st);
  }
}
const since = process.argv[2] ?? '2026-12-01';
const recent = rows.filter((r) => r.at.slice(0, 10) >= since);
const put = (b, r) => {
  b.n += 1;
  b.yield += r.viable > 0 ? 1 : 0;
  b.viableSum += r.viable;
  b.picksSum += r.picks;
};
for (const r of recent) {
  if (r.scansBefore === 0) put(B.first, r);
  else if (r.viableBefore > 0) put(B.everViable, r);
  else if (r.picksBefore >= 4) put(B.flop, r);
  else put(B.scannedNoViableFewPicks, r);
}
const show = (label, b) =>
  console.log(
    `${label.padEnd(34)} 扫 ${String(b.n).padStart(3)} 次  出货 ${String(b.yield).padStart(3)}  出货率 ${b.n ? ((100 * b.yield) / b.n).toFixed(0) : '–'}%  平均可做 ${b.n ? (b.viableSum / b.n).toFixed(2) : '–'}`,
  );
console.log(`\n== ${since} 起按调用台账时间 ==`);
show('从没查过的类目', B.first);
show('以前出过可做的类目', B.everViable);
show('查过、没出过、待核≥4（空手类）', B.flop);
show('查过、没出过、待核<4', B.scannedNoViableFewPicks);
// 只看"这一轮判过品"的（走到看货那步）
const rp = recent.filter((r) => r.reachedProducts);
const y = rp.filter((r) => r.viable > 0).length;
console.log(
  `\n走到判品那步的类目 ${rp.length} 次，其中出可做 ${y} 次（${rp.length ? ((100 * y) / rp.length).toFixed(0) : '–'}%）`,
);
// 最近几轮逐轮
const byRun = new Map();
for (const r of recent) {
  const k = r.at.slice(5, 16);
  if (!byRun.has(k)) byRun.set(k, {scanned: 0, judged: 0, viable: 0});
  const o = byRun.get(k);
  o.scanned += 1;
  if (r.reachedProducts) o.judged += 1;
  o.viable += r.viable;
}
console.log('\n最近各轮（UTC 时刻）：扫几个类目 / 走到判品 / 出可做');
for (const [k, o] of [...byRun].slice(-16))
  console.log(
    `  ${k}   ${String(o.scanned).padStart(2)} / ${String(o.judged).padStart(2)} / ${String(o.viable).padStart(2)}`,
  );
