// temu-monthly-sentinel.test.mjs — Temu 月销哨兵（2026-12-08 接口行为变化）：全程离线，零 Sorftime 调用。
// 留痕事实（demo_raw.jsonl）：12-08 畅销榜商品行 monthly_sale_count 全部回 0、同一行 cumulative_sale_count 有数
// （12-01 之前有数；类目级月销不受影响）；单品详情 temu_product_request 的月销另有数。
// 钉住的行为：映射层把哨兵 0 读成 null（不当真 0）、真 0 保留；流程把"月销没采到"留在待核、
// 查详情补月销后重判月销线；报告与判定里不出现"整榜月销低于下限"这种把没采到当 0 的错话。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv, fakeMcp, fixture} from './_offline.mjs';

const tmp = offlineEnv();

const TOOLS = {
  temu_category_request: (args) =>
    String(args.node_id) === '1723'
      ? fixture('temu.category_request.1723.zero-monthly')
      : fixture('temu.category_request.1252'),
  temu_product_request: () => fixture('temu.product_request.606597539559600'),
};
const calls = fakeMcp((tool, args) => {
  const fn = TOOLS[tool];
  return fn ? fn(args) : undefined;
});
const {startRun} = await import('../platforms/core/budget.mjs');
const {DATA_CALIBER_AS_OF, SENTINELS, dataCaliberAudit, normalizeSentinel, temuProductMonthlySales} =
  await import('../knowledge/data-caliber.mjs');
const {fromCategoryRequest, fromProductRequest} = await import('../platforms/temu/catalog.mjs');
const {fromProductSearchItem} = await import('../platforms/temu/product.mjs');
const {toRow, NARROW, viabilityOf, applyProductDetails, detailCanFix, detailUnfixable} =
  await import('../programs/select/rules.mjs');
const {createSelectAdapter} = await import('../programs/select/adapters/index.mjs');

const DAY = '2026-12-08';
const cacheRoot = () => mkdtempSync(join(tmp, 'cache-'));

// ---------- 1. 哨兵规则本体（knowledge/data-caliber.mjs） ----------

test('条件哨兵：月销 0 且累计有数 = 没采到（null）；累计也是 0 的真 0 保留', () => {
  // 12-08 留痕里的真实形状：月销 0、累计 74000 / 111000
  assert.equal(temuProductMonthlySales(0, 74000), null);
  assert.equal(temuProductMonthlySales(0, 111000), null);
  // 字符串数字照常判（回包里字段偶有字符串形态）
  assert.equal(temuProductMonthlySales('0', '111000'), null);
  // 真一件没卖：月销 0、累计也 0 → 保留 0
  assert.equal(temuProductMonthlySales(0, 0), 0);
  // 累计没数（条件判不了）→ 保守保留 0（与旧行为一致，不新造行为）
  assert.equal(temuProductMonthlySales(0, null), 0);
  assert.equal(temuProductMonthlySales(0, undefined), 0);
  // 有数的月销原样通过
  assert.equal(temuProductMonthlySales(52883, 751000), 52883);
  assert.equal(temuProductMonthlySales(900, 4200), 900);
  // 月销本身没数就是没数，不当 0
  assert.equal(temuProductMonthlySales(null, 74000), null);
});

test('哨兵表登记：temu.monthly_sale_count 是带条件的哨兵，normalizeSentinel 对它不做无条件替换', () => {
  const rule = SENTINELS.find((s) => s.platform === 'temu' && s.field === 'monthly_sale_count');
  assert.ok(rule, '表里要有 temu.monthly_sale_count 这条');
  assert.ok(rule.when, '要写清条件（看同一行累计销量）');
  assert.equal(rule.via, 'temuProductMonthlySales', '要指到执行函数');
  // 只看一个值判不了条件：normalizeSentinel 不能把它当普通哨兵替换（否则累计为 0 的真 0 也被抹掉）
  const r = normalizeSentinel('temu', 'monthly_sale_count', 0);
  assert.equal(r.value, 0);
  assert.equal(r.wasSentinel, false);
  // 无条件哨兵照旧工作（别把新逻辑写坏老的）
  const star = normalizeSentinel('temu', 'star', 0);
  assert.equal(star.value, null);
  assert.equal(star.wasSentinel, true);
});

