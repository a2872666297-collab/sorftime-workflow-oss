// tests/blueocean-stress.test.mjs — 阶段 3：三情景从基础成本重算（离线）
import test from 'node:test';
import {readBlueoceanSource, readBlueoceanModuleFamily} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {stressScenarios, STRESS_SCENARIO_SPECS} from '../economics/stress-test.mjs';

const candidate = () => ({
  price: 30,
  account: {
    grossProfit: 9,
    grossMarginPct: 30,
    netAfterAd: 4,
    adCostPerOrder: 5,
    goods: {usd: 5},
    returns: {usd: 1},
    referral: {usd: 3},
    totalCost: 21,
  },
});

test('基准情景和原账一致；三情景乘数可审计', () => {
  const rows = stressScenarios(candidate());
  assert.deepEqual(
    rows.map((x) => x.name),
    ['保守', '基准', '乐观'],
  );
  const base = rows[1];
  assert.equal(base.price, 30);
  assert.equal(base.grossProfit, 9);
  assert.equal(base.marginPct, 30);
  assert.equal(base.adCost, 5);
  assert.equal(base.netAfterAd, 4);
  assert.equal(base.breakEvenAcosPct, 30);
  assert.equal(STRESS_SCENARIO_SPECS.conservative.priceMult, 0.95);
  assert.equal(STRESS_SCENARIO_SPECS.conservative.goodsMult, 1.15);
  assert.equal(STRESS_SCENARIO_SPECS.conservative.adMult, 1.3);
  assert.equal(STRESS_SCENARIO_SPECS.conservative.returnsMult, 1.3);
});

test('改变售价、采购、广告、退货后从成本项重新求利润，不是只改最终毛利率', () => {
  const [, base, optimistic] = stressScenarios(candidate());
  const rows = stressScenarios(candidate());
  const conservative = rows[0];
  assert.equal(conservative.price, 28.5);
  assert.equal(conservative.goods, 5.75);
  assert.equal(conservative.returns, 1.3);
  assert.equal(conservative.referral, 2.85);
  assert.equal(conservative.grossProfit, 6.6);
  assert.equal(conservative.adCost, 6.5);
  assert.equal(conservative.netAfterAd, 0.1);
  assert.equal(conservative.marginPct, 23.16);
  assert.equal(conservative.breakEvenAcosPct, 23.16);
  assert.equal(optimistic.price, 31.5);
  assert.equal(optimistic.netAfterAd, 7.3);
  // 每一行都满足：毛利 = 售价 − 各项成本；扣广告后 = 毛利 − 每单广告
  for (const r of rows) {
    assert.ok(Math.abs(r.grossProfit - (r.price - r.goods - r.returns - r.referral - r.otherCost)) < 0.011);
    assert.equal(r.netAfterAd, Math.round((r.grossProfit - r.adCost) * 100) / 100);
    assert.ok(Math.abs(r.breakEvenAcosPct - (r.grossProfit / r.price) * 100) < 0.011);
  }
  assert.ok(base.marginPct > conservative.marginPct);
  assert.ok(optimistic.marginPct > base.marginPct);
});

test('缺成本输入时不伪造情景数字，返回 null', () => {
  const x = candidate();
  x.account.goods = {};
  assert.equal(stressScenarios(x), null);
});

test('决策卡展示三情景重算结果和保本 ACOS；三情景函数已接新实现', async () => {
  const src = await readFile(new URL('../programs/blueocean/personalize.mjs', import.meta.url), 'utf8');
  assert.match(src, /stressScenarios/);
  const report = await readBlueoceanModuleFamily('report.mjs');
  assert.match(report, /保本 ACOS/);
  assert.match(report, /s\.grossProfit|sc\.grossProfit/);
});

test('蓝海候选接入资金占用/回本算法，并保留测试目标月销的假设说明', async () => {
  const src = await readBlueoceanSource();
  assert.match(src, /capitalSnapshotFor/);
  assert.match(src, /capitalCycle\(/);
  assert.match(src, /p\.capital = capitalSnapshotFor\(p\)/);
  assert.match(src, /capital: c\.capital \?\? null/);
  assert.match(src, /planMonthlyUnitsBasis/);
});
