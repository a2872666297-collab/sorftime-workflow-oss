// preflight.mjs — 花钱之前的离线预演：拿**已经缓存下来的**选品结果，把新规则重走一遍，数还剩几个。
//
// 改筛选规则前，先用**已经取回来的数据**离线跑一遍，一分钱不花。
// 这类问题（品牌品/季节品/IP 周边/规则漏大小写/自动垂类选到派对类目）离线就能看见。
//
// 用法（仓库根目录）：
//   node selection-engine/programs/preflight.mjs [--dir=out/boards/2026-12-01] [--top=6]
//
// 它只做一件事：把每个环节的留存数打出来（漏斗），让你判断"这一轮值不值得真跑"。
// 不出结论、不做推荐、不联网。
import {readFileSync, readdirSync, existsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {allowedForm, productVetoReasons} from './select/product-rules.mjs';
import {isMainModule} from '../platforms/core/is-main.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = resolve(here, '..', '..');

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** 从一个 select.json 里抠出所有带标题的商品 */
export function productsOf(report) {
  const out = new Map();
  const push = (row) => {
    if (!row?.id || !row?.title) return;
    const id = String(row.id);
    if (out.has(id)) return;
    out.set(id, {
      id,
      title: String(row.title),
      price: num(row.price),
      sales: num(row.salesMonthly),
      reviews: num(row.reviewCount),
      star: num(row.star),
      weightKg: num(row.weightKg),
      trend: row.trend ?? null,
      econ: row.econ ?? null,
      trial: row.trial ?? null,
    });
  };
  for (const c of report?.candidates ?? []) push(c);
  for (const p of report?.picklist ?? []) push(p);
  for (const m of report?.markets ?? []) for (const row of Array.isArray(m?.rows) ? m.rows : []) push(row);
  return out;
}

/**
 * 漏斗：每一步剩多少。顺序按"先便宜的闸，后贵的闸"——真实流程也是这个顺序花的钱。
 * @param {Array<object>} products
 * @param {{priceMin?:number, priceMax?:number, salesMin?:number, salesMax?:number, reviewMax?:number, starMin?:number, minPriorAvg?:number}} gates
 */
export function funnel(products, gates = {}) {
  const {
    priceMin = null,
    priceMax = null,
    salesMin = 100,
    salesMax = 3000,
    reviewMax = 500,
    starMin = 4,
    minPriorAvg = 30,
  } = gates;
  const steps = [];
  let list = products.slice();
  const step = (name, pred, note = '') => {
    const before = list.length;
    list = list.filter(pred);
    steps.push({name, before, after: list.length, dropped: before - list.length, note});
  };
  step('全部上榜品', () => true);
  step('标题否决（品牌/季节/IP）', (p) => productVetoReasons(p.title).length === 0, '一分钱不用花就能挡');
  step('形态白名单（收纳/挂钩/夹/袋/垫/刷…）', (p) => Boolean(allowedForm(p.title)), '不是这些形态的一律待核');
  step(
    '价格与月销门槛',
    (p) =>
      (priceMin === null || (p.price !== null && p.price >= priceMin)) &&
      (priceMax === null || (p.price !== null && p.price <= priceMax)) &&
      (p.sales === null || (p.sales >= salesMin && p.sales <= salesMax)),
  );
  step(
    '评论与评分门槛',
    (p) => (p.reviews === null || p.reviews <= reviewMax) && (p.star === null || p.star >= starMin),
  );
  // 以下两步要在真跑里花钱：走势 1 次/品、单品事实 1 次/品
  const withTrend = list.filter((p) => p.trend && p.trend.growthPct !== null && p.trend.growthPct !== undefined);
  step('取过走势的（真跑要 1 次/品）', (p) => withTrend.includes(p), `只有 ${withTrend.length} 个有走势记录`);
  step(
    '在涨（近 3 个月 >0 且基数 ≥30）',
    (p) => num(p.trend?.growthPct) > 0 && (num(p.trend?.priorAvg) ?? 0) >= minPriorAvg,
  );
  step('有重量（到岸成本的前提）', (p) => num(p.weightKg) !== null);
  step('毛利算得出', (p) => num(p.econ?.marginPct) !== null);
  step('有余量（gapPt 有值）', (p) => num(p.econ?.gapPt) !== null);
  return {steps, survivors: list};
}

function main(argv = process.argv.slice(2)) {
  const arg = (k, d) => {
    const hit = argv.find((a) => a.startsWith(`--${k}=`));
    return hit ? hit.slice(k.length + 3) : d;
  };
  const dir = resolve(repoRoot, arg('dir', 'out/boards/2026-12-01'));
  if (!existsSync(dir)) {
    console.error(`没有这个目录：${dir}\n先用真实跑过一次，才有缓存可以预演。`);
    process.exitCode = 2;
    return;
  }
  const all = new Map();
  for (const d of readdirSync(dir)) {
    const f = join(dir, d, 'select.json');
    if (!existsSync(f)) continue;
    let report;
    try {
      report = JSON.parse(readFileSync(f, 'utf8'));
    } catch {
      continue;
    }
    for (const [id, p] of productsOf(report)) if (!all.has(id)) all.set(id, p);
  }
  const products = [...all.values()];
  if (!products.length) {
    console.log('缓存里没有带标题的商品：这一轮没法预演。');
    return;
  }
  const {steps, survivors} = funnel(products);
  console.log(`预演目录：${dir}`);
  console.log(`缓存里的商品：${products.length} 个（去重后）\n`);
  for (const s of steps) {
    console.log(
      `${String(s.after).padStart(5)}  ${s.name}${s.dropped ? `（-${s.dropped}）` : ''}${s.note ? `  ${s.note}` : ''}`,
    );
  }
  console.log(`\n预演能走到最后：${survivors.length} 个`);
  if (survivors.length < 3) {
    console.log('⚠️ 不到 3 个：这一轮真跑大概率还是空手。先改规则或换方向，别直接烧钱。');
  } else {
    console.log(`可以用这 ${survivors.length} 个当"这一轮值得跑"的依据；真跑之外的部分仍要花钱（走势/算账）。`);
    for (const s of survivors.slice(0, 10)) console.log(`  ${s.id}  ${s.title.slice(0, 50)}`);
  }
}

const isMain = isMainModule(import.meta.url);
if (isMain) main();
