// tests/null-not-zero.test.mjs — "没给"不是 0：退货率上限、要几个、首批上限（不花积分）
//
// 2026-12-02 第一次真跑踩到的：入口把"卖家没设退货率上限"传成 null，流程里 Number(null) 是 0，
// 于是 5 个类目全被"退货率超过设定上限 0%"踢掉——压蒜器退货率 2.1% 也算高。
// 同一个毛病还有两处：没说要几个品 → 当成要 0 个 → 0 个品也写"满足"；首批上限 null → $0。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

const tmp = offlineEnv();
globalThis.fetch = async () => {
  throw new Error('null-not-zero 测试不许发真实请求');
};
const {startRun} = await import('../platforms/core/budget.mjs');
const {runFlow, buildAnswer} = await import('../programs/select/flow.mjs');
const {NARROW, givenNumber} = await import('../programs/select/rules.mjs');
const {admissionOf, ADMISSION} = await import('../programs/select/admission.mjs');

const NOW = new Date('2026-12-02T00:00:00Z');
const P = (id, over = {}) => ({
  id,
  title: `${id} title`,
  price: 19.99,
  salesMonthly: 500,
  reviewCount: 120,
  star: 4.5,
  onlineDate: '2026-03-01',
  ...over,
});

test('givenNumber：没给就是 null，给了才是数（0 也算给了）', () => {
  for (const v of [null, undefined, '', '   ', 'abc', NaN, Infinity, {}, [], true, false])
    assert.equal(givenNumber(v), null, String(v));
  assert.equal(givenNumber(0), 0);
  assert.equal(givenNumber('12'), 12);
  assert.equal(givenNumber(3.5), 3.5);
});

test('要几个：没说就是没说，0 个品不能写"满足"', () => {
  for (const want of [undefined, null, '']) {
    const a = buildAnswer({picklist: [], settings: {deep: 0, want}, candidates: [], allMarkets: []});
    assert.equal(a.asked.count, null, `want=${String(want)}`);
    assert.equal(a.satisfied, null, '没给数量 → 无法核对');
    assert.equal(a.shortfall, null, '没要数量就没有缺口');
  }
  const asked = buildAnswer({picklist: [], settings: {deep: 0, want: 10}, candidates: [], allMarkets: []});
  assert.equal(asked.satisfied, false);
  assert.equal(asked.shortfall.need, 10);
  assert.equal(asked.shortfall.gap, 10);
});

test('首批上限：null 是"没给"，用默认线，不是 $0', () => {
  const p = {price: 19.99, capitalUsd: 400};
  assert.equal(
    admissionOf(p, {capitalCapUsd: null}).fails.some((f) => f.code === 'capital'),
    false,
    `$400 没超过默认线 $${ADMISSION.capitalCapUsd}`,
  );
  assert.equal(
    admissionOf(p, {capitalCapUsd: undefined}).fails.some((f) => f.code === 'capital'),
    false,
  );
  assert.equal(
    admissionOf(p, {capitalCapUsd: 300}).fails.some((f) => f.code === 'capital'),
    true,
    '显式给了 $300 就按 $300 卡',
  );
});

/** 一个类目的假适配器：退货率可设，其余和真实回包同形 */
function fakeAdapter({returnRate, rows}) {
  const id = '9001';
  const rec = {
    platform: 'fake',
    kind: 'category',
    id,
    name: 'Garlic Presses',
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
    quality: {returnRate},
    economics: {},
    growth: {},
    keywords: null,
    raw: null,
    provenance: null,
    notes: null,
  };
  return {
    calls: [],
    platform: 'fake',
    site: 'XX',
    currency: 'USD',
    cacheRoot: join(tmp, 'cache'),
    day: '2026-12-02',
    pageSize: 20,
    labels: {id: 'ID', product: 'P', fulfillment: 'F', currency: '$'},
    boardNote: '',
    rankNote: '',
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
    },
    async findMarkets({word}) {
      this.calls.push(['findMarkets', word]);
      return word === 'garlic press' ? [{...rec, direction: word}] : [];
    },
    async getMarket() {
      return rec;
    },
    async listBestSellers({page}) {
      return page > 1
        ? {products: [], pageCount: 1}
        : {products: rows.map((p) => ({...p, subCategories: [{name: rec.name, nodeId: id}]})), pageCount: 1};
    },
    async getDetail(pid) {
      return {
        id: String(pid),
        platformFulfilled: true,
        fulfillmentFee: 5,
        weightKg: 0.4,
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
  };
}

const settings = (over = {}) => ({
  preset: 'test',
  platform: 'fake',
  site: 'XX',
  directions: ['garlic press'],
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
  deep: 0,
  qty: 150,
  maxOffers: 2,
  hts: null,
  origin: 'CN',
  seed: 'null-zero',
  directionsPerRun: null,
  directionsFrom: null,
  ledgerFile: null,
  historyFile: null,
  product: {...NARROW.product},
  market: {...NARROW.market},
  detailLookup: null,
  // 真实入口 select.mjs 给的就是这个值：卖家没设 → null
  maxReturnRate: null,
  ...over,
});
const run = (adapter, over = {}) => {
  startRun({label: 'null-not-zero-test', maxCalls: 20});
  return runFlow(mkdtempSync(join(tmp, 'out-')), {now: NOW, useLocal: false, settings: settings(over), adapter});
};
const rows = () => [P('B0AAA'), P('B0BBB'), P('B0CCC')];

test('流程级：卖家没设退货率上限（null）→ 按画像的线判，不是按 0% 全灭', async () => {
  const r = await run(fakeAdapter({returnRate: 2.1, rows: rows()}));
  const m = r.markets[0];
  assert.notEqual(m.status, '排除：退货率高', `退货率 2.1% 被踢了：${m.status}`);
  assert.equal(r.answer.asked.count, null);
  assert.equal(r.answer.satisfied, null);
});

test('流程级：卖家显式设了上限就按他的线；新手画像下超过 10% 才不进', async () => {
  const tight = await run(fakeAdapter({returnRate: 2.1, rows: rows()}), {maxReturnRate: 1});
  assert.equal(tight.markets[0].status, '排除：退货率高', '显式 --return-rate-max=1：2.1% 超了');

  const high = await run(fakeAdapter({returnRate: 12, rows: rows()}));
  assert.equal(high.markets[0].status, '排除：退货率高', '新手默认：12% 超过 10%');

  const loose = await run(fakeAdapter({returnRate: 12, rows: rows()}), {maxReturnRate: 20});
  assert.notEqual(loose.markets[0].status, '排除：退货率高', '卖家自己说能扛 20%，就不按新手的 10% 卡');
});
