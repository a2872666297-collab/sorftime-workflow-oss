// blueocean-auto-patent-deep-regressions.test.mjs — 自动按需专利深审的独立评审打回问题回归测试（2026-12-24 复评前补）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {
  CLAIMS_TEXT,
  TMP,
  buildPatentDeepReview,
  createVerifyCandidate,
  findBlueoceanContradictions,
  gradeCandidate,
  makeCand,
  makeRuntime,
  modelVerdict,
  patentDeepConclusionOf,
  writePatentDeepReviewFiles,
} from './_blueocean-auto-patent-deep-helpers.mjs';
const {applyBlueoceanWriteback} = await import('../programs/blueocean/writeback.mjs');
const {canSpend} = await import('../programs/blueocean/queue.mjs');
const {renderBlueoceanMarkdown} = await import('../programs/blueocean/markdown.mjs');

// ================= 独立评审初评打回问题的回归测试（2026-12-24 复评前补） =================

test('回归 #1：kw 预算未查（unchecked）与外观未查（无 patentImage）→ 必须 hold，绝不写「可推进」或「0 在权」；审查单标非入选状态', async () => {
  const p = makeCand({patentStatus: undefined, patentRisk: null, patentWeakHits: 0, patentWeakSamples: []});
  p.patentImage = undefined;
  const {runtime} = makeRuntime({
    kwResult: {status: 'unchecked', stage: 'keyword', reason: '预算不够没查关键词专利'},
    runtimeExtra: {},
  });
  // 自定义 imagePatentScreen 也不该被调用到（kw unchecked 提前 return）
  const r = await createVerifyCandidate(runtime)(p, {});
  assert.equal(r.status, 'unchecked');
  assert.equal(p.patentDeepReview.conclusion.code, 'hold');
  assert.doesNotMatch(p.patentDeepReview.conclusion.reason, /外观图搜在权 0 件|已排除/);

  // imagePatentScreen 早退 unchecked 时也要挂深审摘要且为 hold
  const p2 = makeCand({patentWeakHits: 0, patentWeakSamples: [], patentStatus: 'cleared'});
  p2.patentImage = undefined;
  const m2 = makeRuntime({}, {imageBehavior: 'pass'});
  m2.runtime.imagePatentScreen = async () => ({status: 'unchecked', stage: 'patent', reason: '外观预算线到'});
  const r2 = await createVerifyCandidate(m2.runtime)(p2, {});
  assert.equal(r2.status, 'unchecked');
  assert.ok(p2.patentDeepReview, '外观早退也应保留深审记录');
  assert.equal(p2.patentDeepReview.conclusion.code, 'hold');

  // 审查单与落盘：非 passed 候选必须写明未入选状态
  p.queueStatus = 'unchecked';
  p.queueReason = '预算不够没查关键词专利';
  const outDir = join(TMP, 'run-unchecked-render');
  writePatentDeepReviewFiles({picks: [], candidateData: [p], outDir, enabled: true});
  const md = fs.readFileSync(join(outDir, 'patent-deep-review', `${p.asin}.md`), 'utf8');
  assert.match(md, /候选未进入最终入选名单/);
  assert.match(md, /不代表可做或推荐/);
});

test('回归 #2a：已有 claim_1 行不当作已闭合，自动重抽全部独立权利要求；后续独立项判 weak 给「改款后再审」不放行', async () => {
  const p = makeCand({patentWeakHits: 1, patentWeakSamples: [{no: 'US111A', status: 'blocking'}]});
  p.patentRisk.lookedUp = p.patentRisk.lookedUp.filter((x) => x.no !== 'US222B');
  p.patentUtilityClaims = [
    {
      no: 'US111A',
      claimsAnalyzed: true,
      claimsMode: 'claim_1',
      independentCount: 2,
      claimsReviewed: 1,
      claimsTruncated: false,
      claimText: '1. A plain housing',
      autoReview: modelVerdict('US111A', 'no_corresponding_features', 0.95),
    },
  ];
  // 新抽全独立项后：第 1 项对应壳体但无活性炭（no_corresponding? 这里用 weak 表达部分对应 + 特征清单 → redesign）
  const {runtime, calls} = makeRuntime(
    {},
    {
      utilityItems: () => [
        modelVerdict('US111A', 'weak', 0.9, {matchingFeatures: ['壳体结构'], missingFeatures: ['密封滤芯']}),
      ],
    },
  );
  const r = await createVerifyCandidate(runtime)(p, {});
  assert.equal(r.status, 'passed');
  assert.deepEqual(calls.pdf, ['US111A'], 'claim_1 行必须重新抽取全部独立权利要求，不能复用旧文本');
  assert.equal(calls.model.length, 1);
  assert.ok(
    calls.model[0].patents[0].claimText.includes('method of deodorizing air'),
    '送模型文本必须包含后续独立权利要求',
  );
  assert.equal(p.patentUtilityClaims[0].claimsMode, 'all_independent');
  assert.ok(p.patentUtilityClaims[0].reviewedClaimNos.length >= 2);
  assert.equal(p.patentDeepReview.conclusion.code, 'redesign');
  assert.equal(p.patentDeepReview.conclusion.rule, 2);
});

