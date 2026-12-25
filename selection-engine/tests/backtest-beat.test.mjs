// tests/backtest-beat.test.mjs — 第二个效标：跑赢同池中位数
//
// 为什么要有它：上一个回测拿"月销涨 ≥20%"当尺子，可池子自己只有 15% 能做到，
// 这把尺子天生极难达成——判据再好也显不出来。跑赢中位数的基准是 50%，才有区分力。
import test from 'node:test';
import assert from 'node:assert/strict';
import {computeBeatRate} from '../backtest/engine.mjs';

test('全部跑赢中位数 → 100%', () => {
  const r = computeBeatRate([{changePct: 5}, {changePct: 10}, {changePct: 20}], {baselinePct: 0});
  assert.equal(r.beat, 3);
  assert.equal(r.beatRate, 100);
});

test('一半跑赢 → 50%（等于没有区分力）', () => {
  const r = computeBeatRate([{changePct: -10}, {changePct: 10}], {baselinePct: 0});
  assert.equal(r.beatRate, 50);
});

test('没有对照组中位数 → 算不了，不瞎给数', () => {
  const r = computeBeatRate([{changePct: 1}], {baselinePct: null});
  assert.equal(r.beatRate, null);
  assert.match(r.note, /中位数/);
});

test('样本太小标不足', () => {
  const r = computeBeatRate([{changePct: 1}], {baselinePct: -20});
  assert.equal(r.insufficient, true);
});
