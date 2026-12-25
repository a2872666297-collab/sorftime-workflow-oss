// select-signals.test.mjs — 候选行 → 运营循环信号（纯映射）：
// 有就填、没有就 null，不猜、不补 0、不产生 NaN；退货率必须标明是**类目级**口径。
// 全离线：不读台账、不调接口、不碰 knowledge 的真实数字。
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv} from './_offline.mjs';

offlineEnv();
const {candidateSignals, ledgerSignals, SIGNAL_KEYS} = await import('../programs/select/signals.mjs');

const TODAY = '2026-11-30';
const row = (over = {}) => ({price: 20, salesMonthly: 500, star: 4.5, ageMonths: 4, returnRate: 3, ...over});

test('全空候选：十个键全部 null，不产生 NaN / 0 / 假值', () => {
  const s = candidateSignals({}, {today: TODAY});
  assert.deepEqual(Object.keys(s.values).sort(), [...SIGNAL_KEYS].sort(), '只认契约里的七信号 + 三个分层输入');
  for (const key of SIGNAL_KEYS) {
    assert.equal(s.values[key], null, `${key} 必须是 null（没数据不补 0）`);
    assert.equal(Number.isFinite(s.values[key]), false, `${key} 不许是数字`);
  }
  assert.deepEqual(s.missing.slice().sort(), [...SIGNAL_KEYS].sort());
  assert.deepEqual(s.caliber, {}, '没填值的信号不该有口径说明');
});

test('广告费占比：每单广告费 ÷ 售价 × 100，算术正确；没算账时退回品级判定里的同口径比例', () => {
  const deep = candidateSignals(row({econ: {adCostPerOrder: 5}}), {today: TODAY});
  assert.equal(deep.values.adSharePct, 25, '$5 ÷ $20 = 25%');
  assert.match(deep.caliber.adSharePct, /每单广告费 ÷ 售价/);

  const shallow = candidateSignals(row({adShare: 0.125}), {today: TODAY});
  assert.equal(shallow.values.adSharePct, 12.5, '品级判定里的 adShare(0.125) × 100');

  // 只有广告费、没有售价 → 算不出，不许拿别的数顶
  const noPrice = candidateSignals({econ: {adCostPerOrder: 5}}, {today: TODAY});
  assert.equal(noPrice.values.adSharePct, null);
});

test('退货率：原值进信号，caliber 写明"类目"（这是类目大盘，不是本品实测）', () => {
  const s = candidateSignals(row({returnRate: 7.5}), {today: TODAY});
  assert.equal(s.values.returnRatePct, 7.5);
  assert.equal(s.caliber.returnRatePct, '类目');
});

test('销量跌幅：优先日销快照的 pct，没有才退月序列 growthPct（负 = 跌）', () => {
  const snap = candidateSignals(row({salesTrend: {ok: true, pct: -12}, trend: {growthPct: 8}}), {today: TODAY});
  assert.equal(snap.values.salesDropPct, -12);
  assert.match(snap.caliber.salesDropPct, /日销快照/);

  const monthly = candidateSignals(row({salesTrend: {ok: false, pct: null}, trend: {growthPct: 8}}), {today: TODAY});
  assert.equal(monthly.values.salesDropPct, 8);
  assert.match(monthly.caliber.salesDropPct, /月序列/);

  const none = candidateSignals(row(), {today: TODAY});
  assert.equal(none.values.salesDropPct, null);
});

test('多久没出单：有月销按 0 天记（本月出过单），月销 0 才按台账首日算', () => {
  const zero = candidateSignals(row({salesMonthly: 0}), {today: TODAY, ledgerEntry: {firstDay: '2026-11-01'}});
  assert.equal(zero.values.daysWithoutSale, 29, '11-01 → 11-30 = 29 天');
  assert.match(zero.caliber.daysWithoutSale, /台账首日/);

  // 2026-11-30 改：有销量的品本月一定出过单，按 0 天记。
  // 以前写 null，结果"60 天无销量"这条清退线永远缺数据，把所有在卖的品都卡成观察。
  const sold = candidateSignals(row({salesMonthly: 100}), {today: TODAY, ledgerEntry: {firstDay: '2026-01-01'}});
  assert.equal(sold.values.daysWithoutSale, 0, '有销量按 0 天记，不是"未判"');
  assert.match(sold.caliber.daysWithoutSale, /有销量/);

  const noFirstDay = candidateSignals(row({salesMonthly: 0}), {today: TODAY, ledgerEntry: {}});
  assert.equal(noFirstDay.values.daysWithoutSale, null, '不知道首日就不猜');

  const noToday = candidateSignals(row({salesMonthly: 0}), {ledgerEntry: {firstDay: '2026-11-01'}});
  assert.equal(noToday.values.daysWithoutSale, null, '不传跑批日就不算');
});

