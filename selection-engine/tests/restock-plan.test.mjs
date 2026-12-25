// restock-plan.test.mjs — 备货计划：公司推文算例 + 洗衣篮实测 + 缺输入不编数。
import test from 'node:test';
import assert from 'node:assert/strict';

import {LOGISTICS_DAYS, planRestock, stockLines} from '../economics/restock-plan.mjs';

test('公司推文算例：捏捏乐下限 10,350 件 > 上限 10,000 件 → 按目标跑不通', () => {
  const r = planRestock({
    targetDailySales: 230,
    productionDays: 15, // 推文的"补货周期 30 天" = 生产 15 + 海运快船下限 15
    logistics: '海运快船',
    safetyDays: 15,
    unitLandedCost: 8,
    budget: 80000,
  });
  assert.equal(r.qtyFloor.low, 10350);
  assert.equal(r.qtyCeiling, 10000);
  assert.equal(r.feasible, false);
  assert.equal(r.recommend.side, 'infeasible');
  assert.equal(r.recommend.qty, 10000);
  assert.match(r.recommend.basis, /跑不通/);
});

test('洗衣篮：月销 255 → 日均 8.5，预算 1700 元只够 32 组、卖 4 天，远低于一个备货周期', () => {
  const r = planRestock({
    monthlySales: 255,
    unitLandedCost: 52.58,
    budget: 1700,
    logistics: '海运普船',
    productionDays: 0,
  });
  assert.equal(r.dailySales, 8.5);
  assert.equal(r.safety.stock, 85);
  assert.deepEqual(r.qtyFloor, {low: 298, high: 468});
  assert.equal(r.qtyCeiling, 32);
  assert.equal(r.feasible, false);
  assert.equal(r.qty, 32);
  assert.equal(r.capital.goods, 1683);
  assert.equal(r.daysOfCover, 4);
  assert.equal(r.safety.source, 'config', '安全天数没给时用默认值并标来源');
});

test('常规品往上限靠，流量型季节品往下限靠（已经在卖、要补货的品）', () => {
  const base = {targetDailySales: 2, unitLandedCost: 10, budget: 2000, onHand: 60};
  const yearRound = planRestock({...base, nature: 'year-round'});
  assert.equal(yearRound.feasible, true);
  assert.equal(yearRound.qty, 200);
  assert.equal(yearRound.recommend.side, 'upper');
  assert.equal(yearRound.firstBatch, false);

  const seasonalTraffic = planRestock({...base, nature: 'seasonal-traffic'});
  assert.equal(seasonalTraffic.qty, 70, '2 × 25 天 + 安全库存 20');
  assert.equal(seasonalTraffic.recommend.side, 'lower');

  const demandSeasonal = planRestock({...base, nature: 'seasonal-demand'});
  assert.equal(demandSeasonal.qty, 200);
});

test('首次下单往下限靠：链接还没卖过，日均是照对标估的，不能按"常规品往上限靠"把预算压满', () => {
  // 2026-12-02 真跑：弹力带预算 $1,400，程序建议首批 725 组压 $1,398——新手链接一件没卖过
  const first = planRestock({targetDailySales: 2, unitLandedCost: 10, budget: 2000, nature: 'year-round'});
  assert.equal(first.firstBatch, true, '没给库存和在途就是首批');
  assert.equal(first.recommend.side, 'lower');
  assert.equal(first.qty, 70, '够覆盖最短备货周期 + 安全库存即可');
  assert.match(first.recommend.basis, /首批往下限靠/);
  // 老卖家说"我就按上限备"也行，但得自己说
  assert.equal(
    planRestock({targetDailySales: 2, unitLandedCost: 10, budget: 2000, nature: 'year-round', firstBatch: false}).qty,
    200,
  );
  // 在途有货也不算首批
  assert.equal(
    planRestock({targetDailySales: 2, unitLandedCost: 10, budget: 2000, nature: 'year-round', inTransit: 100})
      .firstBatch,
    false,
  );
});

