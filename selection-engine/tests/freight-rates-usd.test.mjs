// freight-rates-usd.test.mjs — 本地模型审查变异幸存者后，核对实际输出补上的缺口测试。
// 覆盖单件美元 low/high/mid、整票 totalCny 的文件费、以及摊分后的美元区间。
import test from 'node:test';
import assert from 'node:assert/strict';
import {freightForShipment, freightPerUnit} from '../economics/freight-rates.mjs';

const near = (actual, expected, tol, label = '') =>
  assert.ok(
    typeof actual === 'number' && Math.abs(actual - expected) <= tol,
    `${label} 期望 ${expected}±${tol}，实际 ${actual}`,
  );

test('单件美元区间 low/high/mid 都要换算，不能只测 mid', () => {
  const f = freightPerUnit({chargeableWeightKg: 10, channel: '海运普船', cnyPerUsd: 7});
  assert.equal(f.ok, true);
  assert.deepEqual(f.perUnitCny, {low: 75, high: 200, mid: 137.5});
  near(f.perUnitUsd.low, 75 / 7, 0.00011, 'low');
  near(f.perUnitUsd.high, 200 / 7, 0.00011, 'high');
  near(f.perUnitUsd.mid, 137.5 / 7, 0.00011, 'mid');
  assert.equal(f.priceCnyPerKg.mid, 13.75);
});

test('整票总价和摊到的美元区间：文件费要加、数量要除、low/high/mid 都要对', () => {
  const s = freightForShipment({chargeableWeightKg: 10, quantity: 10, channel: '海运普船', cnyPerUsd: 7});
  assert.equal(s.ok, true);
  assert.deepEqual(s.totalCny, {low: 870, high: 2120, mid: 1495});
  assert.deepEqual(s.perUnitCny, {low: 87, high: 212, mid: 149.5});
  near(s.perUnitUsd.low, 87 / 7, 0.00011, 'perUnitUsd.low');
  near(s.perUnitUsd.high, 212 / 7, 0.00011, 'perUnitUsd.high');
  near(s.perUnitUsd.mid, 149.5 / 7, 0.00011, 'perUnitUsd.mid');
});
