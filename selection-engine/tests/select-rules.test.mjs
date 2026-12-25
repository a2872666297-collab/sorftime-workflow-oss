// select-rules.test.mjs — 选品纯规则：不联网、不读文件。
// 今天冒烟抓出来的几个误伤（鞋架被判成鞋、Desk Pads 被判成大件家具、英式拼写对不上）都钉在这里。
import test from 'node:test';
import assert from 'node:assert/strict';
import {blacklistReasons} from '../programs/select/category-rules.mjs';
import {looksMultipack, lowReviewHighSales, productVetoReasons} from '../programs/select/product-rules.mjs';
import {
  NARROW,
  adGate,
  applyProductDetails,
  combineRows,
  flagProduct,
  marketScore,
  mergeBoards,
  mergeMarketHistory,
  nameRelevance,
  narrowMarket,
  orderViable,
  pickViable,
  rankMarkets,
  rotateDirections,
  salesPageStartFor,
  seedNumber,
  toRow,
  viabilityOf,
  viabilityScore,
  withBoard,
} from '../programs/select/rules.mjs';
import {NOW, rec, row} from './_select-rules-helpers.mjs';

test('一行榜单：0 价格、-1 销量这类哨兵值记成没采到，真实的 0 条评论保留；1970 年的上架日是哨兵', () => {
  const r = row({price: 0, monthly_sales_volume: -1, rating_count: 0, online_date: '1970-01-01'});
  assert.equal(r.price, null);
  assert.equal(r.salesMonthly, null);
  assert.equal(r.reviewCount, 0);
  assert.equal(r.ageMonths, null);
  assert.deepEqual(r.subCategories, [{name: 'Storage Bins', nodeId: '1001', rankInSub: 250}]);
});

test('合并多张词榜：同一个 ASIN 只留一条，记下它在每张榜的名次，bestRank 取最好的', () => {
  const rows = mergeBoards(
    [
      {name: 'w1', products: [rec('A'), rec('B')]},
      {name: 'w2', products: [rec('B'), rec('C')]},
    ],
    NOW,
  );
  assert.deepEqual(
    rows.map((r) => [r.id, r.bestRank, r.boardCount]),
    [
      ['A', 1, 1],
      ['B', 1, 2],
      ['C', 2, 1],
    ],
  );
  assert.deepEqual(rows[1].boards, [
    {name: 'w1', rank: 2},
    {name: 'w2', rank: 1},
  ]);
});

test('机会榜与畅销榜合并：同一个 ASIN 只留一条，来源与两路的名次都记下', () => {
  const index = mergeBoards([{name: 'w1', products: [rec('A')]}], NOW);
  const sales = [rec('A'), rec('B')].map((p, i) => ({...toRow(p, i + 1, NOW), source: 'sales'}));
  const out = combineRows(index, sales);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0].sources, ['index', 'sales']);
  assert.equal(out[0].salesRank, 1);
  assert.equal(out[0].bestRank, 1);
  assert.deepEqual(out[1].sources, ['sales']);
});

