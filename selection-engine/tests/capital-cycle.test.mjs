// capital-cycle.test.mjs — 资金占用与回本周期的回归测试。
//
// 被审查的硬要求：
//   1. **首单占用只由三个显式入参决定**（到岸成本 × 首批件数 + 广告测试预算），
//      本模块不猜件数、不猜月销、不猜回款——缺就给 warnings 点名，绝不按 0 补。
//   2. **月净利 ≤ 0 时不存在回本周期**：必须返回 null + 警告，不许给 0 个月或负数个月。
//   3. **现金周期缺项按缺项算**：只加已知的天数，缺的标"未计"，且 `cashCycleComplete` 为 false。
//   4. **回款周期不许再默认 14 天**：不传就未计；要用知识库口径必须显式调 settlementDaysFromPolicy()。
//   5. **纯函数**：不联网、不读文件、不写文件；脏入参（null / 字符串 / 数组 / 哨兵 -1）不抛异常。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  capitalCycle,
  capitalLines,
  settlementDaysFromPolicy,
  transitDaysFromChannel,
} from '../economics/capital-cycle.mjs';
import {LOGISTICS_DAYS} from '../economics/restock-plan.mjs';
import {CASH_CYCLE} from '../knowledge/planning-lead-times.mjs';

test('全量输入：首单占用 = 到岸成本 × 件数 + 广告预算；回本按月净利算；现金周期四段相加', () => {
  const r = capitalCycle({
    unitCost: 20.57,
    firstOrderQty: 60,
    adTestBudget: 300,
    price: 39.99,
    netProfitPerUnit: 6.5,
    monthlyUnits: 200,
    productionDays: 30,
    transitDays: 20,
    stockDays: 10,
    settlementDays: 17,
  });

  assert.equal(r.ok, true);
  assert.equal(r.currency, 'USD');
  assert.equal(r.cashRequiredUsd, 1534.2, '20.57 × 60 = 1234.20，再加广告 300');
  assert.equal(r.components.goodsCostUsd, 1234.2);
  assert.equal(r.components.adTestBudgetUsd, 300);
  assert.equal(r.paybackMonths, 1.18, '1534.20 ÷ (6.5 × 200 = 1300)');
  assert.equal(r.cashCycleDays, 77, '生产 30 + 头程 20 + 仓内 10 + 回款 17');
  assert.equal(r.cashCycleComplete, true);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.unaccounted, []);
  assert.deepEqual(r.warnings, [], '输入齐全时不该有警告');
  assert.equal(r.basis.length >= 5, true);
  assert.ok(r.basis.some((s) => s.includes('首单占用 = 到岸成本 × 首批数量 + 广告测试预算')));
  assert.ok(r.basis.some((s) => s.includes('现金周期 = 生产 + 头程 + 仓内 + 回款')));

  const lines = capitalLines(r);
  assert.deepEqual(lines, [
    '首单占用：$1,534.20（货款 $1,234.20 + 广告测试 $300.00）',
    '回本周期：1.2 个月（月净利 $1,300.00）',
    '现金周期：77 天（生产 30 + 头程 20 + 仓内 10 + 回款 17）',
    '口径：首单占用 = 到岸成本 × 首批数量（两者必须同单位）+ 广告测试预算；回本周期 = 首单占用 ÷ 月净利；现金周期 = 生产 + 头程 + 仓内 + 回款（压钱时间，不是回本周期）',
  ]);
});

test('缺广告预算：只算货款并标"未计"，不把广告按 0 当"不打广告"', () => {
  const r = capitalCycle({unitCost: 10, firstOrderQty: 100});

  assert.equal(r.ok, true, '首单占用仍能算（货款部分）');
  assert.equal(r.cashRequiredUsd, 1000, '没有广告预算就只算货款');
  assert.equal(r.components.adTestBudgetUsd, null);
  assert.ok(r.unaccounted.includes('adTestBudget'));
  assert.ok(r.warnings.some((w) => w.includes('广告测试预算') && w.includes('未计')));
  assert.ok(r.basis.some((s) => s.includes('广告测试预算未计')));

  const lines = capitalLines(r);
  assert.match(lines[0], /^首单占用：\$1,000\.00（货款 \$1,000\.00；广告测试未计）$/);
  assert.ok(lines.some((l) => l.startsWith('未计：广告测试预算')));
});

test('缺回款周期：现金周期只加已知天数并标"未计"，不默认 14 天', () => {
  const r = capitalCycle({
    unitCost: 10,
    firstOrderQty: 100,
    adTestBudget: 50,
    price: 20,
    netProfitPerUnit: 4,
    monthlyUnits: 100,
    productionDays: 30,
    transitDays: 20,
    stockDays: 10,
  });

  assert.equal(r.cashCycleDays, 60, '30 + 20 + 10，回款未计');
  assert.equal(r.cashCycleComplete, false);
  assert.ok(r.unaccounted.includes('settlementDays'));
  assert.ok(!r.unaccounted.includes('productionDays'));
  assert.ok(r.warnings.some((w) => w.includes('回款') && w.includes('未计')));
  assert.ok(r.basis.some((s) => s.includes('回款周期未计')));

  const lines = capitalLines(r);
  assert.match(lines[2], /^现金周期：60 天（生产 30 \+ 头程 20 \+ 仓内 10；回款未计，实际只会更长）$/);
  assert.ok(
    lines.some((l) => l.includes('回款未计')),
    '展示行必须把"未计"写出来',
  );
});

