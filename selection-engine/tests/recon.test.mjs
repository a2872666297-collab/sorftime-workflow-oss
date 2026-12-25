// tests/recon.test.mjs — 侦察阶段（2026-12-01）：SERP 前两页 / 低价带
//
// 这两个接口以前在选品流程里一次都没调用过。守着三件事：
//   ① 默认关闭（limit=0 时一次都不调）；
//   ② 平台没这个能力就跳过并说明，不假装采过；
//   ③ 单个品/类目失败只影响它自己，不让整轮崩；撞调用上限就停。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reconStage, summarizeSerp} from '../programs/select/recon.mjs';

const serpPayload = (rows) => ({keyword: 'x', products: rows});

test('SERP：低评论位、品牌数、我们的位次都算得出来', () => {
  const rows = [
    {asin: 'A1', brand: 'BrandX', ratingCount: 1200},
    {asin: 'A2', brand: 'BrandY', ratingCount: 80},
    {asin: 'B0OUR', brand: null, ratingCount: 15},
    {asin: 'A4', brand: 'BrandX', ratingCount: 5000},
  ];
  const s = summarizeSerp(serpPayload(rows), {id: 'B0OUR'});
  assert.equal(s.organic, 4);
  assert.equal(s.lowReview, 2, '评论 <200 的占 2 个');
  assert.equal(s.brands, 2, '品牌去重后 2 个（BrandX 重复，空品牌不算）');
  assert.equal(s.ourPos, 3);
});

test('SERP：空回包返回 null（不编一个 0 出来）', () => {
  assert.equal(summarizeSerp({products: []}, {}), null);
  assert.equal(summarizeSerp(null, {}), null);
});

test('默认关闭：limit=0 时一次都不调', async () => {
  let calls = 0;
  const adapter = {
    caps: {serpSlots: true, lowPriceBand: true},
    getSerpSlots: async () => {
      calls += 1;
      return serpPayload([]);
    },
    getLowPriceBand: async () => {
      calls += 1;
      return {categories: []};
    },
  };
  const out = await reconStage({
    adapter,
    candidates: [{id: 'A', mainKeyword: 'kw'}],
    markets: [{nodeId: '1'}],
    limit: 0,
  });
  assert.equal(calls, 0);
  assert.equal(out.serp, 0);
});

test('平台没有这个能力：跳过并说明，不假装采过', async () => {
  const adapter = {caps: {}, candidates: undefined};
  const out = await reconStage({
    adapter,
    candidates: [{id: 'A', mainKeyword: 'kw'}],
    markets: [{nodeId: '1'}],
    limit: 2,
  });
  assert.equal(out.serp, 0);
  assert.match(out.skipped.join('；'), /不支持/);
});

test('只查前 N 个品；低价带全站只查一次再按类目名匹配（接口不认 node_id）', async () => {
  const calls = [];
  const adapter = {
    caps: {serpSlots: true, lowPriceBand: true},
    getSerpSlots: async (kw) => {
      calls.push(`serp:${kw}`);
      return serpPayload([{asin: 'A1', brand: 'b', ratingCount: 10}]);
    },
    getLowPriceBand: async () => {
      calls.push('low:all');
      return {
        categories: [
          {
            name: 'Rugs, Pads & Protectors',
            lowPriceSalesShare: 12.5,
            lowPrice: {productCount: 42},
            quality: {avgPrice: 5.09},
          },
        ],
      };
    },
  };
  const candidates = [
    {id: 'A1', mainKeyword: 'kw1'},
    {id: 'A2', mainKeyword: 'kw2'},
    {id: 'A3', mainKeyword: 'kw3'},
  ];
  const markets = [
    {nodeId: '11', name: 'Rugs, Pads & Protectors'},
    {nodeId: '12', name: 'Irons'},
  ];
  const out = await reconStage({adapter, candidates, markets, limit: 2});
  assert.deepEqual(calls, ['serp:kw1', 'serp:kw2', 'low:all']);
  assert.equal(out.serp, 2);
  assert.equal(out.lowPrice, 1, '低价榜只回 1 行');
  assert.equal(out.lowPriceMatched, 1);
  assert.ok(candidates[0].serpSlots.organic === 1);
  assert.equal(markets[0].lowPriceBand.lowPrice.productCount, 42);
  // 匹配不上也要留痕：明确标"不在低价榜上"，而不是当作没有低价竞争
  assert.equal(markets[1].lowPriceBand.notListed, true);
  assert.equal(candidates[2].serpSlots, undefined, '没查的品不许凭空多出字段');
});

test('店铺画像：有卖家名才查，且只有平台声明了 shopProfile 才跑', async () => {
  const calls = [];
  const adapter = {
    caps: {shopProfile: true},
    getShopProfile: async (name) => {
      calls.push(name);
      return {name, managedType: '半托管', shopStar: 4.6, productCount: 120, fansCount: 8000};
    },
  };
  const candidates = [{id: 'A1', sellerName: 'ZHNC'}, {id: 'A2'}];
  const out = await reconStage({adapter, candidates, markets: [], limit: 2});
  assert.deepEqual(calls, ['ZHNC'], '没有卖家名的品不许瞎猜');
  assert.equal(out.shop, 1);
  assert.equal(candidates[0].shopProfile.managedType, '半托管');
  assert.equal(candidates[1].shopProfile, undefined);
});

test('店铺画像：Shopee 榜行的卖家在 buyboxSeller 里，也要认（实跑踩过）', async () => {
  const calls = [];
  const adapter = {
    caps: {shopProfile: true},
    getShopProfile: async (name) => {
      calls.push(name);
      return {name, shopType: '普通店铺'};
    },
  };
  const candidates = [{id: 'S1', buyboxSeller: 'Some Shop SG'}];
  const out = await reconStage({adapter, candidates, markets: [], limit: 1});
  assert.deepEqual(calls, ['Some Shop SG'], '只认 sellerName/shopId 会让 Shopee 侦察永远 0 个店铺');
  assert.equal(out.shop, 1);
});

test('店铺画像：平台没声明能力就跳过', async () => {
  const adapter = {caps: {}, getShopProfile: async () => ({})};
  const out = await reconStage({adapter, candidates: [{id: 'A', sellerName: 'x'}], markets: [], limit: 2});
  assert.equal(out.shop, 0);
});

test('没有主词的品不查 SERP（接口必须带关键词）', async () => {
  let serpCalls = 0;
  const adapter = {
    caps: {serpSlots: true, lowPriceBand: false},
    getSerpSlots: async () => {
      serpCalls += 1;
      return serpPayload([]);
    },
  };
  const out = await reconStage({adapter, candidates: [{id: 'A'}], markets: [], limit: 3});
  assert.equal(serpCalls, 0);
  assert.match(out.skipped.join('；'), /没有带主词的品/);
});

test('单个品失败只写错误，不崩整轮', async () => {
  const adapter = {
    caps: {serpSlots: true, lowPriceBand: false},
    getSerpSlots: async (kw) => {
      if (kw === 'bad') throw new Error('接口 500');
      return serpPayload([{asin: 'A1', brand: 'b', ratingCount: 1}]);
    },
  };
  const candidates = [
    {id: 'A1', mainKeyword: 'bad'},
    {id: 'A2', mainKeyword: 'good'},
  ];
  const out = await reconStage({adapter, candidates, markets: [], limit: 3});
  assert.match(candidates[0].serpSlots.error, /500/);
  assert.equal(candidates[1].serpSlots.organic, 1);
  assert.equal(out.serp, 1);
});