test('回归 #2b：低置信 claim_1 行重审后仍未闭合 → 不删除 PATENT_UTILITY_REVIEW_REQUIRED，patentUtilityPending 保持 true', async () => {
  const p = makeCand();
  p.patentWeakSamples = [];
  p.patentWeakHits = 0;
  p.patentStatus = 'graded';
  p.gradingGaps = [{code: 'PATENT_UTILITY_REVIEW_REQUIRED', text: '上游权利要求未核完', stage: 'keyword'}];
  p.patentRisk.lookedUp = [
    {no: 'US-S1', status: 'blocking', patentType: 'utility', pdfUrl: 'https://pdf/US-S1.pdf', aiVerdict: 'same'},
  ];
  p.patentUtilityClaims = [
    {
      no: 'US-S1',
      claimsAnalyzed: true,
      claimsMode: 'claim_1',
      claimText: '1. A housing',
      claimsTruncated: false,
      autoReview: modelVerdict('US-S1', 'weak', 0.5),
    },
  ];
  const {runtime, calls} = makeRuntime(
    {},
    {
      // weak 无 matchingFeatures → 不给 redesign 而给 hold；同时未闭合不能被清缺口
      utilityItems: () => [modelVerdict('US-S1', 'weak', 0.9, {matchingFeatures: [], missingFeatures: []})],
    },
  );
  const r = await createVerifyCandidate(runtime)(p, {});
  assert.equal(r.status, 'passed');
  assert.deepEqual(calls.pdf, ['US-S1']);
  assert.equal(p.patentUtilityPending, true);
  assert.ok(
    p.gradingGaps.some((g) => g.code === 'PATENT_UTILITY_REVIEW_REQUIRED'),
    '未闭合缺口绝不被深审删除',
  );
  assert.ok(
    p.grade.gaps.some((g) => g.code === 'PATENT_UTILITY_REVIEW_REQUIRED'),
    '等级必须扣这条真缺口',
  );
  assert.equal(p.patentDeepReview.conclusion.code, 'hold');
  assert.deepEqual(findBlueoceanContradictions({picks: [p], candidates: [p], queue: {batches: []}}), []);
});

