// select-efficiency-and-accuracy.test.mjs — 2026-12-03 全链路体检 8 项改造的离线回归测试
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv} from './_offline.mjs';

const tmp = offlineEnv();
const {productVetoReasons, vehicleFitCue} = await import('../programs/select/product-rules.mjs');
const {viabilityOf, orderViable, toRow} = await import('../programs/select/rules.mjs');
const {runFlow} = await import('../programs/select/flow.mjs');
const {loadCatalog, toArgv} = await import('../programs/catalog.mjs');
const {join} = await import('node:path');
const {mkdirSync} = await import('node:fs');

test('误杀修复：年份区间/通用放手机放电脑桌板/种子盒/刻字膜挂架/颜料架不再被误杀，巨型重货推车大柜照拦', () => {
  // 1) 年份区间 2025-2027 / 2021-2024 不再触发品牌型号品（真正的 404-54667 仍拦截）
  assert.deepEqual(
    productVetoReasons('Foronetry Door Side Storage for 2025-2027 Tesla Model Y Juniper Accessories'),
    [],
  );
  assert.ok(productVetoReasons('La Crosse Atomic Wall Clock (404-54667)').includes('品牌型号品'));

  // 2) 通用放手机/放电脑的收纳槽与车载桌板不再当电子配件杀（iPhone 手机壳/滤芯仍拦截）
  assert.deepEqual(
    productVetoReasons('Car Seat Gap Filler Organizer 2Pack, No Drop Seat Guard with Storage Slot for Phone, Keys'),
    [],
  );
  assert.deepEqual(
    productVetoReasons('Car Tray and Cup Holders, 360° Rotating Car Desk for Laptop, Steering Wheel Tray'),
    [],
  );
  assert.ok(productVetoReasons('Magnetic Case for iPhone 16 Pro Max').includes('型号适配电子配件'));

  // 3) 装种子/贴纸卷/颜料瓶的收纳盒与挂架豁免（真种子、黑胶唱片、真油漆仍拦截）
  assert.deepEqual(
    productVetoReasons('Seed Storage Organizer Box 60 Slots, Bamboo Seed Box with Lid and 20 Envelopes'),
    [],
  );
  assert.ok(productVetoReasons('Heirloom Vegetable Seeds Variety Pack 5000 Seeds').includes('活体种子'));

  assert.deepEqual(productVetoReasons('Vinyl Roll Holder, Craft Vinyl Hanging Organizer, Wooden Dowels'), []);
  assert.ok(productVetoReasons('Classic Rock Vinyl Record LP Limited Edition').includes('音像出版物/IP周边'));

  assert.deepEqual(
    productVetoReasons('96 Holes Rotating Paint Organizer, 360° Acrylic Paint Holder for 2 oz Bottles'),
    [],
  );
  assert.ok(productVetoReasons('Acrylic Paint Set 24 Colors Non Toxic').includes('刃具喷雾化学品'));

  // 4) 巨型重货推车 / 超大容积折叠柜直接拦截，不浪费 product_detail 配额
  assert.ok(
    productVetoReasons('HIDODO Yarn Storage Organizer Cart with Drawers, Rolling Craft Cart with Wheels').includes(
      '超大重货柜车',
    ),
  );
  assert.ok(
    productVetoReasons(
      'BROVIEW 1200 Qt Extra Large Stackable Storage Bin with 4 Lid, Foldable Storage Cabinet',
    ).includes('超大重货柜车'),
  );
});

test('0 积分单品年销脉冲防线：上架 ≥10 个月且本月销量 ≥ 全年均值 3.5 倍直接降待核', () => {
  const row = toRow(
    {
      id: 'B0PULSE1',
      title: 'Simple Wooden Storage Tray Organizer',
      price: 29.99,
      salesMonthly: 193,
      salesYearly: 420, // 全年均值 35 件/月 → 5.5 倍脉冲
      reviewCount: 40,
      star: 4.7,
      onlineDate: '2025-07-02',
    },
    1,
    new Date('2026-12-03'),
  );
  assert.equal(row.salesYearly, 420);
  const v = viabilityOf(
    {...row, weightKg: 0.4, fulfillmentFee: 5.5, fulfillmentShare: 0.183},
    {adShare: 0.2, marketAvgPrice: 27, marketAvgReviews: 200, marketNewSharePct: 15},
  );
  assert.equal(v.verdict, '待核');
  assert.ok(
    v.pending.some((p) => /疑似旺季脉冲.*5\.5 倍/.test(p)),
    v.pending.join(' | '),
  );

  // 全年平稳品（月销 220、年销 2400 → 1.1 倍）不误伤
  const steady = viabilityOf(
    {...row, salesMonthly: 220, salesYearly: 2400, weightKg: 0.4, fulfillmentFee: 5.5, fulfillmentShare: 0.183},
    {adShare: 0.2, marketAvgPrice: 27, marketAvgReviews: 200, marketNewSharePct: 15},
  );
  assert.equal(steady.verdict, '可做');
});