test('合并时行没带榜也不崩：发现层的行和补拉的词榜行是同一个 ASIN → 合成一条、两张榜的名次都留着（2026-12-04 真跑里 3 个类目这么丢的）', () => {
  // 发现层按方向词捞到的行：带上"哪个词的榜、第几位"，形状与词榜行一致
  const found = withBoard(toRow(rec('A'), 3, NOW), '隐赚榜「hook」', 3);
  assert.deepEqual(found.boards, [{name: '隐赚榜「hook」', rank: 3}]);
  assert.equal(found.board, '隐赚榜「hook」');
  assert.equal(found.bestRank, 3);
  assert.equal(found.boardCount, 1);
  // 同一个 ASIN 又出现在补拉的词榜上
  const again = mergeBoards([{name: 'wall hooks', products: [rec('A')]}], NOW);
  const out = combineRows([found, ...again], []);
  assert.equal(out.length, 1, '同一个 ASIN 只留一条');
  assert.deepEqual(out[0].boards, [
    {name: '隐赚榜「hook」', rank: 3},
    {name: 'wall hooks', rank: 1},
  ]);
  assert.equal(out[0].bestRank, 1);
  assert.equal(out[0].boardCount, 2);
  // 顺序反过来也一样
  const flipped = combineRows([...again, found], []);
  assert.equal(flipped.length, 1);
  assert.equal(flipped[0].boardCount, 2);
  // 完全没带 boards 字段的行（老形状 / 月销榜行）互相撞上，也不许崩
  const legacy = [toRow(rec('B'), 1, NOW), toRow(rec('B'), 2, NOW)];
  const out2 = combineRows(legacy, [toRow(rec('B'), 7, NOW)]);
  assert.equal(out2.length, 1);
  assert.deepEqual(out2[0].boards, []);
  assert.deepEqual(out2[0].sources, ['index', 'sales']);
  assert.equal(out2[0].salesRank, 7);
  // 真跑崩的那种形状：第一条行完全没带 boards，第二条行带着词榜的 boards
  const crashed = combineRows([toRow(rec('C'), 2, NOW), ...mergeBoards([{name: 'x', products: [rec('C')]}], NOW)], []);
  assert.equal(crashed.length, 1);
  assert.deepEqual(crashed[0].boards, [{name: 'x', rank: 1}]);
});

test('类目黑名单看核心名词：每一段的核心名词都算，泛词尾巴不算，真该剔的照样剔', () => {
  const ok = [
    'Desk Organizers & Accessories',
    'Desk Pads',
    'Shelf Brackets',
    'Picture Ledges',
    'Tool Cases & Boxes',
    'Shoe Racks',
    'Laundry Hampers',
    'Spice Racks',
    'Shoe Organiser',
    'Accessories Organiser',
    'Plant Stands',
    'Pot Lid Holders',
  ];
  for (const name of ok) assert.deepEqual(blacklistReasons(name), [], name);
  const bad = [
    ['Cell Phone Basic Cases', '型号适配电子配件'],
    ['Laptop Sleeves', '型号适配电子配件'],
    ['Cupboards & Cabinets', '大件家具家电'],
    ['Refrigerator Replacement Filters', '型号适配电子配件'],
    ['LED Desk Lamps', '带电电池照明电子'],
    ["Kids' Water Bottles", '食品接触餐具炊具'],
  ];
  for (const [name, reason] of bad)
    assert.ok(
      blacklistReasons(name).includes(reason),
      `${name} 应因「${reason}」被剔，实际 ${JSON.stringify(blacklistReasons(name))}`,
    );
  // 强、弱两条同时命中只记一次
  assert.deepEqual(blacklistReasons('TV Screen Protectors'), ['型号适配电子配件']);
});

test('品级黑名单按标题判：鞋架不是鞋，跑鞋才是；电动/儿童/手机壳剔，宠物玩具豁免"儿童"', () => {
  assert.deepEqual(productVetoReasons('3-Tier Shoe Rack Storage Organizer'), []);
  assert.deepEqual(productVetoReasons('Shoe Storage Box for Closet'), []);
  assert.deepEqual(productVetoReasons("Men's Running Shoes"), ['成衣鞋包']);
  assert.ok(productVetoReasons('Rechargeable LED Desk Lamp with USB').includes('带电电池照明电子'));
  assert.ok(productVetoReasons('Kids Water Bottle with Straw').includes('儿童婴幼儿'));
  assert.deepEqual(productVetoReasons('Dog Chew Toys for Aggressive Chewers'), []);
  assert.ok(productVetoReasons('for iPhone 15 Pro Case Clear').includes('型号适配电子配件'));
  assert.equal(looksMultipack('Set of 4 Quilted Storage Baskets'), true);
});

test('方向词与类目名的相关性：各段都看、英式拼写归一、整串包含另算', () => {
  assert.equal(nameRelevance('desk organizer', 'Desk Organizers & Accessories').shared, 2);
  assert.equal(nameRelevance('desk organizer', 'Wrenches').shared, 0);
  assert.equal(nameRelevance('shoe rack', 'Storage Holders & Racks').shared, 1, '& 后面那段也要看');
  assert.equal(nameRelevance('desk organizer', 'Accessories Organiser').shared, 1, 'Organiser = Organizer');
  assert.equal(nameRelevance('coasters', 'Coasters').phrase, 1);
});

