// blueocean-stage34-review-regressions.test.mjs — 阶段 3/4 独立评审打回回归测试（从 blueocean-stage34-integration.test.mjs 拆出）
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv} from './_offline.mjs';
import {makeCtx} from './_blueocean-stage34-helpers.mjs';

offlineEnv();

const {attachCompetitionStructure} = await import('../programs/blueocean/stage34-competition.mjs');
const {attachFinalistVoicePack} = await import('../programs/blueocean/stage4-finalist-voice.mjs');
const {stage34ReportLines} = await import('../programs/blueocean/stage34-report.mjs');
const {referenceScoreOf, sortByReferenceScore} = await import('../analyzers/reference-score.mjs');
const {voiceReferenceSignal} = await import('../analyzers/voice-signal.mjs');
const {analyzeFeaturesCoverage} = await import('../analyzers/voice-pack.mjs');
const {rankBlueoceanReferences} = await import('../programs/blueocean/reference-rank.mjs');

// ─────────────────────────────────────────────────────────────────────────────
// 独立评审打回 3 重要 + 4 小项的回归测试（2026-12-23 复评前补）
// ─────────────────────────────────────────────────────────────────────────────

test('复评①a：真实 reserveCallsForLater 分段线拦到线调用，finally 释放后给后续硬门留足调用且主流程不被拖垮', async () => {
  const {startRun, stats: bStats, guardedCall} = await import('../platforms/core/budget.mjs');
  const {fakeMcp} = await import('./_offline.mjs');
  try {
    const mcpCalls = fakeMcp((tool) => {
      if (tool === 'category_products') {
        return {
          data: [
            {asin: 'C1', monthly_sales_volume: 120, price: 20, rating_count: 50, online_date: '2026-01-01'},
            {asin: 'C2', monthly_sales_volume: 200, price: 25, rating_count: 60, online_date: '2026-01-01'},
          ],
        };
      }
      if (tool === 'product_detail') return {data: [{asin: 'X'}]};
      if (tool === 'common_usage_query') return {data: {credit_left: 50000}};
      throw new Error('意外工具 ' + tool);
    });
    // maxCalls=20，先把前面发现阶段用掉 8 次（模拟入口筛完进入阶段 3 富化时的现场）
    startRun({label: 'stage3-segment-offline', maxCalls: 20, platform: 'amazon', approveCredits: true});
    for (let i = 0; i < 8; i++) await guardedCall('product_detail', {asin: `B0PRE${i}`, amz_site: 'US'});
    assert.equal(bStats().calls, 8);

    // 给后续环节预留 10 次 → 分段线 stageCeiling = 20 - 10 = 10（阶段 3 最多再把 calls 推到 10，绝不吃后面 10 次）
    const list = Array.from({length: 8}, (_, i) => ({
      asin: `P${i}`,
      marketNodeId: String(5000 + i),
      market: `Cat${i}`,
      sales: 150,
    }));
    const summary = await attachCompetitionStructure(
      {SITE: 'US', CREDIT_BUDGET: 0, stats: bStats, log() {}}, // 故意不传 fetchCategoryProductsFn，走真实注册表能力 → 真实 guardedCall！
      list,
      {cfg: {competitionEnabled: true, competitionMaxCats: 8}, segmentReserveCalls: 10},
    );

    assert.equal(bStats().calls, 10, '真实 guardedCall 必须被分段线拦在第 10 次（预留的 10 次纹丝不动）');
    assert.equal(bStats().stageCeiling, null, '结束后分段线必须已释放（finally 还原），不能影响后续硬门');
    assert.equal(bStats().remaining, 10, '后续硬门还剩整整 10 次调用可用');
    assert.ok(summary.stoppedByBudget, '分段线触发必须记进 stoppedByBudget 如实披露');
    assert.match(summary.stoppedByBudget, /本段额度到线|额度\/预算守卫触发/);
    assert.equal(summary.nodesOk, 2, '只真正拉成了 2 个类目（8→9→10 两次）');
    assert.equal(summary.nodesChecked, 2, '第 3 次未发网即被分段线拦截，不计入 nodesChecked');
    const realPaidCatCalls = mcpCalls.filter((c) => c.tool === 'category_products').length;
    assert.equal(realPaidCatCalls, 2, '第 3 次请求在发网络前就被守卫拦下，fakeMcp 只收到 2 次付费调用');
    assert.equal(summary.creditsEstimate, 20, '预估积分只按真正发出的 2 次累加（不写虚假调用费）');
    assert.equal(list[0].competition.ok, true);
    assert.equal(list[3].competition.ok, false, '后面没轮到的类目写 ok:false 与原因，不伪造数据');

    // 模拟后续硬门接着花调用：分段线已释放，剩余 10 次能正常花（能再调 product_detail）
    await guardedCall('product_detail', {asin: 'B0AFTERHARDGATE', amz_site: 'US'});
    assert.equal(bStats().calls, 11, '后续硬门在阶段 3 结束后能继续调用');
  } finally {
    // 复位全局预算 state，避免影响同文件其它测试
    startRun({label: 'reset-after-segment', maxCalls: 100000, platform: 'amazon', approveCredits: true});
  }
});

