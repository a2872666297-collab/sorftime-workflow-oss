// programs/select/select-selfcheck.mjs — 选品自检（只用缓存/夹具，不发 Sorftime 请求）
import {existsSync, mkdirSync, readdirSync} from 'node:fs';
import {resolve as resolvePath} from 'node:path';
import {findSelectPreset, narrowOf} from './presets.mjs';
import {runFlow} from './flow.mjs';
import {shanghaiDay} from '../shared.mjs';
import {LABEL} from './select-constants.mjs';

/** 用入口注入的平台取数函数组装自检闭包 */
export function createSelfcheck(state) {
  const {here, startRun, readFresh, fromCategorySearch, fromPotentialProducts} = state;
  const {fromProductSearch, createAmazonAdapter, normalizeKeywordRows} = state;
  /**
   * 自检适配器：用缓存里最近一天的亚马逊真实响应（Coasters / node 498924）走一遍流程，不发任何 Sorftime 请求。
   * 缓存不在就退回构造数据，只验证流程能走通（报告里会写明用的是哪种）。
   */
  function selfcheckAdapter({cacheRoot, day}) {
    const nodeId = '498924';
    const fakeCategory = {
      id: nodeId,
      name: 'Coasters',
      demand: {avgPrice: 28, monthlySalesVolume: 200000},
      competition: {
        top3BrandShare: 30,
        top3ProductShare: 20,
        amazonOwnedShare: 2,
        avgReviewCount: 300,
        chinaSellerShare: 70,
        newProduct3mShare: 12,
      },
      quality: {returnRate: 4},
    };
    // 自检只看"真实响应长什么样"，不看新旧：所以不设过期时间（过期就退回构造数据，自检就没意思了）
    const cachedKeywords = readFresh(resolvePath(cacheRoot, 'keywords', `${nodeId}.json`));
    const cachedMarket = readFresh(resolvePath(cacheRoot, 'markets', day, `${nodeId}-coasters.json`));
    const boardDir = resolvePath(cacheRoot, 'boards', day, nodeId);
    // 畅销榜起页随种子轮换，缓存里存的是哪一页不固定：取页号最小的那一页
    const salesPages = existsSync(boardDir)
      ? readdirSync(boardDir)
          .map((f) => /^sales-s100-3000-p15-40-p(\d+)\.json$/.exec(f))
          .filter(Boolean)
          .map((m) => Number(m[1]))
          .sort((a, b) => a - b)
      : [];
    const salesPage = salesPages[0] ?? null;
    const savedIndex = readFresh(resolvePath(boardDir, 'index-coasters-p1.json'));
    const savedSales =
      salesPage === null ? null : readFresh(resolvePath(boardDir, `sales-s100-3000-p15-40-p${salesPage}.json`));
    const base = createAmazonAdapter({site: 'US', cacheRoot, day});
    return {
      ...base,
      saved: {index: savedIndex !== null, sales: savedSales !== null, salesPage, market: cachedMarket !== null},
      findMarkets: async () =>
        fromCategorySearch(
          {
            page: 1,
            page_count: 1,
            data: [
              {
                node_id: fakeCategory.id,
                category_name: fakeCategory.name,
                average_price: '28.00',
                top100_monthly_sales_volume: '200000',
                top3_brand_sales_share: '30.00%',
                top3_product_sales_share: '20.00%',
                amazon_owned_sales_share: '2.00%',
                average_review_count: '300',
                china_seller_share: '70.00%',
                new_product_3m_sales_share: '12.00%',
              },
            ],
          },
          {site: 'US', source: 'category_search_from_product_name'},
        ).categories.map((c) => ({...c, direction: 'coasters'})),
      listKeywords: async () =>
        normalizeKeywordRows(
          cachedKeywords?.keywords ?? [
            {keyword: 'coasters', searchVolume30d: 80000},
            {keyword: 'coasters for drinks', searchVolume30d: 40000},
            {keyword: 'marble coasters', searchVolume30d: 20000},
          ],
        ),
      listBoard: async ({term, page}) => {
        const raw = page === 1 ? savedIndex : null;
        if (!raw) return null;
        const r = fromPotentialProducts(raw, {site: 'US', name: term});
        return {products: r.products, pageCount: r.pageCount};
      },
      listBestSellers: async ({page}) => {
        const raw = page === salesPage ? savedSales : null;
        if (!raw) return null;
        const r = fromProductSearch(raw, {site: 'US'});
        return {products: r.products, pageCount: r.pageCount};
      },
      getMarket: async () => cachedMarket ?? fakeCategory,
    };
  }

  /** 缓存里最近一个同时存了"机会榜第 1 页 + 任一页畅销榜"的日子；没有就回 null */
  function latestCachedDay(cacheRoot, nodeId = '498924') {
    const root = resolvePath(cacheRoot, 'boards');
    if (!existsSync(root)) return null;
    const days = readdirSync(root)
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .filter((d) => existsSync(resolvePath(root, d, nodeId, 'index-coasters-p1.json')))
      .filter(
        (d) =>
          existsSync(resolvePath(root, d, nodeId)) &&
          readdirSync(resolvePath(root, d, nodeId)).some((f) => f.startsWith('sales-s100-3000-p15-40-p')),
      )
      .sort();
    return days.at(-1) ?? null;
  }

  async function selfcheck() {
    const now = new Date();
    const cacheRoot = here('out/cache');
    const cachedDay = latestCachedDay(cacheRoot);
    // 有缓存就用缓存那一天的桶（榜单/大盘都从那天的目录读）；没有就用今天
    const day = cachedDay ?? shanghaiDay(now);
    const outDir = here(`out/boards/${shanghaiDay(now)}/select-selfcheck`);
    mkdirSync(outDir, {recursive: true});
    const log = (msg) => console.log(`[${LABEL}] ${msg}`);
    // ⚠️ 说清楚这不是"拿你的预设跑一遍缓存"（2026-11-27 补）：
    // 自检用的是写死的一套夹具（Coasters / node 498924）+ 缓存里那一天的原始响应，
    // 无论你从哪条预设进来都跑这一套。它验的是"流程能不能走通"，不是"你这条预设的结论对不对"。
    // 以前它输出得像正常报告，容易让人以为在验证自己的预设，所以在控制台和报告里都加了提示。
    log('自检说明：用固定夹具（Coasters / node 498924）走一遍流程，验的是流程通不通，不是某条预设的结论。');
    const adapter = selfcheckAdapter({cacheRoot, day});
    const saved = adapter.saved.index && adapter.saved.sales;
    const narrow = narrowOf(findSelectPreset('selection-hidden-profit-index'));
    startRun({label: `${LABEL}-selfcheck`, maxCalls: 0});
    const report = await runFlow(outDir, {
      now,
      log,
      useLocal: !process.argv.includes('--no-local'),
      settings: {
        preset: 'selection-hidden-profit-index',
        platform: 'amazon',
        site: 'US',
        directions: ['coasters'],
        markets: 1,
        namesPerMarket: 1,
        pagesPerName: 1,
        perMarket: 5,
        maxPerType: 3,
        source: 'both',
        salesFloor: narrow.product.salesMin,
        salesCeiling: narrow.product.salesMax,
        salesPages: 1,
        // 畅销榜从缓存里有的那一页读
        salesPageStart: adapter.saved.salesPage ?? 1,
        adShareMax: 0.5,
        showRows: 20,
        deep: 0,
        // 专利初筛（2026-11-30）：自检只走缓存/夹具，不发任何网络请求，这里显式关掉
        patentScreen: false,
        patentScreenLimit: 20,
        qty: 150,
        maxOffers: 2,
        seed: 'selfcheck',
        ledgerFile: null,
        historyFile: null,
        product: narrow.product,
        market: narrow.market,
      },
      adapter,
      meta: {
        selfcheck: true,
        note: saved
          ? `自检用 ${day} 缓存的真实亚马逊响应（**固定夹具** Coasters / node 498924：机会榜第 1 页 + 畅销榜第 ${adapter.saved.salesPage} 页）；不发任何 Sorftime 请求。**不论从哪条预设进来都跑这一套**——验的是流程通不通，不是这条预设的结论。${
              adapter.saved.market
                ? ''
                : '注意：类目大盘那一份缓存不在（可能是结构版本升级作废了），这一块退回构造数据，所以类目级的数是编的。'
            }`
          : '当天缓存不在，自检退回构造数据，只验证流程能走通（不代表真实结论）。',
      },
    });
    log(
      `自检完成：${report.markets.length} 个细分类目，可做 ${report.summary?.byVerdict?.可做 ?? 0} 个；写入 ${resolvePath(outDir, 'select.md')}`,
    );
    return report;
  }
  return selfcheck;
}