// marketScore 之前一个测试都没有——一个直接决定排序的函数没有测试，是这次补上的原因。
// 2026-11-27 把「进入余量」并进可进入性那一项（20+10+10 → 15+10+5+10），这里锁住它的方向和边界。
test('蓝海分：进入余量高的类目可进入性分更高，总分不超过 100', () => {
  const marketHeadroom = (headroom) => ({
    demand: {avgPrice: 20, monthlySalesVolume: 20000},
    competition: {
      top3BrandShare: 30,
      amazonOwnedShare: 0,
      avgReviewCount: 300,
      newProduct3mShare: 20,
      reviewHeadroomPct: headroom,
    },
  });
  const sealed = marketScore(marketHeadroom(6.4));
  const tight = marketScore(marketHeadroom(19.3));
  const open = marketScore(marketHeadroom(41.6));

  // 余量越高，entry 分越高（其它输入完全一样，只动这一个）
  assert.ok(sealed.parts.entry < tight.parts.entry, `被焊死(${sealed.parts.entry}) 应低于 偏紧(${tight.parts.entry})`);
  assert.ok(tight.parts.entry < open.parts.entry, `偏紧(${tight.parts.entry}) 应低于 松(${open.parts.entry})`);
  assert.ok(sealed.total < open.total);

  // 边界：5% 以下拿 0 分，35% 以上拿满 10 分
  assert.equal(
    marketScore(marketHeadroom(0)).parts.entry,
    marketScore(marketHeadroom(5)).parts.entry,
    '5% 以下都该是同一档底',
  );
  assert.ok(
    marketScore(marketHeadroom(41.6)).parts.entry - marketScore(marketHeadroom(6.4)).parts.entry > 5,
    '两端差距要够大，否则排序等于没改',
  );
  for (const s of [sealed, tight, open]) assert.ok(s.total <= 100 && s.total >= 0);

  // 四项权重合计仍是 100 分上限（40 的可进入性没变，只是内部重新分配）
  assert.equal(sealed.max, 100);
});

test('蓝海分：进入余量没采到时不崩，按其它项照常算（缺数据不补 0 冒充"被焊死"）', () => {
  const base = {
    demand: {avgPrice: 20, monthlySalesVolume: 20000},
    competition: {top3BrandShare: 30, amazonOwnedShare: 0, avgReviewCount: 300, newProduct3mShare: 20},
  };
  const missing = marketScore({...base, competition: {...base.competition, reviewHeadroomPct: null}});
  const zero = marketScore({...base, competition: {...base.competition, reviewHeadroomPct: 0}});
  // 两者都拿 0 分（与其它缺数据项一致），但都要给出完整结构而不是抛错
  assert.equal(missing.parts.entry, zero.parts.entry);
  assert.equal(typeof missing.total, 'number');
  assert.equal(Number.isNaN(missing.total), false);
});

test('验市场：逐条判，缺数据记未知，不当通过也不当不满足；退货率 0 当没采到', () => {
  const r = narrowMarket(
    {
      name: 'Storage Bins',
      demand: {avgPrice: 20, monthlySalesVolume: 5000},
      competition: {top3BrandShare: 20},
      quality: {returnRate: 0},
    },
    [],
    NARROW.market,
  );
  assert.equal(r.status, '候选');
  assert.deepEqual(
    r.pass.map((x) => x.label),
    ['均价', '类目月销', 'Top3 品牌份额'],
  );
  assert.deepEqual(r.fail, []);
  assert.ok(r.unknown.some((x) => x.label === '退货率'));
  assert.ok(r.unknown.some((x) => x.label === 'Top3 产品份额'));
});