test('口径自检：条件哨兵的 when/via 都认得，AS_OF 更新到 2026-12-08', () => {
  const a = dataCaliberAudit();
  assert.ok(a.ok, (a.problems ?? []).join('；'));
  assert.equal(DATA_CALIBER_AS_OF, '2026-12-08');
  assert.ok(
    SENTINELS.some((s) => s.when),
    '表里至少有一条带条件的哨兵',
  );
});

// ---------- 2. 映射层（platforms/temu） ----------

test('映射层：12-08 的畅销榜回包（月销全 0、累计有数）整榜读成 null，累计照常有数', () => {
  const rec = fromCategoryRequest(fixture('temu.category_request.1723.zero-monthly'), {nodeId: '1723', site: 'US'});
  assert.equal(rec.count, 20);
  assert.equal(rec.isLeafCategory, true);
  for (const p of rec.products) {
    assert.equal(p.salesMonthly, null, `品 ${p.id} 的月销是哨兵，要读成"没采到"`);
    assert.ok(Number(p.salesCumulative) > 0, `品 ${p.id} 的累计销量照常有数`);
  }
});

test('映射层：12-01 的畅销榜回包（月销有数）照常读出数字', () => {
  const rec = fromCategoryRequest(fixture('temu.category_request.1252'), {nodeId: '1252', site: 'US'});
  assert.equal(rec.count, 20);
  const monthlies = rec.products.map((p) => p.salesMonthly);
  assert.ok(
    monthlies.every((v) => Number.isFinite(v) && v > 0),
    `12-01 月销全有数，拿到 ${monthlies.slice(0, 3).join(',')}`,
  );
});

test('映射层：月销 0 且累计也是 0 的行保留真 0（真一件没卖不是没采到）', () => {
  const row = JSON.parse(JSON.stringify(fixture('temu.category_request.1252').data.products[0]));
  row.monthly_sale_count = 0;
  row.cumulative_sale_count = 0;
  const p = fromProductSearchItem(row, {site: 'US'});
  assert.equal(p.salesMonthly, 0);
  // salesCumulative 由 catalog 层的调用方（fromCategoryRequest / fromProductRequest）补，这里不带
  assert.equal(p.salesCumulative, null);
});

test('映射层：单品详情（temu_product_request）的月销照常读出——流程拿它补月销', () => {
  const rec = fromProductRequest(fixture('temu.product_request.606597539559600'), {site: 'US'});
  assert.equal(rec.salesMonthly, 34700);
  assert.equal(rec.salesCumulative, 48000);
  assert.equal(rec.signals.cumulativeSales, 48000);
});

test('行层：哨兵行过 toRow 之后月销还是 null，不回落到原始字段的 0', () => {
  const rec = fromCategoryRequest(fixture('temu.category_request.1723.zero-monthly'), {nodeId: '1723', site: 'US'});
  const row = toRow(rec.products[0], 1, new Date('2026-12-08T00:00:00Z'));
  assert.equal(row.salesMonthly, null, 'toRow 的 ?? 不能让哨兵 null 回落到 raw 的 monthly_sale_count=0');
  assert.equal(row.product.salesCumulative, rec.products[0].salesCumulative);
});

// ---------- 3. 适配器层（programs/select/adapters/temu.mjs） ----------

test('适配器：畅销榜走真链路（假 MCP + 12-08 夹具）整榜月销为 null；详情带回月销', async () => {
  startRun({label: 'temu-monthly-sentinel', maxCalls: 30});
  const a = await createSelectAdapter('temu', {site: 'US', cacheRoot: cacheRoot(), day: DAY});
  const board = await a.listBestSellers({nodeId: '1723', page: 1});
  assert.equal(board.products.length, 20);
  assert.ok(
    board.products.every((p) => p.salesMonthly === null),
    '整榜月销都是哨兵',
  );
  assert.ok(board.products.every((p) => Number(p.salesCumulative) > 0));
  const detail = await a.getDetail('606597539559600');
  assert.equal(detail.salesMonthly, 34700, '详情的月销要带给流程补数');
});

