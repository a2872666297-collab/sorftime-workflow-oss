// tests/blueocean-signals.test.mjs — 蓝海"看货信号"：类目风险、单品风险、走势、认证、审核（全离线，0 积分）
//
// 为什么盯（2026-12-11 用户定调"全部补"）：这些数据接口早就给了，蓝海只用了其中几项。
// 补的时候最容易犯的错是：缺数据当 0、把平台回重复的数当两个证据、把认证提示写成否决。
import test from 'node:test';
import {readBlueoceanSource} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {
  marketSignals,
  productRowSignals,
  productRiskOf,
  trendSignalOf,
  patentCountriesFor,
  certificationFor,
  categoryGatingOf,
  ipChecklistLines,
  lifeMonthlyAvg,
  MARKET_SIGNAL_LINES,
} from '../programs/blueocean/signals.mjs';
import {
  signalTableLines,
  certificationLines,
  buyerVoiceLines,
  sameGoodsImageLines,
  ipChecklistBlock,
  productRiskCount,
  patentImageLines,
} from '../programs/blueocean/report.mjs';
import {readFile} from 'node:fs/promises';

test('类目信号：退货率超线要报，缺数据写"没采到"不当 0', () => {
  const high = marketSignals({category: 'Home & Kitchen', returnRate: 20});
  assert.ok(high.risks.some((r) => /退货率 20%/.test(r)));
  const missing = marketSignals({category: 'Home & Kitchen', returnRate: null});
  assert.ok(!missing.risks.some((r) => /退货率/.test(r)));
  assert.ok(missing.notes.some((n) => /退货率没采到/.test(n)));
});

test('类目信号：平台自营超线要报', () => {
  const r = marketSignals({amazonOwnedShare: MARKET_SIGNAL_LINES.amazonOwnedMaxPct});
  assert.ok(r.risks.some((x) => /平台自营/.test(x)));
});

test('类目信号：前三品牌和前三产品是同一个数时不重复报', () => {
  const same = marketSignals({top3ProductShare: 70, top3BrandShare: 70});
  assert.equal(same.metrics.top3BrandDistinct, false);
  assert.ok(!same.risks.some((x) => /前三品牌/.test(x)), '同一个数不能当第二个证据');
  const distinct = marketSignals({top3ProductShare: 30, top3BrandShare: 70});
  assert.equal(distinct.metrics.top3BrandDistinct, true);
  assert.ok(distinct.risks.some((x) => /前三品牌/.test(x)));
});

test('类目信号：新品占比过低要报，规则在同一条线上', () => {
  const r = marketSignals({newProduct3mShare: MARKET_SIGNAL_LINES.newProductMinPct - 1});
  assert.ok(r.risks.some((x) => /新品/.test(x)));
  const ok = marketSignals({newProduct3mShare: MARKET_SIGNAL_LINES.newProductMinPct + 10});
  assert.ok(!ok.risks.some((x) => /新品/.test(x)));
});

test('类目死水硬门（2026-12-22）：平均评论高 + 新品严格 0% 才判；1% 不算、缺任一项不判', () => {
  const lines = MARKET_SIGNAL_LINES;
  const dead = marketSignals({
    avgReviewCount: lines.deadWaterAvgReviews,
    newProduct3mShare: lines.deadWaterNewSharePct,
  });
  assert.ok(dead.deadWater, '两项同时过线要判死水');
  assert.match(dead.deadWater, /老链接焊死/);
  assert.equal(lines.deadWaterNewSharePct, 0, '与 select 同源：严格 0% 新品才算死水');
  assert.ok(!dead.risks.includes(dead.deadWater), '死水是硬门，不进 risks（避免与硬门文案重复）');
  // 2026-12-03 已回滚的“≤1% 一刀切”不能回来：1% 与 0.82% 都不算死水
  assert.equal(marketSignals({avgReviewCount: 4229, newProduct3mShare: 1}).deadWater, null);
  assert.equal(marketSignals({avgReviewCount: 3527, newProduct3mShare: 0.82}).deadWater, null);

  // 美国站日常类目常态：评论不高、但新品占比也低 → 只提示，不判死水
  const normal = marketSignals({avgReviewCount: 600, newProduct3mShare: 0.67});
  assert.equal(normal.deadWater, null);
  // 评论高但新品还有量 → 不死
  const alive = marketSignals({avgReviewCount: 4000, newProduct3mShare: 8});
  assert.equal(alive.deadWater, null);
  // 缺数据：判不了就不判，不当 0
  assert.equal(marketSignals({avgReviewCount: null, newProduct3mShare: 0}).deadWater, null);
  assert.equal(marketSignals({avgReviewCount: 5000, newProduct3mShare: null}).deadWater, null);
});