// 这条盯的是"判定项必须在 items 之前算"：写在 items 之后等于死代码——
// 真跑预设 19 时一个 6.4%（被焊死）的类目照样显示"满足"。
// 所以这里不只断言"预设带了 headroomMin"，还要断言"这条线真的进了 pass/fail"。
test('进入余量：设了 headroomMin 就要真的进判定，被焊死的类目要判不满足', () => {
  const marketRec = (pct) => ({
    name: 'Shower Caddies',
    demand: {avgPrice: 20, monthlySalesVolume: 5000},
    competition: {top3BrandShare: 20, reviewHeadroomPct: pct},
  });

  // 默认不设 = 不判：被焊死也不出现在 fail 里
  const off = narrowMarket(marketRec(6.4), [], {...NARROW.market, headroomMin: null});
  assert.equal(
    off.fail.some((x) => x.label === '进入余量'),
    false,
    '默认档不许凭空多出一条判据',
  );
  assert.equal(off.headroom.judged, false);
  assert.equal(off.headroom.pct, 6.4, '即便不判，也要把数带到报告里');

  // 设了就要判：6.4% 低于 10% → 不满足
  const on = narrowMarket(marketRec(6.4), [], {...NARROW.market, headroomMin: 10});
  const item = on.fail.find((x) => x.label === '进入余量');
  assert.ok(item, '设了 headroomMin 就必须出现在不满足里，否则就是死代码');
  assert.match(item.detail, /6\.4% 低于 10%/);
  assert.equal(on.headroom.judged, true);

  // 达到线的照常通过
  const good = narrowMarket(marketRec(24.5), [], {...NARROW.market, headroomMin: 10});
  assert.ok(good.pass.some((x) => x.label === '进入余量'));

  // 数据没采到 = 未知，不许当通过、也不许补 0
  const missing = narrowMarket({name: 'X', demand: {}, competition: {}}, [], {...NARROW.market, headroomMin: 10});
  assert.ok(missing.unknown.some((x) => x.label === '进入余量'));
});

test('验市场：不满足的条件逐条写原因，金额符号跟 narrow.symbol 走；新品占比没取到时用榜内占比代理；踩禁区只标待确认', () => {
  const r = narrowMarket({name: 'Storage Bins', demand: {avgPrice: 80}, competition: {top3BrandShare: 70}}, [], {
    ...NARROW.market,
    symbol: 'S$',
  });
  assert.equal(r.fail.find((x) => x.label === '均价').detail, 'S$80 不在 15–40');
  assert.equal(r.fail.find((x) => x.label === 'Top3 品牌份额').detail, '70% 超过 45%');
  // 代理：榜内 10 个品里 2 个是近 3 个月上架 → 20%
  const members = Array.from({length: 10}, (_, i) => ({ageMonths: i < 2 ? 1 : 30}));
  const p = narrowMarket({name: 'X', demand: {}, competition: {}}, members, NARROW.market);
  assert.equal(p.poolNewShare, 20);
  assert.ok(p.pass.some((x) => x.label === '榜内近 3 个月上架占比（代理）' && x.value === 20));
  assert.equal(narrowMarket({name: 'Baby Bath Toys'}, [], NARROW.market).status, '禁区待确认');
  assert.equal(narrowMarket(null, [], NARROW.market).status, '未取到');
});

test('品级收窄只打标不删行：满足、不满足、未知分开列，备注点出新手友好与捆绑套餐', () => {
  const f = flagProduct(row({rating_count: 80}), {avgPrice: 40});
  assert.deepEqual(f.meet, ['售价', '评论数', '月销', '评分', '上架月数']);
  assert.ok(f.notes.some((n) => n.includes('新手友好')));
  const b = flagProduct(row({price: 10, ratings: 3.5}), {avgPrice: 30});
  assert.ok(b.notes.some((n) => n.includes('捆绑套餐')));
  const u = flagProduct(row({monthly_sales_volume: -1}), {});
  assert.ok(u.unknown.includes('月销没采到'));
});

