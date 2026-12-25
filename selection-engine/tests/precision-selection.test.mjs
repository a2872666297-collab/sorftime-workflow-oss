// tests/precision-selection.test.mjs — 选品大改造离线测试（2026-12-02，0 积分离线）
//
// 钉住用户 2026-12-02 指出的四条核心改进：
//   1. 先验市场再拉榜：垃圾类目（亚马逊自营 ≥35%、前三品牌 ≥65%、死红海、均价超带）1 次调用秒毙，0 次关键词/拉榜/详情；
//   2. 盲扫走全站蓝海直筛（discoverMarkets → search_categories_broadly），过滤黑名单（含新增医疗急救包 First Aid）；
//   3. 类目内主走数据库精准捞品（product_search 带 comment_count_range_max / star_range_min / price / sales / FBA），第 1 页起读，召回少才补 1 页隐赚榜；
//   4. "part of" 短语不再误判成配件，真替换件照拦。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

const tmp = offlineEnv();
globalThis.fetch = async () => {
  throw new Error('precision-selection 测试不许发真实请求');
};
const {startRun} = await import('../platforms/core/budget.mjs');
const {runFlow} = await import('../programs/select/flow.mjs');
const {NARROW, excludeCategory} = await import('../programs/select/rules.mjs');
const {looksAccessory} = await import('../programs/select/product-rules.mjs');

const NOW = new Date('2026-12-02T00:00:00Z');
const P = (id, nodeId, catName, over = {}) => ({
  id,
  title: `${id} Silicone Organizer Mat`,
  price: 29.99,
  salesMonthly: 220,
  reviewCount: 45,
  star: 4.6,
  onlineDate: '2026-04-01',
  subCategories: [{name: catName, nodeId: String(nodeId)}],
  ...over,
});

function mkMarket(id, name, over = {}) {
  return {
    platform: 'fake',
    kind: 'category',
    id: String(id),
    name,
    currency: 'USD',
    locale: 'US',
    demand: {avgPrice: 30, monthlySalesVolume: 50000, ...(over.demand ?? {})},
    competition: {
      top3BrandShare: 25,
      top3ProductShare: 20,
      amazonOwnedShare: 3,
      chinaSellerShare: 50,
      avgReviewCount: 280,
      newProduct3mShare: 14,
      ...(over.competition ?? {}),
    },
    quality: {returnRate: 4, ...(over.quality ?? {})},
  };
}

