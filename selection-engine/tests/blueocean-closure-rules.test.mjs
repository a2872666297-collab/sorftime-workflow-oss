// tests/blueocean-closure-rules.test.mjs — 源头方向防窄（防垫扎堆、防抛货）、守卫逐次积分硬顶与继承复核离线测试
// 全离线：0 Sorftime 接口调用、0 积分；fakeMcp 拦截网络，守卫走真实 guardedCall。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fakeMcp} from './_offline.mjs';
import {mkTmp, makeGoodPick, hardRuntime} from './_blueocean-closure-helpers.mjs';

const {startRun, guardedCall, stats, setRunCreditBudget, BudgetExceeded} = await import('../platforms/core/budget.mjs');
const {runBatches} = await import('../programs/blueocean/queue.mjs');
const {hasEntryGate, qualificationOf} = await import('../programs/blueocean/qualification.mjs');
const {gradeCandidate} = await import('../programs/blueocean/grade.mjs');
const {createVerifyCandidate} = await import('../programs/blueocean/verify-candidate.mjs');
const {wordClusterOf, directionClusterSummary, pickDiverseGroupWords, blendProfileDirections} =
  await import('../programs/blueocean/direction-diversity.mjs');
const {suggestDirections} = await import('../programs/blueocean/personalize.mjs');
const {isBulkyPhrase} = await import('../programs/blueocean/seed-pick.mjs');
const {
  PATENT_STATUS_UNIT_CREDITS,
  perCandidateVerifyBudget,
  localHardRecheck,
  selectInheritedPicks,
  applyPoolClosurePolicy,
  MAX_INHERIT_PICKS,
} = await import('../programs/blueocean/completion-closure.mjs');

// ---------- 一、守卫逐次积分硬顶与 runBatches 优雅承接 ----------
test('守卫逐次硬停：patent_request 按 150 实单价累计不超预算，发请求前就拦住且保留 0 积分查询', async (t) => {
  const calls = fakeMcp(async () => ({data: {ok: true}}));
  startRun({label: 'blueocean', maxCalls: 100, platform: 'amazon', noCreditCap: true});
  t.after(() => setRunCreditBudget(null));
  setRunCreditBudget(600); // 正好 4 件 × 150
  for (let i = 0; i < 4; i += 1) await guardedCall('patent_request', {publication_no: `USD${i}S`, refresh: true});
  assert.equal(stats().creditUsedMeasured, 600);
  let blocked = null;
  try {
    await guardedCall('patent_request', {publication_no: 'USD999S', refresh: true});
  } catch (e) {
    blocked = e;
  }
  assert.ok(blocked instanceof BudgetExceeded, '第 5 件必须抛 BudgetExceeded');
  assert.match(blocked.message, /积分预算 600/);
  assert.equal(calls.filter((c) => c.tool === 'patent_request').length, 4, '第 5 次绝不能发到服务端');
  // 0 积分查询不被预算线拦死，便于对账
  await guardedCall('common_usage_query', {});
  assert.ok(calls.some((c) => c.tool === 'common_usage_query'));
});

test('预算硬顶按不加 1.5 倍余量的单价累计（不因余量提前卡死第 1 件），startRun 默认重置为不设限', async (t) => {
  fakeMcp(async () => ({data: {ok: true}}));
  startRun({label: 'blueocean', maxCalls: 50, platform: 'amazon', noCreditCap: true});
  t.after(() => setRunCreditBudget(null));
  setRunCreditBudget(200); // 150 < 200 放行第 1 件；若误用 1.5×150=225 就会卡死第 1 件
  await guardedCall('patent_request', {publication_no: 'US1B1', refresh: true});
  assert.equal(stats().creditUsedMeasured, 150);
  await assert.rejects(guardedCall('patent_request', {publication_no: 'US2B1', refresh: true}), BudgetExceeded);
  startRun({label: 'other-program', maxCalls: 50, platform: 'amazon', noCreditCap: true});
  assert.equal(stats().creditBudgetLimit, null, '其它 startRun 默认不受上一轮预算线影响');
});

