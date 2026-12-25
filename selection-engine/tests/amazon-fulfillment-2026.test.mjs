// amazon-fulfillment-2026.test.mjs — 官方规则算 FBA 配送费。
//
// 断言值来自 2026 美国站公开价目表与体积重规则（见模块内 SOURCES），不是我们拍的：
//   洗衣篮：整包 1.016kg、包装 33.5×30×5cm → 体积重 2.24 磅 → 非旺季 6.13 / 旺季 6.51（含 3.5%）
//   官方样例：铁件实重 3.35 磅、尺寸 12.6×6.6×5.5 英寸 → 非旺季 7.13 / 旺季 7.67（表价，未含附加费）
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  amazonFulfillment2026,
  cmToInches,
  isPeakWindow,
  largeStandardFee,
  shippingWeight,
  sizeTier,
  smallStandardFee,
} from '../economics/amazon-fulfillment-2026.mjs';

const near = (actual, expected, tol = 0.005, label = '') =>
  assert.ok(
    typeof actual === 'number' && Math.abs(actual - expected) <= tol,
    `${label} 期望 ${expected}±${tol}，实际 ${actual}`,
  );

test('体积重：÷139、高度不足 2 英寸按 2 英寸', () => {
  const basket = shippingWeight({actualWeightLb: 2.24, dimsCm: [33.5, 30, 5]});
  near(basket.dimWeightLb, 2.242, 0.01, '33.5×30×5cm 体积重');
  near(basket.shippingWeightLb, 2.242, 0.01, '发货重量取大者');
  assert.match(basket.basis, /体积重/);

  const flat = shippingWeight({actualWeightLb: 1, dimsIn: [10, 10, 1]});
  near(flat.dimWeightLb, (10 * 10 * 2) / 139, 0.001, '高度 1 英寸按 2 英寸');
});

test('尺寸分段：小号标准 / 大号标准 / 其他', () => {
  assert.equal(sizeTier({dimsIn: [10, 8, 0.5], weightLb: 0.5}).tier, 'small-standard');
  assert.equal(sizeTier({dimsIn: [10, 8, 0.5], weightLb: 1.2}).tier, 'large-standard', '超过 1 磅就不是小号标准');
  assert.equal(sizeTier({dimsIn: [17, 13, 7], weightLb: 10}).tier, 'large-standard');
  assert.equal(sizeTier({dimsIn: [20, 13, 7], weightLb: 10}).tier, 'other');
  assert.equal(sizeTier({dimsIn: [17, 13, 7], weightLb: 25}).tier, 'other');
});

test('洗衣篮算例：体积重 2.24 磅 → 非旺季 6.13、旺季 6.51（含 3.5% 附加费）', () => {
  const base = {
    weightKg: 1.016,
    dimsCm: [33.5, 30, 5],
    salePrice: 23.96,
  };
  const off = amazonFulfillment2026({...base, window: 'non-peak', date: '2026-11-01'});
  assert.equal(off.tier, 'large-standard');
  near(off.shippingWeightLb, 2.242, 0.01);
  assert.equal(off.baseFeeUsd, 5.92, '2–2.25 磅档非旺季表价');
  near(off.feeUsd, 6.13, 0.005, '非旺季含附加费');

  const peak = amazonFulfillment2026({...base, window: 'peak', date: '2026-11-26'});
  assert.equal(peak.baseFeeUsd, 6.29, '2–2.25 磅档旺季表价');
  near(peak.feeUsd, 6.51, 0.005, '旺季含附加费');
});

test('官方样例：铁件 3.35 磅 → 表价 7.13 / 7.67，加附加费 7.38 / 7.94', () => {
  const off = amazonFulfillment2026({weightLb: 3.35, dimsIn: [12.6, 6.6, 5.5], window: 'non-peak', date: '2026-11-01'});
  assert.equal(off.baseFeeUsd, 7.13, '6.97 + 2×0.08');
  near(off.feeUsd, 7.38, 0.005);

  const peak = amazonFulfillment2026({weightLb: 3.35, dimsIn: [12.6, 6.6, 5.5], window: 'peak', date: '2026-11-26'});
  assert.equal(peak.baseFeeUsd, 7.67, '7.51 + 2×0.08');
  near(peak.feeUsd, 7.94, 0.005);
});

