// blueocean-discovery-cache.test.mjs — 类目验证两层省钱与当日缓存（2026-12-19，离线，0 积分）
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runDiscovery} from '../programs/blueocean/run-discovery.mjs';
import {
  reportCoarseSkip,
  dayOf,
  reportCacheFile,
  trendCacheFile,
  reportNeedsSearch,
  loadCategoryReport,
  loadCategoryTrend,
} from '../programs/blueocean/discovery-cache.mjs';
import {writeCache} from '../platforms/core/response-cache.mjs';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {gateMarket} from '../programs/blueocean/rules.mjs';

const KEY = 'c'.repeat(64);
const KEY2 = 'd'.repeat(64);

test('类目报告粗筛：前三份额超线 / 进入余量过低 → 跳过 25 积分的走势；缺数不粗筛', () => {
  assert.equal(
    reportCoarseSkip({competition: {top3ProductShare: 60, reviewHeadroomPct: 20}}, {top3Max: 50, headroomMin: 10}).skip,
    true,
  );
  assert.match(
    reportCoarseSkip(
      {competition: {top3ProductShare: 60, reviewHeadroomPct: 20}},
      {top3Max: 50, headroomMin: 10},
    ).reasons.join(''),
    /前三份额 60% > 50%/,
  );
  assert.equal(
    reportCoarseSkip({competition: {top3ProductShare: 20, reviewHeadroomPct: 5}}, {top3Max: 50, headroomMin: 10}).skip,
    true,
  );
  assert.equal(
    reportCoarseSkip({competition: {top3ProductShare: 20, reviewHeadroomPct: 30}}, {top3Max: 50, headroomMin: 10}).skip,
    false,
  );
  assert.equal(reportCoarseSkip({competition: {}}, {top3Max: 50, headroomMin: 10}).skip, false);
  // 粗筛跳过走势时，类目闸照样拦，并把“走势未查”写清楚
  const g = gateMarket({trend: {ok: false, skipped: true}, top3ProductShare: 60, headroomPct: 20});
  assert.equal(g.pass, false);
  assert.match(g.why.join(), /前三份额 60% > 50%/);
  assert.match(g.why.join(), /走势未查（类目报告粗筛未过）/);
});

function stubCtx(root, calls, {key = KEY, top3 = 20, headroom = 30, seedRows = null} = {}) {
  return {
    SITE: 'US',
    SEEDS: 1,
    INDEX_MAX_PAGES: 1,
    INDEX_PRICE_MIN: 0,
    INDEX_PRICE_MAX: 0,
    MARKETS: 1,
    CREDIT_BUDGET: 15000,
    CREDIT_PER_TOOL: {category_report: 2, category_trend: 25},
    TREND_MIN: 0,
    TOP3_MAX: 50,
    HEADROOM_MIN: 10,
    BLOCK_SEASONAL: false,
    MARKET_LINES: {},
    REPO: root,
    EXPERIMENT_KEY: key,
    directions: ['cat bed'],
    log: () => {},
    rows: (raw) => (Array.isArray(raw) ? raw : []),
    num: (v) => (v === null || v === undefined || v === '' ? null : Number(v)),
    refreshBalance: async () => {},
    guardedCall: async (tool) => {
      calls.push(tool);
      if (tool === 'potential_product') return [{asin: 'B0TEST0001', sub_category: [['Cat Beds', '101']]}];
      if (tool === 'category_trend') return {data: ['202601', 100, '202602', 110]};
      throw new Error('unexpected tool ' + tool);
    },
    beginSpan: () => null,
    endSpan: () => {},
    callCapability: async (_adapter, method) => {
      if (method === 'market.seeds') {
        calls.push('market.seeds');
        return seedRows ?? [];
      }
      calls.push('category_report');
      return {
        competition: {
          top3ProductShare: top3,
          reviewHeadroomPct: headroom,
          top3BrandShare: 10,
          amazonOwnedShare: 5,
          newProduct3mShare: 8,
        },
        demand: {monthlySalesVolume: 10000, monthlySalesAmount: 100000, avgPrice: 20},
        quality: {returnRate: 1.5},
      };
    },
    amazonAdapter: {},
    runLocalTask: async () => ({ok: true, model: 'stub', value: {order: [1], notes: {}}}),
    blueoceanCategoryRankInput: () => ({rows: [], want: 1}),
    parseCategoryTrend: () => ({ok: true, yoy: 12, seriesPoints: [1, 2]}),
    seasonalityOf: () => ({ok: true, ratio: 1.3}),
    siblingCategoryMatches: () => [],
    gateMarket,
    marketSignals: (input = {}) => ({
      metrics: {
        returnRate: input.returnRate ?? null,
        newProduct3mShare: input.newProduct3mShare ?? null,
        chinaSellerShare: input.chinaSellerShare ?? null,
      },
      risks: [],
      notes: [],
    }),
    categoryGatingOf: () => null,
    marginOver: () => 1,
    marginUnder: () => 1,
    rankOf: () => ({weak: 1, sum: 2}),
    weakestOf: () => ({name: '进入余量', value: 1}),
  };
}

