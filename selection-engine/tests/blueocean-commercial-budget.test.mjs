// tests/blueocean-commercial-budget.test.mjs — 商业预算只在成本齐全后判，不把未知当超预算
// 全部离线：纯函数 + 源码接线，不发网络请求、不花积分。
import test from 'node:test';
import {readBlueoceanSource, readBlueoceanModuleFamily} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {commercialBudgetVerdict, landedUnitCost} from '../programs/blueocean/account.mjs';

test('商业预算足够或刚好够 → passed；口径是首单到岸成本 + 测试广告预算', () => {
  const justEnough = commercialBudgetVerdict({budgetCny: 5000, firstOrderCny: 3000, adTestBudgetCny: 2000});
  assert.equal(justEnough.status, 'passed');
  assert.equal(justEnough.pass, true);
  assert.equal(justEnough.cashRequiredCny, 5000);
  assert.equal(justEnough.headroomCny, 0);
  assert.deepEqual(justEnough.failureCodes, []);

  const room = commercialBudgetVerdict({budgetCny: 6000, firstOrderCny: 3000, adTestBudgetCny: 2000});
  assert.equal(room.status, 'passed');
  assert.equal(room.headroomCny, 1000);
});

test('确实超过商业预算 → rejected；没把广告测试预算漏到预算外', () => {
  const over = commercialBudgetVerdict({budgetCny: 5000, firstOrderCny: 3200, adTestBudgetCny: 2000});
  assert.equal(over.status, 'rejected');
  assert.equal(over.pass, false);
  assert.equal(over.cashRequiredCny, 5200);
  assert.deepEqual(over.failureCodes, ['COMMERCIAL_BUDGET_EXCEEDED']);
  assert.match(over.reasons.join('；'), /首单到岸成本.*3200.*广告预算.*2000.*5200.*5000/);
});

test('缺首单金额/广告预算/总预算 → pending，不是超预算也不是通过', () => {
  for (const [input, code] of [
    [{budgetCny: 5000, firstOrderCny: null, adTestBudgetCny: 2000}, 'FIRST_ORDER_CASH_UNKNOWN'],
    [{budgetCny: 5000, firstOrderCny: 3000, adTestBudgetCny: null}, 'AD_TEST_BUDGET_UNKNOWN'],
    [{budgetCny: null, firstOrderCny: 3000, adTestBudgetCny: 2000}, 'COMMERCIAL_BUDGET_UNKNOWN'],
  ]) {
    const v = commercialBudgetVerdict(input);
    assert.equal(v.status, 'pending');
    assert.equal(v.pass, false);
    assert.ok(v.missingCodes.includes(code));
    assert.deepEqual(v.failureCodes, []);
  }
});

test('广告预算可以显式为 0，不把 0 当缺数', () => {
  const v = commercialBudgetVerdict({budgetCny: 3000, firstOrderCny: 3000, adTestBudgetCny: 0});
  assert.equal(v.status, 'passed');
  assert.equal(v.cashRequiredCny, 3000);
});

test('首单占用只算到岸成本：货款 + 关税 + 头程，不把佣金/履约/退货算成首单现金', () => {
  const account = {
    goods: {usd: 5.83},
    duty: {usd: 1.58},
    freight: {usd: 3.11},
    referral: {usd: 4.88},
    fulfillment: {usd: 8.71},
    returns: {usd: 0.64},
    totalCost: 24.75,
  };
  assert.equal(landedUnitCost(account), 10.52);
  assert.equal(landedUnitCost({...account, duty: null}), null);
  assert.equal(landedUnitCost({...account, freight: {usd: null}}), null);
});

test('接线：预算在广告后最终算账之后才核，旧的广告前预算硬拦已删', async () => {
  const src = await readBlueoceanSource();
  const finalAccAt = src.indexOf('const finalAcc = finalizeAccountAfterAds(p)');
  const budgetAt = src.indexOf('const budget = budgetScreen(p)');
  assert.ok(finalAccAt > 0 && budgetAt > finalAccAt, '先等成本 + 广告账 + 扣广告后利润通过，再核商业预算');
  assert.match(src, /adTestBudgetCny:\s*PROFILE\?\.budget\?\.adCny/);
  assert.match(src, /firstOrderCny:\s*p\.firstOrder\?\.cashCny/);
  assert.match(src, /const landedCost = landedUnitCost\(r\.account\)/);
  assert.match(src, /const landedCost = landedUnitCost\(p\.account\)/);
  assert.match(src, /unitCost:\s*landedCost/);
  assert.doesNotMatch(src, /FIRST_ORDER_OVER_BUDGET/);
  assert.doesNotMatch(src, /FIRST_ORDER_BUDGET_UNVERIFIED/);
  const report = await readBlueoceanModuleFamily('report.mjs');
  assert.match(report, /商业预算核对/);
  assert.match(report, /首单到岸成本.*测试广告预算/);
});

test('接线：--capital-cap 与 --budget-cny 是同一笔商业预算；--margin-pct 是毛利硬门', async () => {
  const src = await readBlueoceanSource();
  assert.match(src, /hasArg\('budget-cny'\) && hasArg\('capital-cap'\)/);
  assert.match(src, /CAPITAL_CAP_CNY/);
  assert.match(src, /firstOrderCny:\s*hasArg\('budget-cny'\)/);
  assert.match(src, /hasArg\('margin-pct'\)/);
  assert.match(src, /numArg\(arg\('margin-pct'\), POLICY\.minMarginPct\)/);
});

test('报告硬门措辞：本轮专利核查通过，不写成专利清白', async () => {
  const report = await readFile(new URL('../programs/blueocean/run-report.mjs', import.meta.url), 'utf8');
  const main = (await readBlueoceanSource()) + report;
  assert.doesNotMatch(main, /专利清白/);
  assert.match(main, /本轮专利核查通过，不代表不存在任何专利风险/);
});
