// blueocean-stage34.test.mjs — 阶段 3（类目竞争结构）与阶段 4（评论/痛点/客户之声/卖点/QA）离线测试
// 全离线：纯函数 + 依赖注入假 fetch / 假余额（0 接口调用、0 积分）+ market 视角与渲染接线。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {offlineEnv} from './_offline.mjs';
import {tempDir} from './_tmpdir.mjs';

offlineEnv();
const {analyzeCategoryCompetition} = await import('../analyzers/competition-structure.mjs');
const {
  cleanCustomersSay,
  analyzeReviewPainPoints,
  analyzeFeaturesCoverage,
  titleMentionsFeature,
  summarizeBuyerQuestions,
} = await import('../analyzers/voice-pack.mjs');
const {probeUnitCall, viewDefaultMaxCalls, flagOn} = await import('../programs/market/stage34-probe.mjs');
const {competitionStructureReport} = await import('../programs/market/stage34-flow.mjs');
const {candidateVoiceReport} = await import('../programs/market/stage4-voice-flow.mjs');
const {renderMarket} = await import('../programs/market/report.mjs');
const {VIEWS} = await import('../programs/market.mjs');
const {metricSpec, dictionaryMarkdown} = await import('../programs/blueocean/data-dictionary.mjs');

const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** 造一行原始 category_products 行 */
const row = (asin, over = {}) => ({
  asin,
  brand: `Brand${asin}`,
  price: 20,
  monthly_sales_volume: 100,
  rating_count: 50,
  online_date: '2025-01-15',
  buybox_seller: `${asin} Shop`,
  buybox_seller_country: 'US',
  is_chinese_seller: false,
  ...over,
});

test('竞争结构：按真实月销排序而非数组原顺序算 Top3/Top10；哨兵 -1/-9999 不当 0；价格三档互斥不重不漏', () => {
  const rows = [
    row('SMALL', {monthly_sales_volume: 10}),
    row('SENT1', {monthly_sales_volume: -1}),
    row('SENT2', {monthly_sales_volume: -9999}),
    row('MID', {monthly_sales_volume: 200}),
    row('TOP2', {monthly_sales_volume: 300}),
    row('TOP1', {monthly_sales_volume: 500}),
  ];
  const h = analyzeCategoryCompetition(rows, {asOf: '2026-12-23', nodeId: '123', site: 'US'});
  // 有效月销 = 10+200+300+500 = 1010；前 3 = 500+300+200 = 1000 → 99.0%
  assert.equal(h.salesKnownCount, 4);
  assert.equal(h.salesSum, 1010);
  assert.equal(h.top3ProductSharePct, 99);
  assert.equal(h.ok, true);
  assert.equal(h.dataState, 'passed');
  const autoNamed = analyzeCategoryCompetition([row('CAT1', {sub_category: [['Paper Craft Tools', '12898051', 1]]})], {
    asOf: '2026-12-23',
  });
  assert.equal(autoNamed.categoryName, 'Paper Craft Tools', '未传 categoryName 时从行内 sub_category 兜底类目名');
  // 价格三档互斥：count 之和恒等于有效价格商品数
  const pRows = [
    row('P0', {price: -1}),
    row('P1', {price: 5}),
    row('P2', {price: 10}),
    row('P3', {price: 30}),
    row('P4', {price: 50}),
  ];
  const hp = analyzeCategoryCompetition(pRows, {asOf: '2026-12-23'});
  assert.equal(hp.priceValidCount, 4);
  assert.equal(
    hp.priceBands.reduce((s, b) => s + b.count, 0),
    hp.priceValidCount,
  );
});