test('先验市场再拉榜：4 个垃圾类目 1 次 getMarket 即排除，0 次拉词/拉榜/详情，自动补位扫健康类目', async () => {
  startRun({label: 'precision-pre-gate', maxCalls: 80});
  const calls = [];
  const markets = {
    1: mkMarket(1, 'Standard Balls', {competition: {amazonOwnedShare: 84.2, top3BrandShare: 62.3}}),
    2: mkMarket(2, 'Mega Brand Gear', {competition: {top3BrandShare: 72}}),
    3: mkMarket(3, 'Resistance Bands', {competition: {avgReviewCount: 6086, newProduct3mShare: 0.2}}),
    4: mkMarket(4, 'Garden Reels', {demand: {avgPrice: 95}}),
    5: mkMarket(5, 'Soft-Sided Carriers', {
      demand: {avgPrice: 36},
      competition: {amazonOwnedShare: 2.7, avgReviewCount: 260, newProduct3mShare: 15},
    }),
  };
  const adapter = {
    platform: 'amazon',
    site: 'US',
    currency: 'USD',
    cacheRoot: mkdtempSync(join(tmp, 'cache-')),
    day: '2026-12-02',
    pageSize: 20,
    labels: {id: 'ASIN', product: 'listing', fulfillment: 'FBA', currency: '$'},
    boardNote: 'test',
    rankNote: 'test',
    caps: {
      opportunityBoard: true,
      bestSellers: true,
      keywords: true,
      keywordCpc: true,
      adData: true,
      fulfillmentShare: true,
      chinaSeller: true,
      ownedShare: true,
      launchDate: true,
      seasonFlag: false,
      subCategoryRank: false,
      supplyQuote: false,
      patent: false,
      signals: false,
    },
    async findMarkets({word}) {
      calls.push(['findMarkets', word]);
      return Object.values(markets).map((m) => ({id: m.id, name: m.name, direction: word}));
    },
    async getMarket(rec) {
      calls.push(['getMarket', String(rec.id)]);
      return markets[String(rec.id)];
    },
    async listKeywords(nodeId) {
      calls.push(['listKeywords', String(nodeId)]);
      return [{keyword: 'cat carrier', searchVolume: 50000, cpc: 0.8, purchaseCvr: 15}];
    },
    async listBestSellers(opts) {
      calls.push(['listBestSellers', String(opts.nodeId), opts]);
      if (opts.page > 1) return {products: [], pageCount: 1};
      return {
        products: [
          P('B0CLEAN1', opts.nodeId, 'Soft-Sided Carriers', {price: 38.99}),
          P('B0CLEAN2', opts.nodeId, 'Soft-Sided Carriers', {price: 34.99}),
          P('B0CLEAN3', opts.nodeId, 'Soft-Sided Carriers', {price: 41.99}),
          P('B0CLEAN4', opts.nodeId, 'Soft-Sided Carriers', {price: 36.99}),
          P('B0CLEAN5', opts.nodeId, 'Soft-Sided Carriers', {price: 32.99}),
        ],
        pageCount: 1,
      };
    },
    async listBoard(opts) {
      calls.push(['listBoard', String(opts.nodeId), opts]);
      return {products: [], pageCount: 1};
    },
    async getDetail(id) {
      calls.push(['getDetail', String(id)]);
      return {
        id,
        platformFulfilled: true,
        fulfillmentFee: 5.5,
        weightKg: 0.65,
        dimsCm: [30, 20, 8],
        sellerCountry: 'CN',
      };
    },
  };

  const outDir = mkdtempSync(join(tmp, 'out-'));
  const res = await runFlow(outDir, {
    now: NOW,
    adapter,
    settings: {
      platform: 'amazon',
      site: 'US',
      directions: ['pet'],
      markets: 2,
      perMarket: 6,
      detailLookup: 6,
      source: 'sales',
      salesPages: 2,
      namesPerMarket: 2,
      pagesPerName: 1,
      adShareMax: 0.5,
      deep: 0,
      useLocal: false,
      product: {
        ...NARROW.product,
        priceMin: 18,
        priceMax: 55,
        reviewMax: 150,
        fulfillmentShareMax: 0.25,
        weightKgMax: 1,
      },
      market: {...NARROW.market, priceMin: 18, priceMax: 55},
    },
  });

  // 垃圾类目 1/2/3/4 绝不调用 listKeywords / listBestSellers / listBoard
  for (const badId of ['1', '2', '3', '4']) {
    assert.equal(
      calls.some(([fn, id]) => fn === 'getMarket' && id === badId),
      true,
      `垃圾类目 ${badId} 先验了市场`,
    );
    assert.equal(
      calls.some(
        ([fn, id]) => (fn === 'listKeywords' || fn === 'listBestSellers' || fn === 'listBoard') && id === badId,
      ),
      false,
      `垃圾类目 ${badId} 不能拉词或拉榜`,
    );
  }
  // 健康类目 5 进捞品，服务端收到了 reviewMax / starMin / FBA / page=1，且产出 5 个干净可做品
  const bsCall = calls.find(([fn, id]) => fn === 'listBestSellers' && id === '5');
  assert.ok(bsCall, '自动补位扫到健康类目 5');
  assert.equal(bsCall[2].page, 1, '带服务端 reviewMax 时从第 1 页起读');
  assert.equal(bsCall[2].reviewMax, 150);
  assert.equal(bsCall[2].starMin, 4);
  assert.equal(bsCall[2].shippingType, 'FBA');
  assert.equal(res.picklist.filter((x) => x.verdict === '可做').length, 5, '健康类目一次出 5 个可做品');
});

