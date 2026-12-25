// _select-nonamazon-helpers.mjs — 亚马逊以外平台选品算账测试的共享夹具与假适配器（不是测试文件，node --test 不会跑它）。
// 由 select-nonamazon-accounting*.test.mjs 共用；所有样本都是构造的，不发任何真实请求。
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv, fakeMcp} from './_offline.mjs';

export const tmp = offlineEnv();
const {joinSupply} = await import('../economics/supply-join.mjs');
const {runFlow} = await import('../programs/select/flow.mjs');
const {startRun, guardedCall} = await import('../platforms/core/budget.mjs');
const {NARROW} = await import('../programs/select/rules.mjs');

const offer = {
  product_id: 'offer-1',
  title: '透明收纳盒 塑料储物箱',
  store_name: '测试厂',
  url: 'https://detail.1688.com/offer/offer-1.html',
  wholesale_price_range: [{price: '8', purchase_quantity: '≥48'}],
  min_order_quantity: 48,
};
const offerRow = {
  product_id: 'offer-1',
  title: '透明收纳盒 塑料储物箱',
  price: 8,
  sales_of_30d: 5000,
  min_order_quantity: 48,
};

/** 假的 1688：只有一个同款报价 */
const fakeSupply = () =>
  fakeMcp((tool) => {
    if (tool === 'product_content')
      return {data: {main_image: ['https://example.test/a.jpg'], product_info: '["Item Weight","2.2 lb"]'}};
    if (tool === 'ali1688_similar_product' || tool === 'ali1688_product_search_from_image') return {data: [offerRow]};
    if (tool === 'ali1688_product_request') return {data: offer};
    return undefined;
  });
const runLocal = async (name, input) => {
  if (name === 'supply-query') return {ok: true, value: {queries: ['收纳盒'], reason: '收纳'}};
  if (name === 'supply-screen')
    return {ok: true, value: {items: input.offers.map((o) => ({id: o.id, same: true, reason: '同为收纳盒'}))}};
  throw new Error(`unexpected local task: ${name}`);
};
const walmartJoin = (over = {}) =>
  joinSupply({
    id: 'W1',
    platform: 'walmart',
    site: 'US',
    product: {title: 'Clear Storage Organizer Bin, 12 Qt', price: 25, priceUsd: 25},
    weightKg: 1,
    quantity: 150,
    useLocal: true,
    runLocal,
    marketRec: {name: 'Home Storage & Organization', quality: {returnRate: null}},
    ...over,
  });

const NOW = new Date('2026-12-08T00:00:00Z');
const P = (id, over = {}) => ({
  id,
  title: `${id} Clear Storage Organizer Bin`,
  price: 25,
  salesMonthly: 500,
  reviewCount: 120,
  star: 4.5,
  onlineDate: '2026-03-01',
  ...over,
});
const marketRecord = (over = {}) => ({
  platform: 'walmart',
  kind: 'category',
  id: '1',
  name: 'Home Storage & Organization',
  currency: 'USD',
  locale: 'US',
  demand: {avgPrice: 25, monthlySalesVolume: 8000},
  competition: {
    top3BrandShare: 20,
    top3ProductShare: 15,
    amazonOwnedShare: 1,
    chinaSellerShare: 40,
    avgReviewCount: 300,
    newProduct3mShare: 12,
  },
  quality: {returnRate: null},
  economics: {},
  growth: {},
  keywords: null,
  raw: null,
  provenance: null,
  notes: null,
  ...over,
});