test('runDiscovery 两层验证：报告粗筛不过的类目不再调 category_trend，并记 trendSkipped', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bo-discovery-layer-'));
  try {
    const calls = [];
    const out = await runDiscovery(stubCtx(root, calls, {top3: 65, headroom: 20}));
    assert.match(calls.join(','), /potential_product/);
    assert.match(calls.join(','), /category_report/);
    assert.equal(calls.includes('category_trend'), false, '粗筛不过不该花 25 积分查走势');
    assert.equal(out.categoryCache.trendSkipped, 1);
    assert.equal(out.categoryCache.trendMisses, 0);
    assert.equal(out.passed.length, 0);
    assert.equal(out.blocked.length, 1);
    assert.match(out.blocked[0].why.join('；'), /走势未查（类目报告粗筛未过）/);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('runDiscovery 当日缓存：换方案（新 EXPERIMENT_KEY）同一天复用类目报告与 7 天走势缓存，不再付费调用', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bo-discovery-daycache-'));
  try {
    const calls1 = [];
    const first = await runDiscovery(stubCtx(root, calls1));
    assert.match(calls1.join(','), /category_report/);
    assert.match(calls1.join(','), /category_trend/);
    assert.equal(first.categoryCache.reportMisses, 1);
    assert.equal(first.categoryCache.trendMisses, 1);
    assert.equal(first.passed.length, 1);

    const calls2 = [];
    const second = await runDiscovery(stubCtx(root, calls2, {key: KEY2}));
    assert.deepEqual(calls2, ['potential_product'], '只有隐赚榜要重新翻；类目报告与走势走当日缓存');
    assert.equal(second.categoryCache.reportHits, 1);
    assert.equal(second.categoryCache.trendHits, 1);
    assert.equal(second.categoryCache.reportMisses, 0);
    assert.equal(second.categoryCache.trendMisses, 0);
    assert.equal(second.passed.length, 1);
    assert.equal(dayOf().length, 10);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('同日缓存补全：命中 select 的 search:false 旧缓存（缺 category_search 字段）时用 market.seeds 补搜合并并回写，不静默丢类目信号', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bo-discovery-complete-'));
  try {
    const day = dayOf();
    const file = reportCacheFile(root, day, 'US', '101', 'Cat Beds');
    const selectShape = {
      competition: {top3ProductShare: 20, reviewHeadroomPct: 30, top3BrandShare: 10, amazonOwnedShare: 5},
      demand: {monthlySalesVolume: 10000, monthlySalesAmount: 100000, avgPrice: 20},
      quality: {returnRate: 1.5},
    };
    assert.equal(reportNeedsSearch(selectShape), true);
    writeCache(file, selectShape);
    const calls = [];
    const seedRows = [
      {
        nodeId: '999',
        raw: {node_id: '999', category_name: 'Other', china_seller_share: '1%', new_product_3m_sales_share: '1%'},
      },
      {
        nodeId: '101',
        raw: {
          node_id: '101',
          category_name: 'Cat Beds',
          china_seller_share: '12.5%',
          new_product_3m_sales_share: '8.5%',
          average_review_count: 120,
          top3_brand_sales_share: '20%',
          average_price: 19.5,
        },
      },
    ];
    const out = await runDiscovery(stubCtx(root, calls, {seedRows}));
    assert.match(calls.join(','), /market\.seeds/, '缺字段的缓存要补搜一次');
    assert.equal(calls.includes('category_report'), false, '缓存命中不重新拉 category_report');
    assert.equal(out.categoryCache.reportHits, 1);
    assert.equal(out.passed.length, 1);
    assert.equal(out.passed[0].marketSignals.chinaSellerShare, 12.5);
    assert.equal(out.passed[0].marketSignals.newProduct3mShare, 8.5);
    assert.equal(reportNeedsSearch(JSON.parse(readFileSync(file, 'utf8')).payload), false, '补全后回写标记');
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).payload.__searchMerged, true);
    // 下一次换方案：补全后的缓存直接可用，不再调 seeds
    const calls2 = [];
    const second = await runDiscovery(stubCtx(root, calls2, {key: KEY2, seedRows}));
    assert.deepEqual(calls2, ['potential_product']);
    assert.equal(second.categoryCache.reportHits, 1);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('缓存边界：旧 schema 报告缓存当没有、跨天路径隔离、走势超过 7 天重新取数', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bo-discovery-expiry-'));
  try {
    const day = dayOf();
    // 旧 schema 的派生记录（markets/ 目录校验版本）不被信任
    const oldFile = reportCacheFile(root, day, 'US', '101', 'Cat Beds');
    mkdirSync(dirname(oldFile), {recursive: true});
    writeFileSync(oldFile, JSON.stringify({savedAt: new Date().toISOString(), schema: 1, payload: {bad: true}}));
    // 昨天目录的报告不该被今天读到
    const yday = '2020-01-01';
    const yFile = reportCacheFile(root, yday, 'US', '101', 'Cat Beds');
    writeCache(yFile, {competition: {top3ProductShare: 20, reviewHeadroomPct: 30, newProduct3mShare: 8}});
    assert.notEqual(reportCacheFile(root, day, 'US', '101', 'Cat Beds'), yFile);
    // 走势缓存写成 8 天前 → 过期需重新取
    const tFile = trendCacheFile(root, 'US', '101');
    mkdirSync(dirname(tFile), {recursive: true});
    writeFileSync(
      tFile,
      JSON.stringify({
        savedAt: new Date(Date.now() - 8 * 86400000).toISOString(),
        schema: 4,
        payload: {data: ['202601', 1]},
      }),
    );
    const calls = [];
    const out = await runDiscovery(stubCtx(root, calls));
    assert.match(calls.join(','), /category_report/, '旧 schema 报告缓存不能直接用');
    assert.match(calls.join(','), /category_trend/, '过期走势缓存要重新取');
    assert.equal(out.categoryCache.reportMisses, 1);
    assert.equal(out.categoryCache.trendMisses, 1);
    assert.equal(out.passed.length, 1);

    // 纯 helper：报告按天传入、只认传入那天的缓存；走势 7 天内命中
    let fetches = 0;
    const checkpoint = {has: () => false, get: () => undefined, set: (_k, v) => v};
    const stats = {reportHits: 0, reportMisses: 0, trendHits: 0, trendMisses: 0};
    const fetchReport = async () => {
      fetches += 1;
      return {competition: {top3ProductShare: 20, reviewHeadroomPct: 30, newProduct3mShare: 8}};
    };
    await loadCategoryReport({
      REPO: root,
      day: '2019-05-01',
      site: 'US',
      nodeId: '101',
      name: 'Cat Beds',
      checkpoint,
      reportKey: 'k',
      fetchReport,
      cacheStats: stats,
    });
    await loadCategoryReport({
      REPO: root,
      day: '2019-05-02',
      site: 'US',
      nodeId: '101',
      name: 'Cat Beds',
      checkpoint,
      reportKey: 'k2',
      fetchReport,
      cacheStats: stats,
    });
    assert.equal(fetches, 2, '不同日期用不同缓存文件，不跨天复用报告');
    const freshTrend = {data: ['202602', 2]};
    writeCache(tFile, freshTrend);
    let trendFetches = 0;
    const got = await loadCategoryTrend({
      REPO: root,
      site: 'US',
      nodeId: '101',
      checkpoint: {has: () => false, get: () => undefined, set: (_k, v) => v},
      trendKey: 't',
      fetchTrend: async () => {
        trendFetches += 1;
        return {data: ['202603', 3]};
      },
      cacheStats: stats,
    });
    assert.deepEqual(got, freshTrend);
    assert.equal(trendFetches, 0, '7 天内的走势缓存直接复用');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('缓存补全降级：seeds 成功但无同 node 行记负缓存不重复调；额度错误向上抛；普通错误下次重试', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bo-discovery-seedfail-'));
  try {
    const day = '2019-06-01';
    const selectShape = {
      competition: {top3ProductShare: 20, reviewHeadroomPct: 30},
      demand: {monthlySalesVolume: 10000, monthlySalesAmount: 100000, avgPrice: 20},
      quality: {returnRate: 1.5},
    };
    writeCache(reportCacheFile(root, day, 'US', '101', 'Cat Beds'), selectShape);
    let seedCalls = 0;
    const stats = {reportHits: 0, reportMisses: 0, trendHits: 0, trendMisses: 0};
    const cp = {has: () => false, get: () => undefined, set: (_k, v) => v};
    const got = await loadCategoryReport({
      REPO: root,
      day,
      site: 'US',
      nodeId: '101',
      name: 'Cat Beds',
      checkpoint: cp,
      reportKey: 'k',
      fetchReport: async () => {
        throw new Error('不该重取报告');
      },
      fetchSeeds: async () => {
        seedCalls += 1;
        return [{nodeId: '999', raw: {node_id: '999', china_seller_share: '1%'}}];
      },
      cacheStats: stats,
    });
    assert.equal(seedCalls, 1);
    assert.equal(got.__searchNoRow, true);
    assert.equal(got.__searchMerged, true);
    const cached = JSON.parse(readFileSync(reportCacheFile(root, day, 'US', '101', 'Cat Beds'), 'utf8')).payload;
    assert.equal(cached.__searchNoRow, true);
    // 同日第二方案命中负缓存记录，不再调 seeds
    await loadCategoryReport({
      REPO: root,
      day,
      site: 'US',
      nodeId: '101',
      name: 'Cat Beds',
      checkpoint: {has: () => false, get: () => undefined, set: (_k, v) => v},
      reportKey: 'k2',
      fetchReport: async () => {
        throw new Error('不该重取报告');
      },
      fetchSeeds: async () => {
        seedCalls += 1;
        return [];
      },
      cacheStats: stats,
    });
    assert.equal(seedCalls, 1, '负缓存后不再重复调 market.seeds');

    // 额度错误向上抛（由 prefetchOne 记停因并停扫描）
    for (const [i, errName] of ['BudgetExceeded', 'QuotaExceeded', 'CircuitOpenError'].entries()) {
      const dayN = `2019-06-0${4 + i}`;
      writeCache(reportCacheFile(root, dayN, 'US', '101', 'Cat Beds'), selectShape);
      await assert.rejects(
        loadCategoryReport({
          REPO: root,
          day: dayN,
          site: 'US',
          nodeId: '101',
          name: 'Cat Beds',
          checkpoint: {has: () => false, get: () => undefined, set: (_k, v) => v},
          reportKey: `k3-${i}`,
          fetchReport: async () => ({}),
          fetchSeeds: async () => {
            const e = new Error('额度或熔断错误');
            e.name = errName;
            throw e;
          },
          cacheStats: stats,
        }),
        /额度或熔断错误/,
        `${errName} 要上抛`,
      );
    }
    // 普通网络错误不吞额度、不写 marker，下次还可以重试
    const day3 = '2019-06-03';
    writeCache(reportCacheFile(root, day3, 'US', '101', 'Cat Beds'), selectShape);
    let retryCalls = 0;
    const first = await loadCategoryReport({
      REPO: root,
      day: day3,
      site: 'US',
      nodeId: '101',
      name: 'Cat Beds',
      checkpoint: {has: () => false, get: () => undefined, set: (_k, v) => v},
      reportKey: 'k4',
      fetchReport: async () => ({}),
      fetchSeeds: async () => {
        retryCalls += 1;
        throw new Error('network down');
      },
      cacheStats: stats,
    });
    assert.equal(first.__searchMerged, undefined);
    assert.equal(retryCalls, 1);
    await loadCategoryReport({
      REPO: root,
      day: day3,
      site: 'US',
      nodeId: '101',
      name: 'Cat Beds',
      checkpoint: {has: () => false, get: () => undefined, set: (_k, v) => v},
      reportKey: 'k5',
      fetchReport: async () => ({}),
      fetchSeeds: async () => {
        retryCalls += 1;
        return [];
      },
      cacheStats: stats,
    });
    assert.equal(retryCalls, 2, '普通失败不写负缓存，下次重试');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
