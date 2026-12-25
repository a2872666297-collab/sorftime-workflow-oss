import test from 'node:test';
import {readFileSync} from 'node:fs';
import {readBlueoceanSource} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {blueoceanWeightRank, blueoceanWeightRankInput} from '../local/tasks.mjs';
import {rankBlueoceanWeighted} from '../programs/blueocean/weight-rank.mjs';

const picks = [
  {
    asin: 'B0A',
    title: 'Wooden rack',
    market: 'Pasta racks',
    price: 19.99,
    sales: 170,
    reviews: 30,
    star: 4.5,
    ageMonths: 10,
    trendYoy: 8,
    top3Share: 30,
    headroomPct: 20,
    costPct: 25,
    adSharePct: 20,
    signals: {weightKg: 0.5},
  },
  {
    asin: 'B0B',
    title: 'Tool mats',
    market: 'Tool holders',
    price: 39.99,
    sales: 229,
    reviews: 100,
    star: 4.3,
    ageMonths: 15,
    trendYoy: 3,
    top3Share: 40,
    headroomPct: 15,
    costPct: 35,
    adSharePct: 40,
    signals: {weightKg: 0.7},
  },
  {
    asin: 'B0C',
    title: 'Steamer',
    market: 'Steamers',
    price: 32.99,
    sales: 121,
    reviews: 12,
    star: 4.6,
    ageMonths: 11,
    trendYoy: 12,
    top3Share: 22,
    headroomPct: 30,
    costPct: 22,
    adSharePct: 20,
    signals: {weightKg: 0.9},
  },
];

test('重量后排序：只用已核字段，不混入未核利润/库存，漏排 id 补末尾', () => {
  const input = blueoceanWeightRankInput(picks);
  assert.equal(input.rows[0].fulfillment_share_pct, 25);
  assert.equal(input.rows[0].weight_kg, 0.5);
  assert.equal(input.rows[0].net_after_ad_local, undefined);
  assert.equal(input.rows[0].supplier_stock, undefined);
  const r = blueoceanWeightRank.validate({order: [3, 99], items: [{id: 3, reason: '类目涨，评论少'}]}, input);
  assert.equal(r.ok, true);
  assert.deepEqual(r.value.order, ['3', '1', '2']);
  assert.equal(r.value.notes['3'], '类目涨，评论少');
  assert.equal(r.dropped.length, 1);
});

test('重量后排序接线：按模型 order 重排并挂理由；失败不丢候选', async () => {
  const r = await rankBlueoceanWeighted(picks, {
    run: async () => ({ok: true, value: {order: ['3', '1', '2'], notes: {3: '先算它'}}}),
  });
  assert.deepEqual(
    r.order.map((p) => p.asin),
    ['B0C', 'B0A', 'B0B'],
  );
  assert.equal(r.notes.get('B0C'), '先算它');
  assert.equal(r.stats.ok, true);
  const f = await rankBlueoceanWeighted(picks, {run: async () => ({ok: false, errors: ['模型没跑成']})});
  assert.deepEqual(
    f.order.map((p) => p.asin),
    ['B0A', 'B0B', 'B0C'],
  );
  assert.equal(f.stats.ok, false);
});

test('重量后排序从 run-paths 引入 mod，不从 ctx 解构（F-008 拆分回归）', () => {
  const src = readFileSync(new URL('../programs/blueocean/run-weight-rank.mjs', import.meta.url), 'utf8');
  assert.match(src, /import \{mod\} from '\.\/run-paths\.mjs'/);
  assert.doesNotMatch(src, /\bmod\b[^\n]*\} = ctx/);
});

test('主流程：补完重量、进池前调用 weight-rank，再 poolFrom', async () => {
  const src = await readBlueoceanSource();
  const rankAt = src.indexOf('rankBlueoceanWeighted(picks');
  const poolAt = src.indexOf('poolFrom(primaryPicks, poolTarget)');
  assert.ok(rankAt > 0 && poolAt > 0 && rankAt < poolAt);
  assert.match(src, /p\.weightRank = i \+ 1/);
  assert.match(src, /weightRanking/);
});
