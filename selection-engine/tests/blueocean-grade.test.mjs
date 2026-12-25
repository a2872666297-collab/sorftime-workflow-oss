// tests/blueocean-grade.test.mjs — 合格候选 A/B/C/D 等级与估算通过（离线，0 积分）
import test from 'node:test';
import assert from 'node:assert/strict';
import {gradeCandidate} from '../programs/blueocean/grade.mjs';
import {addSoftGap} from '../programs/blueocean/grade-gaps.mjs';
import {grantEntryGate, hardRejectionReasons, qualificationOf} from '../programs/blueocean/qualification.mjs';

const base = {
  commercialStatus: 'pass',
  economicsStatus: 'passed',
  account: {level: 'ok', netAfterAd: 7.66, quote: {priceBasis: 'own-offer', matchReason: '同款'}},
  patentStatus: 'cleared',
  workflowStatus: 'ready',
  adBill: {level: 'ok'},
  commercialBudget: {status: 'passed'},
};

test('A-D=要留意事项数：真缺口+警示结论各1项；B级报价、外观B、弱相关在权都算提醒', () => {
  assert.equal(gradeCandidate(base).letter, 'A');
  assert.equal(gradeCandidate(base).estimated, false);

  const b = {...base, adBill: {level: 'unknown'}, adEstimate: {estimated: true, adCostPerOrderUsd: 5}};
  assert.equal(gradeCandidate(b).letter, 'B');

  const c = {
    ...base,
    adBill: {level: 'unknown'},
    adEstimate: {estimated: true, adCostPerOrderUsd: 5},
    account: {...base.account, quote: {priceBasis: 'similar-listing'}},
  };
  assert.equal(gradeCandidate(c).letter, 'C', '广告账缺口 + B级报价提醒 = 2项→C');

  const d = {
    ...c,
    patentWeakHits: 1,
    patentKeywordLevel: 'medium',
    patentImage: {hits: 100, verified: 5},
  };
  const gd = gradeCandidate(d);
  assert.equal(gd.letter, 'D', '广告估算+外观未看完2缺口，加B报价+弱相关2提醒=4项→D');
  assert.ok(gd.conclusions.some((g) => g.code === 'QUOTE_B_GRADE'));
  assert.ok(gd.gaps.some((g) => g.code === 'AD_ESTIMATED'));
  assert.ok(gd.conclusions.some((g) => g.code === 'PATENT_WEAK'));
  assert.ok(gd.gaps.some((g) => g.code === 'PATENT_IMAGE_PARTIAL'));
});

test('主词也估不出：记 AD_NOT_ESTIMABLE，不能写成“按主词估算”，也不能把 0 当估算', () => {
  const noEstimate = {
    ...base,
    adBill: {level: 'unknown'},
    adEstimate: {estimated: false, adCostPerOrderUsd: null},
    gradingGaps: [],
    account: {
      level: 'unknown',
      netAfterAd: null,
      quote: {priceBasis: 'own-offer', matchReason: '同款'},
      missingCodes: ['NET_AFTER_AD_UNKNOWN'],
    },
  };
  addSoftGap(noEstimate, {
    status: 'manual',
    stage: 'account',
    reason: '证据待核实：扣广告后利润算不出：缺证据，待核实',
    reasonCodes: ['NET_AFTER_AD_UNKNOWN'],
  });
  assert.equal(noEstimate.gradingGaps[0].code, 'NET_AFTER_AD_UNKNOWN', '真实流程会先写入 gradingGaps');
  const g = gradeCandidate(noEstimate);
  assert.deepEqual(
    g.gaps.map((x) => x.code),
    ['AD_NOT_ESTIMABLE'],
    '广告缺导致扣广告后算不出是同一根因，只算一项',
  );
  assert.equal(g.gaps[0].text, '完整广告账缺数据，主词也估不出');
  assert.equal(g.letter, 'B', '一条真缺口：B');

  const oldZero = {...noEstimate, gradingGaps: [], adEstimate: {estimated: true, adCostPerOrderUsd: 0}};
  const old = gradeCandidate(oldZero);
  assert.deepEqual(
    old.gaps.map((x) => x.code),
    ['AD_NOT_ESTIMABLE'],
    '旧快照的 0 元“估算”不采信',
  );
});

