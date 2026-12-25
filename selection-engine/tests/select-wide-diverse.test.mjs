// select-wide-diverse.test.mjs — 2026-12-03 第 8 块：初筛要"多而杂"（离线不花积分）
//
// 第三轮真跑 32 次调用出了 3 个类目，但全在宠物日用——用户原话："类目趋同加上太少，初筛都这么少，人家根本就没得选"。
// 复盘出三个原因，这里逐条锁住：
//   ① 排序"垫类优先"，而薄小形态几乎只剩宠物有 → 改成行业轮询优先，每个行业最像轻小件的类目先各出一个
//   ② 收手目标是"3 个类目" → 改成双目标：--categories=N 个类目 且 --industries=K 个行业，缺一个接着扫
//   ③ 发现层只取按销量排的前 1–2 页 → --top-pages=P 让最对口的行业往深处翻，每页 1 次调用
// 外加两条配套：一个行业出货到上限后剩余类目排最后；首批详情全部超重的类目记"排除"（7 天内不再白扫）
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

const tmp = offlineEnv();
const {rankMarkets, mergeMarketHistory, exclusionSig, exclusionFormSig, HEAVY_FORM_STATUS, NARROW} =
  await import('../programs/select/rules.mjs');
const {
  runFlow,
  stageTopNodeMarkets,
  scanDecision,
  zeroStreakOf,
  interleaveByDirectionThenTier,
  perIndustryCap,
  sortByIndustryProgress,
} = await import('../programs/select/flow.mjs');
const {startRun} = await import('../platforms/core/budget.mjs');
const {finishTrace} = await import('../runtime/trace.mjs');

test('① 行业轮询优先：每个行业先各出一个，行业内部按层级/权重；行业先后不看谁垫类多', () => {
  const item = (id, direction, tier, weight) => ({rec: {id, direction}, tier, weight});
  // 输入是层级优先的顺序（rankMarkets 的输出）：宠物的垫类全排在最前
  const ranked = [
    item('pet-1', '宠物日用', 0, 50),
    item('pet-2', '宠物日用', 0, 48),
    item('pet-3', '宠物日用', 0, 47),
    item('office-1', '办公桌面', 1, 52),
    item('office-2', '办公桌面', 1, 44),
    item('arts-1', '手工文创', 1, 45),
    item('arts-2', '手工文创', 2, 60),
    item('kitchen-1', '厨卫收纳', 1, 40),
  ];
  const order = interleaveByDirectionThenTier(ranked).map((x) => x.rec.id);
  // 行业先后按本行业最强候选权重：手工(60) → 办公(52) → 宠物(50) → 厨卫(40)；第二轮再各出下一个
  assert.deepEqual(
    order,
    ['arts-1', 'office-1', 'pet-1', 'kitchen-1', 'arts-2', 'office-2', 'pet-2', 'pet-3'],
    '第一圈四个行业各一个，宠物不再霸占前三',
  );
  // 行业内部：层级低的先，同层级权重高的先（手工的 arts-1 层级 1 排在层级 2 的 arts-2 前，哪怕后者权重更高）
  assert.ok(order.indexOf('arts-1') < order.indexOf('arts-2'));
  assert.ok(order.indexOf('office-1') < order.indexOf('office-2'));
  // 只有一个行业时退回"行业内部按层级/权重"
  assert.deepEqual(
    interleaveByDirectionThenTier(ranked.slice(5, 7)).map((x) => x.rec.id),
    ['arts-1', 'arts-2'],
  );
});

