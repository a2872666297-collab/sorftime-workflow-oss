// tests/blueocean-personalize.test.mjs — 画像 × 候选匹配、排序、三情景、方向建议（离线）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  matchCandidate,
  rankCandidates,
  scenarios,
  suggestDirections,
  tabooHits,
  variationLimitReason,
} from '../programs/blueocean/personalize.mjs';
import {buildProfile} from '../programs/blueocean/profile.mjs';

const profile = {
  capabilities: {supplyChain: false, design: false, content: false, certification: false},
  constraints: {maxWeightKg: 1, moqMax: 200, noCertification: true},
  goals: {minMarginPct: 20},
  risk: 'conservative',
  taboos: [],
  preferences: {priceMin: 25},
  budget: {firstOrderCny: 100000, adCny: 20000},
};

const cand = (o = {}) => ({
  asin: 'B0T',
  title: 'Jewelry display stand',
  price: 30,
  grossMarginPct: 30,
  netAfterAd: 5,
  moq: 1,
  stock: 100,
  weightKg: 0.3,
  variationCount: 3,
  adCostPerOrder: 5,
  grossProfit: 9,
  account: {
    grossProfit: 9,
    grossMarginPct: 30,
    netAfterAd: 4,
    adCostPerOrder: 5,
    goods: {usd: 5},
    returns: {usd: 1},
    referral: {usd: 3},
    totalCost: 21,
  },
  ...o,
});

test('匹配：轻小、低 MOQ、毛利达标、无认证 → fit，并给出为什么', () => {
  const m = matchCandidate({profile, candidate: cand()});
  assert.equal(m.verdict, 'fit');
  assert.ok(m.reasons.some((r) => r.includes('不用改款')));
  assert.ok(m.reasons.some((r) => r.includes('起订')));
});

test('硬约束：毛利低于目标 / 起订超限 / 要认证 / 碰禁忌 → mismatch', () => {
  assert.equal(matchCandidate({profile, candidate: cand({grossMarginPct: 10})}).verdict, 'mismatch');
  assert.equal(matchCandidate({profile, candidate: cand({moq: 500})}).verdict, 'mismatch');
  assert.equal(matchCandidate({profile, candidate: cand({certificationRequired: true})}).verdict, 'mismatch');
  const m = matchCandidate({
    profile: {...profile, taboos: ['food_contact']},
    candidate: cand({title: 'Wooden cutting board'}),
  });
  assert.equal(m.verdict, 'mismatch');
  assert.ok(m.gaps.some((g) => g.includes('禁忌')));
});

test('专利已清（workflow ready）不再提示在权命中；条件项照常', () => {
  assert.equal(matchCandidate({profile, candidate: cand({stock: 0})}).verdict, 'conditional');
  assert.equal(matchCandidate({profile, candidate: cand({patentImage: {level: 'high'}})}).verdict, 'conditional');
  assert.equal(
    matchCandidate({profile, candidate: cand({patentImage: {level: 'high'}, workflowStatus: 'ready'})}).verdict,
    'fit',
  );
  assert.equal(matchCandidate({profile, candidate: cand({netAfterAd: -2})}).verdict, 'conditional');
});

test('排序：fit 在前、conditional 在后、mismatch 被剔除', () => {
  const r = rankCandidates({
    profile,
    candidates: [
      cand({asin: 'COND', stock: 0}),
      cand({asin: 'FIT', netAfterAd: 6}),
      cand({asin: 'FIT2', netAfterAd: 4}),
      cand({asin: 'BAD', grossMarginPct: 5}),
    ],
  });
  assert.deepEqual(
    r.ranked.map((x) => x.asin),
    ['FIT', 'FIT2', 'COND'],
  );
  assert.deepEqual(
    r.dropped.map((x) => x.asin),
    ['BAD'],
  );
});

test('三情景从基础成本重算：售价、货款、广告、退货各自变化', () => {
  const s = scenarios({candidate: cand()});
  assert.equal(s.length, 3);
  assert.equal(s[0].name, '保守');
  assert.equal(s[0].price, 28.5);
  assert.equal(s[0].grossProfit, 6.6);
  assert.equal(s[0].adCost, 6.5);
  assert.equal(s[0].marginPct, 23.16);
  assert.equal(s[0].netAfterAd, 0.1);
  assert.equal(s[1].netAfterAd, 4);
  assert.equal(s[2].netAfterAd, 7.3);
});

