import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readValue, cardOf} from '../programs/select/card.mjs';
import {STRATEGIES} from '../knowledge/playbooks.mjs';

test('价格 0 是"没采到"的哨兵，不是真价格（金标准盲测踩到）', () => {
  const read = {from: 'candidate', path: 'priceUsd'};
  assert.equal(readValue(read, {candidate: {priceUsd: 0}, meta: {currency: 'USD'}}).value, null);
  assert.equal(readValue(read, {candidate: {price: 0}, meta: {currency: 'USD'}}).value, null);
  assert.equal(readValue(read, {candidate: {price: 13.99}, meta: {currency: 'USD'}}).value, 13.99);
});

test('历史快照价 0 时不能把爆款判成"不做"（应进核对清单而不是否决）', () => {
  // 2026-01 快照实测：B0FB92WTCZ 当时月销 7515、评论 2656、评分 4.7，但 price 回 0。
  const c = {
    id: 'B0FB92WTCZ',
    market: 'Ironing Boards',
    price: 0,
    priceUsd: 0,
    salesMonthly: 7515,
    reviewCount: 2656,
    star: 4.7,
  };
  const card = cardOf(c, {
    strategy: STRATEGIES.jingpin,
    market: null,
    settings: {},
    meta: {platform: 'amazon', currency: 'USD', gapThresholds: {main: 15}},
  });
  const failedLabels = card.failed.map((f) => f.label);
  assert.ok(!failedLabels.includes('售价下限'), '价 0 不该被判成"售价低于下限"');
  assert.ok(
    card.verify.some((v) => v.key === 'product.priceMin'),
    '应该进核对清单：价格没采到',
  );
});
