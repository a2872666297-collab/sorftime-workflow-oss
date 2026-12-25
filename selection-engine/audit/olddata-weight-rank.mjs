#!/usr/bin/env node
// olddata-weight-rank.mjs — 给已过重量和变体的旧 ASIN 跑新流程的“重量后排序”。
//
// 只用本地模型，不调用 Sorftime 接口、不花积分。输入来自 12/15–16 的旧快照和
// 2026-12-17 补好的重量/变体；旧快照没有全量主词广告 share，不能造一个 0 来补。
//
// 用法：
//   node selection-engine/audit/olddata-weight-rank.mjs          只检查输入，不跑模型
//   node selection-engine/audit/olddata-weight-rank.mjs --run    跑本地模型并落排序结果
import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {flagValue, repoModuleUrl, repoRootFrom} from './cli-common.mjs';

const REPO = repoRootFrom(import.meta.url);
const mod = (rel) => repoModuleUrl(REPO, rel);
const argv = process.argv.slice(2);
const arg = (name, dflt = null) => flagValue(name, dflt, argv);
if (argv.includes('--help')) {
  console.log(
    [
      '旧 1,680 个过重量+变体 ASIN → 本地模型重量后排序（0 数据积分）',
      '  --run  真的调用本地模型；不加只检查输入和字段覆盖',
      '  --limit=N  只排前 N 个（调试用；默认全部）',
    ].join('\n'),
  );
  process.exit(0);
}

const RUN = argv.includes('--run');
const LIMIT = Math.max(0, Math.floor(Number(arg('limit', 0)) || 0));
const DATE = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai'}).format(new Date());
const OUT = join(REPO, 'out', 'audit', `olddata-recheck-${DATE}`);
if (!existsSync(OUT)) throw new Error(`缺旧数据重筛目录：${OUT}`);

const {buildProfileFull} = await import(mod('selection-engine/programs/blueocean/profile-parse.mjs'));
const {rankBlueoceanWeighted} = await import(mod('selection-engine/programs/blueocean/weight-rank.mjs'));
const {blueoceanWeightRankInput} = await import(mod('selection-engine/local/tasks.mjs'));
const {gateProduct, ageMonthsOf, rankOf, marginUnder, marginOver, marginBand} = await import(
  mod('selection-engine/programs/blueocean/rules.mjs')
);
const {productRowSignals, productRiskOf, PRODUCT_SIGNAL_LINES} = await import(
  mod('selection-engine/programs/blueocean/signals.mjs')
);
const {isKnownBrand} = await import(mod('selection-engine/knowledge/known-brands.mjs'));
const {fromProductDetail} = await import(mod('selection-engine/programs/select/adapters/amazon.mjs'));
const {readRawToolRecords} = await import(mod('selection-engine/audit/raw-log-store.mjs'));

const ROUND_RE = /^2026-12-15-US-2026-12-16-r([1-5])$/;
const roundDirs = readdirSync(join(REPO, 'out', 'blueocean'), {withFileTypes: true})
  .filter((d) => d.isDirectory() && ROUND_RE.test(d.name))
  .map((d) => d.name)
  .sort((a, b) => Number(a.match(ROUND_RE)[1]) - Number(b.match(ROUND_RE)[1]));
const snapshots = roundDirs.map((name) => ({
  round: Number(name.match(ROUND_RE)[1]),
  json: JSON.parse(readFileSync(join(REPO, 'out', 'blueocean', name, 'blueocean.json'), 'utf8')),
}));
if (!snapshots.length) throw new Error('找不到旧五轮蓝海结果');

const description = snapshots[snapshots.length - 1].json.profile?.description;
const {policy} = buildProfileFull({site: 'US', description});

const latestRow = new Map();
const latestMarket = new Map();
for (const snap of snapshots) {
  for (const markets of [snap.json.passedMarkets ?? [], snap.json.blockedMarkets ?? []]) {
    for (const m of markets) {
      latestMarket.set(m.name, {
        nodeId: m.nodeId ?? null,
        trendYoy: m.trend?.yoy ?? null,
        top3Share: m.top3ProductShare ?? null,
        headroomPct: m.headroomPct ?? null,
        avgPrice: m.avgPrice ?? null,
        marketRiskCount: Array.isArray(m.marketRisks) ? m.marketRisks.length : 0,
      });
      for (const row of m.rows ?? []) {
        const asin = String(row?.asin ?? '').toUpperCase();
        if (!asin) continue;
        latestRow.set(asin, {row, market: m.name, round: snap.round});
      }
    }
  }
}

const rescreen = JSON.parse(readFileSync(join(OUT, 'rescreen.json'), 'utf8'));
const passed = rescreen.known ?? [];
if (!passed.length) throw new Error('rescreen.json 里没有过重量+变体的 known 名单，先跑旧数据补重');

