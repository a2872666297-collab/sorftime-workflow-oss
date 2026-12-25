// platform-fees-weight.test.mjs — 平台费率入口的重量边界与头程估算。
// 变异报告留下的最大缺口：重量边界没断言、weightLb 换算没核对、头程的包装尺寸和货代报价没测。
import './_fx.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {FEE_PLATFORMS, estimateFreight, listFeePlatforms, platformFeeProfile} from '../economics/platform-fees.mjs';

test('平台清单是快照副本：别把调用方的修改写回共享常量', () => {
  assert.deepEqual(listFeePlatforms(), ['amazon', 'walmart', 'shopee', 'temu', 'tiktok']);
  const copy = listFeePlatforms();
  copy.pop();
  assert.equal(listFeePlatforms().length, FEE_PLATFORMS.length);
});

test('头程估算的重量边界：0 / 负 / 缺重量都算不出；weightLb 和 weightKg 换出来同一结果', () => {
  assert.equal(estimateFreight({}), null);
  assert.equal(estimateFreight({weightKg: 0}), null);
  assert.equal(estimateFreight({weightKg: -1}), null);
  assert.equal(estimateFreight({weightLb: 0}), null);
  assert.equal(estimateFreight({weightLb: -1}), null);

  const byKg = estimateFreight({weightKg: 2});
  assert.equal(byKg.value, 3.8194);
  assert.equal(byKg.channel, '海运普船');
  assert.equal(byKg.source, 'config');
  assert.deepEqual(byKg.range, {lowUsd: 2.0833, highUsd: 5.5556});

  const byLb = estimateFreight({weightLb: 2 * 2.2046226218});
  assert.equal(byLb.value, byKg.value);
  assert.deepEqual(byLb.chargeable, byKg.chargeable);

  const fallback = estimateFreight({weightLb: 0, weightKg: 2});
  assert.equal(fallback.value, byKg.value, 'weightLb=0 视为没给，要回落到 weightKg');
});

test('头程估算真的使用包装尺寸和货代报价：体积重泡货 + 报价优先', () => {
  const r = estimateFreight({weightKg: 1, dimsCm: [50, 40, 30], freightCnyPerKg: 10});
  assert.equal(r.chargeable.actualWeightKg, 1);
  assert.equal(r.chargeable.dimWeightKg, 10);
  assert.equal(r.chargeable.chargeableWeightKg, 10);
  assert.equal(r.chargeable.bulkyLight, true);
  assert.equal(r.value, 13.8889);
  assert.deepEqual(r.range, {lowUsd: 13.8889, highUsd: 13.8889});

  const noPrice = estimateFreight({weightKg: 1, freightChannel: '海运快船'});
  assert.equal(noPrice.value, null);
  assert.deepEqual(noPrice.missing, ['priceCnyPerKg']);
  assert.equal(noPrice.channel, '海运快船');

  const amazon = platformFeeProfile('amazon', {category: 'home_kitchen', weightKg: 2, date: '2026-09-01'});
  assert.equal(amazon.freight.value, 3.8194);
  assert.equal(amazon.freight.range.lowUsd, 2.0833);
  assert.equal(amazon.fulfillment.value, 7.71);
});