test('天价泛大词不误伤细分品；2–3 月强动销新品放行；专车专用给出清晰提示', () => {
  // 陶艺工具包在 Storage Boxes 类目（大词 storage box $20.91/单 > 均价 $19.74）不再被泛大词硬压成待核或假倒贴
  const potteryBag = {
    id: 'B0H35KXP48',
    title: 'Pottery Tool Organizer Bag, Art Supply Studio Bag, Clay Tool Storage Caddy',
    price: 29.99,
    salesMonthly: 212,
    reviewCount: 20,
    star: 4.7,
    ageMonths: 6.2,
    weightKg: 0.76,
    fulfillmentFee: 7.03,
    fulfillmentShare: 0.234,
  };
  const vBag = viabilityOf(potteryBag, {
    adShare: 20.91 / 29.99,
    adCostPerOrder: 20.91,
    marketAvgPrice: 19.74,
    marketAvgReviews: 260,
    marketNewSharePct: 15,
    mainKeyword: 'storage box',
  });
  assert.equal(vBag.verdict, '可做', `泛大词不该压死细分好品：${vBag.pending.join(' | ')}`);
  assert.ok(vBag.notes.some((n) => /泛大词广告费偏高/.test(n)));

  // 2.3 个月强动销新品（月销 379）不再被 3 个月线硬压待核
  const hotNew = {
    id: 'B0HFD2MPLL',
    title: 'Car Cup Holder Tray, 9.8" Detachable Car Food Tray Table for Eating',
    price: 32.99,
    salesMonthly: 379,
    reviewCount: 34,
    star: 4.5,
    ageMonths: 2.3,
    weightKg: 0.57,
    fulfillmentFee: 6.64,
    fulfillmentShare: 0.201,
  };
  const vNew = viabilityOf(hotNew, {
    adShare: 0.195,
    marketAvgPrice: 25.26,
    marketAvgReviews: 200,
    marketNewSharePct: 15,
  });
  assert.equal(vNew.verdict, '可做', vNew.pending.join(' | '));
  assert.ok(vNew.notes.some((n) => /新品期强动销/.test(n)));

  // 但 1.4 个月或 2.3 个月月销 <200 的新品照旧待核
  assert.equal(viabilityOf({...hotNew, ageMonths: 1.4}, {adShare: 0.195}).verdict, '待核');
  assert.equal(viabilityOf({...hotNew, salesMonthly: 120}, {adShare: 0.195}).verdict, '待核');

  // 专车专用清晰人话提示（不再含糊写"标题像配件/替换件"）
  assert.ok(vehicleFitCue('Center Console Organizer Set for Tesla Model Y Juniper'));
  const vTesla = viabilityOf(
    {...hotNew, ageMonths: 8, title: 'Center Console Organizer Set for Tesla Model Y Juniper & 3 Highland'},
    {adShare: 0.184, marketAvgPrice: 25.26},
  );
  assert.equal(vTesla.verdict, '待核');
  assert.ok(vTesla.pending.some((p) => /专车专用件/.test(p)));
  assert.ok(!vTesla.pending.some((p) => /标题像配件\/替换件/.test(p)));
});

test('orderViable：同待核档内待核项越少排越前，确保 product_detail 优先查最干净的苗子', () => {
  const dirty = {verdict: '待核', pending: ['重量没采到', '配件', '高溢价'], score: 95, row: {rank: 1}};
  const clean = {verdict: '待核', pending: ['重量没采到'], score: 65, row: {rank: 10}};
  const sorted = [dirty, clean].sort(orderViable);
  assert.equal(sorted[0], clean, '只差 1 项重量的干净品必须排在差 3 项的脏品前面去查详情');
});