/** 假的沃尔玛适配器：接口能拿重量、拿不到退货率与点击价；货源报价走真的 joinSupply（打到假的 1688 端点） */
function walmartAdapter({weightKg = 1, marketOver = {}} = {}) {
  const market = marketRecord(marketOver);
  const rows = [P('W1'), P('W2')];
  const out = join(tmp, 'cache');
  return {
    platform: 'walmart',
    site: 'US',
    currency: 'USD',
    cacheRoot: out,
    day: '2026-12-08',
    pageSize: 20,
    labels: {id: '商品 ID', product: '商品', fulfillment: 'WFS', currency: '$'},
    boardNote: '假适配器：畅销榜口径说明',
    rankNote: '假适配器：类目口径说明',
    caps: {
      opportunityBoard: false,
      bestSellers: true,
      keywords: false,
      keywordCpc: false,
      adData: false,
      fulfillmentShare: false,
      productFacts: true,
      chinaSeller: false,
      ownedShare: false,
      launchDate: true,
      seasonFlag: false,
      subCategoryRank: false,
      supplyQuote: true,
      patent: false,
      signals: false,
    },
    async findMarkets({word}) {
      return rows.some((r) => r.id === word) || word === 'storage organizer'
        ? [{id: '1', name: market.name, direction: word}]
        : [];
    },
    async getMarket() {
      return market;
    },
    async listBestSellers({page}) {
      return page > 1
        ? {products: [], pageCount: 1}
        : {products: rows.map((p) => ({...p, subCategories: [{name: market.name, nodeId: '1'}]})), pageCount: 1};
    },
    async getDetail(id) {
      return {
        id: String(id),
        platformFulfilled: true,
        fulfillmentFee: null,
        weightKg,
        dimsCm: [10, 10, 10],
        sellerName: null,
      };
    },
    async getTrend() {
      return ['03', '04', '05', '06', '07', '08', '09', '10'].map((m, i) => ({
        period: `2026-${m}`,
        sales: 100 + i * 50,
      }));
    },
    async quoteSupply(opts) {
      return joinSupply({platform: 'walmart', site: 'US', ...opts});
    },
  };
}
const settings = (over = {}) => ({
  preset: 'test',
  platform: 'walmart',
  site: 'US',
  directions: ['storage organizer'],
  markets: 1,
  namesPerMarket: 1,
  pagesPerName: 1,
  perMarket: 6,
  maxPerType: 3,
  source: 'sales',
  salesFloor: 100,
  salesCeiling: 3000,
  salesPages: 1,
  salesPageStart: 1,
  adShareMax: 0.5,
  showRows: 20,
  // 深挖 2 个：算账那一段（1688 报价 → 毛利 → 试水线）只在 deep>0 时跑
  deep: 2,
  qty: 150,
  maxOffers: 2,
  hts: null,
  origin: 'CN',
  seed: 'walmart-accounting',
  directionsPerRun: null,
  directionsFrom: null,
  ledgerFile: null,
  historyFile: null,
  product: {...NARROW.product},
  market: {...NARROW.market},
  detailLookup: null,
  returnRate: null,
  returnBenchmark: true,
  assumeWeightKg: null,
  assumeFulfillmentUsd: null,
  assumeAdShare: null,
  ...over,
});
const run = (adapter, over = {}) => {
  startRun({label: 'select-nonamazon-accounting', maxCalls: 20});
  return runFlow(mkdtempSync(join(tmp, 'out-')), {now: NOW, useLocal: false, settings: settings(over), adapter});
};
const candOf = (report, id = 'W1') => report.candidates.find((c) => c.id === id);

const temuAdapter = () => ({
  ...walmartAdapter({weightKg: null}),
  platform: 'temu',
  quoteSupply: (o) => joinSupply({platform: 'temu', site: 'US', ...o}),
});

/** 假适配器：每扫一个类目正好花 1 次调用（走真的 guardedCall，打到假的 MCP 端点），每个类目出 1 个可做的品 */
function countingAdapter(nMarkets) {
  const rowsOf = (i) => [P(`P${i}`)];
  const rec = (i) => ({id: String(i), name: `Home Storage & Organization ${i}`, direction: 'storage organizer'});
  return {
    platform: 'walmart',
    site: 'US',
    currency: 'USD',
    cacheRoot: join(tmp, 'cache'),
    day: '2026-12-08',
    pageSize: 20,
    labels: {id: '商品 ID', product: '商品', fulfillment: 'WFS', currency: '$'},
    boardNote: '假适配器：畅销榜口径说明',
    rankNote: '假适配器：类目口径说明',
    scanned: [],
    caps: {
      opportunityBoard: false,
      bestSellers: true,
      keywords: false,
      keywordCpc: false,
      adData: false,
      fulfillmentShare: false,
      productFacts: false,
      chinaSeller: false,
      ownedShare: false,
      launchDate: true,
      seasonFlag: false,
      subCategoryRank: false,
      supplyQuote: false,
      patent: false,
      signals: false,
    },
    async findMarkets() {
      return Array.from({length: nMarkets}, (_, i) => rec(i + 1));
    },
    async getMarket(mkt) {
      return marketRecord({id: mkt.id, name: mkt.name});
    },
    async listBestSellers({nodeId}) {
      await guardedCall('product_detail', {asin: nodeId});
      this.scanned.push(String(nodeId));
      const i = String(nodeId);
      return {
        products: rowsOf(i).map((p) => ({
          ...p,
          subCategories: [{name: `Home Storage & Organization ${i}`, nodeId: i}],
        })),
        pageCount: 1,
      };
    },
    async getTrend() {
      return ['03', '04', '05', '06', '07', '08', '09', '10'].map((m, k) => ({
        period: `2026-${m}`,
        sales: 100 + k * 50,
      }));
    },
  };
}

export {
  fakeSupply,
  walmartJoin,
  NOW,
  P,
  marketRecord,
  walmartAdapter,
  settings,
  run,
  candOf,
  temuAdapter,
  countingAdapter,
};
