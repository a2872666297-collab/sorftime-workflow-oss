// property-contracts.test.mjs — 用 fast-check 守住最容易被"看起来正常"的数据打穿的两条契约：
// 0 不是真实比率；计费重不能低于实重或体积重。固定 seed，失败可复现。
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {int, money, num, pct, rate} from '../platforms/core/schema.mjs';
import {chargeableWeight, dimWeightKgFromCm} from '../economics/chargeable-weight.mjs';

const SEED = 20261215;
const SENTINELS = new Set([null, undefined, '', -1, '-1', -9999, '-9999', -999, '-999', 'null', 'N/A', 'n/a', '--']);

test('数据契约属性：rate() 的 0 一律是未采到，其余值与 pct() 同值', () => {
  const input = fc.oneof(
    fc.constantFrom(null, undefined, '', '-1', '-9999', '-999', 'null', 'N/A', '--'),
    fc.integer({min: -10000, max: 10000}),
    fc.double({min: -10000, max: 10000, noNaN: true, noDefaultInfinity: true}),
    fc.string({maxLength: 20}),
  );
  fc.assert(
    fc.property(input, (v) => {
      const p = pct(v);
      const r = rate(v);
      if (p === null || p === 0) assert.equal(r, null);
      else assert.equal(r, p);
    }),
    {numRuns: 400, seed: SEED},
  );
});

test('数据契约属性：千分位字符串与整数可往返，小数取整永远不是负数', () => {
  fc.assert(
    fc.property(fc.integer({min: 0, max: 1_000_000}), (n) => {
      assert.equal(num(String(n)), n);
      assert.equal(num(n.toLocaleString('en-US')), n);
      assert.equal(int(n), n);
      assert.equal(pct(`${n}%`), n);
    }),
    {numRuns: 200, seed: SEED},
  );
  fc.assert(
    fc.property(fc.double({min: -1e9, max: 1e9, noNaN: true, noDefaultInfinity: true}), (v) => {
      if (SENTINELS.has(v)) return;
      const i = int(v);
      assert.equal(Number.isInteger(i), true);
      assert.equal(i >= 0, true);
    }),
    {numRuns: 300, seed: SEED + 1},
  );
});

test('数据契约属性：money() 金额最多两位小数，整数分可以往返', () => {
  fc.assert(
    fc.property(fc.integer({min: 0, max: 100_000_000}), (cents) => {
      const value = money(cents / 100);
      assert.equal(value, cents / 100);
      assert.equal(Math.round(value * 100), cents);
      assert.equal(money(value), value);
    }),
    {numRuns: 300, seed: SEED},
  );
});

test('数据契约属性：计费重 = max(实重, 体积重)，泡货标志和大小关系一致', () => {
  fc.assert(
    fc.property(
      fc.double({min: 0.01, max: 1000, noNaN: true, noDefaultInfinity: true}),
      fc.tuple(fc.integer({min: 1, max: 200}), fc.integer({min: 1, max: 200}), fc.integer({min: 1, max: 200})),
      (actual, [l, w, h]) => {
        const r = chargeableWeight({actualWeightKg: actual, dimsCm: [l, w, h]});
        const dimRaw = (l * w * h) / 6000;
        assert.ok(Math.abs(r.dimWeightKg - dimRaw) <= 0.0005001);
        assert.equal(r.chargeableWeightKg, Math.max(r.actualWeightKg, r.dimWeightKg));
        assert.equal(r.bulkyLight, dimRaw > actual);
        assert.equal(r.missing.length, 0);
        const actualOnly = chargeableWeight({actualWeightKg: actual});
        assert.equal(actualOnly.chargeableWeightKg, actualOnly.actualWeightKg);
        assert.equal(actualOnly.bulkyLight, false);
      },
    ),
    {numRuns: 300, seed: SEED},
  );
  assert.equal(dimWeightKgFromCm([10, 10, 10]), 1000 / 6000);
  assert.equal(dimWeightKgFromCm([10, 10, 10], 5000), 0.2);
});
