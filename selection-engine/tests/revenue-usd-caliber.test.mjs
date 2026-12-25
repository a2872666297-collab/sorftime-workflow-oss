// tests/revenue-usd-caliber.test.mjs — "月销售额 ≥N 美元"这条线的币种口径（2026-12-01）
//
// 由来：Shopee 一览表说"可做 5 个"，方案卡却说"没有一个品够到铺货"，卡住的线写的是
//   「月销售额 S$291.6 | ≥3000美元」——拿新币直接跟美元阈值比。
// 规则：折不出美元就是 unknown（进核对清单），不拿本币顶。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readValue} from '../programs/select/card.mjs';

const read = {from: 'derived', id: 'revenueUsd'};

test('美元站：priceUsd 空时用 price（本位就是美元）', () => {
  const out = readValue(read, {candidate: {salesMonthly: 100, price: 30}, meta: {currency: 'USD'}});
  assert.equal(out.value, 3000);
});

test('非美元站：有折美元价就用它', () => {
  const out = readValue(read, {candidate: {salesMonthly: 100, price: 2, priceUsd: 1.5}, meta: {currency: 'SGD'}});
  assert.equal(out.value, 150);
});

test('非美元站：没折美元价 → 算不出（不是 0、也不是拿本币顶）', () => {
  const out = readValue(read, {candidate: {salesMonthly: 324, price: 0.9}, meta: {currency: 'SGD'}});
  assert.equal(out.value, null, 'S$291 不能跟 $3000 这条线比');
  assert.match(out.note, /算不出/);
});

test('币种没给时不猜（宁可 unknown）', () => {
  const out = readValue(read, {candidate: {salesMonthly: 100, price: 30}, meta: {}});
  assert.equal(out.value, null);
});