test('单品信号：buybox 是亚马逊要报，跟卖/变体/原价/价差按线报', () => {
  const sig = productRowSignals(
    {
      price: 30,
      list_price: 45,
      coupon: 5,
      buybox_seller: 'Amazon',
      seller_count: 12,
      variation_count: 7,
      monthly_sales_volume: 120,
      subcategory_rank: 500,
      a_plus: false,
      has_video: false,
    },
    {categoryAvgPrice: 20},
  );
  assert.equal(sig.amazonBuybox, true);
  assert.equal(sig.listPriceGapPct, 50);
  assert.equal(sig.priceVsMarketPct, 50);
  const {risks, notes} = productRiskOf(sig);
  assert.equal(risks.length, 5, risks.join('；'));
  assert.ok(risks.some((r) => /buybox 是亚马逊/.test(r)));
  assert.ok(risks.some((r) => /跟卖 12 个/.test(r)));
  assert.ok(risks.some((r) => /7 个变体/.test(r)));
  assert.ok(risks.some((r) => /原价比现价高 50%/.test(r)));
  assert.ok(risks.some((r) => /赛道均价高 50%/.test(r)));
  assert.ok(notes.some((n) => /coupon/.test(n)));
});

test('单品信号：干净的品不硬凑风险，null 不当 0', () => {
  const sig = productRowSignals(
    {price: 30, buybox_seller: 'EZVERY', seller_count: 1, variation_count: 3, monthly_sales_volume: 110, a_plus: true},
    {categoryAvgPrice: 31, ageMonths: 3},
  );
  const {risks} = productRiskOf(sig);
  assert.deepEqual(risks, []);
  const unknown = productRowSignals({});
  assert.equal(unknown.priceVsMarketPct, null);
  assert.equal(unknown.sellerCount, null);
  assert.deepEqual(productRiskOf(unknown).risks, []);
});

test('上架后月均用走势完整月，不拿榜上月销 ÷ 月数（两个字段窗口不一样）', () => {
  const pts = [
    {period: '202610', value: 100},
    {period: '202611', value: 120},
  ];
  assert.equal(lifeMonthlyAvg(pts, {onlineDate: '2026-10-14'}), 120, '上架当月不完整就剔掉');
  assert.equal(lifeMonthlyAvg(pts, {onlineDate: '2026-10-01'}), 110, '上架当月完整就参与');
  assert.equal(lifeMonthlyAvg([], {onlineDate: '2026-10-01'}), null);
  assert.equal(
    lifeMonthlyAvg([{period: '202612', value: 50}], {onlineDate: '2026-12-10'}),
    null,
    '只剩当月口径的不完整月，判不了',
  );
});

test('走势：同比优先；没有同比用环比；都没有判不了；掉量要标出来', () => {
  assert.equal(trendSignalOf({yoy: 12, qoq: -5, points: 14}).declining, false);
  assert.equal(trendSignalOf({yoy: -8, qoq: 5, points: 14}).declining, true);
  assert.equal(trendSignalOf({yoy: null, qoq: -6, points: 6}).basis, '近 3 个月环比');
  assert.equal(trendSignalOf({yoy: null, qoq: -6, points: 6}).declining, true);
  const unknown = trendSignalOf({yoy: null, qoq: null, points: 3});
  assert.equal(unknown.declining, false);
  assert.equal(unknown.basis, null);
});

test('专利国别跟站点走：美国查 US，英德查本国 + EPO', () => {
  assert.deepEqual(patentCountriesFor('US'), ['US']);
  assert.deepEqual(patentCountriesFor('GB'), ['GB', 'EP']);
  assert.deepEqual(patentCountriesFor('DE'), ['DE', 'EP']);
});

test('认证：美国站按认证矩阵，不把 pending 当结论', () => {
  const r = certificationFor({title: 'Wooden Puzzle Toy for Toddlers', category: 'Toys & Games', site: 'US'});
  assert.equal(r.kind, 'us');
  assert.ok(r.hard.length + r.soft.length > 0);
  assert.match(r.text, /认证：/);
});