test('回归 #4a：7 条弱相关在权、weakSamples 只有 5 条 → 前 5 条排除后 overflow 2 条只算 PATENT_WEAK 1 次，不叠 PATENT_UTILITY_REVIEW_REQUIRED', async () => {
  const seven = ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7'].map((id, i) => `USWEAK00${i + 1}`);
  const p = makeCand({patentWeakHits: 7, patentWeakPending: 0});
  p.patentWeakSamples = seven.slice(0, 5).map((no) => ({no, status: 'blocking'}));
  p.patentRisk.weakBlockingNos = [...seven]; // 源数据完整全集
  p.patentRisk.lookedUp = seven.map((no) => ({
    no,
    status: 'blocking',
    patentType: 'utility',
    pdfUrl: `https://pdf/${no}.pdf`,
  }));
  const {runtime, calls} = makeRuntime(
    {},
    {
      utilityItems: (input) => input.patents.map((x) => modelVerdict(x.id, 'no_corresponding_features', 0.95)),
    },
  );
  const r = await createVerifyCandidate(runtime)(p, {});
  assert.equal(r.status, 'passed');
  assert.equal(calls.pdf.length, 5, '单候选自定上限 5 件');
  assert.equal(p.patentWeakHits, 2, '剩余 2 条未排除弱相关在权');
  assert.equal(p.patentUtilityPending, true);
  const gapCodes = p.grade.gaps.map((g) => g.code);
  assert.ok(
    !gapCodes.includes('PATENT_UTILITY_REVIEW_REQUIRED'),
    `第 6/7 条属弱相关，不得误判为非弱相关叠真缺口：${JSON.stringify(p.grade.gaps)}`,
  );
  assert.equal(p.grade.warnings.filter((w) => w.code === 'PATENT_WEAK').length, 1, '只由 PATENT_WEAK 警示 1 次');
  assert.equal(p.patentDeepReview.conclusion.code, 'hold');
  assert.deepEqual(findBlueoceanContradictions({picks: [p], candidates: [p], queue: {batches: []}}), []);

  // 反向：不在展示样本前 5 条里的第 6 条若被深审排除（旧快照无 weakBlockingNos 时按 weakHits-weakPending 计数），也能正确减掉
  const pOld = makeCand({patentWeakHits: 7, patentWeakPending: 0});
  delete pOld.patentRisk.weakBlockingNos;
  pOld.patentWeakSamples = seven.slice(0, 5).map((no) => ({no, status: 'blocking'}));
  pOld.patentRisk.lookedUp = seven.map((no) => ({
    no,
    status: 'blocking',
    patentType: 'utility',
    pdfUrl: `https://pdf/${no}.pdf`,
  }));
  // 把前 5 条塞满 overflow 顺序反过来：让 USWEAK006/7 排进 batch 前 5（从 lookedUp 顺序模拟）
  pOld.patentRisk.lookedUp = [...pOld.patentRisk.lookedUp.slice(5), ...pOld.patentRisk.lookedUp.slice(0, 5)];
  const mOld = makeRuntime(
    {},
    {utilityItems: (input) => input.patents.map((x) => modelVerdict(x.id, 'no_corresponding_features', 0.95))},
  );
  await createVerifyCandidate(mOld.runtime)(pOld, {});
  assert.equal(pOld.patentWeakHits, 2, '排除 5 件后按在权计数只减不增、恒等式正确');
});

test('回归 #4b：2 条弱相关在权全排除 + 另有 1 条 weakPending 未核状态 → 理由不误称未核件为「在权」、不重复堆叠', async () => {
  const p = makeCand({patentWeakHits: 3, patentWeakPending: 1});
  p.patentWeakSamples = [
    {no: 'US111A', status: 'blocking'},
    {no: 'US222B', status: 'blocking'},
    {no: 'USUNKN1', status: 'undetermined'},
  ];
  p.patentRisk.weakBlockingNos = ['US111A', 'US222B'];
  const {runtime} = makeRuntime(
    {},
    {utilityItems: (input) => input.patents.map((x) => modelVerdict(x.id, 'no_corresponding_features', 0.95))},
  );
  const r = await createVerifyCandidate(runtime)(p, {});
  assert.equal(r.status, 'passed');
  assert.equal(p.patentWeakHits, 1, '在权剩 0 + 未核状态 1 = 1，保持恒等式');
  const c = p.patentDeepReview.conclusion;
  assert.equal(c.code, 'hold');
  assert.ok(!c.reason.includes('在权/审中且尚未被权利要求对照排除'), `未核件不能被说成在权未排除：${c.reason}`);
  const matches = c.reason.match(/法律状态未核完/g) ?? [];
  assert.equal(matches.length, 1, `同一未核事项只表述一次：${c.reason}`);
  assert.deepEqual(findBlueoceanContradictions({picks: [p], candidates: [p], queue: {batches: []}}), []);
});

