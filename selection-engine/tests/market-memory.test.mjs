// tests/market-memory.test.mjs — 类目"排除"记忆带规则指纹；方向词不够就补抽（不花积分）
//
// 2026-12-02 第三次真跑：上一轮被 bug 判成"排除"的 4 个类目被记忆压住（7 天不看），10 个方向词只剩 1 个可看，
// 29 个品里只出 1 个待核。两处改动：① 排除时记规则指纹，指纹不同就重新看；② 可用类目不够就从词池接着抽。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

const tmp = offlineEnv();
globalThis.fetch = async () => {
  throw new Error('market-memory 测试不许发真实请求');
};
const {startRun} = await import('../platforms/core/budget.mjs');
const {runFlow} = await import('../programs/select/flow.mjs');
const {NARROW, rankMarkets, mergeMarketHistory, exclusionSig} = await import('../programs/select/rules.mjs');

const DAY = '2026-12-02';
const NOW = new Date(`${DAY}T00:00:00Z`);
const mk = (id, name, over = {}) => ({rec: {id, name, ...over}, score: {total: 50}});

test('规则指纹：只跟内容有关，键的顺序不算；内容变了指纹就变', () => {
  assert.equal(exclusionSig({a: 1, b: {x: 2, y: 3}}), exclusionSig({b: {y: 3, x: 2}, a: 1}));
  assert.notEqual(exclusionSig({a: 1}), exclusionSig({a: 2}));
  assert.equal(exclusionSig({a: 1, empty: null, none: undefined, blank: ''}), exclusionSig({a: 1}), '没给的项不进指纹');
  assert.equal(exclusionSig({a: 1}).length, 12);
});

test('往轮排除：同一套规则下 7 天内不看；规则变了就重新看', () => {
  const sig = exclusionSig({rule: 'A'});
  const history = {
    1: {excludedDay: DAY, excludedSig: sig},
    2: {excludedDay: DAY, excludedSig: exclusionSig({rule: 'B'})},
    3: {excludedDay: DAY},
  };
  const list = [mk('1', '同规则排除过'), mk('2', '别的规则排除过'), mk('3', '旧记录没指纹'), mk('4', '没排除过')];
  const same = rankMarkets(list, {take: 8, history, day: DAY, ruleSig: sig}).map((x) => x.rec.id);
  assert.deepEqual(same, ['2', '3', '4'], '同规则排除过的那个跳过，其余都看');

  const other = rankMarkets(list, {take: 8, history, day: DAY, ruleSig: exclusionSig({rule: 'C'})}).map(
    (x) => x.rec.id,
  );
  assert.deepEqual(other, ['1', '2', '3', '4'], '换了规则：谁的排除都不算数');

  const legacy = rankMarkets(list, {take: 8, history, day: DAY}).map((x) => x.rec.id);
  assert.deepEqual(legacy, ['4'], '不传指纹的地方沿用老行为：7 天内一律不看');

  const later = rankMarkets(list, {take: 8, history, day: '2026-12-10', ruleSig: sig}).map((x) => x.rec.id);
  assert.equal(later.length, 4, '过了 7 天照看');
});

test('写记忆：排除时把当时的规则指纹一起记下；没排除就不动旧指纹', () => {
  const prev = {1: {name: 'X', viable: 0, picked: 3, runs: 1, excludedDay: null, excludedSig: null}};
  const sig = exclusionSig({rule: 'A'});
  const excluded = mergeMarketHistory(
    prev,
    [{nodeId: '1', name: 'X', status: '排除：退货率高', reason: '退货率 12% 超过新手/小卖家上限 10%'}],
    {day: DAY, ruleSig: sig},
  );
  assert.equal(excluded['1'].excludedDay, DAY);
  assert.equal(excluded['1'].excludedSig, sig);
  assert.equal(excluded['1'].excludedReason, '退货率 12% 超过新手/小卖家上限 10%');
  assert.equal(excluded['1'].runs, 2);

  const kept = mergeMarketHistory(excluded, [{nodeId: '1', name: 'X', status: '候选', viable: 2}], {
    day: '2026-12-03',
    ruleSig: exclusionSig({rule: 'B'}),
  });
  assert.equal(kept['1'].excludedSig, sig, '这次没排除：指纹是上次排除时的，不被覆盖');
  assert.equal(kept['1'].status, '候选');
  assert.equal(kept['1'].viable, 2);
});