// 从原始留痕取最近一次 product_detail：只借已采过的履约费，不再发请求。
const detail = new Map();
for await (const row of readRawToolRecords('product_detail')) {
  if (!row?.args?.asin || !row?.response) continue;
  try {
    const d = fromProductDetail(row.response);
    const asin = String(row.args.asin).toUpperCase();
    const at = String(row.collectedAt ?? '');
    if (!detail.has(asin) || at > detail.get(asin).at) {
      detail.set(asin, {
        at,
        fulfillmentFee: d.fulfillmentFee,
        platformFulfilled: d.platformFulfilled,
        sellerCount: d.sellerCount,
      });
    }
  } catch {
    /* 坏行忽略 */
  }
}

const picks = [];
const missingRows = [];
let withFee = 0;
for (const k of passed) {
  const asin = String(k.asin).toUpperCase();
  const base = latestRow.get(asin);
  if (!base) {
    missingRows.push(asin);
    continue;
  }
  const row = base.row;
  const meta = latestMarket.get(base.market) ?? {};
  const price = Number(row.price);
  const fee = detail.get(asin)?.fulfillmentFee ?? null;
  const costPct =
    fee !== null && Number.isFinite(Number(fee)) && Number(fee) > 0 && Number.isFinite(price) && price > 0
      ? Math.round((Number(fee) / price) * 1000) / 10
      : null;
  if (costPct !== null) withFee += 1;
  const ageMonths = ageMonthsOf(row.online_date);
  const rowSignals = productRowSignals(row, {categoryAvgPrice: meta.avgPrice ?? null});
  const risks = productRiskOf(rowSignals, PRODUCT_SIGNAL_LINES).risks;
  const gate = gateProduct(
    {
      reviews: row.rating_count,
      sales: row.monthly_sales_volume,
      star: row.ratings,
      price: row.price,
      brand: row.brand,
      onlineDate: row.online_date,
      title: row.title,
    },
    {
      reviewMax: policy.reviewMax,
      salesMin: policy.salesMin,
      salesMax: policy.salesMax,
      priceMin: policy.priceMin,
      priceMax: policy.priceMax,
      ageMaxMonths: policy.ageMaxMonths,
      ratingMin: policy.ratingMin,
      isKnownBrand,
    },
  );
  const margins = [
    {name: '评论', value: marginUnder(row.rating_count, policy.reviewMax)},
    {name: '月销带', value: marginBand(row.monthly_sales_volume, policy.salesMin, policy.salesMax)},
    {name: '售价带', value: marginBand(row.price, policy.priceMin, policy.priceMax)},
    {name: '上架', value: marginUnder(ageMonths, policy.ageMaxMonths)},
    {name: '评分', value: marginOver(row.ratings, policy.ratingMin)},
    {name: '运费', value: marginUnder(costPct, policy.feeShareMax)},
    {name: '广告', value: null}, // 旧快照没有全量主词广告 share，不拿缺数当 0
    {name: '单品季节', value: null},
  ];
  picks.push({
    asin,
    title: row.title,
    brand: row.brand ?? null,
    market: base.market,
    price: Number.isFinite(price) ? price : null,
    sales: row.monthly_sales_volume ?? null,
    reviews: row.rating_count ?? null,
    star: row.ratings ?? null,
    onlineDate: row.online_date ?? null,
    ageMonths,
    trendYoy: meta.trendYoy ?? null,
    top3Share: meta.top3Share ?? null,
    headroomPct: meta.headroomPct ?? null,
    costPct,
    adSharePct: null,
    weightKg: k.weightKg,
    variationCount: k.variationCount,
    signals: {
      weightKg: k.weightKg,
      ...rowSignals,
      ...(detail.get(asin)?.sellerCount != null ? {sellerCount: detail.get(asin).sellerCount} : {}),
    },
    signalRisks: risks,
    marketRiskCount: meta.marketRiskCount ?? 0,
    softWarnings: gate.why,
    rank: rankOf(margins),
    margins,
    declining: false,
    patentFlagged: false,
    patentDense: false,
    exploration: null,
  });
}

// 复现 blueocean 在重量排序前的程序排序（新流程原本就有这一段）。
picks.sort(
  (a, b) =>
    Number(Boolean(a.patentFlagged ?? a.patentDense)) - Number(Boolean(b.patentFlagged ?? b.patentDense)) ||
    Number(Boolean(a.declining)) - Number(Boolean(b.declining)) ||
    (a.signalRisks?.length ?? 0) - (b.signalRisks?.length ?? 0) ||
    (a.marketRiskCount ?? 0) - (b.marketRiskCount ?? 0) ||
    (b.rank.weak ?? -9) - (a.rank.weak ?? -9) ||
    (b.rank.sum ?? -9) - (a.rank.sum ?? -9) ||
    String(a.asin).localeCompare(String(b.asin)),
);
for (const [i, p] of picks.entries()) p.preWeightRank = i + 1;

