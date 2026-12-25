// tests/blueocean-profile-engine.test.mjs — 卖家自述 → 结构化画像（离线）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseSellerProfile, mergeProfileInput, buildProfileFull} from '../programs/blueocean/profile-parse.mjs';

test('个人卖家自述：预算、能力否定、毛利、价格偏好都能读出来', () => {
  const p = parseSellerProfile(
    '我是个人卖家，10万元资金，没有供应链，不能做认证产品，希望毛利20%以上，喜欢30美元以上的小件。',
  );
  assert.equal(p.budget.firstOrderCny, 100000);
  assert.equal(p.capabilities.supplyChain, false);
  assert.equal(p.capabilities.certification, false);
  assert.equal(p.goals.minMarginPct, 20);
  assert.equal(p.preferences.priceMin, 30);
  assert.equal(p.preferences.smallParcel, true);
  assert.equal(p.identity, 'individual');
  assert.ok(p.unknown.includes('广告预算'));
  assert.ok(p.unknown.includes('设计/改款'));
});

test('团队自述：30万预算、有工厂、能改款、广告预算2万', () => {
  const p = parseSellerProfile('我们是团队，30万预算，有工厂，能改款，广告预算2万。');
  assert.equal(p.budget.firstOrderCny, 300000);
  assert.equal(p.budget.adCny, 20000);
  assert.equal(p.capabilities.supplyChain, true);
  assert.equal(p.capabilities.design, true);
  assert.equal(p.identity, 'team');
});

test('禁忌、MOQ、重量、经验、风险', () => {
  const p = parseSellerProfile('新手，保守一点。不碰食品接触和电子产品；起订量100件以内，重量1kg以下。');
  assert.deepEqual(new Set(p.taboos), new Set(['food_contact', 'electronics']));
  assert.equal(p.constraints.moqMax, 100);
  assert.equal(p.constraints.maxWeightKg, 1);
  assert.equal(p.experience, 'none');
  assert.equal(p.risk, 'conservative');
});

test('显式参数优先于自述', () => {
  const parsed = parseSellerProfile('10万元资金，没有供应链');
  const merged = mergeProfileInput({budget: {firstOrderCny: 50000}, capabilities: {supplyChain: true}}, parsed);
  assert.equal(merged.budget.firstOrderCny, 50000);
  assert.equal(merged.capabilities.supplyChain, true);
});

test('完整画像：默认值和自述来源都写进 assumptions', () => {
  const {profile, policy, assumptions} = buildProfileFull({
    description: '个人卖家，10万元资金，没有供应链，希望毛利20%以上',
  });
  assert.equal(profile.budget.firstOrderCny, 100000);
  assert.equal(profile.capabilities.supplyChain, false);
  assert.equal(profile.capabilities.design, false);
  assert.equal(policy.minMarginPct, 20);
  assert.equal(profile.identity, 'individual');
  assert.ok(assumptions.some((a) => a.includes('自述')));
  assert.ok(assumptions.some((a) => a.includes('没说')));
});

test('自述来源不重复带"自述：自述"前缀', () => {
  const {assumptions} = buildProfileFull({description: '个人卖家，10万元资金，没有供应链'});
  assert.ok(!assumptions.some((a) => a.includes('自述：自述')));
});

test('画像默认禁做五类，变体默认最多 3 个（2026-12-17 用户定调）；自述明确说“可以做”才逐项解锁', () => {
  const plain = buildProfileFull({
    description: '个人卖家，10万元资金，没有供应链，希望毛利20%以上',
  });
  assert.equal(plain.profile.allowedTaboos.length, 0);
  for (const key of ['electronics', 'adult', 'drug', 'pesticide', 'bulky']) {
    assert.ok(plain.profile.taboos.includes(key), `默认应禁 ${key}`);
  }
  assert.equal(plain.policy.maxVariationCount, 6);

  const allowed = buildProfileFull({
    description: '个人卖家，可以做带电产品和成人用品，最多20个变体，希望毛利20%以上',
  });
  assert.deepEqual(new Set(allowed.profile.allowedTaboos), new Set(['electronics', 'adult']));
  assert.equal(allowed.profile.taboos.includes('electronics'), false);
  assert.equal(allowed.profile.taboos.includes('adult'), false);
  assert.ok(allowed.profile.taboos.includes('drug'));
  assert.equal(allowed.policy.maxVariationCount, 20);

  const unlimited = buildProfileFull({
    description: '个人卖家，变体多也能做，不限制变体，希望毛利20%以上',
  });
  assert.equal(unlimited.policy.maxVariationCount, null);
  assert.deepEqual(unlimited.profile.allowedTaboos, []);

  const denied = parseSellerProfile('不做带电，不做成人用品，不做药品，不做农药，不做大件');
  assert.deepEqual(new Set(denied.taboos), new Set(['electronics', 'adult', 'drug', 'pesticide', 'bulky']));
  assert.deepEqual(denied.allowedTaboos, []);
  const mixed = parseSellerProfile('我可以做电子产品但是不做认证');
  assert.deepEqual(mixed.allowedTaboos, ['electronics']);
  assert.equal(mixed.taboos.includes('electronics'), false);
});

test('说“需要认证”不等于卖家能办认证；只有明确说能做认证才解锁', () => {
  const needCert = buildProfileFull({
    description: '个人卖家，可以做带电产品，但需要认证，希望毛利20%以上',
  });
  assert.equal(needCert.profile.capabilities.certification, false);
  assert.equal(needCert.profile.constraints.noCertification, true);
  assert.equal(needCert.policy.dropCertRequired, true);
  assert.ok(needCert.profile.allowedTaboos.includes('electronics'));

  const canCert = buildProfileFull({description: '个人卖家，能做认证，希望毛利20%以上'});
  assert.equal(canCert.profile.capabilities.certification, true);
  assert.equal(canCert.profile.constraints.noCertification, false);
  assert.equal(canCert.policy.dropCertRequired, false);
});
