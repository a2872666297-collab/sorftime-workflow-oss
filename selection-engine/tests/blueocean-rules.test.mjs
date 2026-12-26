// tests/blueocean-rules.test.mjs — 蓝海判定层：走势解析、类目三道闸、品级判据（不花积分）
//
// 这一层是 2026-12-09 那轮翻车的修复点：
//   · 走势必须用同比（环比会被 10–12 月旺季抬起来，可穿毯子实测环比 +252% / 同比 +11%）
//   · 当月数据不完整必须剔除（真跑日 12 月 10 日，12 月只统计了 10 天）
//   · 品级必须有月销上限（只设下限会把月销 1.5 万的爆款选进来）
import test from 'node:test';
import {readBlueoceanSource, readBlueoceanVerifierSourceSync} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const {
  parseCategoryTrend,
  gateMarket,
  gateProduct,
  trendVerdict,
  siblingCategoryMatches,
  ageMonthsOf,
  currentYearMonth,
  seasonalityOf,
  adShareOf,
  pickMainTerm,
  adShareOfTerm,
  marginUnder,
  marginOver,
  marginBand,
  rankOf,
  weakestOf,
  switchOn,
  saleDataIssue,
} = await import('../programs/blueocean/rules.mjs');

// 2026-12-11 冒烟抓到的真 bug：`--no-patent` 是裸开关，以前用 arg('no-patent','') 读（只认 = 值），
// 裸写等于没给——传了照样花 60 + 450 积分。这个函数盯住三种写法。
test('裸开关：--x / =1 / =true / =on 算开；=0 / 没给算关', () => {
  assert.equal(switchOn(['--no-patent'], 'no-patent'), true);
  assert.equal(switchOn(['--no-patent=1'], 'no-patent'), true);
  assert.equal(switchOn(['--no-patent=true'], 'no-patent'), true);
  assert.equal(switchOn(['--no-patent=on'], 'no-patent'), true);
  assert.equal(switchOn(['--no-patent=0'], 'no-patent'), false);
  assert.equal(switchOn(['--no-patent=false'], 'no-patent'), false);
  assert.equal(switchOn([], 'no-patent'), false);
  assert.equal(switchOn(['--no-patentx'], 'no-patent'), false);
});

// 敲错开关不许开跑（2026-12-10 实测：以前 `--help` 被忽略，程序真的开始翻榜、花了积分）
test('蓝海入口：认 --help、拒生参数，两者都会先于任何调用执行', async () => {
  const {execFileSync} = await import('node:child_process');
  const {fileURLToPath} = await import('node:url');
  const entry = fileURLToPath(new URL('../programs/blueocean.mjs', import.meta.url));
  const help = execFileSync(process.execPath, [entry, '--help'], {encoding: 'utf8'});
  assert.match(help, /蓝海选品/);
  assert.match(help, /--site=US\|GB\|DE/);
  let code = 0;
  let stderr = '';
  try {
    execFileSync(process.execPath, [entry, '--seedzz=1'], {encoding: 'utf8', stdio: 'pipe'});
  } catch (e) {
    code = e.status;
    stderr = String(e.stderr ?? '');
  }
  assert.equal(code, 2, '生参数要直接退出 2，不许开跑');
  assert.match(stderr, /不认识的参数/);
});