test('可做判定：硬线→不做，需要人看的→待核，其余→可做，原因逐条写出', () => {
  const ok = viabilityOf(row({}), {adShare: 0.2});
  assert.equal(ok.verdict, '可做');
  const hard = viabilityOf(row({monthly_sales_volume: 50, price: 80, rating_count: 900, ratings: 3.2}));
  assert.equal(hard.verdict, '不做');
  assert.deepEqual(hard.hard, ['月销 50 低于 100', '售价 $80 不在 15–40', '评论 900 超过 500', '评分 3.2 低于 4']);
  const pending = viabilityOf(row({online_date: '2026-10-20'}));
  assert.equal(pending.verdict, '待核');
  assert.ok(pending.pending.some((x) => x.includes('需求还没验证')));
});

test('可做判定的开关：平台没有广告数据不算待核；月销售额线可关；没有子类目名次只按评论判；金额符号跟币种走', () => {
  assert.ok(viabilityOf(row({})).pending.includes('广告费占售价比算不出'), '默认要求广告数据');
  assert.ok(!viabilityOf(row({}), {requireAdShare: false}).pending.includes('广告费占售价比算不出'));
  const cheap = row({price: 10, monthly_sales_volume: 100});
  assert.ok(viabilityOf(cheap).hard.some((x) => x.includes('月销售额')));
  assert.ok(
    !viabilityOf(cheap, {
      narrow: {...NARROW.product, priceMin: null, priceMax: null, revenueMin: null, requireAdShare: false},
    }).hard.some((x) => x.includes('月销售额')),
  );
  const low = row({rating_count: 50, sub_category: []});
  assert.equal(viabilityOf(low, {requireAdShare: false}).hidden.pass, null, '没有名次、默认要求名次 → 判不了');
  assert.equal(
    viabilityOf(low, {requireAdShare: false, rankKnown: false}).hidden.pass,
    true,
    '平台不给名次 → 只按评论判',
  );
  assert.equal(
    viabilityOf(low, {requireAdShare: false, rankKnown: false}).notes[0],
    '评论少（平台不给子类目名次，"未进 Top100"没判）',
  );
  assert.ok(
    viabilityOf(row({price: 80}), {requireAdShare: false, narrow: {...NARROW.product, symbol: 'S$'}}).hard.includes(
      '售价 S$80 不在 15–40',
    ),
  );
});

test('单品事实贴到行上：履约费占售价超线只提醒（2026-12-04 用户定调），重量/最长边只标待核，不走平台履约的只记一笔', () => {
  const details = new Map([
    ['A1', {platformFulfilled: true, fulfillmentFee: 8, weightKg: 3, dimsCm: [60, 10, 10]}],
    ['B2', {platformFulfilled: false, fulfillmentFee: null}],
  ]);
  const [a, b] = applyProductDetails([row({}), row({asin: 'B2'})], details);
  assert.equal(a.fulfillmentShare, 0.4);
  assert.equal(a.maxSideCm, 60);
  const va = viabilityOf(a, {requireAdShare: false});
  // 以前是硬线判不做；小件的配送费有地板价，这条该进"算账"，不在初筛拦路
  assert.ok(!va.hard.some((x) => x.includes('履约费占售价')), JSON.stringify(va.hard));
  assert.ok(
    va.notes.some((x) => x.includes('履约费占售价 40%')),
    JSON.stringify(va.notes),
  );
  assert.equal(va.feeHeavy, true);
  assert.ok(va.pending.some((x) => x.includes('头程要单独核')));
  assert.ok(va.pending.some((x) => x.includes('最长边 60cm')));
  // 自发货没有履约费：算不出占比就照实写"没核"，只记一笔（以前压待核）
  const vb = viabilityOf(b, {requireAdShare: false});
  assert.ok(
    vb.notes.some((x) => x.includes('不走平台履约')),
    JSON.stringify(vb.notes),
  );
  assert.ok(!vb.pending.some((x) => x.includes('履约费')), JSON.stringify(vb.pending));
});

