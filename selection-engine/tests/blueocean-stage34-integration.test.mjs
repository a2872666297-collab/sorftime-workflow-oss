// blueocean-stage34-integration.test.mjs — 阶段 3/4 接入 blueocean 主流程的离线测试（0 接口调用、0 积分）
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv} from './_offline.mjs';
import {makeCtx, prodRow} from './_blueocean-stage34-helpers.mjs';

offlineEnv();

const {resolveStage34Config} = await import('../programs/blueocean/stage34-config.mjs');
const {attachCompetitionStructure} = await import('../programs/blueocean/stage34-competition.mjs');
const {attachFinalistVoicePack} = await import('../programs/blueocean/stage4-finalist-voice.mjs');
const {competitionSummaryOf} = await import('../analyzers/competition-structure.mjs');
const {referenceScoreOf, sortByReferenceScore, attachReferenceScores} =
  await import('../analyzers/reference-score.mjs');
const {voiceReferenceSignal} = await import('../analyzers/voice-signal.mjs');
const {analyzeFeaturesCoverage} = await import('../analyzers/voice-pack.mjs');
const {blueoceanReferenceRankInput} = await import('../local/tasks.mjs');
const {blueoceanWeightRankInput, blueoceanWeightRank} = await import('../local/tasks.mjs');
const {blueoceanReferenceRank} = await import('../local/tasks.mjs');
const {rankBlueoceanReferences} = await import('../programs/blueocean/reference-rank.mjs');

test('开关解析：默认阶段3/入围口碑开、卖点和 QA 默认关；--no-* 与 =0 都能关、裸开关能开', () => {
  const d = resolveStage34Config([]);
  assert.equal(d.competitionEnabled, true);
  assert.equal(d.competitionMaxCats, 8);
  assert.equal(d.voiceEnabled, true);
  assert.equal(d.voiceTop, 3);
  assert.equal(d.voiceFeatures, false);
  assert.equal(d.voiceQa, false);

  const off = resolveStage34Config([
    '--no-competition-structure',
    '--competition-structure=1',
    '--voice-pack=0',
    '--competition-max-cats=20',
  ]);
  assert.equal(off.competitionEnabled, false, '--no-competition-structure 优先');
  assert.equal(off.competitionMaxCats, 0);
  assert.equal(off.voiceEnabled, false);
  assert.equal(off.voiceTop, 0);

  const on = resolveStage34Config([
    '--competition-max-cats=4',
    '--voice-top=2',
    '--voice-features',
    '--voice-qa',
    '--voice-qa-polls=6',
  ]);
  assert.equal(on.competitionMaxCats, 4);
  assert.equal(on.voiceTop, 2);
  assert.equal(on.voiceFeatures, true);
  assert.equal(on.voiceQa, true, '裸写 --voice-qa 必须真的开启（不能因 arg 只认 = 而失效）');
  assert.equal(on.voiceQaPolls, 6);
});

