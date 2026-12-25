// knowledge-planning.test.mjs — 时间与钱的回归测试
//
// 被审查的硬要求：
//   1. **回款不许再按"14 天"一句话带过**：真实是送达后 7 天解冻（DD+7）+ 14 天结算 + 银行 1–5 天。
//      少压半个月现金，旺季前资金断链多半就断在这个误差上。
//   2. **具体入仓日期必须标年份**，且库里要能查出"最新实例是哪一年"——
//      过期日期当规则用，会直接算错排产。
//   3. **赶不上就是赶不上**：peakFeasibility 必须敢返回 'late'，不许永远给"还来得及"。
//   4. **缺参数不许按 0 天算**：周期缺任何一段，回本时间算不出来就报 missing。
//   5. **资金档位是建议线不是平台规则**：每条标 config，产出必须说明可被参数覆盖。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PLANNING_VERSION,
  CASH_CYCLE,
  CUTOFF_RULES,
  SEASON_PLANNING_LEAD,
  CUTOFF_INSTANCES,
  CAPITAL_TIERS,
  cashCycleDays,
  capitalTierFor,
  peakFeasibility,
  planningAudit,
  parsePeakMonths,
} from '../knowledge/planning-lead-times.mjs';

test('回款周期：三段链路都要写清，不许简化成"14 天"', () => {
  assert.ok(PLANNING_VERSION);
  assert.equal(CASH_CYCLE.reserveDaysAfterDelivery, 7, 'DD+7：送达后 7 天解冻');
  assert.equal(CASH_CYCLE.disbursementCycleDays, 14, '双周结算周期');
  assert.deepEqual([CASH_CYCLE.bankTransferDays.min, CASH_CYCLE.bankTransferDays.max], [1, 5]);
  assert.equal(CASH_CYCLE.practicalRangeFromDelivery.min, 7);
  assert.equal(CASH_CYCLE.practicalRangeFromDelivery.max, 19);
  assert.match(CASH_CYCLE.basis, /DD\+7|delivery/i, 'basis 要写清依据');
  // 储备可能更长这件事必须留警告
  assert.match(CASH_CYCLE.caveat, /更长|reserve|储备/, '必须提醒账户级储备可能拖更久');
});

test('回款周期：缺任何一段周期就报 missing，不许按 0 天算', () => {
  const none = cashCycleDays({});
  assert.equal(none.ok, false);
  assert.ok(none.missing.includes('productionDays'));
  assert.ok(none.missing.includes('transitDays'));
  assert.match(none.note, /不许按 0 天算/);

  const half = cashCycleDays({productionDays: 30, transitDays: 20});
  assert.equal(half.ok, true, '给了生产和头程就能算，其余走默认');
  assert.ok(half.typicalDays > 0);

  const full = cashCycleDays({productionDays: 30, transitDays: 20, inboundDays: 7, sellThroughDays: 30});
  assert.equal(full.sourcingDays, 57, '备货 = 生产 30 + 头程 20 + 入仓 7');
  assert.ok(full.worstDays > full.typicalDays, '最坏要大于常规');
  assert.match(full.note, /常规约|最坏约/);
});

test('入仓截止：只存"提前多少周"的规律，具体日期必须进 instances 且标年份', () => {
  assert.ok(Object.keys(CUTOFF_RULES).length >= 3);
  for (const [k, r] of Object.entries(CUTOFF_RULES)) {
    assert.ok(r.weeksBeforePeak.min > 0, `${k} 提前周数必须为正`);
    assert.ok(r.weeksBeforePeak.min <= r.weeksBeforePeak.max, `${k} 区间写反`);
    assert.ok(r.basis, `${k} 必须给依据`);
    assert.ok(r.caveat, `${k} 必须写坑`);
  }

  // 黑五网一：2026 实例反推约 5–6 周
  assert.equal(CUTOFF_RULES.blackFridayCyberMonday.weeksBeforePeak.min, 5);
  assert.ok(CUTOFF_RULES.blackFridayCyberMonday.weeksBeforePeak.max >= 5);

  // 实例全部带年份，且日期是 ISO 形态
  assert.ok(CUTOFF_INSTANCES.length >= 6);
  for (const x of CUTOFF_INSTANCES) {
    assert.ok(Number.isInteger(x.year) && x.year >= 2025, `实例必须标年份：${x.event}`);
    assert.ok(x.event && x.arriveBy, '实例要有事件名和截止');
  }
  const audit = planningAudit();
  assert.equal(audit.latestInstanceYear, 2026, '最新实例年份要能被查出来，报告据此提示复核');
});

test('季节提前期：区间不写反，且标了来源级别', () => {
  for (const [k, l] of Object.entries(SEASON_PLANNING_LEAD)) {
    assert.ok(l.label, `${k} 缺 label`);
    assert.ok(l.planMonthsAhead.min <= l.planMonthsAhead.max, `${k} 规划提前期写反`);
    assert.ok(l.orderMonthsAhead.min <= l.orderMonthsAhead.max, `${k} 下单提前期写反`);
    assert.ok(['official', 'documented', 'consensus', 'config'].includes(l.level), `${k} level 不合法`);
  }
  // Q4 是 4–6 个月，这是多方一致的口径
  assert.deepEqual(SEASON_PLANNING_LEAD.q4.planMonthsAhead, {min: 4, max: 6});
});

