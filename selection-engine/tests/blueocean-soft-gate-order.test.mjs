// blueocean-soft-gate-order.test.mjs — 软门槛确定性降权（2026-12-19 复核补，离线，0 积分）
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv} from './_offline.mjs';
offlineEnv();
const {runWeightRank} = await import('../programs/blueocean/run-weight-rank.mjs');
const {pickSectionLines} = await import('../programs/blueocean/markdown-sections.mjs');

test('软门槛命中确定性排后：本地模型失败时 weight-rank 也把有 softGateHits 的候选放后面', async () => {
  const clean = {
    asin: 'B0CLEAN001',
    title: 'Clean item',
    market: 'M',
    price: 25,
    sales: 300,
    reviews: 20,
    star: 4.5,
    ageMonths: 8,
    trendYoy: 10,
    top3Share: 20,
    headroomPct: 30,
    costPct: 20,
    adSharePct: 10,
    signals: {weightKg: 0.4},
    rank: {weak: 0.5, sum: 1, unknown: 0, known: 5},
    softGateHits: [],
    softWarnings: [],
  };
  const soft = {
    ...clean,
    asin: 'B0SOFT0001',
    title: 'Soft-gate hit item',
    // 各项余量故意更好，确保只靠软门槛命中也能被压到后面
    price: 30,
    sales: 800,
    reviews: 5,
    ageMonths: 2,
    costPct: 10,
    softGateHits: ['需要认证：CPC（软门槛，只打标签不淘汰）'],
    softWarnings: ['需要认证：CPC（软门槛，只打标签不淘汰）'],
  };
  let spans = 0;
  const ctx = {
    poolTarget: 2,
    log: () => {},
    beginSpan: () => ({n: ++spans}),
    endSpan: () => {},
    assertOnlyReordered: () => {},
    poolFrom: (picks, limit) => ({pool: picks.slice(0, limit), overflow: 0, scanned: picks.length}),
    picks: [soft, clean],
  };
  const out = await runWeightRank(ctx);
  assert.deepEqual(
    out.picks.map((p) => p.asin),
    ['B0CLEAN001', 'B0SOFT0001'],
    '模型没跑成时（离线环境）软门槛命中候选也要确定性排后',
  );
  assert.deepEqual(
    out.pickedPool.map((p) => p.asin),
    ['B0CLEAN001', 'B0SOFT0001'],
  );
  assert.equal(out.picks[1].softGateHits.length, 1);
});

test('上架月数被显式设为不限（ageRankLimit=null）时老品确定性排后（本地模型失败也生效）', async () => {
  const {readFileSync} = await import('node:fs');
  const {ageRankLimit, AGE_RANK_REF_MONTHS} = await import('../programs/blueocean/entry-policy.mjs');
  const {marginUnder, rankOf} = await import('../programs/blueocean/rules.mjs');
  assert.equal(ageRankLimit(null), AGE_RANK_REF_MONTHS);
  assert.equal(ageRankLimit(24), 24);
  const rankFor = (age) => rankOf([{name: '上架', value: marginUnder(age, ageRankLimit(null))}]);
  assert.ok(rankFor(120).weak < rankFor(1).weak, '老品余量更低');
  const pickSrc = readFileSync(new URL('../programs/blueocean/run-entry-pick.mjs', import.meta.url), 'utf8');
  const catSrc = readFileSync(new URL('../programs/blueocean/run-entry-category.mjs', import.meta.url), 'utf8');
  assert.match(pickSrc, /ageRankLimit\(P_AGE_MAX_MONTHS\)/);
  assert.match(catSrc, /ageRankLimit\(P_AGE_MAX_MONTHS\)/);
  const base = {
    title: 'Item',
    market: 'M',
    price: 25,
    sales: 300,
    reviews: 20,
    star: 4.5,
    trendYoy: 10,
    top3Share: 20,
    headroomPct: 30,
    costPct: 20,
    adSharePct: 10,
    signals: {weightKg: 0.4},
    softGateHits: [],
    softWarnings: [],
  };
  const old = {...base, asin: 'B0OLD00001', ageMonths: 120, rank: rankFor(120)};
  const fresh = {...base, asin: 'B0FRESH001', ageMonths: 1, rank: rankFor(1)};
  const ctx = {
    poolTarget: 2,
    log: () => {},
    beginSpan: () => null,
    endSpan: () => {},
    assertOnlyReordered: () => {},
    poolFrom: (picks, limit) => ({pool: picks.slice(0, limit), overflow: 0, scanned: picks.length}),
    picks: [old, fresh],
  };
  const out = await runWeightRank(ctx);
  assert.deepEqual(
    out.picks.map((p) => p.asin),
    ['B0FRESH001', 'B0OLD00001'],
    '上架月数按参考月数 36 比较时老品按余量确定性靠后，不靠模型',
  );
});

test('候选节：软门槛策略下旧“硬门/提醒不会留”的文案不再出现', () => {
  const policy = {entryGateModes: {ageMaxMonths: 'soft'}};
  const lines = pickSectionLines({
    picks: [],
    CUR: '$',
    imageGate: 0,
    referenceRanking: {},
    funnelView: {
      rows: 0,
      gatePassed: 0,
      deepChecked: 0,
      released: 0,
      keywordBlocked: 0,
      imagePaused: 0,
      skipped: 0,
      cheapDrops: 0,
    },
    policy,
  }).join('\n');
  assert.match(lines, /软门槛命中只打标签和排序靠后提醒/);
  assert.doesNotMatch(lines, /提醒不会让未达线的品留在这里/);
});