test('统一程序参考分：确定性、不丢候选、软门槛优先沉底、缺数不补 0、阶段 3 指标有效加减分', () => {
  const a = {
    asin: 'A',
    sales: 350,
    revenueDerived: 9000,
    trendYoy: 20,
    top3Share: 30,
    headroomPct: 25,
    reviews: 80,
    star: 4.5,
    ageMonths: 10,
    signals: {rank: 1000},
    competition: {
      ok: true,
      top3BrandSharePct: 30,
      new3mCountSharePct: 15,
      lowReviewSalesSharePct: 40,
      amazonOwnedSalesSharePct: 10,
    },
  };
  const b = {
    asin: 'B',
    sales: 120,
    revenueDerived: 1500,
    trendYoy: -5,
    top3Share: 60,
    headroomPct: 8,
    reviews: 900,
    star: 3.8,
    ageMonths: 80,
    signals: {rank: 50000, listPriceGapPct: 40},
    competition: {
      ok: true,
      top3BrandSharePct: 75,
      new3mCountSharePct: 2,
      lowReviewSalesSharePct: 3,
      amazonOwnedSalesSharePct: 45,
    },
  };
  const sa = referenceScoreOf(a, {salesMin: 100});
  const sb = referenceScoreOf(b, {salesMin: 100});
  assert.ok(sa.score > sb.score, `A 参考分应高于 B：${sa.score} vs ${sb.score}`);
  assert.deepEqual(referenceScoreOf(a), sa, '同输入两次计算必须逐字一致');

  // 软门槛风险优先：B 分高但软门槛命中多，guardCompare 判 B 在后 → B 沉底
  const riskyB = {...b, asin: 'B', __soft: 2, sales: 350, revenueDerived: 20000, reviews: 20, star: 4.8};
  const cleanA = {...a, asin: 'A', __soft: 0, sales: 110, revenueDerived: 1000};
  const sorted = sortByReferenceScore([riskyB, cleanA], {
    guardCompare: (x, y) => (x.__soft ?? 0) - (y.__soft ?? 0),
  });
  assert.deepEqual(
    sorted.map((p) => p.asin),
    ['A', 'B'],
    '软门槛风险沉底不被高参考分盖过',
  );
  assert.equal(sorted.length, 2);

  // 缺数据不补 0：competition.ok=false 时加减分项里不应出现品牌/低评论项
  const noComp = referenceScoreOf({...a, competition: {ok: false, reason: '预算跳过'}});
  assert.ok(!noComp.parts.some((p) => /品牌Top3|低评论商品/.test(p.label)));
  const missingSales = referenceScoreOf({asin: 'M', sales: null});
  assert.equal(
    missingSales.parts.some((p) => /月销/.test(p.label)),
    false,
    'sales=null 不能当 0 或当达标',
  );

  const attached = attachReferenceScores([a, b]);
  assert.ok(attached[0].referenceScore && Array.isArray(attached[0].referenceScore.factors));
});

test('阶段 3 字段进本地模型两份 prompt 输入；competition.ok=false 时不塞 null 假值', () => {
  const comp = competitionSummaryOf({
    ok: true,
    nodeId: '123',
    sampleSize: 100,
    top3BrandSharePct: 48.5,
    newWindows: {m3: {countSharePct: 12.3}},
    lowReview: {salesSharePct: 30.2, maxReviewsLine: 200},
    candidatePositions: [],
    signals: [{level: 'caution', code: 'x', text: 't'}],
  });
  assert.equal(comp.top3BrandSharePct, 48.5);
  assert.equal(comp.new3mCountSharePct, 12.3);

  const p = {asin: 'B0A', sales: 4000, salesOverHot: true, competition: comp};
  const refIn = blueoceanReferenceRankInput([p]).rows[0];
  const wtIn = blueoceanWeightRankInput([p]).rows[0];
  for (const row of [refIn, wtIn]) {
    assert.equal(row.sales_over_hot, 1);
    assert.equal(row.category_brand_top3_share_pct, 48.5);
    assert.equal(row.new3m_sample_count_share_pct, 12.3);
    assert.equal(row.low_review_sales_share_pct, 30.2);
    assert.equal(row.competition_caution_count, 1);
  }
  assert.match(
    blueoceanReferenceRank.build(refIn && blueoceanReferenceRankInput([p]))[0].content,
    /category_brand_top3_share_pct/,
  );
  assert.match(blueoceanWeightRank.build(blueoceanWeightRankInput([p]))[0].content, /sales_over_hot=1/);

  const noCompRow = blueoceanReferenceRankInput([{asin: 'B0B', competition: {ok: false}}]).rows[0];
  assert.equal('category_brand_top3_share_pct' in noCompRow, false, '未取到竞争结构时不把 null 当字段塞进模型输入');
});

test('本地模型失败：传 sortFallback 走统一参考分兜底且 stats.ok=false；不传保持原顺序', async () => {
  const list = [
    {asin: 'B0LOW', sales: 110},
    {asin: 'B0HIGH', sales: 350, revenueDerived: 12000, trendYoy: 30, reviews: 50, star: 4.5},
  ];
  const fallback = (chunk) => sortByReferenceScore(chunk);
  const ref = await rankBlueoceanReferences(list, {
    run: async () => ({ok: false, errors: ['离线模拟模型不可用']}),
    sortFallback: fallback,
  });
  assert.deepEqual(
    ref.order.map((p) => p.asin),
    ['B0HIGH', 'B0LOW'],
  );
  assert.equal(ref.stats.ok, false, '兜底排序绝不能冒充模型排成');

  const {rankBlueoceanWeighted} = await import('../programs/blueocean/weight-rank.mjs');
  const wt = await rankBlueoceanWeighted(list, {
    run: async () => {
      throw new Error('offline unavailable');
    },
    sortFallback: fallback,
  });
  assert.deepEqual(
    wt.order.map((p) => p.asin),
    ['B0HIGH', 'B0LOW'],
  );
  assert.equal(wt.stats.ok, false);
});

