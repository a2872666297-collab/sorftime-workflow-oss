// blueocean-discovery-prior.test.mjs — 发现层 0 成本粗排与类目覆盖（2026-12-20 评审返工，离线，0 积分）
import test from 'node:test';
import assert from 'node:assert/strict';
import {marketPriorScore, sortMarketsByPrior, marketCoverage} from '../programs/blueocean/discovery-prior.mjs';

test('类目 0 成本粗排 = 命中数 × 方向词数（不是 +1 平滑）；同分按命中数降序', () => {
  const a = {name: 'A', hits: 10, words: new Set(['w1'])};
  const b = {name: 'B', hits: 6, words: new Set(['w1', 'w2'])};
  assert.equal(marketPriorScore(a), 10);
  assert.equal(marketPriorScore(b), 12);
  assert.equal(marketPriorScore({hits: 5, words: []}), 5, '0 个词按 1 个算，不把命中清零');
  assert.deepEqual(
    sortMarketsByPrior([a, b]).map((x) => x.name),
    ['B', 'A'],
  );
  const c = {name: 'C', hits: 4, words: new Set(['x'])};
  const d = {name: 'D', hits: 2, words: new Set(['x', 'y'])};
  assert.deepEqual(
    sortMarketsByPrior([d, c]).map((x) => x.name),
    ['C', 'D'],
    '同粗排分按命中数',
  );
});

test('类目覆盖：未验 = 候选 − 已验，不出现负数', () => {
  assert.deepEqual(marketCoverage(509, 222), {total: 509, paid: 222, unverified: 287});
  assert.deepEqual(marketCoverage(10, 20), {total: 10, paid: 10, unverified: 0});
  assert.deepEqual(marketCoverage(0, 5), {total: 0, paid: 0, unverified: 0});
});
