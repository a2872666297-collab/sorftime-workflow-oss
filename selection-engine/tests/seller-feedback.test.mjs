// tests/seller-feedback.test.mjs — 人给回样品/报价后，自动更新 claim chart、账和结论（离线）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applySellerFeedback} from '../audit/seller-feedback.mjs';

const review = {
  charts: [
    {
      no: 'US123B2',
      title: 'Test',
      detail: {legal_bucket: 'blocking'},
      chart: [
        {claimNo: 1, matched: [], missing: ['a tray surface', 'a conical column'], overlap: 0},
        {claimNo: 2, matched: [], missing: ['a lid'], overlap: 0},
      ],
    },
  ],
};
const candidate = {
  price: 30,
  account: {
    priceUsd: 30,
    quote: {cny: 2.5},
    goods: {usd: 0.36},
    totalCost: 15,
    grossProfit: 15,
    grossMarginPct: 50,
    adCostPerOrder: 5,
    netAfterAd: 10,
  },
};

test('回传特征说明 + 新报价：特征状态、毛利、结论一起更新', () => {
  const out = applySellerFeedback({
    review,
    candidate,
    input: {
      quoteCny: 3.53,
      features: [{no: 'US123B2', claimNo: 1, text: 'conical column', status: 'absent', evidence: '实拍没有立柱'}],
    },
  });
  assert.equal(out.featureUpdates.length, 1);
  assert.equal(out.featureUpdates[0].status, 'absent');
  assert.equal(out.charts[0].chart[0].sellerStatus, 'absent');
  assert.equal(out.charts[0].chart[1].sellerStatus, undefined);
  // 3.53/2.5=1.412 → goods 0.36→0.51，总成本 15→15.15，毛利 14.85，毛利率 49.5%
  assert.equal(out.after.grossMarginPct, 49.5);
  assert.match(out.decision, /可继续/);
  // 入参不被改
  assert.equal(review.charts[0].chart[0].sellerStatus, undefined);
});

test('回传特征"存在"→ 必须找律师/改款；新报价把毛利打到 15% 以下 → 改款', () => {
  const hit = applySellerFeedback({
    review,
    candidate,
    input: {features: [{no: 'US123B2', claimNo: 1, text: 'tray surface', status: 'present'}]},
  });
  assert.match(hit.decision, /律师|改款/);
  const low = applySellerFeedback({review, candidate, input: {quoteCny: 80}});
  assert.match(low.decision, /毛利/);
});