const orderedInput = LIMIT > 0 ? picks.slice(0, LIMIT) : picks;
const input = blueoceanWeightRankInput(orderedInput);
const coverage = {};
for (const field of [
  'price_local',
  'monthly_sales',
  'reviews',
  'rating',
  'months_listed',
  'category_yoy_pct',
  'top3_product_share_pct',
  'headroom_pct',
  'fulfillment_share_pct',
  'main_keyword_ad_share_pct',
  'weight_kg',
]) {
  coverage[field] = input.rows.filter((r) => Object.hasOwn(r, field)).length;
}
const diagnostics = {
  passedFromRescreen: passed.length,
  builtPicks: picks.length,
  missingRows: missingRows.length,
  withFulfillmentFee: withFee,
  coverage,
  notes: [
    input.rows.length !== picks.length ? `本次只排前 ${input.rows.length} 个` : '全部 1,680 个进入重量后排序',
    'main_keyword_ad_share_pct 全缺：旧快照没有全量主词广告 share，不拿缺数当 0。',
    '这是补完重量后的排序，不改硬门、不删候选；本地模型只决定后续付费检查先看谁。',
  ],
};

if (!RUN) {
  writeFileSync(join(OUT, 'weight-rank-input-check.json'), `${JSON.stringify(diagnostics, null, 1)}\n`);
  console.log(JSON.stringify(diagnostics, null, 1));
  console.log('只检查了输入，没有调用本地模型。');
  process.exit(0);
}

const {startRun, stats} = await import(mod('selection-engine/platforms/core/budget.mjs'));
startRun({label: 'audit:olddata-weight-rank', maxCalls: 0, platform: 'amazon'});
let chunks = 0;
const totalChunks = Math.ceil(orderedInput.length / 20);
const run = async (name, i) => {
  chunks += 1;
  const t0 = Date.now();
  const res = await (await import(mod('selection-engine/local/tasks.mjs'))).runTask(name, i);
  console.log(
    `  ${chunks}/${totalChunks} 组：${res.ok ? 'ok' : '失败'}，${Math.round((Date.now() - t0) / 1000)}s，${res.evalTokens ?? 0} eval tokens`,
  );
  return res;
};
const ranked = await rankBlueoceanWeighted(orderedInput, {run});
for (const [i, p] of ranked.order.entries()) {
  p.weightRank = i + 1;
  p.weightRankReason = ranked.notes.get(String(p.asin)) ?? null;
}
const ordered = ranked.order.map((p) => ({
  weightRank: p.weightRank,
  preWeightRank: p.preWeightRank,
  asin: p.asin,
  title: p.title,
  market: p.market,
  weightKg: p.weightKg,
  price: p.price,
  sales: p.sales,
  reviews: p.reviews,
  star: p.star,
  ageMonths: p.ageMonths,
  trendYoy: p.trendYoy,
  top3Share: p.top3Share,
  headroomPct: p.headroomPct,
  costPct: p.costPct,
  signalRisks: p.signalRisks,
  softWarnings: p.softWarnings,
  weightRankReason: p.weightRankReason,
}));
const result = {
  generatedAt: new Date().toISOString(),
  model: ranked.stats.model,
  stats: ranked.stats,
  diagnostics,
  local: {calls: chunks, tokens: ranked.stats.promptTokens + ranked.stats.evalTokens},
  dataCredits: stats().creditUsed,
  order: ordered,
};
writeFileSync(join(OUT, 'weight-ranking.json'), `${JSON.stringify(result, null, 1)}\n`);
writeFileSync(
  join(OUT, 'weight-ranking-top50.json'),
  `${JSON.stringify({generatedAt: result.generatedAt, model: result.model, diagnostics, order: ordered.slice(0, 50)}, null, 1)}\n`,
);
console.log(
  JSON.stringify(
    {
      candidates: ordered.length,
      ok: ranked.stats.ok,
      failedChunks: ranked.stats.failed,
      model: ranked.stats.model,
      promptTokens: ranked.stats.promptTokens,
      evalTokens: ranked.stats.evalTokens,
      cachedChunks: ranked.stats.cached,
      dataCredits: stats().creditUsed,
      changedPositions: ordered.filter((p) => p.weightRank !== p.preWeightRank).length,
      out: join(OUT, 'weight-ranking.json'),
    },
    null,
    1,
  ),
);
console.log('Top 20:');
for (const p of ordered.slice(0, 20)) {
  console.log(
    `${p.weightRank}. ${p.asin} ${String(p.title).slice(0, 58)} | ${p.market} | ${p.weightKg}kg | ${p.weightRankReason ?? ''}`,
  );
}