test('复评①b：stage34BudgetGuard 先刷新余额再复核剩余调用（桩模拟刷新改动 remaining：12→9 时须先刷新再复核；2026-12-26 起真实余额查询不占调用名额）', async () => {
  const {stage34BudgetGuard} = await import('../programs/blueocean/stage34-competition.mjs');
  let rem = 10;
  const ctx = {
    CREDIT_BUDGET: 0, // 单测调用余量，不让积分预算干扰
    stats: () => ({remaining: rem}),
    refreshBalanceIfSpent: async () => {
      rem -= 3; // 桩模拟刷新期间 remaining 变化（真查询 2026-12-26 起不占调用名额；这里只验证“先刷新再复核”的顺序）
    },
  };
  const g = await stage34BudgetGuard(ctx, 10, 8);
  assert.equal(g.ok, false, '刷新前 10 ≥ 8 但刷新后 7 < 8，必须先刷新再复核才不会误放行');
  assert.match(g.reason, /刷新余额后/);

  rem = 12;
  const ok = await stage34BudgetGuard(ctx, 10, 8);
  assert.equal(ok.ok, true, '刷新后 9 ≥ 8 则正常放行');
});

test('复评②：>20 分块时部分块/全部块模型失败 → 统一走一次全池全局参考分兜底（不是块内排序拼接）', async () => {
  const {rankBlueoceanWeighted} = await import('../programs/blueocean/weight-rank.mjs');
  // 构造 45 条分数交错的数据，保证「逐块排再拼」与「全池排」确实不同
  const items = Array.from({length: 45}, (_, i) => ({
    asin: `B0${String(i).padStart(3, '0')}`,
    sales: 100 + ((i * 37) % 400),
    revenueDerived: 1000 + ((i * 991) % 20000),
    trendYoy: ((i * 13) % 50) - 10,
    reviews: (i * 29) % 300,
    star: 3.8 + (i % 6) * 0.1,
    signals: {rank: 1000 + ((i * 733) % 50000)},
  }));
  const globalExpected = sortByReferenceScore(items, {salesMin: 100}).map((p) => p.asin);
  const naiveChunkConcat = [items.slice(0, 20), items.slice(20, 40), items.slice(40)]
    .map((c) => sortByReferenceScore(c, {salesMin: 100}))
    .flat()
    .map((p) => p.asin);
  assert.notDeepEqual(globalExpected, naiveChunkConcat, '测试前提：数据确实能区分全局排与块内拼接');

  // A. 第 1、3 块失败、第 2 块模型成功（模型给逆序）→ 仍应整体走全池全局参考分兜底
  let calls = 0;
  const mixed = await rankBlueoceanReferences(items, {
    size: 20,
    sortFallback: (list) => sortByReferenceScore(list, {salesMin: 100}),
    run: async () => {
      calls += 1;
      if (calls === 2)
        return {
          ok: true,
          value: {
            order: items.slice(20, 40).map((_, idx) => String(20 - idx)),
            notes: {21: '局部模型理由'},
          },
        };
      return {ok: false, errors: ['模拟该块本地模型失败']};
    },
  });
  assert.deepEqual(
    mixed.order.map((p) => p.asin),
    globalExpected,
    '有任一块失败时必须全池一次兜底',
  );
  assert.equal(mixed.stats.ok, false);
  assert.equal(mixed.stats.fallbackUsed, true);
  assert.equal(mixed.notes.size, 0, '全局兜底后不能保留局部模型理由误导读者');
  assert.equal(new Set(mixed.order).size, 45, '不丢不重');

  // B. 三块全失败（weight-rank 同口径）
  const allFail = await rankBlueoceanWeighted(items, {
    size: 20,
    sortFallback: (list) => sortByReferenceScore(list, {salesMin: 100}),
    run: async () => {
      throw new Error('全部不可用');
    },
  });
  assert.deepEqual(
    allFail.order.map((p) => p.asin),
    globalExpected,
  );
  assert.equal(allFail.stats.ok, false);
  assert.equal(allFail.stats.fallbackUsed, true);

  // C. 全部块成功 → 用模型顺序、不走兜底
  const allOk = await rankBlueoceanReferences(items, {
    size: 20,
    sortFallback: (list) => sortByReferenceScore(list, {salesMin: 100}),
    run: async (name, input) => ({
      ok: true,
      value: {order: input.rows.map((r) => String(r.id)).reverse()},
    }),
  });
  assert.equal(allOk.stats.ok, true);
  assert.equal(allOk.stats.fallbackUsed, false);
});

