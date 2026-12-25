// tests/blueocean-closure-resume.test.mjs — 续跑硬门复核、完整度、自动接续、报告与 R1 回归离线测试
// 全离线：0 Sorftime 接口调用、0 积分；fakeMcp 拦截网络，守卫走真实 guardedCall。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fakeMcp} from './_offline.mjs';
import {isoDir, mkTmp, makeGoodPick, hardRuntime} from './_blueocean-closure-helpers.mjs';

const {startRun, guardedCall, setRunCreditBudget} = await import('../platforms/core/budget.mjs');
const {runBatches} = await import('../programs/blueocean/queue.mjs');
const {grantEntryGate, hasEntryGate} = await import('../programs/blueocean/qualification.mjs');
const {gradeCandidate} = await import('../programs/blueocean/grade.mjs');
const {prepareResumeRun} = await import('../programs/blueocean/resume-run.mjs');
const {createVerifyCandidate} = await import('../programs/blueocean/verify-candidate.mjs');
const {wordClusterOf, directionClusterSummary} = await import('../programs/blueocean/direction-diversity.mjs');
const {perCandidateVerifyBudget, applyPoolClosurePolicy, buildCompletionSummary, decideAutoResume, closureCliArgError} =
  await import('../programs/blueocean/completion-closure.mjs');
const {closureCardMdLines, closurePlainLines} = await import('../programs/blueocean/closure-report.mjs');
const {renderBlueoceanMarkdown} = await import('../programs/blueocean/markdown.mjs');
const {buildBlueoceanModel, renderHtml} = await import('../programs/html-report.mjs');

// ---------- 四、续跑现行硬门复核 + 完整度 + 自动接续决策 + 报告 ----------
test('prepareResumeRun：上轮 passed 里的超重品按现行硬门复核拦下，合规 passed 仍 0 调用复用', (t) => {
  const dir = mkTmp();
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const good = makeGoodPick('B0OLDGOOD');
  const fat = makeGoodPick('B0OLDFAT', {weightKg: 3.8});
  const pack = (p) => ({...p, queueStatus: 'passed', queueStage: 'account', queueReason: p.grade.label});
  writeFileSync(
    join(dir, 'blueocean.json'),
    JSON.stringify({
      generatedAt: '2026-12-23T20:20:04.000Z',
      directions: ['tray'],
      passedMarkets: [],
      blockedMarkets: [],
      queue: {counts: {unchecked: 0}},
      candidates: [pack(good), pack(fat)],
      picks: [good, fat],
    }),
  );
  const ctx = {REPO: dir, ...hardRuntime(), UTILITY_REVIEW: {}, log: () => {}};
  const r = prepareResumeRun(ctx, dir);
  const goodEntry = r.RESUME_PLAN.get('B0OLDGOOD');
  assert.equal(goodEntry?.result?.status, 'passed', '合规已核完 passed 候选续跑直接复用不重查');
  const fatEntry = r.RESUME_PLAN.get('B0OLDFAT');
  assert.equal(fatEntry?.result?.status, 'rejected', '上轮超重品在新重量硬门下不得按 passed 复用');
  assert.match(fatEntry.result.reason, /重量门/);
});

test('buildCompletionSummary：候选池未核完写 incomplete 与可照抄续跑命令；全部核完才写 complete', () => {
  const base = {
    ...hardRuntime(),
    outDir: 'out/blueocean/test-incomplete',
    poolSizeTotal: 7,
    CREDIT_BUDGET: 9000,
    pipeline: {unchecked: [{asin: 'A'}, {asin: 'B'}], qualified: [{}, {}, {}, {}], stop: '本轮积分预算 9000 到线'},
    picks: [{asin: 'P1'}, {asin: 'P2', inheritedFrom: {runDir: 'x'}}],
    CLOSURE_BUDGET: {budget: 9000, source: 'user_explicit', newPoolCount: 7},
  };
  const inc = buildCompletionSummary(base);
  assert.equal(inc.status, 'incomplete');
  assert.equal(inc.poolChecked, 5);
  assert.equal(inc.poolUnchecked, 2);
  assert.equal(inc.inheritedInPicks, 1);
  assert.equal(inc.newInPicks, 1);
  assert.ok(inc.resumeCommand.includes('--resume-run=out/blueocean/test-incomplete --credit-budget='));
  assert.ok(inc.suggestedResumeBudget >= 2 * 150, '续跑预算建议覆盖未核候选');
  assert.match(inc.note, /本轮未完成/);

  const done = buildCompletionSummary({...base, pipeline: {unchecked: [], qualified: []}});
  assert.equal(done.status, 'complete');
  assert.equal(done.resumeCommand, null);
});