test('适配器：修哨兵之前落的缓存（月销存成了真 0）读出来也归一成 null，不再花调用', async () => {
  startRun({label: 'temu-monthly-sentinel-stale', maxCalls: 30});
  const root = cacheRoot();
  const {writeCache} = await import('../platforms/core/response-cache.mjs');
  // 造一份旧映射的缓存：哨兵行被存成了 salesMonthly: 0（2026-12-08 修哨兵之前 boards/ 里的形状）
  const old = fromCategoryRequest(fixture('temu.category_request.1723.zero-monthly'), {nodeId: '1723', site: 'US'});
  const staleProducts = old.products.map((p) => ({...p, salesMonthly: 0}));
  writeCache(join(root, 'temu', 'US', 'boards', DAY, '1723', 'sales-p1.json'), {...old, products: staleProducts});
  const before = calls.filter((c) => c.tool === 'temu_category_request').length;
  const a = await createSelectAdapter('temu', {site: 'US', cacheRoot: root, day: DAY});
  const board = await a.listBestSellers({nodeId: '1723', page: 1});
  assert.equal(calls.filter((c) => c.tool === 'temu_category_request').length, before, '命中缓存，不许再发调用');
  assert.ok(
    board.products.every((p) => p.salesMonthly === null),
    '旧缓存里的哨兵 0 要在读出时归一回 null',
  );
});

// ---------- 4. 判定层（programs/select/rules.mjs） ----------

test('判定层：月销没采到的行判待核（不是"月销低于下限"）；真 0 照旧踩硬线', () => {
  const missing = viabilityOf(
    toRow({id: 'X1', title: 'Storage Box', price: 19.99, salesMonthly: null, reviewCount: 120, star: 4.5}, 1),
    {
      narrow: NARROW.product,
      requireAdShare: false,
    },
  );
  assert.equal(missing.verdict, '待核');
  assert.ok((missing.pending ?? []).some((p) => p.includes('月销没采到')));
  assert.deepEqual(
    (missing.hard ?? []).filter((h) => h.includes('月销')),
    [],
    '月销线不能拿哨兵判硬线',
  );

  const realZero = viabilityOf(
    toRow({id: 'X2', title: 'Storage Box', price: 19.99, salesMonthly: 0, reviewCount: 120, star: 4.5}, 1),
    {
      narrow: NARROW.product,
      requireAdShare: false,
    },
  );
  assert.equal(realZero.verdict, '不做');
  assert.ok(
    (realZero.hard ?? []).some((h) => h.includes('月销 0 低于 100')),
    '真 0（累计也没卖）照旧按月销线判',
  );
});

test('判定层：详情合并把月销补到缺月销的行上，已有的真值不被覆盖', () => {
  const rows = [
    toRow({id: 'D1', title: 'A', price: 20, salesMonthly: null, reviewCount: 10, star: 4.5}, 1),
    toRow({id: 'D2', title: 'B', price: 20, salesMonthly: 50, reviewCount: 10, star: 4.5}, 1),
    toRow({id: 'D3', title: 'C', price: 20, salesMonthly: null, reviewCount: 10, star: 4.5}, 1),
  ];
  const details = new Map([
    ['D1', {id: 'D1', fulfillmentFee: null, salesMonthly: 900}],
    ['D2', {id: 'D2', fulfillmentFee: null, salesMonthly: 900}],
    ['D3', {id: 'D3', fulfillmentFee: null, salesMonthly: null}],
  ]);
  const [d1, d2, d3] = applyProductDetails(rows, details);
  assert.equal(d1.salesMonthly, 900, '缺月销的行用详情带回的数');
  assert.equal(d2.salesMonthly, 50, '行上已有真值的不覆盖');
  assert.equal(d3.salesMonthly, null, '详情也没带回的照旧没采到');
  assert.equal(d1.detailLookedUp, true);
});