test('复评③：fetchBuyerQuestions 返回 submittedNew 真实标志；QA 预估按新建 5 / 复用 0 精确累加', async () => {
  const {fetchBuyerQuestions} = await import('../platforms/amazon/cli.mjs');
  const noSleep = async () => {};
  // A. 复用已完成任务 → submittedNew=false
  const reuseDone = await fetchBuyerQuestions({
    asin: 'B0A',
    sleep: noSleep,
    reuseExisting: true,
    call: (ep) => {
      if (ep === 'AlexaQuestionsCollectionStatusQuery') return {Code: 0, Data: [{TaskId: 888, Status: 2}]};
      if (ep === 'AlexaQuestionsCollectionResultQuery') return {Code: 0, Data: []};
      throw new Error('不应调提交 ' + ep);
    },
  });
  assert.equal(reuseDone.submittedNew, false);

  // B. 窗口内无已有任务（首轮预查 StatusQuery 返回空）→ 真新建任务 → 后台一直 Status=99 → 超时抛错对象带 submittedNew=true
  let timedOutErr = null;
  let sqCount = 0;
  try {
    await fetchBuyerQuestions({
      asin: 'B0B',
      maxPolls: 1,
      pollMs: 1000,
      sleep: noSleep,
      reuseExisting: true,
      call: (ep) => {
        if (ep === 'AlexaQuestionsCollectionStatusQuery') {
          sqCount += 1;
          // sq=1 是 reuseExisting 预查（空，触发新建）；sq>=2 是提交后轮询（在采 99）
          return {Code: 0, Data: sqCount === 1 ? [] : [{TaskId: 999, Status: 99}]};
        }
        if (ep === 'AlexaQuestionsCollection') return {Code: 0, Data: 999};
        if (ep === 'AlexaQuestionsCollectionResultQuery') return {Code: 99, Message: '采集中'};
        throw new Error('unexpected ' + ep);
      },
    });
  } catch (e) {
    timedOutErr = e;
  }
  assert.ok(timedOutErr && /还在采/.test(timedOutErr.message));
  assert.equal(timedOutErr.submittedNew, true, '新建后超时抛错也要带出 submittedNew=true 供成本预估');

  // C. 入围富化汇总：P1 新建、P2 复用、P3 新建后超时 → 预估 = 3*26 + 2*5 = 88，新建计数 2、复用计数 1
  const picks = [
    {asin: 'P1', title: 't1', sales: 150},
    {asin: 'P2', title: 't2', sales: 150},
    {asin: 'P3', title: 't3', sales: 150},
  ];
  const s = await attachFinalistVoicePack(
    makeCtx(),
    {picks, candidateData: []},
    {
      cfg: {voiceEnabled: true, voiceTop: 3, voiceFeatures: false, voiceQa: true, voiceQaPolls: 2, voiceQaPollMs: 1000},
      fetchReviewsFn: async () => ({reviews: []}),
      fetchCsFn: async () => ({summary: 'ok', topics: []}),
      fetchQaFn: async ({asin}) => {
        if (asin === 'P1') return {ok: true, questions: [{question: 'Q?', answer: 'A'}], submittedNew: true};
        if (asin === 'P2')
          return {
            ok: true,
            questions: [{question: 'Q2?', answer: 'A'}],
            submittedNew: false,
            note: '复用时间窗内已完成的采集任务（直接取已有结果，未重新建任务）',
          };
        const err = new Error('买家问答任务 123 等了 0 分钟还在采');
        err.submittedNew = true;
        throw err;
      },
    },
  );
  assert.equal(s.qaSubmittedNew, 2);
  assert.equal(s.qaReused, 1);
  assert.equal(s.creditsEstimate, 3 * 26 + 2 * 5, '3 人差评+客户之声 78 + 2 次新建 QA 10 = 88（复用那次不计 QA 费）');
  const reportTxt = stage34ReportLines({
    stage34: {competition: null, voice: s},
    picks,
  }).join('\n');
  assert.ok(reportTxt.includes('新建提交 2 个、复用取回 1 个'), '报告头直接写明 QA 新建与复用取回个数');
});

