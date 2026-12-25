// tests/select-backfill.test.mjs — 补扫决策：不够就接着扫，够/到顶/到上限就停
//
// 以前是"出一个品就收工"，所以"要十个"永远只能给一个。
// 这条测试钉住新规矩：给了目标就凑够才停；没给目标保持原行为，不许把老用户的跑批拖长。
import test from 'node:test';
import assert from 'node:assert/strict';
import {scanDecision} from '../programs/select/flow.mjs';

test('要 10 个、只有 3 个 → 接着补扫', () => {
  const d = scanDecision({want: 10, deliverable: 3, scanned: 8, cap: 40});
  assert.equal(d.stop, false);
  assert.match(d.reason, /3\/10/);
});

test('凑够就停', () => {
  const d = scanDecision({want: 10, deliverable: 10, scanned: 20, cap: 40});
  assert.equal(d.stop, true);
  assert.match(d.reason, /凑够/);
});

test('扫到类目上限还没够 → 停，并说清差几个', () => {
  const d = scanDecision({want: 10, deliverable: 4, scanned: 40, cap: 40});
  assert.equal(d.stop, true);
  assert.match(d.reason, /还差 6 个/);
});

test('调用上限到了优先停（钱比目标大）', () => {
  const d = scanDecision({want: 10, deliverable: 0, scanned: 2, cap: 40, hitCeiling: true});
  assert.equal(d.stop, true);
  assert.match(d.reason, /调用上限/);
});

test('没给目标时保持原行为：出到品就停', () => {
  assert.equal(scanDecision({want: null, deliverable: 1}).stop, true);
  assert.equal(scanDecision({want: null, deliverable: 0}).stop, false);
});