test('runBatches 接住守卫 BudgetExceeded 优雅标 unchecked 停机（不崩溃丢轮），普通错误照旧抛出', async (t) => {
  fakeMcp(async () => ({data: {ok: true}}));
  startRun({label: 'blueocean', maxCalls: 50, platform: 'amazon', noCreditCap: true});
  t.after(() => setRunCreditBudget(null));
  setRunCreditBudget(0); // 0 = 不设积分顶，这里改设 10 让 150 的 patent_request 必停
  setRunCreditBudget(10);
  const queue = [1, 2, 3].map((n) => ({asin: `B0B${n}`}));
  const verify = async (c) => {
    await guardedCall('patent_request', {publication_no: `U${c.asin}S`, refresh: true});
    return {status: 'passed'};
  };
  const out = await runBatches({queue, want: 3, batchSize: 3, verify, state: {credits: 0, callsLeft: 50, budget: 10}});
  assert.equal(out.qualified.length, 0);
  assert.equal(out.unchecked.length, 3, '未核候选全部如实标 unchecked');
  assert.equal(out.stopCode, 'BUDGET_LIMIT');
  assert.ok(queue.every((c) => c.queueStatus === 'unchecked'));

  await assert.rejects(
    runBatches({
      queue: [{asin: 'B0ERR'}],
      want: 1,
      batchSize: 1,
      verify: async () => {
        throw new Error('非预算真实代码异常');
      },
      state: {credits: 0, callsLeft: 50, budget: 10000},
    }),
    /非预算真实代码异常/,
    '非预算异常不得吞掉伪装成预算停',
  );
});

// ---------- 二、源头方向防窄与防抛货 ----------
test('形态簇按头名词归并：5 种不同用途的宠物垫全归同一 mat 簇，coaster 同簇，collar/toy 各自独立', () => {
  const mats = ['pet feeding mat', 'dog bowl mat', 'lick mat for dogs', 'litter mat', 'snuffle mat for dogs'];
  for (const w of mats) assert.equal(wordClusterOf(w), 'mat', `${w} 必须归入 mat 簇`);
  assert.equal(wordClusterOf('coasters set of 4'), 'mat');
  assert.equal(wordClusterOf('storage rack for closet'), 'rack');
  assert.notEqual(wordClusterOf('dog collar'), wordClusterOf('dog bowl'));
  assert.equal(
    pickDiverseGroupWords(
      mats.map((word, i) => ({word, score: 100 - i})),
      5,
    ).length,
    1,
    '同簇 5 个垫去重后只留 1 个',
  );
});

test('suggestDirections：垫类霸榜反例下每组同形态簇只出 1 个，抛货词不进建议，非垫非抛货方向能进', () => {
  const words = [
    // 8 个高战绩窄垫词（旧算法会全塞进前 5）
    ...[
      'pet feeding mat',
      'dog bowl mat',
      'lick mat for dogs',
      'litter mat',
      'snuffle mat for dogs',
      'puppy pad',
      'cooling mat',
      'cat mat',
    ].map((word) => ({word, topCat: 'Pet Supplies', yieldCats: 3, cats: 2})),
    {word: 'dog collar', topCat: 'Pet Supplies', yieldCats: 2, cats: 5},
    {word: 'dog chew toy', topCat: 'Pet Supplies', yieldCats: 1, cats: 4},
    {word: 'pet bowl', topCat: 'Pet Supplies', yieldCats: 2, cats: 6},
    // 抛货词（BULKY_FORM_PHRASES 命中），即便战绩高也绝不进画像建议
    {word: 'storage boxes', topCat: 'Home & Kitchen', yieldCats: 3, cats: 2},
    {word: 'dog bed', topCat: 'Pet Supplies', yieldCats: 3, cats: 2},
    {word: 'storage rack', topCat: 'Home & Kitchen', yieldCats: 3, cats: 2},
    // 非抛货的不同形态
    {word: 'coffee grinder', topCat: 'Home & Kitchen', yieldCats: 2, cats: 3},
    {word: 'window curtain', topCat: 'Home & Kitchen', yieldCats: 2, cats: 4},
    {word: 'candle holder', topCat: 'Home & Kitchen', yieldCats: 2, cats: 4},
    {word: 'garden glove', topCat: 'Home & Kitchen', yieldCats: 1, cats: 4},
  ];
  const profile = {site: 'US', capabilities: {certification: true}};
  const ds = suggestDirections(profile, {site: 'US', words});
  assert.ok(ds.length >= 2);
  for (const g of ds) {
    const clusters = g.seedWords.map(wordClusterOf);
    assert.equal(new Set(clusters).size, clusters.length, `${g.direction} 组内不得出现两个同形态簇词：${g.seedWords}`);
    for (const w of g.seedWords) assert.equal(isBulkyPhrase(w), false, `${w} 是抛货词，不得进画像建议`);
  }
  const pet = ds.find((d) => d.direction.includes('Pet Supplies'));
  assert.ok(pet);
  assert.ok(pet.seedWords.filter((w) => wordClusterOf(w) === 'mat').length <= 1, '宠物垫最多 1 个');
  assert.ok(
    pet.seedWords.some((w) => wordClusterOf(w) !== 'mat'),
    '非垫形态方向必须能入选建议',
  );
});

