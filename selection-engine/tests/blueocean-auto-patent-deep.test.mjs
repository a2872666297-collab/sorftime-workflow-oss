// tests/blueocean-auto-patent-deep.test.mjs — 自动按需专利深审（2026-12-24 用户定调：不让用户挑，需要查的自动查）
// 全程离线：_offline.mjs 隔离留痕/台账/本地模型端口，不花积分、不发真实 Sorftime 请求。
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import {join} from 'node:path';
import {
  BLUEOCEAN_FLAGS,
  CLAIMS_TEXT,
  TMP,
  assertQualifiedCandidate,
  autoPatentDeepLines,
  buildPatentDeepReview,
  createVerifyCandidate,
  findBlueoceanContradictions,
  gradeCandidate,
  makeCand,
  makeRuntime,
  modelVerdict,
  normalizeAutoPatentDeepMode,
  patentDeepConclusionOf,
  qualificationOf,
  renderPatentDeepReviewMarkdown,
  unresolvedUtilityTargets,
  writePatentDeepReviewFiles,
} from './_blueocean-auto-patent-deep-helpers.mjs';

test('参数归一：auto/off 与布尔别名识别，非法值返回 null；参数表已登记', () => {
  assert.equal(normalizeAutoPatentDeepMode('auto'), true);
  assert.equal(normalizeAutoPatentDeepMode('qwen-off-not'), null);
  assert.equal(normalizeAutoPatentDeepMode('off'), false);
  assert.equal(normalizeAutoPatentDeepMode('0'), false);
  assert.equal(normalizeAutoPatentDeepMode('1'), true);
  assert.equal(normalizeAutoPatentDeepMode(true), true);
  assert.equal(normalizeAutoPatentDeepMode('bogus'), null);
  assert.ok(BLUEOCEAN_FLAGS.includes('auto-patent-deep'));
  assert.ok(BLUEOCEAN_FLAGS.includes('auto-patent-deep-max'));
});

test('未闭合目标识别：只挑在权非外观且未按全部独立项闭合的件（仅看 claim 1 不算闭合）', () => {
  const p = makeCand();
  assert.deepEqual(
    unresolvedUtilityTargets(p).map((t) => t.no),
    ['US111A', 'US222B'],
  );
  p.patentUtilityClaims = [
    {
      no: 'US111A',
      claimsAnalyzed: true,
      claimsMode: 'claim_1',
      independentCount: 2,
      claimsReviewed: 1,
      claimText: '1. A housing',
      claimsTruncated: false,
      autoReview: modelVerdict('US111A', 'no_corresponding_features'),
    },
  ];
  assert.deepEqual(
    unresolvedUtilityTargets(p).map((t) => t.no),
    ['US111A', 'US222B'],
  );
  p.patentUtilityClaims[0] = {
    ...p.patentUtilityClaims[0],
    claimsMode: 'all_independent',
    claimsReviewed: 2,
    claimText: CLAIMS_TEXT,
  };
  assert.deepEqual(
    unresolvedUtilityTargets(p).map((t) => t.no),
    ['US222B'],
  );
});

test('无疑点的品（发明已过期/0 在权、外观 0）不触发任何 PDF/模型/接口调用，直接给可推进（带非保证限定）', async () => {
  const p = makeCand({
    patentStatus: 'cleared',
    patentWeakHits: 0,
    patentWeakSamples: [],
    patentWeakHitsNote: undefined,
    patentRisk: {
      hits: 30,
      verified: 1,
      failures: 0,
      lookedUp: [{no: 'US000X', status: 'expired', patentType: 'utility', pdfUrl: 'https://pdf/x.pdf'}],
    },
    patentNoRelevant: true,
    patentKeywordNote: '关键词命中 30 条，AI 读标题复核后无相关命中',
  });
  const {runtime, calls} = makeRuntime();
  const r = await createVerifyCandidate(runtime)(p, {});
  assert.equal(r.status, 'passed');
  assert.equal(calls.pdf.length, 0);
  assert.equal(calls.model.length, 0);
  assert.equal(calls.guarded.length, 0);
  assert.equal(p.patentDeepReview.triggeredUtility, false);
  assert.equal(p.patentDeepReview.conclusion.code, 'proceed');
  assert.match(p.patentDeepReview.conclusion.reason, /不是法律保证\/不侵权结论/);
  assert.deepEqual(findBlueoceanContradictions({picks: [p], candidates: [p], queue: {batches: []}}), []);
});

