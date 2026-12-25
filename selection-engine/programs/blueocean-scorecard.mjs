// blueocean-scorecard.mjs — 蓝海台账的复查：初见时 vs 现在，看这些品有没有真起来。
//
// 为什么要有这个（2026-12-10）：选品是不是"选得准"，只有时间能回答。
// 台账 out/blueocean/seen.jsonl 在选出来的当天就记了售价/月销/评论；
// 隔几周再查一遍同 ASIN，涨没涨、评论增了多少，就是这套流程的唯一裁判。
//
// 用法：
//   node selection-engine/programs/blueocean-scorecard.mjs --days=14        # 只看 14 天前登记的
//   node selection-engine/programs/blueocean-scorecard.mjs --all            # 全部
//
// 产物：out/blueocean/scorecard-<日期>.md
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {arg, numArg} from './blueocean/run-args.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = join(HERE, '..', '..');
const mod = (rel) => pathToFileURL(join(REPO, rel)).href;

const DAYS = numArg(arg('days', 14), 14);
const ALL = String(arg('all', '')) !== '';
const LEDGER = join(REPO, 'out/blueocean/seen.jsonl');

if (!existsSync(LEDGER)) {
  console.log('还没有台账（out/blueocean/seen.jsonl）：先跑几轮 run.mjs blueocean');
  process.exit(0);
}

// 同一个 ASIN 只认最早一次登记（那是"初见"）
const first = new Map();
for (const line of readFileSync(LEDGER, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  let j;
  try {
    j = JSON.parse(line);
  } catch {
    continue;
  }
  if (!j?.asin) continue;
  const prev = first.get(j.asin);
  if (!prev || String(j.ts ?? '') < String(prev.ts ?? '')) first.set(j.asin, j);
}

const cutoff = ALL ? null : Date.now() - DAYS * 864e5;
const targets = [...first.values()].filter((r) => {
  const t = new Date(r.ts ?? 0).getTime();
  return Number.isFinite(t) && (cutoff === null || t <= cutoff);
});

console.log(`台账 ${first.size} 个品，${ALL ? '全部' : `${DAYS} 天前登记的`} ${targets.length} 个可复查`);
if (!targets.length) {
  console.log(`（最早的登记还不满 ${DAYS} 天，等几天再来——基线不满 7 天的不比）`);
  process.exit(0);
}

const {startRun, guardedCall, stats} = await import(mod('selection-engine/platforms/core/budget.mjs'));
startRun({
  label: 'blueocean:scorecard',
  maxCalls: Math.min(200, targets.length * 2),
  platform: 'amazon',
  approveCredits: true,
});

const rows = [];
for (const t of targets) {
  let now = null;
  try {
    const d = await guardedCall('product_search', {amz_site: 'US', asin: t.asin, page: 1});
    const items = Array.isArray(d?.data) ? d.data : [];
    now = items[0] ?? null;
  } catch {
    /* 取不到就标缺 */
  }
  const n = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const x = Number(String(v).replace(/[%,$]/g, ''));
    return Number.isFinite(x) ? x : null;
  };
  rows.push({
    asin: t.asin,
    market: t.market,
    // 档位（2026-12-10）：铺货挑低评论、精品挑高评论，混在一起算涨跌率会被档位结构带偏
    mode: t.mode ?? null,
    firstDay: t.day,
    salesThen: n(t.sales),
    salesNow: n(now?.monthly_sales_volume),
    reviewsThen: n(t.reviews),
    reviewsNow: n(now?.rating_count),
    priceThen: n(t.price),
    priceNow: n(now?.price),
  });
}

const pct = (a, b) => (a && b && a > 0 ? Math.round(((b - a) / a) * 1000) / 10 : null);
const L = [];
L.push(`# 蓝海台账复查（${new Date().toISOString().slice(0, 10)}）`, '');
L.push(`${ALL ? '全部登记' : `${DAYS} 天前登记`}的 ${rows.length} 个品，初见 vs 现在。`, '');
L.push(
  '| ASIN | 类目 | 档 | 初见 | 月销（初见→现在） | 变化 | 评论（初见→现在） | 变化 |',
  '| --- | --- | --- | --- | --- | ---: | --- | ---: |',
);
let up = 0;
let down = 0;
let flat = 0;
for (const r of rows) {
  const s = pct(r.salesThen, r.salesNow);
  if (s === null) flat += 1;
  else if (s > 10) up += 1;
  else if (s < -10) down += 1;
  else flat += 1;
  L.push(
    `| ${r.asin} | ${r.market ?? '缺'} | ${r.mode ?? '默认'} | ${r.firstDay ?? '?'} | ${r.salesThen ?? '缺'} → ${r.salesNow ?? '缺'} | ${s === null ? '判不了' : `${s > 0 ? '+' : ''}${s}%`} | ${r.reviewsThen ?? '缺'} → ${r.reviewsNow ?? '缺'} | ${pct(r.reviewsThen, r.reviewsNow) ?? '判不了'} |`,
  );
}
L.push('', `涨的 ${up} 个、跌的 ${down} 个、走平或判不了 ${flat} 个。`, '');
if (rows.some((r) => r.mode))
  L.push('> 表里混了不同打法的品：铺货挑低评论、精品挑高评论，**别把几档的涨跌率合起来当一个数看**，要分档比。', '');
L.push('> 注意：月销是接口估算值，本身有波动；基线不满 7 天的不比。', '');
L.push('> 这张表才是这套选品有没有用的裁判——不是清单看着干不干净。', '');
const outFile = join(REPO, 'out/blueocean', `scorecard-${new Date().toISOString().slice(0, 10)}.md`);
writeFileSync(outFile, L.join('\n'));
console.log(`\n产物：${outFile}`);
console.log(`调用 ${stats().calls} 次，积分约 ${stats().creditUsed}`);
