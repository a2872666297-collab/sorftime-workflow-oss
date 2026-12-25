// blueocean-contradictions.test.mjs — 2026-12-22 自相矛盾巡检（0 积分，只读）。
// 用昨天用户抓到的两类问题 + 旧派生文案做回归：下次落盘再出现，gate 直接拦住。
import test from 'node:test';
import assert from 'node:assert/strict';
import {findBlueoceanContradictions} from '../programs/blueocean/contradictions.mjs';
import {gradeCandidate} from '../programs/blueocean/grade.mjs';
import {createVerifyCandidate} from '../programs/blueocean/verify-candidate.mjs';
import {grantEntryGate, hasEntryGate} from '../programs/blueocean/qualification.mjs';

function goodPick(over = {}) {
  const p = {
    asin: 'B0CONTR001',
    title: 'Contradiction check fixture',
    commercialStatus: 'pass',
    economicsStatus: 'passed',
    account: {level: 'ok', netAfterAd: 7.66, quote: {priceBasis: 'own-offer', matchReason: '同款'}},
    patentStatus: 'cleared',
    workflowStatus: 'ready',
    adBill: {level: 'ok'},
    adEstimate: undefined,
    commercialBudget: {status: 'passed'},
    gradingGaps: [],
    ...over,
  };
  p.grade = gradeCandidate(p);
  p.qualification = {qualified: true, reasons: [], grade: p.grade.letter};
  p.queueReason = p.grade.label;
  return p;
}

const resultOf = (p) => ({
  picks: [p],
  queue: {batches: [{outcomes: [{asin: p.asin, status: 'passed', reason: p.grade.label}]}]},
});

test('好记录无自相矛盾：等级重算一致、qualification/queueReason/outcome 都对齐当前 grade', () => {
  assert.deepEqual(findBlueoceanContradictions(resultOf(goodPick())), []);
});

test('旧 bug：estimated=true 但 adCostPerOrderUsd=0 被巡检直接抓到', () => {
  const p = goodPick({
    adBill: {level: 'unknown'},
    adEstimate: {estimated: true, source: 'keyword', adCostPerOrderUsd: 0},
  });
  p.qualification.grade = p.grade.letter;
  p.queueReason = p.grade.label;
  const issues = findBlueoceanContradictions(resultOf(p));
  assert.ok(
    issues.some((x) => /estimated=true.*adCostPerOrderUsd=0.*不是有效正数/.test(x)),
    JSON.stringify(issues),
  );
});

test('标题命中卖家硬禁词却还在最终候选里：B097 同类回归直接被巡检查到', () => {
  const p = goodPick({
    title: 'VIVOSUN Heavy Duty 2-in-1 Trimming Tray for Herbals Collecting, Dry Sift Screen Set',
  });
  const issues = findBlueoceanContradictions(resultOf(p));
  assert.ok(
    issues.some((x) => /标题命中卖家硬禁词/.test(x)),
    JSON.stringify(issues),
  );
});

test('主词也估不出：account 里却留着 0 元广告 / netAfterAd，或 note 还写“按主词广告估算”，都被抓到', () => {
  const p = goodPick({
    adBill: {level: 'unknown', blendedCostPerAdOrder: null},
    adEstimate: {estimated: false, source: null, adCostPerOrderUsd: null, note: '广告账不完整，按主词广告估算继续'},
    account: {
      level: 'unknown',
      grossProfit: 13.94,
      adCostPerOrder: 0,
      netAfterAd: 13.94,
      quote: {priceBasis: 'own-offer', matchReason: '同款'},
      missingCodes: ['NET_AFTER_AD_UNKNOWN'],
    },
  });
  const issues = findBlueoceanContradictions(resultOf(p));
  assert.ok(
    issues.some((x) => /account\.adCostPerOrder=0/.test(x)),
    JSON.stringify(issues),
  );
  assert.ok(
    issues.some((x) => /account\.netAfterAd=13\.94/.test(x)),
    JSON.stringify(issues),
  );
  assert.ok(
    issues.some((x) => /note 仍写“按主词广告估算”/.test(x)),
    JSON.stringify(issues),
  );
});