test('判定层："月销没采到"只有详情带得回月销的平台才算详情能救', () => {
  const item = (pending) => ({verdict: '待核', pending});
  // 默认（详情带不回月销的平台）：照旧算救不了，不花详情
  assert.equal(detailUnfixable(item(['月销没采到'])), true);
  assert.equal(detailCanFix(item(['月销没采到'])), false);
  // 开了 salesRefill（caps.detailSalesMonthly）：算能救，会进详情候选
  assert.equal(detailUnfixable(item(['月销没采到']), {salesRefill: true}), false);
  assert.equal(detailCanFix(item(['月销没采到']), {salesRefill: true}), true);
  // 混着详情救不了的原因：照样救不了，详情别打在它身上
  assert.equal(detailUnfixable(item(['月销没采到', '专车专用件（「for Tesla」）']), {salesRefill: true}), true);
  // 别的行为不受影响：重量没采到照旧算能救
  assert.equal(detailUnfixable(item(['重量没采到，判不了轻小件/重大件'])), false);
});

// ---------- 5. 流程层（假适配器走整条 runFlow） ----------

const NOW = new Date('2026-12-08T00:00:00Z');
const P = (id, over = {}) => ({
  id,
  title: `${id} storage box`,
  price: 19.99,
  salesMonthly: 500,
  reviewCount: 120,
  star: 4.5,
  onlineDate: '2026-03-01',
  ...over,
});
const marketRecord = (id, name) => ({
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
});

function fakeAdapter({rows, caps = {}, detail = null} = {}) {
  return {
    calls: [],
    platform: 'fake',
    site: 'XX',
    currency: 'USD',
    cacheRoot: join(tmp, 'cache'),
    day: '2026-12-08',
    pageSize: 20,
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
      this.calls.push(['findMarkets', word]);
      return word === 'desk organizer' ? [{id: '1', name: 'Desk Organizers', direction: word}] : [];
    },
    async getMarket(rec) {
      this.calls.push(['getMarket', String(rec.id)]);
      return marketRecord(rec.id, 'Desk Organizers');
    },
    async listBestSellers({nodeId, page}) {
      this.calls.push(['listBestSellers', String(nodeId), page]);
      if (page > 1) return {products: [], pageCount: 1};
      return {
        products: rows.map((p) => ({...p, subCategories: [{name: 'Desk Organizers', nodeId: String(nodeId)}]})),
        pageCount: 1,
      };
    },
    async getDetail(id) {
      this.calls.push(['getDetail', String(id)]);
      const facts = {
        id: String(id),
        platformFulfilled: null,
        fulfillmentFee: null,
        weightKg: null,
        dimsCm: null,
        sellerCountry: null,
        sellerName: null,
      };
      return detail ? {...facts, ...detail(id)} : facts;
    },
  };
}

const settings = (over = {}) => ({
  preset: 'test',
  platform: 'fake',
  site: 'XX',
  directions: ['desk organizer'],
  markets: 2,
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
  deep: 0,
  qty: 150,
  maxOffers: 2,
  hts: null,
  origin: 'CN',
  seed: 'sentinel-test',
  directionsPerRun: null,
  directionsFrom: null,
  ledgerFile: null,
  historyFile: null,
  product: {...NARROW.product},
  market: {...NARROW.market},
  detailLookup: null,
  ...over,
});
const outDir = () => mkdtempSync(join(tmp, 'out-'));
const runFlowCase = async (adapter, over = {}) => {
  const {runFlow} = await import('../programs/select/flow.mjs');
  startRun({label: 'temu-monthly-sentinel-flow', maxCalls: 30});
  return runFlow(outDir(), {now: NOW, useLocal: false, settings: settings(over), adapter});
};