test('盲扫走全站蓝海直筛（discoverMarkets），自动踢掉医疗急救包 First Aid，并把召回不足的类目补 1 页隐赚榜', async () => {
  startRun({label: 'precision-broad', maxCalls: 80});
  const calls = [];
  const adapter = {
    platform: 'amazon',
    site: 'US',
    currency: 'USD',
    cacheRoot: mkdtempSync(join(tmp, 'cache-')),
    day: '2026-12-02',
    pageSize: 20,
    labels: {id: 'ASIN', product: 'listing', fulfillment: 'FBA', currency: '$'},
    boardNote: 'test',
    rankNote: 'test',
    caps: {
      opportunityBoard: true,
      bestSellers: true,
      keywords: true,
      keywordCpc: true,
      adData: true,
      fulfillmentShare: true,
      chinaSeller: true,
      ownedShare: true,
      launchDate: true,
      seasonFlag: false,
      subCategoryRank: false,
      supplyQuote: false,
      patent: false,
      signals: false,
    },
    async discoverMarkets(q) {
      calls.push(['discoverMarkets', q]);
      return [
        mkMarket(10, 'First Aid Kits'),
        mkMarket(11, 'Drawer Organizers', {demand: {avgPrice: 24, monthlySalesVolume: 30000}}),
      ];
    },
    async findMarkets({word}) {
      calls.push(['findMarkets', word]);
      return [];
    },
    async getMarket(rec) {
      calls.push(['getMarket', String(rec.id)]);
      return mkMarket(rec.id, rec.name, {demand: {avgPrice: 24, monthlySalesVolume: 30000}});
    },
    async listKeywords(nodeId) {
      calls.push(['listKeywords', String(nodeId)]);
      return [{keyword: 'drawer organizer', searchVolume: 40000, cpc: 0.6, purchaseCvr: 16}];
    },
    async listBestSellers(opts) {
      calls.push(['listBestSellers', opts]);
      // 模拟冷门类目只召回 2 条（<5 条），应触发自动补 1 页带过滤参数的隐赚榜
      return {
        products: [
          P('B0DB1', opts.nodeId, 'Drawer Organizers', {price: 24.99}),
          P('B0DB2', opts.nodeId, 'Drawer Organizers', {price: 26.99}),
        ],
        pageCount: 1,
      };
    },
    async listBoard(opts) {
      calls.push(['listBoard', opts]);
      return {products: [P('B0IDX1', opts.nodeId, 'Drawer Organizers', {price: 23.99})], pageCount: 1};
    },
    async getDetail(id) {
      return {
        id,
        platformFulfilled: true,
        fulfillmentFee: 4.5,
        weightKg: 0.35,
        dimsCm: [20, 12, 5],
        sellerCountry: 'CN',
      };
    },
  };

  const outDir = mkdtempSync(join(tmp, 'out-'));
  const res = await runFlow(outDir, {
    now: NOW,
    adapter,
    settings: {
      platform: 'amazon',
      site: 'US',
      usingDefaultDirections: true,
      directions: ['desk organizer'],
      markets: 1,
      perMarket: 6,
      detailLookup: 6,
      source: 'sales',
      salesPages: 1,
      namesPerMarket: 2,
      pagesPerName: 1,
      adShareMax: 0.5,
      deep: 0,
      useLocal: false,
      product: {
        ...NARROW.product,
        priceMin: 18,
        priceMax: 55,
        reviewMax: 150,
        fulfillmentShareMax: 0.25,
        weightKgMax: 1,
      },
      market: {...NARROW.market, priceMin: 18, priceMax: 55},
    },
  });

  const broadCall = calls.find(([fn]) => fn === 'discoverMarkets');
  assert.ok(broadCall, '无方向盲扫走了 discoverMarkets');
  assert.equal(broadCall[1].maxAmazonOwned, 20);
  assert.equal(broadCall[1].maxAvgReviews, 1500);
  assert.equal(broadCall[1].minNewProductShare, 5);
  assert.equal(
    calls.some(([fn]) => fn === 'findMarkets'),
    false,
    '蓝海直筛够数后不再浪费调用抽方向词',
  );
  assert.equal(
    calls.some(([fn, id]) => fn === 'getMarket' && id === '10'),
    false,
    'First Aid Kits 被黑名单剔除，不花 getMarket',
  );
  const boardCall = calls.find(([fn]) => fn === 'listBoard');
  assert.ok(boardCall, '数据库召回不足 5 条时自动补 1 页隐赚榜');
  assert.equal(boardCall[1].priceMin, 18);
  assert.equal(boardCall[1].priceMax, 55);
  assert.equal(res.picklist.filter((x) => x.verdict === '可做').length, 3);
});

test('黑名单补医疗急救与电子漏网词 + looksAccessory 不再把 "part of" 误当配件', () => {
  assert.ok(excludeCategory({name: 'First Aid Kits'}).reasons.some((r) => /药品/.test(r)));
  for (const name of ['Ultrasonic Repellers', 'Handsets', 'GPS Trackers', 'Polos']) {
    assert.ok(excludeCategory({name}).reasons.length > 0, `${name} 应被新手黑名单拦在门外`);
  }
  assert.equal(
    looksAccessory('Forgeway Golf Balls, Reliable and indispensable Part of Your Everyday Golf Game'),
    false,
  );
  assert.equal(looksAccessory('Heavy Duty Replacement Part for Blender'), true);
  assert.equal(looksAccessory('Spare Parts Kit for Vacuum'), true);
});