test('decideAutoResume：只自动接续预算中断且有未核候选的上轮；--fresh-run / 手写方向 / 改硬门 / 停损轮不自动续跑', (t) => {
  const root = mkTmp();
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const writePrior = (stop, unchecked, budgetStop = null) => {
    const d = join(root, 'out/blueocean/2026-12-24-US-prior-auto');
    mkdirSync(d, {recursive: true});
    writeFileSync(
      join(d, 'blueocean.json'),
      JSON.stringify({
        generatedAt: '2026-12-24T12:00:00.000Z',
        profile: {site: 'US'},
        budgetStop,
        queue: {stop, counts: {unchecked}},
      }),
    );
    return d;
  };

  const d1 = writePrior('积分预算不够：已用 8574，keyword 还要预留 630，预算 9000', 2);
  const auto1 = decideAutoResume({repo: root, site: 'US'});
  assert.equal(auto1.dir, d1);
  assert.equal(auto1.auto, true);

  for (const opts of [{freshRun: true}, {hasExplicitDirs: true}, {gateOverrides: true}]) {
    assert.equal(decideAutoResume({repo: root, site: 'US', ...opts}).dir, null, `${JSON.stringify(opts)} 时不自动续跑`);
  }

  writePrior('停损：连续 3 个候选都被算账/经济筛掉，继续查大概率同样结果', 4);
  assert.equal(decideAutoResume({repo: root, site: 'US'}).dir, null, '主动停损轮不自动续跑');

  writePrior('积分预算不够', 0, null);
  assert.equal(decideAutoResume({repo: root, site: 'US'}).dir, null, '无未核候选不自动续跑');

  const exp = decideAutoResume({repo: root, site: 'US', explicitDir: 'out/custom', freshRun: true});
  assert.equal(exp.dir, 'out/custom', '显式 --resume-run 优先级最高');
});

test('closureCliArgError 校验探索名额参数，且在校验链中早于 loadConfigCore/startRun 执行', async () => {
  assert.equal(
    closureCliArgError(() => null),
    null,
  );
  for (const bad of ['-1', '1.5', 'abc', '1.2']) {
    const err = closureCliArgError((name) => (name === 'direction-explore-count' ? bad : null));
    assert.ok(err && err.includes('--direction-explore-count'), `${bad} 必须报错`);
  }
  assert.equal(
    closureCliArgError((name) => (name === 'direction-explore-count' ? '0' : null)),
    null,
  );

  const {readFileSync} = await import('node:fs');
  const src = readFileSync(new URL('../programs/blueocean.mjs', import.meta.url), 'utf8');
  const mainSrc = src.slice(src.indexOf('export async function main()'));
  const checkIdx = mainSrc.indexOf('assertClosureCliArgs(arg)');
  const cfgIdx = mainSrc.indexOf('await loadConfigCore()');
  assert.ok(checkIdx > 0 && cfgIdx > checkIdx, '闭环参数校验必须在 loadConfigCore（联网查汇率前）执行');

  // 真实 CLI 子进程验证：非法 --direction-explore-count 直接 exit 2，不发网络
  const {spawnSync} = await import('node:child_process');
  const sub = spawnSync(
    process.execPath,
    ['selection-engine/programs/blueocean.mjs', '--direction-explore-count=abc'],
    {
      cwd: (await import('node:url')).fileURLToPath(new URL('../..', import.meta.url)),
      encoding: 'utf8',
      env: {...process.env, SORFTIME_OFFLINE: '1'},
      timeout: 20000,
    },
  );
  assert.equal(sub.status, 2, `非法探索名额必须 exit 2（实得 ${sub.status}，stderr=${sub.stderr}）`);
  assert.match(sub.stdout + sub.stderr, /--direction-explore-count/);
});

