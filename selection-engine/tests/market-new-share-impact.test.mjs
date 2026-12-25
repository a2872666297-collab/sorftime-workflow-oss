// market-new-share-impact.test.mjs — 历史回放的纯函数（离线，0 积分，不读真实产物）
import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeImpact, formatImpact} from '../audit/market-new-share-impact.mjs';

const run = (markets, picks = []) => ({file: 'x', json: {passedMarkets: markets, picks}});
const market = (name, share, avgRev) => ({name, marketSignals: {newProduct3mShare: share, avgReviewCount: avgRev}});

test('汇总：新品占比低于线的比例、缺数据不计入分母', () => {
  const stats = summarizeImpact([
    run([market('A', 2.7, 800), market('B', 8, 600), market('C', null, 500)]),
    run([market('D', 0.5, 3000), market('E', 12, 100)]),
  ]);
  assert.equal(stats.total, 5);
  assert.equal(stats.known, 4, '缺新品占比的类目不进分母');
  assert.equal(stats.under, 2, '只有 A(2.7) 和 D(0.5) 低于 5%');
  assert.equal(stats.picksTotal, 0);
});

test('死水：平均评论 ≥ 线且新品占比严格 0% 才算；0.5% 不算', () => {
  const stats = summarizeImpact([run([market('Dead', 0, 3000), market('Near', 0.5, 3000), market('LowRev', 0, 900)])]);
  assert.equal(stats.deadWater, 1);
  assert.deepEqual(
    stats.detail.map((d) => d.name),
    ['Dead'],
  );
  // 阈值可调：把评论线降到 800，LowRev 也算死水
  assert.equal(summarizeImpact([run([market('LowRev', 0, 900)])], {deadWaterReviews: 800}).deadWater, 1);
});

test('候选统计与文案：数字写对，不编造', () => {
  const stats = summarizeImpact([
    run([market('A', 2.7, 800)], [{marketSignals: {newProduct3mShare: 2.7}}, {marketSignals: {}}]),
  ]);
  assert.equal(stats.picksTotal, 2);
  assert.equal(stats.picksUnder, 1);
  const text = formatImpact({...stats, runs: 1}).join('\n');
  assert.match(text, /过闸类目：1/);
  assert.match(text, /会拦 1\/1（100%）/);
  assert.match(text, /别据此写死阈值/);
  assert.equal(
    formatImpact({total: 0, known: 0, under: 0, deadWater: 0, picksTotal: 0, picksUnder: 0}).join('\n').includes('n/a'),
    true,
  );
});
