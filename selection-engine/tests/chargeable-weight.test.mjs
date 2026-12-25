// 固定汇率快照（测试专用，见 _fx.mjs）：汇率必须联网之后，离线测试自己钉一份确定的数
import './_fx.mjs';
// chargeable-weight.test.mjs — 头程按计费重算，别拿实重忽悠泡货。
import test from 'node:test';
import assert from 'node:assert/strict';

import {CHARGEABLE_VERSION, chargeableWeight, dimWeightKgFromCm} from '../economics/chargeable-weight.mjs';
import {FREIGHT_CHANNELS, freightForShipment, freightPerUnit, transitDays} from '../economics/freight-rates.mjs';

const near = (actual, expected, tol = 0.005, label = '') =>
  assert.ok(
    typeof actual === 'number' && Math.abs(actual - expected) <= tol,
    `${label} 期望 ${expected}±${tol}，实际 ${actual}`,
  );

test('体积重 ÷6000：33.5×30×5cm = 0.8375kg', () => {
  near(dimWeightKgFromCm([33.5, 30, 5]), 0.8375, 0.0001);
  assert.equal(dimWeightKgFromCm([1, 2]), null);
  assert.equal(dimWeightKgFromCm([0, 2, 3]), null);
});

test('计费重取实重与体积重的大者，并标泡货', () => {
  const heavy = chargeableWeight({actualWeightKg: 3.2, dimsCm: [33.5, 30, 5]});
  near(heavy.chargeableWeightKg, 3.2);
  assert.equal(heavy.bulkyLight, false);

  const bulky = chargeableWeight({actualWeightKg: 0.6, dimsCm: [50, 40, 30]});
  near(bulky.dimWeightKg, 10, 0.001);
  near(bulky.chargeableWeightKg, 10, 0.001);
  assert.equal(bulky.bulkyLight, true);
  assert.match(bulky.basis, /泡货/);
});

test('缺尺寸只按实重并明确警告，不假装算过体积重', () => {
  const r = chargeableWeight({actualWeightKg: 1.2});
  near(r.chargeableWeightKg, 1.2);
  assert.ok(r.missing.includes('dimsCm'));
  assert.match(r.basis, /低报/);
});

test('缺实重只按体积重：missing 与依据要说清楚，不能写“实重 NaN 大于体积重”', () => {
  const r = chargeableWeight({dimsCm: [50, 40, 30]});
  assert.equal(r.actualWeightKg, null);
  assert.equal(r.chargeableWeightKg, 10);
  assert.deepEqual(r.missing, ['actualWeightKg']);
  assert.equal(r.bulkyLight, false);
  assert.equal(r.densityKgPerCbm, null);
  assert.match(r.basis, /缺实重/);
  assert.doesNotMatch(r.basis, /NaN/);
  const zero = chargeableWeight({actualWeightKg: 0, dimsCm: [50, 40, 30]});
  assert.equal(zero.actualWeightKg, null);
  assert.deepEqual(zero.missing, ['actualWeightKg']);
});

test('两样都缺就不硬算；cbm、密度、版本号和等重边界都有确定结果', () => {
  const empty = chargeableWeight();
  assert.equal(empty.chargeableWeightKg, null);
  assert.equal(empty.cbm, null);
  assert.equal(empty.bulkyLight, false);
  assert.deepEqual(empty.missing, ['actualWeightKg', 'dimsCm']);
  assert.match(empty.basis, /算不出/);

  const r = chargeableWeight({actualWeightKg: 1.016, dimsCm: [33.5, 30, 5]});
  assert.equal(r.cbm, 0.005);
  assert.equal(r.densityKgPerCbm, 202);
  assert.match(r.basis, /按实重/);
  assert.doesNotMatch(r.basis, /缺包装/);

  const equal = chargeableWeight({actualWeightKg: 10, dimsCm: [50, 40, 30]});
  assert.equal(equal.bulkyLight, false, '实重与体积重相等不算泡货');
  assert.match(equal.basis, /按实重/);
  assert.doesNotMatch(equal.basis, /缺包装/);

  const zeroDim = chargeableWeight({actualWeightKg: 1, dimsCm: [0, 2, 3]});
  assert.equal(zeroDim.dimWeightKg, null);
  assert.equal(zeroDim.cbm, null);
  assert.equal(zeroDim.densityKgPerCbm, null);
  assert.deepEqual(zeroDim.missing, ['dimsCm']);
  assert.equal(dimWeightKgFromCm([1, 2, 3, 4]), null, '多一维也算无效');
  assert.equal(CHARGEABLE_VERSION, '2026.11-1');
});

