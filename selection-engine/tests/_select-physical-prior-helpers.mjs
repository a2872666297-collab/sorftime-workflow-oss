// _select-physical-prior-helpers.mjs — select-physical-prior 系列测试共用的离线夹具与流程运行器。
// 不是测试文件（不以 .test.mjs 结尾），node --test 不会单独跑它。
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

export const tmp = offlineEnv();
export const P = await import('../programs/select/physical-prior.mjs');
const {NARROW} = await import('../programs/select/rules.mjs');
const {runFlow} = await import('../programs/select/flow.mjs');
const {startRun} = await import('../platforms/core/budget.mjs');
const {finishTrace} = await import('../runtime/trace.mjs');

export const KEY = 'amazon:US';
export const LINES = {weightKgMax: 1, fulfillmentShareMax: 0.25};

/** 造一批观测：passed 是 true / false 的数组 */
export const feed = (prior, rows) =>
  P.recordPhysicalProbes(
    prior,
    KEY,
    rows.map((r) => ({title: '', price: 25, categoryName: 'X', nodeId: 'n', passed: r})),
  );

// ── 流程级（隐赚路线）───────────────────────────────────────────────────────
const steady = Array.from({length: 12}, (_, i) => ({
  period: `2026-${String(i + 1).padStart(2, '0')}`,
  value: 20000 + i * 200,
}));
// offNode = 这一行的子类目只列了别的节点（2026-12-04 真跑：粘钩类目按节点捞回的行，子类目只列了"五金"）；over = 其它要盖上去的字段（品牌、标题）
const product = (nodeId, name, k, price = 27.99, offNode = false, over = {}) => ({
  id: `${nodeId}-${k}`,
  title: `${name} Style ${k}`,
  price,
  salesMonthly: 300,
  salesAnnual: 3600,
  reviewCount: 30,
  star: 4.5,
  onlineDate: '2026-04-01',
  taxonomy: {
    category: {name: 'Home & Kitchen', nodeId: 'kitchen'},
    subCategory: offNode ? {name: 'Hardware', nodeId: 'other', rank: 5000} : {name, nodeId, rank: 120 + k},
  },
  subCategories: [offNode ? {name: 'Hardware', nodeId: 'other', rankInSub: 5000} : {name, nodeId, rankInSub: 120 + k}],
  ...over,
});
/**
 * 隐赚路线的假端点：发现层按词回品；类目都能过先验市场；详情轻重由 heavy(id) 决定。
 *   nodeRows      按节点精准捞品每页回几条（默认 0 = 和以前一样不补货）
 *   topupOverlap  精准捞品 / 词榜补拉的前 N 条和发现层的品是同一个 ASIN
 *   cachedTrend   哪些节点的类目走势"已经在缓存里"（不花钱）
 *   extraNodes   {节点号: 类目名} 发现层没带回、但按节点精准捞品时要回行的类目（老出货类目回锅用）
 *   nodeOffNode / boardOffNode  精准捞品 / 词榜补拉的前 N 条，子类目只列了别的节点
 *   rowOf        (k) => 要盖在行上的字段（品牌、标题这类）
 */
export function indexAdapter(
  calls,
  {
    perWord,
    heavy = () => false,
    rowsPerCat = 10,
    site = 'US',
    currency = 'USD',
    cvr = 15,
    topupOverlap = 0,
    nodeRows = 0,
    cachedTrend = () => false,
    extraNodes = {},
    nodeOffNode = 0,
    boardOffNode = 0,
    rowOf = null,
  },
) {
  const nameOf = Object.fromEntries([
    ...Object.values(perWord)
      .flat()
      .map((c) => [c.nodeId, c.name]),
    ...Object.entries(extraNodes),
  ]);
  const arr = (k) => (calls[k] ??= []);
  return {
    platform: 'amazon',
    site,
    currency,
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
      categoryTrend: true,
      chinaSeller: true,
      ownedShare: true,
      seasonFlag: true,
      subCategoryRank: true,
    },
    async findMarkets() {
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
    // 和真适配器一样是同步方法（返回布尔）；写成 async 的话流程会把 Promise 当成"有缓存"
    hasCategoryTrend(nodeId) {
      return cachedTrend(String(nodeId));
    },
    async getCategoryTrend(nodeId) {
      arr('trend').push(String(nodeId));
      return {points: steady};
    },
    async listBestSellers({
      nodeId,
      page = 1,
      reviewMax = null,
      starMin = null,
      shippingType = null,
      priceMin,
      priceMax,
    }) {
      arr('sales').push({nodeId: String(nodeId), page, reviewMax, starMin, shippingType, priceMin, priceMax});
      const node = Object.entries(nameOf).find(([id]) => id === String(nodeId));
      if (!node || page > 1 || nodeRows <= 0) return {pageCount: 1, products: []};
      return {
        pageCount: 1,
        products: Array.from({length: nodeRows}, (_, i) =>
          product(
            node[0],
            node[1],
            topupOverlap && i < topupOverlap ? i + 1 : i + 100,
            27.99,
            i < nodeOffNode,
            rowOf ? rowOf(topupOverlap && i < topupOverlap ? i + 1 : i + 100) : {},
          ),
        ),
      };
    },
    async listBoard({term}) {
      calls.board.push(term);
      // 发现层：词 → 这个词名下的类目各回 rowsPerCat 条；词榜补拉：按类目名回 20 条
      const cats = Object.entries(perWord).find(([w]) => w === term)?.[1];
      if (!cats) {
        const node = Object.entries(nameOf).find(([, n]) => n.toLowerCase() === String(term).toLowerCase());
        // topupOverlap：补拉的那一页里前 N 条和发现层的品是同一个 ASIN（真跑里就是这样撞上的）
        const ks = Array.from({length: 20}, (_, i) => (topupOverlap && i < topupOverlap ? i + 1 : i + 100));
        return {
          products: node
            ? ks.map((k, i) => product(node[0], node[1], k, 27.99, i < boardOffNode, rowOf ? rowOf(k) : {}))
            : [],
        };
      }
      return {
        products: cats.flatMap((c) =>
          Array.from({length: c.rows ?? rowsPerCat}, (_, i) =>
            product(c.nodeId, c.name, i + 1, c.price, false, rowOf ? rowOf(i + 1) : {}),
          ),
        ),
      };
    },
    async getDetail(id) {
      calls.details.push(id);
      return {id, weightKg: heavy(id) ? 2.4 : 0.4, fulfillmentFee: 4.8, platformFulfilled: true, sellerCountry: 'CN'};
    },
  };
}
// 这份文件里的流程级用例大多考的是"按节点精准捞品"那条路（②e–②m、③④）：2026-12-04 起它是非隐赚货源、默认关（0），
// 所以在这里显式开成 2，老用例照旧考它的行为；"只认隐赚榜 + 接着翻页"的默认行为在 select-index-only.test.mjs 里
export const baseSettings = {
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
  indexNodePages: 2,
  salesPages: 1,
  namesPerMarket: 1,
  pagesPerName: 2,
  adShareMax: 0.5,
  deep: 0,
  patentScreen: false,
  historyFile: null,
  ledgerFile: null,
  product: {...NARROW.product, priceMin: 18, priceMax: 55, reviewMax: 150, fulfillmentShareMax: 0.25, weightKgMax: 1},
  market: {...NARROW.market, priceMin: 18, priceMax: 55},
};
export const run = async (name, settings, adapter, logs, extra = {}) => {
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
