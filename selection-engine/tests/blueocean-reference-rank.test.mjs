import test from 'node:test';
import assert from 'node:assert/strict';
import {blueoceanReferenceRank, blueoceanReferenceRankInput} from '../local/tasks.mjs';
import {rankBlueoceanReferences} from '../programs/blueocean/reference-rank.mjs';

const picks = [
  {
    asin: 'B0A',
    title: 'Wooden pasta rack',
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
    account: {netAfterAd: 2, quote: {stock: 20}},
  },
  {
    asin: 'B0B',
    title: 'Magnetic tool mats',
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
    account: {netAfterAd: 1, quote: {stock: 9}},
  },
  {
    asin: 'B0C',
    title: 'Single spatula',
    market: 'Spatulas',
    price: 16.99,
    sales: 120,
    reviews: 12,
    star: 4.7,
    ageMonths: 6,
    trendYoy: 10,
    top3Share: 20,
    headroomPct: 30,
    costPct: 22,
    adSharePct: 18,
    account: {netAfterAd: 3, quote: {stock: 30}},
  },
];

test('本地参考物排序：只准用输入的 id，漏排的补末尾，编造的 id 丢掉', () => {
  const input = blueoceanReferenceRankInput(picks);
  assert.deepEqual(
    input.rows.map((r) => r.id),
    [1, 2, 3],
  );
  assert.equal(input.rows[0].monthly_sales, 170);
  assert.equal(input.rows[1].main_keyword_ad_share_pct, 40);

  const r = blueoceanReferenceRank.validate(
    {
      order: [3, 99, 1, 3],
      items: [
        {id: 3, reason: '类目在涨，评论少'},
        {id: 99, reason: '编造'},
      ],
    },
    input,
  );
  assert.equal(r.ok, true);
  assert.deepEqual(r.value.order, ['3', '1', '2']);
  assert.deepEqual(r.value.notes, {3: '类目在涨，评论少'});
  assert.ok(r.dropped.length >= 2);
  assert.equal(blueoceanReferenceRank.validate({order: [99]}, input).ok, false);
});

test('本地排序接线：按模型 order 重排，ASIN 理由挂回；漏排的候选还在', async () => {
  const run = async (name, input) => {
    assert.equal(name, 'blueocean-reference-rank');
    assert.equal(input.rows.length, 3);
    return {ok: true, value: {order: ['3', '1'], notes: {3: '数据最均衡', 1: '类目在涨'}}, model: 'local-fake', ms: 12};
  };
  const r = await rankBlueoceanReferences(picks, {run});
  assert.deepEqual(
    r.order.map((p) => p.asin),
    ['B0C', 'B0A', 'B0B'],
  );
  assert.equal(r.notes.get('B0C'), '数据最均衡');
  assert.equal(r.stats.ok, true);
  assert.equal(r.stats.attempted, true);
});

test('本地排序失败：保持原顺序，ok=false，不丢候选', async () => {
  const r = await rankBlueoceanReferences(picks, {run: async () => ({ok: false, errors: ['本地模型没跑成']})});
  assert.deepEqual(
    r.order.map((p) => p.asin),
    ['B0A', 'B0B', 'B0C'],
  );
  assert.equal(r.stats.ok, false);
  assert.equal(r.stats.failed, 1);
  assert.match(r.stats.errors.join('；'), /没跑成/);
});
