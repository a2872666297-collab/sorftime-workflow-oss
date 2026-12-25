// audit/light-form-prior.mjs — 离线：类目"长什么样"决定它能不能过轻小件硬线（2026-12-03）
//
// 不调任何接口，只读本目录的原始留痕 demo_raw.jsonl（每次真实调用的回包都在里面）。
// 问的问题：有重量上限的盲扫，该先扫哪一类类目？
//   把每条查过详情的单品，按它所在细分类目的核心名词归类，算两条物理硬线的同时通过率：
//   单件 ≤1kg 且 FBA 履约费占售价 ≤25%（售价落在 $18–55 带内）。
//   垫/衬/杯垫/托盘这类薄软小件明显高于板类、收纳架、收纳筐——这就是盲扫排序分三层的依据。
//
// 样本是"过往查过详情的品"，不是随机抽样：偏向已经扫过的类目。结论只用来排先后，不改任何判定。
// 通过率会随样本增长变化，所以不写进代码和文档，要用时现跑这个脚本。
//
// 用法：node selection-engine/audit/light-form-prior.mjs
import {existsSync} from 'node:fs';
import {readRawLines, rawLogSources} from './raw-log-store.mjs';

const RAW = process.argv[2] ?? 'demo_raw.jsonl';
const PRICE_MIN = 18;
const PRICE_MAX = 55;
const WEIGHT_MAX_KG = 1;
const FEE_SHARE_MAX = 0.25;
const MIN_N = 5; // 一组少于 5 条不下结论，只登记

// 留痕已按日 / 按 run 切成多份：遗留文件不在、切分目录里也没有，才算找不到
if (!existsSync(RAW) && !rawLogSources({rawPath: RAW}).length) {
  console.error(`找不到留痕文件 ${RAW}：换机后请先从 out/backup/ 恢复`);
  process.exit(1);
}

/** 细分类目的核心名词（每一段 & / , 的最后一个实词，单数化），与 category-rules 的 headTokens 同口径 */
const headOf = (name) => {
  const generic = new Set(['accessories', 'accessory', 'products', 'product', 'supplies', 'supply']);
  const out = [];
  for (const seg of String(name)
    .toLowerCase()
    .split(/&|,|\band\b/)) {
    const toks = seg.split(/[^a-z0-9]+/).filter(Boolean);
    for (let i = toks.length - 1; i >= 0; i -= 1) {
      if (generic.has(toks[i]) && i > 0) continue;
      if (generic.has(toks[i])) break;
      out.push(toks[i].replace(/s$/, ''));
      break;
    }
  }
  return out;
};

const asinCat = new Map();
const details = new Map();
// 逐行处理：与原来的 rl.on('line') 同一套逻辑，只是行来源换成统一入口
const onLine = (line) => {
  let j;
  try {
    j = JSON.parse(line);
  } catch {
    return;
  }
  if (j.tool === 'product_search') {
    for (const p of j.response?.data ?? []) {
      if (!p.asin) continue;
      const raw = p.sub_category;
      const sub = Array.isArray(raw?.[0]) ? raw[0][0] : (raw?.[0]?.name ?? raw?.[0]);
      if (sub && !asinCat.has(p.asin)) asinCat.set(p.asin, String(sub));
    }
  }
  if (j.tool === 'product_detail') {
    const d = j.response?.data ?? {};
    // weight_g = 0 是哨兵（没采到），不当成真实的 0
    if (d.asin && Number(d.weight_g) > 0 && Number(d.fba_fee) > 0) {
      details.set(d.asin, {kg: Number(d.weight_g) / 1000, fee: Number(d.fba_fee), price: Number(d.price)});
    }
  }
};
// 读完全部来源再汇总：与原 rl.on('close') 的时机一致（行都处理完了才算）
const summarize = () => {
  const byHead = new Map();
  const byCat = new Map();
  const bump = (map, key, row) =>
    map.set(key, {
      ...(map.get(key) ?? {n: 0, kg: 0, both: 0}),
      n: (map.get(key)?.n ?? 0) + 1,
      kg: (map.get(key)?.kg ?? 0) + row.kg,
      both: (map.get(key)?.both ?? 0) + row.both,
    });
  let inBand = 0;
  for (const [asin, d] of details) {
    const sub = asinCat.get(asin);
    if (!sub || !(d.price >= PRICE_MIN && d.price <= PRICE_MAX)) continue;
    inBand += 1;
    const passKg = d.kg <= WEIGHT_MAX_KG;
    const pass = passKg && d.fee / d.price <= FEE_SHARE_MAX;
    const row = {kg: passKg ? 1 : 0, both: pass ? 1 : 0};
    bump(byHead, headOf(sub)[0] ?? '?', row);
    bump(byCat, sub, row);
  }
  const fmt = (k, v) =>
    `${k.padEnd(16)} n=${String(v.n).padStart(3)}  ≤${WEIGHT_MAX_KG}kg ${String(Math.round((100 * v.kg) / v.n)).padStart(3)}%  同时过 ${String(Math.round((100 * v.both) / v.n)).padStart(3)}%`;
  const table = (title, map) => {
    console.log(`\n== ${title}（n≥${MIN_N}，按同时通过率降序）==`);
    for (const [k, v] of [...map]
      .filter(([, s]) => s.n >= MIN_N)
      .sort((a, b) => b[1].both / b[1].n - a[1].both / a[1].n))
      console.log(fmt(k.slice(0, 16), v));
  };
  console.log(
    `留痕里有详情的单品 ${details.size} 条，其中售价在 $${PRICE_MIN}–${PRICE_MAX} 且能对上细分类目的 ${inBand} 条`,
  );
  table('按核心名词', byHead);
  table('按细分类目', byCat);
};

for await (const line of readRawLines({rawPath: RAW})) onLine(line);
summarize();