test('新进入者分母只含有有效非未来上架日期的商品：假日期/未来月/缺日期不稀释也不冒充新品', () => {
  const rows = [
    row('N3', {online_date: '2026-11-05', monthly_sales_volume: 50}),
    row('N6', {online_date: '2026-08-10', monthly_sales_volume: 50}),
    row('OLD', {online_date: '2023-05-01', monthly_sales_volume: 100}),
    row('NODATE', {online_date: null, monthly_sales_volume: 100}),
    row('FAKEDATE', {online_date: '2026-02-30', monthly_sales_volume: 100}),
    row('FUTURE', {online_date: '2027-05-01', monthly_sales_volume: 100}),
  ];
  const h = analyzeCategoryCompetition(rows, {asOf: '2026-12-23'});
  assert.equal(h.sampleSize, 6);
  assert.equal(h.onlineDateKnownCount, 3);
  assert.equal(h.futureOnlineDateCount, 1);
  // 近 12 个日历月 = 2026-01..2026-12：N3、N6 在内（OLD 是 2023 年）
  assert.equal(h.newWindows.m12.startMonth, '2026-01');
  assert.equal(h.newWindows.m12.count, 2);
  assert.equal(h.newWindows.m12.countSharePct, 66.7, '分母是 3 个有有效上架日期的商品，不是 6 个样本');
  assert.equal(h.newWindows.m3.count, 1);
  assert.equal(h.newWindows.m3.countSharePct, 33.3);
  assert.equal(h.newWindows.m6.count, 2);

  const crossYear = analyzeCategoryCompetition(rows, {asOf: '2027-02-10'});
  assert.equal(crossYear.newWindows.m3.startMonth, '2026-12', '2027-02 的近 3 个日历月应是 2026-12..2027-02');

  const noDates = analyzeCategoryCompetition([row('A', {online_date: null})], {asOf: '2026-12-23'});
  assert.equal(noDates.newWindows.m12.count, null, '全缺上架日期写 null 不写 0');
  assert.equal(noDates.newWindows.m12.countSharePct, null);
  assert.equal(noDates.dataState, 'pending');
  assert.ok(noDates.missing.includes('online_date'));
});

test('空样本/非法 asOf 写 unavailable；第 50–100 名不足 50 个有销量商品写缺；候选定位与 >3000 回应不改硬门', () => {
  assert.equal(analyzeCategoryCompetition([], {asOf: '2026-12-23'}).dataState, 'unavailable');
  assert.equal(analyzeCategoryCompetition([row('A')], {asOf: 'bad-date'}).ok, false);

  const few = analyzeCategoryCompetition([row('A', {monthly_sales_volume: 4000})], {
    asOf: '2026-12-23',
    candidates: [
      {asin: 'A', sales: 4000, salesOverHot: true},
      {asin: 'NOT_IN', sales: 50},
    ],
  });
  assert.equal(few.tailRank.medianSales, null);
  const posA = few.candidatePositions.find((c) => c.asin === 'A');
  assert.equal(posA.inSample, true);
  assert.equal(posA.sampleRankBySales, 1);
  assert.match(posA.hotNote, /月销 >3000/);
  assert.match(posA.hotNote, /不改硬门/);
  const posB = few.candidatePositions.find((c) => c.asin === 'NOT_IN');
  assert.equal(posB.inSample, false);
  assert.equal(posB.sampleRankBySales, null);
});

test('低评论与卖家国别分母剔除缺值/哨兵行；具名品牌份额分母含无品牌销量但无品牌单列', () => {
  const rows = [
    row('A', {brand: 'B1', rating_count: 10, is_chinese_seller: true, buybox_seller: 'CN1'}),
    row('B', {brand: 'B1', rating_count: -1, is_chinese_seller: false, buybox_seller: 'AMZ-Shop'}),
    row('C', {
      brand: null,
      rating_count: 20,
      is_chinese_seller: null,
      buybox_seller_country: null,
      buybox_seller: 'Amazon',
    }),
  ];
  const h = analyzeCategoryCompetition(rows, {asOf: '2026-12-23', lowReviewMax: 200});
  assert.equal(h.lowReview.baseCount, 2, '-1 评论哨兵不进低评论分母');
  assert.equal(h.lowReview.count, 2);
  assert.equal(h.chinaSeller.baseCount, 2, '卖家归属完全未知的行不进中国卖家分母');
  assert.equal(h.chinaSeller.count, 1);
  assert.equal(h.amazonOwned.count, 1, "buybox_seller='Amazon' 认作自营");
  assert.equal(h.brandCount, 1, '无品牌品牌名不塞进 brandCount');
  assert.equal(h.unbrandedSalesSharePct, 33.3);
});

