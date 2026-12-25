// tests/select-weight-topup.test.mjs — 初筛补重量：写回重量 + 按两条线重判（不花积分）
//
// 2026-12-09：隐赚榜回包 25 个字段里没有重量，详情只花在"判不准"的品上——一轮 42 个可做里 34 个没重量，
// "只找轻小件"这个画像前提等于没验证。补一次详情后按两条线重判（用户定调：运费占售价、重量都要看）：
//   ① 履约费占售价超 30%；② 单件超 2kg；③ 轻得像解析错（<0.05kg）。任何一条踩到都降待核。
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv} from './_offline.mjs';

offlineEnv();
globalThis.fetch = async () => {
  throw new Error('select-weight-topup 测试不许发真实请求');
};
const {applyWeightTopup} = await import('../programs/select/flow.mjs');

const pick = (id, over = {}) => ({
  verdict: '可做',
  pending: [],
  ...over,
  row: {id, weightKg: null, fulfillmentFee: null, ...(over.row ?? {})},
});

test('补到重量、运费占比和重量都没超：写回，判定不动', () => {
  const x = pick('B1', {row: {price: 30}});
  const found = new Map([['B1', {id: 'B1', weightKg: 0.4, fulfillmentFee: 5.2}]]);
  const r = applyWeightTopup([x], found);
  assert.equal(r.filled, 1);
  assert.equal(r.downgraded, 0);
  assert.equal(x.row.weightKg, 0.4);
  assert.equal(x.row.fulfillmentFee, 5.2);
  assert.equal(x.verdict, '可做');
  assert.deepEqual(x.pending, []);
});

test('运费占售价超 25%：降待核，原因写清是多少', () => {
  const x = pick('B2', {row: {price: 30}});
  const found = new Map([['B2', {id: 'B2', weightKg: 0.8, fulfillmentFee: 12}]]);
  const r = applyWeightTopup([x], found);
  assert.equal(r.downgraded, 1);
  assert.equal(x.verdict, '待核');
  assert.match(x.pending.join(), /40%/);
  assert.match(x.pending.join(), /超 25%/);
});

test('单件超 2kg：运费占比不高也降待核（头程仓储退货都更贵）', () => {
  const x = pick('B3', {row: {price: 100}});
  const found = new Map([['B3', {id: 'B3', weightKg: 3.2, fulfillmentFee: 6}]]);
  const r = applyWeightTopup([x], found);
  assert.equal(r.downgraded, 1);
  assert.equal(x.verdict, '待核');
  assert.match(x.pending.join(), /3\.2kg/);
  assert.match(x.pending.join(), /超 2kg/);
});

test('轻得像解析错（<0.05kg）：降待核', () => {
  const x = pick('B4', {row: {price: 30}});
  const found = new Map([['B4', {id: 'B4', weightKg: 0.01, fulfillmentFee: 1}]]);
  const r = applyWeightTopup([x], found);
  assert.equal(r.downgraded, 1);
  assert.equal(x.verdict, '待核');
  assert.match(x.pending.join(), /偏轻/);
});

test('详情没回来 / 没重量：不动判定，也不清空原有 pending', () => {
  const a = pick('B5', {pending: ['原有待核项']});
  const b = pick('B6', {pending: ['原有待核项']});
  const found = new Map([
    ['B5', {id: 'B5', missing: true}],
    ['B6', {id: 'B6', weightKg: null, fulfillmentFee: null}],
  ]);
  const r = applyWeightTopup([a, b], found);
  assert.equal(r.filled, 0);
  assert.equal(r.downgraded, 0);
  assert.equal(a.verdict, '可做');
  assert.deepEqual(b.pending, ['原有待核项']);
});

test('本来就是待核的品：补重只降不升', () => {
  const x = pick('B7', {verdict: '待核', row: {price: 30}});
  const found = new Map([['B7', {id: 'B7', weightKg: 0.3, fulfillmentFee: 3}]]);
  const r = applyWeightTopup([x], found);
  assert.equal(r.filled, 1);
  assert.equal(x.verdict, '待核', '补重量不改回可做');
});

test('空输入不炸', () => {
  assert.deepEqual(applyWeightTopup([], new Map()), {filled: 0, downgraded: 0});
  assert.deepEqual(applyWeightTopup(null, null), {filled: 0, downgraded: 0});
});