test('旧派生文案：qualification.grade / queueReason / outcome.reason 写旧等级，逐条报出来', () => {
  const p = goodPick();
  p.qualification.grade = 'D';
  p.queueReason = 'D级候选（3 项证据缺口）';
  const j = resultOf(p);
  j.queue.batches[0].outcomes[0].reason = 'D级候选（3 项证据缺口）';
  const issues = findBlueoceanContradictions(j);
  assert.ok(
    issues.some((x) => /qualification\.grade=D/.test(x)),
    JSON.stringify(issues),
  );
  assert.ok(
    issues.some((x) => /queueReason=.*不一致/.test(x)),
    JSON.stringify(issues),
  );
  assert.ok(
    issues.some((x) => /outcome\.reason=.*不一致/.test(x)),
    JSON.stringify(issues),
  );
});

test('落盘等级和当前证据重算不一致：巡检直接抓到，不能靠旧 grade 蒙混', () => {
  const p = goodPick();
  p.grade.letter = 'D';
  const issues = findBlueoceanContradictions(resultOf(p));
  assert.ok(
    issues.some((x) => /落盘等级 D 与当前证据重算 A 不一致/.test(x)),
    JSON.stringify(issues),
  );
});

test('真实 verifyCandidate 的通过 reason 就是 grade.label，新生产的 queue 文案通过巡检', async () => {
  const p = {
    asin: 'B0CHAIN001',
    title: 'A plain good item',
    price: 30,
    commercialStatus: 'pass',
    economicsStatus: 'passed',
    workflowStatus: 'ready',
    account: {
      level: 'ok',
      grossProfit: 9,
      grossMarginPct: 30,
      netAfterAd: 7,
      quote: {priceBasis: 'similar-listing', matchReason: 'B 级参考报价'},
    },
    adBill: {level: 'ok'},
    patentStatus: 'cleared',
    commercialBudget: {status: 'passed'},
    gradingGaps: [],
  };
  grantEntryGate(p);
  const noop = () => {};
  const verify = createVerifyCandidate({
    RESUME_PLAN: new Map(),
    beginSpan: () => ({}),
    endSpan: noop,
    hasEntryGate,
    refreshBalanceIfSpent: async () => {},
    accountScreen: async () => ({status: 'pass', stage: 'account-pre'}),
    adsScreen: async () => ({status: 'pass'}),
    finalizeAccountAfterAds: () => ({status: 'pass'}),
    capitalSnapshotFor: () => null,
    budgetScreen: () => null,
    keywordPatentScreen: async () => ({status: 'pass'}),
    imagePatentScreen: async () => ({status: 'pass'}),
    gradeCandidate,
  });
  const r = await verify(p, {});
  assert.equal(r.status, 'passed');
  assert.equal(r.reason, p.grade.label, '生产 reason 必须直接用 grade.label，不能再自己拼旧模板');
  assert.equal(p.grade.letter, 'B', 'B级报价提醒 + 外观无缺口 → B');
  p.queueReason = r.reason;
  const out = {
    picks: [p],
    candidates: [structuredClone(p)],
    queue: {batches: [{outcomes: [{asin: p.asin, status: 'passed', reason: r.reason}]}]},
  };
  assert.deepEqual(findBlueoceanContradictions(out), [], '真实生产 reason 不能再被新闸门拦');
});

test('只在 candidates 副本里改坏等级/资格，或已淘汰还带等级，巡检也抓到', () => {
  const p = goodPick();
  const out = {
    picks: [p],
    candidates: [
      {
        ...structuredClone(p),
        grade: {...p.grade, letter: 'D'},
        qualification: {...p.qualification, grade: 'D'},
        queueReason: 'D级候选（旧模板）',
      },
    ],
    queue: {batches: [{outcomes: [{asin: p.asin, status: 'passed', reason: p.grade.label}]}]},
  };
  let issues = findBlueoceanContradictions(out);
  assert.ok(
    issues.some((x) => /B0CONTR001/.test(x)),
    '同 ASIN 的 candidate 副本必须一起查',
  );
  out.candidates[0] = {...p, queueStatus: 'rejected', decisionStatus: 'rejected'};
  issues = findBlueoceanContradictions(out);
  assert.ok(
    issues.some((x) => /已淘汰却还留着 A 级候选等级/.test(x)),
    JSON.stringify(issues),
  );
  assert.ok(
    issues.some((x) => /已淘汰却还留着 qualification\.qualified=true/.test(x)),
    JSON.stringify(issues),
  );
});