test('入口默认与全流程节流：run.mjs 1 走 selection-low-barrier；初筛跳过季节类目、不烧 AsinSalesVolume/sellerProfile、蓝海直筛回绕第 1 页', async () => {
  const doc = loadCatalog();
  const s1 = toArgv(doc, '1', {});
  assert.equal(s1.argv[0], '--preset=selection-low-barrier');
  assert.equal(toArgv(doc, '80', {}).argv[0], '--preset=selection-hidden-profit-index');

  const calls = {
    broadPages: [],
    trend: [],
    keywords: [],
    sales: [],
    details: [],
    salesHistory: [],
    sellerProfile: [],
    kwDetail: [],
  };
  const yarnTrendPoints = [
    ['2025-12', 114603],
    ['2026-01', 46070],
    ['2026-02', 42960],
    ['2026-03', 31192],
    ['2026-04', 25375],
    ['2026-05', 28427],
    ['2026-06', 24497],
    ['2026-07', 24117],
    ['2026-08', 22871],
    ['2026-09', 21544],
    ['2026-10', 23881],
    ['2026-11', 54495],
  ].map(([period, value]) => ({period, value}));
  const steadyTrendPoints = [
    ['2025-12', 24000],
    ['2026-01', 21000],
    ['2026-02', 20500],
    ['2026-03', 22000],
    ['2026-04', 21500],
    ['2026-05', 23000],
    ['2026-06', 22500],
    ['2026-07', 23500],
    ['2026-08', 22000],
    ['2026-09', 24500],
    ['2026-10', 25000],
    ['2026-11', 25500],
  ].map(([period, value]) => ({period, value}));

  const fakeAdapter = {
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
      salesHistory: true,
      chinaSeller: true,
      ownedShare: true,
      seasonFlag: true,
      subCategoryRank: true,
    },
    async discoverMarkets({page}) {
      calls.broadPages.push(page);
      if (page === 1) {
        return [
          {
            id: '1001',
            name: 'Yarn Storage',
            demand: {monthlySales: 50000, avgPrice: 25},
            competition: {avgReviewCount: 200},
          },
          {
            id: '1002',
            name: 'Desk Organizers',
            demand: {monthlySales: 60000, avgPrice: 26},
            competition: {avgReviewCount: 180},
          },
        ];
      }
      return [];
    },
    async findMarkets() {
      return [];
    },
    async getMarket(rec) {
      return {
        ...rec,
        demand: {monthlySales: 60000, avgPrice: 26},
        competition: {
          avgReviewCount: 180,
          top3BrandShare: 25,
          top3ProductShare: 20,
          amazonOwnedShare: 2,
          chinaSellerShare: 40,
          newProduct3mShare: 18,
        },
        quality: {returnRate: 3.5},
      };
    },
    async getCategoryTrend(nodeId) {
      calls.trend.push(nodeId);
      return nodeId === '1001' ? {points: yarnTrendPoints} : {points: steadyTrendPoints};
    },
    async listKeywords(nodeId) {
      calls.keywords.push(nodeId);
      return [{keyword: 'desk organizer', searchVolume: 20000, cpc: 0.6, purchaseCvr: 12}];
    },
    async keywordDetail(kw) {
      calls.kwDetail.push(kw);
      return {name: kw, keywords: {cpc: 0.6, purchaseCvr: 12}};
    },
    async listBestSellers({nodeId, page}) {
      calls.sales.push(`${nodeId}:p${page}`);
      if (page > 1) return {products: [], pageCount: 1};
      return {
        pageCount: 1,
        products: Array.from({length: 10}, (_, i) => ({
          id: `B0DESK000${i}`,
          title: `Bamboo Desk Organizer Tray Style ${i}`,
          price: 25.99,
          salesMonthly: 220 + i * 10,
          salesYearly: 2500,
          reviewCount: 30 + i,
          star: 4.6,
          onlineDate: '2026-04-01',
          subCategories: [{name: 'Desk Organizers', nodeId: '1002', rankInSub: 120 + i}],
        })),
      };
    },
    async getDetail(id) {
      calls.details.push(id);
      return {weightKg: 0.45, fulfillmentFee: 5.1, platformFulfilled: true, sellerCountry: 'CN'};
    },
    async getSalesHistory(id) {
      calls.salesHistory.push(id);
      return {monthly: []};
    },
    async sellerProfile(id) {
      calls.sellerProfile.push(id);
      return {total: 10};
    },
  };

  const outDir = join(tmp, 'eff-acc-out');
  mkdirSync(outDir, {recursive: true});
  const rep = await runFlow(outDir, {
    adapter: fakeAdapter,
    useLocal: false,
    platformName: 'Amazon US',
    settings: {
      preset: 'selection-low-barrier',
      platform: 'amazon',
      site: 'US',
      directions: ['desk organizer'],
      usingDefaultDirections: true,
      markets: 2,
      perMarket: 6,
      source: 'sales',
      deep: 0,
      seed: '2026-12-03-wrap-check',
      historyFile: null,
      ledgerFile: null,
      product: {priceMin: 18, priceMax: 55, reviewMax: 150, fulfillmentShareMax: 0.25, weightKgMax: 1},
      market: {priceMin: 18, priceMax: 55, avgReviewMax: 300},
    },
    now: new Date('2026-12-03T00:00:00Z'),
  });

  assert.ok(calls.broadPages.includes(1), `起页非 1 且空页时应绕回第 1 页：${JSON.stringify(calls.broadPages)}`);
  assert.ok(calls.trend.includes('1001'), '应检查 Yarn Storage 走势');
  assert.ok(!calls.keywords.includes('1001'), '季节撞淡季类目 1001 必须在拉关键词与拉榜前跳过');
  assert.ok(!calls.sales.some((x) => x.startsWith('1001:')), '季节撞淡季类目 1001 不许拉商品榜');
  assert.equal(calls.salesHistory.length, 0, '初筛默认不烧 AsinSalesVolume');
  assert.equal(calls.sellerProfile.length, 0, '初筛默认不烧 sellerProfile');
  assert.equal(calls.kwDetail.length, 0, 'category_keywords 已有主词 CPC/CVR 时不重复调 keywordDetail');
  assert.equal(calls.details.length, 6, '每类目 product_detail 默认精查 6 个而非盲查 12 个');
  assert.equal(rep.summary.byVerdict.可做, 6, '6 个查完重量的全年稳态干净品全部晋级为可做');
});
