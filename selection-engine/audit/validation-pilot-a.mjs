// 2026-12-16 A 目标 pilot：5–7 月基线 → 7 月末决策 → 8–10 月结果
// 预注册：docs/validation/prereg-A-market-2026-07-pilot-v1.json（冻结）
import fs from 'node:fs';
const {startRun, stats} = await import('../platforms/core/budget.mjs');
const {createSource} = await import('../backtest/source.mjs');
const prer = JSON.parse(fs.readFileSync('docs/validation/prereg-A-market-2026-07-pilot-v1.json', 'utf8'));
startRun({
  label: `audit:${prer.experiment_id}`,
  maxCalls: prer.budget.max_calls,
  platform: 'amazon',
  approveCredits: true,
});
const source = createSource({site: 'US'});
const MONTHS_BASE = prer.data.baseline_months;
const MONTHS_OUT = prer.data.outcome_months;
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const round = (x, d = 2) => (x === null || x === undefined ? null : Math.round(x * 10 ** d) / 10 ** d);
const ageMonths = (onlineDate) => {
  if (!onlineDate) return null;
  const t = Date.parse(onlineDate);
  if (!Number.isFinite(t)) return null;
  return round((Date.UTC(2026, 6, 31) - t) / (30.44 * 24 * 3600 * 1000), 1);
};

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ---- 1) 取数：7 月快照 4 页（评论≤500） + 每个品的月销走势（含 5–10 月）----
const cats = [];
for (const cat of prer.data.categories) {
  const pool = await source.fetchHistoryPool({
    month: '2026-07',
    nodeId: cat.node_id,
    pages: 4,
    filters: {comment_count_range_max: 500},
  });
  console.log(
    `[pilot] ${cat.name} pool ok=${pool.ok} rows=${pool.rows.length} pages=${pool.pagesFetched}/${pool.pageCount}`,
  );
  const rows = [];
  const notes = [];
  for (const r of pool.rows) {
    let trend;
    try {
      trend = await source.fetchTrend(r.asin, 'SalesVolume');
    } catch (e) {
      notes.push(`${r.asin} trend 异常 ${String(e.message ?? e).slice(0, 80)}`);
      continue;
    }
    if (!trend?.ok) {
      notes.push(`${r.asin} ${trend?.note ?? '走势无效'}`);
      continue;
    }
    const map = new Map(trend.points.map((p) => [p.month, p.value]));
    const baseVals = MONTHS_BASE.map((m) => map.get(m));
    const outVals = MONTHS_OUT.map((m) => map.get(m));
    if (baseVals.some((v) => v === undefined || v === null) || outVals.some((v) => v === undefined || v === null)) {
      notes.push(`${r.asin} 缺月（base=${baseVals.join(',')} out=${outVals.join(',')}）`);
      continue;
    }
    const avgSales = mean(baseVals);
    const avgFuture = mean(outVals);
    if (!(avgSales > 0)) {
      notes.push(`${r.asin} 基期均值为 0`);
      continue;
    }
    rows.push({
      asin: r.asin,
      title: r.title,
      brand: r.brand,
      avgSales: round(avgSales),
      avgFuture: round(avgFuture),
      monthSales: baseVals,
      outSales: outVals,
      reviewCount: r.reviewCount,
      star: r.star,
      priceUsd: r.priceSource === 'derived' ? r.price : null,
      priceSource: r.priceSource,
      onlineDate: r.onlineDate ?? null,
      ageMonths: ageMonths(r.onlineDate),
      baseValuesRaw: baseVals,
      outValuesRaw: outVals,
    });
  }
  cats.push({
    ...cat,
    pool: {rows: pool.rows.length, pagesFetched: pool.pagesFetched, pageCount: pool.pageCount},
    rows,
    notes,
  });
}
console.log('[pilot] fetched; calls', stats().calls ?? stats());