test('阶段 3 富化：按 nodeId 去重只拉一次、>3000 所在类目优先、超 maxCats 与预算不足都写明原因不硬调', async () => {
  const calls = [];
  const fakeFetch = async (nid) => {
    calls.push(nid);
    return {
      products: [
        prodRow(1, {online_date: '2025-01-01'}),
        prodRow(2, {online_date: '2025-01-01', brand: 'BigBrand'}),
        prodRow(3, {online_date: '2025-01-01'}),
      ],
    };
  };
  // maxCats=1：HOT_NODE（第 2 个候选）应优先于普通节点先拉
  const list = [
    {asin: 'N1', marketNodeId: '111', market: 'NormalCat', sales: 200},
    {asin: 'H1', marketNodeId: '999', market: 'HotCat', sales: 4500, salesOverHot: true},
    {asin: 'H2', marketNodeId: '999', market: 'HotCat', sales: 3800, salesOverHot: true},
  ];
  const s1 = await attachCompetitionStructure(makeCtx(), list, {
    cfg: {competitionEnabled: true, competitionMaxCats: 1},
    fetchCategoryProductsFn: fakeFetch,
  });
  assert.deepEqual(calls, ['999'], '只拉 1 个类目时必须拉 >3000 所在的 999，且 999 下两候选去重只调一次');
  assert.equal(s1.nodesChecked, 1);
  assert.equal(s1.nodesSkippedByLimit, 1);
  assert.equal(list[1].competition.ok, true);
  assert.equal(list[1].competition.salesOverHot, true);
  assert.ok(list[1].competition.hotNote && list[1].competition.hotNote.includes('>3000'));
  assert.equal(list[2].competition.ok, true, '同 999 类目下的第二个候选共享本次分析');
  assert.equal(list[0].competition.ok, false);
  assert.match(list[0].competition.reason, /competition-max-cats=1/);

  // 预算不足：actualCredits 已贴近 CREDIT_BUDGET，一次都不能拉
  calls.length = 0;
  const list2 = [{asin: 'B0X', marketNodeId: '555', market: 'Cat5', sales: 200}];
  const s2 = await attachCompetitionStructure(makeCtx({CREDIT_BUDGET: 110, actualCredits: () => 105}), list2, {
    cfg: {competitionEnabled: true, competitionMaxCats: 5},
    fetchCategoryProductsFn: fakeFetch,
  });
  assert.equal(calls.length, 0, '预算不足必须 0 次接口调用');
  assert.ok(s2.stoppedByBudget && s2.stoppedByBudget.includes('预算'));
  assert.equal(list2[0].competition.ok, false);

  // 守卫中途抛 budgetStop：停止后续类目、不向外抛崩主流程
  calls.length = 0;
  const list3 = [
    {asin: 'B1', marketNodeId: '1', market: 'C1', sales: 120},
    {asin: 'B2', marketNodeId: '2', market: 'C2', sales: 120},
  ];
  const err = new Error('credit budget reached');
  err.budgetStop = true;
  const s3 = await attachCompetitionStructure(makeCtx(), list3, {
    cfg: {competitionEnabled: true, competitionMaxCats: 5},
    fetchCategoryProductsFn: async (nid) => {
      calls.push(nid);
      throw err;
    },
  });
  assert.equal(calls.length, 1, '第一次触发预算守卫后应立即停止后续类目');
  assert.ok(s3.stoppedByBudget);
  assert.equal(list3[1].competition.ok, false);
});