test('外观只算在权命中：5 件在权都看过图不算缺口，缺 1 件才算', () => {
  const imgBase = {
    blocking: 5,
    hits: 100,
    verified: 5,
    allBlocking: ['USD1', 'USD2', 'USD3', 'USD4', 'USD5'].map((no) => ({no})),
    visionReview: ['USD1', 'USD2', 'USD3', 'USD4', 'USD5'].map((no) => ({no, verdict: 'C', confidence: 0.99})),
  };
  const full = gradeCandidate({...base, patentImage: imgBase});
  assert.ok(!full.gaps.some((g) => g.code === 'PATENT_IMAGE_PARTIAL'), '在权命中全部复核');
  const partial = gradeCandidate({
    ...base,
    patentImage: {...imgBase, visionReview: imgBase.visionReview.slice(0, 3)},
  });
  assert.ok(
    partial.gaps.some((g) => g.code === 'PATENT_IMAGE_PARTIAL'),
    '只复核了 3/5',
  );
  const none = gradeCandidate({
    ...base,
    patentImage: {blocking: 0, hits: 100, verified: 5},
  });
  assert.ok(!none.gaps.some((g) => g.code === 'PATENT_IMAGE_PARTIAL'), '没有在权命中不算缺口');
});

test('普通风险结论不算证据缺口，但按已确认规则计提醒：外观B、弱相关、B报价各1项→D', () => {
  const g = gradeCandidate({
    ...base,
    patentStatus: 'cleared_with_notes',
    patentWeakHits: 2,
    patentKeywordLevel: 'medium',
    account: {...base.account, quote: {grade: 'B', priceBasis: 'similar-listing'}},
    patentImage: {
      blocking: 1,
      allBlocking: [{no: 'USD1'}],
      visionReview: [{no: 'USD1', verdict: 'B', confidence: 0.82}],
    },
  });
  assert.equal(g.gapCount, 0);
  assert.equal(g.evidenceLetter, 'A');
  assert.equal(g.warningCount, 3);
  assert.equal(g.letter, 'D');
  assert.deepEqual(g.conclusions.map((x) => x.code).sort(), ['PATENT_IMAGE_RISK', 'PATENT_WEAK', 'QUOTE_B_GRADE']);
});

test('外观高度相似 A 是高风险红牌：证据可以齐全，但绝不能评 A 级', () => {
  const g = gradeCandidate({
    ...base,
    patentStatus: 'cleared',
    patentImage: {
      blocking: 1,
      allBlocking: [{no: 'USD1'}],
      visionReview: [{no: 'USD1', verdict: 'A', confidence: 0.9}],
    },
  });
  assert.equal(g.gapCount, 0, 'A 级相似是查实结论，不是证据缺口');
  assert.equal(g.evidenceLetter, 'A', '证据本身齐全');
  assert.equal(g.highRisk, true);
  assert.equal(g.letter, 'D', '高风险一票压等级，不能写 A');
  assert.match(g.label, /高风险/);
  assert.equal(g.conclusions.find((x) => x.code === 'PATENT_IMAGE_RISK')?.riskLevel, 'high');
});

test('关键词 AI 标题复核无相关：写结论+“不保证无漏检”的定语，不扣等级、不再叫未核', () => {
  const g = gradeCandidate({
    ...base,
    patentNoRelevant: true,
    patentKeywordLevel: 'low',
    patentRisk: {hits: 30, relevantHits: 0, unrelatedLookups: 0},
  });
  assert.equal(g.gapCount, 0);
  assert.equal(g.letter, 'A');
  assert.equal(
    g.gaps.some((x) => /PATENT/.test(x.code)),
    false,
  );
  const c = g.conclusions.find((x) => x.code === 'PATENT_NO_RELEVANT_FOUND');
  assert.ok(c);
  assert.match(c.text, /本轮数据未发现相关专利/);
  assert.match(c.text, /不保证没有漏检/);
  assert.doesNotMatch(c.text, /证据缺口|没查清/);
});