test('参数白名单双向登记：新闭环参数在 KNOWN_FLAGS 与 BLUEOCEAN_FLAGS 同时存在', async () => {
  const {BLUEOCEAN_FLAGS} = await import('../programs/catalog.mjs');
  const {KNOWN_FLAGS} = await import('../programs/blueocean.mjs');
  for (const f of ['direction-explore-count', 'fresh-run', 'no-inherit-picks']) {
    assert.ok(KNOWN_FLAGS.has(f), `KNOWN_FLAGS 缺 ${f}`);
    assert.ok(BLUEOCEAN_FLAGS.includes(f), `BLUEOCEAN_FLAGS 缺 ${f}`);
  }
});

test('报告三端渲染：Markdown 写回、首报、HTML 均带质量与完整度卡与源头形态覆盖，未完成时给出续跑路径', () => {
  const incomplete = {
    status: 'incomplete',
    poolTotal: 7,
    poolChecked: 5,
    poolUnchecked: 2,
    qualifiedTotal: 4,
    newInPicks: 3,
    inheritedInPicks: 1,
    budget: 9000,
    reasons: ['本轮积分预算 9000 到线'],
    suggestedResumeBudget: 5160,
    resumeCommand: 'node selection-engine/programs/blueocean.mjs --resume-run=out/blueocean/demo --credit-budget=5160',
    note: '本轮未完成',
  };
  const j = {
    generatedAt: '2026-12-24T12:00:00.000Z',
    directions: ['mat', 'tray', 'toy'],
    completion: incomplete,
    directionMix: directionClusterSummary(['mat', 'tray', 'toy']),
    closureBudget: {
      budget: 9000,
      source: 'user_explicit',
      newPoolCount: 7,
      perCandidateVerifyCredits: perCandidateVerifyBudget(),
    },
    inheritance: {enabled: true, inheritedCount: 1, skipped: []},
    picks: [{asin: 'B1', title: 'A', price: 30, sales: 120}],
    passedMarkets: [],
    blockedMarkets: [],
    candidates: [],
    gates: {},
    policy: {},
    funnel: {},
  };
  const md = closureCardMdLines(j).join('\n');
  assert.match(md, /本轮质量与完整度/);
  assert.match(md, /未完成（候选池未核完）/);
  assert.match(md, /5\/7 个已核完，未核完 \*\*2\*\* 个/);
  assert.match(md, /源头方向形态覆盖/);
  assert.match(md, /--resume-run=out\/blueocean\/demo/);
  assert.ok(closurePlainLines(j).some((s) => /本轮状态：未完成/.test(s)));

  // 真实整份报告渲染
  const mdFull = renderBlueoceanMarkdown(j, {site: 'US'});
  assert.match(mdFull, /## 本轮质量与完整度/);
  assert.match(mdFull, /--resume-run=out\/blueocean\/demo/);

  const htmlModel = buildBlueoceanModel(j);
  const html = renderHtml(htmlModel);
  assert.match(html, /本轮质量与完整度|本轮状态：未完成/);
});

test('端到端场景：预算中断 → incomplete 给照抄命令 → 断点接续不重扫前段、已通过的 1 个不重查、其余核完转 complete', async (t) => {
  fakeMcp(async () => ({data: {ok: true}}));
  startRun({label: 'blueocean', maxCalls: 200, platform: 'amazon', noCreditCap: true});
  t.after(() => setRunCreditBudget(null));

  // ---- 第一轮：池子 5 个，第 1 个刚核完，第 2 个核查时守卫撞预算线（150 的 patent_request 在 limit 设 20 时第 1 个就被拦）----
  // 先用假核查让第 1 个真实通过，再在后续候选内调真实 guardedCall 撞预算线
  const round1Picks = [1, 2, 3, 4, 5].map((n) => makeGoodPick(`B0R1P00${n}`));
  setRunCreditBudget(10); // 后段新候选进去第一个 patent_request(150) 就触发硬顶
  const r1Queue = round1Picks.map((p) => ({...structuredClone(p)}));
  for (const c of r1Queue) grantEntryGate(c);
  let firstChecked = true;
  const verifyRound1 = async (c) => {
    if (firstChecked) {
      firstChecked = false;
      grantEntryGate(c);
      Object.assign(c, {
        commercialStatus: 'pass',
        economicsStatus: 'passed',
        account: {level: 'ok', missingCodes: [], failureCodes: [], grossMarginPct: 30, netAfterAd: 3},
        adBill: {level: 'ok'},
        commercialBudget: {status: 'passed'},
        patentStatus: 'cleared',
        workflowStatus: 'ready',
      });
      grantEntryGate(c);
      c.grade = gradeCandidate(c);
      return {status: 'passed', stage: 'account', reason: c.grade.label};
    }
    await guardedCall('patent_request', {publication_no: 'USD9999S', refresh: true}); // 触发守卫硬顶
    return {status: 'passed'};
  };
  const r1 = await runBatches({
    queue: r1Queue,
    want: 5,
    batchSize: 5,
    verify: verifyRound1,
    state: {credits: 0, callsLeft: 200, budget: 10},
  });
  assert.equal(r1.qualified.length, 1, '第一轮只核出第 1 个');
  assert.equal(r1.unchecked.length, 4, '剩下 4 个被预算截停未核');

  const r1Dir = join(mkTmp(), 'round1-out');
  mkdirSync(r1Dir, {recursive: true});
  const r1Candidates = [...r1.qualified, ...r1.unchecked].map((c) => structuredClone(c));
  writeFileSync(
    join(r1Dir, 'blueocean.json'),
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      profile: {site: 'US'},
      directions: ['litter mat', 'dog collar'],
      passedMarkets: [{name: 'M', marketSignals: {}}],
      blockedMarkets: [],
      candidates: r1Candidates,
      picks: r1.qualified.map((p) => ({...structuredClone(p)})),
      queue: {stop: r1.stop, counts: {unchecked: r1.unchecked.length, qualified: r1.qualified.length}},
    }),
  );
  setRunCreditBudget(null);
  const sum1 = buildCompletionSummary({
    ...hardRuntime(),
    outDir: r1Dir,
    poolSizeTotal: 5,
    pipeline: r1,
    picks: r1.qualified,
  });
  assert.equal(sum1.status, 'incomplete');
  assert.ok(sum1.resumeCommand && sum1.resumeCommand.includes('--resume-run='));
  // 照抄命令里的参数必须在 blueocean 白名单里被接受（不会被当成“不认识的参数”拒跑）
  const cmdArgs = sum1.resumeCommand.split(/\s+/).slice(2);
  assert.deepEqual(cmdArgs, ['--resume-run=' + r1Dir, '--credit-budget=' + sum1.suggestedResumeBudget]);

  // ---- 第二轮：断点接续（不扫方向词、不验类目、不入口深查），已核完通过的 1 个直接复用 0 次 screen，其余 4 个核完 ----
  const ctxR2 = {
    REPO: isoDir,
    WANT: 5,
    directions: ['litter mat'],
    log: () => {},
    ...hardRuntime(),
    UTILITY_REVIEW: {},
  };
  const r2Prep = prepareResumeRun(ctxR2, r1Dir);
  assert.equal(r2Prep.directions.join(','), 'litter mat,dog collar', '接续沿用上轮方向词，不重新抽方向词');
  const reusedPassed = r2Prep.pickedPool.filter(
    (p) => r2Prep.RESUME_PLAN.get(String(p.asin))?.result?.status === 'passed',
  );
  assert.equal(reusedPassed.length, 1, '上一轮已核完通过的 1 个在接续计划里直接复用');

  let screenCalls = 0;
  const mkReady = (p) => {
    Object.assign(p, {
      commercialStatus: 'pass',
      economicsStatus: 'passed',
      account: {level: 'ok', missingCodes: [], failureCodes: [], grossMarginPct: 30, netAfterAd: 3},
      adBill: {level: 'ok'},
      commercialBudget: {status: 'passed'},
      patentStatus: 'cleared',
      workflowStatus: 'ready',
    });
  };
  const r2Runtime = {
    ...r2Prep,
    ...hardRuntime(),
    RESUME_PLAN: r2Prep.RESUME_PLAN,
    beginSpan: () => ({}),
    endSpan: () => {},
    hasEntryGate,
    refreshBalanceIfSpent: async () => {},
    accountScreen: async (p) => {
      screenCalls += 1;
      mkReady(p);
      return {status: 'pass'};
    },
    adsScreen: async () => {
      screenCalls += 1;
      return {status: 'pass'};
    },
    finalizeAccountAfterAds: () => ({status: 'pass'}),
    capitalSnapshotFor: () => ({}),
    budgetScreen: () => null,
    keywordPatentScreen: async (p) => {
      screenCalls += 1;
      p.patentStatus = 'cleared';
      return {status: 'pass'};
    },
    imagePatentScreen: async () => {
      screenCalls += 1;
      return {status: 'pass'};
    },
    gradeCandidate,
  };
  const r2 = await runBatches({
    queue: r2Prep.pickedPool,
    want: 5,
    batchSize: 5,
    verify: createVerifyCandidate(r2Runtime),
    state: {credits: 0, callsLeft: 500, budget: 50000},
  });
  assert.equal(r2.qualified.length, 5, '续跑后 5 个候选全部核完通过');
  assert.equal(r2.unchecked.length, 0, '不再有未核候选');
  assert.ok(screenCalls > 0, '未核的 4 个正常走核查流程');
  const sum2 = buildCompletionSummary({
    ...hardRuntime(),
    outDir: join(isoDir, 'round2-out'),
    poolSizeTotal: 5,
    pipeline: r2,
    picks: r2.qualified,
  });
  assert.equal(sum2.status, 'complete', '全部核完后状态转为 complete');
  assert.equal(sum2.resumeCommand, null, '完成后不再提示续跑');
});

