// audit/backtest-screen.mjs — 单类目批量回测"筛选线有没有区分力"。
//
// 做法：把时间拨到某个历史月份，用当时的商品快照重建候选池，按今天的筛选题分组，再看后来几个月的月销。
// 两条对照，回答两个问题：
//   1) 评论线：当时评论少的品（≤lo-max）后来是不是比评论多的（lo-max+1..hi-max）走得好？
//   2) 价格线：在低评论池里，售价落在价带内的品后来是不是比价带外的好？
//
// 口径与限制（必须一起读）：
//   · 历史快照 price=0（没存价格），售价用 月销额 ÷ 月销量 折算，标"折算"。
//   · 只用当时能拿到的字段（月销、评论、星级、子类目、上架时间）；广告、卖家画像、类目余量没有历史，测不了。
//   · 结果窗口取"出题月 + N 个月"的月销；链接没了/没有月点记"缺"，不算 0。
//   · 每类目每池取 1 页（20 条）；分类按快照行的 sub_category 节点号过滤，去掉混进来的不相关品。
//   · 比例带威尔逊区间；样本小的时候区间很宽，别把几个点的差当结论。
//
// 用法（仓库根）：
//   node selection-engine/audit/backtest-screen.mjs --month=2025-06 --outcome=2025-09 --nodes=3407981,303691011 [--pages=1] [--dry]
// 花积分：每个类目 2 次快照 + 每个品 1 次 product_trend（约 40 次/类目）。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {BudgetExceeded, startRun, stats as budgetStats, guardedCall} from '../platforms/core/budget.mjs';

const here = fileURLToPath(new URL('../../', import.meta.url));
const argv = process.argv.slice(2);
const flag = (n) => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const has = (n) => argv.includes(`--${n}`);
const month = String(flag('month') ?? '');
const outcome = String(flag('outcome') ?? '');
const nodes = String(flag('nodes') ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const pages = Number(flag('pages') ?? 1) || 1;
const priceMin = Number(flag('price-min') ?? 18);
const priceMax = Number(flag('price-max') ?? 55);
const loMax = Number(flag('lo-max') ?? 150);
const hiMax = Number(flag('hi-max') ?? 500);
const salesMin = Number(flag('sales-min') ?? 100);
const site = String(flag('site') ?? 'US');
if (!/^\d{4}-\d{2}$/.test(month) || !/^\d{4}-\d{2}$/.test(outcome) || !nodes.length) {
  console.log(
    '用法：node selection-engine/audit/backtest-screen.mjs --month=2025-06 --outcome=2025-09 --nodes=3407981,303691011 [--pages=1] [--dry]',
  );
  process.exit(1);
}
const outcomeKey = outcome.replace('-', '');
const num = (v) => {
  if (v === null || v === undefined || v === '' || v === -1) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
/** 历史快照 price=0：用 月销额 ÷ 月销量 折算 */
const avgPrice = (p) => {
  const price = num(p.price);
  if (price !== null && price > 0) return price;
  const amount = num(p.monthly_sales_amount);
  const sales = num(p.monthly_sales_volume);
  return amount && sales ? Math.round((amount / sales) * 100) / 100 : null;
};
const rowMatchesNode = (p, node) => {
  const subs = Array.isArray(p.sub_category) ? p.sub_category : [];
  return subs.some((s) => Array.isArray(s) && String(s[1]) === String(node));
};
const wilson = (k, n, z = 1.96) => {
  if (!n) return [null, null];
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, Math.round((c - h) * 1000) / 10), Math.min(100, Math.round((c + h) * 1000) / 10)];
};
const median = (a) => {
  const x = a.filter((v) => v != null).sort((p, q) => p - q);
  if (!x.length) return null;
  const m = Math.floor(x.length / 2);
  return x.length % 2 ? x[m] : Math.round(((x[m - 1] + x[m]) / 2) * 10) / 10;
};
const stat = (rows) => {
  const alive = rows.filter((r) => r.growth !== null);
  const up = alive.filter((r) => r.growth >= 30).length;
  return {
    n: rows.length,
    alive: alive.length,
    gone: rows.length - alive.length,
    up,
    upPct: alive.length ? Math.round((up / alive.length) * 1000) / 10 : null,
    upInterval: wilson(up, alive.length),
    medianGrowth: median(alive.map((r) => r.growth)),
  };
};

const todo = [];
for (const node of nodes) {
  todo.push({
    node,
    pool: 'low',
    query: {
      search_time: month,
      amz_site: site,
      node_id: node,
      page: 1,
      comment_count_range_max: loMax,
      month_sale_volume_range_min: salesMin,
    },
  });
  todo.push({
    node,
    pool: 'high',
    query: {
      search_time: month,
      amz_site: site,
      node_id: node,
      page: 1,
      comment_count_range_min: loMax + 1,
      comment_count_range_max: hiMax,
      month_sale_volume_range_min: salesMin,
    },
  });
}
console.log(`回测 ${month} → ${outcome}：${nodes.length} 个类目、${todo.length} 个池（每池最多 20 个品）`);
if (has('dry')) {
  for (const t of todo) console.log(' ', t.node, t.pool, JSON.stringify(t.query));
  process.exit(0);
}

