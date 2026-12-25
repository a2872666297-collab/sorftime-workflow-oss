// select-final-gates.test.mjs — 2026-12-03 第 6 块：实跑 v5 复盘后的最后收口（离线不花积分）
//
// v5 实跑 60 次调用只出 1 个可做（还是化工料），复盘出四个根因，这里逐条锁住：
//   ① 发现层按体量排序，前排全是红海大类/灯具/节日/服装/小众器材，确定性词表拦不住 → 补类目名门禁 + 类目名命中品级否决
//   ② 纯按蓝海分排，新品占比失真的小众大类压着正经日用品 → 排序分层（轻小日用品形态优先），蓝海分本身不改
//   ③ 非叶子大类查不到关键词词表，却照样花走势 + 2 页拉榜 + 7 次详情（27 次调用 0 个可做）→ 关键词处止损
//   ④ 整批 8 个扫完才判断收工，前 3 个已出货还要再烧 5 个类目 → 出满跨类目目标就收手；出满 1 个可做不再补抽详情
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

const tmp = offlineEnv();
const {blacklistReasons, everydayLightForm} = await import('../programs/select/category-rules.mjs');
const {productVetoReasons, designPatentRiskCue} = await import('../programs/select/product-rules.mjs');
const {rankMarkets, marketScore, NARROW} = await import('../programs/select/rules.mjs');
const {discoveryPreFilter, interleaveByTierThenDirection, runFlow} = await import('../programs/select/flow.mjs');
const {startRun} = await import('../platforms/core/budget.mjs');
const {finishTrace} = await import('../runtime/trace.mjs');

const opts = {
  marketNarrow: {...NARROW.market, priceMin: 18, priceMax: 55},
  productNarrow: {...NARROW.product, priceMin: 18, priceMax: 55},
  excludeWords: [],
  allowRegulated: false,
  strictChinaSeller: true,
  today: new Date('2026-12-03T08:00:00Z'),
};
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

test('① 类目名门禁：v5 漏过的禁区类目全部 0 积分拦下，正经收纳件与"本体 & 配件"不误伤', () => {
  const mustBlock = [
    ['Outdoor Holiday Decorations', '强季节节日'],
    ['Car Travel Accessories', '配件类目'],
    ['Modeling Compounds', '化工原料手工材料'],
    ['Molding & Casting', '化工原料手工材料'],
    ['Candle Making', '化工原料手工材料'],
    ['Wax', '化工原料手工材料'],
    ['Cricket', '小众专业器材耗材'],
    ['Volleyball', '小众专业器材耗材'],
    ['Martial Arts', '小众专业器材耗材'],
    ['Magnifiers', '小众专业器材耗材'],
    ['Boards & Canvas', '小众专业器材耗材'],
    ['Utility Carts', '大件家具家电'],
    ['Garden Sculptures & Statues', '大件家具家电'],
    ['Chair Mats', '大件平铺抛货'],
    ['Dry Erase Boards', '大件平铺抛货'],
    ['Mailers', '日用快消耗材'],
    ['POS & Register Rolls', '日用快消耗材'],
    ['Fountains', '带电电池照明电子'],
    ['Hydroponics', '带电电池照明电子'],
    ['Recovery Collars & Cones', '保健品补充剂药品'],
    ['Cutting Boards', '食品接触餐具炊具'],
    ['Food Storage Containers', '食品接触餐具炊具'],
    ['Serving Trays', '食品接触餐具炊具'],
  ];
  for (const [name, label] of mustBlock)
    assert.ok(
      blacklistReasons(name).includes(label),
      `${name} 应按「${label}」拦下，实际：${blacklistReasons(name).join('、') || '(放行)'}`,
    );
  assert.ok(blacklistReasons('Parts & Accessories').includes('类目名太泛'), '整名只有泛词的组合直接不看');

  // 正经轻小日用品与隔着一层的收纳件必须放行（其中几条是老规则误伤，这次一并修）
  const mustPass = [
    'Desk Organizers & Accessories',
    'Nail Art Decoration & Accessories',
    'Holiday Décor Storage',
    'Cable Organizers',
    'Mouse Pads',
    'Keyboard Trays',
    'Seed Storage',
    'Closet & Laundry Storage',
    'Laundry Hampers',
    'Spice Racks',
    'Pot Lid Holders',
    'Utensil Holder',
    'Dish Racks & Drainers',
    'Silverware Organizers',
    'Scratching Pads',
    'Reusable Training Pads',
    'Litter Mats',
    'Bulletin Boards',
    'Drawer Organizers',
    'Storage Boxes & Organizers',
    'Craft & Sewing Supplies Storage',
    'Desk Pads',
    'Shelf Brackets',
    'Shoe Racks',
    'Shower Caddies',
    'Garlic Presses',
  ];
  for (const name of mustPass) assert.deepEqual(blacklistReasons(name), [], `${name} 是正经品类，不该被黑名单拦`);

  // Fountain Pen（钢笔）不是电动：按小众耗材拦，不按带电拦
  assert.ok(blacklistReasons('Fountain Pens').includes('小众专业器材耗材'));
  assert.ok(!blacklistReasons('Fountain Pens').includes('带电电池照明电子'));
});