test('自动第二遍认为权利要求无对应技术特征：记为已核实结论，不留在 PATENT_UTILITY 缺口', () => {
  const g = gradeCandidate({
    ...base,
    patentStatus: 'cleared',
    patentUtilityClaims: [
      {
        no: 'US1',
        claimsAnalyzed: true,
        autoReview: {
          verdict: 'no_corresponding_features',
          confidence: 0.9,
          reason: '产品为卡扣盖储物箱，无螺纹环',
          missingFeatures: ['带内螺纹的环'],
        },
      },
    ],
  });
  assert.equal(g.gapCount, 0);
  assert.equal(g.letter, 'A');
  const c = g.conclusions.find((x) => x.code === 'PATENT_UTILITY_AUTO_CLEARED');
  assert.ok(c);
  assert.match(c.text, /US1/);
  assert.match(c.text, /自动核对不是法律意见/);
});

test('缺口口径边界：unknown 关键词等级/缺 confidence 都算缺口；独立复核通过算看完', () => {
  const unknownKw = gradeCandidate({...base, patentKeywordLevel: 'unknown'});
  assert.ok(unknownKw.gaps.some((g) => g.code === 'PATENT_WEAK'));

  const img = {
    blocking: 2,
    allBlocking: [{no: 'USD1'}, {no: 'USD2'}],
    visionReview: [
      {no: 'USD1', verdict: 'C', confidence: null},
      {no: 'USD2', verdict: 'C', confidence: 0.9},
    ],
  };
  const noConf = gradeCandidate({...base, patentImage: img});
  const noConfGap = noConf.gaps.find((g) => g.code === 'PATENT_IMAGE_PARTIAL');
  assert.ok(noConfGap, '缺 confidence 不算已复核');
  assert.match(noConfGap.text, /unknown.*置信度.*不是接口/);

  const nullWithIndependent = gradeCandidate({...base, patentImage: {...img, independentReview: true}});
  assert.ok(
    nullWithIndependent.gaps.some((g) => g.code === 'PATENT_IMAGE_PARTIAL'),
    'visionReview 有缺置信度的行时，独立复核标记也不能绕过',
  );
  const manualOnly = gradeCandidate({
    ...base,
    patentImage: {blocking: 2, allBlocking: [{no: 'USD1'}, {no: 'USD2'}], visionReview: [], independentReview: true},
  });
  assert.ok(
    !manualOnly.gaps.some((g) => g.code === 'PATENT_IMAGE_PARTIAL'),
    '人工确认的独立复核（没有 visionReview 行）算全部看过',
  );
});

test('估算通过：B/C/D 且主词估算净利>0 可合格；A 不能是 unknown；无估算标记仍拦', () => {
  const est = {
    ...base,
    adBill: {level: 'unknown'},
    adEstimate: {estimated: true, adCostPerOrderUsd: 5},
    account: {level: 'ok', netAfterAd: 7.66, quote: {priceBasis: 'similar-listing'}},
    patentStatus: 'cleared_with_notes',
    patentWeakHits: 1,
    patentImage: {hits: 100, verified: 5},
  };
  const g = gradeCandidate(est);
  assert.equal(g.letter, 'D', '广告估算+外观未看全2缺口，加B报价+弱相关2提醒=4项→D');
  est.grade = g;
  grantEntryGate(est);
  const q = qualificationOf(est);
  assert.equal(q.qualified, true);
  assert.equal(q.grade, 'D');

  const noEstimate = {...base, adBill: {level: 'unknown'}};
  grantEntryGate(noEstimate);
  assert.equal(qualificationOf(noEstimate).qualified, false);

  const gradeAUnknown = {
    ...base,
    adBill: {level: 'unknown'},
    adEstimate: {estimated: true, adCostPerOrderUsd: 5},
    grade: {letter: 'A'},
  };
  grantEntryGate(gradeAUnknown);
  const qa = qualificationOf(gradeAUnknown);
  assert.equal(qa.qualified, false);
  assert.ok(qa.reasons.some((r) => /等级.*不一致/.test(r)));
});