test('customers_say 矛盾行剔除（抓原 mention=6,negative=65 脏数据顶第一名的坑）：脏行不进排名与分母', () => {
  const rec = {
    summary: 'Customers like the size but mention issues.',
    topics: [
      {topic: 'drainage', mention: 6, positive: 6, negative: 65, content: '脏行示例'},
      {topic: 'size', mention: 70, positive: 62, negative: 8, content: 'size ok'},
      {topic: 'quality', mention: 40, positive: 30, negative: 10, content: 'quality mixed'},
      {topic: 'fit', mention: null, positive: 3, negative: 2},
    ],
  };
  const cs = cleanCustomersSay(rec);
  assert.equal(cs.ok, true);
  assert.equal(cs.inconsistentCount, 1);
  assert.equal(cs.inconsistentTopics[0].topic, 'drainage');
  assert.equal(cs.skippedMissingMention, 1);
  assert.equal(cs.totalMentions, 110, '脏行 mention 6 与缺失 mention 都不进分母');
  assert.equal(cs.topNegative[0].topic, 'quality', '负向最高应是 quality(10) 而不是脏行 drainage(65)');
  assert.equal(cs.topNegative[1].topic, 'size');
  assert.equal(cs.negativeSharePct, 16.4, '18/110=16.36→16.4%，不受 65 污染');
  assert.match(cs.note, /剔除 1 行数值矛盾/);

  const thin = cleanCustomersSay({topics: [{topic: 'size', mention: 10, positive: 8, negative: 2}]});
  assert.equal(thin.thinSample, true);
  assert.equal(thin.topThemeSharePct, null, '样本薄时 topThemeSharePct 判不了写 null（与 stage 口径一致）');
});

test('差评痛点归类：分母只算 1–3 星（5 星好评和 0 星哨兵不进分母）；多主题命中与未命中如实统计；例子原句保留', () => {
  const reviews = [
    {date: '2026-12-01', star: 1, title: 'Broken on arrival', body: 'It shattered and broke the first day.'},
    {date: '2026-12-02', star: 2, title: 'Too small', body: "Doesn't fit my shelf at all, wrong size."},
    {date: '2026-12-03', star: 3, title: '一般般', body: '质量普通'},
    {date: '2026-12-04', star: 1, title: 'Hard assembly', body: 'Missing screws and no instructions.'},
    {date: '2026-12-05', star: 5, title: 'Works great', body: 'Nothing broken about it, great size.'},
    {date: '2026-12-06', star: 0, title: 'Sentinel', body: 'broken sentinel star'},
  ];
  const r = analyzeReviewPainPoints({reviewType: 'Negative', reviews});
  assert.equal(r.totalReturned, 6);
  assert.equal(r.lowStarCount, 4);
  assert.equal(r.baseCount, 4);
  assert.deepEqual(r.starDistribution, {s1: 2, s2: 1, s3: 1});
  const byKey = Object.fromEntries(r.allThemes.map((t) => [t.key, t]));
  assert.equal(byKey.durability.count, 1);
  assert.equal(byKey.size_fit.count, 1);
  assert.equal(byKey.assembly_parts.count, 1);
  assert.equal(r.matchedAnyCount + r.unmatchedCount, 4);
  assert.equal(r.matchedAnyCount, 3, '中文那条未命中英文规则应进未命中');
  assert.ok(r.themes[0].examples[0].quote.length > 0);
  assert.match(r.basis, /非互斥/);

  const allGood = analyzeReviewPainPoints({reviewType: 'Both', reviews: [{star: 5, title: 'great', body: 'good'}]});
  assert.equal(allGood.state, 'pending');
  assert.equal(allGood.ok, false, '本页无 1–3 星差评写 pending 不拿好评凑');
});