test('回归 #5：UTILITY_REVIEW 人工覆盖与 autoReview 冲突时执行与四选一同源；contradictions 抓入池候选挂放弃', async () => {
  const p = makeCand();
  p.patentUtilityClaims = [
    // 预先存在的强相关行 autoReview 是 strong，但人工 UTILITY_REVIEW 覆盖为无对应
    {
      no: 'US111A',
      claimsAnalyzed: true,
      claimsMode: 'all_independent',
      independentCount: 2,
      claimsReviewed: 2,
      claimsTruncated: false,
      claimText: CLAIMS_TEXT,
      autoReview: modelVerdict('US111A', 'strong', 0.95),
    },
  ];
  const utReview = {
    US111A: {verdict: 'no_corresponding_features', source: 'manual', confidence: 1, missingFeatures: ['无滤芯']},
  };
  const {runtime} = makeRuntime(
    {runtimeExtra: {UTILITY_REVIEW: utReview}},
    {
      utilityItems: (input) => input.patents.map((x) => modelVerdict(x.id, 'no_corresponding_features', 0.95)),
    },
  );
  const r = await createVerifyCandidate(runtime)(p, {});
  assert.equal(r.status, 'passed');
  assert.notEqual(p.patentDeepReview.conclusion.code, 'abandon', '人工覆盖为无对应时不得写放弃');
  p.queueStatus = 'passed';
  assert.deepEqual(findBlueoceanContradictions({picks: [p], candidates: [p], queue: {batches: []}}), []);

  // 交叉检查：已通过入池（picks 内）却挂 abandon 必须被 contradictions 抓出
  const fakePass = makeCand({patentDeepReview: {conclusion: {code: 'abandon'}}});
  fakePass.queueStatus = 'passed';
  const issues = findBlueoceanContradictions({picks: [fakePass], candidates: [], queue: {batches: []}});
  assert.ok(issues.some((s) => s.includes('放弃') || s.includes('不一致')));

  // 因 PATENT_CONFIRMED_BLOCKING 淘汰却写非 abandon → 抓出
  const fakeRej = makeCand({
    queueStatus: 'rejected',
    reasonCodes: ['PATENT_CONFIRMED_BLOCKING'],
    patentDeepReview: {conclusion: {code: 'hold'}},
  });
  fakeRej.grade = null;
  const issues2 = findBlueoceanContradictions({picks: [], candidates: [fakeRej], queue: {batches: []}});
  assert.ok(issues2.some((s) => s.includes('PATENT_CONFIRMED_BLOCKING')));
});

test('回归 #6：外观低置信 C + unknown 的脏数据不能冒充「全部确认错配 C」', () => {
  const p = {
    patentWeakHits: 0,
    patentWeakPending: 0,
    patentStatus: 'cleared',
    patentKeywordLevel: 'low',
    patentRisk: {hits: 1, lookedUp: []},
    patentImage: {
      blocking: 2,
      independentReview: true, // 脏的独立复核标记也不能让低置信/unknown 混过去
      allBlocking: [{no: 'USD1S'}, {no: 'USD2S'}],
      visionReview: [
        {no: 'USD1S', verdict: 'C', confidence: 0.2},
        {no: 'USD2S', verdict: 'unknown', confidence: null},
      ],
    },
    patentDesignLevels: ['C'],
  };
  const c = patentDeepConclusionOf(p);
  assert.equal(c.code, 'hold');
  assert.match(c.reason, /未全部确认为错配 C/);
});

test('回归 #8：weak+特征清单 → 改款；claimsTruncated=true 不给 abandon 也不淘汰；guardedCall 抛 BudgetExceeded → 停后续付费详情但不丢候选', async () => {
  // A. truncated strong 不淘汰不给 abandon
  const pT = makeCand();
  const tRun = makeRuntime(
    {},
    {
      utilityItems: (input) =>
        input.patents.map((x) => ({...modelVerdict(x.id, 'strong', 0.95), claimTextTooLong: true})),
    },
  );
  // 模拟 PDF 极长触发 composeClaimText 截断：给超长权利要求文本
  tRun.runtime.claimsFromPdf = async () => ({
    ok: true,
    text: Array.from({length: 4}, (_, i) => `${i + 1}. ${'activated carbon housing structure '.repeat(150)}`).join(
      '\n\n',
    ),
  });
  const rT = await createVerifyCandidate(tRun.runtime)(pT, {});
  assert.equal(rT.status, 'passed', '截断未看全的权利要求绝不能判 strong 淘汰');
  assert.notEqual(pT.patentDeepReview.conclusion.code, 'abandon');

  // B. BudgetExceeded：第 1 次详情抛预算线错误，后续缺 pdfUrl 件不再调 guardedCall，候选继续走完外观出等级
  const pB = makeCand();
  for (const x of pB.patentRisk.lookedUp) x.pdfUrl = null;
  let paidAttempts = 0;
  const bRun = makeRuntime({
    runtimeExtra: {
      guardedCall: async () => {
        paidAttempts += 1;
        const e = new Error('积分额度硬线已到');
        e.name = 'BudgetExceeded';
        throw e;
      },
    },
  });
  // 加第 3 件缺 pdfUrl 目标以验证 paidStopped
  pB.patentRisk.lookedUp.push({no: 'US333C', status: 'blocking', patentType: 'utility', pdfUrl: null});
  const rB = await createVerifyCandidate(bRun.runtime)(pB, {credits: () => 8000, callsLeft: () => 30, budget: 50000});
  assert.equal(rB.status, 'passed', '深审预算线异常不得把候选误标 unchecked 丢掉');
  assert.equal(paidAttempts, 1, '第一次触发预算线后 paidStopped 必须挡住后续付费调用');
  assert.ok(bRun.calls.seq.includes('image_patent'), '深审预算失败不影响后续外观流程');
  assert.equal(pB.patentDeepReview.conclusion.code, 'hold');
});

