// fuzz.test.mjs — 模糊测试的固定小跑：验证目标本身能跑、seed 可复现、当前实现不崩。
import test from 'node:test';
import assert from 'node:assert/strict';
import {FUZZ_CASES, runFuzz} from '../../scripts/evals/fuzz.mjs';

test('模糊测试三个目标固定 seed 小跑通过（不替代 npm run fuzz 的大 runs）', () => {
  const report = runFuzz({runs: 30, seed: 20261215});
  assert.equal(report.results.length, FUZZ_CASES.length);
  assert.ok(report.passed, JSON.stringify(report.results));
});
