// tests/blueocean-scan-counts.test.mjs — 方向词 / 类目数默认按预算自动算，手写方向词不截断（0 积分）
//
// 2026-12-23 用户定调：不再"不传参就隐藏收窄成 20 词 / 30 类目"，改成按预算自动算；
// 手写的 --directions 不被 seeds 截断。都是自定线，--seeds / --markets 仍可显式覆盖。
import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveScanCounts, directionList, SCAN_DEFAULTS} from '../programs/blueocean/scan-counts.mjs';

test('方向词数按预算自动算：预算越大词越多，夹在 20–120 之间', () => {
  // 每词约 indexMaxPages × potential_product 单价（默认 3 页 × 2 积分 = 6 积分），方向词扫描最多占预算 15%
  const big = resolveScanCounts({creditBudget: 15000, indexMaxPages: 3, perPageCredits: 2});
  assert.equal(big.seeds, SCAN_DEFAULTS.seedsMax, '15000 积分足够封顶');
  const mid = resolveScanCounts({creditBudget: 3000, indexMaxPages: 3, perPageCredits: 2});
  assert.equal(mid.seeds, 75, '3000×15%÷6 = 75');
  const small = resolveScanCounts({creditBudget: 1000, indexMaxPages: 3, perPageCredits: 2});
  assert.equal(small.seeds, 25, '1000×15%÷6 = 25');
  const tiny = resolveScanCounts({creditBudget: 500, indexMaxPages: 3, perPageCredits: 2});
  assert.equal(tiny.seeds, SCAN_DEFAULTS.seedsMin, '预算再小也不低于下限 20');
  assert.match(big.seedsWhy, /按预算/);
});

test('类目数默认 100（实际验多少由预算 40% 截断），不再隐藏收窄成 30', () => {
  const r = resolveScanCounts({creditBudget: 15000});
  assert.equal(r.markets, 100);
  assert.match(r.marketsWhy, /40%/);
});

test('显式 --seeds / --markets 一律以卖家给的为准', () => {
  const r = resolveScanCounts({creditBudget: 15000, seedsArg: 24, marketsArg: 30});
  assert.equal(r.seeds, 24);
  assert.equal(r.markets, 30);
  assert.match(r.seedsWhy, /显式/);
  assert.match(r.marketsWhy, /显式/);
});

test('显式给了 0 / 负数 / 非数字：直接报错，不回落更宽口径（评审重要1）', () => {
  assert.throws(() => resolveScanCounts({creditBudget: 15000, seedsArg: 0}), /--seeds 要正整数/);
  assert.throws(() => resolveScanCounts({creditBudget: 15000, seedsArg: -5}), /--seeds 要正整数/);
  assert.throws(() => resolveScanCounts({creditBudget: 15000, seedsArg: 'abc'}), /--seeds 要正整数/);
  assert.throws(() => resolveScanCounts({creditBudget: 15000, marketsArg: 0}), /--markets 要正整数/);
});

test('预算不设限（--credit-budget=0）取上限，不收窄到下限（评审重要2）', () => {
  const r = resolveScanCounts({creditBudget: 0});
  assert.equal(r.seeds, SCAN_DEFAULTS.seedsMax);
  assert.match(r.seedsWhy, /不设限/);
  // 预算缺失（没传）按不设限处理，同样不炸
  assert.equal(resolveScanCounts({}).seeds, SCAN_DEFAULTS.seedsMax);
});

test('预算太小按下限扫时要说清会超出 15% 份额（评审重要2）', () => {
  const r = resolveScanCounts({creditBudget: 500, indexMaxPages: 3, perPageCredits: 2});
  assert.equal(r.seeds, SCAN_DEFAULTS.seedsMin);
  assert.match(r.seedsWhy, /下限/);
  assert.match(r.seedsWhy, /超出/);
});

test('手写的方向词不被 seeds 截断；程序自己抽的才按 seeds 截', () => {
  const dirs = Array.from({length: 24}, (_, i) => `word ${i + 1}`);
  assert.equal(directionList({dirs, seeds: 20, explicit: true}).length, 24, '手写的全用');
  assert.equal(directionList({dirs, seeds: 20, explicit: false}).length, 20, '程序生成的按 seeds 截');
  assert.deepEqual(directionList({dirs: [], seeds: 20, explicit: true}), []);
});