// ---------- R1 评审打回修复专项回归（发现 1/2/3 + 顺手关闭的小项） ----------

test('R1-发现1：续跑因重量/新面孔拒旧 passed 后清掉旧 grade/qualification，过 runBatches 后真实 contradictions 巡检 0 问题', async (t) => {
  const {findBlueoceanContradictions} = await import('../programs/blueocean/contradictions.mjs');
  const dir = mkTmp();
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const fat = makeGoodPick('B0FATGATE', {weightKg: 3.8});
  fat.qualification = {qualified: true, grade: fat.grade.letter};
  // 新面孔门拒单样本：上架 20 个月（>12），类目近 3 月新品占比 1%（<5%）
  const stale = makeGoodPick('B0STALEGATE', {ageMonths: 20});
  stale.market = 'GateMarket';
  stale.marketSignals = {newProduct3mShare: 1, avgReviewCount: 300};
  stale.qualification = {qualified: true, grade: stale.grade.letter};

  writeFileSync(
    join(dir, 'blueocean.json'),
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      directions: ['tray'],
      passedMarkets: [
        {
          name: 'GateMarket',
          marketSignals: {newProduct3mShare: 1, avgReviewCount: 300},
        },
      ],
      blockedMarkets: [],
      candidates: [
        {...structuredClone(fat), queueStatus: 'passed', queueStage: 'account'},
        {...structuredClone(stale), queueStatus: 'passed', queueStage: 'account'},
      ],
      picks: [structuredClone(fat), structuredClone(stale)],
    }),
  );
  const ctx = {
    ...hardRuntime(),
    REPO: dir,
    WANT: 5,
    NEW_FACE_GATE: true,
    NEW_FACE_MONTHS: 12,
    UTILITY_REVIEW: {},
    log: () => {},
  };
  const prep = prepareResumeRun(ctx, dir);
  const verify = createVerifyCandidate({
    ...ctx,
    ...prep,
    RESUME_PLAN: prep.RESUME_PLAN,
    beginSpan: () => ({}),
    endSpan: () => {},
    hasEntryGate,
    refreshBalanceIfSpent: async () => {},
  });
  const out = await runBatches({
    queue: prep.pickedPool,
    want: 5,
    batchSize: 5,
    verify,
    state: {credits: 0, callsLeft: 100, budget: 50000},
  });
  assert.equal(out.rejected.length, 2, '两个旧品都应被现行硬门拒掉');
  assert.equal(out.qualified.length, 0);
  for (const c of out.rejected) {
    assert.ok(!c.grade?.letter, `被拒候选 ${c.asin} 不得残留 grade`);
    assert.notEqual(c.qualification?.qualified, true, '被拒候选不得残留 qualification.qualified=true');
  }
  const issues = findBlueoceanContradictions({
    picks: out.qualified,
    candidates: out.rejected,
    queue: {batches: out.batches},
  });
  assert.deepEqual(issues, [], `rejected 候选不得触发 contradictions 硬矛盾：${issues.join('；')}`);
});