// （履约费：深挖写 30%、蓝海曾写 25%——同一个品，一个说不过、一个说通过）。
test('判定线从 thresholds.mjs 统一取，不许各写各的', async () => {
  const {SELECTION_LINES, RULES_VERSION, linesSentence} = await import('../knowledge/thresholds.mjs');
  assert.equal(typeof SELECTION_LINES.fulfillmentShareMaxPct, 'number');
  assert.equal(typeof SELECTION_LINES.adShareMaxPct, 'number');
  assert.match(RULES_VERSION, /^bo-\d+$/);
  assert.match(linesSentence(), /履约费 ≤ \d+%/);
  const effective = linesSentence({fulfillmentShareMaxPct: 35, adShareMaxPct: 28});
  assert.match(effective, /履约费 ≤ 35%/, '报告要写本轮生效线，不能用旧默认 30%');
  assert.match(effective, /广告费 ≤ 28%/);
  const report = await readFile(new URL('../programs/blueocean/run-report.mjs', import.meta.url), 'utf8');
  const blue = (await readBlueoceanSource()) + report;
  const stack = await readFile(new URL('../economics/cost-stack.mjs', import.meta.url), 'utf8');
  assert.ok(/SELECTION_LINES\.fulfillmentShareMaxPct/.test(blue), '蓝海的履约线要引用统一常量');
  assert.ok(/SELECTION_LINES\.fulfillmentShareMaxPct/.test(stack), '深挖的履约线要引用统一常量');
  assert.ok(/linesSentence\(\{/.test(blue), '报告要写清本轮用的是哪套生效线、版本多少');
});

// 这条不是风格问题——程序曾经回类目列表另拉货（product_search），出的品根本不在榜里，
// 报告却照样叫"蓝海选品"。测试只读源码，静态盯住这条红线，0 积分。
test('货只从隐赚榜来：程序里不许出现按类目拉货的调用', async () => {
  const report = await readFile(new URL('../programs/blueocean/run-report.mjs', import.meta.url), 'utf8');
  const src = (await readBlueoceanSource()) + report;
  assert.ok(/potential_product/.test(src), '必须靠隐赚榜发现类目');
  assert.ok(
    !/guardedCall\(\s*['"]product_search['"]/.test(src),
    'blueocean 不许调 product_search 取货（那就不是隐赚榜里的品了）',
  );
  assert.ok(/m\.rows/.test(src), '过闸类目要从榜行（m.rows）里取货');
  assert.ok(/品来源/.test(src), '报告首行必须写明品来源');
});

const NOW = new Date('2026-12-10T00:00:00Z'); // 北京 2026-12-10

test('当月是 202612（北京时间口径）', () => {
  assert.equal(currentYearMonth(NOW), '202612');
});

test('走势解析：扁平数组读得出来，当月剔除，同比按去年同月算', () => {
  const raw = {
    data: [
      202612,
      99999, // 当月不完整，必须剔除
      202412,
      800,
      202511,
      950,
      202512,
      1000,
      202510,
      900,
      // 乱序也照样能读（解析时排序）
    ],
  };
  const t = parseCategoryTrend(raw, {now: NOW});
  assert.equal(t.ok, true);
  assert.equal(t.points, 4, '当月不算进完整月');
  assert.equal(t.droppedCurrent, true);
  assert.equal(t.lastPeriod, '202512');
  assert.equal(t.lastValue, 1000);
  assert.equal(t.yoy, 25, '1000 vs 去年 12 月 800 = +25%');
  assert.ok(!t.series.includes('202612'), '序列里不许出现当月');
});

test('走势解析：缺去年同月 → 同比 null（退回环比，不硬算）', () => {
  const raw = {data: [202506, 90, 202507, 95, 202508, 100, 202509, 100, 202510, 110, 202511, 120]};
  const t = parseCategoryTrend(raw, {now: NOW});
  assert.equal(t.ok, true);
  assert.equal(t.yoy, null);
  assert.ok(t.qoq !== null, '满 6 个月才轮得到环比');
  assert.equal(t.qoq, 15.8, '近 3 月均 110 vs 前 3 月均 95');
});

test('走势解析：坏数据不炸，读不出就 ok=false', () => {
  for (const raw of [null, {}, {data: 'No relevant data.'}, {data: []}]) {
    const t = parseCategoryTrend(raw, {now: NOW});
    assert.equal(t.ok, false, JSON.stringify(raw));
  }
});

test('类目闸：三条全过才 pass', () => {
  const trend = {ok: true, yoy: 8, qoq: 3};
  assert.deepEqual(gateMarket({trend, top3ProductShare: 30, headroomPct: 18}), {pass: true, why: [], highBase: false});
});

test('兄弟类目：通用词不能单独构成兄弟关系', () => {
  assert.deepEqual(
    siblingCategoryMatches('Tea Filters', [{name: 'Camera Lens Neutral Density Filters', yoy: 70.4}]),
    [],
  );
  const k = siblingCategoryMatches('Knitting & Crochet Notions', [{name: 'Quilting Notions', yoy: 29.3}]);
  assert.equal(k.length, 1);
  assert.deepEqual(k[0].shared, ['notions']);
  assert.equal(
    siblingCategoryMatches('Golf Cart Accessories', [{name: 'Golf Club Bag Accessories', yoy: 12}]).length,
    1,
  );
  assert.deepEqual(siblingCategoryMatches('Golf Cart Accessories', [{name: 'Leathercraft Accessories', yoy: 12}]), []);
  assert.deepEqual(siblingCategoryMatches('Knitting & Crochet Notions', [{name: 'Quilting Notions', yoy: -1}]), []);
});

test('类目闸：同比为负 → 拦', () => {
  const r = gateMarket({trend: {ok: true, yoy: -2.4}, top3ProductShare: 30, headroomPct: 18});
  assert.equal(r.pass, false);
  assert.match(r.why.join(), /同比 -2.4%/);
});

test('类目闸：前三份额过高 → 拦', () => {
  const r = gateMarket({trend: {ok: true, yoy: 8}, top3ProductShare: 65, headroomPct: 18});
  assert.equal(r.pass, false);
  assert.match(r.why.join(), /前三份额 65%/);
});

test('类目闸：进入余量低 → 拦（新面孔分不到量）', () => {
  const r = gateMarket({trend: {ok: true, yoy: 8}, top3ProductShare: 30, headroomPct: 3.6});
  assert.equal(r.pass, false);
  assert.match(r.why.join(), /进入余量 3.6%/);
});

test('季节强度：应急保温毯那种脉冲要被判成强季节（峰值是淡季 30 多倍、一年休眠 9 个月）', () => {
  const peak = 1943;
  const off = 57;
  const pts = [
    {period: '202601', value: off},
    {period: '202602', value: off},
    {period: '202603', value: 80},
    {period: '202604', value: 60},
    {period: '202605', value: 50},
    {period: '202606', value: 55},
    {period: '202607', value: 52},
    {period: '202608', value: 58},
    {period: '202609', value: 70},
    {period: '202610', value: 300},
    {period: '202611', value: peak},
    {period: '202612', value: 200},
  ];
  const s = seasonalityOf(pts);
  assert.equal(s.ok, true);
  assert.equal(s.strong, true, '强脉冲必须判得出来');
  assert.ok(s.ratio >= 5);
  assert.ok(s.dormantMonths >= 5);
});

test('季节强度：全年平稳的类目不算强脉冲', () => {
  const pts = Array.from({length: 12}, (_, i) => ({
    period: `2026${String(i + 1).padStart(2, '0')}`,
    value: 1000 + i * 5,
  }));
  const s = seasonalityOf(pts);
  assert.equal(s.ok, true);
  assert.equal(s.strong, false);
});

test('季节强度：完整月不足 9 个 → 判不了（不硬判）', () => {
  const s = seasonalityOf([
    {period: '202601', value: 1},
    {period: '202602', value: 2},
  ]);
  assert.equal(s.ok, false);
});

test('类目闸：强季节脉冲 → 拦（哪怕同比 +102%）', () => {
  const r = gateMarket({
    trend: {ok: true, yoy: 102, qoq: 112},
    top3ProductShare: 44,
    headroomPct: 22,
    seasonal: {ok: true, strong: true, ratio: 34, dormantMonths: 9},
  });
  assert.equal(r.pass, false);
  assert.match(r.why.join(), /强季节/);
});

test('类目闸：关掉季节闸后放过（--no-season-gate 的语义）', () => {
  const r = gateMarket(
    {
      trend: {ok: true, yoy: 102},
      top3ProductShare: 44,
      headroomPct: 22,
      seasonal: {ok: true, strong: true, ratio: 34, dormantMonths: 9},
    },
    {blockSeasonal: false},
  );
  assert.equal(r.pass, true);
});

test('类目闸：没同比但有环比且环比为正 → 放过（新类目）', () => {
  const r = gateMarket({trend: {ok: true, yoy: null, qoq: 12}, top3ProductShare: 30, headroomPct: 18});
  assert.equal(r.pass, true);
});

test('类目闸：走势取不到 → 拦', () => {
  const r = gateMarket({trend: {ok: false}, top3ProductShare: 30, headroomPct: 18});
  assert.equal(r.pass, false);
  assert.match(r.why.join(), /走势取不到/);
});

test('品级：全过', () => {
  const r = gateProduct(
    {reviews: 58, sales: 1679, star: 4.8, price: 23.39, brand: 'KAMANINA', onlineDate: '2026-01-20'},
    {now: NOW},
  );
  assert.deepEqual(r, {pass: true, why: []});
});

test('品级：月销超上限 → 拦（那是爆款，不是蓝海）', () => {
  const r = gateProduct({reviews: 184, sales: 15151, star: 4.8, price: 34.99}, {now: NOW});
  assert.equal(r.pass, false);
  assert.match(r.why.join(), /爆款/);
});

test('品级：评论过多 / 评分低 / 价格出带 / 太老 / 大牌 都拦', () => {
  const base = {reviews: 50, sales: 500, star: 4.5, price: 25, brand: 'X', onlineDate: '2025-06-01'};
  assert.equal(gateProduct({...base, reviews: 400}, {now: NOW}).pass, false);
  assert.equal(gateProduct({...base, star: 3.9}, {now: NOW}).pass, false);
  assert.equal(gateProduct({...base, price: 80}, {now: NOW}).pass, false);
  assert.equal(gateProduct({...base, onlineDate: '2023-01-01'}, {now: NOW}).pass, false);
  assert.equal(
    gateProduct({...base, brand: 'SONGMICS'}, {now: NOW, isKnownBrand: (b) => /songmics/i.test(b)}).pass,
    false,
  );
});

test('节日品：标题带 christmas 的拦住（新品季节判不了时靠词面兜底）', () => {
  const r = gateProduct(
    {reviews: 85, sales: 2964, star: 4.4, price: 16.99, title: 'Christmas Plaid Throw Pillow Covers'},
    {now: NOW},
  );
  assert.equal(r.pass, false);
  assert.match(r.why.join(), /节日品/);
  const ok = gateProduct(
    {reviews: 85, sales: 1200, star: 4.4, price: 16.99, title: 'Plaid Throw Pillow Covers'},
    {now: NOW},
  );
  assert.equal(ok.pass, true, '不带节日词的同类不该误杀');
});

test('节日闸可关（blockFestival=false）', () => {
  const r = gateProduct(
    {reviews: 85, sales: 1200, star: 4.4, price: 16.99, title: 'Christmas Plaid Throw Pillow Covers'},
    {now: NOW, blockFestival: false},
  );
  assert.equal(r.pass, true);
});

test('上架月数：1970 哨兵与未来日期都算缺', () => {
  assert.equal(ageMonthsOf('1970-01-01', {now: NOW}), null);
  assert.equal(ageMonthsOf(null, {now: NOW}), null);
  assert.equal(ageMonthsOf('2027-01-01', {now: NOW}), null);
  assert.equal(ageMonthsOf('2026-01-20', {now: NOW}), 11);
});

// 排序层（2026-12-10 用户定调：只判对错、把"差多少"丢了，结果差一个点就归零）
test('余量折算：上界型 / 下界型 / 区间型', () => {
  assert.equal(marginUnder(150, 300), 0.5); // 评论 150 条，线 300 → 还剩一半
  assert.equal(marginUnder(300, 300), 0, '贴线就是 0');
  assert.ok(marginUnder(400, 300) < 0, '超线是负数');
  assert.equal(marginOver(15, 10), 0.5);
  assert.ok(marginOver(5, 10) < 0, '低于线下限是负数');
  assert.equal(marginBand(100, 100, 3000), 0, '贴着下边界');
  assert.equal(marginBand(1550, 100, 3000), 0.5, '正中是 0.5');
  assert.equal(marginBand(3000, 100, 3000), 0, '贴着上边界');
  assert.equal(marginUnder(null, 300), null, '缺数据是 null，不当 0');
});

test('排序：短板决定先后，判不了的项不算进去但要报数量', () => {
  const a = rankOf([
    {name: '评论', value: 0.8},
    {name: '运费', value: 0.1},
    {name: '广告', value: null},
  ]);
  assert.equal(a.weak, 0.1, '最弱那一项是短板');
  assert.equal(a.unknown, 1, '有一项判不了');
  assert.ok(Math.abs(a.sum - 0.9) < 1e-9);
  assert.equal(
    weakestOf([
      {name: '评论', value: 0.8},
      {name: '运费', value: 0.1},
    ]).name,
    '运费',
  );
  const none = rankOf([{name: 'x', value: null}]);
  assert.equal(none.weak, null, '全判不了就是 null，不许假装排第一');
});

test('排序：短板一样宽时，看各项余量之和', () => {
  const x = rankOf([
    {name: 'a', value: 0.3},
    {name: 'b', value: 0.9},
  ]);
  const y = rankOf([
    {name: 'a', value: 0.3},
    {name: 'b', value: 0.4},
  ]);
  assert.equal(x.weak, y.weak);
  assert.ok(x.sum > y.sum, '短板相同时总和大的排前面');
});

test('主词：取点击占比最高的那个词，其次按月搜量', () => {
  const rows = [
    {keyword: 'a', shareClickRate: 3, monthlySearchVolume: 9000, recommendedBid: 1, derivedCvr: 5},
    {keyword: 'b', shareClickRate: 26.03, monthlySearchVolume: 158191, recommendedBid: 1, derivedCvr: 5},
    {keyword: 'c', shareClickRate: 12, monthlySearchVolume: 5000, recommendedBid: 1, derivedCvr: 5},
  ];
  assert.equal(pickMainTerm(rows).keyword, 'b');
  // 没有占比就按月搜量；没有词的行丢掉
  assert.equal(
    pickMainTerm([
      {keyword: 'x', monthlySearchVolume: 10, recommendedBid: 1, derivedCvr: 5},
      {keyword: 'y', monthlySearchVolume: 99, recommendedBid: 1, derivedCvr: 5},
      {keyword: ''},
    ]).keyword,
    'y',
  );
  assert.equal(pickMainTerm([]), null);
  assert.equal(pickMainTerm(null), null);
});

test('主词：样本太小算出的转化率不要（会把最贵的品算成最便宜）', () => {
  // 实测：90 天就十几次点击、一两单的词，折算成 50% 转化，广告费只剩 2.7%
  const rows = [
    {
      keyword: 'giant cat sleeping bag',
      keywordCategory: '受众词',
      shareClickRate: 30,
      recommendedBid: 0.55,
      derivedCvr: 51.6,
      derivedCvrReliable: false,
    },
    {
      keyword: 'cat cave',
      keywordCategory: '受众词',
      shareClickRate: 21.2,
      recommendedBid: 0.84,
      derivedCvr: 4.43,
      derivedCvrReliable: true,
    },
  ];
  assert.equal(pickMainTerm(rows).keyword, 'cat cave', '样本不够的词要跳过');
  // 全都不够样本、也没有理论 ACOS → 判不了
  assert.equal(pickMainTerm([rows[0]]), null);
});

test('主词：品牌词不要（新卖家抢不到），算不出的词不要', () => {
  // 真跑实例：点击占比最高的是品牌口号词 "you can see everything"，没出价没转化率
  const rows = [
    {
      keyword: 'you can see everything',
      keywordCategory: '品牌词',
      shareClickRate: 40,
      recommendedBid: null,
      derivedCvr: null,
    },
    {
      keyword: 'seed starter tray',
      keywordCategory: '核心词',
      shareClickRate: 18,
      recommendedBid: 0.35,
      derivedCvr: 4.2,
    },
  ];
  assert.equal(pickMainTerm(rows).keyword, 'seed starter tray');
  // 全部算不出 → null（标"判不了"，不拿算不出的词硬凑）
  assert.equal(pickMainTerm([{keyword: 'x', shareClickRate: 50, recommendedBid: null, derivedCvr: null}]), null);
  // 只剩理论 ACOS 的也能用
  assert.equal(
    pickMainTerm([{keyword: 'y', recommendedBid: null, derivedCvr: null, theoreticalAcos: 44}]).keyword,
    'y',
  );
});

test('广告占比（用品的词算）：推荐点击价 ÷ 现算转化率 ÷ 本品售价', () => {
  // 真实回包（毛线收纳包 / crochet bag）：bid 0.72、90 天点击 38098 / 成交 1280 → 3.36%
  const term = {keyword: 'crochet bag', recommendedBid: 0.72, derivedCvr: 3.36, theoreticalAcos: 81.08};
  const r = adShareOfTerm(term, 32.99);
  assert.equal(r.pct, 65, '0.72 / 3.36% = $21.43，占 $32.99 是 65%');
  assert.match(r.basis, /推荐点击价/);
});

test('广告占比：算不出主口径才退回理论 ACOS，并标明是按类目均价', () => {
  const r = adShareOfTerm({keyword: 'x', recommendedBid: null, derivedCvr: 3.36, theoreticalAcos: 81.08}, 32.99);
  assert.equal(r.pct, 81.1);
  assert.match(r.basis, /ACOS/);
  assert.equal(adShareOfTerm({keyword: 'x', recommendedBid: null, derivedCvr: null, theoreticalAcos: 0}, 32.99), null);
  assert.equal(adShareOfTerm(null, 32.99), null);
});

// 广告闸读数（2026-12-10 修的真 bug：这一层原来传空字符串，13 次调用全回空）
test('广告占比：点击价 ÷ 转化率 ÷ 售价（百分数口径）', () => {
  // 用留痕里真实回包：Place Mats cpc=1.11、purchaseCvr=4.69 → $23.65/单，售价 $26.99
  const share = adShareOf({keywords: {cpc: 1.11, purchaseCvr: 4.692870512166071}}, 26.99);
  assert.equal(share, 87.6);
});

test('广告占比：接口回小数时也读得对', () => {
  assert.equal(adShareOf({keywords: {cpc: 2, purchaseCvr: 0.05}}, 20), 200);
});

test('广告占比：缺 purchaseCvr 不拿点击转化率顶（同一件商品差 10 倍）', () => {
  // Brackets 实测：purchaseCvr 13.2%（→20.8%），clickConversionRate90d 1.04%（→263%）
  assert.equal(adShareOf({keywords: {cpc: 1.15, purchaseCvr: 13.15}}, 41.99), 20.8);
  assert.equal(adShareOf({keywords: {cpc: 1.15, purchaseCvr: null, clickConversionRate90d: 1.04}}, 41.99), null);
});

test('广告占比：缺 cpc / 缺转化率 / 缺售价 → null（标"判不了"，不硬算）', () => {
  assert.equal(adShareOf({keywords: {cpc: null, purchaseCvr: 5}}, 20), null);
  assert.equal(adShareOf({keywords: {cpc: 1, purchaseCvr: null}}, 20), null);
  assert.equal(adShareOf({keywords: {cpc: 1, purchaseCvr: 5}}, 0), null);
  assert.equal(adShareOf(null, 20), null);
  assert.equal(adShareOf({}, 20), null, '空回包 = 判不了，不许当成 0');
});

test('趋势二次判断：-5%~0 必须同时满足近3月不跌 + 有增长兄弟，缺数据不放行', () => {
  assert.equal(trendVerdict({yoy: 5}).pass, true);
  assert.equal(trendVerdict({yoy: -0.4, last3Avg: 110, prev3Avg: 100, siblingGrowth: 1}).pass, true);
  assert.equal(trendVerdict({yoy: -0.4, last3Avg: 90, prev3Avg: 100, siblingGrowth: 1}).pass, false);
  assert.equal(trendVerdict({yoy: -0.4, last3Avg: 110, prev3Avg: 100, siblingGrowth: 0}).pass, false);
  assert.equal(trendVerdict({yoy: -4.9, last3Avg: 110, prev3Avg: 100, siblingGrowth: 2}).pass, true);
  assert.equal(trendVerdict({yoy: -5.1, last3Avg: 110, prev3Avg: 100, siblingGrowth: 2}).pass, false);
  const r = trendVerdict({yoy: -10, last3Avg: 110, prev3Avg: 100, siblingGrowth: 2, peakPrev: 300, medPrev: 100});
  assert.equal(r.pass, false);
  assert.equal(r.highBase, true);
  assert.equal(trendVerdict({yoy: -1, last3Avg: null, prev3Avg: 100, siblingGrowth: 1}).pass, false);
  assert.equal(trendVerdict({yoy: -1, last3Avg: 110, prev3Avg: 100, siblingGrowth: null}).pass, false);
});

test('变体数硬筛真的接进 blueocean：榜单值先拦，详情更新后再拦，不是只写函数', async () => {
  const src = await readBlueoceanSource();
  const early = src.indexOf('const earlyVariationReason = variationLimitReason(');
  const detailed = src.indexOf('const detailedVariationReason = variationLimitReason(');
  assert.ok(early > 0, 'rowSig 后要按变体数先卡一次');
  assert.ok(detailed > early, '详情里的变体数更新后要再卡一次');
  assert.match(src, /recordDrop\(p, m, '变体数', \[earlyVariationReason\]\)/);
  assert.match(src, /recordDrop\(p, m, '变体数', \[detailedVariationReason\]\)/);
  assert.match(src, /maxVariationCount: hasArg\('max-variations'\)/);
});

test('筛选线恢复硬淘汰：类目/品级/费用/广告/同款/季节不通过就记 drop 并停止', async () => {
  const src = await readBlueoceanSource();
  assert.match(src, /if \(why\.length\) blocked\.push\(/);
  assert.match(
    src,
    /if \(!g\.pass\) \{[\s\S]{0,500}recordDrop\(p, m, '品级', g\.why\);[\s\S]{0,80}(?:continue;|return 'continue';)/,
  );
  for (const gate of ['品级', '同款', '运费', '季节']) {
    assert.match(src, new RegExp(`recordDrop\\(p, m, '${gate}'`), `${gate} 必须接回直接淘汰`);
  }
  assert.doesNotMatch(src, /softWarnings: why/);
  assert.doesNotMatch(src, /const softWarnings = \[\.\.\.\(m\.softWarnings \?\? \[\]\)/);
  assert.doesNotMatch(src, /softWarnings\.push\([\s\S]{0,100}履约费占售价/);
  assert.doesNotMatch(src, /softWarnings\.push\([\s\S]{0,100}主词广告占售价/);
  assert.match(src, /广告占比 \$\{adSharePct\}% > \$\{AD_SHARE_MAX\}%（只打标签/);
  assert.match(src, /if \((?:st\.)?kept > (?:st\.)?gatePassed\) \{[\s\S]{0,180}内部不变量破坏/);
  // 排序仍可保留，但它不能再决定淘汰：最终排序只对已经过硬门的 picks 做。
  assert.match(src, /rankBlueoceanReferences\(picks[,)]/);
  assert.match(src, /referenceRanking/);
});

test('本地模型不只排最终候选：入口的榜单候选也先让 candidate-rank 排先后', async () => {
  const src = await readBlueoceanSource();
  const importAt = src.indexOf('rankCandidatesLocally');
  assert.ok(importAt > 0, 'blueocean 要调用现成的本地 candidate-rank 排序器');
  assert.match(src, /await rankCandidatesLocally\(/);
  assert.match(src, /const preRanked = await rankCandidatesLocally/);
  assert.match(src, /items = preRanked\.order\.map\(\(x\) => x\.p\)/);
});

test('排完序先花 1 积分查详情重量/变体，再查流量词；重量缺了不让过', async () => {
  const src = await readBlueoceanSource();
  const from = src.indexOf('const softWarnings =');
  const to = src.indexOf('const mergedSignals =', from);
  const block = src.slice(from, to);
  const detailAt = block.indexOf("guardedCall('product_detail'");
  const trafficAt = block.indexOf("callCapability(amazonAdapter, 'product.trafficTerms'");
  assert.ok(detailAt > 0 && trafficAt > 0);
  assert.ok(detailAt < trafficAt, '详情/重量要在流量词前');
  const weightHelper = await readFile(new URL('../programs/blueocean/run-entry-weight.mjs', import.meta.url), 'utf8');
  assert.match(block, /applyEntryWeightGate\(/);
  assert.match(weightHelper, /重量没取到，不能证明 ≤ 上限/);
  assert.match(weightHelper, /recordEarlyPending\(p, m, 'weight', 'WEIGHT_UNKNOWN'/);
  assert.match(block, /const detailedVariationReason = variationLimitReason\(/);
});

test('同款和单品走势回到入口硬门；免费认证仍在详情前', async () => {
  const src = await readBlueoceanSource();
  const from = src.indexOf('const softWarnings =');
  const to = src.indexOf('const mergedSignals =', from);
  const block = src.slice(from, to);
  assert.match(block, /product_search_from_name/);
  assert.match(block, /callCapability\(amazonAdapter, 'product\.trend'/);
  assert.match(block, /recordDrop\(p, m, '同款'/);
  assert.match(block, /recordDrop\(p, m, '季节'/);
  const certAt = block.indexOf('const cert = certificationFor(');
  const detailAt = block.indexOf("guardedCall('product_detail'");
  assert.ok(certAt > 0 && detailAt > 0);
  assert.ok(certAt < detailAt, '免费认证检查要在 1 积分详情前');
  const afterAt = src.indexOf('picks = pipeline.qualified;');
  const after = src.slice(afterAt, src.indexOf('// cleared 优先', afterAt));
  assert.doesNotMatch(
    after,
    /await guardedCall\('product_search_from_name'/,
    '同款已在入口查过，过完硬门不能再重复买一次',
  );
  assert.doesNotMatch(
    after,
    /await callCapability\(amazonAdapter, 'product\.trend'/,
    '单品走势已在入口查过，不能再重复买',
  );
  assert.match(after, /for \(const p of picks\) p\.demand = analyzeDemand\(p\)/);
});

test('本地入口排序和常识闸之前先做免费的标题硬筛，不给模型白跑废候选', async () => {
  const src = await readBlueoceanSource();
  const filterAt = src.indexOf('items.filter((p) => {');
  const localRankAt = src.indexOf('await rankCandidatesLocally(');
  const senseAt = src.indexOf('await sellerSenseGate(');
  assert.ok(filterAt > 0 && localRankAt > 0 && senseAt > 0);
  assert.ok(filterAt < localRankAt, '免费硬筛要在入口本地排序前');
  assert.ok(filterAt < senseAt, '免费硬筛要在常识闸前');
});

test('类目先本地模型预排，按 --markets 与积分预算送付费验证（不再被隐藏的 30 个上限截断）', async () => {
  const src = await readBlueoceanSource();
  assert.match(src, /blueoceanCategoryRankInput\(viableMarkets/);
  assert.match(src, /runLocalTask\('blueocean-category-rank'/);
  assert.match(src, /const paidMarketCap = Math\.min\(MARKETS, budgetCapMarkets\)/);
  assert.match(src, /Math\.floor\(\(CREDIT_BUDGET \* 0\.4\) \/ marketUnitCredits\)/);
  assert.doesNotMatch(src, /Math\.max\(30, CANDIDATE_POOL\)/);
  assert.match(src, /const candidates = rankedMarkets\.slice\(0, paidMarketCap\)/);
});

test('默认扫描口径（2026-12-23 用户定调）：不再隐藏收窄成 20 词 / 30 类目', async () => {
  const src = await readBlueoceanSource();
  assert.doesNotMatch(src, /if \(!hasArg\('seeds'\) && !MODE\) SEEDS = 20;/, '方向词不再收窄成 20');
  assert.doesNotMatch(src, /if \(!hasArg\('markets'\)\) MARKETS = 30;/, '类目数不再收窄成 30');
  assert.match(src, /resolveScanCounts\(/, '方向词数按预算算');
  assert.match(src, /directionList\(/, '手写方向词不截断');
  assert.ok(src.split('SEEDS: seedsCount').length - 1 >= 1, '返回值按实际抽到的词数记，不能按 config 默认');
  assert.match(src, /SEEDS: seedsIntent/, '方案指纹按意图口径词数记（2026-12-26 复评 B1：不随余额封顶变）');
  assert.match(src, /\.slice\(0, 20\)/, '--directions-from-profile 仍限 20 个，日志要写明');
  assert.match(
    src,
    /seedsArg: hasArg\('seeds'\) \? arg\('seeds'\) : null/,
    '显式参数传原始值：非数字要报错，不能被 numArg 兜底',
  );
  assert.match(src, /CREDIT_BUDGET > 0 \? Math\.max\(0, Math\.floor/, '预算不设限（0）时类目不能按 0 截断');
});

test('入口扫描 40% 预算按扫描阶段实际余额差判断，不用累计内部估算', async () => {
  const src = await readBlueoceanSource();
  assert.match(src, /const scanStartFresh = CREDIT_BUDGET > 0 && actualCreditsFresh\(\)/);
  assert.match(src, /const scanStartCredits = actualCredits\(\)/);
  assert.match(src, /const scanUsed =\s*scanStartFresh && actualCreditsFresh\(\)/);
  assert.match(src, /Math\.max\(0, actualCredits\(\) - scanStartCredits\)/);
  assert.match(src, /Math\.max\(0, Number\(stats\(\)\.creditUsed \?\? 0\) - scanStartCreditUsed\)/);
  assert.match(src, /scanUsed >= CREDIT_BUDGET \* SCAN_CREDIT_SHARE/);
  assert.doesNotMatch(src, /stats\(\)\.creditUsed >= CREDIT_BUDGET \* SCAN_CREDIT_SHARE/);
});

test('广告账之前先做不带广告的账；广告回来后再做扣广告的最终硬门', async () => {
  const block = readBlueoceanVerifierSourceSync();
  const accAt = block.indexOf('accountScreen(p, state, {beforeAds: true})');
  const adsAt = block.indexOf('adsScreen(p, state)');
  assert.ok(accAt > 0 && adsAt > 0 && accAt < adsAt);
  assert.match(block, /finalizeAccountAfterAds\(p\)/);
});

test('缺有效售价或 Buybox 是数据硬门：不能拿 0 价当普通价格带提醒放行', async () => {
  assert.match(saleDataIssue({price: 0, buyboxSeller: 'N/A'}), /无有效售价/);
  assert.match(saleDataIssue({price: null, buyboxSeller: 'Amazon'}), /无有效售价/);
  assert.match(saleDataIssue({price: 20, buyboxSeller: 'N/A'}), /无有效 Buybox/);
  assert.match(saleDataIssue({price: 20, buyboxSeller: ''}), /无有效 Buybox/);
  assert.equal(saleDataIssue({price: 20, buyboxSeller: 'Amazon'}), null);
  assert.equal(saleDataIssue({price: 20, buyboxSeller: 'seller-1'}), null);
  assert.equal(saleDataIssue({price: 20}), null, '字段本身没返回不等于 N/A；避免误杀没有该字段的站点');

  const src = await readBlueoceanSource();
  assert.match(src, /const priceIssue = saleDataIssue\(\{price: p\.price, buyboxSeller: p\.buybox_seller\}\)/);
  assert.match(src, /recordDrop\(p, m, '有效报价', \[priceIssue\]\)/);
  assert.match(src, /if \(priceIssue\) \{[\s\S]{0,200}return false;/);
  const accountAt = src.indexOf('async function accountScreen');
  const guardAt = src.indexOf('if (!(Number(p.price) > 0))', accountAt);
  const canSpendAt = src.indexOf("canSpend('account', state)", accountAt);
  assert.ok(guardAt > accountAt && canSpendAt > guardAt, '无效售价必须在账户/1688 调用前停住');
});