test('卖点覆盖：百分数点数不二次放大；高频按商品占比前3相对位次；差异化按超配>0且标题未提及', () => {
  assert.equal(titleMentionsFeature('Space Saving Storage Rack, Stackable', 'Space Saving / Compact Design'), true);
  assert.equal(titleMentionsFeature('Wooden yard stick ruler', 'Rust-Proof / Rust-Resistant'), false);
  const f = analyzeFeaturesCoverage(
    {
      productName: 'book binding',
      sample: 'Statistics sample: top 20 products by sales.',
      features: [
        {
          feature: 'Space Saving / Compact Design',
          productCountShare: 65,
          monthlySalesShare: 80,
          description: 'compact',
        },
        {feature: 'Acid-Free Paper', productCountShare: 55, monthlySalesShare: 68.5, description: 'acid-free'},
        {feature: 'Spiral Binding', productCountShare: 35, monthlySalesShare: 52.3, description: 'spiral'},
        {feature: 'Overbuilt / Excess', productCountShare: 50, monthlySalesShare: 20, description: 'neg'},
      ],
    },
    {title: 'Space Saving Stackable Storage Rack', asin: 'B0T'},
  );
  assert.equal(f.features[0].productCountShare, 65);
  assert.equal(f.features[0].titleMentioned, true);
  assert.deepEqual(
    f.topFeaturesByCount.map((x) => x.feature),
    ['Space Saving / Compact Design', 'Acid-Free Paper', 'Overbuilt / Excess'],
  );
  assert.deepEqual(
    f.coverageGaps.map((x) => [x.feature, x.overIndexPt]),
    [
      ['Spiral Binding', 17.3],
      ['Acid-Free Paper', 13.5],
    ],
  );
  assert.match(f.basis, /不代表商品本身没有这个卖点/);
  assert.match(f.basis, /相邻品类工具/);
});

test('买家问答：在途/超时标 pending（不当失败也不重提交）；互斥分桶总数等于取回提问数', () => {
  const pendingQa = summarizeBuyerQuestions({error: '买家问答任务 123 等了 10 分钟还在采', pending: true});
  assert.equal(pendingQa.state, 'pending');
  assert.equal(pendingQa.ok, false);

  const qa = summarizeBuyerQuestions({
    ok: true,
    taskId: 123,
    total: 10,
    boilerplate: [{question: 'Compare with similar'}],
    questions: [
      {question: 'What is the size in inches?', answer: 'It is 10 inches.'},
      {question: 'How many pieces come in the pack?', answer: 'Two.'},
      {question: 'Can it be used outdoors?', answer: 'Yes.'},
      {question: 'Is the brand good?', answer: 'Yes.'},
    ],
  });
  assert.equal(qa.returnedCount, 4);
  assert.equal(
    qa.buckets.reduce((s, b) => s + b.count, 0),
    4,
    '各桶含 other 互斥相加等于总数',
  );
  assert.match(qa.note, /AI 生成/);
});

test('单价探测缓存安全：实时调用按余额差记单价；缓存命中（liveCalls=0）绝不报 0 单价', async () => {
  let calls = 0;
  const balances = [1000, 975, 975, 975];
  const getBalance = async () => balances.shift();
  const getCalls = () => calls;
  // 第一次：真实调用，调用计数 +1，余额 1000→975
  const live = await probeUnitCall(
    'real',
    'category_products',
    async () => {
      calls += 1;
      return {ok: 1};
    },
    {getBalance, getCalls},
  );
  assert.equal(live.probeRow.liveCalls, 1);
  assert.equal(live.probeRow.creditsDelta, 25);
  assert.equal(live.probeRow.avgPerCall, 25);

  // 第二次：缓存命中，调用计数不变，余额仍 975（余额没变）
  const cached = await probeUnitCall('cache', 'category_products', async () => ({cached: true}), {
    getBalance,
    getCalls,
  });
  assert.equal(cached.probeRow.liveCalls, 0);
  assert.equal(cached.probeRow.creditsDelta, null, '缓存命中时 creditsDelta 必须为 null，不能写 0');
  assert.match(cached.probeRow.note, /不计入单价统计/);

  // 异常路径：抛出带 probeRow 的错误，不吞错也不丢余额探测记录
  await assert.rejects(
    probeUnitCall(
      'fail',
      'tool_x',
      async () => {
        calls += 1;
        throw new Error('接口 500');
      },
      {getBalance, getCalls},
    ),
    (e) => e.probeRow && e.probeRow.ok === false,
  );
});

