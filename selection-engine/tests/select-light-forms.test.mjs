// select-light-forms.test.mjs — 2026-12-03 第 7 块：实跑 v6 复盘后的收口（离线不花积分）
//
// v6 实跑 50 次调用只出 1 个类目（可洗尿垫 3 个可做），逐次调用拆开后是四个根因，这里逐条锁住：
//   ① 垫类和板类/收纳架被当成同一层"日用品形态"排在一起——公告板、水槽下收纳各 7 条详情全部 1.2–5.3kg，22 次调用 0 个可做
//      → 有重量上限时按"薄软小件 / 其他日用品 / 看不出"三层排，垫类先扫
//   ② 首批 4 个详情全部超重，程序照例再补抽 3 个 → 整批都栽在重量/履约费上就不补
//      （2026-12-04 再收一刀：跨类目盲扫时一律不补抽，省下的调用去扫下一个类目；每类目要出几个的模式照旧补）
//   ③ 宠物垫（Dog Cooling Mat XL，0.98kg、履约费 23.8%）被两条误拦压成待核：
//      标题里的 Dog 被当"动物造型外观专利风险"；主词按"共同词最多"选了没有转化率的 muddy mat dog bed，整类"广告费算不出"
//   ④ 发现接口按销量降序，第 1 页薄小形态只剩 4 个且全是宠物 → 池子太浅时给最对口的行业补第 2 页；
//      往轮查了 4+ 条待核 0 可做的类目再排在没查过的前面 → 加一档"空手而归"降权
import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

const tmp = offlineEnv();
const {blacklistReasons, everydayLightForm, everydayLightFormTier} =
  await import('../programs/select/category-rules.mjs');
const {designPatentRiskCue, petCategoryOf, productVetoReasons} = await import('../programs/select/product-rules.mjs');
const {rankMarkets, chooseMainKeyword, NARROW} = await import('../programs/select/rules.mjs');
const {runFlow, stageTopNodeMarkets, looksHeavyOrBulkyTitle, looksLightSmallTitle, maxTitleDimensionInches} =
  await import('../programs/select/flow.mjs');
const {startRun} = await import('../platforms/core/budget.mjs');
const {finishTrace} = await import('../runtime/trace.mjs');

const seedRow = (name, over = {}) => ({
  id: name,
  name,
  demand: {avgPrice: 25, monthlySalesVolume: 20000},
  competition: {
    chinaSellerShare: 50,
    amazonOwnedShare: 1,
    top3BrandShare: 20,
    avgReviewCount: 150,
    newProduct3mShare: 15,
  },
  platformPeakSeason: '均衡',
  ...over,
});

test('① 类目名门禁补漏：餐盘、玻璃罐、地毯走廊毯 0 积分拦下，桌旗与装罐子的收纳件不误伤', () => {
  assert.ok(blacklistReasons('Serving Dishes, Trays & Platters').includes('食品接触餐具炊具'));
  assert.ok(blacklistReasons('Jars').includes('食品接触餐具炊具'), '玻璃罐是食品接触件');
  assert.ok(blacklistReasons('Runners').includes('大件平铺抛货'), '家居下面的 Runners 是地毯走廊毯');
  for (const name of ['Table Runners', 'Jar Organizers', 'Yarn Storage', 'Spice Rack Organizers']) {
    assert.deepEqual(blacklistReasons(name), [], `${name} 不该被拦`);
  }
  // 猫抓板、尿垫这类薄小件以前也被 "serving / jar" 之外的规则放过，现在照常放行
  for (const name of ['Scratching Pads', 'Reusable Training Pads', 'Litter Mats', 'Bed Mats'])
    assert.deepEqual(blacklistReasons(name), []);
});