test('方向建议（2026-12-24 重做）：只从词库有战绩的词里取，没认证就不推要认证的品类', () => {
  const words = [
    {word: 'leather crafting tools', topCat: 'Arts, Crafts & Sewing', yieldCats: 1, cats: 5},
    {word: 'paint brushes', topCat: 'Arts, Crafts & Sewing', yieldCats: 1, cats: 5},
    {word: 'pet feeding mat', topCat: 'Pet Supplies', yieldCats: 2, cats: 7},
    {word: 'cozy cat bed', topCat: 'Pet Supplies', yieldCats: 1, cats: 3},
    {word: 'zero yield thing', topCat: 'Home & Kitchen', yieldCats: 0, cats: 20},
  ];
  const ds = suggestDirections(profile, {site: 'US', words});
  const flat = ds.flatMap((d) => d.seedWords);
  assert.ok(ds.length > 0);
  assert.ok(ds.every((d) => d.why && d.seedWords.length && d.seedWords.length <= 5));
  assert.ok(flat.includes('pet feeding mat'), '有战绩的词才会被推');
  assert.ok(!flat.includes('zero yield thing'), '零战绩的词不当建议');
  assert.ok(!flat.includes('leather crafting tools'), '无认证能力时不推 Arts/Crafts 词（会被认证硬门砍）');
  const cert = suggestDirections(
    {...profile, capabilities: {...profile.capabilities, certification: true}},
    {site: 'US', words},
  );
  assert.ok(cert.flatMap((d) => d.seedWords).includes('leather crafting tools'), '有认证能力时 Arts 类词可以推');
  assert.deepEqual(suggestDirections(profile), [], '没传词库就不硬造建议（不再有写死的 20 个词）');
});

test('变体数硬上限：超过或未知都拦；卖家把上限设为 null 才不限', () => {
  assert.match(variationLimitReason({limit: 4, variationCount: 14}), /14.*4/);
  assert.match(variationLimitReason({limit: 4, variationCount: null}), /变体数.*缺/);
  assert.equal(variationLimitReason({limit: 4, variationCount: 4}), null);
  assert.equal(variationLimitReason({limit: null, variationCount: 999}), null);

  assert.ok(
    matchCandidate({
      profile: {...profile, constraints: {...profile.constraints, maxVariationCount: 4}},
      candidate: cand({variationCount: 5}),
    }).gaps.some((g) => g.includes('变体')),
  );
  assert.equal(
    matchCandidate({
      profile: {...profile, constraints: {...profile.constraints, maxVariationCount: 4}},
      candidate: cand(),
    }).verdict,
    'fit',
  );

  const {profile: defaultLimit} = buildProfile({site: 'US'});
  assert.equal(defaultLimit.constraints.maxVariationCount, 6);
  assert.equal(matchCandidate({profile: defaultLimit, candidate: cand({variationCount: 0})}).verdict, 'fit');
  assert.equal(matchCandidate({profile: defaultLimit, candidate: cand({variationCount: 1})}).verdict, 'fit');
  assert.equal(matchCandidate({profile: defaultLimit, candidate: cand({variationCount: 6})}).verdict, 'fit');
  assert.equal(matchCandidate({profile: defaultLimit, candidate: cand({variationCount: 7})}).verdict, 'mismatch');
});

test('默认画像五类默认禁区：命中类别硬拦；卖家明确解锁后才放行', () => {
  const {profile: strict} = buildProfile({site: 'US'});
  assert.deepEqual(tabooHits(strict, 'Bundled leather journal'), []);
  assert.ok(tabooHits(strict, 'Rechargeable LED headlamp').includes('electronics'));
  assert.ok(tabooHits(strict, 'Adult sex toy for couples').includes('adult'));
  assert.ok(tabooHits(strict, 'Prescription medication tablets').includes('drug'));
  assert.ok(tabooHits(strict, 'Weed killer concentrate').includes('pesticide'));
  assert.ok(tabooHits(strict, 'Large furniture wardrobe').includes('bulky'));

  const {profile: unlocked} = buildProfile({site: 'US', allowedTaboos: ['electronics']});
  assert.deepEqual(tabooHits(unlocked, 'Rechargeable LED headlamp'), []);
  assert.ok(tabooHits(unlocked, 'Prescription medication tablets').includes('drug'));
});