test('编排 structure：同 nodeId 去重、limit 截断写明、单类目失败不拖垮整批且不发起缺参调用', async () => {
  const calls = [];
  const fakeFetchCategory = async (nodeId, {site}) => {
    calls.push(`${nodeId}:${site}`);
    if (nodeId === 'BAD') throw new Error('节点无数据');
    return {
      products: [row('X1', {monthly_sales_volume: 50}), row('X2', {monthly_sales_volume: 100})],
      provenance: {tool: 'category_products'},
    };
  };
  const ctx = {platform: 'amazon', site: 'US', asOf: new Date('2026-12-23T08:00:00Z'), errors: [], log() {}};
  const out = await competitionStructureReport(
    ctx,
    {node: '111,111,BAD', probe: false},
    {fetchCategoryProducts: fakeFetchCategory},
  );
  assert.deepEqual(calls, ['111:US', 'BAD:US'], '重复 111 只调一次');
  assert.equal(out.nodes.length, 2);
  assert.equal(out.nodes[0].ok, true);
  assert.equal(out.nodes[1].dataState, 'unavailable');
  assert.equal(ctx.errors.length, 1);
  assert.ok(out.unitPriceSummary.length === 0, 'probe=false 时不生成单价样本');

  // 缺参在发请求前拒绝
  calls.length = 0;
  await assert.rejects(
    competitionStructureReport(
      {platform: 'amazon', site: 'US', errors: []},
      {probe: false},
      {fetchCategoryProducts: fakeFetchCategory},
    ),
    /--node/,
  );
  assert.equal(calls.length, 0);

  const truncated = await competitionStructureReport(
    ctx,
    {node: '1,2,3', limit: 2, probe: false},
    {fetchCategoryProducts: fakeFetchCategory},
  );
  assert.equal(truncated.nodes.length, 2);
  assert.match(truncated.notes.join('\n'), /受 --limit=2 限制/);
});

