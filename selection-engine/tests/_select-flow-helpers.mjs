// _select-flow-helpers.mjs — select-flow 系列离线测试共用夹具（假适配器、市场/商品构造器、运行入口）
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

export const tmp = offlineEnv();
// 测试里任何人碰网络都直接炸：流程必须完全靠适配器
globalThis.fetch = async () => {
  throw new Error('select-flow 测试不许发真实请求');
};

const {startRun} = await import('../platforms/core/budget.mjs');
const {runFlow} = await import('../programs/select/flow.mjs');
const {NARROW} = await import('../programs/select/rules.mjs');

export const NOW = new Date('2026-11-25T00:00:00Z');
export const P = (id, over = {}) => ({
  id,
  title: `${id} title`,
  price: 19.99,
  salesMonthly: 500,
  reviewCount: 120,
  star: 4.5,
  onlineDate: '2026-03-01',
  ...over,
});
const marketRecord = (id, name, over = {}) => ({
  platform: 'fake',
  kind: 'category',
  id,
  name,
  currency: 'USD',
  locale: 'XX',
  demand: {avgPrice: 20, monthlySalesVolume: 8000},
  competition: {
    top3BrandShare: 20,
    top3ProductShare: 15,
    amazonOwnedShare: 1,
    chinaSellerShare: 40,
    avgReviewCount: 300,
    newProduct3mShare: 12,
  },
  quality: {returnRate: 3},
  economics: {},
  growth: {},
  keywords: null,
  raw: null,
  provenance: null,
  notes: null,
  ...over,
});
export const market = (id, name, direction, rows, over = {}) => ({
  id,
  name,
  direction,
  rows,
  market: marketRecord(id, name),
  ...over,
});

/** 假适配器：只认契约（adapter.mjs），数据全在内存里。calls 记每一次取数 */
export function fakeAdapter({markets, caps = {}, hooks = {}, pageSize = 20, salesPaging} = {}) {
  const calls = [];
  const byId = (id) => markets.find((m) => String(m.id) === String(id));
  return {
    calls,
    platform: 'fake',
    site: 'XX',
    currency: 'USD',
    cacheRoot: join(tmp, 'cache'),
    day: '2026-11-25',
    pageSize,
    salesPaging,
    labels: {id: 'ID', product: 'P', fulfillment: 'F', currency: '$'},
    boardNote: '假适配器：名次口径说明',
    rankNote: '假适配器：类目口径说明',
    caps: {
      opportunityBoard: false,
      bestSellers: true,
      keywords: false,
      keywordCpc: false,
      adData: false,
      fulfillmentShare: false,
      chinaSeller: false,
      ownedShare: false,
      launchDate: true,
      seasonFlag: false,
      subCategoryRank: false,
      supplyQuote: false,
      patent: false,
      signals: false,
      ...caps,
    },
    async findMarkets({word}) {
      calls.push(['findMarkets', word]);
      return markets
        .filter((m) => m.direction === word)
        .map((entry) => Object.fromEntries(Object.entries(entry).filter(([k]) => k !== 'rows' && k !== 'market')));
    },
    async getMarket(rec) {
      calls.push(['getMarket', String(rec.id)]);
      if (hooks.getMarket) return hooks.getMarket(rec);
      return byId(rec.id)?.market ?? null;
    },
    async listBestSellers({nodeId, page}) {
      calls.push(['listBestSellers', String(nodeId), page]);
      if (hooks.listBestSellers) return hooks.listBestSellers({nodeId, page});
      const m = byId(nodeId);
      if (!m?.rows || page > 1) return {products: [], pageCount: 1};
      return {
        products: m.rows.map((p) => ({...p, subCategories: [{name: m.name, nodeId: String(nodeId)}]})),
        pageCount: 1,
      };
    },
    async getDetail(id) {
      calls.push(['getDetail', String(id)]);
      return {
        id: String(id),
        platformFulfilled: true,
        fulfillmentFee: 8,
        weightKg: 0.5,
        dimsCm: [10, 10, 10],
        sellerName: null,
      };
    },
    async getTrend(id) {
      calls.push(['getTrend', String(id)]);
      return ['03', '04', '05', '06', '07', '08', '09', '10'].map((m, i) => ({
        period: `2026-${m}`,
        sales: 100 + i * 50,
      }));
    },
    async checkPatent(keyword) {
      calls.push(['checkPatent', keyword]);
      return {riskLevel: 'medium', reason: '有命中', counts: null, error: null, caveats: []};
    },
    async signals({id}) {
      calls.push(['signals', String(id)]);
      return {
        ads: null,
        traffic: {count: 1, top: [{keyword: 'k', volume: 10, ad: null, organic: '1,1/40'}]},
        rank: null,
        seller: null,
        error: null,
      };
    },
  };
}

export const settings = (over = {}) => ({
  preset: 'test',
  platform: 'fake',
  site: 'XX',
  directions: ['desk organizer', 'shower caddy'],
  markets: 2,
  namesPerMarket: 1,
  pagesPerName: 1,
  perMarket: 6,
  maxPerType: 3,
  source: 'sales',
  salesFloor: 100,
  salesCeiling: 3000,
  salesPages: 2,
  // 固定从第 1 页读：假适配器只有一页，不固定的话起页轮换会读到空页
  salesPageStart: 1,
  adShareMax: 0.5,
  showRows: 20,
  deep: 0,
  qty: 150,
  maxOffers: 2,
  hts: null,
  origin: 'CN',
  seed: 'flow-test',
  directionsPerRun: null,
  directionsFrom: null,
  ledgerFile: null,
  historyFile: null,
  product: {...NARROW.product},
  market: {...NARROW.market},
  detailLookup: null,
  ...over,
});
export const outDir = () => mkdtempSync(join(tmp, 'out-'));
export const run = (adapter, over = {}) => {
  startRun({label: 'select-flow-test', maxCalls: 5});
  return runFlow(outDir(), {now: NOW, useLocal: false, settings: settings(over), adapter});
};

export const standard = () => [
  market('1', 'Desk Organizers', 'desk organizer', [P('P1'), P('P2', {salesMonthly: 50}), P('P3', {price: 80})]),
  // "Wrenches" 与方向词没有共同核心名词：平台模糊匹配带出来的，不该进流程
  market('9', 'Wrenches', 'desk organizer', [P('P9')]),
  market('2', 'Shower Caddies', 'shower caddy', [P('P4')]),
];

export const ledgerFile = (name) => join(tmp, `${name}-${Date.now()}-${Math.random().toString(16).slice(2)}.jsonl`);
export const activeEntry = (id, over = {}) => ({
  day: '2026-11-01',
  id,
  title: `${id} 标题`,
  market: 'Shower Caddies',
  stage: 'trial',
  layer: 'secondary',
  ...over,
});