test('② 行业出货上限：目标 N 个类目跨 K 个行业 → 每个行业先出 ceil(N/K) 个，超出的排最后', () => {
  assert.equal(perIndustryCap(12, 4), 3);
  assert.equal(perIndustryCap(8, 3), 3);
  assert.equal(perIndustryCap(null, 1), Infinity, '没给目标就不设上限');
  const rest = [
    {rec: {id: 'pet-2', direction: '宠物日用'}},
    {rec: {id: 'office-1', direction: '办公桌面'}},
    {rec: {id: 'pet-3', direction: '宠物日用'}},
    {rec: {id: 'arts-1', direction: '手工文创'}},
  ];
  const all = [
    {rec: {id: 'pet-1', direction: '宠物日用'}, picks: [{verdict: '可做'}]},
    {rec: {id: 'office-9', direction: '办公桌面'}, picks: [{verdict: '可做'}]},
    {rec: {id: 'kitchen-1', direction: '厨卫收纳'}, picks: [{verdict: '可做'}]},
  ];
  // 目标 4 个类目跨 2 个行业 → 上限 2 个：宠物、办公各出了 1 个（居中），手工没出过货（最前）
  assert.deepEqual(
    sortByIndustryProgress(rest, all, {targetMarkets: 4, minIndustries: 2}).map((x) => x.rec.id),
    ['arts-1', 'pet-2', 'office-1', 'pet-3'],
  );
  // 目标 2 个跨 2 个 → 上限 1 个：宠物、办公都到顶 → 都排到手工后面；同档保持原顺序（宠物两个类目内部不乱）
  assert.deepEqual(
    sortByIndustryProgress(rest, all, {targetMarkets: 2, minIndustries: 2}).map((x) => x.rec.id),
    ['arts-1', 'pet-2', 'office-1', 'pet-3'],
  );
  // 没给目标就不设上限（没行业会被压到最后），但没出过货的行业仍排在出过货的前面（老规矩）
  assert.deepEqual(
    sortByIndustryProgress(rest, all, {}).map((x) => x.rec.id),
    ['arts-1', 'pet-2', 'office-1', 'pet-3'],
  );
});

test('③ 双目标收手：类目数够了但行业不够要接着扫；扫到上限才停', () => {
  const base = {
    want: null,
    deliverable: 5,
    scanned: 10,
    cap: 40,
    hitCeiling: false,
    distinctMarkets: 2,
    minDistinctMarkets: 2,
  };
  assert.deepEqual(scanDecision({...base, distinctIndustries: 1, minIndustries: 2}), {
    stop: false,
    reason: '出货类目够 2 个，但只覆盖 1/2 个行业，换行业补扫',
  });
  assert.equal(scanDecision({...base, distinctIndustries: 2, minIndustries: 2}).stop, true, '两个目标都满足才收手');
  assert.match(
    scanDecision({...base, distinctIndustries: 1, minIndustries: 2, scanned: 40}).reason,
    /扫到上限 40 个类目/,
  );
  assert.equal(
    scanDecision({...base, minIndustries: 1, distinctIndustries: 1}).stop,
    true,
    '没给行业目标时只看类目数（老行为）',
  );
  assert.equal(
    scanDecision({...base, distinctMarkets: 1, distinctIndustries: 5, minIndustries: 2}).stop,
    false,
    '行业够了类目不够也要接着扫',
  );
});