test('复评 4 小项：全矛盾卖点有明确 reason、口碑判不了带具体原因、哨兵评分/评论/月销不加分不罚分、no smell 不误判异味', async () => {
  const allBad = analyzeFeaturesCoverage(
    {
      productName: 'quilling tools',
      features: [
        {feature: 'Zero Product Feature A', productCountShare: 0, monthlySalesShare: 51.8},
        {feature: 'Zero Product Feature B', productCountShare: 0, monthlySalesShare: 32.5},
      ],
    },
    {title: 'Quilling', asin: 'B0ALLBAD'},
  );
  assert.equal(allBad.ok, false);
  assert.equal(allBad.inconsistentCount, 2);
  assert.match(allBad.reason, /全部因.*矛盾/);

  const {renderMarket} = await import('../programs/market/report.mjs');
  const {analyzeReviewPainPoints} = await import('../analyzers/voice-pack.mjs');
  const md = renderMarket({
    view: 'voice',
    platform: 'amazon',
    site: 'US',
    notes: [],
    candidates: [
      {
        asin: 'B0ALLBAD',
        title: 'Test',
        featureWord: 'quilling tools',
        pain: analyzeReviewPainPoints({reason: '无差评样本'}),
        customers: {ok: false, state: 'unavailable', reason: '无汇总', inconsistentCount: 0},
        features: allBad,
        qa: {state: 'unavailable', ok: false, reason: '未查'},
      },
    ],
  });
  assert.ok(md.includes('全部因') && !md.includes('undefined'), '报告在卖点全剔除时也展示具体原因且不出现 undefined');

  const unSig = voiceReferenceSignal({
    pain: {state: 'unavailable', reason: '差评页接口超时'},
    customers: {ok: false, state: 'unavailable', reason: '评论太少平台不给汇总'},
  });
  assert.equal(unSig.level, 'unavailable');
  assert.ok(
    unSig.tags[0].includes('差评页接口超时') || unSig.tags[0].includes('评论太少平台不给汇总'),
    '判不了时必须带上具体原因',
  );

  for (const s0 of [0, -1]) {
    const labels = referenceScoreOf({star: s0}, {salesMin: 100})
      .parts.map((x) => x.label)
      .join(' ');
    assert.ok(!/评分/.test(labels), `哨兵评分 ${s0} 不能加减分：${labels}`);
  }
  for (const r0 of [-1, -9999]) {
    const labels = referenceScoreOf({star: 4.5, reviews: r0}, {salesMin: 100})
      .parts.map((x) => x.label)
      .join(' ');
    assert.ok(!/评论/.test(labels), `负值哨兵评论数 ${r0} 不能加分：${labels}`);
  }
  const negSalesLabels = referenceScoreOf({sales: -1}, {salesMin: 100})
    .parts.map((x) => x.label)
    .join(' ');
  assert.ok(!/月销/.test(negSalesLabels), '月销 -1 哨兵不能当达标加分');

  const noSmell = analyzeReviewPainPoints({
    reviewType: 'Negative',
    reviews: [
      {star: 2, title: 'OK quality, no smell at all and no strong odor', body: 'Actually no smell and not odor heavy'},
    ],
  });
  assert.ok(!noSmell.themes.some((t) => t.key === 'odor'), `no smell 不能误判异味：${JSON.stringify(noSmell.themes)}`);
  const realSmell = analyzeReviewPainPoints({
    reviewType: 'Negative',
    reviews: [{star: 1, title: 'Smells like chemicals and strong chemical odor', body: 'smells bad'}],
  });
  assert.ok(
    realSmell.themes.some((t) => t.key === 'odor'),
    '真实异味必须仍命中',
  );
});

