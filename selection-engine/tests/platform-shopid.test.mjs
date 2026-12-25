// tests/platform-shopid.test.mjs — 店铺 id 透传（2026-12-01）
//
// 背景：Shopee/Temu/TikTok 的店铺画像接口（shop_request）都按店铺 id 查，
// 但 `shopId` 只在 channel 里、产品行上没有 → 选品流程拿不到 → 店铺画像接不上。
// 这里把它提到行顶层，并同步把 CACHE_SCHEMA +1（铁律：改了记录结构必须升 schema，
// 否则缓存会静默读到旧结构、新字段一整天读不到还不报错）。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {productRecord} from '../platforms/core/schema.mjs';
import {CACHE_SCHEMA} from '../platforms/core/response-cache.mjs';

const base = {platform: 'shopee', id: 'P1', title: 'x', currency: 'SGD'};

test('shopId：顶层直接给就用顶层', () => {
  assert.equal(productRecord({...base, shopId: 123}).shopId, '123');
});

test('shopId：只有 channel.shopId 时提到行顶层（历史行不需要重造）', () => {
  assert.equal(productRecord({...base, channel: {shopId: 456, shopName: 'X'}}).shopId, '456');
});

test('shopId：两边都有时以顶层为准', () => {
  assert.equal(productRecord({...base, shopId: 1, channel: {shopId: 2}}).shopId, '1');
});

test('shopId：都没有就是 null，不许编一个空串出来', () => {
  assert.equal(productRecord(base).shopId, null);
  assert.equal(productRecord({...base, shopId: ''}).shopId, null);
});

test('channel.shopId 自己也要保留（下游可能按 channel 读）', () => {
  const r = productRecord({...base, channel: {shopId: 789}});
  assert.equal(r.channel.shopId, '789');
  assert.equal(r.shopId, '789');
});

test('记录结构变了，CACHE_SCHEMA 必须是 3（递增过）', () => {
  assert.ok(CACHE_SCHEMA >= 3, `CACHE_SCHEMA 还是 ${CACHE_SCHEMA}：改了记录结构就要 +1，否则旧缓存会被当新结构读`);
});