test('认证：英德站按非美国合规知识，只把 official 写成硬线', () => {
  const de = certificationFor({title: 'Silicone Spatula', category: 'Kitchen & Dining', site: 'DE'});
  assert.equal(de.kind, 'non-us');
  assert.ok(de.hard.length > 0);
  assert.match(de.text, /硬线/);
});

test('认证硬门：家纺只是 FTC 标签提醒，不进 hard，不能拿它淘汰', () => {
  const blanket = certificationFor({title: 'Wool Blanket', category: 'Bed Throws', site: 'US'});
  assert.deepEqual(blanket.hard, [], '毯子没有认证硬线');
  assert.ok(
    blanket.soft.some((x) => /家纺/.test(x)),
    '家纺标签仍要提示',
  );
  assert.match(blanket.text, /标签义务/);

  const tee = certificationFor({title: 'Cotton T-Shirt for Men', category: 'Apparel', site: 'US'});
  assert.ok(
    tee.hard.some((x) => /服装用纺织品/.test(x)),
    '真服装仍在认证硬门',
  );
});

test('认证硬门：上一轮被纺织标签误杀的 72 条，现在的 hard 里不再有这条线', async () => {
  const fx = JSON.parse(
    await readFile(new URL('./fixtures/textile-cert-gate-2026-12-19.json', import.meta.url), 'utf8'),
  );
  for (const row of fx.rows) {
    const r = certificationFor({title: row.title, category: row.market, site: 'US'});
    assert.deepEqual(r.hard, [], `${row.asin} ${row.market} 不该再有认证硬线（含猫玩具/植物标签等误命中）`);
  }
});

test('认证硬门：真服装带功能描述也不能被反证误杀，带包/带钩的真家纺仍提醒', () => {
  const positives = [
    ['Women’s Waterproof Ski Jacket with Storage Pockets', ''],
    ['Womens Fleece Hoodie with Hanger Loop', ''],
    ['Women’s Winter Scarf ... Winter Accessories for Women', ''],
    ['Womens Cotton T-Shirt, Easy Cleaning Stain Resistant', ''],
    ['Mens Swim Board Shorts with Mesh Lining', ''],
    ['Mens Cotton Crew Neck Tee', 'Clothing'],
    ['Christmas Stocking Stuffers for Women Cozy Fuzzy Socks', 'Socks'],
    ['Womens Athletic Hoodie with Hanger Loop and Hooks', 'Apparel'],
    ['Girls Halloween Costume Dress with Costume Jewelry', 'Costumes'],
    ['Mens Golf Polo Shirt, Funny Golf Tees Graphic', 'Clothing'],
    [
      'Golf Gifts For Women - Funny Golf Accessories, Golfer Socks For Girl - Stocking Stuffers, Christmas Gift',
      "Women's Fashion",
    ],
  ];
  for (const [title, category] of positives) {
    const r = certificationFor({title, category, site: 'US'});
    assert.ok(
      r.hard.some((x) => /服装用纺织品/.test(x)),
      `${title} 仍是服装硬线`,
    );
  }
  for (const title of ['Waterproof Picnic Blanket ... with Carry Bag', 'Bath Towel Set with Hooks']) {
    const r = certificationFor({title, site: 'US'});
    assert.deepEqual(r.hard, [], `${title} 是标签提醒，不进认证硬门`);
    assert.ok(
      r.soft.some((x) => /家纺/.test(x)),
      `${title} 仍要有家纺标签提醒`,
    );
  }
});

test('认证硬门：真儿童玩具仍进 children/toy 硬线，不被宠物/园艺语境反证抹掉', () => {
  const cases = [
    ['Kids Craft Kit Plant Labels Garden Markers', 'Toys & Games'],
    ['DIY Garden Markers Painting Kit for Kids', 'Toys & Games'],
    ['Wooden Cat Puzzle Toy for Ages 3+', 'Toys & Games'],
    ['Dog Man Plush Toy, Ages 8+', 'Toys & Games'],
    ['Cat Earth - Light Strategy Family Board Game - 2 to 4 Players Ages 8 and up', 'Board Games (Toys & Games)'],
  ];
  for (const [title, category] of cases) {
    const r = certificationFor({title, category, site: 'US'});
    assert.ok(
      r.hard.some((x) => /儿童产品/.test(x)),
      `${title} 仍命中儿童产品线`,
    );
    assert.ok(
      r.hard.some((x) => /玩具/.test(x)),
      `${title} 仍命中玩具线`,
    );
  }
});