test('回归 #3：预算预留保护后续外观（剩 1200 积分时不补详情，真实 canSpend 外观仍过线）；已发生 detailCalls 在外观早退后仍入汇总', async () => {
  // 场景 A：剩余预算正好 1200（只够外观阶段预留），无 pdfUrl 目标不能花掉 150
  const pA = makeCand({patentWeakHits: 0, patentWeakSamples: [], patentStatus: 'graded'});
  pA.patentRisk.lookedUp = [{no: 'USNP01', status: 'blocking', patentType: 'utility', pdfUrl: null}];
  const mA = makeRuntime({runtimeExtra: {canSpend}});
  const stateA = {credits: () => 8800, callsLeft: () => 30, budget: 10000};
  const rA = await createVerifyCandidate(mA.runtime)(pA, stateA);
  assert.equal(rA.status, 'passed');
  assert.equal(mA.calls.guarded.length, 0, '扣掉外观 1200 预留后不够补详情，1 次都不能花');
  assert.equal(canSpend('patent', stateA).ok, true, '后续外观 canSpend 仍能通过，不会把整批卡成 unchecked');

  // 场景 B：预算充足，深审真的调了 1 次 patent_request，随后外观返回 unchecked → 共享 detailCalls 仍记 1，p.patentDeepReview 保留 detailCalls
  const pB = makeCand({patentWeakHits: 0, patentWeakSamples: [], patentStatus: 'graded'});
  pB.patentRisk.lookedUp = [{no: 'USNP02', status: 'blocking', patentType: 'utility', pdfUrl: null}];
  const mB = makeRuntime({runtimeExtra: {canSpend}});
  mB.runtime.imagePatentScreen = async () => ({status: 'unchecked', stage: 'patent', reason: '模拟外观到线'});
  const rB = await createVerifyCandidate(mB.runtime)(pB, {credits: () => 8000, callsLeft: () => 50, budget: 50000});
  assert.equal(rB.status, 'unchecked');
  assert.equal(mB.calls.guarded.length, 1);
  assert.equal(mB.runtime.AUTO_PATENT_DEEP_STATE.detailCalls, 1, '共享计数器记录真实已发生详情调用，早退不漏记');
  assert.equal(pB.patentDeepReview.utility.detailCalls, 1, 'p.patentDeepReview 深审后立即挂载，早退也保留');
});