test('blendProfileDirections：交错+簇上限+显式 4 个探索（exploreCount=4），破掉原 4 组垫类直通且确定性可复现、手写词不经此路', () => {
  const groups = [
    {
      direction: 'Pet',
      seedWords: ['pet feeding mat', 'dog bowl mat', 'lick mat for dogs', 'litter mat', 'snuffle mat for dogs'],
    },
    {
      direction: 'Kitchen',
      seedWords: [
        'coasters set of 4',
        'dish drying mat',
        'under sink mat',
        'bathroom sink organizer',
        'dish drying rack',
      ],
    },
    {
      direction: 'Home',
      seedWords: [
        'beach towel clips',
        'pants hangers with clips',
        'corner shower caddy',
        'shower caddy hanging',
        'bathroom tray',
      ],
    },
    {
      direction: 'Cloth',
      seedWords: ['jewelry tray', 'jewelry boxes for women', 'watch box', 'bead organizer', 'bracelet display'],
    },
  ];
  const bankWords = Array.from({length: 60}, (_, i) => ({word: `unique explore item${i}`, weight: 1}));
  const opts = {
    groups,
    bankWords,
    seedsCount: 20,
    exploreCount: 4,
    seedTag: 'closure-fixed-seed',
    isBulky: isBulkyPhrase,
  };
  const r1 = blendProfileDirections(opts);
  const r2 = blendProfileDirections(opts);
  assert.deepEqual(r1.words, r2.words, '同种子混流结果完全可复现');
  assert.equal(r1.words.length, 20);
  assert.ok(r1.stats.exploreUsed >= 4, `显式 exploreCount=4 时至少留 4 个探索词（实得 ${r1.stats.exploreUsed}）`);
  assert.ok(
    r1.stats.clusters.mat <= r1.stats.clusterCap && r1.stats.clusterCap <= 2,
    `mat 簇必须受簇上限 ${r1.stats.clusterCap} 约束`,
  );
  assert.ok(r1.stats.clusterCount >= 8, `20 个方向应覆盖至少 8 个形态簇（实得 ${r1.stats.clusterCount}）`);
  // 探索词不全堆在末尾（均匀穿插）
  const exploreSet = new Set(r1.words.filter((w) => w.startsWith('unique explore item')));
  const last4 = r1.words.slice(-4).filter((w) => exploreSet.has(w)).length;
  assert.ok(last4 < 4, '探索词不得全部堆在最后 4 个位置');
  // 抛货词即使混进建议组也会被剔除
  const rBulky = blendProfileDirections({
    ...opts,
    groups: [{direction: 'X', seedWords: ['storage boxes', 'dog bed', 'mat a pad']}],
  });
  for (const w of rBulky.words) assert.equal(isBulkyPhrase(w), false);

  // 原样那轮 20 个病态词的源头统计如实抓得出扎堆（证明统计器能测出真实集中度）
  const realDirs = [...groups[0].seedWords, ...groups[1].seedWords, ...groups[2].seedWords, ...groups[3].seedWords];
  const before = directionClusterSummary(realDirs);
  assert.equal(before.total, 20);
  assert.ok(before.padTrayCount >= 8, `真实旧方向统计应识别出垫/盘托扎堆（实得 ${before.padTrayCount}）`);
});

