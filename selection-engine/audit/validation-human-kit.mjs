// 生成人工盲测候选包（基于 A 目标 pilot 的 7 月快照数据；不给参与者看未来结果）
import fs from 'node:fs';
const j = JSON.parse(fs.readFileSync('out/validation/experiments/A-market-2026-07-pilot-v1/result.json', 'utf8'));
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
const shuffle = (arr, r) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const k = Math.floor(r() * (i + 1));
    [a[i], a[k]] = [a[k], a[i]];
  }
  return a;
};
const r = rng(20261216);
const picked = [];
for (const c of j.data) {
  const rows = [...c.rows].sort((a, b) => a.avgSales - b.avgSales);
  const n = rows.length;
  const strata = [
    rows.slice(0, Math.floor(n / 3)),
    rows.slice(Math.floor(n / 3), Math.floor((2 * n) / 3)),
    rows.slice(Math.floor((2 * n) / 3)),
  ];
  const need = [4, 3, 3];
  strata.forEach((s, i) =>
    picked.push(
      ...shuffle(s, r)
        .slice(0, need[i])
        .map((x) => ({...x, category: c.name, node: c.node})),
    ),
  );
}
const shuffled = shuffle(picked, rng(8888));
const sheet = [];
const key = [];
shuffled.forEach((x, i) => {
  const code = `H${String(i + 1).padStart(2, '0')}`;
  sheet.push({
    code,
    category: x.category,
    title: x.title,
    brand: x.brand ?? null,
    price_usd: x.priceUsd,
    review_count: x.reviewCount,
    star: x.star,
    avg_monthly_sales_may_jul: Math.round(x.avgSales),
    avg_monthly_revenue_usd_may_jul: x.priceUsd ? Math.round(x.avgSales * x.priceUsd) : null,
    online_date: x.onlineDate,
    age_months: x.ageMonths,
    data_notes:
      'price_usd 由 2026-07 快照 monthly_sales_amount/monthly_sales_volume 反推；月销为 2026-05–07 月均值；数据时点 2026-07-31。',
  });
  key.push({
    code,
    asin: x.asin,
    category: x.category,
    node: x.node,
    gatePass_A: x.gatePass,
    gateFail: x.gateFail,
    avgSales: x.avgSales,
    priceUsd: x.priceUsd,
    reviewCount: x.reviewCount,
    star: x.star,
    ageMonths: x.ageMonths,
    futureAvg: x.avgFuture,
    changePct: x.changePct,
    percentile: x.percentile,
    relGrowth: x.rel,
  });
});
fs.mkdirSync('docs/validation/human-test', {recursive: true});
fs.writeFileSync(
  'docs/validation/human-test/candidate-sheet.json',
  JSON.stringify(
    {
      snapshot_date: '2026-07-31',
      generated_for: 'human benchmark (blind)',
      note: '仅含决策时点信息；不含未来结果/算法分组',
      candidates: sheet,
    },
    null,
    1,
  ) + '\n',
);
fs.writeFileSync(
  'docs/validation/human-test/key.json',
  JSON.stringify({secret: true, note: '仅分析者使用，不能发给参与者', snapshot_date: '2026-07-31', key}, null, 1) +
    '\n',
);
console.log(
  'picked',
  sheet.length,
  'per category',
  Object.fromEntries(
    [...new Set(sheet.map((s) => s.category))].map((cat) => [cat, sheet.filter((s) => s.category === cat).length]),
  ),
);
