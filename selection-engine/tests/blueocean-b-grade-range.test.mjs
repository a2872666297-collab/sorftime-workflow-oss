// tests/blueocean-b-grade-range.test.mjs — B 级参考价要给区间（最低/中位/最高），算账仍用中位（0 积分）
//
// 2026-12-23 用户定调：参考价不能只给一个数——同一品两轮抽到的同类挂牌不同、中位数会漂，
// 报告要把最低/中位/最高摆出来，算账继续用中位（口径不变）。
import './_fx.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {applyBGradeQuote} from '../economics/supply-join/b-grade.mjs';

const offer = (id, listedPrice) => ({
  productId: id,
  title: `offer ${id}`,
  url: `https://example.com/${id}`,
  photo: null,
  storeName: `store ${id}`,
  listedPrice,
  moq: 1,
  monthlySales: 10,
  sourceKind: 'keyword',
});

const ctxOf = (prices, {retailUsd = 20, itemsPerPackage = 1} = {}) => ({
  screenState: {
    screened: true,
    matchedOffers: new Map(prices.map((p, i) => [`p${i}`, offer(`p${i}`, p)])),
  },
  detailRejected: new Set(),
  productForEcon: {price: retailUsd},
  econPriceUsd: retailUsd,
  product: {currency: 'USD'},
  marketRec: {currency: 'USD'},
  itemsPerPackageEarly: itemsPerPackage,
  log: [],
  logFn: () => {},
});

test('B 级报价给最低/中位/最高，算账仍用中位', () => {
  const {quote, bGrade} = applyBGradeQuote(ctxOf([10, 12, 14, 16, 18]), null);
  assert.ok(quote, '应该生成 B 级报价');
  assert.equal(bGrade.minCny, 10);
  assert.equal(bGrade.midCny, 14);
  assert.equal(bGrade.maxCny, 18);
  assert.equal(bGrade.samples, 5);
  assert.deepEqual(quote.priceRangeCny, {min: 10, mid: 14, max: 18, samples: 5});
  assert.equal(quote.unitPriceCny, 14, '算账用中位，口径不变');
  assert.match(quote.note, /最低 ¥10/);
  assert.match(quote.note, /最高 ¥18/);
});

test('剔掉 C 级可疑低价后，区间按剩下的样本算', () => {
  // 售价 $20、汇率 7.2 → 零售 ¥144；低于 2%（¥2.88）的挂牌按 C 级剔除
  const {quote, bGrade} = applyBGradeQuote(ctxOf([1, 2, 12, 14, 16]), null);
  assert.equal(bGrade.cDropped, 2);
  assert.equal(bGrade.minCny, 12);
  assert.equal(bGrade.midCny, 14);
  assert.equal(bGrade.maxCny, 16);
  assert.equal(quote.unitPriceCny, 14);
});

test('有详情价（A 级）时不生成 B 级、没有区间', () => {
  const detail = {unitPriceCny: 9, priceBasis: 'detail', placeholder: false};
  const {quote, bGrade} = applyBGradeQuote(ctxOf([10, 12, 14]), detail);
  assert.equal(quote, detail);
  assert.equal(bGrade, null);
});

test('深挖侧文案也统一给最低/最高（评审重要5：同一份 B 级报价不能两套区间说法）', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.match(read('../economics/supply-join/result.mjs'), /最低 ¥/);
  assert.match(read('../economics/supply-join/economics.mjs'), /最低 ¥/);
  assert.match(read('../economics/cost-stack/render.mjs'), /最低 ¥/);
});