test('洗衣篮：计费重取实重 1.016kg（体积重 0.8375 更小）', () => {
  const cw = chargeableWeight({actualWeightKg: 1.016, dimsCm: [33.5, 30, 5]});
  near(cw.chargeableWeightKg, 1.016, 0.001, '实重 1.016 > 体积重 0.8375');
  assert.equal(cw.bulkyLight, false);
});

test('头程单价只有一张表：普船 7.5–20 元/kg、纺织品 +2，给中值和区间', () => {
  const cw = chargeableWeight({actualWeightKg: 1.016, dimsCm: [33.5, 30, 5]});
  const f = freightPerUnit({
    chargeableWeightKg: cw.chargeableWeightKg,
    channel: '海运普船',
    textile: true,
    cnyPerUsd: 7.2,
  });
  assert.equal(f.ok, true);
  near(f.perUnitCny.low, (7.5 + 2) * 1.016, 0.01);
  near(f.perUnitCny.high, (20 + 2) * 1.016, 0.01);
  near(f.perUnitCny.mid, ((9.5 + 22) / 2) * 1.016, 0.01);
  near(f.perUnitUsd.mid, f.perUnitCny.mid / 7.2, 0.001);
  assert.equal(f.status, 'approx', '公开报价整理的区间必须标未核实');
  assert.match(f.basis, /未核实/);
});

test('整票摊单件：取 max(运费, 最低收费) + 文件费，再除以件数', () => {
  // 10 件 × 1.016kg × 9.5 元 = 96.5 元 < 最低收费 350 元 → 按 350 算
  const small = freightForShipment({chargeableWeightKg: 1.016, quantity: 10, channel: '海运普船'});
  assert.equal(small.ok, true);
  near(small.perUnitCny.low, (350 + 120) / 10, 0.01);
  // 100 件 × 1.016kg × 22 元 = 2235.2 元 > 350 → 按实际算
  const big = freightForShipment({chargeableWeightKg: 1.016, quantity: 100, channel: '海运普船', textile: true});
  near(big.perUnitCny.high, (1.016 * 22 * 100 + 120) / 100, 0.01);
});

test('货代报价优先于参考价；快船没有参考价就如实说算不出', () => {
  const quoted = freightPerUnit({chargeableWeightKg: 2, channel: '海运普船', quoteCnyPerKg: 11});
  assert.equal(quoted.priceCnyPerKg.low, 11);
  assert.equal(quoted.priceCnyPerKg.high, 11);
  assert.equal(quoted.status, '待核');
  const fast = freightPerUnit({chargeableWeightKg: 2, channel: '海运快船'});
  assert.equal(fast.ok, false);
  assert.ok(fast.missing.includes('priceCnyPerKg'));
  const noQuote = freightPerUnit({chargeableWeightKg: 2, channel: '海运快船', quoteCnyPerKg: 13});
  assert.equal(noQuote.ok, true);
  near(noQuote.perUnitCny.mid, 26);
});

test('未知渠道直接报错；缺计费重/缺件数不猜；时效照公司推文', () => {
  assert.throws(() => freightPerUnit({chargeableWeightKg: 1, channel: '火箭'}), /未知头程渠道/);
  assert.equal(freightPerUnit({chargeableWeightKg: null}).ok, false);
  assert.equal(freightForShipment({chargeableWeightKg: 1, quantity: null}).ok, false);
  assert.deepEqual(FREIGHT_CHANNELS['海运快船'].days, [15, 23]);
  assert.deepEqual(FREIGHT_CHANNELS['海运普船'].days, [25, 45]);
  assert.deepEqual(FREIGHT_CHANNELS['空派专线'].days, [7, 15]);
  assert.deepEqual(FREIGHT_CHANNELS['商业快递'].days, [3, 7]);
  assert.deepEqual(transitDays('海运普船'), [25, 45]);
});
