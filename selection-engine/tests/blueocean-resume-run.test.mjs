// 接续上一轮：跳过发现/入口，旧证据复用、只补没走完的关（纯离线，0 积分）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prepareResumeRun} from '../programs/blueocean/resume-run.mjs';
import {hasEntryGate, qualificationOf} from '../programs/blueocean/qualification.mjs';
import {gradeCandidate} from '../programs/blueocean/grade.mjs';

const oldFixture = () => ({
  directions: ['old word'],
  passedMarkets: [{name: 'M'}],
  blockedMarkets: [],
  categoryRanking: {total: 3},
  categoryValidation: {reportHits: 1},
  weightRanking: {attempted: true, notes: {}},
  entryRankings: [{attempted: true}],
  sellerSense: [],
  sellerSenseWarnings: ['old warn'],
  drops: [{asin: 'OLD_DROP'}],
  funnel: {rows: 10, gatePassed: 5, deepChecked: 5, released: 0},
  queue: {poolOverflow: 0, poolScanned: 6},
  candidates: [
    {
      asin: 'B0OLDDROP',
      queueStatus: 'rejected',
      queueStage: 'account',
      queueReason: '账/货源过不去',
      reasonCodes: ['MARGIN_NONPOSITIVE'],
      account: {level: 'bad', failureCodes: ['MARGIN_NONPOSITIVE'], missingCodes: []},
    },
    {
      asin: 'B0OLDQUOTE',
      queueStatus: 'manual',
      queueStage: 'account',
      queueReason: '证据待核实',
      account: {
        level: 'watch',
        quote: {grade: 'C'},
        missingCodes: ['QUOTE_IMPLAUSIBLE'],
        failureCodes: [],
        reasons: ['拿货价只有售价的 0.7%：价格不可信'],
      },
    },
    {
      asin: 'B0OLDDONE',
      title: 'done',
      queueStatus: 'manual',
      queueStage: 'patent',
      account: {
        level: 'ok',
        quote: {grade: 'B', priceBasis: 'similar-listing', cny: 10},
        missingCodes: [],
        failureCodes: [],
        grossMarginPct: 30,
      },
      commercialBudget: {status: 'passed'},
      adBill: {level: 'ok'},
      patentStatus: 'manual',
      patentWeakHits: 1,
      patentImage: {
        level: 'high',
        hits: 2,
        blocking: 1,
        verified: 1,
        visionReview: [{no: 'USD1', verdict: 'B', confidence: 0.9}],
      },
      patentDesignLevels: ['B'],
    },
    {
      asin: 'B0OLDSKIP2',
      queueStatus: 'manual',
      queueStage: 'keyword',
      account: {level: 'ok'},
      commercialBudget: {status: 'passed'},
      adBill: {level: 'ok'},
    },
    {
      asin: 'B0OLDSKIP1',
      queueStatus: 'manual',
      queueStage: 'account',
      account: {level: 'unknown', missingCodes: ['COST_INCOMPLETE'], reasons: ['成本算不全']},
    },
    {asin: 'B0OLDFULL', queueStatus: 'unchecked', patentHits: null},
  ],
});