test('手写 --directions 原样直通（源码顺序断言：手写分支在画像混流分支之前且走 directionList explicit）', async () => {
  const {readFileSync} = await import('node:fs');
  const src = readFileSync(new URL('../programs/blueocean/run-setup-directions.mjs', import.meta.url), 'utf8');
  const fnStart = src.indexOf('function pickDirections');
  const body = src.slice(fnStart, fnStart + 1800);
  const explicitIdx = body.indexOf("if (hasArg('directions')) return directionList(");
  const profileIdx = body.indexOf("hasArg('directions-from-profile')");
  assert.ok(explicitIdx > 0 && profileIdx > explicitIdx, '手写 --directions 分支必须先于画像混流原样直通');
});

// ---------- 三、防抛货与现行硬门继承复核 ----------
test('localHardRecheck：超重抛货（按计费重/实重判）、超 24 月上架、售价/月销破 hard 线全部拦截', () => {
  const rt = hardRuntime();
  assert.equal(localHardRecheck(makeGoodPick('B0OK'), rt, {strictMissing: true}), null);
  const bulky = makeGoodPick('B0HEAVY', {weightKg: 3.4});
  assert.match(localHardRecheck(bulky, rt, {strictMissing: true}), /重量门不过/);
  // 实重 1.2kg 但三围大体积重 4kg（20×20×30cm? 体积重=12000/6000=2kg 超 2kg）→ 计费重门也拦
  const dimHeavy = makeGoodPick('B0DIMHEAVY', {weightKg: 1.0, dimsCm: [30, 30, 20]});
  assert.match(localHardRecheck(dimHeavy, rt, {strictMissing: true}), /重量门不过/);
  const oldAge = makeGoodPick('B0OLD', {ageMonths: 36});
  assert.match(localHardRecheck(oldAge, rt, {strictMissing: true}), /上架.*超过/);
  const lowPrice = makeGoodPick('B0CHEAP', {price: 18});
  assert.match(localHardRecheck(lowPrice, rt, {strictMissing: true}), /售价.*低于/);
  const lowSales = makeGoodPick('B0LOW', {sales: 50});
  assert.match(localHardRecheck(lowSales, rt, {strictMissing: true}), /月销.*低于/);
});

test('selectInheritedPicks：只继承方向有重叠、过现行硬门与资格出口的好苗子，剔除超重品并保留继承来源', () => {
  const good1 = makeGoodPick('B0INHERIT1');
  const bulky1 = makeGoodPick('B0BULKYOLD', {weightKg: 4.2});
  const prior = {
    dir: '/tmp/prior-run-x',
    generatedAt: '2026-12-23T20:20:04.000Z',
    data: {directions: ['litter mat', 'coffee grinder'], picks: [good1, bulky1]},
  };
  const sel = selectInheritedPicks({prior, runtime: hardRuntime(), currentDirections: ['litter mat', 'dog toy']});
  assert.deepEqual(
    sel.items.map((p) => p.asin),
    ['B0INHERIT1'],
  );
  assert.equal(sel.skipped.length, 1);
  assert.equal(sel.skipped[0].asin, 'B0BULKYOLD');
  assert.match(sel.skipped[0].reason, /重量门不过/);
  assert.ok(sel.items[0].inheritedFrom?.runDir === '/tmp/prior-run-x');
  assert.equal(sel.plan.get('B0INHERIT1').result.reason, sel.items[0].grade.label, 'reason 必须与 grade.label 同字');
  assert.ok(qualificationOf(sel.items[0]).qualified, '继承品自带凭证与重算 grade，必须过资格出口');

  // 默认继承数量上限 MAX_INHERIT_PICKS 生效，防无限累积
  const many = Array.from({length: MAX_INHERIT_PICKS + 3}, (_, i) => makeGoodPick(`B0CAP${1000 + i}`));
  const capped = selectInheritedPicks({
    prior: {dir: '/tmp/p', generatedAt: '2026-12-23T00:00:00Z', data: {directions: ['litter mat'], picks: many}},
    runtime: hardRuntime(),
    currentDirections: ['litter mat'],
  });
  assert.equal(capped.items.length, MAX_INHERIT_PICKS);

  // 单候选全链预算公式透明（按 150/件法律状态单价现算，不是糊涂账）
  assert.equal(PATENT_STATUS_UNIT_CREDITS, 150);
  assert.equal(
    perCandidateVerifyBudget(),
    300 +
      120 +
      60 +
      4 * PATENT_STATUS_UNIT_CREDITS +
      450 +
      5 * PATENT_STATUS_UNIT_CREDITS +
      2 * PATENT_STATUS_UNIT_CREDITS,
  );

  // 方向完全不重叠不继承；无重叠字段但方向完全一致时不误拦
  const noOverlap = selectInheritedPicks({prior, runtime: hardRuntime(), currentDirections: ['unrelated garden tool']});
  assert.equal(noOverlap.items.length, 0);
  assert.match(noOverlap.skipReason, /无重叠/);
});

