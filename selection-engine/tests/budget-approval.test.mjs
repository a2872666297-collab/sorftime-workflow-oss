// budget-approval.test.mjs — 硬约束：预估超过 CREDIT_APPROVAL_LIMIT 的跑批必须先请示（2026-12-10 用户定调：线放到 3000）。
process.env.SORFTIME_TRACE_PERSIST = '0';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateCredits,
  startRun,
  stats,
  CREDIT_APPROVAL_LIMIT,
  CREDIT_PER_CALL_ESTIMATE,
} from '../platforms/core/budget.mjs';

const clear = () => delete process.env.SORFTIME_APPROVE_CREDITS;

test('预估：按 5 积分/次算，80 次=400，120 次=600', () => {
  assert.equal(CREDIT_PER_CALL_ESTIMATE, 5);
  assert.equal(estimateCredits(80), 400);
  assert.equal(estimateCredits(120), 600);
  assert.equal(estimateCredits(null), 0);
});

test('超过硬线且没有批准：直接拦住，并告诉怎么改', () => {
  clear();
  // 不传平台时按 5 积分/次算：估到恰好超过硬线的次数
  const overCalls = Math.floor(CREDIT_APPROVAL_LIMIT / CREDIT_PER_CALL_ESTIMATE) + 1;
  assert.throws(
    () => startRun({label: 'too-big', maxCalls: overCalls}),
    (err) =>
      err.name === 'CreditApprovalRequired' &&
      /必须先向用户请示/.test(err.message) &&
      /--approve-credits/.test(err.message),
  );
});

test('超过硬线但显式 --approve-credits（或环境变量）：放行，并记下预估', () => {
  clear();
  startRun({label: 'approved', maxCalls: 400, approveCredits: true});
  assert.equal(stats().maxCalls, 400);
  assert.equal(stats().creditEstimate, 2000);
  assert.equal(stats().creditApproved, true);

  process.env.SORFTIME_APPROVE_CREDITS = '1';
  startRun({label: 'approved-env', maxCalls: 400});
  assert.equal(stats().creditApproved, true);
  clear();
});

test('硬线以内：不加批准也能跑', () => {
  clear();
  startRun({label: 'small', maxCalls: 80});
  assert.equal(stats().creditEstimate, 400);
  assert.ok(stats().creditEstimate <= CREDIT_APPROVAL_LIMIT);
});

test('dry-run 不花额度：不拦', () => {
  clear();
  startRun({label: 'dry', maxCalls: 5000, dryRun: true});
  assert.equal(stats().dryRun, true);
});