test('缺证据按等级放行：成本缺项、广告缺口、视觉 B/C 风险都写进 grade；不是 manual 也不是淘汰', () => {
  const graded = {
    ...base,
    commercialStatus: 'graded',
    economicsStatus: 'pending',
    patentStatus: 'graded',
    workflowStatus: null,
    adBill: {level: 'unknown'},
    adValidation: {status: 'pending', reason: '完整广告账没查'},
    commercialBudget: {status: 'pending'},
    gradingGaps: [
      {code: 'COST_INCOMPLETE', text: '缺关税'},
      {code: 'MARGIN_UNKNOWN', text: '毛利算不出'},
    ],
    account: {
      level: 'unknown',
      quote: {priceBasis: 'similar-listing', grade: 'B'},
      grossMarginPct: null,
      netAfterAd: null,
      missingCodes: ['COST_INCOMPLETE', 'MARGIN_UNKNOWN', 'NET_AFTER_AD_UNKNOWN'],
    },
    patentKeywordLevel: 'unknown',
    patentRisk: {unrelatedBlocking: 1, unrelatedLookups: 2, unrelatedRows: [{no: 'US1', status: 'blocking'}]},
    patentDesignLevels: ['B', 'C'],
    patentImage: {
      level: 'high',
      blocking: 2,
      hits: 20,
      allBlocking: [{no: 'USD1'}, {no: 'USD2'}],
      visionReview: [
        {no: 'USD1', verdict: 'B', confidence: 0.82},
        {no: 'USD2', verdict: 'C', confidence: 0.91},
      ],
    },
  };
  const g = gradeCandidate(graded);
  assert.equal(g.letter, 'D');
  assert.ok(
    g.conclusions.some((x) => x.code === 'QUOTE_B_GRADE'),
    'B 级相似品报价是已核实结论',
  );
  assert.ok(g.gaps.some((x) => x.code === 'COST_INCOMPLETE'));
  assert.equal(
    g.gaps.some((x) => x.code === 'MARGIN_UNKNOWN'),
    false,
    '成本缺项导致的毛利算不出是同一个根因，不重复扣一级',
  );
  assert.ok(g.gaps.some((x) => x.code === 'AD_UNKNOWN'));
  assert.ok(
    g.conclusions.some((x) => x.code === 'PATENT_IMAGE_RISK'),
    '外观 B/C 是风险结论，不是证据缺口',
  );
  assert.ok(g.gaps.some((x) => x.code === 'PATENT_WEAK'));
  assert.equal(
    g.gaps.some((x) => x.code === 'PATENT_UNRELATED_ACTIVE'),
    false,
    'AI 判无关后即便核到法律在权，也不能当作与本品相关来扣等级',
  );
  graded.grade = g;
  grantEntryGate(graded);
  const q = qualificationOf(graded);
  assert.equal(q.qualified, true, `带等级缺口应进候选：${q.reasons.join('；')}`);
  assert.equal(q.grade, 'D');
});