test('复评后顺手修的 2 个披露小项：QA 预算拦截不计入复用取回数；主报告透出卖点全矛盾剔除原因', async () => {
  const s = await attachFinalistVoicePack(
    makeCtx(),
    {picks: [{asin: 'QPB', title: 'x', sales: 120}], candidateData: []},
    {
      cfg: {voiceEnabled: true, voiceTop: 1, voiceFeatures: true, voiceQa: true},
      fetchReviewsFn: async () => ({reviews: []}),
      fetchCsFn: async () => ({summary: 'ok', topics: []}),
      fetchFeaturesFn: async () => ({
        productName: 'x',
        features: [{feature: 'BadFeat', productCountShare: 0, monthlySalesShare: 88}],
      }),
      fetchQaFn: async () => {
        const err = new Error('积分预算到线');
        err.submittedNew = false;
        throw err;
      },
    },
  );
  assert.equal(s.qaReused, 0, 'QA 调用失败/被预算拦截（未取到结果）不能算复用取回');
  assert.equal(s.qaSubmittedNew, 0);
  assert.equal(s.creditsEstimate, 26 + 5, '预估只含差评页 25 + 客户之声 1 + 卖点 5（QA 未新建不估 QA 费）');

  const md = stage34ReportLines({
    stage34: {competition: null, voice: s},
    picks: [
      {
        asin: 'QPB',
        voicePack: s.targets[0] && {
          features: analyzeFeaturesCoverage({
            productName: 'x',
            features: [{feature: 'BadFeat', productCountShare: 0, monthlySalesShare: 88}],
          }),
        },
      },
    ],
  }).join('\n');
  assert.ok(md.includes('卖点未采用') && md.includes('全部因'), '主报告必须写明卖点全被矛盾剔除的原因');
  assert.ok(!md.includes('undefined'));
});

test('2026-12-26：入口筛查已用超本段线时，阶段 3 直接写「参考项跳过」、0 调用，候选照常标注未拉原因', async () => {
  const {startRun, stats: bStats, state: bState} = await import('../platforms/core/budget.mjs');
  try {
    startRun({label: 'stage3-skip-over-ceiling', maxCalls: 1200, platform: 'amazon', approveCredits: true});
    bState.calls = 834; // 模拟入口筛查后已用 834 次（默认 max 1200 → 本段可用上限 600）
    let fetched = 0;
    const list = [0, 1, 2].map((i) => ({
      asin: `SK${i}`,
      marketNodeId: String(8800 + i),
      market: `SkipCat${i}`,
      sales: 150,
    }));
    const summary = await attachCompetitionStructure({SITE: 'US', CREDIT_BUDGET: 0, stats: bStats, log() {}}, list, {
      cfg: {competitionEnabled: true, competitionMaxCats: 8},
      fetchCategoryProductsFn: async () => {
        fetched += 1;
        return {products: []};
      },
    });
    assert.equal(fetched, 0, '不发任何 category_products 请求');
    assert.match(summary.stoppedByBudget ?? '', /参考项跳过/);
    assert.match(summary.stoppedByBudget ?? '', /已用 834 次/);
    assert.equal(summary.nodesChecked, 0);
    assert.equal(bStats().stageCeiling, null, '不留下分段线');
    assert.equal(bStats().calls, 834, '不占一次调用');
    assert.equal(
      list.every((c) => c.competition && c.competition.ok === false),
      true,
      '每个候选都写明未拉原因',
    );
    assert.match(list[0].competition.reason ?? '', /参考项跳过/);
  } finally {
    startRun({label: 'reset-after-stage3-skip', maxCalls: 100, platform: 'amazon', approveCredits: true});
  }
});
