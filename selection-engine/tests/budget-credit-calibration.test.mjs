// budget-credit-calibration.test.mjs — 预算线按「记账价 − 余额差校准差额」判 + 免费余额查询不占调用名额（离线，0 积分）
// 2026-12-26 积分口径审计 T5/T6a；复评 B2 后补防超支用例（余额不变/充值不得把已用额度清零）。
process.env.SORFTIME_TRACE_PERSIST = '0';
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv, fakeMcp} from './_offline.mjs';

offlineEnv();
const budget = await import('../platforms/core/budget.mjs');
const {
  startRun,
  setRunCreditBudget,
  setCreditBudgetCalibration,
  state,
  stats,
  guardedCall,
  BudgetExceeded,
  creditMeasuredForTool,
} = budget;
const {createCreditKeeper} = await import('../programs/blueocean/credit-keeper.mjs');

test('未校准（差额 0）：measured 到线即停，与旧口径一致', () => {
  startRun({label: 'calib-none', maxCalls: 100, platform: 'amazon', noCreditCap: true});
  setRunCreditBudget(1000);
  setCreditBudgetCalibration(0);
  state.creditUsedMeasured = 990;
  assert.ok(990 + creditMeasuredForTool('category_trend', {platform: 'amazon'}) > 1000);
  assert.throws(
    () => budget.checkGuards('category_trend'),
    (err) => err instanceof BudgetExceeded && /已用 990/.test(err.message),
  );
  setRunCreditBudget(null);
});

test('校准差额 500：measured 990 → 预算口径 490 不提前停；越过上限才停且文案用校准后的已用', () => {
  startRun({label: 'calib-500', maxCalls: 100, platform: 'amazon', noCreditCap: true});
  setRunCreditBudget(1000);
  setCreditBudgetCalibration(500);
  state.creditUsedMeasured = 990;
  budget.checkGuards('category_trend'); // 990-500=490; 490+25<=1000
  assert.equal(stats().stopReason, null);
  state.creditUsedMeasured = 1480; // 1480-500=980; 980+25>1000
  assert.throws(
    () => budget.checkGuards('category_trend'),
    (err) => err instanceof BudgetExceeded && /已用 980/.test(err.message) && /--resume-run/.test(err.message),
  );
  assert.equal(stats().stopReason, 'run_credit_budget');
  setRunCreditBudget(null);
});

test('setCreditBudgetCalibration 只认正有限值；startRun 清零', () => {
  setCreditBudgetCalibration(-5);
  assert.equal(state.creditBudgetCalibration, 0);
  setCreditBudgetCalibration(NaN);
  assert.equal(state.creditBudgetCalibration, 0);
  setCreditBudgetCalibration(123);
  assert.equal(state.creditBudgetCalibration, 123);
  startRun({label: 'calib-reset', maxCalls: 10, platform: 'amazon', noCreditCap: true});
  assert.equal(state.creditBudgetCalibration, 0);
});

test('复评 B2：credit-keeper 只在干净基线 + 余额确实下降时更新校准；余额不变/充值不更新', async () => {
  startRun({label: 'keeper-calib', maxCalls: 10, platform: 'amazon', noCreditCap: true});
  setCreditBudgetCalibration(0);
  let balance = 5000;
  let creditUsed = 0;
  let creditUsedMeasured = 0;
  const keeper = createCreditKeeper({
    guardedCall: async () => ({data: {credit_left: balance}}),
    stats: () => ({creditUsed, creditUsedMeasured}),
  });
  assert.equal(await keeper.refreshBalance(), true);
  assert.equal(state.creditBudgetCalibration, 0, '起跑基线（未消费）不做校准');
  creditUsed = 400;
  creditUsedMeasured = 500;
  balance = 4600; // 余额下降 400（真实扣费）
  assert.equal(await keeper.refreshBalanceIfSpent(), true);
  assert.equal(state.creditBudgetCalibration, 100, 'measured 500 − 实际 400 = 100');
  // 余额不变（查询延迟）：measured 继续涨，不得把已用额度清零
  creditUsed = 600;
  creditUsedMeasured = 700;
  assert.equal(await keeper.refreshBalanceIfSpent(), true);
  assert.equal(state.creditBudgetCalibration, 100, '余额没降 → 校准保持不变（保守）');
  // 中途充值：余额上升，不更新校准
  creditUsed = 700;
  creditUsedMeasured = 800;
  balance = 9000;
  assert.equal(await keeper.refreshBalanceIfSpent(), true);
  assert.equal(state.creditBudgetCalibration, 100, '余额上升 → 不更新校准');
  setRunCreditBudget(1000);
  state.creditUsedMeasured = 1100; // 1100-100=1000; 1000+150>1000
  assert.throws(
    () => budget.checkGuards('patent_request'),
    (err) => err instanceof BudgetExceeded && /已用 1000/.test(err.message),
  );
  setRunCreditBudget(null);
});

test('复评 B2 防超支：余额不变的一次刷新后仍按 measured 停在预算线（不会清零已用）', async () => {
  startRun({label: 'keeper-no-clear', maxCalls: 10, platform: 'amazon', noCreditCap: true});
  setRunCreditBudget(1000);
  setCreditBudgetCalibration(0);
  const keeper = createCreditKeeper({
    guardedCall: async () => ({data: {credit_left: 5000}}),
    stats: () => ({creditUsed: 950, creditUsedMeasured: 950}),
  });
  await keeper.refreshBalance(); // 首次刷新时已有消费：基线不干净，不校准
  assert.equal(state.creditBudgetCalibration, 0);
  state.creditUsedMeasured = 950; // 与 keeper 的 stats 同步：真实记账累计
  assert.throws(
    () => budget.checkGuards('patent_request'),
    (err) => err instanceof BudgetExceeded && /已用 950/.test(err.message),
    '查询延迟/充值场景不得把已用额度清零后放行 150 分调用',
  );
  setRunCreditBudget(null);
});

test('复评 B2：首次刷新时已有消费（基线不干净）不做校准', async () => {
  startRun({label: 'keeper-dirty-baseline', maxCalls: 10, platform: 'amazon', noCreditCap: true});
  setCreditBudgetCalibration(0);
  const keeper = createCreditKeeper({
    guardedCall: async () => ({data: {credit_left: 900}}),
    stats: () => ({creditUsed: 100, creditUsedMeasured: 300}),
  });
  await keeper.refreshBalance();
  assert.equal(state.creditBudgetCalibration, 0);
});

test('common_usage_query 免费查询不占 --max 调用名额，也不吃分段线', async () => {
  fakeMcp(() => ({data: {credit_left: 5000}}));
  startRun({label: 'free-query-cap', maxCalls: 1, platform: 'amazon', noCreditCap: true});
  await guardedCall('product_detail', {asin: 'B0TESTFREE1', amz_site: 'US'});
  assert.equal(stats().calls, 1, '计费调用用掉唯一名额');
  await guardedCall('common_usage_query', {});
  await guardedCall('common_usage_query', {});
  assert.equal(stats().calls, 1, '免费余额查询不增加 calls');
  await assert.rejects(
    () => guardedCall('product_detail', {asin: 'B0TESTFREE2', amz_site: 'US'}),
    (err) => err instanceof BudgetExceeded && /调用上限 1/.test(err.message),
  );
  await guardedCall('common_usage_query', {});
  assert.equal(stats().calls, 1, '到达调用上限后免费查询仍可对账');
});