test('编排 voice：卖点同词只调一次、NO_DATA 客户之声写「不是接口故障」、QA 在 MCP 之后并发且 pending 标对在途', async () => {
  const seq = [];
  let csCalls = 0;
  let featCalls = 0;
  const fakeReviews = async (asin) => {
    seq.push(`reviews:${asin}`);
    return {reviewType: 'Negative', reviews: [{date: '2026-12-01', star: 1, title: 'Broken', body: 'Broken part'}]};
  };
  const fakeCs = async () => {
    csCalls += 1;
    if (csCalls === 2) {
      const e = new Error('这个品没有买家原声汇总');
      e.code = 'NO_DATA';
      throw e;
    }
    return {summary: 'ok', topics: [{topic: 'size', mention: 50, positive: 40, negative: 10}]};
  };
  const fakeFeat = async (word) => {
    featCalls += 1;
    seq.push(`feature:${word}`);
    return {
      productName: word,
      sample: 'top 20',
      features: [{feature: 'Space Saving / Compact Design', productCountShare: 70, monthlySalesShare: 60}],
    };
  };
  const fakeQa = async ({asin}) => {
    seq.push(`qa:${asin}`);
    if (asin === 'B0B') throw new Error('买家问答任务 99 等了 10 分钟还在采');
    return {ok: true, taskId: 88, total: 1, boilerplate: [], questions: [{question: 'What size?', answer: '10 in'}]};
  };
  const dir = tempDir('stage34-fixture-');
  const runFile = `${dir}/blueocean.json`;
  const {writeFileSync} = await import('node:fs');
  writeFileSync(
    runFile,
    JSON.stringify({
      generatedAt: '2026-12-23T04:00:00.000Z',
      picks: [
        {asin: 'B0A', title: 'Space Saving Wooden Ruler', direction: 'wooden ruler', sales: 150, price: 12},
        {asin: 'B0B', title: 'Compact Wooden Ruler', direction: 'wooden ruler', sales: 200, price: 15},
      ],
    }),
  );
  const fakeDetailGuard = async () => {
    throw new Error('有标题时不应调 product_detail');
  };
  const out = await candidateVoiceReport(
    {platform: 'amazon', site: 'US', errors: [], log() {}},
    {'from-run': runFile, probe: false, qa: true},
    {
      fetchProductReviews: fakeReviews,
      fetchCustomersSay: fakeCs,
      fetchSimilarFeatures: fakeFeat,
      fetchBuyerQuestions: fakeQa,
      guardedCall: fakeDetailGuard,
    },
  );
  assert.equal(featCalls, 1, '两个候选方向词同为 wooden ruler：卖点接口只调一次（去重共享）');
  assert.equal(out.sharedQueries[0].usedByCount, 2);
  assert.equal(csCalls, 2);
  assert.equal(out.candidates[0].customers.ok, true);
  assert.equal(out.candidates[1].customers.ok, false);
  assert.match(out.candidates[1].customers.reason, /不是接口故障/);
  assert.equal(out.candidates[0].qa.state, 'passed');
  assert.equal(out.candidates[1].qa.state, 'pending');
  assert.equal(out.candidates[1].qa.pending, true);
  const lastMcpIdx = Math.max(...seq.map((s, i) => (s.startsWith('qa:') ? -1 : i)));
  const firstQaIdx = seq.findIndex((s) => s.startsWith('qa:'));
  assert.ok(firstQaIdx > lastMcpIdx, `QA 必须在全部 MCP 取数完成后才跑：${JSON.stringify(seq)}`);

  const md = renderMarket({...out, errors: []});
  assert.match(md, /阶段 4/);
  assert.match(md, /不是接口故障/);
  assert.doesNotMatch(md, /undefined/);
});

test('接线、字典与竖线转义：market VIEWS 17 个视角、文档同步、阶段3进排序参考不进硬门/阶段4只进报告、竖线不破表', () => {
  assert.ok(VIEWS.structure && VIEWS.voice);
  assert.equal(Object.keys(VIEWS).length, 17);
  assert.match(readFileSync(REPO + '/docs/程序约束-详细.md', 'utf8'), /十七个视角/);

  assert.equal(viewDefaultMaxCalls('voice', {max: 7, qa: true}, 7), 7, '显式 --max 完全听用户的');
  assert.ok(
    viewDefaultMaxCalls('voice', {limit: 3, qa: true}, 30) >= 200,
    '开 QA 时默认调用上限自动放大到至少 200 次（覆盖 3 个任务最坏约 135 次轮询调用）',
  );
  assert.ok(viewDefaultMaxCalls('structure', {limit: 5}, 30) >= 50);
  assert.equal(flagOn('0', true), false);
  assert.equal(flagOn(undefined, true), true);

  for (const key of ['competition.sampleShares', 'competition.newEntrantWindows', 'competition.reviewSellerPriceMix']) {
    assert.deepEqual(
      metricSpec(key).usedIn,
      {gate: false, rank: true, report: true},
      `${key} 已接入排序参考与报告，但绝不进硬门`,
    );
  }
  for (const key of [
    'voice.reviewPainThemes',
    'voice.customersSayCleaned',
    'voice.similarFeaturesCoverage',
    'voice.buyerQuestionsPack',
  ]) {
    assert.deepEqual(
      metricSpec(key).usedIn,
      {gate: false, rank: false, report: true},
      `${key} 只进展示与旁列参考标签，不进门槛/不改排序`,
    );
  }
  assert.equal(metricSpec('competition.newEntrantWindows').entity, 'category');
  assert.equal(metricSpec('voice.reviewPainThemes').entity, 'child_asin');
  const mdDict = dictionaryMarkdown();
  assert.equal(mdDict, readFileSync(REPO + '/docs/蓝海数据字典.md', 'utf8'), '字典 md 与代码生成结果一致');

  // 标题里带竖线和换行，渲染表格时不能多出列
  const evil = renderMarket({
    view: 'structure',
    platform: 'amazon',
    site: 'US',
    asOf: '2026-12-23',
    limit: 1,
    probed: false,
    notes: [],
    nodes: [
      {
        ...analyzeCategoryCompetition([row('A')], {asOf: '2026-12-23'}),
        categoryName: '坏 | 名字\n第二行',
      },
    ],
    probes: [],
  });
  // 分表各自表头列数不同，按连续表块校验每一行与它所在表头列数一致
  let expectCols = null;
  for (const l of evil.split('\n')) {
    if (!l.startsWith('|')) {
      expectCols = null;
      continue;
    }
    if (/^\|\s*---/.test(l)) continue;
    const cols = l.split('|').length;
    if (expectCols === null) expectCols = cols;
    else assert.equal(cols, expectCols, `表格行因竖线未转义错列：${l}`);
  }
  assert.ok(evil.includes('坏 ／ 名字 第二行'), '竖线被替换为全角斜杠、换行折叠为空格');
});