test('② 轻小日用品形态：只影响盲扫先后，不改蓝海分；排序分层后没有形态类目的行业挤不回前排', () => {
  for (const n of [
    'Drawer Organizers',
    'Scratching Pads',
    'Litter Mats',
    'Bulletin Boards',
    'Storage Boxes & Organizers',
    'Craft & Sewing Supplies Storage',
  ]) {
    assert.equal(everydayLightForm(n), true, `${n} 是日用品形态`);
  }
  for (const n of ['Modeling Compounds', 'Women', 'Reading & Writing Materials', 'Cricket', 'Car Travel Accessories']) {
    assert.equal(everydayLightForm(n), false, `${n} 看不出卖什么，不该排前面`);
  }

  // 蓝海分一个数字都不改：分层只动顺序
  const steady = {
    ...seedRow('Scratching Pads', {everydayForm: true}),
    competition: {...seedRow('x').competition, avgReviewCount: 2772, newProduct3mShare: 1.43},
  };
  const fad = {
    ...seedRow('Modeling Compounds', {everydayForm: false}),
    competition: {...seedRow('x').competition, avgReviewCount: 907, newProduct3mShare: 35.6},
  };
  const steadyScore = marketScore(steady);
  const fadScore = marketScore(fad);
  assert.ok(
    fadScore.total > steadyScore.total,
    `前提：新品占比失真的大类蓝海分更高（${fadScore.total} > ${steadyScore.total}），和实跑一致`,
  );

  const list = [steady, fad].map((rec) => ({rec, score: marketScore(rec)}));
  const legacy = rankMarkets(list, {take: 4}).map((x) => x.rec.name);
  assert.deepEqual(legacy, ['Modeling Compounds', 'Scratching Pads'], '不传 tierOf 时是老行为：纯按蓝海分');

  const tiered = rankMarkets(list, {take: 4, tierOf: (rec) => (rec.everydayForm ? 0 : 1)});
  assert.deepEqual(
    tiered.map((x) => x.rec.name),
    ['Scratching Pads', 'Modeling Compounds'],
    '传 tierOf 后日用品形态排前面',
  );
  assert.deepEqual([tiered[0].tier, tiered[1].tier], [0, 1]);
  assert.equal(marketScore(steady).total, steadyScore.total, '蓝海分本身没被改');

  // 分层交错：运动户外只有 tier 1 的 Cricket，不能靠"每行业轮一个"挤回第一圈
  const ranked = [
    {rec: {id: 'p1', direction: '宠物日用'}, tier: 0, score: {total: 53}},
    {rec: {id: 'o1', direction: '办公桌面'}, tier: 0, score: {total: 50}},
    {rec: {id: 'c1', direction: '手工文创'}, tier: 0, score: {total: 48}},
    {rec: {id: 'p2', direction: '宠物日用'}, tier: 0, score: {total: 47}},
    {rec: {id: 's1', direction: '运动户外'}, tier: 1, score: {total: 99}},
    {rec: {id: 'l1', direction: '园艺庭院'}, tier: 1, score: {total: 60}},
  ];
  const order = interleaveByTierThenDirection(ranked).map((x) => x.rec.id);
  assert.deepEqual(order, ['p1', 'o1', 'c1', 'p2', 's1', 'l1'], '先把 tier 0 按行业交错排完，再排 tier 1');
});