test('类目审核：玩具类要出关卡；普通家居不出', () => {
  assert.ok(categoryGatingOf({category: 'Toys & Games'}).length > 0);
  assert.equal(categoryGatingOf({category: 'Yarn Storage'}).length, 0);
});

test('商标/版权：只给人工清单，不假装查过', () => {
  const lines = ipChecklistLines('US');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /USPTO/);
  assert.match(lines[0], /接口查不了/);
  assert.match(lines[1], /版权/);
});

// ---- 报告与入口接线（2026-12-11） ----

const samplePick = {
  asin: 'B0TEST',
  title: 'Test',
  market: 'Yarn Storage',
  signals: {
    platformFulfilled: true,
    variationCount: 3,
    sellerCount: 1,
    buyboxSeller: 'EZVERY',
    coupon: null,
    listPriceGapPct: null,
    rank: 13947,
    monthlyPerLifeMonth: 37,
    aPlus: true,
    video: false,
  },
  trend: {basis: '近 3 个月环比', value: -6, declining: true},
  signalRisks: ['跟卖 12 个（线 10）：buybox 会被打散'],
  marketRisks: ['平台自营占 50%（线 35%）：自营压着，白牌别硬碰'],
  certification: {text: '认证：命中 1 条线——儿童产品证书（CPC）'},
  categoryGating: [{label: '类目审核：玩具与游戏（Toys & Games）'}],
};

test('候选表红旗数：走势、单品风险、类目风险都算进去', () => {
  assert.equal(productRiskCount(samplePick), 3);
  assert.equal(productRiskCount({}), 0);
});

test('硬信号表：履约、变体、跟卖、buybox、走势、红旗都写出来', () => {
  const text = signalTableLines([samplePick]).join('\n');
  assert.match(text, /FBA/);
  assert.match(text, /EZVERY/);
  assert.match(text, /近 3 个月环比 -6%（在掉）/);
  assert.match(text, /跟卖 12 个/);
  assert.match(text, /平台自营占 50%/);
});

test('认证与类目审核表：认证只提示、审核出关卡', () => {
  const text = certificationLines([samplePick], {site: 'US', siteLabel: '美国站'}).join('\n');
  assert.match(text, /儿童产品证书/);
  assert.match(text, /玩具与游戏/);
  assert.match(text, /只提示不否决/);
});

test('买家原声：没查就不出这一节；查了没数据照实写', () => {
  assert.deepEqual(buyerVoiceLines([samplePick]), []);
  const none = buyerVoiceLines([{...samplePick, buyerVoice: {none: true, reason: '评论太少，平台不给汇总'}}]).join(
    '\n',
  );
  assert.match(none, /评论太少/);
});

test('图搜同款：没查不出节；查了写相似品数和最高评论', () => {
  assert.deepEqual(sameGoodsImageLines([samplePick]), []);
  const text = sameGoodsImageLines([
    {...samplePick, sameGoodsImage: {ok: true, rows: 9, maxReviews: 4349, kind: '老人焊死'}},
  ]).join('\n');
  assert.match(text, /4349/);
  assert.match(text, /老人焊死/);
  assert.match(text, /没有月销和上架日期/);
});

test('商标/版权清单：每个报告都出，写清人工步骤', () => {
  const text = ipChecklistBlock('DE').join('\n');
  assert.match(text, /EUIPO/);
  assert.match(text, /授权书/);
});

test('外观专利报告：查过的写表，拦下的单列并带公告号', () => {
  const text = patentImageLines({
    picks: [{asin: 'B0OK', patentImage: {level: 'low', hits: 3, blocking: 0, verified: 2}}],
    dropped: [
      {
        asin: 'B0BAD',
        title: 'Hanging storage bag',
        reason: '有在权命中',
        hits: [{no: 'USD1116516S', title: 'Hanging storage bag'}],
      },
    ],
    checked: 2,
    limit: 2,
    site: 'US',
  }).join('\n');
  assert.match(text, /B0OK/);
  assert.match(text, /B0BAD/);
  assert.match(text, /USD1116516S/);
  assert.match(text, /从候选里拿掉/);
  assert.match(text, /相似不等于侵权/);
});