test('真实坏样本回放：2026-12-23 实测两条原句——92cm 米尺虚标应归尺寸/描述，变形太软应归材质；客户之声有概述无明细不补 0', () => {
  const r = analyzeReviewPainPoints({
    reviewType: 'Negative',
    reviews: [
      {
        date: '2024-10-31',
        star: 2,
        title: 'Only 92 cm long, not a meter ruler',
        body: 'This is not a true meter ruler; it is only 92 cm long.',
      },
      {
        date: '2021-03-15',
        star: 1,
        title: 'Buy elsewhere, low quality',
        body: 'The edges are easily deformed from using a scoring board. The tip has developed a hook. They are cheaply made and too soft.',
      },
    ],
  });
  assert.equal(r.unmatchedCount, 0, '两条实测原句扩词后都不应再落入未命中');
  const byKey = Object.fromEntries(r.allThemes.map((t) => [t.key, t]));
  assert.equal(byKey.size_fit.count, 1, 'only 92 cm 命中尺寸适配');
  assert.equal(byKey.not_as_described.count, 1, 'not a true meter ruler 命中与描述不符');
  assert.equal(byKey.material_quality.count, 1, 'deformed / cheaply made / too soft 命中材质缺陷');

  // 未命中时必须给原句（不只是标题），防漏看规则盲区
  const miss = analyzeReviewPainPoints({
    reviewType: 'Negative',
    reviews: [{date: '2026-01-01', star: 2, title: '怪味', body: '奇怪的土话描述完全不含英文规则词'}],
  });
  assert.equal(miss.unmatchedCount, 1);
  assert.ok(typeof miss.unmatchedExamples[0].quote === 'string' && miss.unmatchedExamples[0].quote.length > 5);

  // B0BVVF8V6F 实测形态：有 summary 但 details 空 → 保留概述原文、提及数写 null 不补 0、状态 pending
  const partialCs = cleanCustomersSay({
    summary: 'Customers find the yardstick to be of high quality and sturdy.',
    topics: [],
  });
  assert.equal(partialCs.state, 'pending');
  assert.equal(partialCs.partial, true);
  assert.match(partialCs.summary, /high quality and sturdy/);
  assert.equal(partialCs.totalMentions, null, '无主题明细不等于提及 0 次，必须 null 不补 0');
  const mdPartial = renderMarket({
    view: 'voice',
    platform: 'amazon',
    site: 'US',
    notes: [],
    candidates: [
      {
        asin: 'B0BVV',
        title: 'wooden ruler',
        featureWord: 'wooden ruler',
        pain: r,
        customers: partialCs,
        features: null,
        qa: {state: 'pending', reason: '采集中'},
      },
    ],
    probes: [],
  });
  assert.match(mdPartial, /平台概述原文/);
  assert.match(mdPartial, /high quality and sturdy/);
});

