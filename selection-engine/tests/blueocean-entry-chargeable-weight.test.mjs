// blueocean-entry-chargeable-weight.test.mjs — 蓝海入口重量门按头程计费重（2026-12-22，离线，0 积分）
import test from 'node:test';
import assert from 'node:assert/strict';
import {ENTRY_WEIGHT_DIVISOR, entryWeightGate} from '../programs/blueocean/entry-weight-gate.mjs';
import {weightTrio} from '../programs/blueocean/report.mjs';
import {readBlueoceanSourceSync} from './_blueocean-source.mjs';

const near = (actual, expected, tol = 0.001) =>
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tol, `期望 ${expected}±${tol}，实际 ${actual}`);

test('入口计费重：实重 0.3kg 但 40×30×20cm 的体积重 4kg → 超重', () => {
  assert.equal(ENTRY_WEIGHT_DIVISOR, 6000);
  const r = entryWeightGate({weightKg: 0.3, dimsCm: [40, 30, 20], maxWeightKg: 1});
  assert.equal(r.status, 'over');
  near(r.dimWeightKg, 4);
  near(r.chargeableWeightKg, 4);
  assert.equal(r.bulkyLight, true);
  assert.ok(r.tags.includes('weightKg=0.3'));
  assert.ok(r.tags.includes('dimWeightKg=4'));
  assert.ok(r.tags.includes('chargeableWeightKg=4'));
});

test('真实候选尺寸：剪刀 0.29kg（体积重 0.1）通过，车座收纳 0.458kg（体积重 0.751）还是泡货但通过', () => {
  const scissors = entryWeightGate({weightKg: 0.29, dimsCm: [24.21, 9.19, 2.69], maxWeightKg: 1});
  assert.equal(scissors.status, 'pass');
  near(scissors.dimWeightKg, 0.1);
  near(scissors.chargeableWeightKg, 0.29);
  assert.equal(scissors.bulkyLight, false);
  const organizer = entryWeightGate({weightKg: 0.458, dimsCm: [28.91, 19, 8.2], maxWeightKg: 1});
  assert.equal(organizer.status, 'pass');
  near(organizer.dimWeightKg, 0.751);
  near(organizer.chargeableWeightKg, 0.751);
  assert.equal(organizer.bulkyLight, true);
});

test('边界：恰好 1kg 通过；实重本身超线仍按超重；尺寸不合法只给待核不给 pass', () => {
  assert.equal(entryWeightGate({weightKg: 0.2, dimsCm: [10, 10, 60], maxWeightKg: 1}).status, 'pass');
  assert.equal(entryWeightGate({weightKg: 1.2, dimsCm: [10, 10, 10], maxWeightKg: 1}).status, 'over');
  assert.equal(
    entryWeightGate({weightKg: 1.2, dimsCm: null, maxWeightKg: 1}).status,
    'over',
    '实重超线不能因缺尺寸变待核',
  );
  const missing = entryWeightGate({weightKg: 0.685, dimsCm: null, maxWeightKg: 1});
  assert.equal(missing.status, 'dims-unknown');
  assert.equal(missing.dimWeightKg, null);
  assert.equal(missing.chargeableWeightKg, null);
  assert.match(missing.reason, /缺包装尺寸/);
  assert.equal(entryWeightGate({weightKg: 0.3, dimsCm: [0, 2, 3], maxWeightKg: 1}).status, 'dims-unknown');
});

test('门自身缺实重不会 fail-open；舍入前刚超 1kg 的也不能因 round3 放过去', () => {
  const noWeight = entryWeightGate({weightKg: null, dimsCm: [10, 10, 10], maxWeightKg: 1});
  assert.equal(noWeight.status, 'weight-unknown');
  assert.equal(noWeight.chargeableWeightKg, null, '缺实重不能把体积重当计费重通过');
  assert.equal(entryWeightGate({weightKg: 0, dimsCm: [10, 10, 10], maxWeightKg: 1}).status, 'weight-unknown');
  const justOver = entryWeightGate({weightKg: 0.2, dimsCm: [20, 20.02, 14.99], maxWeightKg: 1});
  assert.equal(justOver.status, 'over', '真实体积重 1.00033kg 必须按 >1kg 判，不能先 round3 成 1.000 放行');
});

test('报告的三元组：三个数都写；缺数据和旧产物不硬造', () => {
  const line = weightTrio({
    weightKg: 0.29,
    dimWeightKg: 0.1,
    chargeableWeightKg: 0.29,
    dimsCm: [24.21, 9.19, 2.69],
  });
  assert.match(line, /实重 0\.29kg/);
  assert.match(line, /体积重 0\.1kg/);
  assert.match(line, /计费重 0\.29kg/);
  assert.match(line, /24\.21×9\.19×2\.69cm/);
  assert.match(weightTrio({weightKg: 0.685, dimWeightKg: null, chargeableWeightKg: null}), /体积重 缺/);
  assert.equal(weightTrio({}), null, '旧产物没有重量字段时不硬造一行');
});

test('接线：入口用 entryWeightGate，候选快照落盘三个数', () => {
  const src = readBlueoceanSourceSync();
  assert.match(src, /await applyEntryWeightGate\(/);
  assert.match(src, /entryWeightGate\(\{weightKg, dimsCm: earlyMerged\.dimsCm \?\? null, maxWeightKg\}\)/);
  assert.match(src, /recordEarlyPending\(p, m, 'weight', 'DIMS_UNKNOWN'/);
  assert.match(src, /chargeableWeightKg: c\.chargeableWeightKg \?\? null/);
});