test('一个根因只扣一次：缺成本连带算不出毛利/扣广告后利润/首单预算，不是四个独立缺口', () => {
  const g = gradeCandidate({
    ...base,
    commercialStatus: 'graded',
    economicsStatus: 'pending',
    patentStatus: 'graded',
    workflowStatus: null,
    adBill: {level: 'unknown'},
    adEstimate: {estimated: true, adCostPerOrderUsd: 5},
    commercialBudget: {status: 'pending'},
    firstOrder: {fx: {ok: true, rate: 6.7}},
    patentDesignLevels: ['B'],
    patentImage: {
      level: 'high',
      blocking: 1,
      hits: 100,
      allBlocking: [{no: 'USD1'}],
      visionReview: [{no: 'USD1', verdict: 'B', confidence: 0.88}],
    },
    gradingGaps: [
      {code: 'COST_INCOMPLETE', text: '成本算不全（duty）；毛利算不出', stage: 'account'},
      {code: 'MARGIN_UNKNOWN', text: '毛利算不出', stage: 'account'},
      {code: 'NET_AFTER_AD_UNKNOWN', text: '扣广告后利润算不出', stage: 'account'},
    ],
    account: {
      level: 'unknown',
      quote: {priceBasis: 'similar-listing', grade: 'B'},
      grossMarginPct: null,
      netAfterAd: null,
      missing: ['duty'],
      missingCodes: ['COST_INCOMPLETE', 'MARGIN_UNKNOWN', 'NET_AFTER_AD_UNKNOWN', 'FIRST_ORDER_CASH_UNKNOWN'],
    },
  });
  assert.deepEqual(
    g.gaps.map((x) => x.code),
    ['COST_INCOMPLETE', 'AD_ESTIMATED'],
    'duty 一个根因的连带项合并；只有缺成本、广告估算是未解决证据缺口',
  );
  assert.deepEqual(
    g.conclusions.map((x) => x.code).sort(),
    ['PATENT_IMAGE_RISK', 'QUOTE_B_GRADE'],
    'B 报价、外观 B 是已核实结论，不占证据缺口',
  );
  assert.equal(g.letter, 'D', '成本缺口1+B报价提醒1+外观B提醒1=3项→D');
  assert.equal(g.gapCount, 2);
  assert.equal(g.warningCount, 2);
  assert.deepEqual(g.gaps[0].absorbedCodes, ['MARGIN_UNKNOWN', 'NET_AFTER_AD_UNKNOWN', 'FIRST_ORDER_CASH_UNKNOWN']);
  assert.match(g.gaps[0].text, /同一原因.*不重复扣/);
});

test('AI 判无关后查到的在权专利只是审计记录，不生成风险缺口，也不靠它降级', () => {
  const g = gradeCandidate({
    ...base,
    patentKeywordLevel: 'medium',
    patentWeakHits: 0,
    patentRisk: {unrelatedBlocking: 3, unrelatedLookups: 3, unrelatedRows: [{no: 'US1', status: 'blocking'}]},
  });
  assert.equal(g.letter, 'A');
  assert.equal(g.gapCount, 0);
  assert.equal(
    g.gaps.some((x) => /UNRELATED_ACTIVE/.test(x.code)),
    false,
  );
  assert.equal(
    g.gaps.some((x) => x.code === 'PATENT_WEAK'),
    false,
  );
});

test('覆盖缺口写清是自己设的上限：9 条相关只核 3 件，剩下 6 件没轮到，不是接口失败', () => {
  const g = gradeCandidate({
    ...base,
    patentStatus: 'graded',
    patentKeywordLevel: 'medium',
    patentWeakHits: 6,
    patentWeakPending: 6,
    patentStrongPending: 0,
    patentRisk: {verified: 3, failures: 0},
  });
  const gap = g.gaps.find((x) => x.code === 'PATENT_WEAK');
  assert.ok(gap);
  assert.match(gap.text, /9 条相关命中.*核了 3 件/);
  assert.match(gap.text, /6 件.*自定.*上限/);
  assert.match(gap.text, /不是接口失败/);
  assert.equal(gap.coverageLimited, true);
});

test('查询失败和自定上限分开说：失败不能写成“不是接口失败”', () => {
  const g = gradeCandidate({
    ...base,
    patentStatus: 'graded',
    patentKeywordLevel: 'medium',
    patentWeakHits: 6,
    patentWeakPending: 6,
    patentRisk: {verified: 3, failures: 1},
  });
  const gap = g.gaps.find((x) => x.code === 'PATENT_WEAK');
  assert.match(gap.text, /查询失败 1 次.*接口失败.*不是自定上限/);
  assert.equal(gap.lookupFailed, true);
  assert.equal(gap.coverageLimited, undefined);
});