test('接续计划：旧硬拒和报价离谱直接复用结论；证据齐的旧候选免费重分级；其余只补缺的关', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bo-resume-'));
  try {
    writeFileSync(join(dir, 'blueocean.json'), JSON.stringify(oldFixture()));
    const logs = [];
    const r = prepareResumeRun({REPO: process.cwd(), WANT: 5, directions: [], log: (s) => logs.push(s)}, dir);
    assert.equal(r.pickedPool.length, 6);
    assert.equal(r.pickedPool[0].asin, 'B0OLDDONE', '不用花钱就能重分级的先出结论，预算用完也不丢');
    const p = (asin) => r.pickedPool.find((x) => x.asin === asin);
    const plan = (asin) => r.RESUME_PLAN.get(asin);

    assert.equal(plan('B0OLDDROP').result.status, 'rejected');
    assert.equal(plan('B0OLDDROP').result.reasonCodes[0], 'MARGIN_NONPOSITIVE');
    assert.equal(plan('B0OLDQUOTE').result.status, 'rejected');
    assert.match(plan('B0OLDQUOTE').result.reason, /价格不可信/);
    assert.equal(p('B0OLDQUOTE').account.level, 'bad');
    assert.equal(p('B0OLDQUOTE').economicsStatus, 'rejected');

    assert.equal(plan('B0OLDDONE').result.status, 'passed');
    assert.equal(p('B0OLDDONE').grade.letter, 'D', '旧证据无真缺口，但B报价/弱相关/外观B三条提醒→D');
    assert.deepEqual(p('B0OLDDONE').grade.gaps, []);
    assert.deepEqual(
      p('B0OLDDONE')
        .grade.conclusions.map((g) => g.code)
        .sort(),
      ['PATENT_IMAGE_RISK', 'PATENT_WEAK', 'QUOTE_B_GRADE'],
    );
    assert.equal(qualificationOf(p('B0OLDDONE')).qualified, true, '旧证据直接重分级也必须过资格出口');

    assert.deepEqual(plan('B0OLDSKIP2'), {skipAccount: true, skipAds: true});
    assert.equal(p('B0OLDSKIP2').economicsStatus, 'passed');
    assert.equal(plan('B0OLDSKIP1').skipAccount, true);
    assert.deepEqual(
      plan('B0OLDSKIP1').gaps.map((g) => g.code),
      ['COST_INCOMPLETE'],
    );
    assert.equal(plan('B0OLDFULL'), undefined, '没查过的候选从第一关重新走');

    assert.equal(r.directions[0], 'old word');
    assert.equal(r.byMarket.size, 3);
    assert.equal(r.passed.length, 1);
    assert.equal(r.candidates.length, 1, '分类目验证数沿用 old passed+blocked（这个夹具只有 1 个）');
    assert.equal(r.FUNNEL.rows, 10);
    assert.equal(r.EXPLORE_SLOTS, 0);
    assert.match(logs[0], /接续上一轮：6 条候选/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('续跑补回候选事实字段：白名单没存的评论/评分/上架月数/信号，从旧 picks 与榜单行补回来', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bo-resume-facts-'));
  try {
    const fx = oldFixture();
    fx.candidates = [
      {
        asin: 'B0OLDFACTS',
        queueStatus: 'manual',
        queueStage: 'account',
        account: {level: 'ok'},
        commercialBudget: {status: 'passed'},
        adBill: {level: 'ok'},
      },
    ];
    fx.passedMarkets = [
      {name: 'M', rows: [{asin: 'B0OLDFACTS', rating_count: 187, ratings: 4.5, online_date: '2023-03-10'}]},
    ];
    fx.picks = [
      {
        asin: 'B0OLDFACTS',
        reviews: 187,
        star: 4.5,
        onlineDate: '2023-03-10',
        ageMonths: 45,
        signals: {sellerCount: 3},
      },
    ];
    writeFileSync(join(dir, 'blueocean.json'), JSON.stringify(fx));
    const r = prepareResumeRun({REPO: process.cwd(), WANT: 1, directions: [], log: () => {}}, dir);
    const p = r.pickedPool.find((x) => x.asin === 'B0OLDFACTS');
    assert.ok(p, '候选要能续跑');
    assert.equal(p.reviews, 187, '评论要补回来，报告不能再写“缺”');
    assert.equal(p.star, 4.5);
    assert.equal(p.onlineDate, '2023-03-10');
    assert.ok(Number.isFinite(p.ageMonths) && p.ageMonths > 30, `上架月数要补回来：${p.ageMonths}`);
    assert.equal(p.signals?.sellerCount, 3, '旧 picks 里的 signals 不能被白名单覆盖掉');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

// 续跑重判入口硬门（2026-12-22 复评阻断项）：这三条钉住"跳过入口不能绕过新门"。
const gateFixture = (candidates, {share = 2.7, avgRev = 800, rows = [], lines} = {}) => ({
  directions: ['w'],
  passedMarkets: [{name: 'M', marketSignals: {metrics: {newProduct3mShare: share, avgReviewCount: avgRev}}, rows}],
  blockedMarkets: [],
  candidates,
  ...(lines ? {__lines: lines} : {}),
});
const runGateFixture = (fx, ctx = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'bo-resume-gate-'));
  try {
    writeFileSync(join(dir, 'blueocean.json'), JSON.stringify(fx));
    return prepareResumeRun(
      {REPO: process.cwd(), WANT: 5, directions: [], log: () => {}, SITE: 'US', NEW_FACE_GATE: true, ...ctx},
      dir,
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
};

test('续跑重判：旧候选上架 45 个月、类目新品占比 2.7% → 按新面孔门淘汰，不再混进候选池', () => {
  const fx = gateFixture([
    {
      asin: 'B0STALE',
      market: 'M',
      title: 'stale',
      queueStatus: 'unchecked',
      queueStage: 'entry',
      onlineDate: '2022-01-01',
    },
  ]);
  const r = runGateFixture(fx);
  const res = r.RESUME_PLAN.get('B0STALE')?.result;
  assert.equal(res?.status, 'rejected', '跳过后入口的候选必须被新门重判');
  assert.equal(res?.stage, 'entry');
  assert.deepEqual(res?.reasonCodes, ['ENTRY_GATE_RECHECK']);
  assert.match(res.reason, /不是新面孔/);
  // 淘汰要进 drops，报告三态才数得到（以前续跑淘汰只在队列里，报告三态看不见）
  assert.equal(r.DROP_LOG.filter((d) => d.asin === 'B0STALE' && d.gate === '新面孔').length, 1);
});

test('续跑重判：上架月数取不到 → 转待核，不进候选池（与入口一致，不许当判过）', () => {
  const fx = gateFixture([
    {asin: 'B0NOAGE', market: 'M', title: 'no-age', queueStatus: 'unchecked', queueStage: 'entry'},
  ]);
  const r = runGateFixture(fx);
  assert.equal(
    r.pickedPool.some((p) => p.asin === 'B0NOAGE'),
    false,
    '待核的不许进池',
  );
  assert.equal(r.RESUME_PLAN.has('B0NOAGE'), false);
  const pending = r.EARLY_PENDING.filter((x) => x.asin === 'B0NOAGE');
  assert.equal(pending.length, 1);
  assert.deepEqual(pending[0].reasonCodes, ['AGE_UNKNOWN']);
});

test('续跑重判：已经拒绝的候选不重判，原拒绝理由不许被入口重判顶掉', () => {
  const fx = gateFixture([
    {
      asin: 'B0QUOTE',
      market: 'M',
      title: 'quote-bad',
      queueStatus: 'rejected',
      queueStage: 'account',
      onlineDate: '2022-01-01',
      queueReason: '拿货价只有售价的 0.7%：价格不可信',
      reasonCodes: ['QUOTE_IMPLAUSIBLE', 'QUOTE_GRADE_C'],
      account: {
        level: 'watch',
        quote: {grade: 'C'},
        missingCodes: ['QUOTE_IMPLAUSIBLE'],
        reasons: ['拿货价只有售价的 0.7%'],
      },
    },
  ]);
  const r = runGateFixture(fx);
  const res = r.RESUME_PLAN.get('B0QUOTE')?.result;
  assert.equal(res?.status, 'rejected');
  assert.match(String(res?.reason), /拿货价只有售价的 0\.7%/, '原拒绝理由要留住');
  assert.equal(res?.reasonCodes.includes('ENTRY_GATE_RECHECK'), false);
  assert.equal(r.DROP_LOG.filter((d) => d.asin === 'B0QUOTE').length, 0, '不许再记一条入口淘汰');
});

test('续跑重判：死水线与新品线跟参数走，不写死 2500/0', () => {
  const fx = gateFixture(
    [
      {
        asin: 'B0WATER',
        market: 'M',
        title: 'water',
        queueStatus: 'unchecked',
        queueStage: 'entry',
        onlineDate: '2024-01-01',
      },
    ],
    {share: 0, avgRev: 3000},
  );
  // 默认线：3000 评 + 0% 新品 → 死水，淘汰
  const dflt = runGateFixture(fx);
  assert.equal(dflt.RESUME_PLAN.get('B0WATER')?.result?.status, 'rejected');
  assert.equal(dflt.DROP_LOG.find((d) => d.asin === 'B0WATER')?.gate, '死水');
  // 把评论线抬到 5000：同一条候选不再算死水（新面孔门这里不触发，因为新品占比 0% 会触发 → 用新版覆盖）
  const loose = runGateFixture(fx, {
    MARKET_LINES: {newProductMinPct: 5, deadWaterAvgReviews: 5000, deadWaterNewSharePct: 0},
    NEW_FACE_GATE: false,
  });
  assert.equal(loose.RESUME_PLAN.get('B0WATER')?.result?.status ?? null, null, '抬线后不该再按死水淘汰');
});

test('续跑重判：GB/DE 不按美国站的线硬砍', () => {
  const fx = gateFixture([
    {asin: 'B0GB', market: 'M', title: 'gb', queueStatus: 'unchecked', queueStage: 'entry', onlineDate: '2022-01-01'},
  ]);
  const r = runGateFixture(fx, {SITE: 'GB'});
  assert.equal(r.RESUME_PLAN.get('B0GB')?.result?.status ?? null, null);
  assert.equal(
    r.pickedPool.some((p) => p.asin === 'B0GB'),
    true,
    'GB 的候选照常进池',
  );
});

// 2026-12-22 复评遗留项（用户要求当场解决）：续跑待核项要带上旧快照里的图，不能一律 null。
test('续跑待核项：图字段认旧快照的 image，也认入口的 main_image', async () => {
  const {resumePendingEntry} = await import('../programs/blueocean/resume-entry-gate.mjs');
  const fromOld = resumePendingEntry({
    p: {asin: 'B0A', title: 't', image: 'https://x/a.jpg'},
    market: {name: 'M'},
    reason: 'r',
  });
  assert.equal(fromOld.image, 'https://x/a.jpg', '旧 pick/快照里的字段叫 image');
  const fromEntry = resumePendingEntry({p: {asin: 'B0B', main_image: 'https://x/b.jpg'}, market: null, reason: 'r'});
  assert.equal(fromEntry.image, 'https://x/b.jpg');
  assert.equal(resumePendingEntry({p: {asin: 'B0C'}, market: null, reason: 'r'}).image, null);
  assert.equal(fromOld.queueStage, 'freshface');
  assert.equal(fromOld.market, 'M');
});

test('接续计划缺少上一轮产物时明确报错，不假装从零开跑', () => {
  assert.throws(
    () => prepareResumeRun({REPO: process.cwd(), WANT: 5, log: () => {}}, 'out/blueocean/definitely-not-here'),
    /接续要上一轮的 blueocean\.json/,
  );
});

test('旧 passed 直接复用结论：重算 grade 过资格出口，不再从 keyword/image 花钱重跑', () => {
  const fx = oldFixture();
  const done = fx.candidates.find((c) => c.asin === 'B0OLDDONE');
  Object.assign(done, {queueStatus: 'passed', queueStage: 'account', patentStatus: 'graded', gradingGaps: []});
  done.grade = gradeCandidate(done);
  assert.equal(qualificationOf(done).qualified, false, '夹具未授权前不偷过');
  const dir = mkdtempSync(join(tmpdir(), 'bo-resume-passed-'));
  try {
    writeFileSync(join(dir, 'blueocean.json'), JSON.stringify(fx));
    const r = prepareResumeRun(
      {REPO: process.cwd(), WANT: 5, directions: [], log: () => {}, PATENT_LEGAL_LOOKUPS: 3},
      dir,
    );
    const p = r.pickedPool.find((x) => x.asin === 'B0OLDDONE');
    const plan = r.RESUME_PLAN.get('B0OLDDONE');
    assert.equal(plan.result.status, 'passed');
    assert.equal(plan.result.reason, p.grade.label, '复用结论的 reason 必须和当前等级文案一致');
    assert.equal(plan.skipAccount, undefined, '终态复用不该再跳过某关去重跑');
    assert.equal(r.pickedPool[0].asin, 'B0OLDDONE', '旧 passed 参与零成本结论，排最前');
    assert.equal(p.grade.letter, 'D');
    assert.equal(qualificationOf(p).qualified, true);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('旧 candidateData 缺 patentKeywordLevel/patentDesignLevels/supplyStatus 时，重算缺口必须与原 grade 完全一致', () => {
  const full = {
    asin: 'B0FIELDS001',
    title: 'fields',
    queueStatus: 'passed',
    queueStage: 'account',
    account: {
      level: 'watch',
      quote: {grade: 'A', cny: 20},
      grossMarginPct: 30,
      netAfterAd: 3,
      missingCodes: [],
      failureCodes: [],
    },
    commercialBudget: {status: 'passed'},
    adBill: {level: 'ok'},
    patentStatus: 'graded',
    patentWeakHits: 0,
    patentKeywordLevel: 'unknown',
    patentRisk: {level: 'unknown', verified: 0, failures: 0},
    patentImage: {
      level: 'high',
      hits: 1,
      blocking: 1,
      verified: 1,
      visionReview: [{no: 'USD1', verdict: 'B', confidence: 0.9}],
    },
    patentDesignLevels: ['B'],
    supplyStatus: 'pending',
  };
  const original = gradeCandidate(full);
  const old = structuredClone(full);
  delete old.patentKeywordLevel;
  delete old.patentDesignLevels;
  delete old.supplyStatus;
  old.grade = original;
  old.gradingGaps = [];
  old.qualification = {qualified: true};
  const fx = oldFixture();
  fx.candidates = [old];
  const dir = mkdtempSync(join(tmpdir(), 'bo-resume-fields-'));
  try {
    writeFileSync(join(dir, 'blueocean.json'), JSON.stringify(fx));
    const r = prepareResumeRun(
      {REPO: process.cwd(), WANT: 5, directions: [], log: () => {}, PATENT_LEGAL_LOOKUPS: 3},
      dir,
    );
    const p = r.pickedPool[0];
    assert.equal(r.RESUME_PLAN.get('B0FIELDS001').result.status, 'passed');
    assert.deepEqual(
      p.grade.gaps.map((g) => ({code: g.code, stage: g.stage})),
      original.gaps.map((g) => ({code: g.code, stage: g.stage})),
      '不能因旧快照缺字段而少算 PATENT_WEAK / PATENT_IMAGE_RISK / SUPPLY_PENDING 被误升级',
    );
    assert.equal(p.grade.gapCount, original.gapCount);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('旧 unchecked 的 account/patentImage 半成品不算完成证据；earlyPending 不发入口凭证且保留清单', () => {
  const fx = oldFixture();
  fx.evidencePending = [{asin: 'B0EARLY001', source: 'early_scan', queueStatus: 'manual', queueStage: 'entry'}];
  fx.candidates.push(
    fx.evidencePending[0],
    {
      asin: 'B0UNCHKACC',
      queueStatus: 'unchecked',
      queueStage: 'account',
      account: {level: 'unknown', reasons: ['额度到线']},
    },
    {
      asin: 'B0UNCHKIMG',
      queueStatus: 'unchecked',
      queueStage: 'patent',
      account: {level: 'ok'},
      patentImage: {level: 'unknown', reason: '额度到线'},
    },
    {
      asin: 'B0ADSTALE',
      queueStatus: 'manual',
      queueStage: 'ads',
      account: {level: 'ok'},
      commercialBudget: {status: 'passed'},
      adValidation: {status: 'pending', code: 'AD_AUDIT_DISABLED'},
      adEstimate: {estimated: true},
      patentStatus: 'cleared',
      patentImage: {level: 'low'},
    },
  );
  const dir = mkdtempSync(join(tmpdir(), 'bo-resume-partial-'));
  try {
    writeFileSync(join(dir, 'blueocean.json'), JSON.stringify(fx));
    const r = prepareResumeRun({REPO: process.cwd(), WANT: 5, directions: [], log: () => {}}, dir);
    const p = (asin) => r.pickedPool.find((x) => x.asin === asin);
    assert.equal(p('B0EARLY001'), undefined, 'earlyPending 不进入付费队列');
    assert.equal(r.EARLY_PENDING.length, 1);
    assert.equal(hasEntryGate(r.EARLY_PENDING[0]), false, 'earlyPending 不能拿入口凭证');
    assert.equal(r.RESUME_PLAN.get('B0UNCHKACC'), undefined);
    assert.equal(p('B0UNCHKACC').account, undefined, '旧算账半成品被清掉重查');
    assert.equal(r.RESUME_PLAN.get('B0UNCHKIMG'), undefined);
    assert.equal(p('B0UNCHKIMG').patentImage, undefined, '旧图搜半成品被清掉重查');
    assert.equal(r.RESUME_PLAN.get('B0ADSTALE'), undefined);
    assert.equal(p('B0ADSTALE').adValidation, undefined, '旧广告缺口不能污染新一轮已拿到的广告证据');
    assert.equal(p('B0ADSTALE').adEstimate, undefined);
    assert.equal(p('B0ADSTALE').patentStatus, undefined);
    assert.equal(r.RESUME_PLAN.has('B0UNCHKIMG'), false);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('旧快照缺 patentWeakPending 时从旧原因还原，不能把 6 条没轮到核的命中吞掉', () => {
  const old = {
    asin: 'B0WEAKOLD1',
    title: 'old weak pending',
    queueStatus: 'passed',
    queueStage: 'account',
    account: {level: 'ok', quote: {grade: 'A', cny: 20}, missingCodes: [], failureCodes: [], netAfterAd: 5},
    commercialBudget: {status: 'passed'},
    adBill: {level: 'ok'},
    patentStatus: 'graded',
    patentKeywordLevel: 'medium',
    patentWeakHits: 6,
    patentRisk: {
      level: 'medium',
      verified: 3,
      failures: 0,
      reason: '专利检索命中 28 条，核了 3 件；另有 6 条相关命中状态未核，记证据缺口继续',
    },
  };
  old.grade = gradeCandidate({...old, patentWeakPending: 6});
  const fx = oldFixture();
  fx.candidates = [old];
  const dir = mkdtempSync(join(tmpdir(), 'bo-resume-weak-pending-'));
  try {
    writeFileSync(join(dir, 'blueocean.json'), JSON.stringify(fx));
    const r = prepareResumeRun(
      {REPO: process.cwd(), WANT: 5, directions: [], log: () => {}, PATENT_LEGAL_LOOKUPS: 3},
      dir,
    );
    const p = r.pickedPool[0];
    assert.equal(p.patentWeakPending, 6);
    assert.equal(p.grade.letter, old.grade.letter);
    assert.equal(p.grade.gapCount, old.grade.gapCount);
    const gap = p.grade.gaps.find((g) => g.code === 'PATENT_WEAK');
    assert.match(gap.text, /9 条相关命中只核了 3 件/);
    assert.match(gap.text, /6 件是自定核验上限没轮到/);
    assert.equal(gap.coverageLimited, true);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('旧快照缺 patentWeakPending 且没有原因文字时，从 weakSamples 的未核状态还原', () => {
  const old = {
    asin: 'B0WEAKOLD2',
    title: 'old weak pending from samples',
    queueStatus: 'passed',
    queueStage: 'account',
    account: {level: 'ok', quote: {grade: 'A', cny: 20}, missingCodes: [], failureCodes: [], netAfterAd: 5},
    commercialBudget: {status: 'passed'},
    adBill: {level: 'ok'},
    patentStatus: 'graded',
    patentKeywordLevel: 'medium',
    patentWeakHits: 4,
    patentWeakSamples: [
      {no: 'US1', status: 'blocking'},
      {no: 'US2', status: 'blocking'},
      {no: 'US3', status: 'undetermined'},
      {no: 'US4', status: 'undetermined'},
    ],
    patentRisk: {level: 'medium', verified: 3, failures: 0},
  };
  old.grade = gradeCandidate({...old, patentWeakPending: 2});
  const fx = oldFixture();
  fx.candidates = [old];
  const dir = mkdtempSync(join(tmpdir(), 'bo-resume-weak-samples-'));
  try {
    writeFileSync(join(dir, 'blueocean.json'), JSON.stringify(fx));
    const r = prepareResumeRun(
      {REPO: process.cwd(), WANT: 5, directions: [], log: () => {}, PATENT_LEGAL_LOOKUPS: 3},
      dir,
    );
    const p = r.pickedPool[0];
    assert.equal(p.patentWeakPending, 2);
    assert.deepEqual(
      p.grade.gaps.map((g) => g.code),
      old.grade.gaps.map((g) => g.code),
    );
    assert.match(p.grade.gaps.find((g) => g.code === 'PATENT_WEAK').text, /2 条弱相关在权/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('旧关键词 PATENT_CONFIRMED_BLOCKING 续跑：无明确 strong 复核不再沿用硬拒，只重做关键词/外观', () => {
  const fx = oldFixture();
  fx.candidates = [
    {
      asin: 'B0OLDUTIL',
      title: 'old utility reject',
      queueStatus: 'rejected',
      queueStage: 'keyword',
      queueReason: '命中 1 件强相关在权发明/实用新型，已抽 1 件权利要求、无词面重合；无独立复核，不降级，自动淘汰',
      reasonCodes: ['PATENT_CONFIRMED_BLOCKING'],
      patentStatus: 'paused',
      patentConfirmedBlocking: true,
      account: {level: 'ok', quote: {grade: 'A', cny: 20}, missingCodes: [], failureCodes: [], netAfterAd: 5},
      commercialBudget: {status: 'passed'},
      adBill: {level: 'ok'},
      patentUtilityClaims: [{no: 'US-OLD-UTIL', claimsAnalyzed: true, claimCount: 1, maxOverlap: 0}],
    },
  ];
  const dir = mkdtempSync(join(tmpdir(), 'bo-resume-legacy-utility-'));
  try {
    writeFileSync(join(dir, 'blueocean.json'), JSON.stringify(fx));
    const r = prepareResumeRun({REPO: process.cwd(), WANT: 5, directions: [], log: () => {}}, dir);
    const plan = r.RESUME_PLAN.get('B0OLDUTIL');
    const p = r.pickedPool[0];
    assert.equal(plan.result, undefined, '不能再直接沿用旧硬拒');
    assert.deepEqual(plan, {skipAccount: true, skipAds: true});
    assert.equal(p.patentConfirmedBlocking, false);
    assert.equal(p.patentUtilityClaims, undefined, '旧权利要求证据清掉，由新规则重查关键词/外观');
    assert.equal(p.account.level, 'ok', '已完成的算账证据仍复用');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('旧关键词硬拒若已有独立复核 strong，续跑仍沿用淘汰', () => {
  const fx = oldFixture();
  fx.candidates = [
    {
      asin: 'B0OLDUTILSTRONG',
      queueStatus: 'rejected',
      queueStage: 'keyword',
      reasonCodes: ['PATENT_CONFIRMED_BLOCKING'],
      patentStatus: 'paused',
      patentConfirmedBlocking: true,
      account: {level: 'ok'},
      patentUtilityClaims: [{no: 'US-STRONG', claimsAnalyzed: true, maxOverlap: 0}],
    },
  ];
  const dir = mkdtempSync(join(tmpdir(), 'bo-resume-legacy-strong-'));
  try {
    writeFileSync(join(dir, 'blueocean.json'), JSON.stringify(fx));
    const r = prepareResumeRun(
      {REPO: process.cwd(), WANT: 5, directions: [], log: () => {}, UTILITY_REVIEW: {'US-STRONG': {verdict: 'strong'}}},
      dir,
    );
    assert.equal(r.RESUME_PLAN.get('B0OLDUTILSTRONG').result.status, 'rejected');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('默认不限件数后，旧 passed 还剩未核相关命中：只补关键词，保留旧外观证据不重复花钱', () => {
  const old = {
    asin: 'B0TOPUP001',
    title: 'old passed with pending legal lookups',
    queueStatus: 'passed',
    queueStage: 'account',
    account: {level: 'ok', quote: {grade: 'A', cny: 20}, missingCodes: [], failureCodes: [], netAfterAd: 5},
    commercialBudget: {status: 'passed'},
    adBill: {level: 'ok'},
    patentStatus: 'graded',
    patentKeywordLevel: 'medium',
    patentWeakHits: 6,
    patentWeakPending: 6,
    patentRisk: {
      level: 'medium',
      verified: 3,
      failures: 0,
      lookedUp: [{no: 'US-KNOWN', status: 'expired', legalStatus: {bucket: 'expired'}}],
    },
    patentImage: {
      level: 'high',
      blocking: 1,
      hits: 100,
      allBlocking: [{no: 'USD1'}],
      visionReview: [{no: 'USD1', verdict: 'B', confidence: 0.9}],
    },
    patentDesignLevels: ['B'],
  };
  old.grade = gradeCandidate(old);
  const fx = oldFixture();
  fx.candidates = [old];
  const dir = mkdtempSync(join(tmpdir(), 'bo-resume-topup-'));
  try {
    writeFileSync(join(dir, 'blueocean.json'), JSON.stringify(fx));
    const r = prepareResumeRun(
      {REPO: process.cwd(), WANT: 5, directions: [], log: () => {}, PATENT_LEGAL_LOOKUPS: Number.POSITIVE_INFINITY},
      dir,
    );
    assert.deepEqual(r.RESUME_PLAN.get('B0TOPUP001'), {
      skipAccount: true,
      skipAds: true,
      skipImage: true,
      topUpPatents: true,
    });
    const p = r.pickedPool[0];
    assert.deepEqual(p.patentImage, old.patentImage);
    assert.deepEqual(p.patentDesignLevels, ['B']);
    assert.deepEqual(p.patentKnownLookups, old.patentRisk.lookedUp, '已付费的核验状态带进续跑');
    assert.equal(p.account.level, 'ok');
    assert.equal(p.grade, null);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('旧 passed 还有未核命中但显式仍限 3 件、且只核过 3 件时不重启付费核验', () => {
  const old = {
    asin: 'B0TOPUP002',
    title: 'old passed pending but cap same',
    queueStatus: 'passed',
    queueStage: 'account',
    account: {level: 'ok', quote: {grade: 'A', cny: 20}, missingCodes: [], failureCodes: [], netAfterAd: 5},
    commercialBudget: {status: 'passed'},
    adBill: {level: 'ok'},
    patentStatus: 'graded',
    patentWeakHits: 6,
    patentWeakPending: 6,
    patentRisk: {level: 'medium', verified: 3, failures: 0},
  };
  old.grade = gradeCandidate(old);
  const fx = oldFixture();
  fx.candidates = [old];
  const dir = mkdtempSync(join(tmpdir(), 'bo-resume-topup-capped-'));
  try {
    writeFileSync(join(dir, 'blueocean.json'), JSON.stringify(fx));
    const r = prepareResumeRun(
      {REPO: process.cwd(), WANT: 5, directions: [], log: () => {}, PATENT_LEGAL_LOOKUPS: 3},
      dir,
    );
    assert.equal(r.RESUME_PLAN.get('B0TOPUP002').result?.status, 'passed');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