test('applyPoolClosurePolicy：继承合并与预算配足——默认预算给后段新候选足额专款，显式预算不超支，继承品不花后段预算', (t) => {
  const root = mkTmp();
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const priorDir = join(root, 'out/blueocean/2026-12-23-US-prior1');
  mkdirSync(priorDir, {recursive: true});
  writeFileSync(
    join(priorDir, 'blueocean.json'),
    JSON.stringify({
      generatedAt: '2026-12-23T20:20:04.000Z',
      profile: {site: 'US'},
      directions: ['litter mat'],
      picks: [makeGoodPick('B0PRIOROK'), makeGoodPick('B0PRIORFAT', {weightKg: 5})],
    }),
  );

  const mkCtx = (over = {}) => ({
    REPO: root,
    SITE: 'US',
    ...hardRuntime(),
    RESUMED_FROM: null,
    directions: ['litter mat', 'fresh word'],
    pickedPool: [makeGoodPick('B0NEW1'), makeGoodPick('B0NEW2')],
    creditBudgetExplicit: false,
    CREDIT_BUDGET: 15000,
    stats: () => ({creditUsedMeasured: 7000}),
    actualCreditsFresh: () => false,
    ...over,
  });

  const ctx1 = mkCtx();
  applyPoolClosurePolicy(ctx1, {hasArg: () => false, log: () => {}});
  assert.equal(ctx1.INHERIT_SUMMARY.inheritedCount, 1);
  assert.equal(ctx1.INHERIT_SUMMARY.skipped.length, 1, '超重旧品被挡下不继承');
  assert.equal(ctx1.pickedPool.length, 3, '池子 = 1 继承 + 2 新候选（继承不挤掉新候选名额）');
  const per = perCandidateVerifyBudget();
  assert.equal(ctx1.CLOSURE_BUDGET.newPoolCount, 2, '继承品走 0 积分直通不占后段新候选预算数');
  assert.ok(
    ctx1.ACTIVE_CREDIT_BUDGET - 7000 >= 2 * per,
    '默认预算须保证扣除前段已花后，后段专款不少于新候选 × 全链预算',
  );
  assert.ok(ctx1.ACTIVE_CREDIT_BUDGET >= 15000, '默认预算不低于原下限 15000');
  assert.equal(ctx1.CLOSURE_BUDGET.source, 'auto_pool_complete');

  // 前段吃得多时（已花 12000）：预算自动抬到 12000 + 2×per，保证后段专款一分不少、不被前段挤占
  const ctxHigh = mkCtx({stats: () => ({creditUsedMeasured: 12000})});
  applyPoolClosurePolicy(ctxHigh, {hasArg: () => false, log: () => {}});
  assert.equal(ctxHigh.ACTIVE_CREDIT_BUDGET, 12000 + 2 * per);
  assert.equal(ctxHigh.ACTIVE_CREDIT_BUDGET - 12000, 2 * per, '前段花 12000 后仍足额给后段留出 2 个新候选专款');
  // 清理守卫全局预算，避免影响后续测试
  setRunCreditBudget(null);
  t.after(() => setRunCreditBudget(null));

  // 显式 8000 不超支、绝不偷偷加钱
  const ctx2 = mkCtx({creditBudgetExplicit: true, CREDIT_BUDGET: 8000});
  applyPoolClosurePolicy(ctx2, {hasArg: () => false, log: () => {}});
  assert.equal(ctx2.ACTIVE_CREDIT_BUDGET, 8000);
  assert.equal(ctx2.CLOSURE_BUDGET.source, 'user_explicit');
  // 2026-12-26：余额预检封顶的预算按 balance_cap 记，不再按 auto_pool_complete 抬回 15000
  const ctxCap = mkCtx({
    creditBudgetExplicit: true,
    creditBudgetCappedByBalance: true,
    CREDIT_BUDGET: 8531,
    balancePreflight: {balance: 9031, reserve: 500},
  });
  applyPoolClosurePolicy(ctxCap, {hasArg: () => false, log: () => {}});
  assert.equal(ctxCap.ACTIVE_CREDIT_BUDGET, 8531);
  assert.equal(ctxCap.CLOSURE_BUDGET.source, 'balance_cap');
  assert.equal(ctxCap.CLOSURE_BUDGET.balance, 9031);
  assert.equal(ctxCap.CLOSURE_BUDGET.reserve, 500);

  // --no-inherit-picks 关闭继承；续跑（RESUMED_FROM 非空）不重复叠继承
  const ctx3 = mkCtx();
  applyPoolClosurePolicy(ctx3, {hasArg: (f) => f === 'no-inherit-picks', log: () => {}});
  assert.equal(ctx3.INHERIT_SUMMARY.inheritedCount, 0);
  const ctx4 = mkCtx({RESUMED_FROM: {runDir: priorDir}});
  applyPoolClosurePolicy(ctx4, {hasArg: () => false, log: () => {}});
  assert.equal(ctx4.INHERIT_SUMMARY.inheritedCount, 0, '续跑本身已在核未核候选，不再额外叠一轮新继承');
  setRunCreditBudget(null);
});