test('广告费闸：只有整个价格带都做不出来才否掉市场；均价付不起但贵品付得起就放行', () => {
  // CPC $1.13 ÷ 3.61% = 每单 $31.3，要付得起至少卖 $62.6 → 超过 $40 上限，整个类目没戏
  const hopeless = adGate({cpc: 1.13, cvr: 3.61, price: 17, maxShare: 0.5, priceCeiling: 40});
  assert.equal(hopeless.hopeless, true);
  assert.equal(hopeless.minPrice, 62.6);
  // 每单广告费 $15：均价 $17 付不起（88%），但 $40 的品付得起（37.5%）→ 不否掉整个类目
  const tight = adGate({cpc: 0.9, cvr: 6, price: 17, maxShare: 0.5, priceCeiling: 40});
  assert.equal(tight.hopeless, false);
  assert.equal(tight.pass, false, '均价 17 付不起');
  assert.equal(tight.minPrice, 30);
  assert.equal(adGate({cpc: 0.9, cvr: 6, price: 40, maxShare: 0.5}).pass, true, '$40 的品付得起');
  assert.equal(adGate({cpc: null, cvr: 6}).pass, null, '缺数据不判');
});

test('低评高销：评论 ≤300 且未进子类目 Top100', () => {
  assert.equal(lowReviewHighSales(row({rating_count: 100, sub_category: [['X', '1', 250]]})).pass, true);
  assert.equal(lowReviewHighSales(row({rating_count: 100, sub_category: [['X', '1', 80]]})).pass, false);
  assert.equal(lowReviewHighSales(row({rating_count: 400, sub_category: [['X', '1', 250]]})).pass, false);
  assert.equal(lowReviewHighSales(row({rating_count: 100, sub_category: []})).pass, null);
});

test('可做排序与取一批：先看判定，同档里没做过的在前，再按可做分；不做的不取，同品型最多 N 个', () => {
  const item = (id, verdict, score, seen = false, productType = null) => ({
    verdict,
    score,
    row: {id, rank: 1, seenBefore: seen ? {times: 1} : null, tag: productType ? {productType} : null},
  });
  const list = [
    item('x', '可做', 90, true),
    item('y', '待核', 99),
    item('z', '可做', 50),
    item('w', '可做', 80, false, '杯垫'),
    item('v', '可做', 70, false, '杯垫'),
  ].sort(orderViable);
  assert.deepEqual(
    list.map((x) => x.row.id),
    ['w', 'v', 'z', 'x', 'y'],
    '可做档里没做过的在前，再按分；待核排在可做后面',
  );
  assert.deepEqual(
    pickViable(list, {count: 5, maxPerType: 1}).map((x) => x.row.id),
    ['w', 'z', 'x', 'y'],
    'v 是第二个杯垫，跳过；待核的照取',
  );
  assert.deepEqual(
    pickViable([...list, item('q', '不做', 100)]).map((x) => x.row.id),
    ['w', 'v', 'z', 'x', 'y'],
    '不做的永远不取，默认同品型最多 3 个',
  );
  assert.equal(
    viabilityScore(row({}), {requireAdShare: false}) >
      viabilityScore(row({rating_count: 400}), {requireAdShare: false}),
    true,
    '评论少的分高',
  );
});

test('换批：同种子可复现，换种子换一批；畅销榜起页知道总页数后在整段里轮换，未知时最多从第 4 页起', () => {
  const words = Array.from({length: 30}, (_, i) => `w${i}`);
  assert.deepEqual(rotateDirections(words, {seed: 's1', take: 8}), rotateDirections(words, {seed: 's1', take: 8}));
  assert.notDeepEqual(rotateDirections(words, {seed: 's1', take: 8}), rotateDirections(words, {seed: 's2', take: 8}));
  assert.notEqual(seedNumber('a'), seedNumber('b'));
  for (let i = 0; i < 50; i += 1) {
    assert.ok(
      salesPageStartFor({nodeId: 'n', seed: String(i)}) >= 1 && salesPageStartFor({nodeId: 'n', seed: String(i)}) <= 4,
    );
    const p = salesPageStartFor({nodeId: 'n', seed: String(i), knownPageCount: 30});
    assert.ok(p >= 1 && p <= 24);
  }
});