test('④ 发现层深度：--top-pages 让对口行业逐页往深处取并补低均价页，垫底行业仍只看第 1 页；深度 >1 时不再单独补第 2 页', async () => {
  startRun({label: 'block8-deep', maxCalls: 60});
  const base = {
    id: 'x',
    name: 'x',
    demand: {avgPrice: 25, monthlySalesVolume: 20000},
    competition: {
      chinaSellerShare: 50,
      amazonOwnedShare: 1,
      top3BrandShare: 20,
      avgReviewCount: 150,
      newProduct3mShare: 15,
    },
    platformPeakSeason: '均衡',
  };
  const calls = [];
  const adapter = {
    safeTopNodes: [
      {slug: 'home-garden', label: '家居收纳', tier: 1},
      {slug: 'pet-supplies', label: '宠物日用', tier: 1},
      {slug: 'lawn-garden', label: '园艺庭院', tier: 3},
    ],
    async discoverTopNodeMarkets({label, page, priceMin, priceMax}) {
      const low = priceMax < 18;
      calls.push({label, page, low, priceMin, priceMax});
      // 每页 1 个不重名的类目，能看出哪一页进了池子；低均价页回来的类目均价 $12（杯垫这类）
      const name = low ? `Coasters ${page}` : `Drawer Organizers ${page}`;
      return [
        {
          ...base,
          id: `${label}-${low ? 'low' : 'n'}-${page}`,
          name,
          demand: {...base.demand, avgPrice: low ? 12 : 25},
          direction: label,
        },
      ];
    },
  };
  const opts = {
    marketNarrow: {...NARROW.market, priceMin: 18, priceMax: 55},
    productNarrow: {...NARROW.product, priceMin: 18, priceMax: 55, weightKgMax: 1},
    excludeWords: [],
    allowRegulated: false,
    strictChinaSeller: false,
    today: new Date('2026-12-03T08:00:00Z'),
    useLocal: false,
    needMarkets: 50,
    maxIndustries: 8,
    seed: 's1',
    log: () => {},
  };
  const deep = await stageTopNodeMarkets({adapter, ...opts, deepPages: 3});
  const pagesOf = (label) => calls.filter((c) => c.label === label && !c.low).map((c) => `p${c.page}`);
  assert.deepEqual(pagesOf('家居收纳'), ['p1', 'p2', 'p3'], '对口行业取到第 3 页');
  assert.deepEqual(pagesOf('园艺庭院'), ['p1'], '园艺庭院（垫底行业）只看第 1 页');
  assert.equal(
    deep.list.filter((x) => x.rec.direction === '家居收纳').length,
    4,
    '三页正常类目 + 1 页低均价类目都进了池子',
  );
  // 低均价补页：只给对口行业、页数是深度的一半（向下取整）、均价带 = 售价下限的 55% 到 100%
  const lowCalls = calls.filter((c) => c.low);
  assert.deepEqual(
    lowCalls.map((c) => `${c.label}:p${c.page}`),
    ['家居收纳:p1', '宠物日用:p1'],
  );
  assert.ok(
    lowCalls.every((c) => c.priceMin === 10 && c.priceMax === 17.99),
    JSON.stringify(lowCalls),
  );
  const lowCat = deep.list.find((x) => x.rec.name === 'Coasters 1');
  assert.equal(lowCat.rec.lowPrice, true, '均价低于售价下限的类目标 lowPrice');
  assert.equal(
    deep.list.find((x) => x.rec.name === 'Drawer Organizers 1' && x.rec.direction === '家居收纳').rec.lowPrice,
    false,
  );
  assert.equal(calls.length, 9, '深度 >1 时不触发单独的补第 2 页逻辑（对口行业各 3 + 1，垫底行业 1）');

  calls.length = 0;
  await stageTopNodeMarkets({adapter, ...opts});
  // 默认深度只看第 1 页、不补低均价页；薄小形态不足 6 个才按老规矩补 2 页第 2 页
  assert.deepEqual(
    calls.slice(0, 3).map((c) => `${c.label}:p${c.page}`),
    ['家居收纳:p1', '宠物日用:p1', '园艺庭院:p1'],
  );
  assert.ok(calls.slice(3).length === 2 && calls.slice(3).every((c) => c.page === 2 && !c.low), JSON.stringify(calls));
  finishTrace('completed');
});

/** 两个行业各两个类目的端到端夹具：A 行业两个都出货，B 行业第一个是非叶子（词表为空），第二个出货 */
function buildAdapter(calls) {
  const steadyPoints = Array.from({length: 12}, (_, i) => ({
    period: `2026-${String(i + 1).padStart(2, '0')}`,
    value: 20000 + i * 200,
  }));
  const seed = (id, name, direction) => ({
    id,
    name,
    direction,
    demand: {avgPrice: 25, monthlySalesVolume: 20000},
    competition: {
      chinaSellerShare: 50,
      amazonOwnedShare: 1,
      top3BrandShare: 20,
      avgReviewCount: 150,
      newProduct3mShare: 15,
    },
    platformPeakSeason: '均衡',
  });
  const cats = {
    a1: {
      ...seed('a1', 'Scratching Pads', '宠物日用'),
      competition: {...seed('x', 'x', 'x').competition, avgReviewCount: 1000},
    },
    a2: {
      ...seed('a2', 'Litter Mats', '宠物日用'),
      competition: {...seed('x', 'x', 'x').competition, avgReviewCount: 1200},
    },
    b1: {
      ...seed('b1', 'Craft & Sewing Supplies Storage', '手工文创'),
      competition: {...seed('x', 'x', 'x').competition, avgReviewCount: 1100},
    },
    b2: {
      ...seed('b2', 'Yarn Storage', '手工文创'),
      competition: {...seed('x', 'x', 'x').competition, avgReviewCount: 1300},
    },
  };
  const rowsOf = (nodeId, name) =>
    Array.from({length: 6}, (_, i) => ({
      id: `${nodeId}-${i + 1}`,
      title: `Bamboo ${name} Tray Style ${i + 1}`,
      price: 29.99,
      salesMonthly: 220 + i * 10,
      salesYearly: 2800,
      reviewCount: 30 + i,
      star: 4.6,
      onlineDate: '2026-04-01',
      subCategories: [{name, nodeId, rankInSub: 120 + i}],
    }));
  return {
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
      {slug: 'pet-supplies', label: '宠物日用', tier: 1},
      {slug: 'arts-crafts', label: '手工文创', tier: 1},
    ],
    async discoverTopNodeMarkets({label}) {
      return Object.values(cats).filter((c) => c.direction === label);
    },
    async findMarkets() {
      return [];
    },
    async getMarket(rec) {
      calls.market.push(String(rec.id));
      return {...rec, quality: {returnRate: 3.5}};
    },
    async listKeywords(nodeId) {
      return String(nodeId) === 'b1' ? [] : [{keyword: 'tray', searchVolume: 18000, cpc: 0.5, purchaseCvr: 15}];
    },
    async getCategoryTrend() {
      return {points: steadyPoints};
    },
    async listBestSellers({nodeId, page}) {
      if (page > 1) return {products: [], pageCount: 1};
      return {pageCount: 1, products: rowsOf(String(nodeId), cats[String(nodeId)]?.name ?? 'Trays')};
    },
    async getDetail(id) {
      calls.details.push(id);
      return {
        id,
        weightKg: id.endsWith('-1') ? 0.4 : 2.4,
        fulfillmentFee: 4.8,
        platformFulfilled: true,
        sellerCountry: 'CN',
      };
    },
  };
}