test('核心场景（复刻 3 号）：2 条弱相关在权发明自动读全部独立权利要求 + 本地对照排除，撤掉 PATENT_WEAK 且不重复扣分', async () => {
  const p = makeCand();
  const {runtime, calls} = makeRuntime(
    {},
    {
      utilityItems: (input) => input.patents.map((x) => modelVerdict(x.id, 'no_corresponding_features', 0.96)),
    },
  );
  const r = await createVerifyCandidate(runtime)(p, {});
  assert.equal(r.status, 'passed');
  assert.deepEqual(calls.pdf.sort(), ['US111A', 'US222B']);
  assert.equal(calls.guarded.length, 0, '已有 pdfUrl 不应调 patent_request 花积分');
  assert.equal(calls.model.length, 1, '两件合并一次本地模型对照');
  assert.deepEqual(calls.seq, ['account', 'ads', 'keyword_patent', 'image_patent', 'grade']);

  // 验证送审的是全部独立权利要求（含第 1 和第 3 条独立项，不是只看权利要求 1）
  const sentPatents = calls.model[0].patents;
  assert.equal(sentPatents.length, 2);
  assert.ok(sentPatents[0].claimText.includes('activated carbon core'), '包含权利要求 1 内容');
  assert.ok(sentPatents[0].claimText.includes('method of deodorizing air'), '包含后续独立权利要求内容，不只 claim 1');
  const claimRow = p.patentUtilityClaims.find((x) => x.no === 'US111A');
  assert.equal(claimRow.claimsMode, 'all_independent');
  assert.equal(claimRow.claimsTruncated, false);

  // 排除后：弱相关计数清零，patentStatus 变 cleared，PATENT_WEAK 警示消失、PATENT_UTILITY_AUTO_CLEARED 结论出现
  assert.equal(p.patentWeakHits, 0);
  assert.equal(p.patentStatus, 'cleared');
  assert.equal(p.patentUtilityPending, false);
  const weakWarnings = p.grade.warnings.filter((w) => w.code === 'PATENT_WEAK');
  assert.equal(weakWarnings.length, 0, '已权利要求排除的弱相关不再扣 PATENT_WEAK');
  assert.ok(p.grade.conclusions.some((c) => c.code === 'PATENT_UTILITY_AUTO_CLEARED'));
  // 原等级里 B 级报价警示仍在（未被深审误删其它结论）
  assert.ok(p.grade.warnings.some((w) => w.code === 'QUOTE_B_GRADE'));
  assert.equal(p.patentDeepReview.conclusion.code, 'proceed');
  assert.equal(p.patentDeepReview.utility.clearedNos.length, 2);
  // 真实 runBatches 入池闸门：同一对象身份保留入口凭证，grade 与当前证据重算一致 → 必须能正常进合格名单
  p.qualification = qualificationOf(p);
  assert.equal(p.qualification.qualified, true, `资格闸门误拦：${p.qualification.reasons.join('；')}`);
  assert.doesNotThrow(() => assertQualifiedCandidate(p));
  assert.equal(p.qualification.grade, p.grade.letter);
  assert.deepEqual(findBlueoceanContradictions({picks: [p], candidates: [p], queue: {batches: []}}), []);
});

test('权利要求全覆盖 strong：自动判放弃并走原生淘汰，不烧后续外观图搜的钱、不留候选等级', async () => {
  const p = makeCand();
  const {runtime, calls} = makeRuntime(
    {},
    {
      utilityItems: (input) => input.patents.map((x) => modelVerdict(x.id, 'strong', 0.93)),
    },
  );
  const r = await createVerifyCandidate(runtime)(p, {});
  assert.equal(r.status, 'rejected');
  assert.equal(r.stage, 'keyword');
  assert.deepEqual(r.reasonCodes, ['PATENT_CONFIRMED_BLOCKING']);
  assert.ok(!calls.seq.includes('image_patent'), '已判全覆盖应提前淘汰，不花外观图搜积分');
  assert.equal(p.patentConfirmedBlocking, true);
  assert.equal(p.patentStatus, 'paused');
  assert.equal(p.grade, undefined, '被淘汰候选不得伪造 A/B/C/D 等级');
  assert.equal(p.patentDeepReview.conclusion.code, 'abandon');
  // 模拟 runBatches mark 后的字段，跑落盘一致性闸门
  p.queueStatus = 'rejected';
  p.queueStage = 'keyword';
  p.queueReason = r.reason;
  assert.deepEqual(findBlueoceanContradictions({picks: [], candidates: [p], queue: {batches: []}}), []);
});