test('流程：整榜月销是哨兵 → 行进待核、查详情带回月销 → 重判月销线出可做；报告贴数据哨兵提醒', async () => {
  // 一行哨兵月销（累计有数），详情带回月销 900（900 ≥ 月销线 100，售价 19.99 在带内）
  const adapter = fakeAdapter({
    rows: [P('PS1', {salesMonthly: null, salesCumulative: 74000})],
    caps: {detailSalesMonthly: true},
    detail: () => ({salesMonthly: 900}),
  });
  const r = await runFlowCase(adapter);
  assert.ok(
    adapter.calls.some((c) => c[0] === 'getDetail' && c[1] === 'PS1'),
    '缺月销的行要查详情补月销',
  );
  const m1 = r.passed.find((x) => x.name === 'Desk Organizers');
  const ps1 = m1.products.find((x) => x.id === 'PS1');
  assert.ok(ps1, '哨兵行不许被悄悄摘掉');
  assert.equal(ps1.verdict, '可做', JSON.stringify({hard: ps1.hard, pending: ps1.pending}));
  assert.deepEqual(
    (ps1.hard ?? []).filter((h) => h.includes('月销')),
    [],
    '补到月销后月销线要重新判，不许留"低于下限"',
  );
  assert.equal(ps1.salesMonthly, 900);
  // 报告口径段：数据哨兵提醒要出现，把"没采到"和"低于下限"分开
  const line = (r.limitations ?? []).find((x) => x.includes('数据哨兵'));
  assert.ok(line, '本轮有哨兵行，局限段必须贴提醒');
  assert.ok(line.includes('没采到') && line.includes('月销线判不了'), line);
  // 补到几行要数对（2026-12-08 Temu 真跑补回 2 行，报告却写"没有补到月销的"）：数的是候选行上"查过详情 + 月销有了"
  assert.ok(line.includes('（1 行补到了月销）'), line);
  assert.ok(!line.includes('没有补到月销'), line);
  // 全场不许出现把哨兵当 0 的错话
  for (const p of m1.products) assert.ok(!(p.hard ?? []).some((h) => h.includes('月销 0 低于')));
});

test('流程：详情也带不回月销 → 照实留"月销没采到"待核，不出可做，也不判"不做"', async () => {
  const adapter = fakeAdapter({
    rows: [P('PS2', {salesMonthly: null, salesCumulative: 111000})],
    caps: {detailSalesMonthly: true},
    // 详情回来月销还是哨兵（null）：行留在待核
    detail: () => ({salesMonthly: null}),
  });
  const r = await runFlowCase(adapter);
  const ps2 = r.passed.find((x) => x.name === 'Desk Organizers').products.find((x) => x.id === 'PS2');
  assert.ok(ps2, '行不许被摘掉');
  assert.equal(ps2.verdict, '待核');
  assert.ok((ps2.pending ?? []).some((p) => p.includes('月销没采到')));
  assert.deepEqual(ps2.hard ?? [], [], '没采到不许进硬线');
  assert.ok(
    (r.limitations ?? []).some((x) => x.includes('数据哨兵') && x.includes('没有补到月销')),
    '补不到月销也要在局限段说清',
  );
});

test('流程：真 0（累计也没卖）保留 0，照旧按月销线判"不做"；没有哨兵行就不贴哨兵提醒', async () => {
  const adapter = fakeAdapter({rows: [P('PZ1', {salesMonthly: 0, salesCumulative: 0})]});
  const r = await runFlowCase(adapter);
  const pz1 = r.passed.find((x) => x.name === 'Desk Organizers').products.find((x) => x.id === 'PZ1');
  assert.equal(pz1.verdict, '不做');
  assert.ok((pz1.hard ?? []).some((h) => h.includes('月销 0 低于 100')));
  assert.ok(!(r.limitations ?? []).some((x) => x.includes('数据哨兵')), '累计也是 0 的不是哨兵，不贴提醒');
});

test('流程：详情带不回月销的平台（cap 关着）照旧摘掉缺月销的行，不花详情调用', async () => {
  const adapter = fakeAdapter({rows: [P('PS3', {salesMonthly: null, salesCumulative: 74000})]});
  const r = await runFlowCase(adapter);
  assert.ok(!adapter.calls.some((c) => c[0] === 'getDetail'), '详情补不了月销的平台不许花详情');
  const m1 = r.passed.find((x) => x.name === 'Desk Organizers');
  assert.ok(!m1.products.some((x) => x.id === 'PS3'), '缺月销的行照旧摘掉（老行为不变）');
  for (const p of m1.products) assert.ok(!(p.hard ?? []).some((h) => h.includes('月销 0 低于')));
});