test('R1-发现2：真 canSpend 对 budget=0 视为不设积分线（放行四关），但调用次数护栏仍生效', async () => {
  const {canSpend} = await import('../programs/blueocean/queue.mjs');
  for (const stage of ['account', 'ads', 'keyword', 'patent']) {
    const r = canSpend(stage, {credits: 99999, budget: 0, callsLeft: 100});
    assert.equal(r.ok, true, `--credit-budget=0 不设积分线时 ${stage} 不得被判积分预算不够：${r.reason}`);
  }
  const callLimited = canSpend('account', {credits: 0, budget: 0, callsLeft: 5});
  assert.equal(callLimited.ok, false, '--credit-budget=0 仍受 --max 调用次数上限保护');
  assert.match(callLimited.reason, /调用上限/);

  // 走真 canSpend 与 runBatches（verify 内调真 canSpend），预算 0 不会把候选全部误挡成 unchecked
  const verify = async (c) => {
    const a = canSpend('account', {credits: 0, budget: 0, callsLeft: 50});
    if (!a.ok) return {status: 'unchecked', stage: 'account', reason: a.reason};
    mkReadyForQueue(c);
    c.grade = gradeCandidate(c);
    return {status: 'passed', stage: 'account', reason: c.grade.label};
  };
  const out = await runBatches({
    queue: [makeGoodPick('B0B0A'), makeGoodPick('B0B0B')].map((p) => (grantEntryGate(p), p)),
    want: 2,
    batchSize: 5,
    verify,
    state: {credits: 0, callsLeft: 50, budget: 0},
  });
  assert.equal(out.qualified.length, 2);
  assert.equal(out.unchecked.length, 0);

  function mkReadyForQueue(p) {
    Object.assign(p, {
      commercialStatus: 'pass',
      economicsStatus: 'passed',
      account: {level: 'ok', missingCodes: [], failureCodes: [], grossMarginPct: 30, netAfterAd: 3},
      adBill: {level: 'ok'},
      commercialBudget: {status: 'passed'},
      patentStatus: 'cleared',
      workflowStatus: 'ready',
    });
  }
});

