// select-index-only 测试共用的离线建具（从 select-index-only.test.mjs 抽出）。
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

const tmp = offlineEnv();
const {AD_HEAVY_HINT, FEE_HEAVY_HINT, NARROW, rankMarkets} = await import('../programs/select/rules.mjs');
const {runFlow, stageIndexMarkets, cheapJudgeable} = await import('../programs/select/flow.mjs');
const {buildOnePage} = await import('../programs/select/one-page.mjs');
const {startRun} = await import('../platforms/core/budget.mjs');
const {finishTrace} = await import('../runtime/trace.mjs');
const T = await import('../local/tasks.mjs');

const K = 100; // 翻页回来的行，编号从 101 起（和发现层第 1 页的 1..N 不重复）
const product = (nodeId, name, k, over = {}) => ({
  id: `${nodeId}-${k}`,
  title: `${name} Style ${k}`,
  price: 27.99,
  salesMonthly: 300,
  reviewCount: 30,
  star: 4.5,
  onlineDate: '2026-04-01',
  taxonomy: {category: {name: 'Home & Kitchen', nodeId: 'kitchen'}, subCategory: {name, nodeId, rank: 120 + (k % 97)}},
  subCategories: [{name, nodeId, rankInSub: 120 + (k % 97)}],
  ...over,
});
/**
 * 隐赚路线的假端点（支持翻页）。
 *   perWord  {词: [{nodeId, name, rows = 第 1 页几条, page2 = 第 2 页新货几条, page3 = 第 3 页新货几条}]}
 *   boardRows 类目榜词第 1 页回几条（默认 20）；listBoard 记进 calls.board：{term, page}
 */
function boardAdapter(
  calls,
  {
    perWord,
    heavy = () => false,
    boardRows = 20,
    pageCount = 5,
    cvr = 15,
    rowOf = null,
    extraNodes = {},
    fee = () => 4.8,
  } = {},
) {
  const nameOf = Object.fromEntries([
    ...Object.values(perWord)
      .flat()
      .map((c) => [c.nodeId, c.name]),
    ...Object.entries(extraNodes),
  ]);
  calls.board ??= [];
  return {
    platform: 'amazon',
    site: 'US',
    currency: 'USD',
    pageSize: 20,
    salesPaging: 'paged',
    labels: {id: 'ASIN', fulfillment: 'FBA', currency: '$'},
    caps: {
      opportunityBoard: true,
      bestSellers: true,
      keywords: true,
      keywordCpc: true,
      adData: true,
      fulfillmentShare: true,
      productFacts: true,
      categoryTrend: false,
      chinaSeller: true,
      ownedShare: true,
      seasonFlag: true,
      subCategoryRank: true,
    },
    async findMarkets() {
      calls.findMarkets = (calls.findMarkets ?? 0) + 1;
      return [];
    },
    async getMarket(rec) {
      calls.market.push(String(rec.id));
      return {
        id: rec.id,
        name: rec.name,
        demand: {avgPrice: 27, monthlySalesVolume: 20000},
        competition: {
          chinaSellerShare: 50,
          amazonOwnedShare: 1,
          top3BrandShare: 20,
          avgReviewCount: 150,
          newProduct3mShare: 15,
        },
        platformPeakSeason: '均衡',
        quality: {returnRate: 3.5},
      };
    },
    async listKeywords(nodeId) {
      calls.keywords.push(String(nodeId));
      return [
        {keyword: nameOf[String(nodeId)]?.toLowerCase() ?? 'tray', searchVolume: 18000, cpc: 0.5, purchaseCvr: cvr},
      ];
    },
    // 非隐赚货源：默认流程一次都不该调它
    async listBestSellers(opts) {
      calls.sales ??= [];
      calls.sales.push(String(opts.nodeId));
      return {pageCount: 1, products: []};
    },
    async listBoard({term, page = 1}) {
      calls.board.push({term, page});
      const cats = perWord[term];
      if (cats) {
        // perPage {页: 几条} 给任意页定条数（验默认翻页深度用）；没给的页按 rows / page2 / page3，第 4 页起 0 条
        const count = (c) =>
          c.perPage?.[page] ??
          (page === 1 ? (c.rows ?? 10) : page === 2 ? (c.page2 ?? 0) : page === 3 ? (c.page3 ?? 0) : 0);
        const products = cats.flatMap((c) =>
          Array.from({length: count(c)}, (_, i) =>
            product(c.nodeId, c.name, page === 1 ? i + 1 : (page - 1) * K + i + 1, rowOf ? rowOf(page, i) : {}),
          ),
        );
        return {products, pageCount};
      }
      const node = Object.entries(nameOf).find(([, n]) => n.toLowerCase() === String(term).toLowerCase());
      const n = typeof boardRows === 'function' ? boardRows(term) : boardRows;
      return {
        products: node
          ? Array.from({length: n}, (_, i) => product(node[0], node[1], 3 * K + i + 1, rowOf ? rowOf(1, i) : {}))
          : [],
        pageCount: 1,
      };
    },
    async getDetail(id) {
      calls.details.push(id);
      return {
        id,
        weightKg: heavy(id) ? 2.4 : 0.4,
        fulfillmentFee: fee(id),
        platformFulfilled: true,
        sellerCountry: 'CN',
      };
    },
  };
}
const base = {
  preset: 'selection-low-barrier',
  platform: 'amazon',
  site: 'US',
  usingDefaultDirections: true,
  directions: ['wa', 'wb'],
  markets: 8,
  perMarket: 4,
  maxPerType: 2,
  source: 'index',
  indexOnly: true,
  indexSeedCount: 2,
  seed: 0,
  salesPages: 1,
  namesPerMarket: 1,
  pagesPerName: 1,
  adShareMax: 0.5,
  deep: 0,
  patentScreen: false,
  historyFile: null,
  ledgerFile: null,
  product: {...NARROW.product, priceMin: 18, priceMax: 55, reviewMax: 150, fulfillmentShareMax: 0.25, weightKgMax: 1},
  market: {...NARROW.market, priceMin: 18, priceMax: 55},
};
const calls0 = () => ({market: [], details: [], keywords: []});
const run = async (name, settings, adapter, logs, extra = {}) => {
  startRun({label: name, maxCalls: 200});
  const rep = await runFlow(join(tmp, name), {
    now: new Date('2026-12-03T08:00:00Z'),
    adapter,
    useLocal: false,
    settings,
    log: (m) => logs.push(String(m)),
    ...extra,
  });
  finishTrace('completed');
  return rep;
};

export {
  AD_HEAVY_HINT,
  FEE_HEAVY_HINT,
  T,
  base,
  boardAdapter,
  buildOnePage,
  calls0,
  cheapJudgeable,
  product,
  rankMarkets,
  run,
  stageIndexMarkets,
  tmp,
};