test('② 轻小形态三层：垫/衬/托盘是 0 层，收纳盒/架/板是 1 层，看不出的是 2 层；没重量上限时两层口径不变', () => {
  for (const n of [
    'Reusable Training Pads',
    'Scratching Pads',
    'Litter Mats',
    'Bed Mats',
    'Coasters',
    'Cupcake Liners',
    'Shoe Trays',
  ]) {
    assert.equal(everydayLightFormTier(n), 0, `${n} 是薄软小件`);
  }
  for (const n of [
    'Bulletin Boards',
    'Under-Sink Organizers',
    'Drawer Organizers',
    'Storage Boxes & Organizers',
    'Garage Storage',
    'Laundry Hampers',
  ]) {
    assert.equal(everydayLightFormTier(n), 1, `${n} 是其他日用品形态`);
  }
  for (const n of [
    'Reading & Writing Materials',
    'Artificial Plants & Flowers',
    'Carriers & Strollers',
    'Drain Cleaning Equipment',
  ]) {
    assert.equal(everydayLightFormTier(n), 2, `${n} 看不出卖什么`);
  }
  assert.equal(everydayLightForm('Bulletin Boards'), true, '两层口径不变：板类仍是日用品形态');
  assert.equal(everydayLightForm('Reading & Writing Materials'), false);

  // 有重量上限的排序：薄小形态排在板类前面，哪怕板类蓝海分更高
  const board = {
    ...seedRow('Bulletin Boards', {lightTier: 1, everydayForm: true}),
    competition: {...seedRow('x').competition, avgReviewCount: 1203},
  };
  const pads = {
    ...seedRow('Scratching Pads', {lightTier: 0, everydayForm: true}),
    competition: {...seedRow('x').competition, avgReviewCount: 2772},
  };
  const scored = [board, pads].map((rec) => ({rec, score: {total: rec === board ? 60 : 45}}));
  const order = rankMarkets(scored, {take: 4, tierOf: (rec) => Number(rec.lightTier ?? 2)}).map((x) => x.rec.name);
  assert.deepEqual(order, ['Scratching Pads', 'Bulletin Boards'], '垫类先扫，公告板排后面');
});

test('③ 标题大件线索：写了尺寸的多层架/48 英寸面板算大件，36 英寸的软垫与硅胶水槽下垫不算', () => {
  assert.equal(maxTitleDimensionInches("Felt Bulletin Board & Cork Board Alternative 48' x 36'"), 48);
  assert.equal(maxTitleDimensionInches('MAXECHO 2 Pack Black Magnetic Bulletin Board, 17.5“x13.5“'), 17.5);
  assert.equal(maxTitleDimensionInches('Black Bulletin Board Roll,Non-Woven Fabric,4×15ft'), 180, '英尺换算成英寸');
  assert.equal(Math.round(maxTitleDimensionInches('Dollhouse Miniature Storage Box 60x90cm')), 35);
  assert.equal(maxTitleDimensionInches("Dog Cooling Mat XL – Q-Max>0.5, Color-Changing Pad, 44'x32'"), 44);
  assert.equal(maxTitleDimensionInches('Puppy Pee Pads with Pheromones, 2 Pack'), 0, '没写尺寸');

  for (const t of [
    "Felt Bulletin Board & Cork Board Alternative 48' x 36'",
    'Black Bulletin Board Roll,Non-Woven Fabric,4×15ft,Classroom Decor',
    'Coloch 4 Pack Plastic Under Sink Organizer with Wheels, Roll Out Bottle Organization Bins',
    '3 Tier Under Sink Organizer, Adjustable Pull Out Metal Storage Drawer',
    'QUEENLINK Linen Bulletin Board, 24”x18” Golden Framed Wall Pin Board',
    'Large Cork Board Bulletin Board 48 x 36, Silver Aluminium Framed',
  ]) {
    assert.equal(looksHeavyOrBulkyTitle(t), true, `${t.slice(0, 44)}… 该按大件降权`);
  }
  for (const t of [
    'Washable Pee Pads for Dogs (36x36 in, 3-Item Bundle) Great for Senior Dogs',
    "Under Sink Waterproof Mat 24' x 17', Silicone Sink Mat, Dark Gray",
    "Dog Cooling Mat XL – Q-Max>0.5, Color-Changing Pad, 44'x32'",
    'MAXECHO 2 Pack Black Magnetic Bulletin Board, 17.5“x13.5“ Magnet Boards for Wall',
    'Puppy Pee Pads with Pheromones,Forever Pad,Washable Pee Pads for Dogs',
  ]) {
    assert.equal(looksHeavyOrBulkyTitle(t), false, `${t.slice(0, 44)}… 不该按大件降权`);
  }
  assert.equal(looksLightSmallTitle('Washable Dog Crate Pad, Soft Thin Medium Pet Mat'), true);
  assert.equal(looksLightSmallTitle('Framed Magnetic Board for Wall, Travel Magnet Display Board'), false);
});

