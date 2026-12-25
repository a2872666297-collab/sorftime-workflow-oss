#!/usr/bin/env node
// olddata-weight-backfill.mjs — 旧五轮 ASIN 池按新入口重筛，再小批补 product_detail 重量。
//
// 旧数据只当“旧线索”：规则是今天的，快照仍是 12/15–16 的。
// 先不带积分地重筛 5 轮全部去重 ASIN；只有待补重量的才进补查样本。
// 默认只做本地重筛；加 --apply 才会真的调用 product_detail（每品 1 次，登记单价 1 积分）。
//
// 用法：
//   node selection-engine/audit/olddata-weight-backfill.mjs --limit=100
//   node selection-engine/audit/olddata-weight-backfill.mjs --limit=100 --apply
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, appendFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {olddataWeightBackfillHelp, readLedger} from './olddata-weight-backfill-lib.mjs';
import {flagValue, repoModuleUrl, repoRootFrom} from './cli-common.mjs';

const REPO = repoRootFrom(import.meta.url);
const mod = (rel) => repoModuleUrl(REPO, rel);
const argv = process.argv.slice(2);
const arg = (name, dflt = null) => flagValue(name, dflt, argv);

if (argv.includes('--help')) {
  console.log(olddataWeightBackfillHelp());
  process.exit(0);
}

const LIMIT = Math.max(0, Math.floor(Number(arg('limit', 0)) || 0));
const CONCURRENCY = Math.max(1, Math.min(8, Math.floor(Number(arg('concurrency', 4)) || 4)));
const APPLY = argv.includes('--apply');
const SEED = String(arg('seed', 'olddata-2026-12-17'));
const TODAY = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai'}).format(new Date());
const OUT = resolve(REPO, arg('out', join('out', 'audit', `olddata-recheck-${TODAY}`)));
mkdirSync(OUT, {recursive: true});

const {buildProfileFull} = await import(mod('selection-engine/programs/blueocean/profile-parse.mjs'));
const {tabooHits, variationLimitReason} = await import(mod('selection-engine/programs/blueocean/personalize.mjs'));
const {certificationFor} = await import(mod('selection-engine/programs/blueocean/signals.mjs'));
const {sellerTabooReasons} = await import(mod('selection-engine/programs/select/seller-taboos.mjs'));
const {fromProductDetail} = await import(mod('selection-engine/programs/select/adapters/amazon.mjs'));
const {readRawToolRecords} = await import(mod('selection-engine/audit/raw-log-store.mjs'));

const ROUND_RE = /^2026-12-15-US-2026-12-16-r([1-5])$/;
const roundDirs = readdirSync(join(REPO, 'out', 'blueocean'), {withFileTypes: true})
  .filter((d) => d.isDirectory() && ROUND_RE.test(d.name))
  .map((d) => d.name)
  .sort((a, b) => Number(a.match(ROUND_RE)[1]) - Number(b.match(ROUND_RE)[1]));
if (!roundDirs.length) throw new Error('找不到 5 轮旧蓝海结果（out/blueocean/2026-12-15-US-2026-12-16-r1..r5）');

const snapshots = roundDirs.map((name) => {
  const json = JSON.parse(readFileSync(join(REPO, 'out', 'blueocean', name, 'blueocean.json'), 'utf8'));
  return {name, round: Number(name.match(ROUND_RE)[1]), json};
});

// 沿用旧五轮的卖家画像原文：个人卖家，10 万元资金，没有供应链、不能做认证、目标毛利 20%+。
const description = snapshots[snapshots.length - 1].json.profile?.description;
const built = buildProfileFull({site: 'US', description});
const PROFILE = built.profile;
const POLICY = built.policy;