startRun({label: `audit:backtest-screen:${month}`, maxCalls: todo.length * 22 + 5, platform: 'amazon'});
const products = [];
for (const t of todo) {
  for (let page = 1; page <= pages; page += 1) {
    try {
      const raw = await guardedCall('product_search_from_history', {...t.query, page});
      const list = (Array.isArray(raw?.data) ? raw.data : []).filter((p) => rowMatchesNode(p, t.node));
      for (const p of list) {
        products.push({
          node: t.node,
          pool: t.pool,
          asin: String(p.asin ?? ''),
          title: String(p.title ?? '').slice(0, 50),
          price: avgPrice(p),
          reviews: num(p.rating_count),
          star: num(p.ratings),
          base: num(p.monthly_sales_volume),
          onlineDate: p.online_date ?? null,
        });
      }
      if (list.length < 20) break;
    } catch (err) {
      if (err instanceof BudgetExceeded) throw err;
      console.log(`  快照失败 ${t.node}/${t.pool}: ${String(err?.message ?? err).slice(0, 80)}`);
    }
  }
}
console.log(`候选 ${products.length} 个，开始拉 ${outcome} 月销…`);
for (const p of products) {
  if (!p.asin || p.base === null) continue;
  try {
    const t = await guardedCall('product_trend', {
      asin: p.asin,
      amz_site: site,
      type: 'SalesVolume',
      period: 'Monthly',
      query_start: `${month}-01`,
      query_end: `${outcome}-30`,
    });
    const arr = Array.isArray(t?.data?.data) ? t.data.data : Array.isArray(t?.data) ? t.data : [];
    const series = new Map();
    for (let i = 0; i + 1 < arr.length; i += 2) series.set(String(arr[i]), num(arr[i + 1]));
    const later = series.get(outcomeKey) ?? null;
    p.later = later;
    p.growth = later !== null && p.base ? Math.round(((later - p.base) / p.base) * 1000) / 10 : null;
  } catch {
    p.later = null;
    p.growth = null;
  }
}

const groups = {
  '低评论·价带内': products.filter(
    (p) => p.pool === 'low' && p.price !== null && p.price >= priceMin && p.price <= priceMax,
  ),
  '低评论·价带外': products.filter(
    (p) => p.pool === 'low' && p.price !== null && (p.price < priceMin || p.price > priceMax),
  ),
  '高评论·全部': products.filter((p) => p.pool === 'high'),
};
const md = [
  `# 回测：筛选线有没有区分力（${month} → ${outcome}）`,
  '',
  `- 类目节点：${nodes.join('、')}；站点 ${site}`,
  `- 池子：低评论 ≤${loMax} 条、高评论 ${loMax + 1}–${hiMax} 条，月销 ≥${salesMin}`,
  `- 规则：低评论池里售价 ${priceMin}–${priceMax}（历史快照不存价格，用 月销额÷月销量 折算）`,
  '- 结果：出题月快照月销 → 结果月 `product_trend` 月销；链接没月点记"缺"，不补 0。',
  '',
];
md.push(
  '| 组 | 品数 | 有结果 | 链接没了/缺月点 | 涨≥30% | 95% 区间 | 增长中位 |',
  '| --- | ---: | ---: | ---: | ---: | --- | ---: |',
);
const summary = {};
for (const [name, list] of Object.entries(groups)) {
  const s = stat(list);
  summary[name] = s;
  md.push(
    `| ${name} | ${s.n} | ${s.alive} | ${s.gone} | ${s.upPct == null ? '—' : `${s.upPct}%`} | ${s.upPct == null ? '—' : `${s.upInterval[0]}–${s.upInterval[1]}%`} | ${s.medianGrowth == null ? '—' : `${s.medianGrowth}%`} |`,
  );
}
md.push(
  '',
  '## 逐条（有结果的）',
  '',
  '| 池 | ASIN | 价（折算） | 评论 | 出题月销 | 结果月销 | 增长 | 标题 |',
  '| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
);
for (const p of products.filter((x) => x.growth !== null))
  md.push(
    `| ${p.pool} | ${p.asin} | ${p.price ?? '缺'} | ${p.reviews ?? '缺'} | ${p.base} | ${p.later} | ${p.growth}% | ${p.title.replace(/\|/g, ' ')} |`,
  );
const outFile = path.join(here, 'out', 'audit', `backtest-screen-${month}.md`);
fs.writeFileSync(outFile, `${md.join('\n')}\n`);
fs.writeFileSync(
  outFile.replace(/\.md$/, '.json'),
  `${JSON.stringify({month, outcome, nodes, rules: {priceMin, priceMax, loMax, hiMax, salesMin}, summary, products}, null, 1)}\n`,
);
console.log('\n汇总：');
for (const [name, s] of Object.entries(summary))
  console.log(
    `  ${name}: ${s.alive}/${s.n} 有结果，涨≥30% ${s.upPct ?? '—'}%（${s.upInterval[0] ?? '—'}–${s.upInterval[1] ?? '—'}%），中位 ${s.medianGrowth ?? '—'}%`,
  );
console.log(`\n调用 ${budgetStats().calls} 次；写出 ${outFile}`);