/** 只认两个词的假适配器：「lamp stuff」落到带电类目（共识剔除），「garlic press」是能进的类目 */
function fakeAdapter(words) {
  const calls = [];
  return {
    calls,
    platform: 'fake',
    site: 'XX',
    currency: 'USD',
    cacheRoot: join(tmp, 'cache'),
    day: DAY,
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
      calls.push(['findMarkets', word]);
      const hit = words[word];
      if (!hit) return [];
      return [
        {
          platform: 'fake',
          kind: 'category',
          id: hit.id,
          name: hit.name,
          direction: word,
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
        },
      ];
    },
    async getMarket(rec) {
      const hit = Object.values(words).find((w) => String(w.id) === String(rec.id));
      return {
        platform: 'fake',
        kind: 'category',
        id: rec.id,
        name: hit?.name ?? rec.name,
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
      };
    },
    async listBestSellers() {
      return {
        products: [
          {
            id: 'B0X1',
            title: 'Garlic Press stainless steel',
            price: 19.99,
            salesMonthly: 500,
            reviewCount: 120,
            star: 4.5,
            onlineDate: '2026-03-01',
            subCategories: [{name: 'Garlic Presses', nodeId: '9001'}],
          },
        ],
        pageCount: 1,
      };
    },
    async getDetail(id) {
      return {
        id: String(id),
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
  seed: 'fixed',
  directionsFrom: null,
  ledgerFile: null,
  historyFile: null,
  product: {...NARROW.product},
  market: {...NARROW.market},
  detailLookup: null,
  maxReturnRate: null,
  // 首批 2 个词 + 词池里还有 2 个备用的；seed 固定，洗牌顺序可复现
  directionsPerRun: 2,
  ...over,
});
const run = (adapter, over = {}) => {
  startRun({label: 'market-memory-test', maxCalls: 30});
  const logs = [];
  return runFlow(mkdtempSync(join(tmp, 'out-')), {
    now: NOW,
    useLocal: false,
    log: (m) => logs.push(m),
    settings: settings(over),
    adapter,
  }).then((r) => ({r, logs}));
};

test('流程级：往轮被别的规则排除过的类目，这一轮照样看', async () => {
  const historyFile = join(tmp, 'history.json');
  const {writeFileSync} = await import('node:fs');
  // 上次是"旧规则"（指纹 different）判的排除，日期就是今天
  writeFileSync(
    historyFile,
    JSON.stringify({
      9001: {
        name: 'Garlic Presses',
        day: DAY,
        status: '排除：退货率高',
        viable: 0,
        picked: 0,
        runs: 1,
        excludedReason: '退货率 2.1% 超过设定上限 0%',
        excludedDay: DAY,
        excludedSig: 'oldrules0000',
      },
    }),
  );
  const {r, logs} = await run(fakeAdapter({'garlic press': {id: '9001', name: 'Garlic Presses'}}), {
    directions: ['garlic press'],
    historyFile,
  });
  assert.equal(r.markets.length, 1, `类目被旧规则的排除压住了：${logs.join(' | ')}`);
  assert.equal(r.markets[0].status, '候选');
});

test('补抽：首批方向词凑不够类目，就从词池里接着抽；够了一个都不多抽', async () => {
  const words = {
    'lamp stuff': {id: '7001', name: 'Electric Lanterns'},
    'garlic press': {id: '9001', name: 'Garlic Presses'},
  };
  const adapter = fakeAdapter(words);
  // 词池顺序固定（seed 固定）：先抽到带电的（被共识剔除），再补抽到能进的
  const {r, logs} = await run(adapter, {directions: ['lamp stuff', 'garlic press'], markets: 2});
  const drew = adapter.calls.filter((c) => c[0] === 'findMarkets').map((c) => c[1]);
  assert.equal(drew.length, 2, `两个词都该查一遍：${drew.join(',')}`);
  assert.ok(
    logs.some((l) => /选市场：2 个方向词/.test(l)),
    logs.join(' | '),
  );
  assert.ok(
    r.markets.some((m) => m.name === 'Garlic Presses'),
    `能进的类目没进验证：${r.markets.map((m) => m.name).join(',')}`,
  );

  // 类目够用时：只查首批的词，不碰备用的
  const plenty = fakeAdapter(words);
  const {logs: quiet} = await run(plenty, {directions: ['garlic press', 'lamp stuff'], markets: 1});
  assert.ok(!quiet.some((l) => /方向词补抽/.test(l)), `够了一个都不该补抽：${quiet.join(' | ')}`);
  assert.equal(plenty.calls.filter((c) => c[0] === 'findMarkets').length, 2);
});

test('补抽：备用词用完还不够就停，不报错；调用上限到了也停', async () => {
  const {r} = await run(fakeAdapter({}), {directions: ['a', 'b', 'c', 'd'], markets: 3});
  assert.equal(r.markets.length, 0);
});

test('拉榜的词：新手规则下不拿 kids / 带电 这类词去拉榜（拉回来整个是禁区品），名额让给能用的词', async () => {
  const {pickNames, excludeCategory} = await import('../programs/select/rules.mjs');
  const kws = [
    {keyword: 'jump rope', searchVolume: 80000},
    {keyword: 'jump rope for kids', searchVolume: 60000},
    {keyword: 'electric jump rope', searchVolume: 50000},
    {keyword: 'exercise jump rope', searchVolume: 30000},
  ];
  const avoid = (kw) => excludeCategory({name: kw}, [], {allowRegulated: false}).reasons.length > 0;
  assert.deepEqual(
    pickNames(kws, 'Jump Ropes', {max: 2}),
    ['jump rope', 'jump rope for kids'],
    '不传 avoid：按搜索量排（老行为）',
  );
  assert.deepEqual(
    pickNames(kws, 'Jump Ropes', {max: 2, avoid}),
    ['jump rope', 'exercise jump rope'],
    '挡掉的不占名额',
  );
  assert.deepEqual(
    pickNames(kws, 'Jump Ropes', {max: 2, avoid: () => true}),
    [],
    '全挡掉就一个都不选，流程会退回类目名',
  );

  // 流程级：默认画像（新手）→ 第二个词不是 for kids；有工厂（note）→ 照老样子按搜索量挑
  const mkAdapter = () => {
    const terms = [];
    const base = fakeAdapter({'jump rope': {id: '8001', name: 'Jump Ropes'}});
    return {
      ...base,
      terms,
      caps: {...base.caps, keywords: true, opportunityBoard: true},
      async listKeywords(_nodeId, seed) {
        return seed === 'Jump Ropes' ? kws : [];
      },
      async listBoard({term}) {
        terms.push(term);
        return {products: [], pageCount: 0};
      },
    };
  };
  const newbie = mkAdapter();
  await run(newbie, {directions: ['jump rope'], source: 'index', namesPerMarket: 2});
  assert.ok(!newbie.terms.includes('jump rope for kids'), `新手不该拿 kids 词拉榜：${newbie.terms.join(',')}`);
  assert.deepEqual(newbie.terms, ['jump rope', 'exercise jump rope']);

  const factory = mkAdapter();
  await run(factory, {
    directions: ['jump rope'],
    source: 'index',
    namesPerMarket: 2,
    profile: {capitalCapUsd: 500, factory: true},
  });
  assert.deepEqual(factory.terms, ['jump rope', 'jump rope for kids'], '有工厂的卖家不受这条限制');
});