test('回归 #7：grade 自动深审文案不再把弱相关写成「强相关」；markdown/writeback 重渲染保留「自动专利深审」小节且结论一致', () => {
  const p = makeCand();
  const {runtime} = makeRuntime(
    {},
    {utilityItems: (input) => input.patents.map((x) => modelVerdict(x.id, 'no_corresponding_features', 0.95))},
  );
  return createVerifyCandidate(runtime)(p, {}).then(async () => {
    p.queueStatus = 'passed';
    p.decisionStatus = 'passed';
    p.qualification = {qualified: true, grade: p.grade.letter};
    assert.ok(p.grade.conclusions.some((c) => c.code === 'PATENT_UTILITY_AUTO_CLEARED'));
    const clearedText = p.grade.conclusions.find((c) => c.code === 'PATENT_UTILITY_AUTO_CLEARED').text;
    assert.ok(!clearedText.includes('强相关在权'), `弱相关自动排除结论不应写强相关：${clearedText}`);

    // 构造最小可 writeback 目录（picks 与 candidates 同步、grade 一致）
    const runDir = join(TMP, 'run-wb-deep-test');
    fs.mkdirSync(runDir, {recursive: true});
    const bo = {
      day: '2026-12-24',
      site: 'US',
      picks: [p],
      candidates: [structuredClone(p)],
      funnel: {released: 1},
      queue: {counts: {qualified: 1}, batches: []},
      autoPatentDeep: {
        enabled: true,
        dir: 'patent-deep-review',
        maxPerRun: 8,
        maxTargetsPerAsin: 5,
        utilityQuotaUsed: 1,
        detailCalls: 0,
        detailCredits: 0,
        triggeredAsins: 1,
        picksRows: [],
      },
    };
    bo.autoPatentDeep.picksRows = [
      {
        asin: p.asin,
        code: p.patentDeepReview.conclusion.code,
        label: p.patentDeepReview.conclusion.label,
        rule: 4,
        riskLevel: p.patentDeepReview.conclusion.riskLevel,
        reason: p.patentDeepReview.conclusion.reason,
        flipAction: p.patentDeepReview.conclusion.flipAction,
      },
    ];
    // 先渲染首版 md，确认含小节
    fs.writeFileSync(join(runDir, 'blueocean.json'), JSON.stringify(bo, null, 1));
    const md0 = renderBlueoceanMarkdown(bo);
    assert.ok(md0.includes('## 自动专利深审'), 'markdown.mjs（回写渲染器）必须能渲染自动专利深审小节');
    fs.writeFileSync(join(runDir, 'blueocean.md'), md0);

    // 跑一次 writeback（改 meta 触发重渲染）→ 小节仍在、JSON 与审查单仍在且一致
    applyBlueoceanWriteback({
      runDir,
      patch: {meta: {at: new Date().toISOString(), kind: 'test-writeback', reason: '回归测试'}},
      html: false,
      backup: true,
      backupRoot: join(TMP, 'wb-backups'),
    });
    const mdAfter = fs.readFileSync(join(runDir, 'blueocean.md'), 'utf8');
    assert.ok(mdAfter.includes('## 自动专利深审'), 'writeback 重生成 blueocean.md 后深审小节不得消失');
    assert.ok(mdAfter.includes(p.asin));
    const jAfter = JSON.parse(fs.readFileSync(join(runDir, 'blueocean.json'), 'utf8'));
    assert.ok(jAfter.picks[0].patentDeepReview?.conclusion?.code);
    assert.ok(fs.existsSync(join(runDir, 'patent-deep-review', `${p.asin}.md`)), 'writeback 同步更新审查单文件');
  });
});

