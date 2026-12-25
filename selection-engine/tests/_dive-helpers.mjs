// _dive-helpers.mjs — 深挖测试共用的离线环境、夹具与适配器桩（非测试文件）。
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv, fakeMcp, fixture} from './_offline.mjs';

export {fixture};
export const tmp = offlineEnv();
fakeMcp((tool) => {
  const table = {
    product_customers_say: () => fixture('amazon.product_customers_say.B0BC8VSWC7'),
    reddit_post_search: () => fixture('social.reddit_post_search.nail-lamp'),
    tiktok_video_search_from_name: () => fixture('tiktok.video_search.glitter-kit'),
    tiktok_author_search_from_name: () => fixture('tiktok.author_search.1732432650496873246'),
    ali1688_product_search_from_image: () => fixture('ali1688.image_search.storage-containers'),
    ali1688_product_request: () => fixture('ali1688.product_request.586139926809'),
    product_variations: () => fixture('amazon.product_variations.B01LYZ7U4I'),
    product_financial_analysis: () => fixture('amazon.product_financial_analysis.quilted-laundry-basket'),
  };
  return table[tool]?.();
});
const {BudgetExceeded, startRun} = await import('../platforms/core/budget.mjs');
const {linesFromEconomics, assumedLines, manualCostLines, summarizeAuthors, summarizeVideoEvidence, runDeepDive} =
  await import('../programs/dive/flow.mjs');
const {renderDossierMarkdown} = await import('../economics/cost-stack.mjs');
const {fromAuthorSearch} = await import('../platforms/tiktok/content.mjs');
const {fromVideoSearch} = await import('../platforms/tiktok/content.mjs');

const econ = {
  values: {
    cogsInPriceCurrency: 4.72,
    dutyCost: 1.27,
    freightCost: 0.53,
    referralFee: 3.59,
    extraVariableFee: 0,
    fulfillmentFee: 6.51,
    returnCost: 1.1,
    grossProfit: 6.24,
  },
  inputs: {
    price: {value: 23.96, source: 'mcp', basis: 'product_search.price'},
    cogs: {value: 34, source: 'mcp', basis: '1688 单件 20+14'},
    duty: {value: 1.27, source: 'mcp', basis: '27% 分层'},
    freight: {value: 0.53, source: 'config', basis: '计费重 0.84kg'},
    referralPct: {value: 15, source: 'config', basis: 'Home 15%'},
    fulfillment: {value: 6.51, source: 'config', basis: '2026 旺季 + 3.5%'},
    extraVariablePct: {value: 0, source: 'config', basis: '无'},
    returnRate: {value: 4.6, source: 'mcp', basis: '类目退货率'},
  },
  outputs: {referralPct: {formula: '净收入 × 佣金率'}},
};

const COMPETITORS = [
  {asin: 'A1', title: 'Quilted Basket', price: 20, monthly_sales_volume: 200, rating_count: 50, ratings: 4.4},
  {asin: 'A2', title: 'Quilted Basket Large', price: 24, monthly_sales_volume: 300, rating_count: 119, ratings: 4.2},
  {asin: 'B1', title: 'Laundry Hamper', price: 30, monthly_sales_volume: 5000, rating_count: 9000},
];

/** 假的选品适配器：只实现深挖会用到的方法，数据全在内存里 */
function fakeAdapter(over = {}) {
  return {
    platform: 'amazon',
    site: 'US',
    currency: 'USD',
    cacheRoot: mkdtempSync(join(tmp, 'cache-')),
    day: '2026-11-26',
    pageSize: 20,
    caps: {supplyQuote: true, patent: true, signals: true, keywords: true},
    async getProduct() {
      return {
        id: 'B0GX1HKZRN',
        title: 'Quilted Laundry Basket',
        price: 23.96,
        currency: 'USD',
        onlineDate: '2026-07-10',
        buyboxSeller: 'Quilt Co',
      };
    },
    async getDetail() {
      return {
        id: 'B0GX1HKZRN',
        dimsCm: [33.5, 30, 5],
        weightKg: 1.016,
        fulfillmentFee: 6.51,
        sellerName: 'Quilt Co',
        imageUrl: 'https://img',
      };
    },
    async getMarket() {
      return null;
    },
    async keywordDetail() {
      return null;
    },
    async quoteSupply() {
      return {
        economics: econ,
        unitBasis: {itemsPerPackage: 2, packageWeightKg: 1.016, quoteBasis: 'piece', note: '按整包'},
        landed: {landedCostPerPackage: {lowUsd: 6.52}},
      };
    },
    async getTrend() {
      return [
        {period: '2026-05', sales: 210},
        {period: '2026-06', sales: 240},
        {period: '2026-07', sales: 300},
        {period: '2026-08', sales: 374},
        {period: '2026-09', sales: 255},
        {period: '2026-10', sales: 268},
      ];
    },
    async searchProducts({page}) {
      return page === 1 ? COMPETITORS.map((raw) => ({raw})) : [];
    },
    async signals() {
      return {
        ads: {keywordCount: 12, campaignCount: 3},
        traffic: {count: 2, top: [{keyword: 'quilted basket', volume: 18000, bid: 1.1, organic: 42}]},
        rank: {min: 18, max: 43, swing: 25},
        seller: {nationality: 'CN', productCount: 10, feedback: 0},
        trafficRaw: {
          data: [
            {
              keyword: 'quilted basket',
              monthly_search_volume: 18000,
              exposure_position: 'Organic',
              latest_organic_position: 'Pos 42',
            },
            {
              keyword: 'fabric basket',
              monthly_search_volume: 3000,
              exposure_position: 'Organic',
              latest_organic_position: 'Pos 8',
            },
          ],
        },
      };
    },
    async checkPatent() {
      return {
        riskLevel: 'medium',
        reason: '有命中但法律状态核不了',
        counts: null,
        error: null,
        caveats: ['只按关键词查美国库'],
      };
    },
    ...over,
  };
}

const run = (adapter, options = {}, extra = {}) => {
  startRun({label: 'dive-test', maxCalls: 30});
  return runDeepDive({
    platform: adapter.platform,
    id: 'B0GX1HKZRN',
    adapter,
    style: 'quilted',
    keyword: 'quilted basket',
    asOf: '2026-11-26',
    options,
    ...extra,
  });
};

export {
  BudgetExceeded,
  assumedLines,
  econ,
  fakeAdapter,
  fromAuthorSearch,
  fromVideoSearch,
  linesFromEconomics,
  manualCostLines,
  renderDossierMarkdown,
  run,
  runDeepDive,
  startRun,
  summarizeAuthors,
  summarizeVideoEvidence,
};
