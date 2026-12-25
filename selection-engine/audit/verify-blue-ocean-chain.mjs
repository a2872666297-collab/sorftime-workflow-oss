// verify-blue-ocean-chain.mjs — 验证"类目优先"这条蓝海链在真实接口上走得通。
//
// 为什么单独验证：方法论改了（先类目 → 走势 → 类目内单品），但接口封装在仓库里是死代码，
// 从没被流程调用过。不先真跑一遍，改流程就是纸上谈兵。
//
// 验证三件事：
//   ① category_search_from_top_node 能不能按"容量/集中度/新品占比"筛出子类目；
//   ② category_trend 能不能给这些类目拿走势；
//   ③ product_search 能不能按 node_id + 月销带拉出类目内的品。
//
// 用法：node selection-engine/audit/verify-blue-ocean-chain.mjs --top="Home & Kitchen" --max=6
// 产物：out/blue-ocean-chain-verify.json（每一步的原始回包摘要 + 字段核对）
import {writeFileSync, mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {flagValue, repoModuleUrl, repoRootFrom} from './cli-common.mjs';

const REPO = repoRootFrom(import.meta.url);
const mod = (rel) => repoModuleUrl(REPO, rel);

const TOP = String(flagValue('top', 'Home & Kitchen'));
const MAX = Math.max(1, Math.min(20, Number(flagValue('max', 6)) || 6));
const OUT = join(REPO, 'out/blue-ocean-chain-verify.json');

const {startRun, guardedCall, stats} = await import(mod('selection-engine/platforms/core/budget.mjs'));

startRun({label: 'audit:verify-blue-ocean-chain', maxCalls: 40, platform: 'amazon', approveCredits: true});

const rows = (raw) => (Array.isArray(raw?.data) ? raw.data : Array.isArray(raw) ? raw : []);
const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[%,$]/g, ''));
  return Number.isFinite(n) ? n : null;
};

const out = {top: TOP, startedAt: new Date().toISOString(), steps: {}, categories: []};

// ⓪ 先看顶级类目长什么样（top_node 该传名字还是 node_id，要靠这个定）
const treeRaw = await guardedCall('category_tree', {amz_site: 'US'});
const treeRows = rows(treeRaw);
out.steps.category_tree = {
  ok: treeRows.length > 0,
  count: treeRows.length,
  fields: treeRows[0] ? Object.keys(treeRows[0]) : [],
  sample: treeRows.slice(0, 6).map((r) => ({id: r.node_id ?? r.id, name: r.category_name ?? r.name})),
};
console.log(`⓪ 类目树：${treeRows.length} 个顶级类目，字段 ${treeRows[0] ? Object.keys(treeRows[0]).join(',') : '无'}`);
if (treeRows[0]) console.log(`   样例：${JSON.stringify(out.steps.category_tree.sample)}`);

// ① 类目层：先不筛，确认接口能吐数据；再按方法论第 1 阶段的线筛
const plainRaw = await guardedCall('category_search_from_top_node', {top_node: TOP, amz_site: 'US', page: 1});
const plain = rows(plainRaw);
out.steps.category_search_plain = {
  ok: plain.length > 0,
  count: plain.length,
  raw: JSON.stringify(plainRaw).slice(0, 300),
};
console.log(`① 类目搜索（不筛）：${plain.length} 个类目`);

const catRaw = await guardedCall('category_search_from_top_node', {
  top_node: TOP,
  amz_site: 'US',
  page: 1,
  month_sales_volume_min: 100000,
  top3_product_sales_share_max: 45,
  newproduct_sales_share_min: 5,
  amazon_owned_sales_share_max: 20,
});
const cats = rows(catRaw);
out.steps.category_search = {
  ok: cats.length > 0,
  count: cats.length,
  fields: cats[0] ? Object.keys(cats[0]) : [],
};
console.log(`① 类目搜索（按方法论筛）：${cats.length} 个类目`);
if (cats[0]) console.log(`   字段：${Object.keys(cats[0]).join(',')}`);