test('低置信度对照（<0.75）不算已排除：保留原弱相关警示，且不重复叠第二份缺口', async () => {
  const p = makeCand();
  const {runtime} = makeRuntime(
    {},
    {
      utilityItems: (input) => input.patents.map((x) => modelVerdict(x.id, 'no_corresponding_features', 0.5)),
    },
  );
  const r = await createVerifyCandidate(runtime)(p, {});
  assert.equal(r.status, 'passed');
  assert.equal(p.patentWeakHits, 2, '低置信度不能撤弱相关计数');
  assert.ok(
    !p.gradingGaps.some((g) => g.code === 'PATENT_UTILITY_REVIEW_REQUIRED'),
    '同一弱相关未闭合只由 PATENT_WEAK 扣 1 次，不重复扣',
  );
  const weakWarnings = p.grade.warnings.filter((w) => w.code === 'PATENT_WEAK');
  assert.equal(weakWarnings.length, 1);
  assert.notEqual(p.patentDeepReview.conclusion.code, 'proceed');
  assert.deepEqual(findBlueoceanContradictions({picks: [p], candidates: [p], queue: {batches: []}}), []);
});

test('缺 PDF 链接时：预算余量不够 → 0 次 patent_request 调用、不花钱、不淘汰，如实记缺口继续；预算够 → 走 guardedCall 补详情并留痕', async () => {
  // 预算余量 100 < 150
  const pPoor = makeCand({
    patentWeakSamples: [],
    patentWeakHits: 0,
    patentStatus: 'graded',
    gradingGaps: [],
    patentRisk: {
      hits: 5,
      verified: 1,
      failures: 0,
      lookedUp: [{no: 'US999Z', status: 'blocking', patentType: 'utility', aiVerdict: 'same', pdfUrl: null}],
    },
  });
  const poor = makeRuntime(
    {runtimeExtra: {}},
    {
      utilityItems: (input) => input.patents.map((x) => modelVerdict(x.id, 'no_corresponding_features', 0.95)),
    },
  );
  const rPoor = await createVerifyCandidate(poor.runtime)(pPoor, {
    credits: () => 9900,
    callsLeft: () => 5,
    budget: 10000,
  });
  assert.equal(rPoor.status, 'passed');
  assert.equal(poor.calls.guarded.length, 0, '预算不够时不许发 patent_request');
  assert.equal(pPoor.patentDeepReview.conclusion.code, 'hold');
  assert.ok(poor.calls.pdf.length >= 0);

  // 预算充足：自动补 patent_request 详情，走 guardedCall 且写证据账本
  const pRich = makeCand({
    patentWeakSamples: [],
    patentWeakHits: 0,
    patentStatus: 'graded',
    gradingGaps: [],
    patentRisk: {
      hits: 5,
      verified: 1,
      failures: 0,
      lookedUp: [{no: 'US999Z', status: 'blocking', patentType: 'utility', aiVerdict: 'same', pdfUrl: null}],
    },
  });
  const rich = makeRuntime(
    {},
    {
      utilityItems: (input) => input.patents.map((x) => modelVerdict(x.id, 'no_corresponding_features', 0.95)),
    },
  );
  const rRich = await createVerifyCandidate(rich.runtime)(pRich, {
    credits: () => 8000,
    callsLeft: () => 20,
    budget: 10000,
  });
  assert.equal(rRich.status, 'passed');
  assert.equal(rich.calls.guarded.length, 1);
  assert.equal(rich.calls.guarded[0].tool, 'patent_request');
  assert.equal(rich.calls.guarded[0].args.refresh, true);
  assert.ok(
    rich.calls.evidence.some((e) => e.tool === 'patent_request' && e.cost === 150),
    '补拉详情必须写证据账本',
  );
  assert.equal(pRich.patentDeepReview.utility.detailCalls, 1);
});

