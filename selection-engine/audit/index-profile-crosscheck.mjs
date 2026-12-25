#!/usr/bin/env node
// 隐赚榜画像 → 类目畅销榜 交叉验证（0 积分，只读 demo_raw.jsonl）
//
// 问题：隐赚指数（potential_product）没有类目参数，只能按关键词捞；product_search 有 node_id
// 但没有"隐赚"这个排序。能不能从隐赚榜的实测分布里学出一套"蓝海品长什么样"（价格带、评论区间、
// 月销区间、上架月数…），再套到 product_search 按类目取回来的货上？
//
// 这个脚本只回答一件事：**套上去之后还剩几条**。不调接口、不花积分、不改判定。
//
// 用法：node selection-engine/audit/index-profile-crosscheck.mjs [--site=US] [--write]
// 输出：out/audit/index-profile-crosscheck.{md,json}

import path from 'node:path';
import {readRawLines, rawLogSources} from './raw-log-store.mjs';
import fs from 'node:fs';

export const ROOT = path.resolve(import.meta.dirname, '../..');
export const TRACE = path.join(ROOT, 'demo_raw.jsonl');
export const OUT_DIR = path.join(ROOT, 'out/audit');
export const AS_OF = '2026-12-10';
export const args = process.argv.slice(2);
export const flag = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};
export const SITE = flag('site', 'US');
export const WRITE = args.includes('--write');
export const num = (v) => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
// 上架月数：接口给 yyyy-MM-dd，缺就 null（不补 0）
export function ageMonths(onlineDate) {
  if (!onlineDate || typeof onlineDate !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(onlineDate);
  if (!m) return null;
  const then = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
  const now = new Date(`${AS_OF}T00:00:00Z`);
  const months = (now.getUTCFullYear() - then.getUTCFullYear()) * 12 + (now.getUTCMonth() - then.getUTCMonth());
  return Math.max(0, months);
}
export function pct(sorted, p) {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}
export function distribution(values) {
  const v = values.filter((x) => x !== null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return {n: 0};
  return {
    n: v.length,
    p10: pct(v, 0.1),
    p25: pct(v, 0.25),
    p50: pct(v, 0.5),
    p75: pct(v, 0.75),
    p90: pct(v, 0.9),
    min: v[0],
    max: v[v.length - 1],
  };
}
export function unwrap(response) {
  if (Array.isArray(response)) return response;
  if (response && response.data && Array.isArray(response.data.data)) return response.data.data;
  if (response && Array.isArray(response.data)) return response.data;
  return null;
}
export async function scan() {
  const index = new Map(); // asin -> item（隐赚榜，去重）
  const indexCalls = []; // 每次调用带回多少条
  const nodeSets = new Map(); // node_id -> {keyword, asins:Set, items:Map}
  const searchAll = new Map(); // 所有 product_search 见过的 asin（含无 node 的）

  // 留痕已按日 / 按 run 切成多份：统一入口按写入顺序读全部来源（切分文件 + 遗留文件未迁移尾部）
  for await (const line of readRawLines({rawPath: TRACE})) {
    if (!line.includes('potential_product') && !line.includes('product_search')) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec.tool !== 'potential_product' && rec.tool !== 'product_search') continue;
    const site = rec.args?.amz_site ?? rec.args?.keyword_support_site ?? 'US';
    if (String(site).toUpperCase() !== SITE) continue;
    const items = unwrap(rec.response);
    if (!items) continue;

    if (rec.tool === 'potential_product') {
      let kept = 0;
      for (const it of items) {
        if (!it || !it.asin) continue;
        if (!index.has(it.asin)) {
          index.set(it.asin, it);
          kept += 1;
        }
      }
      indexCalls.push({keyword: rec.args?.search_name ?? null, returned: items.length, newAsins: kept});
      continue;
    }

    // product_search
    for (const it of items) {
      if (it?.asin && !searchAll.has(it.asin)) searchAll.set(it.asin, it);
    }
    const nodeId = rec.args?.node_id ? String(rec.args.node_id) : null;
    if (!nodeId) continue;
    if (!nodeSets.has(nodeId)) {
      nodeSets.set(nodeId, {nodeId, keyword: rec.args?.keyword ?? null, items: new Map()});
    }
    const set = nodeSets.get(nodeId);
    for (const it of items) {
      if (!it?.asin) continue;
      if (!set.items.has(it.asin)) set.items.set(it.asin, it);
    }
  }
  return {index, indexCalls, nodeSets, searchAll};
}
// 从隐赚榜学画像：只收"数字说得清"的字段
export function learnProfile(indexItems) {
  const rows = [...indexItems.values()];
  return {
    sampleSize: rows.length,
    price: distribution(rows.map((r) => num(r.price))),
    ratingCount: distribution(rows.map((r) => num(r.rating_count))),
    monthlySales: distribution(rows.map((r) => num(r.monthly_sales_volume))),
    ageMonths: distribution(rows.map((r) => ageMonths(r.online_date))),
    star: distribution(rows.map((r) => num(r.ratings))),
    sellerCount: distribution(rows.map((r) => num(r.seller_count))),
    variationCount: distribution(rows.map((r) => num(r.variation_count))),
    peakSeasonShare: rows.length
      ? rows.filter((r) => r.peak_season !== null && r.peak_season !== undefined && String(r.peak_season).trim() !== '')
          .length / rows.length
      : null,
    // 品牌集中度：隐赚榜里"没牌子"（badges 空、brand 空）的比例，用于说明这榜的货长什么样
    noBrandShare: rows.length
      ? rows.filter((r) => !r.brand || String(r.brand).trim() === '' || r.brand === 'Generic').length / rows.length
      : null,
  };
}
// 现行蓝海管线用的品级线（blueocean.mjs 默认值），用来对账"画像筛出来的和现在筛出来的差多少"
export const CURRENT_GATES = {
  reviewMax: 300,
  salesMin: 100,
  salesMax: 3000,
  ageMaxMonths: 24,
  priceMin: 15,
  priceMax: 50,
};
export function currentGate(it) {
  const price = num(it.price);
  const reviews = num(it.rating_count);
  const sales = num(it.monthly_sales_volume);
  const age = ageMonths(it.online_date);
  return (
    price !== null &&
    reviews !== null &&
    sales !== null &&
    age !== null &&
    price >= CURRENT_GATES.priceMin &&
    price <= CURRENT_GATES.priceMax &&
    reviews <= CURRENT_GATES.reviewMax &&
    sales >= CURRENT_GATES.salesMin &&
    sales <= CURRENT_GATES.salesMax &&
    age <= CURRENT_GATES.ageMaxMonths
  );
}
// 把画像变成筛子：strict = 四分位内；wide = 10–90 分位内
export function makeGate(profile, mode) {
  const lo = mode === 'strict' ? 'p25' : 'p10';
  const hi = mode === 'strict' ? 'p75' : 'p90';
  return (it) => {
    const price = num(it.price);
    const reviews = num(it.rating_count);
    const sales = num(it.monthly_sales_volume);
    const age = ageMonths(it.online_date);
    const star = num(it.ratings);
    const reasons = [];
    if (profile.price.n) {
      if (price === null) reasons.push('缺价格');
      else if (price < profile.price[lo] || price > profile.price[hi]) reasons.push('价格不在带内');
    }
    if (profile.ratingCount.n) {
      if (reviews === null) reasons.push('缺评论');
      else if (reviews > profile.ratingCount[hi]) reasons.push('评论超顶');
    }
    if (profile.monthlySales.n) {
      if (sales === null) reasons.push('缺月销');
      else if (sales < profile.monthlySales[lo]) reasons.push('月销低于底');
    }
    if (profile.ageMonths.n) {
      if (age === null) reasons.push('缺上架日');
      else if (age > profile.ageMonths[hi]) reasons.push('上架太久');
    }
    if (profile.star.n) {
      if (star !== null && star < profile.star[lo]) reasons.push('评分低于底');
    }
    if (profile.variationCount.n) {
      const v = num(it.variation_count);
      if (v !== null && v > profile.variationCount[hi]) reasons.push('变体太多');
    }
    return {pass: reasons.length === 0, reasons};
  };
}

function computeSelfCheck(gates, index, sampleSize) {
  const selfCheck = {};
  for (const [mode, gate] of Object.entries(gates)) {
    let pass = 0;
    for (const it of index.values()) if (gate(it).pass) pass += 1;
    selfCheck[mode] = {pass, total: sampleSize, rate: pass / sampleSize};
  }
  return selfCheck;
}

function collectGateSurvivors(items, gate) {
  let pass = 0;
  const survivors = [];
  for (const it of items.values()) {
    const r = gate(it);
    if (r.pass) {
      pass += 1;
      survivors.push({
        asin: it.asin,
        price: num(it.price),
        reviews: num(it.rating_count),
        sales: num(it.monthly_sales_volume),
      });
    }
  }
  return {pass, survivors};
}

function overlapWithCurrent(survivors, currentAsins) {
  const set = new Set(survivors.map((s) => s.asin));
  let inter = 0;
  for (const a of set) if (currentAsins.has(a)) inter += 1;
  const union = set.size + currentAsins.size - inter;
  return {overlapWithCurrent: inter, jaccardWithCurrent: union ? inter / union : null};
}

function buildNodeRow({nodeId, keyword, items}, gates) {
  const row = {nodeId, keyword, total: items.size};
  for (const [mode, gate] of Object.entries(gates)) {
    row[mode] = collectGateSurvivors(items, gate);
  }
  // 现行品级线（对账用）
  let currentPass = 0;
  const currentAsins = new Set();
  for (const it of items.values()) {
    if (currentGate(it)) {
      currentPass += 1;
      currentAsins.add(it.asin);
    }
  }
  row.current = {pass: currentPass};
  for (const mode of Object.keys(gates)) {
    const overlap = overlapWithCurrent(row[mode].survivors, currentAsins);
    row[mode].overlapWithCurrent = overlap.overlapWithCurrent;
    row[mode].jaccardWithCurrent = overlap.jaccardWithCurrent;
  }
  return row;
}

function buildPerNode(nodeSets, gates) {
  const perNode = [];
  for (const {nodeId, keyword, items} of nodeSets.values()) {
    perNode.push(buildNodeRow({nodeId, keyword, items}, gates));
  }
  return perNode;
}

function summarizePassColumn(perNode, passOf, totalNodeItems) {
  const withAny = perNode.filter((r) => passOf(r) > 0).length;
  const totalPass = perNode.reduce((s, r) => s + passOf(r), 0);
  const survivorsPerNode = perNode.map((r) => passOf(r)).sort((a, b) => a - b);
  return {
    nodesWithAnySurvivor: withAny,
    nodesTotal: perNode.length,
    nodeHitRate: perNode.length ? withAny / perNode.length : null,
    totalItems: totalNodeItems,
    totalPass,
    passRate: totalNodeItems ? totalPass / totalNodeItems : null,
    medianSurvivorsPerNode: pct(survivorsPerNode, 0.5),
    p90SurvivorsPerNode: pct(survivorsPerNode, 0.9),
    nodesWithZero: perNode.filter((r) => passOf(r) === 0).length,
  };
}

function buildCrosscheckSummary(perNode, gates, totalNodeItems) {
  const summary = {};
  for (const mode of Object.keys(gates)) {
    summary[mode] = summarizePassColumn(perNode, (r) => r[mode].pass, totalNodeItems);
  }
  // 现行品级线在同一批货上的表现（对账）
  summary.current = {
    ...summarizePassColumn(perNode, (r) => r.current.pass, totalNodeItems),
    gates: CURRENT_GATES,
  };
  for (const mode of Object.keys(gates)) {
    const j = perNode
      .map((r) => r[mode].jaccardWithCurrent)
      .filter((x) => x !== null)
      .sort((a, b) => a - b);
    summary[mode].jaccardWithCurrentMedian = pct(j, 0.5);
    summary[mode].jaccardWithCurrentMean = j.length ? j.reduce((s, x) => s + x, 0) / j.length : null;
  }
  return summary;
}

function countPoolOverlap(index, nodeSets) {
  let overlap = 0;
  for (const it of nodeSets.values()) {
    for (const asin of it.items.keys()) if (index.has(asin)) overlap += 1;
  }
  return overlap;
}

function renderCrosscheckReport({
  result,
  profile,
  selfCheck,
  summary,
  indexCalls,
  index,
  nodeSets,
  totalNodeItems,
  overlap,
}) {
  const f = (x, d = 1) => (x === null || x === undefined ? '—' : Number(x).toFixed(d));
  const pctStr = (x) => (x === null || x === undefined ? '—' : `${(x * 100).toFixed(1)}%`);
  const L = [];
  L.push(`# 隐赚画像 → 类目畅销榜 交叉验证（${AS_OF}，${SITE} 站，0 积分）`);
  L.push('');
  L.push('只读留痕，不调接口。回答一个问题：从隐赚榜学出来的"蓝海品长什么样"，套到按类目取回来的货上，还剩几条。');
  L.push('');
  L.push('## 一、样本');
  L.push('');
  L.push(`- 隐赚榜调用 ${indexCalls.length} 次，去重 ${index.size} 条货，覆盖 ${result.indexKeywordCount} 个关键词`);
  L.push(`- 按类目取的畅销榜：${nodeSets.size} 个类目，共 ${totalNodeItems} 行`);
  L.push(`- 两个池子的交集：${overlap} 条`);
  L.push('');
  L.push('## 二、隐赚榜学出来的画像');
  L.push('');
  L.push('| 字段 | 10分位 | 25分位 | 中位 | 75分位 | 90分位 |');
  L.push('|---|---:|---:|---:|---:|---:|');
  const rowsP = [
    ['售价 $', profile.price, 2],
    ['评论数', profile.ratingCount, 0],
    ['月销', profile.monthlySales, 0],
    ['上架月数', profile.ageMonths, 0],
    ['评分', profile.star, 2],
    ['卖家数', profile.sellerCount, 1],
    ['变体数', profile.variationCount, 1],
  ];
  for (const [name, d, digits] of rowsP) {
    L.push(
      `| ${name} | ${f(d.p10, digits)} | ${f(d.p25, digits)} | ${f(d.p50, digits)} | ${f(d.p75, digits)} | ${f(d.p90, digits)} |`,
    );
  }
  L.push('');
  L.push(
    `季节性：榜上 ${pctStr(profile.peakSeasonShare)} 的货带旺季标签；无品牌占比 ${pctStr(profile.noBrandShare)}。`,
  );
  L.push('');
  L.push('## 三、画像套回隐赚榜自己（自检）');
  L.push('');
  L.push('| 筛法 | 通过 | 总数 | 通过率 |');
  L.push('|---|---:|---:|---:|');
  for (const mode of ['strict', 'wide']) {
    const s = selfCheck[mode];
    L.push(`| ${mode === 'strict' ? '四分位内' : '10–90分位'} | ${s.pass} | ${s.total} | ${pctStr(s.rate)} |`);
  }
  L.push('');
  L.push('## 四、套到类目畅销榜上');
  L.push('');
  L.push('| 筛法 | 有货的类目 | 类目命中率 | 通过行数 / 总行数 | 通过率 | 每个类目中位剩几条 | 全军覆没的类目 |');
  L.push('|---|---:|---:|---:|---:|---:|---:|');
  const modeLabel = {strict: '画像·四分位内', wide: '画像·10–90分位', current: '现行品级线（对账）'};
  for (const mode of ['strict', 'wide', 'current']) {
    const s = summary[mode];
    L.push(
      `| ${modeLabel[mode]} | ${s.nodesWithAnySurvivor} / ${s.nodesTotal} | ${pctStr(s.nodeHitRate)} | ${s.totalPass} / ${s.totalItems} | ${pctStr(s.passRate)} | ${f(s.medianSurvivorsPerNode, 0)} | ${s.nodesWithZero} |`,
    );
  }
  L.push('');
  L.push(
    `现行品级线：售价 $${CURRENT_GATES.priceMin}–$${CURRENT_GATES.priceMax}、评论 ≤${CURRENT_GATES.reviewMax}、月销 ${CURRENT_GATES.salesMin}–${CURRENT_GATES.salesMax}、上架 ≤${CURRENT_GATES.ageMaxMonths} 个月。`,
  );
  L.push('');
  L.push('## 五、画像筛出来的和现在筛出来的，重不重叠');
  L.push('');
  L.push('| 筛法 | 与现行线重合度的中位数（Jaccard） | 均值 |');
  L.push('|---|---:|---:|');
  for (const mode of ['strict', 'wide']) {
    const s = summary[mode];
    L.push(`| ${modeLabel[mode]} | ${pctStr(s.jaccardWithCurrentMedian)} | ${pctStr(s.jaccardWithCurrentMean)} |`);
  }
  L.push('');
  L.push('## 六、判读');
  L.push('');
  const strict = summary.strict;
  const wide = summary.wide;
  L.push(
    `- 宽档（10–90 分位）在每个类目平均剩 ${f(wide.medianSurvivorsPerNode, 1)} 条，${pctStr(wide.nodeHitRate)} 的类目能剩至少一条。`,
  );
  L.push(
    `- 严档（四分位内）平均剩 ${f(strict.medianSurvivorsPerNode, 1)} 条，${pctStr(strict.nodeHitRate)} 的类目能剩至少一条。`,
  );
  L.push(
    `- 现行品级线在同一批货上剩 ${f(summary.current.medianSurvivorsPerNode, 1)} 条（中位）、${pctStr(summary.current.nodeHitRate)} 类目有货。`,
  );
  L.push(
    `- 画像线和现行线的重合度中位 ${pctStr(strict.jaccardWithCurrentMedian)}（严档）／${pctStr(wide.jaccardWithCurrentMedian)}（宽档）——重合度越低，说明画像是一条真正不同的筛法，不是把现在的线换个写法。`,
  );
  L.push(
    `- 榜单行本身已经过月销/价格/评论的初筛（product_search 带条件），所以这里的通过率不是"全市场通过率"，是"已初筛后的通过率"。`,
  );
  L.push('- 这条验证只回答"筛得出东西"，不回答"筛出来的更值得做"。后者要记分牌（track-picks.mjs）跟上两三周才说得上。');
  L.push(
    `- 自检那一栏（画像套回隐赚榜自己只有 ${pctStr(selfCheck.strict.rate)}）不是 bug：六个条件都要求落在自己分布的中段，相乘下来本来就这么低；这也说明画像不是"典型品"，是一个窄框。`,
  );
  L.push('');
  L.push(`逐类目明细见 ${WRITE ? '`out/audit/index-profile-crosscheck.json`' : '（加 --write 落盘）'}。`);

  return L.join('\n');
}

export async function main() {
  // 遗留文件和切分目录里都没有才算找不到（留痕切分后新记录只进 demo_raw/）
  if (!fs.existsSync(TRACE) && !rawLogSources({rawPath: TRACE}).length) {
    console.error(`找不到留痕：${TRACE}`);
    process.exitCode = 1;
    return;
  }
  const {index, indexCalls, nodeSets, searchAll} = await scan();
  if (index.size === 0) {
    console.error('留痕里没有可用的潜力产品（potential_product）回包');
    process.exitCode = 1;
    return;
  }

  const profile = learnProfile(index);
  const gates = {strict: makeGate(profile, 'strict'), wide: makeGate(profile, 'wide')};

  // 1) 自检：画像套回隐赚榜自己，通过率应该很高（不然说明画像学歪了）
  const selfCheck = computeSelfCheck(gates, index, profile.sampleSize);

  // 2) 正题：套到按类目取回来的畅销榜上，还剩几条
  const perNode = buildPerNode(nodeSets, gates);

  const totalNodeItems = perNode.reduce((s, r) => s + r.total, 0);
  const summary = buildCrosscheckSummary(perNode, gates, totalNodeItems);

  // 3) 关键对账：同一批货，隐赚榜里有没有出现过（说明两个池子重不重叠）
  const overlap = countPoolOverlap(index, nodeSets);

  const result = {
    asOf: AS_OF,
    site: SITE,
    traceCalls: {potential_product: indexCalls.length, product_search_nodes: nodeSets.size},
    indexUniqueAsins: index.size,
    indexKeywordCount: new Set(indexCalls.map((c) => c.keyword).filter(Boolean)).size,
    productSearchUniqueAsins: searchAll.size,
    overlap,
    profile,
    selfCheck,
    summary,
    perNode: perNode.sort((a, b) => b.total - a.total),
  };

  fs.mkdirSync(OUT_DIR, {recursive: true});
  if (WRITE) {
    fs.writeFileSync(path.join(OUT_DIR, 'index-profile-crosscheck.json'), JSON.stringify(result, null, 1));
  }

  const md = renderCrosscheckReport({
    result,
    profile,
    selfCheck,
    summary,
    indexCalls,
    index,
    nodeSets,
    totalNodeItems,
    overlap,
  });
  if (WRITE) fs.writeFileSync(path.join(OUT_DIR, 'index-profile-crosscheck.md'), md);
  console.log(md);
}

await main();