test('3–20 磅按超出 3 磅每 4 盎司加收，超过 20 磅返回 null', () => {
  assert.equal(largeStandardFee(3.0, 'non-peak'), 6.67, '3 磅整仍在档位表');
  assert.equal(largeStandardFee(3.01, 'non-peak'), 7.05, '超过 3 磅即起步价+1 档');
  assert.equal(largeStandardFee(3.25, 'non-peak'), 7.05);
  assert.equal(largeStandardFee(3.26, 'non-peak'), 7.13);
  assert.equal(largeStandardFee(20, 'non-peak'), 6.97 + 68 * 0.08);
  assert.equal(largeStandardFee(20.01, 'non-peak'), null);
});

test('小号标准：非旺季有价，旺季未录 → null + missing（不用非旺季价冒充）', () => {
  const off = amazonFulfillment2026({weightLb: 0.5, dimsIn: [6, 4, 0.5], window: 'non-peak', date: '2026-11-01'});
  assert.equal(off.tier, 'small-standard');
  assert.equal(off.baseFeeUsd, 3.54);
  near(off.feeUsd, 3.66, 0.005);

  const peak = amazonFulfillment2026({weightLb: 0.5, dimsIn: [6, 4, 0.5], window: 'peak', date: '2026-11-26'});
  assert.equal(peak.ok, false);
  assert.equal(peak.feeUsd, null);
  assert.ok(peak.missing.some((m) => /旺季价/.test(m)));
  assert.equal(smallStandardFee(0.5, 'peak'), null);
});

test('小号标准被体积重顶过 1 磅 → 改按大号标准，不套小号表', () => {
  const r = amazonFulfillment2026({weightLb: 0.5, dimsIn: [10, 8, 0.5], window: 'non-peak', date: '2026-11-01'});
  assert.equal(r.tier, 'large-standard');
  assert.ok(r.warnings.some((w) => /超过小号标准/.test(w)));
  assert.equal(r.baseFeeUsd, 5.04, '计费重 1.15 磅落在 1–1.25 磅档');
});

test('缺尺寸：不能定分段就 null，不猜；显式指定分段才算并标 partial', () => {
  const noDims = amazonFulfillment2026({weightLb: 2, salePrice: 20});
  assert.equal(noDims.ok, false);
  assert.equal(noDims.feeUsd, null);
  assert.ok(noDims.missing.includes('dimsIn'));

  const assumed = amazonFulfillment2026({weightLb: 2, tier: 'large-standard', window: 'non-peak', date: '2026-11-01'});
  assert.equal(assumed.ok, true);
  assert.equal(assumed.confidence, 'official-rule-partial');
  assert.ok(assumed.warnings.some((w) => /指定/.test(w)));
});

test('旺季窗口与附加费生效日按日期判断', () => {
  assert.equal(isPeakWindow('2026-10-14'), false);
  assert.equal(isPeakWindow('2026-10-15'), true);
  assert.equal(isPeakWindow('2027-01-14'), true);
  assert.equal(isPeakWindow('2027-01-15'), false);

  const beforeSurcharge = amazonFulfillment2026({
    weightLb: 2.24,
    tier: 'large-standard',
    window: 'non-peak',
    date: '2026-04-16',
  });
  assert.equal(beforeSurcharge.surchargeUsd, 0);
  assert.equal(beforeSurcharge.feeUsd, 5.92);
});

test('售价出 $10–$50 档要警告，不静默套用', () => {
  const r = amazonFulfillment2026({
    weightLb: 1,
    tier: 'large-standard',
    salePrice: 6.99,
    window: 'non-peak',
    date: '2026-11-01',
  });
  assert.ok(r.warnings.some((w) => /价目档/.test(w)));
});

test('cmToInches 只接受三个正数', () => {
  assert.equal(cmToInches([1, 2]), null);
  assert.equal(cmToInches([0, 2, 3]), null);
  near(cmToInches([2.54, 5.08, 7.62])[0], 1, 0.0001);
});