test('每轮自定名额上限：第 1 个触发，第 2 个超名额不自动新查且保留原疑点与缺口', async () => {
  const sharedState = {utilityUsed: 0};
  const extra = {AUTO_PATENT_DEEP_MAX: 1, AUTO_PATENT_DEEP_STATE: sharedState};
  const p1 = makeCand({asin: 'B0CAP00001'});
  const m1 = makeRuntime(
    {runtimeExtra: extra},
    {
      utilityItems: (input) => input.patents.map((x) => modelVerdict(x.id, 'no_corresponding_features', 0.95)),
    },
  );
  const r1 = await createVerifyCandidate(m1.runtime)(p1, {});
  assert.equal(r1.status, 'passed');
  assert.equal(p1.patentDeepReview.triggeredUtility, true);
  assert.equal(sharedState.utilityUsed, 1);

  const p2 = makeCand({asin: 'B0CAP00002'});
  const m2 = makeRuntime(
    {runtimeExtra: extra},
    {
      utilityItems: (input) => input.patents.map((x) => modelVerdict(x.id, 'no_corresponding_features', 0.95)),
    },
  );
  // 共用同一个 runtime 对象才会共享名额计数器（同一主流程 ctx）
  m1.runtime.runUtilityReview = m2.runtime.runUtilityReview;
  const pdfBeforeP2 = m1.calls.pdf.length;
  const r2 = await createVerifyCandidate(m1.runtime)(p2, {});
  assert.equal(r2.status, 'passed');
  assert.equal(m1.calls.pdf.length, pdfBeforeP2, '超名额的候选不再新拉权利要求 PDF');
  assert.equal(p2.patentDeepReview.triggeredUtility, false);
  assert.equal(p2.patentDeepReview.utility.capped, true);
  assert.equal(p2.patentWeakHits, 2, '未查的品弱相关疑点保留，不假装查过');
  assert.equal(p2.patentDeepReview.conclusion.code, 'hold', '未排除在权弱相关只能给暂缓待补证，不能给可推进');
});

test('开关关闭（AUTO_PATENT_DEEP=false）：不触发深审、不写 patentDeepReview；外观 B 未闭合给暂缓而非可推进', async () => {
  const pOff = makeCand();
  const off = makeRuntime({runtimeExtra: {AUTO_PATENT_DEEP: false}});
  await createVerifyCandidate(off.runtime)(pOff, {});
  assert.equal(off.calls.pdf.length, 0);
  assert.equal(pOff.patentDeepReview, undefined);

  const pB = makeCand({patentWeakHits: 0, patentWeakSamples: [], patentStatus: 'graded'});
  const bRt = makeRuntime({}, {imageBehavior: 'bGrade'});
  await createVerifyCandidate(bRt.runtime)(pB, {});
  assert.notEqual(pB.patentDeepReview.conclusion.code, 'proceed');
  assert.equal(pB.patentDeepReview.conclusion.code, 'hold');

  // 外观 A（高度相似）→ 改款后再审
  const pA = makeCand({patentWeakHits: 0, patentWeakSamples: []});
  pA.patentImage = {level: 'high', blocking: 1, visionReview: [{no: 'USD9S', verdict: 'A', confidence: 0.95}]};
  assert.equal(patentDeepConclusionOf(pA).code, 'redesign');

  // 真实证据产生未解决 PATENT_* 缺口时绝不给 proceed（写入候选证据缺口 gradingGaps，由 gradeCandidate 实时重算）
  const pConflict = makeCand({patentWeakHits: 0, patentWeakSamples: []});
  pConflict.gradingGaps.push({code: 'PATENT_CUSTOM_PENDING', text: '测试注入未解决专利缺口', stage: 'keyword'});
  assert.ok(gradeCandidate(pConflict).gaps.some((g) => g.code === 'PATENT_CUSTOM_PENDING'));
  assert.equal(patentDeepConclusionOf(pConflict).code, 'hold');
});

test('深审内部抛错兜底：转未闭合缺口继续出等级，不抛异常把候选弄丢', async () => {
  const p = makeCand();
  const {runtime} = makeRuntime({
    runtimeExtra: {
      claimsFromPdf: async () => {
        throw new Error('模拟磁盘或 PDF 解析器崩溃');
      },
    },
  });
  const r = await createVerifyCandidate(runtime)(p, {});
  assert.equal(r.status, 'passed');
  assert.notEqual(p.patentDeepReview.conclusion.code, 'proceed');
});