test('③ 品级规则：化工料/复数抛货拦下，装化工料的收纳件与宠物车载垫不误伤', () => {
  // v5 里被判成"可做"的 plastisol，以及同类树脂/松香/蜡料
  for (const t of [
    'Eupheng Medium Formula Plastisol for DIY Soft Fishing Lures',
    'Teexpert UV Dip Resin for Wire Flowers, 200g Wide-Mouth Dipping Resin',
    '2.2 Pound Pine Resin Natural Pine Rosin Beeswax Wraps',
    'Thick Modeling Paste 1142 ml / 56.4oz for Acrylic Painting',
    'Soy Wax for Candle Making 10lb',
    'Epoxy Resin Kit 32 oz',
  ]) {
    assert.ok(productVetoReasons(t).includes('刃具喷雾化学品'), `${t.slice(0, 40)}… 是化工料`);
  }
  // 装树脂/蜡料的收纳件卖的是收纳，不是化工料；带环氧涂层的置物架同理
  for (const t of [
    'Resin Storage Organizer Box for Epoxy Resin Supplies, Craft Resin Storage',
    'Epoxy Coated Dish Drying Rack for Kitchen Counter',
  ]) {
    assert.ok(
      !productVetoReasons(t).includes('刃具喷雾化学品'),
      `${t} 不该按化工料拦：${productVetoReasons(t).join('、')}`,
    );
  }

  // 抛货大件以前只认单数，Doormats / Throw Blankets 整类漏过
  for (const t of [
    'Doormats',
    'Throw Blankets for Couch',
    'Area Rugs 5x7',
    'Blackout Curtains for Living Room',
    'Office Chair Mats',
  ]) {
    assert.ok(productVetoReasons(t).includes('抛货大件'), `${t} 是抛货`);
  }
  for (const t of [
    'Blanket Storage Bag',
    'Curtain Rod Brackets',
    'Ottoman Tray',
    'Dresser Drawer Organizer',
    'Bamboo Drawer Organizer',
  ]) {
    assert.ok(!productVetoReasons(t).includes('抛货大件'), `${t} 是轻小件，不该按抛货拦`);
  }

  // 宠物车载垫（Dog Car Seat Cover）被"Dog"误判成动物造型外观专利款
  for (const t of [
    'Dog Car Seat Cover for Back Seat, Hard Bottom Back Seat Extender for Dogs',
    'Center Console Dog Car Seat,Pet Car Seats for Small Dogs,Under 20 lbs',
    'Dog Car Barrier,Car Divider Net for Dogs,Pet Barrier with Organizer',
  ]) {
    assert.equal(designPatentRiskCue(t), null, `${t.slice(0, 36)}… 是真宠物用品，不该报外观专利风险`);
  }
  assert.ok(designPatentRiskCue('Wooden Cat Yarn Bowl, Knitting Bowl with Holes'), '给人类用的猫咪造型木碗照常报风险');
});

test('③ 发现层门禁：类目名命中品级否决（Doormats）与性别泛名（Women）在 0 积分处拦下', () => {
  const doormat = discoveryPreFilter(seedRow('Doormats'), opts);
  assert.equal(doormat.pass, false);
  assert.ok(
    doormat.reasons.some((r) => r.includes('类目名命中品级否决') && r.includes('抛货大件')),
    doormat.reasons.join(' | '),
  );

  const women = discoveryPreFilter(seedRow('Women'), opts);
  assert.equal(women.pass, false, '纯性别名是服装大类');
  assert.ok(women.reasons.some((r) => r.includes('孤立泛名类目')));

  assert.equal(discoveryPreFilter(seedRow('Scratching Pads'), opts).pass, true, '正经日用品形态照常放行');
});

