// 多品小批量组合：总预算拆成 N 份，每品按"每品预算 ÷ 单件现金"拿件数；不够最小件数的进 skipped，不硬凑。
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildBasket, renderBasket} from '../programs/select/basket.mjs';

const rows = [
  {id: 'A1', verdict: '可做', price: 10, capital: {components: {unitCost: 3}}},
  {id: 'A2', verdict: '可做', price: 10, capital: {components: {unitCost: 3}}},
  {id: 'A3', verdict: '待核', price: 10, capital: {components: {unitCost: 3}}},
  {id: 'B1', verdict: '可做', price: 90}, // 单件现金估 27，每品预算 100 只够 3 件
  {id: 'C1', verdict: '不做', price: 1},
];

test('组合：按预算分份，每品至少 20 件，超的进 skipped，不做的不进', () => {
  const plan = buildBasket(rows, {budgetUsd: 300, size: 4, minUnits: 20});
  assert.equal(plan.perItemUsd, 75);
  assert.deepEqual(
    plan.items.map((x) => x.id),
    ['A1', 'A2', 'A3'],
  );
  assert.ok(plan.items.every((x) => x.units === 25 && x.spendUsd === 75));
  assert.equal(plan.totalSpendUsd, 225);
  assert.equal(plan.leftoverUsd, 75);
  assert.equal(plan.shortfall, 1);
  assert.ok(plan.skipped.some((s) => s.id === 'B1' && s.reason.includes('少于 20 件')));
  assert.ok(!plan.items.some((x) => x.id === 'C1'), '不做的不进组合');
});

test('组合：没有到岸成本时按售价 × 30% 粗估，并标「估」', () => {
  const plan = buildBasket([{id: 'X', verdict: '可做', price: 20}], {budgetUsd: 200, size: 1, minUnits: 10});
  assert.equal(plan.items.length, 1);
  assert.equal(plan.items[0].unitCashUsd, 6);
  assert.equal(plan.items[0].estimated, true);
  assert.equal(plan.items[0].units, 33);
});

test('组合：品不够时给 shortfall，报告表里写清没排进来的原因', () => {
  const plan = buildBasket([{id: 'X', verdict: '可做', price: 1000}], {budgetUsd: 100, size: 3, minUnits: 20});
  assert.equal(plan.items.length, 0);
  assert.equal(plan.shortfall, 3);
  const md = renderBasket(plan);
  assert.match(md, /多品小批量组合/);
  assert.match(md, /没排进来的/);
});

test('非美元站：优先用折算后的 priceUsd，fxNote 写进报告', () => {
  const plan = buildBasket([{id: 'S1', verdict: '可做', price: 100, priceUsd: 77.49}], {
    budgetUsd: 2000,
    size: 1,
    minUnits: 20,
    fxNote: '站点币种 SGD：售价按 2026-12-01 中间价折成美元',
  });
  assert.equal(plan.items.length, 1);
  assert.equal(plan.items[0].unitCashUsd, 23.25);
  assert.equal(plan.items[0].units, 86);
  const md = renderBasket(plan);
  assert.match(md, /汇率：站点币种 SGD/);
});
