// select-diversity-e2e.test.mjs — 发现层端到端、详情名额与品来源离线回归（从 select-diversity-and-guards.test.mjs 拆出）
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

const tmp = offlineEnv();
const {NARROW} = await import('../programs/select/rules.mjs');
const {createAmazonAdapter} = await import('../programs/select/adapters/amazon.mjs');
const {runFlow} = await import('../programs/select/flow.mjs');
const {startRun} = await import('../platforms/core/budget.mjs');
const {finishTrace} = await import('../runtime/trace.mjs');

test('第4块端到端：盲扫退潮类目直接跳过不拉榜 + 详情前降权大件并超重补抽 + getMarket 免重复查类目搜索', async () => {
  startRun({label: 'block4-e2e', maxCalls: 60});
  const detailCalls = [];
  const salesCalls = [];
  const decliningPoints = [
    ...Array.from({length: 9}, (_, i) => ({period: `2026-0${i + 1}`, value: 30000})),
    ...Array.from({length: 3}, (_, i) => ({period: `2026-${String(i + 10).padStart(2, '0')}`, value: 10000})),
  ];
  const steadyPoints = Array.from({length: 12}, (_, i) => ({
    period: `2026-${String(i + 1).padStart(2, '0')}`,
    value: 20000 + i * 200,
  }));

  const adapter = {
    platform: 'amazon',
    site: 'US',
    currency: 'USD',
    pageSize: 20,
    salesPaging: 'paged',
    labels: {id: 'ASIN', fulfillment: 'FBA', currency: '$'},
    caps: {
      opportunityBoard: false,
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
    safeTopNodes: [
      {slug: 'home-garden', domain: 'homeOrg', label: '家居收纳'},
      {slug: 'office-products', domain: 'office', label: '办公桌面'},
    ],
    async discoverTopNodeMarkets({topNode, label}) {
      if (topNode === 'home-garden') {
        return [
          {
            id: '501',
            name: 'Declining Organizers',
            direction: label,
            demand: {avgPrice: 25, monthlySalesVolume: 20000},
            competition: {
              chinaSellerShare: 50,
              amazonOwnedShare: 1,
              top3BrandShare: 20,
              avgReviewCount: 150,
              newProduct3mShare: 15,
            },
            platformPeakSeason: '均衡',
          },
        ];
      }
      return [
        {
          id: '502',
          name: 'Desk Organizers',
          direction: label,
          demand: {avgPrice: 25, monthlySalesVolume: 20000},
          competition: {
            chinaSellerShare: 50,
            amazonOwnedShare: 1,
            top3BrandShare: 20,
            avgReviewCount: 150,
            newProduct3mShare: 15,
          },
          platformPeakSeason: '均衡',
        },
      ];
    },
    async findMarkets() {
      return [];
    },
    async getMarket(rec) {
      return {
        id: String(rec.id),
        name: rec.name,
        demand: {avgPrice: 25, monthlySalesVolume: 20000},
        competition: {
          top3BrandShare: 20,
          top3ProductShare: 18,
          amazonOwnedShare: 1,
          chinaSellerShare: null,
          newProduct3mShare: null,
          avgReviewCount: null,
        },
        quality: {returnRate: 3.5},
      };
    },
    async getCategoryTrend(nodeId) {
      return {points: String(nodeId) === '501' ? decliningPoints : steadyPoints};
    },
    async listKeywords() {
      return [{keyword: 'desk organizer', searchVolume: 18000, cpc: 0.5, purchaseCvr: 15}];
    },
    async listBestSellers({nodeId, page}) {
      salesCalls.push(String(nodeId));
      if (page > 1) return {products: [], pageCount: 1};
      return {
        pageCount: 1,
        products: [
          // 售价更高的重货（原本因 adShare 更低会排第一吃掉 detail 名额），现在应被标题降权排后
          {
            id: 'B0HEAVY1',
            title: 'Heavy Duty 66QT Rolling Desk Organizer on Wheels 8-Pack',
            price: 48.0,
            salesMonthly: 400,
            salesYearly: 4500,
            reviewCount: 30,
            star: 4.7,
            onlineDate: '2026-04-01',
            subCategories: [{name: 'Desk Organizers', nodeId: '502', rankInSub: 120}],
          },
          // 首批 4 个轻小件里故意放 3 个超重，逼出自动补抽第 5 个轻小件
          {
            id: 'B0L1',
            title: 'Bamboo Desk Organizer Tray Alpha',
            price: 24.99,
            salesMonthly: 260,
            salesYearly: 3000,
            reviewCount: 35,
            star: 4.6,
            onlineDate: '2026-04-01',
            subCategories: [{name: 'Desk Organizers', nodeId: '502', rankInSub: 121}],
          },
          {
            id: 'B0L2',
            title: 'Bamboo Desk Organizer Tray Beta',
            price: 24.99,
            salesMonthly: 255,
            salesYearly: 3000,
            reviewCount: 36,
            star: 4.6,
            onlineDate: '2026-04-01',
            subCategories: [{name: 'Desk Organizers', nodeId: '502', rankInSub: 122}],
          },
          {
            id: 'B0L3',
            title: 'Bamboo Desk Organizer Tray Gamma',
            price: 24.99,
            salesMonthly: 250,
            salesYearly: 3000,
            reviewCount: 37,
            star: 4.6,
            onlineDate: '2026-04-01',
            subCategories: [{name: 'Desk Organizers', nodeId: '502', rankInSub: 123}],
          },
          {
            id: 'B0L4',
            title: 'Bamboo Desk Organizer Tray Delta',
            price: 24.99,
            salesMonthly: 245,
            salesYearly: 3000,
            reviewCount: 38,
            star: 4.6,
            onlineDate: '2026-04-01',
            subCategories: [{name: 'Desk Organizers', nodeId: '502', rankInSub: 124}],
          },
          {
            id: 'B0L5',
            title: 'Bamboo Desk Organizer Tray Epsilon',
            price: 24.99,
            salesMonthly: 240,
            salesYearly: 3000,
            reviewCount: 39,
            star: 4.6,
            onlineDate: '2026-04-01',
            subCategories: [{name: 'Desk Organizers', nodeId: '502', rankInSub: 125}],
          },
        ],
      };
    },
    async getDetail(id) {
      detailCalls.push(id);
      const overweight = id === 'B0L1' || id === 'B0L2' || id === 'B0L3' || id === 'B0HEAVY1';
      return {id, weightKg: overweight ? 2.4 : 0.4, fulfillmentFee: 4.8, platformFulfilled: true, sellerCountry: 'CN'};
    },
  };

  const outDir = join(tmp, 'block4-e2e-out');
  mkdirSync(outDir, {recursive: true});
  const rep = await runFlow(outDir, {
    now: new Date('2026-12-03T08:00:00Z'),
    adapter,
    useLocal: false,
    settings: {
      preset: 'selection-low-barrier',
      platform: 'amazon',
      site: 'US',
      usingDefaultDirections: true,
      directions: ['desk organizer'],
      markets: 2,
      perMarket: 4,
      maxPerType: 2,
      source: 'sales',
      salesPages: 1,
      namesPerMarket: 1,
      pagesPerName: 1,
      adShareMax: 0.5,
      deep: 0,
      patentScreen: false,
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
  finishTrace('completed');

  assert.ok(!salesCalls.includes('501'), '腰斩退潮类目 501 盲扫时必须直接跳过，0 次拉榜');
  assert.ok(
    detailCalls.slice(0, 4).every((id) => id !== 'B0HEAVY1'),
    `重货标题应被降权排在轻小件之后，实际首批：${detailCalls.slice(0, 4)}`,
  );
  assert.ok(
    detailCalls.includes('B0L5'),
    `首批撞超重导致可做不足 2 个，必须自动补抽第 5 个轻小件 B0L5，实际：${detailCalls}`,
  );
  assert.equal(rep.picklist.filter((x) => x.verdict === '可做').length, 2, '补抽后应凑齐 B0L4 与 B0L5 共 2 个可做品');

  // 验证 createAmazonAdapter().getMarket 在发现层已有统计时不再多调一次 category_search_from_product_name
  const mcpToolsCalled = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const toolName = body?.params?.name;
    mcpToolsCalled.push(toolName);
    const payload = {
      jsonrpc: '2.0',
      id: body.id,
      result: {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              data: {
                node_id: '502',
                category_name: 'Desk Organizers',
                category_products_price: [25, 10, 60, 8, 25, 2],
                top100_monthly_sales_volume: 30000,
                top100_monthly_sales_amount: 750000,
                top3_product_sales_volume_share: 18,
                top3_brand_sales_volume_share: 22,
                top3_seller_sales_volume_share: 20,
                amazon_owned_sales_volume_share: 0.71,
                return_rate: 3.5,
                conversion_rate: 0,
                order_rate: '',
              },
            }),
          },
        ],
      },
    };
    return new Response(`data: ${JSON.stringify(payload)}\n`, {
      status: 200,
      headers: {'Content-Type': 'text/event-stream'},
    });
  };
  try {
    startRun({label: 'block4-getmarket-save', maxCalls: 10, persistTrace: false});
    const amz = createAmazonAdapter({cacheRoot: join(tmp, 'amz-cache-save'), day: '2026-12-03'});
    const m = await amz.getMarket({
      id: '502',
      name: 'Desk Organizers',
      competition: {chinaSellerShare: 55, newProduct3mShare: 15, avgReviewCount: 220},
    });
    assert.equal(m.competition.amazonOwnedShare, 0.71);
    assert.deepEqual(
      mcpToolsCalled,
      ['category_report'],
      '发现层已有搜索统计时 getMarket 只调 category_report，不重复花积分调 category_search_from_product_name',
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('低门槛预设的品来源 = 只认隐赚榜（2026-12-03 用户定调，月销榜不参与也不兜底）', async () => {
  const {SELECT_PRESETS} = await import('../programs/select/presets.mjs');
  const p = SELECT_PRESETS['selection-low-barrier'];
  assert.equal(p.source, 'index', '环节1 默认预设只走隐赚榜');
  assert.equal(p.indexOnly, true, '必须关掉"机会榜 0 条就用月销榜兜底"，否则老路从后门回来');
});

test('详情名额：双通道时隐赚品必须占 2 个名额，否则永远停在"重量没采到"（2026-12-03）', async () => {
  const {pickDetailTargets} = await import('../programs/select/flow.mjs');
  const rows = [
    {row: {id: 'S1', sources: ['sales']}},
    {row: {id: 'S2', sources: ['sales']}},
    {row: {id: 'S3', sources: ['sales']}},
    {row: {id: 'S4', sources: ['sales']}},
    {row: {id: 'I1', sources: ['index']}},
    {row: {id: 'I2', sources: ['index']}},
  ];
  assert.deepEqual(
    pickDetailTargets(rows, {limit: 4, source: 'both'}),
    ['I1', 'I2', 'S1', 'S2'],
    '隐赚品占前两个名额，剩下的按原排序',
  );
  assert.deepEqual(
    pickDetailTargets(rows, {limit: 4, source: 'sales'}),
    ['S1', 'S2', 'S3', 'S4'],
    '只走月销榜时行为不变',
  );
  assert.deepEqual(pickDetailTargets(rows, {limit: 4, source: 'both', indexQuota: 1}), ['I1', 'S1', 'S2', 'S3']);
  // 没有隐赚品时不能空占名额
  assert.deepEqual(pickDetailTargets(rows.slice(0, 4), {limit: 2, source: 'both'}), ['S1', 'S2']);
});

test('隐赚反推类目：按品自带的子类目归堆，堆得高的先出，榜上没品的类目不存在（2026-12-03）', async () => {
  const {stageIndexMarkets} = await import('../programs/select/flow.mjs');
  const row = (sales, nodeId, name, top) => ({
    salesMonthly: sales,
    taxonomy: {subCategory: {nodeId, name}, category: {name: top}},
    raw: {sub_category: [[name, String(nodeId), 1, '20260101']]},
  });
  const pages = {
    'seed-a': [
      row(120, 'n1', 'Cat Scratchers', 'Pet Supplies'),
      row(90, 'n1', 'Cat Scratchers', 'Pet Supplies'),
      row(80, 'n2', 'Desk Pads', 'Office Products'),
    ],
    'seed-b': [row(70, 'n1', 'Cat Scratchers', 'Pet Supplies'), row(60, 'n3', 'Hooks', 'Tools & Home Improvement')],
  };
  const seen = [];
  const adapter = {
    listBoard: async ({term, page}) => {
      seen.push(`${term}#${page}`);
      return {products: pages[term] ?? [], pageCount: 1};
    },
  };
  const r = await stageIndexMarkets({adapter, keywords: ['seed-a', 'seed-b'], needMarkets: 5, maxKeywords: 2, seed: 0});
  assert.equal(seen.length, 2, '每个种子词只查 1 页');
  assert.deepEqual(
    r.list.map((x) => x.rec.id),
    ['n1', 'n2', 'n3'],
    '按命中堆数降序：n1 三条 > n2/n3 各一条',
  );
  assert.equal(r.list[0].weight, 3);
  assert.equal(r.list[0].rec.name, 'Cat Scratchers');
  // 榜上没品的类目不会出现：入参里根本没有它们
  assert.ok(!r.list.some((x) => x.rec.id === 'n9'));
  // 一个词都没捞到时，如实返回 0，不拿别的通道补
  const empty = await stageIndexMarkets({
    adapter: {listBoard: async () => ({products: []})},
    keywords: ['none'],
    needMarkets: 5,
  });
  assert.equal(empty.total, 0);
});

test('探路：只跑发现层，返回类目数与行业分布，不扫类目（2026-12-03）', async () => {
  const {probeDiscovery} = await import('../programs/select/flow.mjs');
  const row = (sales, nodeId, name, top) => ({
    salesMonthly: sales,
    id: 'A' + nodeId,
    taxonomy: {subCategory: {nodeId, name}, category: {name: top}},
    raw: {sub_category: [[name, String(nodeId), 1, '20260101']]},
  });
  const pages = {
    w1: [row(120, 'n1', 'Cat Scratchers', 'Pet Supplies'), row(110, 'n1', 'Cat Scratchers', 'Pet Supplies')],
    w2: [row(100, 'n2', 'Desk Pads', 'Office Products')],
  };
  const adapter = {listBoard: async ({term}) => ({products: pages[term] ?? []})};
  const r = await probeDiscovery({adapter, keywords: ['w1', 'w2'], needMarkets: 10, maxKeywords: 2, seed: 0});
  assert.equal(r.categories, 2);
  assert.equal(r.industries['Pet Supplies'], 1);
  assert.equal(r.industries['Office Products'], 1);
  assert.ok(Array.isArray(r.sample) && r.sample.length === 2);
});

test('发现层门禁接线：stageMarkets 开 applyDiscoveryGates 时排除词/中国卖家/均价线都真的生效', async () => {
  const {stageMarkets} = await import('../programs/select/flow/market-discovery.mjs');
  const bad = {
    id: 'bad-1',
    name: 'Tray Organizers',
    demand: {avgPrice: 500, monthlySalesVolume: 20000},
    competition: {
      chinaSellerShare: 95,
      amazonOwnedShare: 1,
      top3BrandShare: 20,
      avgReviewCount: 100,
      newProduct3mShare: 20,
    },
    platformPeakSeason: '均衡',
  };
  const adapter = {platform: 'fake', site: 'XX', caps: {}, findMarkets: async () => [bad]};
  const res = await stageMarkets({
    adapter,
    directions: ['tray'],
    needMarkets: 1,
    applyDiscoveryGates: true,
    excludeWords: ['tray'],
    strictChinaSeller: true,
    marketNarrow: {...NARROW.market, priceMin: 18, priceMax: 55},
    productNarrow: {...NARROW.product, priceMin: 18, priceMax: 55},
    allowRegulated: true,
    today: new Date('2026-12-03T00:00:00Z'),
    log: null,
  });
  assert.equal(res.total, 0);
  assert.equal(res.list.length, 0);
  assert.equal(res.skipped.length, 1);
  const reasons = res.skipped[0].reasons.join('；');
  assert.match(reasons, /按方向排除（tray）/);
  assert.match(reasons, /中国卖家 95% 超过 90%/);
  assert.match(reasons, /类目均价 500/);
});
