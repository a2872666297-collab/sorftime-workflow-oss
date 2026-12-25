// 逐关只报查到/还缺/硬伤，环节不发 ABCD；最终等级另外汇总（离线，0 积分）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildStageReviews, stageReviewLines, stageReviewRows} from '../programs/blueocean/stage-review.mjs';
import {gradeCandidate} from '../programs/blueocean/grade.mjs';
import {addSoftGap} from '../programs/blueocean/grade-gaps.mjs';

const graded = {
  asin: 'B0STAGE001',
  queueStatus: 'passed',
  grade: {
    letter: 'D',
    gaps: [
      {code: 'COST_INCOMPLETE', text: '成本算不全（缺关税）'},
      {code: 'AD_UNKNOWN', text: '广告账没有可用结论'},
      {code: 'PATENT_WEAK', text: '关键词专利有弱相关命中/未核实'},
      {code: 'PATENT_IMAGE_RISK', text: '外观在权命中经看图复核为 B/C 级风险'},
    ],
  },
  account: {
    level: 'unknown',
    quote: {grade: 'B', cny: 35},
    grossMarginPct: null,
    netAfterAd: null,
    reasons: ['成本缺项'],
  },
  commercialBudget: {status: 'pending'},
  adBill: {level: 'unknown', reasons: ['缺转化率']},
  patentHits: 6,
  patentRisk: {verified: 3, failures: 0, reason: '还有 3 条强相关命中没核'},
  patentImage: {
    hits: 20,
    blocking: 2,
    verified: 2,
    visionReview: [
      {no: 'USD1', verdict: 'B', confidence: 0.82},
      {no: 'USD2', verdict: 'C', confidence: 0.91},
    ],
  },
  patentDesignLevels: ['B', 'C'],
};

test('逐关记录：算账缺关税、广告缺数据、关键词剩未核、外观 B/C 都写“有缺口继续”', () => {
  const reviews = buildStageReviews(graded);
  assert.deepEqual(
    reviews.map((r) => r.stage),
    ['account', 'ads', 'keyword', 'image'],
  );
  assert.deepEqual(
    reviews.map((r) => r.result),
    ['gap', 'gap', 'gap', 'gap'],
  );
  assert.match(reviews[0].found.join('；'), /1688 B 级报价 ¥35\/件/);
  assert.match(reviews[0].found.join('；'), /毛利算不出/);
  assert.match(reviews[0].missing.join('；'), /缺关税/);
  assert.match(reviews[1].found.join('；'), /缺转化率/);
  assert.match(reviews[2].found.join('；'), /已核法律状态 3 件/);
  assert.match(reviews[3].found.join('；'), /看图复核 B\/C/);
  assert.ok(reviews.every((r) => r.hardFailure.length === 0));
  const badNumbers = stageReviewLines([
    {...graded, account: {...graded.account, grossMarginPct: Number.NaN, netAfterAd: Number.NaN}},
  ]).join('\n');
  assert.doesNotMatch(badNumbers, /NaN/);
});

test('逐关记录：全过就是通过；已确认硬伤写淘汰，后面没走的关标未执行', () => {
  const allPass = buildStageReviews({
    asin: 'B0PASS0001',
    queueStatus: 'passed',
    grade: {letter: 'A', gaps: []},
    account: {
      level: 'ok',
      quote: {grade: 'A', cny: 20},
      grossMarginPct: 25,
      netAfterAd: 4,
    },
    commercialBudget: {status: 'passed'},
    adBill: {level: 'ok', adWordSharePct: 10, blendedCostPerAdOrder: 3, tacosPct: 8},
    patentHits: 0,
    patentRisk: {verified: 0, failures: 0, reason: '0 命中'},
    patentImage: {level: 'low', hits: 0, blocking: 0, verified: 0},
  });
  assert.deepEqual(
    allPass.map((r) => r.result),
    ['passed', 'passed', 'passed', 'passed'],
  );

  const rejected = buildStageReviews({
    asin: 'B0DEAD0001',
    queueStatus: 'rejected',
    queueStage: 'account',
    queueReason: '1688 没有可用报价',
    economicsStatus: 'rejected',
    patentHits: null,
    account: {level: 'bad', failureCodes: ['QUOTE_MISSING'], reasons: ['1688 没找到同款报价']},
  });
  assert.equal(rejected[0].result, 'rejected');
  assert.match(rejected[0].hardFailure.join('；'), /1688 没有可用报价|QUOTE_MISSING/);
  assert.deepEqual(
    rejected.slice(1).map((r) => r.result),
    ['not_run', 'not_run', 'not_run'],
  );
});