// ---- 2) 类目内：G_c、相对增长、百分位、A 门槛、组 ----
function evaluate(cat, index) {
  const rows = cat.rows;
  const G = rows.reduce((s, r) => s + r.avgFuture, 0) / rows.reduce((s, r) => s + r.avgSales, 0);
  for (const r of rows) {
    r.growth = r.avgFuture / r.avgSales;
    r.rel = r.growth / G;
    r.changePct = round((r.growth - 1) * 100, 1);
  }
  const sorted = [...rows].sort((a, b) => b.rel - a.rel);
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1].rel === sorted[i].rel) j += 1;
    const avgRank = (i + 1 + j + 1) / 2;
    for (let k = i; k <= j; k += 1) sorted[k].percentile = round((100 * (avgRank - 0.5)) / sorted.length, 2);
    i = j + 1;
  }
  // 现行 6 字段门，按 baseline 口径
  const failCount = {};
  for (const r of rows) {
    const fails = [];
    const price = r.priceUsd;
    const checks = [
      ['月销低于下限', r.avgSales < 100],
      ['评论数超上限', r.reviewCount === null || r.reviewCount > 500],
      ['评分低于下限', r.star !== null && r.star < 4],
      ['售价低于下限', price !== null && price < 15],
      ['售价超上限', price !== null && price > 40],
      ['月销售额低于下限', price !== null && r.avgSales * price < 3000],
    ];
    for (const [label, failed] of checks) if (failed) fails.push(label);
    if (r.star === null) fails.push('评分没采到');
    if (price === null) fails.push('售价没采到');
    r.gateFail = fails;
    r.gatePass = fails.length === 0;
    for (const f of fails) failCount[f] = (failCount[f] ?? 0) + 1;
  }
  const A = rows.filter((r) => r.gatePass);
  const N = A.length;
  const features = ['avgSales', 'reviewCount', 'priceUsd', 'star', 'ageMonths'];
  const B = N ? [...rows].sort((a, b) => b.avgSales - a.avgSales).slice(0, N) : [];
  // C：从同池（含 A）无放回随机抽 N，重复 200 次
  const rng = makeRng(20260731 + index);
  const Cmeans = [];
  let overlapSum = 0;
  if (N) {
    for (let rep = 0; rep < 200; rep += 1) {
      const pool = [...rows];
      for (let i = pool.length - 1; i > 0; i -= 1) {
        const j = Math.floor(rng() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      const picked = pool.slice(0, N);
      Cmeans.push(mean(picked.map((r) => r.percentile)));
      overlapSum += picked.filter((r) => r.gatePass).length;
    }
  }
  // D：非 A 1:1 不放回最近邻，按 A+非A 合并标准差 z-score
  const poolD = rows.filter((r) => !r.gatePass && features.every((f) => Number.isFinite(r[f])));
  const Acomplete = A.filter((r) => features.every((f) => Number.isFinite(r[f])));
  const allForSd = [...Acomplete, ...poolD];
  const statsBy = {};
  for (const f of features) {
    const vals = allForSd.map((r) => r[f]);
    const m = mean(vals);
    const sd = Math.sqrt(vals.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, vals.length - 1)) || 1;
    statsBy[f] = {m, sd};
  }
  const z = (r, f) => (r[f] - statsBy[f].m) / statsBy[f].sd;
  const used = new Set();
  const D = [];
  for (const a of [...Acomplete].sort((x, y) => y.avgSales - x.avgSales)) {
    let best = null;
    let bestD = Infinity;
    for (const c of poolD) {
      if (used.has(c.asin)) continue;
      const d = Math.sqrt(features.reduce((s, f) => s + (z(a, f) - z(c, f)) ** 2, 0));
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    if (best) {
      used.add(best.asin);
      D.push({a, d: best, dist: round(bestD, 2)});
    }
  }
  const smd = (arrA, arrB, f) => {
    const ma = mean(arrA.map((r) => r[f]));
    const mb = mean(arrB.map((r) => r[f]));
    const va = arrA.reduce((s, r) => s + (r[f] - ma) ** 2, 0) / Math.max(1, arrA.length - 1);
    const vb = arrB.reduce((s, r) => s + (r[f] - mb) ** 2, 0) / Math.max(1, arrB.length - 1);
    const sd = Math.sqrt((va + vb) / 2) || 1;
    return round((ma - mb) / sd, 2);
  };
  const nonAcomplete = poolD;
  const balanceBefore = Object.fromEntries(features.map((f) => [f, smd(Acomplete, nonAcomplete, f)]));
  const balanceAfter = Object.fromEntries(
    features.map((f) => [
      f,
      smd(
        Acomplete,
        D.map((x) => x.d),
        f,
      ),
    ]),
  );
  return {
    G: round(G, 4),
    failCount,
    A,
    B,
    Cmeans,
    Cmean: round(mean(Cmeans)),
    Coverlap: round(overlapSum / Math.max(1, 200 * N), 3),
    D,
    Acomplete,
    balanceBefore,
    balanceAfter,
    features,
  };
}

const results = [];
for (let i = 0; i < cats.length; i += 1) {
  const cat = cats[i];
  const ev = evaluate(cat, i);
  results.push({cat, ev});
  console.log(
    `\n[pilot] ${cat.name} eligible=${cat.rows.length} G=${ev.G} |A|=${ev.A.length} |B|=${ev.B.length} |D|=${ev.D.length} Cmean=${ev.Cmean}`,
  );
  console.log('  fails', ev.failCount);
  console.log('  balanceBefore', ev.balanceBefore, 'balanceAfter', ev.balanceAfter);
}

function summarize(rows) {
  if (!rows.length) return {n: 0};
  const ps = rows.map((r) => r.percentile);
  const sorted = [...ps].sort((a, b) => a - b);
  const median =
    sorted.length % 2
      ? sorted[(sorted.length - 1) / 2]
      : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  return {
    n: rows.length,
    meanPercentile: round(mean(ps)),
    medianPercentile: round(median),
    up20: round((rows.filter((r) => r.changePct >= 20).length / rows.length) * 100, 1),
    avgChangePct: round(mean(rows.map((r) => r.changePct))),
    medianChangePct: round([...rows].map((r) => r.changePct).sort((a, b) => a - b)[Math.floor(rows.length / 2)]),
    topQuartileShare: round((rows.filter((r) => r.percentile >= 75).length / rows.length) * 100, 1),
  };
}

function bootstrapDiff(aRows, bRows, {B = 2000, seed = 1} = {}) {
  if (!aRows.length || !bRows.length) return null;
  const rng = makeRng(seed);
  const draw = (arr) => arr.map(() => arr[Math.floor(rng() * arr.length)]);
  const diffs = [];
  for (let i = 0; i < B; i += 1)
    diffs.push(mean(draw(aRows).map((r) => r.percentile)) - mean(draw(bRows).map((r) => r.percentile)));
  diffs.sort((x, y) => x - y);
  return {mean: round(mean(diffs)), lo: round(diffs[Math.floor(B * 0.025)]), hi: round(diffs[Math.floor(B * 0.975)])};
}

const summary = [];
for (const {cat, ev} of results) {
  const Drows = ev.D.map((x) => x.d);
  const CrowsMean = ev.Cmean;
  summary.push({
    node: cat.node_id,
    name: cat.name,
    pool: cat.pool,
    outcomes: cat.rows.length,
    notes: cat.notes.length,
    G: ev.G,
    groups: {
      A: summarize(ev.A),
      B: summarize(ev.B),
      C: {n: ev.A.length, meanPercentile: CrowsMean, overlapWithA: ev.Coverlap},
      D: summarize(Drows),
    },
    diffs: {
      A_minus_B: bootstrapDiff(ev.A, ev.B, {seed: 11}),
      A_minus_D: bootstrapDiff(ev.A, Drows, {seed: 12}),
    },
    balance: {before: ev.balanceBefore, after: ev.balanceAfter},
    failCount: ev.failCount,
    matched: ev.D.length,
    unmatchedA: ev.A.length - ev.D.length,
  });
  console.log(`\n== ${cat.name} ==`);
  console.log(JSON.stringify(summary.at(-1), null, 1));
}
const outDir = 'out/validation/experiments/A-market-2026-07-pilot-v1';
fs.mkdirSync(outDir, {recursive: true});
const payload = {
  experiment_id: prer.experiment_id,
  generatedAt: new Date().toISOString(),
  prereg: 'docs/validation/prereg-A-market-2026-07-pilot-v1.json',
  summary,
  data: results.map(({cat}) => ({node: cat.node_id, name: cat.name, rows: cat.rows, notes: cat.notes, pool: cat.pool})),
};
fs.writeFileSync(`${outDir}/result.json`, JSON.stringify(payload, null, 1));
// 简版 md
const md = [
  '# A 目标 pilot：5–7 月基线 → 8–10 月结果（2026-12-16）',
  '',
  `预注册：${prer.experiment_id}（冻结）。两个类目、只取 7 月快照前 4 页评论≤500，不是全类目；pilot 不是最终验收。`,
  '',
];
for (const s of summary) {
  md.push(
    `## ${s.name}（${s.node}）`,
    '',
    `- 池 ${s.pool.rows} 行（${s.pool.pagesFetched}/${s.pool.pageCount} 页）；有效走势 ${s.outcomes}；缺失 ${s.notes}`,
    `- G_c=${s.G}；A=${s.groups.A.n}，B=${s.groups.B.n}，C 均值=${s.groups.C.meanPercentile}，D=${s.groups.D.n}（未匹配 A ${s.unmatchedA}）`,
  );
  md.push(
    '',
    '| 组 | n | 平均百分位 | 中位 | 上涨≥20% | 平均涨跌 | 前 25% 占比 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  );
  for (const k of ['A', 'B', 'D']) {
    const g = s.groups[k];
    md.push(
      `| ${k} | ${g.n} | ${g.meanPercentile} | ${g.medianPercentile} | ${g.up20}% | ${g.avgChangePct}% | ${g.topQuartileShare}% |`,
    );
  }
  md.push(`| C（200 次均值） | ${s.groups.C.n} | ${s.groups.C.meanPercentile} | — | — | — | — |`);
  md.push('', `- 差（平均百分位）：A−B ${JSON.stringify(s.diffs.A_minus_B)}；A−D ${JSON.stringify(s.diffs.A_minus_D)}`);
  md.push(
    `- 匹配前 SMD ${JSON.stringify(s.balance.before)}`,
    `- 匹配后 SMD ${JSON.stringify(s.balance.after)}`,
    `- 门失败计数 ${JSON.stringify(s.failCount)}`,
    '',
  );
}
fs.writeFileSync(`${outDir}/report.md`, md.join('\n') + '\n');
console.log('\nwrote', outDir);