test('fetchBuyerQuestions reuseExisting：在途任务复用不提交；已完成无结果任务也不重采；默认 false 保持 dive 原行为', async () => {
  const {fetchBuyerQuestions} = await import('../platforms/amazon/cli.mjs');
  const instantSleep = async () => {};

  // 场景 A：时间窗内有在途任务 777（Status 99）→ 不提交 AlexaQuestionsCollection，只查状态/结果直到拿到数据
  const callsA = [];
  const fakeCallA = (endpoint, params) => {
    callsA.push(endpoint);
    if (endpoint === 'AlexaQuestionsCollection') return {Code: 0, Data: 999999};
    if (endpoint === 'AlexaQuestionsCollectionStatusQuery') {
      const done = callsA.filter((x) => x === 'AlexaQuestionsCollectionStatusQuery').length >= 2;
      return {Code: 0, Data: [{TaskId: 777, Status: done ? 1 : 99}]};
    }
    if (endpoint === 'AlexaQuestionsCollectionResultQuery') {
      const ready = callsA.filter((x) => x === 'AlexaQuestionsCollectionStatusQuery').length >= 2;
      return {
        Code: 0,
        Data: ready
          ? [{Asin: params.asin, AlexaQuestions: 'What size?', Answer: '10 cm', ItemIndex: 1, ItemTotal: 1}]
          : [],
      };
    }
    throw new Error('unexpected ' + endpoint);
  };
  const a = await fetchBuyerQuestions({
    asin: 'B0A',
    maxPolls: 5,
    sleep: instantSleep,
    call: fakeCallA,
    reuseExisting: true,
  });
  assert.equal(a.ok, true);
  assert.equal(a.taskId, 777);
  assert.equal(a.questions[0].question, 'What size?');
  assert.ok(!callsA.includes('AlexaQuestionsCollection'), '在途任务复用时绝不能调 AlexaQuestionsCollection 提交');
  assert.match(a.note, /复用时间窗内已在采集的任务/);

  // 场景 B：时间窗内只有已完成终态任务 888（Status=2），取结果为空 → 直接按终态无问答返回，不重新建任务
  const callsB = [];
  const fakeCallB = (endpoint) => {
    callsB.push(endpoint);
    if (endpoint === 'AlexaQuestionsCollection') return {Code: 0, Data: 888888};
    if (endpoint === 'AlexaQuestionsCollectionStatusQuery') return {Code: 0, Data: [{TaskId: 888, Status: 2}]};
    if (endpoint === 'AlexaQuestionsCollectionResultQuery') return {Code: 0, Data: []};
    throw new Error('unexpected');
  };
  const b = await fetchBuyerQuestions({
    asin: 'B0B',
    maxPolls: 5,
    sleep: instantSleep,
    call: fakeCallB,
    reuseExisting: true,
  });
  assert.equal(b.ok, false);
  assert.equal(b.taskId, 888);
  assert.match(b.reason, /任务结束|没有问答|没有买家|结果是空的/);
  assert.ok(!callsB.includes('AlexaQuestionsCollection'), '已有终态任务时不应重新提交新建任务');

  // 场景 C：默认 reuseExisting 不传（dive 老行为）→ 先调 AlexaQuestionsCollection 提交
  const callsC = [];
  const fakeCallC = (endpoint) => {
    callsC.push(endpoint);
    if (endpoint === 'AlexaQuestionsCollection') return {Code: 0, Data: 999};
    if (endpoint === 'AlexaQuestionsCollectionStatusQuery') return {Code: 0, Data: [{TaskId: 999, Status: 2}]};
    if (endpoint === 'AlexaQuestionsCollectionResultQuery') return {Code: 0, Data: []};
    throw new Error('unexpected');
  };
  await fetchBuyerQuestions({asin: 'B0C', maxPolls: 2, sleep: instantSleep, call: fakeCallC});
  assert.equal(callsC[0], 'AlexaQuestionsCollection', '默认 reuseExisting=false 必须保持先提交的老行为不变');
});