test('外观专利报告：限 0 写没查；非美国站写不默认跑', () => {
  assert.match(patentImageLines({picks: [], checked: 0, limit: 0, site: 'US'}).join('\n'), /没查（\*\*没查 ≠ 安全/);
  assert.match(patentImageLines({picks: [], checked: 0, limit: 0, site: 'DE'}).join('\n'), /不默认跑外观图搜/);
});

test('外观图搜默认前 2 个，且在广告账前面；硬拦有在权命中的', async () => {
  const {BASE_LINES} = await import('../programs/blueocean/playbooks.mjs');
  assert.equal(BASE_LINES.patentImageGate, 100);
  const src = await readBlueoceanSource();
  assert.match(src, /screenIpRisk\(/);
  assert.match(src, /risk\.riskLevel === 'high'/);
  assert.match(src, /patent-image-lookups/);
  const gateAt = src.indexOf('const patentImage =');
  const adAt = src.indexOf('const adAudit =');
  assert.ok(gateAt > 0 && adAt > gateAt, '外观专利要排在广告账前面');
});

test('入口：ask.json 放行蓝海参数（mode / ad-audit / 预算）', async () => {
  const {validateAsk} = await import('../programs/ask.mjs');
  const r = validateAsk({
    stages: [1],
    params: {mode: '精铺', 'ad-audit': 2, 'capital-cap': 3000, 'return-rate-max': 8},
  });
  assert.equal(r.ok, true, (r.errors ?? []).join('；'));
  const bad = validateAsk({stages: [1], params: {'not-a-flag': 1}});
  assert.equal(bad.ok, false, '不认识的参数照旧要拒');
});

test('新参数全部登记进蓝海参数表（从卖家入口传得进来）', async () => {
  const {PROGRAMS} = await import('../programs/catalog.mjs');
  const flags = PROGRAMS.blueocean.flags;
  for (const f of [
    'return-rate-max',
    'amazon-owned-max',
    'top3-brand-max',
    'new-product-min',
    'product-trend-min',
    'patent-country',
    'buyer-voice',
    'same-goods-image',
    'capital-cap',
    'margin-pct',
  ]) {
    assert.ok(flags.includes(f), `参数表漏登记 --${f}`);
  }
});

test('blueoceanStep：预算/广告账/类目信号能带进蓝海，select 专有参数不硬塞', async () => {
  const {blueoceanStep} = await import('../programs/blueocean/playbooks.mjs');
  const s = blueoceanStep({
    mode: '精铺',
    params: {'capital-cap': 3000, 'margin-pct': 30, 'ad-audit': 2, 'return-rate-max': 8, 'own-brand': true},
  });
  assert.equal(s.args['capital-cap'], '3000');
  assert.equal(s.args['margin-pct'], '30');
  assert.equal(s.args['ad-audit'], '2');
  assert.equal(s.args['return-rate-max'], '8');
  assert.equal(s.args['own-brand'], undefined);
});

test('蓝海程序真的接上了这些信号（不是只写了个模块）', async () => {
  const report = await readFile(new URL('../programs/blueocean/run-report-details.mjs', import.meta.url), 'utf8');
  const src = (await readBlueoceanSource()) + report;
  assert.match(src, /marketSignals\(/);
  assert.match(src, /productRowSignals\(/);
  assert.match(src, /productRiskOf\(/);
  assert.match(src, /trendSignalOf\(/);
  assert.match(src, /certificationFor\(/);
  assert.match(src, /categoryGatingOf\(/);
  assert.match(src, /patentCountriesFor\(SITE\)/);
  // 2026-12-14：这两路改走平台注册表（按能力名调用），源码里不再出现平台函数名；
  // 能力名 → 平台函数的对应关系由 tests/platform-seams.test.mjs 钉住
  assert.match(src, /'product\.customersSay'/);
  assert.match(src, /'cli\.imageSimilar'/);
  assert.match(src, /signalTableLines\(picks\)/);
  assert.match(src, /ipChecklistBlock\(SITE\)/);
});

test('预算带进算账：picks JSON 的 inputs 传给 dive --budget', async () => {
  const src = await readFile(new URL('../programs/blueocean-dive.mjs', import.meta.url), 'utf8');
  assert.match(src, /data\.inputs\?\.capitalCapUsd/);
  assert.match(src, /--budget=/);
});