test('入口禁忌直接淘汰：没进逐关复核，不能保留旧四关“通过”', () => {
  const reviews = buildStageReviews({
    asin: 'B0TABOO001',
    queueStatus: 'rejected',
    queueStage: 'taboo',
    queueReason: '卖家禁忌（烟具电子烟）：大麻修剪/筛粉器具',
    grade: {letter: 'C', gaps: []},
    account: {level: 'ok', grossMarginPct: 30, netAfterAd: 5},
    adBill: {level: 'ok'},
    patentRisk: {verified: 0, failures: 0, reason: '无相关'},
    patentImage: {level: 'low', hits: 0, blocking: 0, verified: 0},
  });
  assert.deepEqual(reviews, []);
});

test('广告账拒掉：不能把前面的算账也标成淘汰，初始 patentHits:null 也不能把关键词标成通过', () => {
  const reviews = buildStageReviews({
    queueStatus: 'rejected',
    queueStage: 'ads',
    queueReason: '广告账过不去',
    economicsStatus: 'rejected',
    account: {level: 'ok', grossMarginPct: 30},
    adBill: {level: 'bad', reasons: ['每单广告费高于售价']},
    patentHits: null,
  });
  const by = Object.fromEntries(reviews.map((r) => [r.stage, r]));
  assert.equal(by.account.result, 'passed');
  assert.equal(by.ads.result, 'rejected');
  assert.equal(by.keyword.result, 'not_run', '初始 null 不是“跑过关键词”');
  assert.equal(by.image.result, 'not_run');
});

test('缺口带 stage 元数据：外观 medium 的通用缺口归外观，不能错到关键词；售价缺口也不消失', () => {
  const c = {
    patentStatus: 'graded',
    patentHits: 0,
    patentKeywordCheckedAt: '2026-12-21T00:00:00.000Z',
    patentRisk: {verified: 0, failures: 0, reason: '关键词 0 命中'},
    patentImage: {level: 'medium', hits: 2, blocking: 0, verified: 0, reason: '图搜没有明确结论'},
    gradingGaps: [
      {code: 'PATENT_REVIEW_REQUIRED', stage: 'patent', text: '外观图搜命中，但还没完成看图复核'},
      {code: 'SALE_PRICE_UNKNOWN', stage: 'account', text: '没有有效售价'},
    ],
  };
  c.grade = gradeCandidate(c);
  const by = Object.fromEntries(buildStageReviews(c).map((r) => [r.stage, r]));
  assert.match(by.image.missing.join('；'), /外观图搜命中/);
  assert.doesNotMatch(by.keyword.missing.join('；'), /外观图搜命中/);
  assert.match(by.account.missing.join('；'), /没有有效售价/);
});

test('预算中断：阶段有部分数据但没查完，标“没查完”，不能标通过', () => {
  const candidate = {
    queueStatus: 'unchecked',
    queueStage: 'patent',
    adBill: {level: 'unknown', partial: true, reasons: ['查广告账时额度到线']},
    patentImage: {level: 'unknown', reason: '外观图搜时额度到线，没查完'},
  };
  const reviews = buildStageReviews(candidate);
  assert.equal(reviews.find((r) => r.stage === 'image').result, 'unchecked');
  assert.equal(reviews.find((r) => r.stage === 'ads').result, 'gap');
  assert.match(reviews.find((r) => r.stage === 'ads').missing.join('；'), /额度到线/);
  candidate.stageReviews = reviews;
  candidate.asin = 'B0BUDGET001';
  assert.match(stageReviewLines([candidate]).join('\n'), /外观专利：没查完（积分\/调用到线）/);
});