test('④ 流程：非叶子大类在关键词处止步不花走势；出满 3 个出货类目立刻收手；出满 1 个可做不再补抽详情', async () => {
  startRun({label: 'block6-e2e', maxCalls: 80});
  const calls = {market: [], keywords: [], trend: [], sales: [], details: []};
  const steadyPoints = Array.from({length: 12}, (_, i) => ({
    period: `2026-${String(i + 1).padStart(2, '0')}`,
    value: 20000 + i * 200,
  }));
  const mk = (id, name, extra = {}) => ({...seedRow(name, {id}), ...extra});
  const rowsOf = (nodeId, name) =>
    Array.from({length: 6}, (_, i) => ({
      id: `${nodeId}-${i + 1}`,
      title: `Bamboo ${name.replace(/s$/, '')} Tray Style ${i + 1}`,
      price: 29.99,
      salesMonthly: 220 + i * 10,
      salesYearly: 2800,
      reviewCount: 30 + i,
      star: 4.6,
      onlineDate: '2026-04-01',
      subCategories: [{name, nodeId, rankInSub: 120 + i}],
    }));
  // 家居：601 是非叶子大类（词表为空），602/603 是叶子；办公：604；宠物：605
  const cats = {
    601: mk('601', 'Craft & Sewing Supplies Storage', {direction: '手工文创'}),
    602: mk('602', 'Drawer Organizers', {direction: '手工文创'}),
    603: mk('603', 'Shelf Baskets', {direction: '手工文创'}),
    604: mk('604', 'Desk Organizers', {direction: '办公桌面'}),
    605: mk('605', 'Scratching Pads', {direction: '宠物日用'}),
  };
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
      {slug: 'arts-crafts', label: '手工文创', tier: 1},
      {slug: 'office-products', label: '办公桌面', tier: 1},
      {slug: 'pet-supplies', label: '宠物日用', tier: 1},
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
      calls.keywords.push(String(nodeId));
      // 非叶子大类：词表为空（实测 Garden Sculptures / Carts & Stands / Car Travel Accessories / Cricket 都是这样）
      return String(nodeId) === '601'
        ? []
        : [{keyword: 'drawer organizer', searchVolume: 18000, cpc: 0.5, purchaseCvr: 15}];
    },
    async getCategoryTrend(nodeId) {
      calls.trend.push(String(nodeId));
      return {points: steadyPoints};
    },
    async listBestSellers({nodeId, page}) {
      calls.sales.push(`${nodeId}:p${page}`);
      if (page > 1) return {products: [], pageCount: 1};
      const name = cats[String(nodeId)]?.name ?? 'Desk Organizers';
      return {pageCount: 1, products: rowsOf(String(nodeId), name)};
    },
    async getDetail(id) {
      calls.details.push(id);
      // 每个类目前 4 个里只有第 1 个过重量线：出满 1 个可做就不该再补抽后 2 个
      const overweight = !/-1$/.test(id);
      return {id, weightKg: overweight ? 2.4 : 0.4, fulfillmentFee: 4.8, platformFulfilled: true, sellerCountry: 'CN'};
    },
  };

  const outDir = join(tmp, 'block6-e2e-out');
  const rep = await runFlow(outDir, {
    now: new Date('2026-12-03T08:00:00Z'),
    adapter,
    useLocal: false,
    settings: {
      preset: 'selection-low-barrier',
      platform: 'amazon',
      site: 'US',
      usingDefaultDirections: true,
      directions: ['drawer organizer'],
      markets: 8,
      categories: 3,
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

  // 非叶子大类：查了关键词、没查走势、没拉榜，直接记"排除"
  // 顺序（2026-12-03 v6 复盘后改）：有重量上限时薄小形态类目（605 Scratching Pads）先扫，再轮到其他日用品形态——按行业交错：
  // 手工文创 601（词表为空止步）→ 办公 604 → 回到手工文创 602
  assert.deepEqual(
    calls.keywords,
    ['605', '601', '604', '602'],
    '薄小形态 605 先进；手工文创 601 词表为空止步后轮到办公 604，再回到手工文创 602',
  );
  assert.ok(!calls.trend.includes('601'), '非叶子大类不花走势那 1 次调用');
  assert.ok(!calls.sales.some((x) => x.startsWith('601:')), '非叶子大类不拉榜');
  const leaf601 = rep.markets.find((m) => String(m.nodeId) === '601');
  assert.equal(leaf601.status, '排除：无关键词词表');
  assert.match(leaf601.reason ?? '', /非叶子大类/);

  // 出满目标（这条用例显式给 --categories=3；默认目标 2026-12-04 起是 10，见 select-index-only ⑫）就收手：603 没被碰
  assert.deepEqual(calls.market, ['605', '601', '604', '602'], '第 3 个类目出货后本批提前收手，603 不再进');
  assert.ok(!calls.trend.includes('603'));

  // 出够可做就停、不补抽（2026-12-03 夜改成每轮 2 个、出满 1 个可做就停）：每个出货类目头一轮 2 个详情就见分晓，
  // 不再把 4–6 个名额一次花完；也绝不会补抽到第 5 个
  for (const nodeId of ['604', '605', '602']) {
    const n = calls.details.filter((id) => id.startsWith(`${nodeId}-`)).length;
    assert.equal(n, 2, `${nodeId} 头一轮 2 个详情已出 1 个可做，剩下的名额不花（实际 ${n}）`);
  }
  const yielding = new Set(rep.markets.filter((m) => (m.counts?.可做 ?? 0) > 0).map((m) => String(m.nodeId)));
  assert.deepEqual([...yielding].sort(), ['602', '604', '605'], '三个不同类目各出可做品');
  assert.equal((rep.picklist ?? []).filter((p) => p.verdict === '可做').length, 3, '每个类目出 1 个可做，共 3 个');
});

test('④ 入口默认：product_search 默认只拉第 1 页（服务端已筛，第 2 页轮不到查详情）', () => {
  const src = readFileSync(new URL('../programs/select.mjs', import.meta.url), 'utf8');
  assert.match(src, /salesPages:\s*intArg\(args\['sales-pages'\],\s*1\)/, 'select.mjs 的 salesPages 默认值应为 1');
});

test('⑤ 入口默认：老出货类目回锅默认 4 个（2026-12-04 用户定调，原 12：回锅出的多是往轮选过的同一个品，名额大头留给新类目）', () => {
  const src = readFileSync(new URL('../programs/select.mjs', import.meta.url), 'utf8');
  assert.match(src, /fromHistory:\s*intArg\(args\['from-history'\],\s*4\)/, 'select.mjs 的 fromHistory 默认值应为 4');
});