// 旧详情缓存 + 原始留痕里的 product_detail 重量/变体数可复用，避免对已有证据的 ASIN 再花一次钱。
const detailCache = new Map();
const detailRoot = join(REPO, 'out', 'cache', 'detail');
if (existsSync(detailRoot)) {
  for (const day of readdirSync(detailRoot, {withFileTypes: true}).filter((d) => d.isDirectory())) {
    for (const name of readdirSync(join(detailRoot, day.name))) {
      if (!name.endsWith('.json')) continue;
      try {
        const cached = JSON.parse(readFileSync(join(detailRoot, day.name, name), 'utf8'));
        const data = cached?.payload?.data;
        if (!data || typeof data !== 'object') continue;
        const d = fromProductDetail({data});
        const asin = String(data.asin ?? name.slice(0, -5)).toUpperCase();
        const at = String(cached?.savedAt ?? '');
        if (!detailCache.has(asin) || at > detailCache.get(asin).at) {
          detailCache.set(asin, {at, weightKg: d.weightKg, variationCount: d.variationCount});
        }
      } catch {
        /* 单个旧缓存坏了不影响重筛 */
      }
    }
  }
}
for await (const row of readRawToolRecords('product_detail')) {
  if (!row?.args?.asin || !row?.response) continue;
  try {
    const d = fromProductDetail(row.response);
    const asin = String(row.args.asin).toUpperCase();
    const at = String(row.collectedAt ?? '');
    if (!detailCache.has(asin) || at > detailCache.get(asin).at) {
      detailCache.set(asin, {at, weightKg: d.weightKg, variationCount: d.variationCount});
    }
  } catch {
    /* 坏行跳过 */
  }
}

// 5 轮 passedMarkets + blockedMarkets 的榜单行，按 ASIN 去重；字段取最后一次出现。
let rowsOcc = 0;
const pool = new Map();
for (const snap of snapshots) {
  for (const [kind, markets] of [
    ['passedMarkets', snap.json.passedMarkets ?? []],
    ['blockedMarkets', snap.json.blockedMarkets ?? []],
  ]) {
    for (const m of markets) {
      for (const row of m.rows ?? []) {
        const asin = String(row?.asin ?? '').toUpperCase();
        if (!asin) continue;
        rowsOcc += 1;
        const old = pool.get(asin);
        pool.set(asin, {
          asin,
          row,
          market: m.name,
          nodeId: m.nodeId ?? null,
          round: snap.round,
          rounds: [...new Set([...(old?.rounds ?? []), snap.round])],
          oldGroups: [...new Set([...(old?.oldGroups ?? []), kind])],
        });
      }
    }
  }
}

const counts = {
  sourceRounds: snapshots.length,
  rowsOcc,
  uniqueAsins: pool.size,
  passedOldMarketRows: [...pool.values()].filter((x) => x.oldGroups.includes('passedMarkets')).length,
  blockedOldMarketRows: [...pool.values()].filter((x) => x.oldGroups.includes('blockedMarkets')).length,
  oldEarlyHard: 0,
  dropped: {
    sellerTaboo: 0,
    profileTaboo: 0,
    variationOver: 0,
    certRequired: 0,
    cachedWeightOver: 0,
    cachedVariationOver: 0,
  },
  existingDetail: 0,
  existingWeightKnown: 0,
  existingWeightPass: 0,
  existingWeightOver: 0,
  pendingWeight: 0,
};
const pending = [];
const known = [];