test('选类目看战绩：出得到品的加权、掏空的降权、已排除的 7 天内直接跳过；战绩合并累加', () => {
  const mk = (id, total) => ({rec: {id, name: id}, score: {total}});
  const history = {
    1: {viable: 5, picked: 1},
    2: {viable: 0, picked: 10},
    3: {excludedDay: '2026-11-23', status: '排除：退货率高'},
  };
  const out = rankMarkets([mk('1', 40), mk('2', 40), mk('3', 99), mk('4', 40)], {
    take: 3,
    history,
    day: '2026-11-25',
    excludeDays: 7,
  });
  assert.deepEqual(
    out.map((x) => x.rec.id),
    ['1', '4', '2'],
    '3 在 7 天内被排除过，直接跳过；1 因出过品加权，2 因掏空降权',
  );
  // 老出货类目要排在没查过的前面（2026-12-04 真跑：以前出过 1 个可做、累计出过 60 个待核的类目被倒扣到没查过的后面）
  const hist2 = {
    proven: {viable: 1, picked: 60, runs: 16},
    flop: {viable: 0, picked: 44, runs: 13, day: '2026-11-24'},
    newOne: {},
  };
  const out2 = rankMarkets([mk('newOne', 0), mk('flop', 0), mk('proven', 0)], {
    take: 3,
    history: hist2,
    day: '2026-11-25',
    excludeDays: 7,
  });
  assert.deepEqual(
    out2.map((x) => x.rec.id),
    ['proven', 'newOne', 'flop'],
    '出过可做的最前，没查过的居中，查过却空手的最后',
  );
  assert.ok(out2[0].weight > out2[1].weight && out2[1].weight > out2[2].weight);
  const merged = mergeMarketHistory(
    {1: {viable: 5, picked: 2, runs: 1}},
    [{nodeId: '1', viable: 3, picked: 1, status: '候选', salesPages: 12}],
    {day: '2026-11-25'},
  );
  assert.equal(merged['1'].viable, 3, '可做数按最新覆盖');
  assert.equal(merged['1'].picked, 3, '已出数累加');
  assert.equal(merged['1'].runs, 2);
});

test('--fresh-first：没扫过的 → 扫过没出货的 → 出过可做的，排在形态层前面（要的是新品）；分数不动、只排先后', () => {
  const mk = (id, total) => ({rec: {id, name: id}, score: {total}});
  const hist = {
    proven: {viable: 1, picked: 60, runs: 16, day: '2026-11-20'},
    seen: {viable: 0, picked: 2, day: '2026-11-20'},
    newOne: {},
  };
  const list = [mk('proven', 0), mk('seen', 0), mk('newOne', 0)];
  const base = {take: 3, history: hist, day: '2026-11-25', excludeDays: 7};
  const dflt = rankMarkets(list, base);
  assert.deepEqual(
    dflt.map((x) => x.rec.id),
    ['proven', 'newOne', 'seen'],
    '默认不开：老出货类目在前',
  );
  const fresh = rankMarkets(list, {...base, freshFirst: true});
  assert.deepEqual(
    fresh.map((x) => x.rec.id),
    ['newOne', 'seen', 'proven'],
    '开了：没扫过的最前，扫过没出货的居中，出过可做的最后',
  );
  assert.equal(
    fresh.find((x) => x.rec.id === 'proven').weight,
    dflt.find((x) => x.rec.id === 'proven').weight,
    '只排先后，不改分',
  );
  // 新旧先于形态层：老类目形态再好也排在后面（2026-12-04 真跑：老类目都在"轻小件"层，按形态先比就把它们又排回了最前）
  const tiers = {proven: 0, newOne: 2, seen: 2};
  const tiered = rankMarkets(list, {...base, freshFirst: true, tierOf: (cat) => tiers[cat.id]});
  assert.deepEqual(
    tiered.map((x) => x.rec.id),
    ['newOne', 'seen', 'proven'],
    '开了 --fresh-first：新旧先比，形态层只在新旧相同的类目之间比',
  );
  assert.deepEqual(
    rankMarkets(list, {...base, tierOf: (cat) => tiers[cat.id]}).map((x) => x.rec.id),
    ['proven', 'newOne', 'seen'],
    '不开时照旧：形态层先比',
  );
});