test('审查单与报告小节落盘（写临时目录）：包含四选一、逐件对照与非法律意见声明', () => {
  const p = makeCand();
  p.patentDeepReview = buildPatentDeepReview(p, {autoEnabled: true, run: null});
  const outDir = join(TMP, 'run-deep-render');
  const summary = writePatentDeepReviewFiles({picks: [p], candidateData: [p], outDir, enabled: true, maxPerRun: 8});
  assert.equal(summary.written, 1);
  const md = fs.readFileSync(join(outDir, 'patent-deep-review', `${p.asin}.md`), 'utf8');
  assert.match(md, /结论：/);
  assert.match(md, /不是法律意见/);
  assert.match(md, /发明 \/ 实用新型权利要求对照明细/);
  const sec = autoPatentDeepLines(summary).join('\n');
  assert.match(sec, /自动专利深审/);
  assert.match(sec, new RegExp(p.asin));
  assert.equal(renderPatentDeepReviewMarkdown(p).includes(p.patentDeepReview.conclusion.label), true);
});

test('真实 CLI 离线拒绝非法深审参数：exit 2，且在汇率查询与 startRun 之前（0 原始留痕、0 台账）', () => {
  const rawFile = join(TMP, 'cli-bad-deep-raw.jsonl');
  const ledgerFile = join(TMP, 'cli-bad-deep-ledger.jsonl');
  for (const extraArgs of [
    ['--auto-patent-deep=bogus'],
    ['--auto-patent-deep-max=-2'],
    ['--auto-patent-deep-max=1.5'],
  ]) {
    const r = spawnSync(process.execPath, ['selection-engine/programs/blueocean.mjs', ...extraArgs], {
      cwd: process.cwd(),
      env: {...process.env, SORFTIME_RAW_LOG: rawFile, SORFTIME_CALL_LEDGER: ledgerFile},
      encoding: 'utf8',
      timeout: 30000,
    });
    assert.equal(r.status, 2, `${extraArgs.join(' ')} 应以退出码 2 拒绝；stderr=${r.stderr}`);
    assert.match(`${r.stderr}${r.stdout}`, /auto-patent-deep/);
    assert.doesNotMatch(`${r.stderr}${r.stdout}`, /汇率：没取到/, '非法深审参数应在联网查汇率之前拒绝');
  }
  assert.equal(fs.existsSync(rawFile), false, '非法参数不得产生任何接口原始留痕');
  assert.equal(fs.existsSync(ledgerFile), false, '非法参数不得产生调用台账');
});

test('contradictions 闸门抓四选一矛盾：有未排除在权专利却标可推进 / 落盘结论与重算不一致', () => {
  const bad1 = makeCand({
    patentWeakHits: 2,
    patentDeepReview: {conclusion: {code: 'proceed', label: '可推进（未发现阻断信号）'}},
  });
  bad1.grade = gradeCandidate(bad1);
  bad1.queueReason = bad1.grade.label;
  const issues1 = findBlueoceanContradictions({picks: [], candidates: [bad1], queue: {batches: []}});
  assert.ok(
    issues1.some((s) => s.includes('四选一结论') || s.includes('可推进')),
    `应抓到矛盾，实得：${JSON.stringify(issues1)}`,
  );

  const good = makeCand({
    patentStatus: 'cleared',
    patentWeakHits: 0,
    patentWeakSamples: [],
    patentRisk: {hits: 0, verified: 0, failures: 0, lookedUp: []},
    patentNoRelevant: false,
  });
  good.grade = gradeCandidate(good);
  good.queueReason = good.grade.label;
  good.patentDeepReview = buildPatentDeepReview(good, {autoEnabled: true, run: null});
  // 把落盘结论篡改成 hold，应被重算对比抓到
  good.patentDeepReview.conclusion = {...good.patentDeepReview.conclusion, code: 'hold', label: '暂缓待补证'};
  const issues2 = findBlueoceanContradictions({picks: [], candidates: [good], queue: {batches: []}});
  assert.ok(
    issues2.some((s) => s.includes('与当前证据重算')),
    `篡改结论应被抓到，实得：${JSON.stringify(issues2)}`,
  );
});