for (const rec of pool.values()) {
  const row = rec.row;
  const title = String(row.title ?? '');
  if (sellerTabooReasons(title).length) {
    counts.dropped.sellerTaboo += 1;
    continue;
  }
  if (tabooHits(PROFILE, title).length) {
    counts.dropped.profileTaboo += 1;
    continue;
  }
  const rowVariation = row.variation_count;
  const rowVarReason = variationLimitReason({limit: POLICY.maxVariationCount, variationCount: rowVariation});
  if (rowVarReason && rowVariation !== null && rowVariation !== undefined && rowVariation !== '') {
    counts.dropped.variationOver += 1;
    continue;
  }
  const cert = certificationFor({title, category: rec.market, site: 'US'});
  if (POLICY.dropCertRequired && (cert.hard?.length ?? 0) > 0) {
    counts.dropped.certRequired += 1;
    continue;
  }

  const cached = detailCache.get(rec.asin) ?? null;
  let variationCount = rowVariation;
  if (cached && cached.variationCount !== null && cached.variationCount !== undefined) {
    variationCount = cached.variationCount;
  }
  if (
    variationLimitReason({limit: POLICY.maxVariationCount, variationCount}) &&
    variationCount !== null &&
    variationCount !== undefined
  ) {
    counts.dropped.cachedVariationOver += 1;
    continue;
  }

  if (cached) {
    counts.existingDetail += 1;
    if (cached.weightKg !== null && cached.weightKg > 0) {
      counts.existingWeightKnown += 1;
      if (cached.weightKg > POLICY.maxWeightKg) {
        counts.existingWeightOver += 1;
        counts.dropped.cachedWeightOver += 1;
        continue;
      }
      counts.existingWeightPass += 1;
      known.push({
        asin: rec.asin,
        title,
        market: rec.market,
        weightKg: cached.weightKg,
        variationCount,
        rounds: rec.rounds,
      });
      continue;
    }
  }

  counts.pendingWeight += 1;
  pending.push({
    asin: rec.asin,
    title,
    market: rec.market,
    price: row.price ?? null,
    sales: row.monthly_sales_volume ?? null,
    reviews: row.rating_count ?? null,
    star: row.ratings ?? null,
    variationCount: variationCount ?? null,
    rounds: rec.rounds,
    oldGroups: rec.oldGroups,
  });
}

try {
  const oldEarly = JSON.parse(readFileSync(join(REPO, 'out', 'audit', 'offline-olddata-eligible-all.json'), 'utf8'));
  counts.oldEarlyHard = Array.isArray(oldEarly) ? oldEarly.length : 0;
  const oldSet = new Set(oldEarly.map((x) => String(x.asin).toUpperCase()));
  counts.oldEarlyStillPending = pending.filter((x) => oldSet.has(x.asin)).length;
} catch {
  counts.oldEarlyHard = null;
}

const rankKey = (asin) => createHash('sha256').update(`${SEED}|${asin}`).digest('hex');
pending.sort((a, b) => rankKey(a.asin).localeCompare(rankKey(b.asin)));
const sample = pending.slice(0, LIMIT).map((x) => x.asin);

const screenFile = join(OUT, 'rescreen.json');
writeFileSync(
  screenFile,
  `${JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      scope: '旧五轮蓝海快照（12/15–16）→ 今天的新入口硬门；旧类目/品级自定线不再硬拦',
      profile: {description, policy: POLICY},
      counts,
      sample: {seed: SEED, limit: LIMIT, asins: sample},
      known,
      pendingWeight: pending,
    },
    null,
    1,
  )}\n`,
  'utf8',
);

console.log(`旧五轮原始行 ${rowsOcc}，去重 ASIN ${pool.size}`);
console.log(`离线新入口重筛：${JSON.stringify(counts.dropped)}`);
console.log(
  `已有详情 ${counts.existingDetail} 个，其中重量已知 ${counts.existingWeightKnown}、过线 ${counts.existingWeightPass}、超重 ${counts.existingWeightOver}`,
);
console.log(`待补重量 ${counts.pendingWeight} 个；确定性样本 ${sample.length} 个（seed=${SEED}）`);
console.log(`离线重筛文件：${screenFile}`);
if (LIMIT === 0 && !APPLY) {
  console.log('没有 --limit，不发请求。');
  process.exit(0);
}
if (!APPLY) {
  console.log('还没加 --apply：只写了样本名单，没有调用 product_detail、没有花积分。');
  process.exit(0);
}
if (!sample.length) {
  console.log('样本为空，不调用。');
  process.exit(0);
}

const {startRun, guardedCall, stats} = await import(mod('selection-engine/platforms/core/budget.mjs'));
const {fetchCreditLeft} = await import(mod('selection-engine/platforms/core/usage.mjs'));
startRun({label: 'audit:olddata-weight-backfill', maxCalls: sample.length + 5, platform: 'amazon'});