// ② 走势 + ③ 品：对前 MAX 个类目逐个查
for (const c of cats.slice(0, MAX)) {
  const nodeId = String(c.node_id);
  const name = String(c.category_name ?? '');
  const rec = {
    nodeId,
    name,
    monthlySalesVolume: num(c.top100_monthly_sales_volume),
    top3ProductShare: num(c.top3_product_sales_share),
    top3BrandShare: num(c.top3_brand_sales_share),
    newProductShare: num(c.new_product_3m_sales_share),
    amazonOwnedShare: num(c.amazon_owned_sales_share),
    avgPrice: num(c.average_price),
    avgReviewCount: num(c.average_review_count),
    trend: null,
    products: null,
  };
  try {
    const t = await guardedCall('category_trend', {node_id: nodeId, amz_site: 'US', trend_index: 0});
    // 回包是扁平数组：[yyyyMM, value, yyyyMM, value, ...]（2026-12-10 实测；不是对象数组）
    const flat = Array.isArray(t?.data) ? t.data : [];
    const pts = [];
    for (let i = 0; i + 1 < flat.length; i += 2) {
      const v = num(flat[i + 1]);
      if (v !== null) pts.push({period: String(flat[i]), value: v});
    }
    // 当月数据不完整（真跑 2026-12-10 时 202612 只统计了 10 天，直接拿来判走势会把所有类目判成暴跌）
    const nowYm = new Date().toISOString().slice(0, 7).replace('-', '');
    const complete = pts.filter((p) => p.period < nowYm);
    const avg = (a) => (a.length ? Math.round(a.reduce((s, x) => s + x.value, 0) / a.length) : null);
    const last3 = complete.slice(-3);
    const prev3 = complete.slice(-6, -3);
    const lastAvg = avg(last3);
    const prevAvg = avg(prev3);
    // 同比：同月对上年同月（季节品必须看这个，环比会把淡季当退潮）
    const yoy = (() => {
      const last = complete.at(-1);
      if (!last) return null;
      const y = String(Number(last.period.slice(0, 4)) - 1) + last.period.slice(4);
      const prev = complete.find((p) => p.period === y);
      return prev && prev.value ? Math.round(((last.value - prev.value) / prev.value) * 1000) / 10 : null;
    })();
    rec.trend = {
      ok: complete.length > 0,
      points: complete.length,
      lastPeriod: complete.at(-1)?.period ?? null,
      lastValue: complete.at(-1)?.value ?? null,
      last3Avg: lastAvg,
      prev3Avg: prevAvg,
      qoq: lastAvg !== null && prevAvg ? Math.round(((lastAvg - prevAvg) / prevAvg) * 1000) / 10 : null,
      yoy,
      series: complete.map((x) => `${x.period}=${x.value}`).join(' '),
    };
  } catch (e) {
    rec.trend = {ok: false, error: String(e?.message ?? e)};
  }
  try {
    const p = await guardedCall('product_search', {
      node_id: nodeId,
      amz_site: 'US',
      month_sale_volume_range_min: 100,
      comment_count_range_max: 500,
      page: 1,
    });
    const items = rows(p);
    rec.products = {
      ok: items.length > 0,
      count: items.length,
      fields: items[0] ? Object.keys(items[0]) : [],
      sample: items[0]
        ? {
            asin: items[0].asin,
            price: items[0].price,
            monthlySales: items[0].monthly_sales_volume,
            reviews: items[0].rating_count,
            star: items[0].ratings,
          }
        : null,
    };
  } catch (e) {
    rec.products = {ok: false, error: String(e?.message ?? e)};
  }
  console.log(
    `② ${name}: 走势${rec.trend.ok ? ` 近3月均 ${rec.trend.last3Avg}（环比 ${rec.trend.qoq}% / 同比 ${rec.trend.yoy}%）` : ' 失败'}` +
      ` | 品 ${rec.products.ok ? `${rec.products.count} 条` : '失败'}`,
  );
  out.categories.push(rec);
}

out.finishedAt = new Date().toISOString();
out.stats = stats();
mkdirSync(join(REPO, 'out'), {recursive: true});
writeFileSync(OUT, `${JSON.stringify(out, null, 1)}\n`);

const okCats = out.categories.filter((c) => c.trend?.ok).length;
const okProds = out.categories.filter((c) => c.products?.ok).length;
console.log(`\n验证结果：类目 ${out.categories.length} 个，走势拿到 ${okCats} 个，品拉到 ${okProds} 个`);
console.log(`产物：${OUT}`);
console.log(`调用 ${stats().calls} 次，积分约 ${stats().creditUsed}`);