test('工作流自动用本机模型审类目禁区（category-screen）：词表没写的冷门电子/激光类目被自动拦在 getMarket 之前', async () => {
  startRun({label: 'precision-local-cat-screen', maxCalls: 80});
  const calls = [];
  const adapter = {
    platform: 'amazon',
    site: 'US',
    currency: 'USD',
    cacheRoot: mkdtempSync(join(tmp, 'cache-')),
    day: '2026-12-02',
    pageSize: 20,
    labels: {id: 'ASIN', product: 'listing', fulfillment: 'FBA', currency: '$'},
    boardNote: 'test',
    rankNote: 'test',
    caps: {
      opportunityBoard: true,
      bestSellers: true,
      keywords: true,
      keywordCpc: true,
      adData: true,
      fulfillmentShare: true,
      chinaSeller: true,
      ownedShare: true,
      launchDate: true,
      seasonFlag: false,
      subCategoryRank: false,
      supplyQuote: false,
      patent: false,
      signals: false,
    },
    async discoverMarkets() {
      // Walkie Talkies / Laser Pointers / Massage Guns 故意都不在静态词表里，检验工作流靠本地模型自动拦下
      return [
        mkMarket(20, 'Walkie Talkies'),
        mkMarket(21, 'Laser Pointers'),
        mkMarket(22, 'Yarn Storage', {demand: {avgPrice: 24, monthlySalesVolume: 50000}}),
      ];
    },
    async findMarkets() {
      return [];
    },
    async getMarket(rec) {
      calls.push(['getMarket', String(rec.id)]);
      return mkMarket(rec.id, rec.name, {demand: {avgPrice: 24, monthlySalesVolume: 50000}});
    },
    async listKeywords() {
      return [{keyword: 'yarn bowl', searchVolume: 40000, cpc: 0.6, purchaseCvr: 16}];
    },
    async listBestSellers(opts) {
      return {
        products: [
          P('B0YS1', opts.nodeId, 'Yarn Storage', {price: 29.99}),
          P('B0YS2', opts.nodeId, 'Yarn Storage', {price: 27.99}),
          P('B0YS3', opts.nodeId, 'Yarn Storage', {price: 31.99}),
          P('B0YS4', opts.nodeId, 'Yarn Storage', {price: 25.99}),
          P('B0YS5', opts.nodeId, 'Yarn Storage', {price: 28.99}),
        ],
        pageCount: 1,
      };
    },
    async listBoard() {
      return {products: [], pageCount: 1};
    },
    async getDetail(id) {
      return {
        id,
        platformFulfilled: true,
        fulfillmentFee: 4.8,
        weightKg: 0.45,
        dimsCm: [20, 20, 12],
        sellerCountry: 'CN',
      };
    },
  };

  const runLocal = async (name, input) => {
    // 详情候选排序（candidate-rank）：这个用例只考类目禁区审查，排序按输入原样退回
    if (name === 'candidate-rank') return {ok: true, value: {order: (input.rows ?? []).map((r) => r.id), notes: {}}};
    // 中国卖家常识闸（seller-sense）：这个用例只考类目禁区审查，常识闸回"没跑成"（流程按没有这一层继续）
    if (name === 'seller-sense') return {ok: false, errors: ['这个用例不考常识闸']};
    assert.equal(name, 'category-screen');
    return {
      ok: true,
      value: {
        items: input.categories.map((c) => ({
          id: c.id,
          block: /walkie|laser/i.test(c.name),
          reason: /walkie/i.test(c.name) ? '无线电子设备' : /laser/i.test(c.name) ? '激光设备' : '手工收纳用品',
        })),
      },
    };
  };

  const outDir = mkdtempSync(join(tmp, 'out-'));
  const res = await runFlow(outDir, {
    now: NOW,
    adapter,
    useLocal: true,
    settings: {
      platform: 'amazon',
      site: 'US',
      usingDefaultDirections: true,
      directions: ['yarn'],
      markets: 1,
      perMarket: 6,
      detailLookup: 6,
      source: 'sales',
      salesPages: 1,
      namesPerMarket: 1,
      pagesPerName: 1,
      adShareMax: 0.5,
      deep: 0,
      runLocal,
      product: {
        ...NARROW.product,
        priceMin: 18,
        priceMax: 55,
        reviewMax: 150,
        fulfillmentShareMax: 0.25,
        weightKgMax: 1,
      },
      market: {...NARROW.market, priceMin: 18, priceMax: 55},
    },
  });

  // 词表没写的 Walkie Talkies / Laser Pointers 被本地模型挡在 getMarket 之前，并透明记入 blacklisted
  assert.equal(
    calls.some(([fn, id]) => fn === 'getMarket' && (id === '20' || id === '21')),
    false,
  );
  assert.equal(
    calls.some(([fn, id]) => fn === 'getMarket' && id === '22'),
    true,
  );
  assert.ok(res.blacklisted.some((b) => b.name === 'Walkie Talkies' && /本地模型判禁区/.test(b.reasons[0])));
  assert.ok(res.blacklisted.some((b) => b.name === 'Laser Pointers' && /本地模型判禁区/.test(b.reasons[0])));
  assert.equal(res.picklist.filter((x) => x.verdict === '可做').length, 5);
});