test('④ 宠物类目不判动物造型；主词只在 CPC 与转化率齐全的词里挑', () => {
  const petRow = {
    category: 'Pet Supplies',
    subCategories: [
      {name: 'Bed Mats', nodeId: '3024178011'},
      {name: 'Dogs', nodeId: '2975419011'},
    ],
  };
  const homeRow = {category: 'Home & Kitchen', subCategories: [{name: 'Coasters', nodeId: '498924'}]};
  assert.equal(petCategoryOf(petRow), true);
  assert.equal(petCategoryOf(homeRow), false);
  assert.equal(designPatentRiskCue('Dog Cooling Mat XL – Q-Max>0.5, Color-Changing Pad', {petCategory: true}), null);
  assert.equal(
    designPatentRiskCue('Dog Shaped Storage Bin for Kids', {petCategory: true}),
    null,
    '宠物类目里动物词只说明给谁用',
  );
  assert.ok(
    designPatentRiskCue('Dog Shaped Storage Bin for Kids', {petCategory: false}),
    '家居类目里的狗造型收纳箱照常报风险',
  );
  assert.ok(
    designPatentRiskCue('Mushroom Shaped Storage Bin', {petCategory: true}),
    '非动物造型词（蘑菇）在宠物类目里照常提示',
  );
  assert.ok(designPatentRiskCue('Wooden Cat Yarn Bowl, Knitting Bowl with Holes'), '给人类用的猫咪造型木碗照常报风险');
  assert.deepEqual(productVetoReasons('Dog Cooling Mat XL, Color-Changing Pad'), [], '真宠物垫不该被品级否决');

  // 实跑词表：muddy mat dog bed 与 Bed Mats 共同词最多但没有转化率；dog bed 排第 1 且两项齐全
  const kws = [
    {keyword: 'dog bed', searchVolume: 855550, cpc: 1.54, purchaseCvr: 7.21},
    {keyword: 'cat bed', searchVolume: 378623, cpc: 1.0, purchaseCvr: 7.68},
    {keyword: 'muddy mat dog bed', searchVolume: 120000, cpc: 1.63, purchaseCvr: null},
    {keyword: 'heated cat bed', searchVolume: 91000, cpc: null, purchaseCvr: null},
  ];
  assert.equal(chooseMainKeyword(kws, null, 'Bed Mats').main, 'muddy mat dog bed', '不传 needAd 保持老行为');
  assert.equal(
    chooseMainKeyword(kws, null, 'Bed Mats', {needAd: true}).main,
    'dog bed',
    '要算广告费时跳过没有转化率的词',
  );
  const noAd = kws.map((k) => ({...k, cpc: null, purchaseCvr: null}));
  assert.equal(
    chooseMainKeyword(noAd, null, 'Bed Mats', {needAd: true}).main,
    'muddy mat dog bed',
    '全表都没广告数据时照实选，不拿没数据的词凑',
  );
});

test('⑤ 往轮空手而归的类目降一档：两周内查过、4+ 条待核 0 可做 → 排到没查过的后面', () => {
  const flop = {...seedRow('Bulletin Boards'), competition: {...seedRow('x').competition}};
  const fresh = {...seedRow('Storage Boxes & Organizers')};
  const scored = [
    {rec: flop, score: {total: 50}},
    {rec: fresh, score: {total: 39}},
  ];
  const noHistory = rankMarkets(scored, {take: 4}).map((x) => x.rec.name);
  assert.deepEqual(noHistory, ['Bulletin Boards', 'Storage Boxes & Organizers'], '没有历史时按蓝海分');
  const history = {'Bulletin Boards': {day: '2026-12-03', status: '候选', viable: 0, picked: 4}};
  const day = '2026-12-05';
  const withHistory = rankMarkets(scored, {take: 4, history, day});
  assert.deepEqual(
    withHistory.map((x) => x.rec.name),
    ['Storage Boxes & Organizers', 'Bulletin Boards'],
    '空手而归的排到没查过的后面',
  );
  assert.equal(withHistory[1].weight, 34, '蓝海分 50 − 轮换 4×1.5 − 空手而归 10（自定线）');
  // 两周前的空手记录不再压着；出过可做的不算空手
  assert.deepEqual(
    rankMarkets(scored, {take: 4, history, day: '2026-12-20'}).map((x) => x.rec.name),
    ['Bulletin Boards', 'Storage Boxes & Organizers'],
  );
  const yielding = {'Bulletin Boards': {day: '2026-12-03', status: '候选', viable: 2, picked: 4}};
  // 2026-12-04 起：出过可做的按可做数加分（每个 10 分，封顶 30），不再被"已出待核数"倒扣——老出货类目要排在没查过的前面
  assert.equal(
    rankMarkets(scored, {take: 4, history: yielding, day})[0].weight,
    50 + 2 * 10,
    '出过可做：按可做数加分，不减轮换，不加空手降权',
  );
  assert.equal(
    rankMarkets(scored, {take: 4, history: {'Bulletin Boards': {day: '2026-12-03', viable: 1, picked: 60}}, day})[0]
      .weight,
    50 + 10,
    '出过很多待核也不倒扣（以前扣满 25 分，老出货类目被压到没查过的后面）',
  );
});