test('月净利为负：回本周期返回 null + 警告，不给 0 个月假数', () => {
  const loss = capitalCycle({unitCost: 10, firstOrderQty: 100, netProfitPerUnit: -2, monthlyUnits: 100});
  assert.equal(loss.cashRequiredUsd, 1000, '亏钱也要先算得出首单占多少');
  assert.equal(loss.components.monthlyNetProfitUsd, -200);
  assert.equal(loss.paybackMonths, null);
  assert.equal(loss.ok, true, 'ok 只表示首单占用算出来了');
  assert.ok(loss.warnings.some((w) => w.includes('月净利') && w.includes('不存在回本周期')));
  assert.match(capitalLines(loss)[1], /^回本周期：算不出（月净利 -\$200\.00 ≤ 0，不存在回本周期）$/);

  const zeroSales = capitalCycle({unitCost: 10, firstOrderQty: 100, netProfitPerUnit: 5, monthlyUnits: 0});
  assert.equal(zeroSales.components.monthlyNetProfitUsd, 0);
  assert.equal(zeroSales.paybackMonths, null);
  assert.ok(zeroSales.warnings.some((w) => w.includes('月销预估为 0')));
});

test('首批件数为 0：没有首单可算，不许拿广告预算单独冒充"首单占用"', () => {
  const r = capitalCycle({unitCost: 10, firstOrderQty: 0, adTestBudget: 500});

  assert.equal(r.ok, false);
  assert.equal(r.cashRequiredUsd, null);
  assert.equal(r.components.firstOrderQty, 0);
  assert.equal(r.components.goodsCostUsd, 0);
  assert.equal(r.components.adTestBudgetUsd, 500, '广告预算照实记录，只是不进"首单占用"');
  assert.ok(r.missing.includes('firstOrderQty'));
  assert.ok(r.warnings.some((w) => w.includes('首批件数为 0')));
  assert.match(capitalLines(r)[0], /^首单占用：算不出（首批件数为 0，没有货要压）$/);
});

test('四舍五入边界：金额两位、月一位，千分位不丢', () => {
  // 3.333 × 3 = 9.999 → 10.00；加 0.001 仍是 10.00（不是 9.99）
  const cent = capitalCycle({unitCost: 3.333, firstOrderQty: 3, adTestBudget: 0.001});
  assert.equal(cent.components.goodsCostUsd, 10);
  assert.equal(cent.cashRequiredUsd, 10);
  assert.match(capitalLines(cent)[0], /^首单占用：\$10\.00（/);

  // 1234.56 × 10 = 12345.60：金额要带千分位，不能省成 12345
  const big = capitalCycle({unitCost: 1234.56, firstOrderQty: 10});
  assert.equal(big.cashRequiredUsd, 12345.6);
  assert.match(capitalLines(big)[0], /^首单占用：\$12,345\.60（/);

  // 2960 ÷ 1000 = 2.96 个月 → 展示按一位小数进到 3.0；1.18 个月 → 1.2
  const half = capitalCycle({
    unitCost: 2960,
    firstOrderQty: 1,
    netProfitPerUnit: 1000,
    monthlyUnits: 1,
    adTestBudget: 0,
  });
  assert.equal(half.paybackMonths, 2.96);
  assert.match(capitalLines(half)[1], /^回本周期：3\.0 个月（月净利 \$1,000\.00）$/);
});

test('缺必填输入：三个主结果全 null + 逐项点名，绝不按 0 补', () => {
  const r = capitalCycle();
  assert.equal(r.ok, false);
  assert.equal(r.cashRequiredUsd, null);
  assert.equal(r.paybackMonths, null);
  assert.equal(r.cashCycleDays, null);
  assert.equal(r.cashCycleComplete, false);
  for (const key of [
    'unitCost',
    'firstOrderQty',
    'netProfitPerUnit',
    'monthlyUnits',
    'productionDays',
    'transitDays',
    'stockDays',
    'settlementDays',
  ]) {
    assert.ok(r.missing.includes(key), `missing 要点名 ${key}`);
  }
  assert.deepEqual(r.components.unitCost, null);
  assert.deepEqual(r.components.monthlyNetProfitUsd, null);
  assert.ok(r.warnings.some((w) => w.includes('没给单件到岸成本')));
  assert.ok(r.warnings.some((w) => w.includes('没给首批件数')));
  for (const w of r.warnings) assert.notEqual(w.trim(), '', '警告不许是空串');

  const lines = capitalLines(r);
  assert.equal(lines.length, 5);
  assert.match(lines[0], /^首单占用：算不出/);
  assert.match(lines[1], /^回本周期：算不出/);
  assert.match(lines[2], /^现金周期：算不出/);
  assert.match(lines[3], /^未计：广告测试预算/);
  assert.match(lines[4], /^口径：/);
});