test('三情景的"每件挣多少"标签跟着数走：传了扣广告后就叫扣广告后，不混叫毛利', () => {
  const r = planRestock({
    targetDailySales: 2,
    unitLandedCost: 10,
    budget: 2000,
    grossProfitPerUnit: 14.82,
    profitBasis: '扣广告后',
    nature: 'year-round',
  });
  assert.equal(r.scenarios.profitBasis, '扣广告后');
  assert.equal(r.scenarios.rows[1].grossProfit, 1037, '基准：70 件 × 14.82');
  assert.equal(
    planRestock({targetDailySales: 2, unitLandedCost: 10, budget: 2000, grossProfitPerUnit: 14.82}).scenarios
      .profitBasis,
    '毛利',
  );
});

test('三情景是敏感性测算：保守卖一半、基准全卖、乐观封顶', () => {
  // 这是补货场景（按上限备了 200 件）；首批会往下限靠，另有一条测试盯着
  const r = planRestock({
    targetDailySales: 2,
    unitLandedCost: 10,
    budget: 2000,
    grossProfitPerUnit: 5,
    upfrontCost: 100,
    nature: 'year-round',
    firstBatch: false,
  });
  const by = Object.fromEntries(r.scenarios.rows.map((s) => [s.name, s]));
  assert.equal(by['保守'].sold, 90);
  assert.equal(by['保守'].leftover, 110);
  assert.equal(by['保守'].leftoverCostLocked, 1100);
  assert.equal(by['保守'].netAfterUpfront, 350);
  assert.equal(by['基准'].sold, 180);
  assert.equal(by['乐观'].sold, 200, '手里只有 200 件，卖再多也封顶');
  assert.match(r.scenarios.note, /不是预测/);
});

test('三条预警线：可售 <14 天预警、<7 天紧急', () => {
  const urgent = stockLines({onHand: 50, dailySales: 8.5});
  assert.equal(urgent.warn.qty, 119);
  assert.equal(urgent.urgent.qty, 60);
  assert.equal(urgent.status, 'urgent');
  assert.equal(stockLines({onHand: 100, dailySales: 8.5}).status, 'warn');
  assert.equal(stockLines({onHand: 200, dailySales: 8.5}).status, 'ok');
  assert.equal(stockLines({onHand: null, dailySales: 8.5}).status, 'unknown');
  assert.equal(stockLines({onHand: 10}).ok, false);
});

test('缺输入就缺输出：不编日均、不编预算', () => {
  const r = planRestock({});
  assert.equal(r.ok, false);
  for (const k of ['dailySales', 'unitLandedCost', 'budget', 'grossProfitPerUnit']) assert.ok(r.missing.includes(k), k);
  assert.equal(r.qty, null);
  assert.equal(r.scenarios, null);
  const noBudget = planRestock({monthlySales: 300, unitLandedCost: 10});
  assert.equal(noBudget.qtyCeiling, null);
  assert.equal(noBudget.qtyFloor.low, (300 / 30) * 25 + 100);
});

test('月销 0 是已知零需求：不列 dailySales 缺失，不按销量备货、不算预警线', () => {
  const r = planRestock({monthlySales: 0, unitLandedCost: 10, budget: 2000, grossProfitPerUnit: 5, onHand: 0});
  assert.equal(r.dailySales, 0);
  assert.equal(r.missing.includes('dailySales'), false);
  assert.equal(r.qty, 0);
  assert.match(r.recommend.basis, /已知零需求/);
  assert.equal(r.daysOfCover, null);
  assert.equal(r.reorderPoint, null);
  assert.equal(r.scenarios, null);
  assert.equal(r.lines.zeroDemand, true);
  assert.deepEqual(r.lines.missing, []);
  assert.match(r.warnings.join(' '), /已知零需求/);
});

test('物流方式只认四种，别的直接报错', () => {
  assert.equal(Object.keys(LOGISTICS_DAYS).length, 4);
  assert.throws(() => planRestock({logistics: '火箭'}), /只支持/);
});
