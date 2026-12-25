// tests/trademark-reporting.test.mjs — 竞品品牌不是风险，自查的是自有品牌（离线）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decisionCardLines} from '../programs/blueocean/report.mjs';

const profile = {
  capabilities: {supplyChain: false, design: false, content: false, certification: false},
  constraints: {maxWeightKg: 1, moqMax: 200},
  goals: {minMarginPct: 20},
  risk: 'conservative',
  taboos: [],
  preferences: {},
  budget: {firstOrderCny: 100000, adCny: 20000},
};
const pick = {
  asin: 'B0TEST',
  title: 'Jewelry tray',
  price: 30,
  grossProfit: 9,
  grossMarginPct: 30,
  netAfterAd: 5,
  account: {
    level: 'ok',
    quote: {stock: 100, moq: 1},
    goods: {},
    duty: {},
    freight: {},
    referral: {},
    fulfillment: {},
    returns: {},
    grossProfit: 9,
    grossMarginPct: 30,
    netAfterAd: 5,
    adCostPerOrder: 5,
  },
  trademark: {ok: true, brand: 'KATISYIO', exactLive: [{serial: '98927234', classes: ['IC 020']}], liveCount: 1},
  ownBrands: [
    {ok: true, brand: 'MYOWN', exactLive: [], liveCount: 0},
    {ok: true, brand: 'TAKEN', exactLive: [{serial: '1', classes: ['IC 020']}], liveCount: 1},
  ],
};

test('竞品列表品牌在册不算产品风险；你的品牌名有同名才提示换名', () => {
  const text = decisionCardLines({
    picks: [pick],
    profile,
    policy: {testUnits: 100, testDays: 21, stopSellThroughPct: 30},
    dropped: [],
  }).join('\n');
  assert.match(text, /竞品在 USPTO 的注册商标.*不算产品风险/);
  assert.match(text, /你的品牌「MYOWN」：未检出同名/);
  assert.match(text, /你的品牌「TAKEN」：USPTO 有同名在册商标/);
});
