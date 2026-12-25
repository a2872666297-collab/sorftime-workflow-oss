// tests/blueocean-qualification.test.mjs — 单一资格出口（离线，0 积分）
// 这里验证：最终“合格”只由证据字段算出，不信 verify 自报的 status；排序只能改顺序，不能添人、删人、造重复。
import test from 'node:test';
import {readBlueoceanSource, readBlueoceanVerifierSourceSync} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {
  grantEntryGate,
  transferEntryGate,
  hasEntryGate,
  qualificationOf,
  assertQualifiedCandidate,
  assertOnlyReordered,
} from '../programs/blueocean/qualification.mjs';
import {runBatches} from '../programs/blueocean/queue.mjs';

function qualifiedEvidence(extra = {}) {
  return {
    asin: 'B0QUAL0001',
    commercialStatus: 'pass',
    economicsStatus: 'passed',
    account: {level: 'ok'},
    patentStatus: 'cleared',
    workflowStatus: 'ready',
    adBill: {level: 'ok'},
    commercialBudget: {status: 'passed'},
    ...extra,
  };
}

function admittedCandidate(extra = {}) {
  const c = qualifiedEvidence(extra);
  grantEntryGate(c);
  return c;
}

test('最终合格只看完整证据和入口凭证；少一项、换一个自报状态都不算', () => {
  const ok = admittedCandidate();
  assert.equal(hasEntryGate(ok), true);
  assert.deepEqual(qualificationOf(ok).reasons, []);
  assert.equal(qualificationOf(ok).qualified, true);
  assert.doesNotThrow(() => assertQualifiedCandidate(admittedCandidate()));
  assert.throws(() => assertQualifiedCandidate(admittedCandidate({patentStatus: 'manual'})), /资格证据不完整/);
  assert.equal(qualificationOf(admittedCandidate({patentStatus: 'cleared_with_notes'})).qualified, true);
  assert.equal(qualificationOf(admittedCandidate({adBill: {level: 'watch'}})).qualified, true);

  const mutations = [
    ['commercialStatus', 'unknown'],
    ['economicsStatus', 'pending'],
    ['account', {level: 'watch'}],
    ['patentStatus', 'manual'],
    ['workflowStatus', 'ready_supply_pending'],
    ['adBill', {level: 'unknown'}],
    ['commercialBudget', {status: 'pending'}],
  ];
  for (const [key, value] of mutations) {
    const c = admittedCandidate({[key]: value});
    const q = qualificationOf(c);
    assert.equal(q.qualified, false, `${key}=${JSON.stringify(value)} 不能算合格`);
    assert.ok(q.reasons.length > 0);
  }

  const unpermitted = qualifiedEvidence();
  assert.equal(hasEntryGate(unpermitted), false);
  const noPermit = qualificationOf(unpermitted);
  assert.equal(noPermit.qualified, false);
  assert.ok(noPermit.reasons.some((r) => /入口|准入|凭证/.test(r)));

  const labelsOnly = {asin: 'B0LABEL0001', queueStatus: 'passed', decisionStatus: 'passed', flowStatus: 'completed'};
  grantEntryGate(labelsOnly);
  const labelVerdict = qualificationOf(labelsOnly);
  assert.equal(labelVerdict.qualified, false, '只有 passed 标签、没有证据字段不能算合格');
  assert.ok(labelVerdict.reasons.length >= 6);
});

test('runBatches 不信 verify 自称 passed：没有证据自动不通过，不转人工也不占合格名额', async () => {
  const liar = {asin: 'B0CLAIP0001'};
  grantEntryGate(liar);
  const real = admittedCandidate({asin: 'B0REAL0001'});
  const r = await runBatches({
    queue: [liar, real],
    want: 1,
    batchSize: 5,
    verify: async () => ({status: 'passed', stage: 'account', reason: '自称通过'}),
    state: {credits: () => 0, callsLeft: () => 100, budget: 100000},
  });
  assert.deepEqual(
    r.qualified.map((c) => c.asin),
    ['B0REAL0001'],
  );
  assert.deepEqual(
    r.rejected.map((c) => c.asin),
    ['B0CLAIP0001'],
  );
  assert.equal(liar.queueStatus, 'rejected');
  assert.equal(liar.decisionStatus, 'rejected');
  assert.ok(liar.reasonCodes.includes('QUALIFICATION_EVIDENCE_INCOMPLETE'));
  assert.equal(r.batches[0].outcomes[0].status, 'rejected');
  assert.equal(r.decisions.passed, 1);
  assert.equal(r.decisions.pending, 0);
});

test('入口凭证认对象身份：{...row} 不继承，必须显式移交到真正进流程的 pick', () => {
  const row = qualifiedEvidence({asin: 'B0ROW00001'});
  grantEntryGate(row);
  const pick = {...row};
  assert.equal(hasEntryGate(row), true);
  assert.equal(hasEntryGate(pick), false, '浅拷贝不应带走 WeakSet 凭证');
  assert.equal(qualificationOf(pick).qualified, false);
  assert.equal(transferEntryGate(row, pick), pick);
  assert.equal(hasEntryGate(pick), true);
  assert.equal(qualificationOf(pick).qualified, true);
  assert.throws(() => transferEntryGate({asin: 'B0NOGATE01'}, {asin: 'B0TARGET01'}), /没有凭证/);
});

test('最终排序只许重排：缺人、多数、重复都拒绝', () => {
  const a = {asin: 'A'};
  const b = {asin: 'B'};
  const c = {asin: 'C'};
  assert.doesNotThrow(() => assertOnlyReordered([a, b, c], [c, a, b]));
  assert.throws(() => assertOnlyReordered([a, b], [a]), /少了|不一致/);
  assert.throws(() => assertOnlyReordered([a, b], [a, b, c]), /多了|不一致/);
  assert.throws(() => assertOnlyReordered([a, b], [a, a]), /重复|不一致/);
});

test('主流程接线：入口凭证在第一次单品付费调用前发；verify 开头拦无凭证；最终名单逐个复核', async () => {
  const src = await readBlueoceanSource();
  const grantAt = src.indexOf('grantEntryGate(p)');
  const detailAt = src.indexOf("guardedCall('product_detail'");
  assert.ok(grantAt > 0, '主流程没有发入口凭证');
  assert.ok(detailAt > grantAt, '入口凭证必须在第一次单品付费调用之前发');
  assert.ok(src.indexOf('transferEntryGate(p, pick)') > detailAt, '新 pick 必须接收入口凭证');
  const verifyBody = readBlueoceanVerifierSourceSync();
  assert.ok(verifyBody.indexOf('hasEntryGate(p)') > 0, 'verifyCandidate 开头必须先查入口凭证');
  assert.match(src, /assertQualifiedCandidate\(/);
  assert.match(src, /assertOnlyReordered\(/);
});