test('R1-发现3：显式 --credit-budget/--max 不静默自动续；自动接续硬熔断最多连跳 1 次，多轮模拟绝不死循环', (t) => {
  const root = mkTmp();
  t.after(() => {
    rmSync(root, {recursive: true, force: true});
    setRunCreditBudget(null);
  });
  const outRoot = join(root, 'out/blueocean');
  const roundDir = join(outRoot, '2026-12-24-US-round-1');
  const writeRound = (dir, unchecked, autoResumeDepth, stop = '本轮积分预算 9000 到线') => {
    mkdirSync(dir, {recursive: true});
    writeFileSync(
      join(dir, 'blueocean.json'),
      JSON.stringify({
        generatedAt: new Date(Date.parse('2026-12-24T12:00:00Z') + autoResumeDepth * 3600000).toISOString(),
        profile: {site: 'US'},
        directions: ['litter mat'],
        queue: {stop, counts: {unchecked}},
        completion: {poolUnchecked: unchecked, status: unchecked === 0 ? 'complete' : 'incomplete'},
        closureBudget: {budget: 9000, autoResumeDepth},
      }),
    );
  };

  writeRound(roundDir, 4, 0);
  // 显式 --credit-budget / --max 不被静默转成续跑
  assert.equal(decideAutoResume({repo: root, site: 'US', hasExplicitCreditBudget: true}).dir, null);
  assert.equal(decideAutoResume({repo: root, site: 'US', hasExplicitMax: true}).dir, null);
  // 显式 --resume-run + --credit-budget 仍尊重用户显式接续
  assert.equal(
    decideAutoResume({repo: root, site: 'US', explicitDir: roundDir, hasExplicitCreditBudget: true}).dir,
    roundDir,
  );

  // 第 1 次自动接续允许发生，并在 applyPoolClosurePolicy 写入 autoResumeDepth = 1 且 newPoolCount 只算非直通候选
  const first = decideAutoResume({repo: root, site: 'US'});
  assert.equal(first.auto, true);
  assert.equal(first.dir, roundDir);

  const passThroughItem = makeGoodPick('B0PTPAS');
  const resumeCtx = {
    REPO: root,
    SITE: 'US',
    ...hardRuntime(),
    RESUMED_FROM: {runDir: roundDir},
    autoResumeInfo: first,
    creditBudgetExplicit: false,
    pickedPool: [passThroughItem, makeGoodPick('B0TODO1'), makeGoodPick('B0TODO2')],
    RESUME_PLAN: new Map([
      [passThroughItem.asin, {result: {status: 'passed', stage: 'account', reason: passThroughItem.grade.label}}],
    ]),
    stats: () => ({creditUsedMeasured: 0}),
    actualCreditsFresh: () => false,
  };
  applyPoolClosurePolicy(resumeCtx, {hasArg: () => false, log: () => {}});
  assert.equal(resumeCtx.CLOSURE_BUDGET.autoResumeDepth, 1, '第 1 次自动接续深度记为 1');
  assert.equal(resumeCtx.CLOSURE_BUDGET.newPoolCount, 2, '直通复用的 1 个不计入需付费核查预算数');
  assert.ok(resumeCtx.CLOSURE_BUDGET.budget >= 2 * perCandidateVerifyBudget());
  setRunCreditBudget(null);

  // 第 2 轮仍是自动接续产物且仍有 4 个未核：下一轮必须触发硬熔断不再自动接续
  const round2Dir = join(outRoot, '2026-12-24-US-round-2-auto');
  writeRound(round2Dir, 4, 1);
  const afterOne = decideAutoResume({repo: root, site: 'US'});
  assert.equal(afterOne.dir, null, '自动接续后仍未核完，下一轮必须硬熔断不再自动重试');
  assert.equal(afterOne.auto, false);
  assert.match(afterOne.reason, /防原地重买/);

  // 第 3、第 4 轮继续模拟也不会再产生自动接续（机械证明不会无限循环）
  writeRound(join(outRoot, '2026-12-24-US-round-3'), 4, 1);
  assert.equal(decideAutoResume({repo: root, site: 'US'}).dir, null);
});

test('R1 小项：主池未核与探索未核分开统计数字对账，完成状态要求两者都核完；归簇 -es 复数同簇', async () => {
  const {headNounOf} = await import('../programs/blueocean/direction-diversity.mjs');
  assert.equal(wordClusterOf('jewelry boxes for women'), wordClusterOf('jewelry box'));
  assert.equal(wordClusterOf('kitchen knives'), wordClusterOf('knife set'));
  assert.equal(headNounOf('knife set'), 'knife');

  const c = buildCompletionSummary({
    poolSizeTotal: 5,
    picks: [],
    pipeline: {
      unchecked: [{asin: 'M1'}, {asin: 'E1'}],
      batches: [
        {candidates: ['P1', 'P2', 'M1'], outcomes: []},
        {exploration: true, candidates: ['E1'], outcomes: []},
      ],
    },
  });
  assert.equal(c.poolTotal, 5);
  assert.equal(c.poolUnchecked, 1, '主池未核不含探索抽查项');
  assert.equal(c.exploreUnchecked, 1, '探索未核单列');
  assert.equal(c.poolChecked, 4, 'poolChecked = poolTotal - 主池未核，分项加总自洽');
  assert.equal(c.status, 'incomplete', '只要主池或探索还有未核就不报 complete');
});