test('入围口碑富化：默认只查前 N 名差评页+客户之声，不自动建 QA/卖点、不改 picks 顺序、同步 candidateData', async () => {
  const picks = [
    {asin: 'P1', title: 'Ruler 92cm', direction: 'ruler', sales: 150},
    {asin: 'P2', title: 'Tool soft', direction: 'craft tool', sales: 200},
    {asin: 'P3', title: 'Third item', direction: 'stand', sales: 180},
  ];
  const candidateData = picks.map((p) => ({...p}));
  const calls = {reviews: [], cs: [], feat: [], qa: []};
  const deps = {
    cfg: {voiceEnabled: true, voiceTop: 2, voiceFeatures: false, voiceQa: false},
    fetchReviewsFn: async (asin) => {
      calls.reviews.push(asin);
      return {
        reviewType: 'Negative',
        reviews: [
          {star: 1, title: 'Only 92 cm long, not a meter ruler', content: 'Only 92 cm long, not a meter ruler'},
        ],
      };
    },
    fetchCsFn: async (asin) => {
      calls.cs.push(asin);
      return {summary: 'Good overall', topics: [{keyword: 'sturdy', mention: 40, positive: 30, negative: 10}]};
    },
    fetchFeaturesFn: async (w) => {
      calls.feat.push(w);
      return {features: []};
    },
    fetchQaFn: async (opts) => {
      calls.qa.push(opts);
      return {ok: true, questions: []};
    },
  };
  const ctx = makeCtx();
  const summary = await attachFinalistVoicePack(ctx, {picks, candidateData}, deps);
  assert.equal(summary.checkedCount, 2);
  assert.deepEqual(calls.reviews, ['P1', 'P2']);
  assert.deepEqual(calls.cs, ['P1', 'P2']);
  assert.equal(calls.feat.length, 0, '默认不自动查卖点');
  assert.equal(calls.qa.length, 0, '默认绝不自动建 QA 任务');
  assert.equal(picks[2].voicePack, undefined, '第 3 名不在默认前 2 范围内');
  assert.deepEqual(
    picks.map((p) => p.asin),
    ['P1', 'P2', 'P3'],
    '口碑补充不改动候选顺序',
  );
  assert.ok(
    picks[0].voicePack.pain.themes.some((t) => t.label === '尺寸/适配不符'),
    '92cm 原句必须命中尺寸/适配',
  );
  assert.equal(picks[0].voicePack.qa.ok, false);
  for (const cd of candidateData.slice(0, 2)) {
    const p = picks.find((x) => x.asin === cd.asin);
    assert.deepEqual(cd.voicePack, p.voicePack, 'candidateData 必须与 picks 的 voicePack 深等');
  }

  // --buyer-voice 已查过的候选不重复调 product_customers_say
  calls.cs.length = 0;
  const pB = [{asin: 'PB', sales: 150, buyerVoice: {summary: 'existing voice', topics: [{keyword: 'a'}]}}];
  await attachFinalistVoicePack(
    makeCtx(),
    {picks: pB, candidateData: [{...pB[0]}]},
    {...deps, cfg: {voiceEnabled: true, voiceTop: 1, voiceFeatures: false, voiceQa: false}},
  );
  assert.equal(calls.cs.length, 0, '已由 --buyer-voice 查过的客户之声不重复扣 1 积分');
  assert.equal(pB[0].voicePack.customers.totalMentions, null, '只有 5 条切片时不重算总提及数，写缺不补 0');
});