test('⑥ 发现层补第 2 页：有重量上限且薄小形态不足时给最对口的行业再取 1 页；没重量上限不补', async () => {
  startRun({label: 'block7-topup', maxCalls: 40});
  const base = seedRow('x');
  const mk = (id, name, direction) => ({...base, id, name, direction});
  const pages = [];
  const adapter = {
    safeTopNodes: [
      {slug: 'home-garden', label: '家居收纳', tier: 1},
      {slug: 'office-products', label: '办公桌面', tier: 1},
      {slug: 'pet-supplies', label: '宠物日用', tier: 1},
      {slug: 'lawn-garden', label: '园艺庭院', tier: 3},
    ],
    async discoverTopNodeMarkets({label, page}) {
      pages.push(`${label}:${page}`);
      if (page === 1) {
        return label === '宠物日用'
          ? [mk('p1', 'Scratching Pads', label), mk('p2', 'Carriers & Strollers', label)]
          : label === '办公桌面'
            ? [mk('o1', 'Drawer Organizers', label)]
            : [];
      }
      // 第 2 页：每个行业都多出一个垫类（补哪两个行业由种子轮换决定，这里不写死）
      return [mk(`${label}-tray`, 'Shoe Trays', label)];
    },
  };
  const opts = {
    marketNarrow: {...NARROW.market, priceMin: 18, priceMax: 55},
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
  const capped = await stageTopNodeMarkets({
    adapter,
    ...opts,
    productNarrow: {...NARROW.product, priceMin: 18, priceMax: 55, weightKgMax: 1},
  });
  const topUps = pages.filter((p) => p.endsWith(':2'));
  assert.equal(
    topUps.length,
    3,
    `薄小形态只有 2 个（<6）→ 最对口的 3 个行业各补 1 页（上限 4），实际：${pages.join(' ')}`,
  );
  assert.ok(
    topUps.every((p) => !p.startsWith('园艺庭院')),
    '只补最对口的行业，园艺庭院不补',
  );
  assert.equal(
    capped.list.filter((x) => x.rec?.name === 'Shoe Trays').length,
    3,
    '第 2 页补进来的垫类进了池子（3 页各 1 个）',
  );
  assert.equal(capped.list.find((x) => x.rec?.name === 'Shoe Trays')?.rec.lightTier, 0);

  pages.length = 0;
  const uncapped = await stageTopNodeMarkets({
    adapter,
    ...opts,
    productNarrow: {...NARROW.product, priceMin: 18, priceMax: 55},
  });
  assert.equal(pages.filter((p) => p.endsWith(':2')).length, 0, '没重量上限（不按轻小件扫）时不补页');
  assert.ok(!uncapped.list.some((x) => x.rec?.name === 'Shoe Trays'));
  finishTrace('completed');
});

test('⑦ 流程：首批 4 个详情全部超重就不再补抽；有一条是缺数据才照常补抽', async () => {
  const buildAdapter = (detailOf) => {
    const steadyPoints = Array.from({length: 12}, (_, i) => ({
      period: `2026-${String(i + 1).padStart(2, '0')}`,
      value: 20000 + i * 200,
    }));
    const cat = {
      ...seedRow('Bulletin Boards', {id: '1069306', direction: '办公桌面'}),
      competition: {...seedRow('x').competition, avgReviewCount: 1203, newProduct3mShare: 1.26},
    };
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
      safeTopNodes: [{slug: 'office-products', label: '办公桌面', tier: 1}],
      cats: [cat],
      calls: {details: []},
      async discoverTopNodeMarkets() {
        return [cat];
      },
      async findMarkets() {
        return [];
      },
      async getMarket(rec) {
        return {...rec, quality: {returnRate: 7.15}};
      },
      async listKeywords() {
        return [{keyword: 'bulletin board', searchVolume: 199798, cpc: 0.4, purchaseCvr: 20}];
      },
      async getCategoryTrend() {
        return {points: steadyPoints};
      },
      async listBestSellers({page}) {
        if (page > 1) return {products: [], pageCount: 1};
        return {
          pageCount: 1,
          products: Array.from({length: 8}, (_, i) => ({
            id: `1069306-${i + 1}`,
            title: `Felt Bulletin Board Cork Board Alternative Style ${i + 1}`,
            price: 27.99,
            salesMonthly: 220 + i * 10,
            salesYearly: 2800,
            reviewCount: 30 + i,
            star: 4.6,
            onlineDate: '2026-04-01',
            subCategories: [{name: 'Bulletin Boards', nodeId: '1069306', rankInSub: 120 + i}],
          })),
        };
      },
      async getDetail(id) {
        this.calls.details.push(id);
        return detailOf(id);
      },
    };
  };
  const settings = {
    preset: 'selection-low-barrier',
    platform: 'amazon',
    site: 'US',
    usingDefaultDirections: true,
    directions: ['bulletin board'],
    markets: 4,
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

  // 整批都超重（实跑公告板 7 条详情 1.2–1.8kg 的翻版）：只查 4 个，不再补 3 个
  startRun({label: 'block7-allheavy', maxCalls: 80});
  const heavy = buildAdapter(() => ({
    weightKg: 1.565,
    fulfillmentFee: 8.55,
    platformFulfilled: true,
    sellerCountry: 'CN',
  }));
  const logs = [];
  const rep1 = await runFlow(join(tmp, 'block7-allheavy'), {
    now: new Date('2026-12-03T08:00:00Z'),
    adapter: heavy,
    useLocal: false,
    settings,
    log: (m) => logs.push(String(m)),
  });
  finishTrace('completed');
  assert.equal(
    heavy.calls.details.length,
    8,
    `全部超重就查到每类目上限（默认 8，2026-12-04 从 4 放开；不设整类偏大早停），实际查了 ${heavy.calls.details.length} 个`,
  );
  assert.ok(
    logs.some((l) => l.includes('全部超重') && l.includes('不再补抽')),
    logs.filter((l) => l.includes('补抽')).join(' | '),
  );
  assert.equal(rep1.markets[0].counts.可做, 0);
  assert.ok(rep1.markets[0].counts.不做 >= 4, '超重的按硬线判不做');

  // 有一条重量没采到（可补救的数据缺口）：跨类目盲扫（每类目出 1 个就够）也不补抽了（2026-12-04）——
  // 2026-12-04 下午：盲扫上限 4 → 8，所以这种类目会查满 8 个才停（缺数据不算超重，不触发整类偏大的早停）；"不另外补抽"的规矩不变
  // 当天三轮真跑里盲扫补抽 5 次、一个可做没补出来，每次白花 3 次详情；日志要说清是盲扫不补，不是忘了
  startRun({label: 'block7-mixed', maxCalls: 80});
  const mixed = buildAdapter((id) =>
    id.endsWith('-1')
      ? {weightKg: null, fulfillmentFee: null, platformFulfilled: true, sellerCountry: 'CN'}
      : {weightKg: 1.565, fulfillmentFee: 8.55, platformFulfilled: true, sellerCountry: 'CN'},
  );
  const logsMixed = [];
  await runFlow(join(tmp, 'block7-mixed'), {
    now: new Date('2026-12-03T08:00:00Z'),
    adapter: mixed,
    useLocal: false,
    settings,
    log: (m) => logsMixed.push(String(m)),
  });
  finishTrace('completed');
  assert.equal(
    mixed.calls.details.length,
    8,
    `盲扫时查到每类目上限（默认 8，2026-12-04 从 4 放开）就停，不另外补抽，实际查了 ${mixed.calls.details.length} 个`,
  );
  assert.ok(
    logsMixed.some((l) => l.includes('跨类目盲扫不补抽')),
    logsMixed.filter((l) => l.includes('补抽')).join(' | '),
  );

  // 不是盲扫（每类目要出几个）：有缺数据就照常补抽 3 个
  startRun({label: 'block7-mixed-single', maxCalls: 80});
  const single = buildAdapter((id) =>
    id.endsWith('-1')
      ? {weightKg: null, fulfillmentFee: null, platformFulfilled: true, sellerCountry: 'CN'}
      : {weightKg: 1.565, fulfillmentFee: 8.55, platformFulfilled: true, sellerCountry: 'CN'},
  );
  await runFlow(join(tmp, 'block7-mixed-single'), {
    now: new Date('2026-12-03T08:00:00Z'),
    adapter: single,
    useLocal: false,
    settings: {...settings, markets: 2},
    log: () => {},
  });
  finishTrace('completed');
  assert.equal(
    single.calls.details.length,
    7,
    `每类目要出几个的模式下，有缺数据的照常补抽 3 个，实际查了 ${single.calls.details.length} 个`,
  );
});
