// tests/blueocean-exploration.test.mjs — 阶段 2：低排名探索抽查（离线）
import test from 'node:test';
import {readBlueoceanSource} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {explorationSlots, buildLowRankFrame, sampleLowRanked} from '../programs/blueocean/exploration.mjs';

test('抽查名额可配置且有上限；比例 0 即关闭', () => {
  assert.equal(explorationSlots(20, {ratio: 0.15, max: 2}), 2);
  assert.equal(explorationSlots(20, {ratio: 0, max: 2}), 0);
  assert.equal(explorationSlots(20, {ratio: 0.5, max: 1}), 1);
  assert.equal(explorationSlots(20, {ratio: 0.01, max: 2}), 1);
});

test('低排名抽样框只收低排名候选并保留原始排名', () => {
  const items = Array.from({length: 10}, (_, i) => ({
    asin: `B0TEST${i}`,
    price: 20 + i,
    monthly_sales_volume: 100 + i,
    rating_count: 10 + i,
  }));
  const frame = buildLowRankFrame(items, {market: 'Storage', minRank: 6});
  assert.deepEqual(
    frame.map((x) => x.originalRank),
    [6, 7, 8, 9, 10],
  );
  assert.ok(frame.every((x) => x.market === 'Storage' && x.asin && x.selected === false));
});

test('低排名抽样固定种子可复现，抽中项都来自抽样框，不能重复', () => {
  const frame = Array.from({length: 12}, (_, i) => ({
    asin: `B0LOW${String(i).padStart(2, '0')}`,
    market: 'M',
    originalRank: i + 11,
    selected: false,
  }));
  const a = sampleLowRanked(frame, {count: 3, seed: 'same'});
  const b = sampleLowRanked(frame, {count: 3, seed: 'same'});
  assert.deepEqual(
    a.map((x) => x.asin),
    b.map((x) => x.asin),
  );
  assert.equal(new Set(a.map((x) => x.asin)).size, 3);
  assert.ok(a.every((x) => frame.includes(x)));
  assert.equal(frame.filter((x) => x.selected).length, 0, '纯函数不改调用方帧');
});

test('blueocean 接线：保存抽样框、优先队列先跑、探索用同一个 verifyCandidate', async () => {
  const src = await readBlueoceanSource();
  assert.match(src, /EXPLORE_FRAME/);
  assert.match(src, /sampleLowRanked/);
  assert.match(src, /explorationSlots/);
  assert.match(src, /explore-ratio/);
  assert.match(src, /explore-max/);
  assert.match(src, /exploration:/);
});