test('缺汇率的首单预算缺口不并进成本根因：只看 fx.rate，不能拿 fx.ok=true 当有汇率', () => {
  const g = gradeCandidate({
    ...base,
    patentKeywordLevel: 'low',
    firstOrder: {fx: {ok: true, rate: null}},
    gradingGaps: [
      {code: 'COST_INCOMPLETE', text: '成本算不全', stage: 'account'},
      {code: 'FIRST_ORDER_CASH_UNKNOWN', text: '没有汇率', stage: 'account'},
    ],
    account: {level: 'unknown', missingCodes: ['COST_INCOMPLETE', 'FIRST_ORDER_CASH_UNKNOWN']},
  });
  assert.ok(g.gaps.some((x) => x.code === 'COST_INCOMPLETE'));
  assert.ok(g.gaps.some((x) => x.code === 'FIRST_ORDER_CASH_UNKNOWN'));
  assert.equal(
    g.gaps.find((x) => x.code === 'COST_INCOMPLETE').absorbedCodes?.includes('FIRST_ORDER_CASH_UNKNOWN') ?? false,
    false,
  );
});

test('软缺口写入去重：多原因用短文案，同一原因码不重复计数', () => {
  const c = {gradingGaps: []};
  addSoftGap(c, {
    status: 'manual',
    stage: 'account',
    reason: '很长的一段合并原因',
    reasonCodes: ['COST_INCOMPLETE', 'MARGIN_UNKNOWN'],
  });
  addSoftGap(c, {status: 'manual', stage: 'account', reason: '重复', reasonCodes: ['MARGIN_UNKNOWN']});
  assert.deepEqual(
    c.gradingGaps.map((g) => g.code),
    ['COST_INCOMPLETE', 'MARGIN_UNKNOWN'],
  );
  addSoftGap(c, {status: 'manual', stage: 'patent'});
  assert.equal(c.gradingGaps.at(-1).code, 'PATENT_REVIEW_REQUIRED');
});

test('硬拒只留已核实失败：没报价/报价明显不可信/强相关在权；缺成本、缺库存不淘汰', () => {
  assert.deepEqual(hardRejectionReasons({...base, economicsStatus: 'pending', account: {level: 'unknown'}}), []);
  for (const code of ['QUOTE_MISSING', 'QUOTE_PLACEHOLDER', 'QUOTE_IMPLAUSIBLE', 'QUOTE_MISMATCH', 'QUOTE_GRADE_C']) {
    const reasons = hardRejectionReasons({
      ...base,
      economicsStatus: 'pending',
      account: {level: 'watch', missingCodes: [code]},
    });
    assert.ok(
      reasons.some((r) => /1688/.test(r)),
      `${code} 应硬拒：${reasons.join('；')}`,
    );
  }
  assert.deepEqual(
    hardRejectionReasons({
      ...base,
      economicsStatus: 'pending',
      account: {
        level: 'unknown',
        grossMarginPct: null,
        netAfterAd: null,
        missingCodes: ['COST_INCOMPLETE', 'MARGIN_UNKNOWN', 'STOCK_UNCONFIRMED'],
      },
    }),
    [],
    '缺成本/缺库存是证据缺口，不能硬拒',
  );
  assert.ok(
    hardRejectionReasons({
      ...base,
      economicsStatus: 'rejected',
      account: {level: 'bad', failureCodes: ['MARGIN_NONPOSITIVE']},
    }).length > 0,
  );
  assert.ok(hardRejectionReasons({...base, patentStatus: 'paused'}).some((r) => /强相关在权/.test(r)));
  assert.ok(
    hardRejectionReasons({...base, patentStatus: 'graded', patentConfirmedBlocking: true}).some((r) =>
      /强相关在权/.test(r),
    ),
    '已确认强相关在权要认持久化字段，不能只认可能被覆盖的 paused',
  );
});
