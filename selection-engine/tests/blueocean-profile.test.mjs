import test from 'node:test';
import assert from 'node:assert/strict';
import {buildProfile, DEFAULT_BLOCKED_TABOOS, PROFILE_DEFAULTS} from '../programs/blueocean/profile.mjs';
import {profileLines, decisionCardLines} from '../programs/blueocean/report.mjs';

test('画像默认：没说能力=没有，没说预算=最低，候选 3 个', () => {
  const {profile, policy, assumptions} = buildProfile({site: 'US'});
  assert.equal(profile.capabilities.supplyChain, false);
  assert.equal(profile.capabilities.design, false);
  assert.equal(profile.budget.firstOrderCny, PROFILE_DEFAULTS.budget.firstOrderCny);
  assert.equal(policy.want, 3);
  assert.equal(policy.priceMin, 25);
  assert.equal(policy.priceMax, 60);
  assert.equal(policy.moqMax, 200);
  assert.equal(policy.minMarginPct, 20);
  assert.equal(policy.outputMode, 'card');
  assert.ok(assumptions.length >= 4);
  assert.match(assumptions.join('；'), /没说供应链能力，按没有/);
});

test('画像：有供应链 → MOQ 放宽、候选 10、输出大表', () => {
  const {policy} = buildProfile({capabilities: {supplyChain: true}, experience: 'some'});
  assert.equal(policy.moqMax, 1000);
  assert.equal(policy.want, 10);
  assert.equal(policy.outputMode, 'table');
});

test('画像：能设计 → 价格上限抬到 60；说了预算就不写默认假设', () => {
  const {policy, assumptions} = buildProfile({capabilities: {design: true}, budget: {firstOrderCny: 20000}});
  assert.equal(policy.priceMax, 60);
  assert.equal(policy.want, 5);
  assert.ok(!assumptions.some((x) => /没说首批预算/.test(x)));
});

test('画像卡：把默认假设写出来', () => {
  const {profile, assumptions} = buildProfile({site: 'GB'});
  const text = profileLines({profile, assumptions}).join('\n');
  assert.match(text, /站点：GB/);
  assert.match(text, /供应链 没有/);
  assert.match(text, /默认假设/);
});

test('画像默认先禁：没说可以做就禁五类，变体默认最多 3 个（2026-12-17 用户定调）；卖家明确解锁才放开', () => {
  const plain = buildProfile({site: 'US'});
  assert.deepEqual(plain.profile.allowedTaboos, []);
  for (const key of DEFAULT_BLOCKED_TABOOS) assert.ok(plain.profile.taboos.includes(key));
  assert.deepEqual(new Set(plain.profile.taboos), new Set(['electronics', 'adult', 'drug', 'pesticide', 'bulky']));
  assert.equal(plain.profile.constraints.maxVariationCount, 6);
  assert.equal(plain.policy.maxVariationCount, 6);
  assert.match(plain.assumptions.join('；'), /没说最多变体数，按最多 6 个/);

  const unlocked = buildProfile({
    site: 'US',
    allowedTaboos: ['electronics', 'adult'],
    constraints: {maxVariationCount: 20},
  });
  assert.deepEqual(new Set(unlocked.profile.allowedTaboos), new Set(['electronics', 'adult']));
  assert.equal(unlocked.profile.taboos.includes('electronics'), false);
  assert.equal(unlocked.profile.taboos.includes('adult'), false);
  assert.ok(unlocked.profile.taboos.includes('drug'));
  assert.equal(unlocked.policy.maxVariationCount, 20);

  const unlimited = buildProfile({site: 'US', constraints: {maxVariationCount: null}});
  assert.equal(unlimited.policy.maxVariationCount, null);
});

test('决策卡：有经营证据的候选正常展示，没账号的仍叫线索，不再把商标清单当停住理由', () => {
  const pick = {
    asin: 'B0TEST',
    price: 32.5,
    title: 'x',
    firstOrder: {units: 100, cashCny: 3000, budgetCny: 5000},
    account: {
      level: 'ok',
      quote: {cny: 42, moq: 2, stock: 5},
      goods: {usd: 5.83},
      duty: {usd: 1.58},
      freight: {usd: 3.11},
      referral: {usd: 4.88},
      fulfillment: {usd: 8.71},
      returns: {usd: 0.64},
      grossProfit: 8.25,
      grossMarginPct: 25.4,
      breakEvenAcosPct: 25.4,
      adCostPerOrder: 8.8,
      netAfterAd: -0.55,
    },
    patentImage: {level: 'low'},
    patentHits: 0,
    certification: {hard: []},
  };
  const text = decisionCardLines({
    picks: [pick, {asin: 'B0LEAD'}],
    profile: {budget: {adCny: 2000}},
    policy: {testDays: 21, testUnits: 100, stopSellThroughPct: 30, moqMax: 200},
  }).join('\n');
  assert.match(text, /B0TEST/);
  assert.match(text, /B0TEST — 可试/);
  assert.doesNotMatch(text, /待核（商标\/版权没签）/);
  assert.match(text, /首批：100 件/);
  assert.match(text, /保本 ACOS 25.4%/);
  assert.match(text, /B0LEAD/);
  assert.match(text, /线索，不是可做/);
});

test('决策卡：库存 0 写风险提示"问供应商"，不转人工停住；GB/DE 按当地币种显示', () => {
  const pick = {
    asin: 'B0STOCK',
    price: 30,
    ipManual: {cleared: true},
    firstOrder: {units: 100, cashLocal: 400, cashCny: null, budgetCny: 5000, currency: '£', note: '汇率未接'},
    account: {
      level: 'watch',
      quote: {cny: 42, moq: 2, stock: 0},
      goods: {usd: 5},
      duty: {usd: 1},
      freight: {usd: 2},
      referral: {usd: 4},
      fulfillment: {usd: 6},
      returns: {usd: 0.5},
      grossProfit: 11.5,
      grossMarginPct: 38.3,
      breakEvenAcosPct: 38.3,
      adCostPerOrder: 3,
      netAfterAd: 8.5,
    },
    patentImage: {level: 'low'},
    patentHits: 0,
    certification: {hard: []},
  };
  const text = decisionCardLines({
    picks: [pick],
    profile: {site: 'GB', budget: {adCny: 2000}},
    policy: {testDays: 21, testUnits: 100, moqMax: 200},
  }).join('\n');
  assert.match(text, /风险提示（库存0，问供应商）/);
  assert.match(text, /£400（预算 ¥5000，汇率未接/);
});

test('决策卡：一个都没有时写"没有符合"，不拿红海凑数', () => {
  const text = decisionCardLines({picks: [], dropped: [{asin: 'B0BAD', reasons: ['库存 0']}]}).join('\n');
  assert.match(text, /没有符合你画像的蓝海/);
  assert.match(text, /B0BAD/);
});