const {f: resultsFile, byAsin: prior} = readLedger(OUT);
let before = null;
let after = null;
try {
  before = (await fetchCreditLeft()).creditLeft;
  console.log(`调用前余额：${before ?? '未知'}`);
} catch (e) {
  console.log(`调用前余额没取到：${String(e?.message ?? e).slice(0, 100)}`);
}
const todo = sample.filter((a) => !prior.has(a));
if (Number.isFinite(before) && before < todo.length) {
  console.log(`余额 ${before} 不够 ${todo.length} 个详情调用（每个约 1 积分），这次不调用。`);
  process.exit(2);
}
console.log(`要补 ${todo.length} 个（已有结果 ${sample.length - todo.length} 个，不重复调；并发 ${CONCURRENCY}）`);
let cursor = 0;
let done = 0;
let stop = false;
const worker = async () => {
  while (!stop) {
    const i = cursor++;
    if (i >= todo.length) return;
    const asin = todo[i];
    let rec;
    try {
      const raw = await guardedCall('product_detail', {asin, amz_site: 'US'});
      const d = fromProductDetail(raw);
      rec = {
        at: new Date().toISOString(),
        asin,
        ok: true,
        weightKg: d.weightKg,
        variationCount: d.variationCount,
        fulfillmentFee: d.fulfillmentFee,
        platformFulfilled: d.platformFulfilled,
        dimsCm: d.dimsCm,
        sellerCountry: d.sellerCountry,
      };
    } catch (e) {
      rec = {at: new Date().toISOString(), asin, ok: false, error: String(e?.message ?? e).slice(0, 200)};
      if (e?.name === 'BudgetExceeded') stop = true;
    }
    appendFileSync(resultsFile, `${JSON.stringify(rec)}\n`, 'utf8');
    prior.set(asin, rec);
    done += 1;
    if (done % 50 === 0 || done === todo.length) {
      const oks = [...prior.values()].filter((r) => r.ok).length;
      console.log(`  ${done}/${todo.length} 已写，全部累计成功 ${oks}`);
    }
    if (rec.ok === false && /BudgetExceeded|Budget|调用上限|积分/.test(rec.error ?? '')) stop = true;
  }
};
await Promise.all(Array.from({length: Math.min(CONCURRENCY, todo.length)}, () => worker()));
try {
  after = (await fetchCreditLeft()).creditLeft;
  console.log(`调用后余额：${after ?? '未知'}`);
} catch (e) {
  console.log(`调用后余额没取到：${String(e?.message ?? e).slice(0, 100)}`);
}

const rows = sample.map((asin) => prior.get(asin)).filter(Boolean);
const oks = rows.filter((r) => r.ok);
const weights = oks.map((r) => r.weightKg).filter((v) => Number.isFinite(v) && v > 0);
const summary = {
  at: new Date().toISOString(),
  sampleSize: sample.length,
  results: rows.length,
  ok: oks.length,
  failed: rows.filter((r) => !r.ok).length,
  weightKnown: weights.length,
  weightMissing: oks.length - weights.length,
  weightPass: weights.filter((w) => w <= POLICY.maxWeightKg).length,
  weightOver: weights.filter((w) => w > POLICY.maxWeightKg).length,
  variationPass: oks.filter((r) => typeof r.variationCount === 'number' && r.variationCount <= POLICY.maxVariationCount)
    .length,
  variationOver: oks.filter((r) => typeof r.variationCount === 'number' && r.variationCount > POLICY.maxVariationCount)
    .length,
  variationMissing: oks.filter((r) => typeof r.variationCount !== 'number').length,
  balanceBefore: before,
  balanceAfter: after,
  actualCredits: Number.isFinite(before) && Number.isFinite(after) ? before - after : null,
  guarded: {
    calls: stats().calls,
    creditUsed: stats().creditUsed,
    creditUsedMeasured: stats().creditUsedMeasured,
    failed: stats().failed,
    stopReason: stats().stopReason,
  },
};
writeFileSync(join(OUT, 'detail-sample-summary.json'), `${JSON.stringify(summary, null, 1)}\n`, 'utf8');
writeFileSync(join(OUT, 'detail-results.json'), `${JSON.stringify(rows, null, 1)}\n`, 'utf8');
console.log(JSON.stringify(summary, null, 1));