test('脏入参与哨兵值：不抛异常，-1/空串按"未采到"处理，负数天数未计', () => {
  for (const bad of [null, 'x', 42, []]) {
    const r = capitalCycle(bad);
    assert.equal(r.ok, false);
    assert.ok(Array.isArray(r.warnings));
  }

  const sentinel = capitalCycle({unitCost: -1, firstOrderQty: 'N/A', adTestBudget: 'abc', settlementDays: -3});
  assert.equal(sentinel.ok, false);
  assert.ok(sentinel.missing.includes('unitCost'), '-1 是哨兵，不是 -1 元成本');
  assert.ok(sentinel.missing.includes('firstOrderQty'));
  assert.ok(sentinel.unaccounted.includes('adTestBudget'));
  assert.ok(sentinel.unaccounted.includes('settlementDays'), '负数天数按未计处理');
  assert.ok(sentinel.warnings.some((w) => w.includes('哨兵') || w.includes('无效值')));
  assert.ok(sentinel.warnings.some((w) => w.includes('负数')));
});

test('件数给小数：四舍五入成整数并明说，不静默改数', () => {
  const r = capitalCycle({unitCost: 10, firstOrderQty: 10.6});
  assert.equal(r.components.firstOrderQty, 11);
  assert.equal(r.cashRequiredUsd, 110);
  assert.ok(r.warnings.some((w) => w.includes('不是整数') && w.includes('11 件')));
});

test('售价自检：单件净利高过售价要警告（口径或币种错位）', () => {
  const r = capitalCycle({unitCost: 10, firstOrderQty: 10, price: 40, netProfitPerUnit: 50, monthlyUnits: 10});
  assert.ok(r.warnings.some((w) => w.includes('高于售价')));
  assert.equal(r.paybackMonths, 0.2, '警告归警告，数照算（100 ÷ 500），让人看到矛盾');
});

test('到岸成本用 {value, source, basis} 传入时，来源要落到 basis（沿用 inputs.mjs 约定）', () => {
  const r = capitalCycle({
    unitCost: {value: 8.5, source: 'derived', basis: 'supply-join.estimateLandedCost'},
    firstOrderQty: 200,
  });
  assert.equal(r.components.unitCost, 8.5);
  assert.equal(r.cashRequiredUsd, 1700);
  assert.ok(r.basis.some((s) => s.includes('supply-join.estimateLandedCost')));
});

test('回款周期走知识库：典型 17 天、保守 26 天，不在这里另立一套', () => {
  const typical = settlementDaysFromPolicy();
  assert.equal(typical.value, 17, '7 天解冻 + 14 天结算的一半 + 银行 3 天');
  assert.equal(typical.conservative, false);
  assert.equal(typical.components.reserveDaysAfterDelivery, CASH_CYCLE.reserveDaysAfterDelivery);
  assert.equal(typical.components.disbursementCycleDays, CASH_CYCLE.disbursementCycleDays);
  assert.equal(typical.components.bankTransferDays.max, CASH_CYCLE.bankTransferDays.max);
  assert.match(typical.basis, /DD\+7|delivery/i);
  assert.ok(typical.caveat, '账户级储备可能更长：caveat 必须带出来');

  const conservative = settlementDaysFromPolicy({conservative: true});
  assert.equal(conservative.value, 26, '7 + 14 + 银行上限 5');

  const r = capitalCycle({
    unitCost: 10,
    firstOrderQty: 10,
    productionDays: 30,
    transitDays: transitDaysFromChannel('海运快船').value,
    stockDays: 10,
    settlementDays: typical.value,
  });
  assert.equal(r.cashCycleDays, 76, '30 + 19 + 10 + 17');
  assert.equal(r.cashCycleComplete, true);
  assert.ok(!r.unaccounted.includes('settlementDays'));
});

test('头程天数走 restock-plan 的 LOGISTICS_DAYS：取中值并照实给区间', () => {
  const sea = transitDaysFromChannel('海运快船');
  assert.equal(sea.ok, true);
  assert.equal(sea.value, 19, '15–23 天取中值');
  assert.deepEqual([sea.low, sea.high], [LOGISTICS_DAYS['海运快船'].low, LOGISTICS_DAYS['海运快船'].high]);
  assert.match(sea.basis, /中值.*不是实测/);

  assert.equal(transitDaysFromChannel('空派专线').value, 11);
  assert.equal(transitDaysFromChannel('商业快递').value, 5);

  const unknown = transitDaysFromChannel('火箭');
  assert.equal(unknown.ok, false);
  assert.equal(unknown.value, null, '不认识的物流方式不抛错，返回 null');
  assert.match(unknown.note, /只认/);
});

test('capitalLines 兜底：没结果也不抛异常、不印 0', () => {
  for (const bad of [null, undefined, {}, {ok: false}]) {
    const lines = capitalLines(bad);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /没有可展示的测算结果/);
  }
});