test('继承候选通过 runBatches 走真实资格出口：有完整证据 0 额外核查调用进合格名单；证据被破坏立刻拦下', async () => {
  const good = makeGoodPick('B0INHERITQ');
  // 给 verify 一个最小 runtime：只走 plan.result 直通分支，不触任何付费 screen
  const calls = {account: 0, ads: 0, keyword: 0, image: 0};
  const runtime = {
    ...hardRuntime(),
    RESUME_PLAN: null,
    INHERIT_PLAN: new Map([[good.asin, {result: {status: 'passed', stage: 'account', reason: good.grade.label}}]]),
    beginSpan: () => ({}),
    endSpan: () => {},
    hasEntryGate,
    refreshBalanceIfSpent: async () => {},
    accountScreen: async () => (calls.account++, {status: 'pass'}),
    adsScreen: async () => (calls.ads++, {status: 'pass'}),
    finalizeAccountAfterAds: () => ({status: 'pass'}),
    capitalSnapshotFor: () => ({}),
    budgetScreen: () => null,
    keywordPatentScreen: async () => (calls.keyword++, {status: 'pass'}),
    imagePatentScreen: async () => (calls.image++, {status: 'pass'}),
    gradeCandidate,
  };
  const verify = createVerifyCandidate(runtime);
  const out = await runBatches({
    queue: [good],
    want: 1,
    batchSize: 5,
    verify,
    state: {credits: 0, callsLeft: 100, budget: 10000},
  });
  assert.equal(out.qualified.length, 1);
  assert.equal(calls.account + calls.ads + calls.keyword + calls.image, 0, '继承已核完通过品绝不重花核查接口');

  // 破坏证据（扣广告后利润为负，属 hardRejectionReasons）→ 资格出口必须拦下，不许“自称 passed 就进”
  const broken = makeGoodPick('B0BROKENQ');
  broken.account = {...broken.account, netAfterAd: -2};
  broken.grade = gradeCandidate(broken); // 让重算一致，但 hardRejectionReasons 仍因亏损判不通过
  runtime.INHERIT_PLAN = new Map([
    [broken.asin, {result: {status: 'passed', stage: 'account', reason: broken.grade.label}}],
  ]);
  const out2 = await runBatches({
    queue: [broken],
    want: 1,
    batchSize: 5,
    verify: createVerifyCandidate(runtime),
    state: {credits: 0, callsLeft: 100, budget: 10000},
  });
  assert.equal(out2.qualified.length, 0, '资格证据存在硬拒原因时，继承也不得进合格名单');
});
