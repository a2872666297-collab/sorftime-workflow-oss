// tests/shop-profile-modes.test.mjs — 店铺画像接进三个维度（2026-12-01）
//
// 起因：--recon 采到的店铺画像以前只贴在报告"情报"段，供应链/品牌/平台模式三个维度都没用它。
// 原则：店铺数据没有可追溯的拐点，所以只进**依据与核对项**，不新造阈值、不改默认选择。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {brandModeOf, platformModeOf, supplyModeOf} from '../programs/select/modes.mjs';

const cand = (over = {}) => ({
  id: 'B0SHOP0001',
  price: 29.99,
  priceUsd: 29.99,
  salesMonthly: 300,
  reviewCount: 120,
  star: 4.4,
  weightKg: 0.6,
  ...over,
});
const text = (o) => JSON.stringify(o);

test('品牌：同款是品牌店时，白牌建议要带"品牌词壁垒"核对项', () => {
  const brand = brandModeOf(cand({shopProfile: {name: 'ACME Official', shopType: '官方店铺', shopStar: 4.8}}), {
    strategy: 'jingpu',
  });
  assert.equal(brand.id, 'white', '评论没到 500，还是白牌——店铺数据不改这个判断');
  assert.ok(
    brand.verify.some((v) => /品牌店/.test(v.label)),
    '要提醒去核品牌词壁垒',
  );
  assert.ok(text(brand.evidence).includes('ACME Official'), '店铺名要进依据');
});

test('品牌：普通店不加品牌店核对项（别把常态写成风险）', () => {
  const brand = brandModeOf(cand({shopProfile: {name: 'Some Shop', shopType: '普通店'}}), {strategy: 'jingpu'});
  assert.equal(
    brand.verify.some((v) => /品牌店/.test(v.label)),
    false,
  );
  assert.ok(text(brand.evidence).includes('普通店'));
});

test('Temu：对手在做半托管时，说明要写出来，但默认还是全托管', () => {
  const p = platformModeOf(
    cand({shopProfile: {name: 'temu-seller', managedType: '半托管', top500SalesAmount: 12000}}),
    {platform: 'temu'},
  );
  assert.equal(p.id, 'full', '没有履约能力时全托管仍是唯一选择，不许替卖家假定有海外仓');
  assert.match(p.why, /半托管/);
  assert.ok(
    p.verify.some((v) => /Y1|Y2/.test(v.how)),
    '要把半托管 Y1/Y2 的选择摆出来',
  );
});

test('Shopee：同款是本土店时，说明要点明"你只能先跨境店"', () => {
  const p = platformModeOf(cand({shopProfile: {name: 'SG Local Shop', shopType: '本土店', location: 'Singapore'}}), {
    platform: 'shopee',
  });
  assert.equal(p.id, 'crossBorder');
  assert.match(p.why, /本土店/);
  assert.ok(p.verify.some((v) => /店铺类型/.test(v.label)));
});

test('TikTok：官方店 + 粉丝数进依据，并追问内容打法', () => {
  const p = platformModeOf(cand({shopProfile: {name: 'Brand Store', shopType: '官方店铺', fansCount: 240000}}), {
    platform: 'tiktok',
  });
  assert.ok(text(p.evidence).includes('240000'), '粉丝数要进依据');
  assert.ok(p.verify.some((v) => /官方店占位/.test(v.label)));
});

test('店铺画像取数失败（error）当作没采到，不拼出一行空证据', () => {
  const p = platformModeOf(cand({shopProfile: {error: '接口 500'}}), {platform: 'shopee'});
  assert.equal(text(p.evidence).includes('卖家店铺'), false);
  assert.equal(platformModeOf(cand({}), {platform: 'shopee'}).id, 'crossBorder');
});

test('供应链维度不被店铺画像带跑（它判的是货，不是店）', () => {
  const withShop = supplyModeOf(
    cand({shopProfile: {name: 'X', shopType: '官方店铺'}, econ: {costBasis: 'same-offer', landedCost: 3}}),
    {strategy: 'jingpu', currency: 'USD'},
  );
  const without = supplyModeOf(cand({econ: {costBasis: 'same-offer', landedCost: 3}}), {
    strategy: 'jingpu',
    currency: 'USD',
  });
  assert.equal(withShop.id, without.id);
});
