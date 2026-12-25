// tests/recon-lines.test.mjs — 侦察数据进判断（2026-12-01）
//
// 起因：--recon 采回来的 SERP / 低价带以前只贴在"情报"段，不参与任何判断（"采了没用上"）。
// 现在按亚马逊官方卖家博客《選品八大關鍵指標》第六/第七条的口径接进判据：
//   ① 首页评论<100 的占比 ≥25% → 类目能接受新面孔（参考线，只扣分不判死）
//   ② 首页存在「评论<100 且月销额≥$5,000」的品 → 新人真赚得到钱（存在性，参考线）
// 纪律：没采到 → unknown（进核对清单，不当通过也不当否决）。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {summarizeSerp} from '../programs/select/recon.mjs';
import {cardOf, readValue, buildMarketRanks} from '../programs/select/card.mjs';
import {STRATEGIES} from '../knowledge/playbooks.mjs';

const serp = (items) => ({products: items});

test('summarizeSerp：按官方两个阈数一遍（评论<100 的个数、其中月销额≥$5000 的个数）', () => {
  const out = summarizeSerp(
    serp([
      {asin: 'A', brand: 'b1', ratingCount: 50, price: 30, monthlySalesVolume: 300}, // <100 且 9,000 → 指标七命中
      {asin: 'B', brand: 'b2', ratingCount: 80, price: 20, monthlySalesVolume: 10}, // <100 但 200
      {asin: 'C', brand: 'b1', ratingCount: 300, price: 40, monthlySalesVolume: 500},
      {asin: 'D', brand: 'b3', ratingCount: 1200, price: 25, monthlySalesVolume: 100},
      {asin: 'E', brand: 'b4', ratingCount: 90, price: 12, monthlySalesVolume: 200}, // <100 但 2,400
    ]),
    {id: 'C'},
  );
  assert.equal(out.organic, 5);
  assert.equal(out.lowReview100, 3, '评论<100 的应该有 3 个（50/80/90）');
  assert.equal(out.lowReview100HighRevenue, 1, '只有 A 同时满足评论<100 且月销额≥$5,000');
  assert.equal(out.lowReview, 3, '评论<200 的是 50/80/90 三个（<200 的口径比 <100 宽）');
  assert.equal(out.ourPos, 3);
});

test('readValue：SERP 占比算成百分数；没跑 --recon 就是 unknown，不是 0', () => {
  const on = readValue(
    {from: 'recon', path: 'serpNewFaceShare'},
    {candidate: {serpSlots: {organic: 20, lowReview100: 4}}},
  );
  assert.equal(on.value, 20);
  const off = readValue({from: 'recon', path: 'serpNewFaceShare'}, {candidate: {}});
  assert.equal(off.value, null);
  assert.match(off.note, /--recon/);
});

test('readValue：指标七返回命中个数；搜索结果报错时不当成 0 个', () => {
  const hit = readValue(
    {from: 'recon', path: 'serpLowReviewRevenue'},
    {candidate: {serpSlots: {organic: 20, lowReview100: 5, lowReview100HighRevenue: 2}}},
  );
  assert.equal(hit.value, 2);
  const err = readValue({from: 'recon', path: 'serpLowReviewRevenue'}, {candidate: {serpSlots: {error: '接口 500'}}});
  assert.equal(err.value, null);
});

test('参考线掉一半也不判死：首页位子为 0 只降成擦线（以前任何线差≥50% 直接不做）', () => {
  const cand = {
    id: 'B0RECON001',
    nodeId: '1',
    market: 'M',
    price: 34.99,
    priceUsd: 34.99,
    salesMonthly: 800,
    reviewCount: 20,
    star: 4.6,
    weightKg: 0.6,
    econ: {marginPct: 55, gapPt: 20, landedCost: 3, costBasis: 'same-offer'},
    capital: {cashRequiredUsd: 300, paybackMonths: 0.4},
    patent: {riskLevel: 'none'},
    // 首页 20 位里一个评论<100 的都没有 → 参考线 0/20 = 0%，差 25 个点 = 100%
    serpSlots: {organic: 20, lowReview100: 0, lowReview100HighRevenue: 0, brands: 9, ourPos: null},
    exitRules: [{condition: '14 天无销量', action: '停补'}],
  };
  const card = cardOf(cand, {strategy: STRATEGIES.puhuo, meta: {platform: 'amazon', currency: 'USD', settings: {}}});
  const reconFails = card.failed.filter((f) => String(f.key).startsWith('recon.'));
  assert.ok(reconFails.length >= 1, '两条参考线都不过，应该出现在"差在哪"里');
  assert.notEqual(card.verdict, '不做', '参考线不足不能单独判不做');
  assert.equal(card.verdict, '擦线');
});

test('类目层多了「低价压制」一维：不在低价榜上是 0（真实值），没采到才是缺', () => {
  const ranks = buildMarketRanks({
    markets: [
      {nodeId: '1', name: 'A', lowPriceBand: {notListed: true, scanned: 20}},
      {nodeId: '2', name: 'B', lowPriceBand: {lowPriceSalesShare: 40}},
      {nodeId: '3', name: 'C'},
    ],
  });
  const byName = new Map(ranks.map((r) => [r.name, r]));
  assert.equal(byName.get('A').ranks.lowPressure.rank, 1, '没有低价竞争排第 1');
  assert.equal(byName.get('B').ranks.lowPressure.rank, 2);
  assert.equal(byName.get('C').ranks.lowPressure, undefined, '没采到的类目不参与这一维');
});