test('赶得上吗：圣诞现在做已经来不及，明年夏天还来得及', () => {
  const today = new Date('2026-11-27T00:00:00');

  // 圣诞（12 月）：今天 11-27，生产 30 + 头程 20 天，必然赶不上
  const xmas = peakFeasibility({peakMonth: 12, today, productionDays: 30, transitDays: 20});
  assert.equal(xmas.ok, true);
  assert.equal(xmas.status, 'late', '11 月底做圣诞必须判"来不及"');
  assert.ok(xmas.slackDays < 0);
  assert.match(xmas.note, /来不及/);

  // 情人节（2 月）：也来不及（生产+头程就吃掉 50 天）
  const vday = peakFeasibility({peakMonth: 2, today, productionDays: 30, transitDays: 20});
  assert.equal(vday.status, 'late');

  // 明年夏天（6 月）：来得及
  const summer = peakFeasibility({peakMonth: 6, today, productionDays: 30, transitDays: 20});
  assert.equal(summer.status, 'ok');
  assert.ok(summer.slackDays > 21);
  assert.match(summer.note, /来得及/);
});

test('赶得上吗：时间线四段要按顺序倒推，且能判"很紧"', () => {
  const today = new Date('2026-11-27T00:00:00');
  const r = peakFeasibility({peakMonth: 1, today, productionDays: 30, transitDays: 20, inboundDays: 7});
  assert.equal(r.ok, true);
  // 顺序：下单 < 发货 < 到仓 < 上架
  const d = (s) => new Date(s).getTime();
  assert.ok(d(r.timeline.mustOrder) < d(r.timeline.mustShip), '下单必须早于发货');
  assert.ok(d(r.timeline.mustShip) < d(r.timeline.mustArrive), '发货必须早于到仓');
  assert.ok(d(r.timeline.mustArrive) < d(r.timeline.targetOnShelf), '到仓必须早上架');

  // 找一天正好落在"很紧"窗口：余量 0–20 天
  // 1 月旺季，今天 11-27 → 目标上架 12-01（warmup 1 月）… 直接搜一个能得 tight 的输入
  let tight = null;
  for (let day = 0; day < 60 && !tight; day += 1) {
    const t = new Date(2026, 8, 1 + day); // 2026-09 起往后试
    const x = peakFeasibility({peakMonth: 1, today: t, productionDays: 10, transitDays: 10, inboundDays: 7});
    if (x.status === 'tight') tight = x;
  }
  assert.ok(tight, '应当能构造出"很紧"的状态');
  assert.match(tight.note, /很紧/);
});

test('赶得上吗：没有旺季月份就明确说判不了，不许瞎算', () => {
  assert.equal(peakFeasibility({}).ok, false);
  assert.match(peakFeasibility({}).note, /判不了/);
  assert.equal(peakFeasibility({peakMonth: 13}).ok, false, '月份越界要拒');
  assert.equal(peakFeasibility({peakMonth: 0}).ok, false);
  assert.equal(peakFeasibility({peakMonth: 6, today: 'not-a-date'}).ok, false, '非法日期要拒');
});

test('资金档位：区间不许重叠反转，预算落档要对，没预算就说没预算', () => {
  const audit = planningAudit();
  assert.deepEqual(audit.problems, [], `数据有问题：${audit.problems.join('；')}`);
  assert.ok(CAPITAL_TIERS.length >= 4);

  for (const t of CAPITAL_TIERS) {
    assert.ok(t.label && t.canDo.length && t.cannotDo !== undefined);
    assert.ok(['config', 'official', 'documented', 'consensus'].includes(t.level), `${t.id} 要标级别`);
  }

  assert.equal(capitalTierFor({budgetCny: 3000}).tier.id, 'trial');
  assert.equal(capitalTierFor({budgetCny: 20000}).tier.id, 'bronze');
  assert.equal(capitalTierFor({budgetCny: 60000}).tier.id, 'silver');
  assert.equal(capitalTierFor({budgetCny: 300000}).tier.id, 'gold');

  const noBudget = capitalTierFor({});
  assert.equal(noBudget.tier, null);
  assert.match(noBudget.note, /不判档位|没给预算/);

  // 必须说明这是建议线不是平台规则
  assert.match(capitalTierFor({budgetCny: 20000}).caveat, /不是平台规则/);
});

test('旺季月份解析：英文全称/缩写/中文/季度都要认，认不出必须返回空', () => {
  assert.deepEqual(parsePeakMonths('November, December'), [11, 12]);
  assert.deepEqual(parsePeakMonths('Nov & Dec'), [11, 12]);
  assert.deepEqual(parsePeakMonths('July'), [7]);
  assert.deepEqual(parsePeakMonths('11月-12月'), [11, 12]);
  assert.deepEqual(parsePeakMonths('11,12'), [11, 12]);
  assert.deepEqual(parsePeakMonths('Q4'), [10, 11, 12], '季度没有具体月份时才展开');
  assert.deepEqual(parsePeakMonths('Q4 · November'), [11], '有具体月份就别展开整季');

  // 认不出必须空，不许猜
  assert.deepEqual(parsePeakMonths(''), []);
  assert.deepEqual(parsePeakMonths(null), []);
  assert.deepEqual(parsePeakMonths('All year'), [], '全年款不该被解析成某个旺季月');
  assert.deepEqual(parsePeakMonths('mayonnaise'), [], '"may" 不许被当成五月');

  // 月份越界不许混进来
  assert.deepEqual(parsePeakMonths('13月'), []);
});