test('关键词和外观都回退到同一通用缺口码时，不能互相吞掉：两个关都要记缺口', () => {
  const c = {gradingGaps: []};
  addSoftGap(c, {
    status: 'manual',
    stage: 'keyword',
    reason: '关键词专利证据没闭合',
    reasonCodes: ['PATENT_REVIEW_REQUIRED'],
  });
  addSoftGap(c, {status: 'manual', stage: 'patent', reason: '外观看图复核没做完'});
  assert.equal(c.gradingGaps.length, 2);
  assert.deepEqual(
    c.gradingGaps.map((g) => [g.code, g.stage]),
    [
      ['PATENT_REVIEW_REQUIRED', 'keyword'],
      ['PATENT_REVIEW_REQUIRED', 'image'],
    ],
  );
  c.grade = gradeCandidate(c);
  const by = Object.fromEntries(buildStageReviews(c).map((r) => [r.stage, r]));
  assert.match(by.keyword.missing.join('；'), /关键词专利证据没闭合/);
  assert.match(by.image.missing.join('；'), /外观看图复核没做完/);
});

test('报告逐关卡片：一个候选四关都列出，最终 D 级单独显示，不给环节强贴 ABCD', () => {
  const text = stageReviewLines([graded]).join('\n');
  assert.match(text, /环节不单独发 ABCD，最后才汇总总等级/);
  assert.match(text, /B0STAGE001｜最终 D 级/);
  for (const name of ['算账与货源', '广告账', '关键词专利', '外观专利']) assert.match(text, new RegExp(name));
  assert.match(text, /算账与货源：有缺口，继续｜查到：1688 B 级报价 ¥35\/件.*还缺：成本算不全（缺关税）/);
  assert.match(text, /外观专利：有缺口，继续｜查到：.*看图复核 B\/C/);
  assert.equal(stageReviewRows([graded]).length, 4);
  const stale = {
    ...graded,
    stageReviews: [
      {stage: 'keyword', name: '关键词专利', result: 'rejected', found: [], missing: [], hardFailure: ['旧快照']},
    ],
  };
  assert.doesNotMatch(stageReviewLines([stale]).join('\n'), /关键词专利：确认硬伤，淘汰/);
  assert.ok(
    stageReviewRows([stale]).some((r) => r[2] === '关键词专利' && r[3] === '有缺口，继续'),
    '渲染始终按当前 grade 重算，不吃过期 stageReviews 快照',
  );
});

test('广告缺口归 ads 关后，account 关仍不能假报通过', () => {
  const candidate = {
    asin: 'B0ADNULL01',
    queueStatus: 'passed',
    economicsStatus: 'pending',
    account: {
      level: 'unknown',
      missingCodes: ['NET_AFTER_AD_UNKNOWN'],
      reasons: ['扣广告后利润算不出：缺证据，待核实'],
      grossProfit: 13.94,
      netAfterAd: null,
      adCostPerOrder: null,
    },
    adBill: {level: 'unknown'},
    adEstimate: {estimated: false, adCostPerOrderUsd: null},
    grade: {
      letter: 'C',
      gaps: [{code: 'AD_NOT_ESTIMABLE', text: '完整广告账缺数据，主词也估不出', stage: 'ads'}],
      warnings: [],
    },
  };
  const by = Object.fromEntries(buildStageReviews(candidate).map((r) => [r.stage, r]));
  assert.equal(by.account.result, 'gap');
  assert.match(by.account.missing.join('；'), /扣广告后利润算不出/);
  assert.equal(by.ads.result, 'gap');
  assert.match(by.ads.missing.join('；'), /主词也估不出/);
  const text = stageReviewLines([candidate]).join('\n');
  assert.doesNotMatch(text, /算账与货源：通过.*还缺：—/);
});