const settings = {
  preset: 'selection-low-barrier',
  platform: 'amazon',
  site: 'US',
  usingDefaultDirections: true,
  directions: ['tray'],
  markets: 8,
  perMarket: 4,
  maxPerType: 2,
  source: 'sales',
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

test('⑤ 流程：只要类目数 → 同一个行业出够就停；要跨行业 → 换到另一个行业出货才停', async () => {
  // 只给 --categories=2：宠物两个类目都出货就收手，手工不用碰
  startRun({label: 'block8-cats', maxCalls: 120});
  const calls1 = {market: [], details: []};
  const rep1 = await runFlow(join(tmp, 'block8-cats'), {
    now: new Date('2026-12-03T08:00:00Z'),
    adapter: buildAdapter(calls1),
    useLocal: false,
    settings: {...settings, categories: 2},
    log: () => {},
  });
  finishTrace('completed');
  assert.deepEqual(
    calls1.market,
    ['a1', 'b1', 'a2'],
    '第一圈两个行业各出一个（手工的 b1 词表为空止步），第二圈回到宠物 a2',
  );
  const dirs1 = new Set(rep1.picklist.filter((p) => p.verdict === '可做').map((p) => p.market));
  assert.deepEqual([...dirs1].sort(), ['Litter Mats', 'Scratching Pads'], '两个类目各出可做，都在宠物');

  // --categories=2 --industries=2：宠物出 2 个还不够，必须等手工的 b2 也出货
  startRun({label: 'block8-cats-industries', maxCalls: 120});
  const calls2 = {market: [], details: []};
  const logs = [];
  const rep2 = await runFlow(join(tmp, 'block8-cats-industries'), {
    now: new Date('2026-12-03T08:00:00Z'),
    adapter: buildAdapter(calls2),
    useLocal: false,
    settings: {...settings, categories: 2, industries: 2},
    log: (m) => logs.push(String(m)),
  });
  finishTrace('completed');
  assert.deepEqual(calls2.market, ['a1', 'b1', 'a2', 'b2'], '宠物出满 2 个后行业不够，接着扫手工的 b2');
  assert.ok(
    logs.some((l) => l.includes('跨 2 个行业') && l.includes('提前收手')),
    logs.filter((l) => l.includes('收手')).join(' | '),
  );
  assert.equal(rep2.markets.filter((m) => (m.counts?.可做 ?? 0) > 0).length, 3, '3 个类目出货，覆盖 2 个行业');
});

test('⑥ 首批详情全部超重的类目记"排除"，下一轮同一套规则下 7 天内不再进', async () => {
  startRun({label: 'block8-heavy-exclude', maxCalls: 120});
  const calls = {market: [], details: []};
  const adapter = buildAdapter(calls);
  // 把宠物 a1 改成"整批超重"：所有详情都 2.4kg
  adapter.getDetail = async (id) => {
    calls.details.push(id);
    return {
      id,
      weightKg: id.startsWith('a1-') ? 2.4 : id.endsWith('-1') ? 0.4 : 2.4,
      fulfillmentFee: 4.8,
      platformFulfilled: true,
      sellerCountry: 'CN',
    };
  };
  const rep = await runFlow(join(tmp, 'block8-heavy-exclude'), {
    now: new Date('2026-12-03T08:00:00Z'),
    adapter,
    useLocal: false,
    settings: {...settings, categories: 1},
    log: () => {},
  });
  finishTrace('completed');
  const a1 = rep.markets.find((m) => String(m.nodeId) === 'a1');
  const a2 = rep.markets.find((m) => String(m.nodeId) === 'a2');
  assert.equal(a1.status, '排除：首批详情全部超重', '整批超重的类目记排除');
  assert.match(a1.reason ?? '', /形态偏大/);
  assert.ok(calls.details.filter((id) => id.startsWith('a1-')).length <= 8, '查到每类目上限（默认 8）为止，不另外补抽');
  assert.equal(a2.status, '候选', '出了可做的类目照常是候选');
  assert.equal(a2.counts?.可做, 1);
  // 记进类目历史：带排除日期与规则指纹 → rankMarkets 在同一套规则下 7 天内把它滤掉
  const records = [a1, a2].map((m) => ({
    nodeId: String(m.nodeId),
    name: m.name,
    status: m.status,
    reason: m.reason,
    viable: m.counts?.可做 ?? 0,
    picked: m.picks?.length ?? 0,
  }));
  const history = mergeMarketHistory({}, records, {day: '2026-12-03', ruleSig: 'sig-a'});
  assert.equal(history.a1.excludedDay, '2026-12-03');
  assert.equal(history.a1.excludedSig, 'sig-a');
  const list = [
    {rec: {id: 'a1', name: 'Scratching Pads'}, score: {total: 50}},
    {rec: {id: 'a2', name: 'Litter Mats'}, score: {total: 45}},
  ];
  assert.deepEqual(
    rankMarkets(list, {take: 4, history, day: '2026-12-05', ruleSig: 'sig-a'}).map((x) => x.rec.id),
    ['a2'],
    '同规则下 7 天内不再进',
  );
  assert.deepEqual(
    rankMarkets(list, {take: 4, history, day: '2026-12-05', ruleSig: 'sig-b'}).map((x) => x.rec.id),
    ['a2', 'a1'],
    '规则变了重新看；出过可做的 a2 排到没出过的 a1 前面（2026-12-04）',
  );
});

test('⑦ 整批超重的排除不跟规则指纹走：规则调了仍然跳过，重量线/履约费线变了才重新看', () => {
  const formA = exclusionFormSig({weightKgMax: 1, fulfillmentShareMax: 0.25, platform: 'amazon'});
  const formB = exclusionFormSig({weightKgMax: 2, fulfillmentShareMax: 0.25, platform: 'amazon'});
  const ruleA = exclusionSig({guardVer: 6, adShareMax: 0.5});
  const ruleB = exclusionSig({guardVer: 8, adShareMax: 0.4});
  const history = mergeMarketHistory(
    {},
    [
      {nodeId: 'heavy', name: 'Tool Holders', status: HEAVY_FORM_STATUS, viable: 0, picked: 0},
      {nodeId: 'owned', name: 'Kitchen Waste Bins', status: '排除：亚马逊自营垄断', viable: 0, picked: 0},
    ],
    {day: '2026-12-03', ruleSig: ruleA, formSig: formA},
  );
  assert.equal(history.heavy.excludedFormSig, formA, '整批超重单独记形态指纹');
  assert.equal(history.owned.excludedFormSig, null, '别的排除不记形态指纹');
  const list = [{rec: {id: 'heavy'}}, {rec: {id: 'owned'}}, {rec: {id: 'fresh'}}];
  const kept = (h, day, sigs) => rankMarkets(list, {take: 3, history: h, day, ...sigs}).map((x) => x.rec.id);
  // 规则指纹变了（调了广告线），形态线没变：超重的照旧跳过，自营垄断的重新看
  assert.deepEqual(
    kept(history, '2026-12-04', {ruleSig: ruleB, formSig: formA}),
    ['owned', 'fresh'],
    '规则调了，已知偏重的类目不再被重复扫',
  );
  // 重量线变了：超重的也重新看
  assert.deepEqual(
    kept(history, '2026-12-04', {ruleSig: ruleB, formSig: formB}),
    ['heavy', 'owned', 'fresh'],
    '重量线动了才重新看',
  );
  // 只改重量线、规则指纹没变：也要重新看（以前会被旧规则指纹一直挡着，等于重量线改了不生效）
  assert.deepEqual(
    kept(history, '2026-12-04', {ruleSig: ruleA, formSig: formB}),
    ['heavy', 'fresh'],
    '规则没变但重量线变了，超重的照样新看；规则没变的排除（自营垄断）照旧跳过',
  );
  // 不传 formSig（老调用方）：只认规则指纹，沿用老行为
  assert.deepEqual(
    kept(history, '2026-12-04', {ruleSig: ruleB}),
    ['heavy', 'owned', 'fresh'],
    '不传形态指纹时老行为不变',
  );
  // 7 天内一直有效，到期才放出来
  assert.deepEqual(
    kept(history, '2026-12-10', {ruleSig: ruleB, formSig: formA}),
    ['owned', 'fresh'],
    '第 7 天仍然跳过',
  );
  assert.deepEqual(
    kept(history, '2026-12-11', {ruleSig: ruleB, formSig: formA}),
    ['heavy', 'owned', 'fresh'],
    '第 8 天重新看',
  );
  // 同一套形态线下重新查过、这次出了品：旧的"整批超重"已被推翻，清掉
  const rescanned = mergeMarketHistory(
    history,
    [{nodeId: 'heavy', name: 'Tool Holders', status: '候选', viable: 1, picked: 1}],
    {day: '2026-12-04', ruleSig: ruleB, formSig: formA},
  );
  assert.equal(rescanned.heavy.excludedFormSig, null, '重新查出货了就清掉形态排除');
  assert.equal(rescanned.heavy.excludedSig, null, '整条排除记忆一起清掉，不被旧规则指纹挡到 7 天到期');
  assert.deepEqual(
    kept(rescanned, '2026-12-05', {ruleSig: ruleA, formSig: formA}),
    ['heavy', 'fresh'],
    '换回原规则，刚出过货的 heavy 不会被旧排除挡住；没重查过的 owned 照旧跳过',
  );
});

test('⑧ 流程：规则调了（指纹变），已知整批超重的类目仍不再进；重量线变了才重新看', async () => {
  const historyFile = join(tmp, 'block8-heavy-form-history.json');
  const calls1 = {market: [], details: []};
  // 第一轮：宠物 a1 整批超重（所有详情 2.4kg）→ 记进类目历史
  const heavy = buildAdapter(calls1);
  heavy.getDetail = async (id) => {
    calls1.details.push(id);
    return {
      id,
      weightKg: id.startsWith('a1-') ? 2.4 : id.endsWith('-1') ? 0.4 : 2.4,
      fulfillmentFee: 4.8,
      platformFulfilled: true,
      sellerCountry: 'CN',
    };
  };
  startRun({label: 'block8-heavy-form-1', maxCalls: 120});
  await runFlow(join(tmp, 'block8-heavy-form-1'), {
    now: new Date('2026-12-03T08:00:00Z'),
    adapter: heavy,
    useLocal: false,
    settings: {...settings, categories: 1, historyFile},
    log: () => {},
  });
  finishTrace('completed');
  assert.ok(calls1.market.includes('a1'), '第一轮扫过 a1');
  const hist = JSON.parse(readFileSync(historyFile, 'utf8'));
  assert.equal(hist.a1.status, HEAVY_FORM_STATUS);
  assert.ok(hist.a1.excludedFormSig, '历史里记了形态指纹');

  // 第二轮：广告线从 0.5 调到 0.4（规则指纹变），重量线/履约费线没变；这次 a1 的详情给轻的——被扫到就会出货
  const calls2 = {market: [], details: []};
  startRun({label: 'block8-heavy-form-2', maxCalls: 120});
  await runFlow(join(tmp, 'block8-heavy-form-2'), {
    now: new Date('2026-12-03T09:00:00Z'),
    adapter: buildAdapter(calls2),
    useLocal: false,
    settings: {...settings, categories: 1, historyFile, adShareMax: 0.4},
    log: () => {},
  });
  finishTrace('completed');
  assert.ok(!calls2.market.includes('a1'), '规则指纹变了，已知超重的类目仍然跳过');
  assert.equal(calls2.details.filter((id) => id.startsWith('a1-')).length, 0, '没为它花详情调用');

  // 第三轮：重量上限从 1kg 放到 2kg（形态指纹变）→ a1 重新进。
  // 出过可做的 a2 现在排在 a1 前面、行业轮询又让手工的类目先出一个（2026-12-04），所以这一轮放 4 个名额，确保轮到 a1
  const calls3 = {market: [], details: []};
  startRun({label: 'block8-heavy-form-3', maxCalls: 120});
  await runFlow(join(tmp, 'block8-heavy-form-3'), {
    now: new Date('2026-12-03T10:00:00Z'),
    adapter: buildAdapter(calls3),
    useLocal: false,
    settings: {...settings, categories: 4, historyFile, product: {...settings.product, weightKgMax: 2}},
    log: () => {},
  });
  finishTrace('completed');
  assert.ok(calls3.market.includes('a1'), '重量线变了，重新看');
});

test('⑨ 零出货计数：从最后往前数到第一个出货的类目为止；换词起点之前的不算', () => {
  const y = (m) => m.y === true;
  const seq = (s) => [...s].map((c) => ({y: c === 'Y'}));
  assert.equal(zeroStreakOf(seq('...Y..'), {isYielding: y}), 2, '只数最后一个出货类目后面的');
  assert.equal(zeroStreakOf(seq('YYYY'), {isYielding: y}), 0, '最后一个就出货 → 0');
  assert.equal(zeroStreakOf(seq('....'), {isYielding: y}), 4, '一个都没出货 → 全数');
  assert.equal(zeroStreakOf([], {isYielding: y}), 0);
  // 换词前连着 5 个没货，换词后扫了 2 个没货 → 只算换词后的 2 个
  assert.equal(zeroStreakOf(seq('.....YY..'), {baseline: 7, isYielding: y}), 2);
  assert.equal(zeroStreakOf(seq('.....Y...'), {baseline: 6, isYielding: y}), 3, '起点正好落在出货类目后面');
});

test('⑩ 流程：连续 N 个类目没出货就停扫，不再往下烧；关掉（0）就照旧扫完', async () => {
  // 所有详情都 2.4kg：a1、a2 整批超重被排除，b1 是非叶子大类（词表为空）→ 四个类目一个都不出货
  const dudAdapter = (calls) => {
    const adapter = buildAdapter(calls);
    adapter.getDetail = async (id) => {
      calls.details.push(id);
      return {id, weightKg: 2.4, fulfillmentFee: 4.8, platformFulfilled: true, sellerCountry: 'CN'};
    };
    return adapter;
  };
  const logs = [];
  const calls1 = {market: [], details: []};
  startRun({label: 'block8-zero-streak', maxCalls: 120});
  const rep = await runFlow(join(tmp, 'block8-zero-streak'), {
    now: new Date('2026-12-03T08:00:00Z'),
    adapter: dudAdapter(calls1),
    useLocal: false,
    settings: {...settings, categories: 3, zeroStreak: 3},
    log: (m) => logs.push(String(m)),
  });
  finishTrace('completed');
  assert.deepEqual(calls1.market, ['a1', 'b1', 'a2'], '连续 3 个没出货就停，第 4 个类目（b2）没再扫');
  assert.deepEqual(rep.meta.scanStop, {streak: 3, scanned: 3, yielding: 0, limit: 3}, '报告记下是止损停的');
  assert.ok(
    logs.some((l) => l.includes('止损停扫')),
    logs.filter((l) => l.includes('止损')).join(' | '),
  );
  assert.ok(
    rep.limitations.some((l) => l.includes('止损停扫') && l.includes('不是"没有机会"')),
    '完整报告的口径里要说明是主动停的',
  );

  // --zero-streak=0：关闭止损，四个类目照旧扫完
  const calls2 = {market: [], details: []};
  startRun({label: 'block8-zero-streak-off', maxCalls: 120});
  const off = await runFlow(join(tmp, 'block8-zero-streak-off'), {
    now: new Date('2026-12-03T08:00:00Z'),
    adapter: dudAdapter(calls2),
    useLocal: false,
    settings: {...settings, categories: 3, zeroStreak: 0},
    log: () => {},
  });
  finishTrace('completed');
  assert.deepEqual(calls2.market, ['a1', 'b1', 'a2', 'b2'], '关掉就扫完');
  assert.equal(off.meta.scanStop, null);

  // 出过货的类目会把计数清零：a1 出货（不算没货）→ b1 没货（连续 1）→ 线是 1，停
  const calls3 = {market: [], details: []};
  startRun({label: 'block8-zero-streak-reset', maxCalls: 120});
  const reset = await runFlow(join(tmp, 'block8-zero-streak-reset'), {
    now: new Date('2026-12-03T08:00:00Z'),
    adapter: buildAdapter(calls3),
    useLocal: false,
    settings: {...settings, categories: 3, zeroStreak: 1},
    log: () => {},
  });
  finishTrace('completed');
  assert.deepEqual(calls3.market, ['a1', 'b1'], 'a1 出货不算没货，b1 才是连续第 1 个');
  assert.equal(reset.meta.scanStop?.yielding, 1);
});

test('⑪ 流程（隐赚路线）：连续没出货先换一次词、重新计数；换完还没货才停；新词的类目排在前', async () => {
  const calls = {market: [], details: [], board: []};
  const adapter = buildAdapter(calls);
  const perWord = {
    wa: ['Alpha Trays', 'Beta Trays', 'Gamma Trays', 'Delta Trays'],
    wb: ['Echo Trays', 'Foxtrot Trays', 'Golf Trays', 'Hotel Trays'],
  };
  adapter.listBoard = async ({term}) => {
    calls.board.push(term);
    return {
      products: (perWord[term] ?? []).flatMap((name, i) =>
        [1, 2].map((k) => ({
          id: `${term}${i + 1}-${k}`,
          title: `${name} Style ${k}`,
          price: 25,
          salesMonthly: 300,
          salesYearly: 3600,
          reviewCount: 30,
          star: 4.5,
          onlineDate: '2026-04-01',
          taxonomy: {category: {name: '隐赚'}, subCategory: {nodeId: `${term}${i + 1}`, name}},
        })),
      ),
    };
  };
  // 每个类目在先验市场就被判"亚马逊自营垄断"：1 次调用止步，一个都不出货
  adapter.getMarket = async (rec) => {
    calls.market.push(String(rec.id));
    return {
      ...rec,
      demand: {avgPrice: 25, monthlySalesVolume: 20000},
      competition: {
        chinaSellerShare: 50,
        amazonOwnedShare: 80,
        top3BrandShare: 20,
        avgReviewCount: 150,
        newProduct3mShare: 15,
      },
      platformPeakSeason: '均衡',
      quality: {returnRate: 3.5},
    };
  };
  const logs = [];
  startRun({label: 'block8-zero-streak-index', maxCalls: 200});
  const rep = await runFlow(join(tmp, 'block8-zero-streak-index'), {
    now: new Date('2026-12-03T08:00:00Z'),
    adapter,
    useLocal: false,
    settings: {
      ...settings,
      categories: 3,
      zeroStreak: 3,
      source: 'index',
      indexOnly: true,
      directions: ['wa', 'wb'],
      usingDefaultDirections: true,
      indexSeedCount: 1,
      seed: 0,
    },
    log: (m) => logs.push(String(m)),
  });
  finishTrace('completed');
  // 词的先后由种子打乱（seed 0 → 先 wb 后 wa），这里只认"先一个词、换词后是另一个词、只换一次"
  assert.equal(calls.board.length, 2, '只换一次词');
  const [first, second] = calls.board;
  assert.notEqual(first, second, '换的是另一个词');
  assert.deepEqual(
    calls.market.slice(0, 3),
    [`${first}1`, `${first}2`, `${first}3`],
    '第一个词连续 3 个没出货，它的第 4 个类目不再扫',
  );
  assert.equal(calls.market.length, 6);
  assert.ok(
    calls.market.slice(3).every((id) => id.startsWith(second)),
    '换词后扫的全是新词的类目，不是回头扫旧池子剩下的',
  );
  assert.ok(!calls.market.includes(`${first}4`), '旧池子剩下的类目没有被回头扫');
  assert.deepEqual(rep.meta.scanStop, {streak: 3, scanned: 6, yielding: 0, limit: 3});
  assert.ok(
    logs.some((l) => l.includes('换一批词再试')),
    logs.filter((l) => l.includes('换')).join(' | '),
  );
  assert.ok(
    logs.some((l) => l.includes('止损停扫')),
    '换过一次还没货就真停，不烧到调用上限',
  );
});