test('合规：专利/图搜高风险或停止条件含"侵权" → true；复检已查未命中 → false；根本没查 → null', () => {
  assert.equal(candidateSignals({patent: {riskLevel: 'high'}}, {today: TODAY}).values.complianceFlag, true);
  assert.equal(candidateSignals({patentImage: {riskLevel: 'high'}}, {today: TODAY}).values.complianceFlag, true);
  assert.equal(
    candidateSignals({decision: {stop: ['专利检索有未过期命中，做之前必须人工核清侵权风险']}}, {today: TODAY}).values
      .complianceFlag,
    true,
  );
  assert.equal(candidateSignals({patent: {riskLevel: 'low'}}, {today: TODAY}).values.complianceFlag, false);
  assert.equal(candidateSignals({}, {today: TODAY}).values.complianceFlag, null, '没查过 ≠ 没问题');
});

test('合规：禁区类目（带电/儿童/食品等）算命中，宠物玩具不被儿童用品误伤', () => {
  const lamp = candidateSignals({market: 'Desk Lamps'}, {today: TODAY});
  assert.equal(lamp.values.complianceFlag, true);
  assert.match(lamp.caliber.complianceFlag, /禁区类目/);

  const pet = candidateSignals({market: 'Dog Chew Toys'}, {today: TODAY});
  assert.notEqual(pet.values.complianceFlag, true, 'Chew Toys 是宠物玩具，不该按儿童用品算禁区');

  // 类目名是普通品：没查专利 → null，不是 false
  assert.equal(candidateSignals({market: 'Desk Organizers'}, {today: TODAY}).values.complianceFlag, null);
});

test('分层输入：上架天数 = 月数 × 30（折算，不冒充实际在架天数）；月利润 = 单件毛利 × 月销', () => {
  const s = candidateSignals(row({ageMonths: 4, salesMonthly: 500, econ: {grossProfit: 3.5}}), {today: TODAY});
  assert.equal(s.values.daysListed, 120);
  assert.match(s.caliber.daysListed, /折算/);
  assert.equal(s.values.monthlyUnits, 500);
  assert.equal(s.values.monthlyProfitUsd, 1750);

  // 只有毛利没有月销：月利润算不出，不拿 0 当销量
  const noUnits = candidateSignals({price: 20, econ: {grossProfit: 3.5}}, {today: TODAY});
  assert.equal(noUnits.values.monthlyProfitUsd, null);

  // 缺上架月数：null
  assert.equal(candidateSignals({price: 20, salesMonthly: 10}, {today: TODAY}).values.daysListed, null);
});

test('库存周转天数：本模块不编，永远是 null（要等补货计划算）', () => {
  assert.equal(candidateSignals(row(), {today: TODAY}).values.inventoryTurnDays, null);
  assert.ok(candidateSignals(row(), {today: TODAY}).missing.includes('inventoryTurnDays'));
});

test('台账行 → 信号：只认台账里有的字段，走势由调用方现取', () => {
  const s = ledgerSignals(
    {id: 'B1', market: 'Desk Organizers', day: '2026-11-01'},
    {today: TODAY, firstDay: '2026-11-01', trend: {growthPct: -8}},
  );
  assert.equal(s.values.salesDropPct, -8);
  assert.equal(s.values.daysWithoutSale, null, '台账没有月销，不拿"没记录"当 0 销量');
  assert.equal(s.values.monthlyUnits, null);
  assert.equal(s.values.star, null);
  assert.equal(s.values.complianceFlag, null);

  // 台账行里有就填（为以后台账带这些字段留口）
  const rich = ledgerSignals(
    {id: 'B2', market: 'Desk Organizers', star: 4.6, price: 25, salesMonthly: 0, returnRate: 4},
    {today: TODAY, firstDay: '2026-11-01'},
  );
  assert.equal(rich.values.star, 4.6);
  assert.equal(rich.values.returnRatePct, 4);
  assert.equal(rich.values.daysWithoutSale, 29);
});