test('卖点矛盾行清洗 + 同词共享去重 + 查询词字面重合弱提示 + 口碑信号样本薄不扣重分', async () => {
  const rawFeat = {
    productName: 'quilling tools',
    sample: 'top 20',
    features: [
      {feature: 'Quilling Kit/Tools', productCountShare: 0, monthlySalesShare: 51.8},
      {feature: 'Plastic Storage Box', productCountShare: 40, monthlySalesShare: 20},
      {feature: 'Metal Hook', productCountShare: 30, monthlySalesShare: 15},
      {feature: 'Cotton Bag', productCountShare: 20, monthlySalesShare: 10},
    ],
  };
  const f = analyzeFeaturesCoverage(rawFeat, {
    title: 'Quilling Paper Strips',
    asin: 'B0F',
    queryWord: 'quilling tools',
  });
  assert.equal(f.inconsistentCount, 1, 'pcs=0 而 mss>0 的平台矛盾行必须被剔除');
  assert.equal(f.inconsistentFeatures[0].feature, 'Quilling Kit/Tools');
  assert.ok(!f.features.some((x) => x.feature === 'Quilling Kit/Tools'));
  assert.ok(!f.coverageGaps.some((x) => x.feature === 'Quilling Kit/Tools'), '矛盾行不能进超配卖点线索');
  assert.equal(
    f.topFeatureQueryOverlap.overlapWeak,
    true,
    '剔除矛盾行后剩余 Top3 与 quilling tools 字面重合为 0 → 触发查询词提示',
  );
  assert.match(f.basis, /字面词根重合为 0/);

  // 同词共享：两个候选同 direction 时 fetchFeaturesFn 只调一次，但各自标题覆盖不同
  let featCalls = 0;
  const picks = [
    {asin: 'FA', title: 'Plastic Storage Box', direction: 'storage organizer', sales: 120},
    {asin: 'FB', title: 'Unrelated Item', direction: 'storage organizer', sales: 130},
  ];
  const featSummary = await attachFinalistVoicePack(
    makeCtx(),
    {picks, candidateData: []},
    {
      cfg: {voiceEnabled: true, voiceTop: 2, voiceFeatures: true, voiceQa: false},
      fetchReviewsFn: async () => ({reviews: []}),
      fetchCsFn: async () => ({summary: 's', topics: []}),
      fetchFeaturesFn: async () => {
        featCalls += 1;
        return {
          productName: 'storage organizer',
          features: [
            {feature: 'Plastic Storage Box', productCountShare: 60, monthlySalesShare: 70},
            {feature: 'Metal Lid', productCountShare: 30, monthlySalesShare: 20},
          ],
        };
      },
    },
  );
  assert.equal(featCalls, 1, '相同卖点查询词共享一次接口结果');
  assert.equal(
    featSummary.creditsEstimate,
    2 * 26 + 5,
    'creditsEstimate 须包含 2 个差评页+客户之声与 1 次卖点查询（同词只算一次）',
  );
  assert.equal(picks[0].voicePack.features.features[0].titleMentioned, true);
  assert.equal(picks[1].voicePack.features.features[0].titleMentioned, false);

  // voiceQa 显式开启时必须传 reuseExisting:true
  let seenQaOpts = null;
  await attachFinalistVoicePack(
    makeCtx(),
    {picks: [{asin: 'QA1', sales: 120}], candidateData: []},
    {
      cfg: {voiceEnabled: true, voiceTop: 1, voiceFeatures: false, voiceQa: true, voiceQaPolls: 3, voiceQaPollMs: 1000},
      fetchReviewsFn: async () => ({reviews: []}),
      fetchCsFn: async () => ({topics: []}),
      fetchQaFn: async (o) => {
        seenQaOpts = o;
        return {ok: false, reason: '任务还在采集'};
      },
    },
  );
  assert.equal(seenQaOpts.reuseExisting, true, '主流程显式开 QA 也必须复用已有任务，禁止重跑重复建任务扣费');

  // 口碑信号：样本薄只提示不扣重分；正常样本负面 35% 扣重分
  const thinSig = voiceReferenceSignal({
    customers: {ok: true, negativeSharePct: 50, topThemeSharePct: 40, totalMentions: 12, thinSample: true},
  });
  assert.ok(
    thinSig.score >= 0 && !thinSig.tags.some((t) => t.includes('≥30%')),
    `样本薄不按比例扣重分：${JSON.stringify(thinSig)}`,
  );
  const badSig = voiceReferenceSignal({
    customers: {ok: true, negativeSharePct: 35, topThemeSharePct: 12, totalMentions: 120, thinSample: false},
  });
  assert.ok(badSig.score <= -3 && badSig.level === 'caution');
  const driftSig = voiceReferenceSignal({features: f});
  assert.equal(driftSig.score, 0, '查询词漂移是查询侧问题，不能扣候选分');
  assert.ok(driftSig.queryHints.length >= 1);
});
