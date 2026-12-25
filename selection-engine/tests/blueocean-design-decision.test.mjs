// tests/blueocean-design-decision.test.mjs — 外观专利高风险判定（纯函数，离线）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {judgeHighRiskDesign} from '../programs/blueocean/design-decision.mjs';

const blocking = [{publicationNo: 'USD1'}, {publicationNo: 'USD2'}];
const confirmedAll = new Set(['USD1', 'USD2']);

test('全部 C 且都确认：证据完整、low_risk、workflow ready、pass', () => {
  const r = judgeHighRiskDesign({
    blocking,
    review: {USD1: 'C', USD2: 'C'},
    confirmed: confirmedAll,
    baseEvidence: 'partial',
    commercialStatus: 'pass',
  });
  assert.deepEqual(r.levels, ['C', 'C']);
  assert.equal(r.independentReview, true);
  assert.equal(r.evidenceFinal, 'complete');
  assert.equal(r.aiHigh, 'low_risk');
  assert.equal(r.workflow, 'ready');
  assert.equal(r.status, 'pass');
});

test('C 但没确认：不降级，转人工', () => {
  const r = judgeHighRiskDesign({
    blocking,
    review: {USD1: 'C', USD2: 'C'},
    confirmed: new Set(['USD1']),
    baseEvidence: 'partial',
    commercialStatus: 'pass',
  });
  assert.equal(r.independentReview, false);
  assert.equal(r.evidenceFinal, 'partial');
  assert.notEqual(r.aiHigh, 'low_risk');
  assert.equal(r.status, 'manual');
  assert.match(r.reason, /存疑\/错配/);
});

test('没有分级：转人工，理由写清楚', () => {
  const r = judgeHighRiskDesign({
    blocking,
    review: null,
    confirmed: null,
    baseEvidence: 'partial',
    commercialStatus: 'pass',
  });
  assert.equal(r.levels, null);
  assert.equal(r.status, 'manual');
  assert.match(r.reason, /还没做内部看图复核/);
});

test('A 级：暂停，理由沿用图搜给的', () => {
  const r = judgeHighRiskDesign({
    blocking,
    review: {USD1: 'A', USD2: 'C'},
    confirmed: new Set(),
    baseEvidence: 'partial',
    commercialStatus: 'pass',
    riskReason: '外观高度相似',
  });
  assert.equal(r.patentState, 'paused');
  assert.equal(r.status, 'paused');
  assert.equal(r.reason, '外观高度相似');
});

test('B 级：不暂停，转人工', () => {
  const r = judgeHighRiskDesign({
    blocking,
    review: {USD1: 'B', USD2: 'B'},
    confirmed: new Set(),
    baseEvidence: 'partial',
    commercialStatus: 'pass',
  });
  assert.equal(r.patentState, 'manual');
  assert.equal(r.status, 'manual');
});

test('全 C 确认但商业未通过：不判 pass', () => {
  const r = judgeHighRiskDesign({
    blocking,
    review: {USD1: 'C', USD2: 'C'},
    confirmed: confirmedAll,
    baseEvidence: 'partial',
    commercialStatus: 'unknown',
  });
  assert.equal(r.aiHigh, 'low_risk');
  assert.equal(r.status, 'manual');
});