test('复评回归 A：writeback 重算保留深审执行记录（triggeredUtility/note/initialWeakHits/targetNos/detailCalls 与 triggeredAsins 不被抹掉）', async () => {
  const p = makeCand();
  const {runtime} = makeRuntime(
    {},
    {utilityItems: (input) => input.patents.map((x) => modelVerdict(x.id, 'no_corresponding_features', 0.95))},
  );
  const r = await createVerifyCandidate(runtime)(p, {});
  assert.equal(r.status, 'passed');
  assert.equal(p.patentDeepReview.triggeredUtility, true);
  assert.equal(p.patentDeepReview.utility.initialWeakHits, 2);
  const noteBefore = p.patentDeepReview.utility.note;
  const targetsBefore = [...p.patentDeepReview.utility.targetNos];

  // 模拟主流程落盘组装 summary 后跑一次只改 meta 的 writeback
  p.queueStatus = 'passed';
  p.decisionStatus = 'passed';
  p.qualification = {qualified: true, grade: p.grade.letter};
  const runDir = join(TMP, 'run-wb-keep-exec');
  fs.mkdirSync(runDir, {recursive: true});
  const summary = writePatentDeepReviewFiles({
    picks: [p],
    candidateData: [p],
    outDir: runDir,
    enabled: true,
    quotaUsed: 1,
  });
  assert.equal(summary.triggeredAsins, 1);
  const bo = {
    day: '2026-12-24',
    site: 'US',
    picks: [p],
    candidates: [structuredClone(p)],
    funnel: {released: 1},
    queue: {counts: {qualified: 1}, batches: []},
    autoPatentDeep: summary,
  };
  fs.writeFileSync(join(runDir, 'blueocean.json'), JSON.stringify(bo, null, 1));
  fs.writeFileSync(join(runDir, 'blueocean.md'), renderBlueoceanMarkdown(bo));

  applyBlueoceanWriteback({
    runDir,
    patch: {meta: {at: new Date().toISOString(), kind: 'test-meta-only', reason: '只改元信息'}},
    html: false,
    backup: false,
  });
  const jAfter = JSON.parse(fs.readFileSync(join(runDir, 'blueocean.json'), 'utf8'));
  const uAfter = jAfter.picks[0].patentDeepReview.utility;
  assert.equal(jAfter.picks[0].patentDeepReview.triggeredUtility, true);
  assert.equal(jAfter.autoPatentDeep.triggeredAsins, 1, 'triggeredAsins 与 utilityQuotaUsed 不再打架');
  assert.equal(uAfter.initialWeakHits, 2, 'initialWeakHits 不被改成 0');
  assert.deepEqual(uAfter.targetNos, targetsBefore);
  assert.equal(uAfter.note, noteBefore, '执行说明 note 不被覆盖成未触发');
  const mdAfter = fs.readFileSync(join(runDir, 'blueocean.md'), 'utf8');
  assert.ok(mdAfter.includes('本轮自动触发权利要求深审 **1** 个品'));
  const sheetAfter = fs.readFileSync(join(runDir, 'patent-deep-review', `${p.asin}.md`), 'utf8');
  assert.ok(sheetAfter.includes('深审前 2') && !sheetAfter.includes('本轮是否触发新的权利要求深审：否'));
});

test('复评回归 B：patentUtilityPending 与 unresolvedUtilityTargets 单一判断源；pending=true 时不给 proceed 且 contradictions 不误报', async () => {
  // A. 手工脏状态：目标已闭合但 patentUtilityPending=true → 四选一绝不给 proceed，且 contradictions 不报误报
  const pDirty = makeCand({
    patentWeakHits: 0,
    patentWeakSamples: [],
    patentStatus: 'cleared',
    patentUtilityPending: true,
    patentRisk: {hits: 1, lookedUp: [{no: 'US1', status: 'blocking', patentType: 'utility'}]},
    patentUtilityClaims: [
      {
        no: 'US1',
        claimsAnalyzed: true,
        claimsMode: 'all_independent',
        independentCount: 2,
        claimsReviewed: 2,
        claimsTruncated: false,
        claimText: CLAIMS_TEXT,
        autoReview: modelVerdict('US1', 'no_corresponding_features', 0.95),
        resolvedVerdict: 'no_corresponding_features',
      },
    ],
    patentImage: {level: 'low', blocking: 0, visionReview: []},
  });
  pDirty.grade = gradeCandidate(pDirty);
  pDirty.patentDeepReview = buildPatentDeepReview(pDirty, {autoEnabled: true, run: null});
  assert.equal(pDirty.patentDeepReview.conclusion.code, 'hold');
  assert.deepEqual(findBlueoceanContradictions({picks: [], candidates: [pDirty], queue: {batches: []}}), []);

  // B. runAutoPatentUtilityDeep 在无未闭合目标早退时同步 patentUtilityPending=false，随后与 contradictions 一致
  const pRun = makeCand({
    patentWeakHits: 0,
    patentWeakSamples: [],
    patentUtilityPending: true,
    patentStatus: 'cleared',
    patentRisk: {hits: 0, lookedUp: []},
    patentImage: {level: 'low', blocking: 0, visionReview: []},
  });
  const m = makeRuntime({});
  const r = await createVerifyCandidate(m.runtime)(pRun, {});
  assert.equal(r.status, 'passed');
  assert.equal(pRun.patentUtilityPending, false, '无目标早退分支同步清理 pending 标记');
  assert.equal(pRun.patentDeepReview.conclusion.code, 'proceed');
  assert.deepEqual(findBlueoceanContradictions({picks: [pRun], candidates: [pRun], queue: {batches: []}}), []);
});
