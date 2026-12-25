// sales-caliber.test.mjs — 月销口径与样式走势。
import test from 'node:test';
import assert from 'node:assert/strict';

import {detectTakeoff, monthOf, salesCaliber, styleTrend, volatility} from '../economics/sales-caliber.mjs';

const basketPoints = [
  {period: '2026-05', sales: 653},
  {period: '2026-06', sales: 900},
  {period: '2026-07', sales: 1800},
  {period: '2026-08', sales: 2639},
  {period: '2026-09', sales: 2200},
  {period: '2026-10', sales: 2400},
  {period: '2026-11', sales: 231},
];

test('本月至今不能当完整月：推荐值取近三个完整月均值', () => {
  const r = salesCaliber({points: basketPoints, asOf: '2026-11-26'});
  assert.equal(r.mtd.sales, 231);
  assert.equal(r.latestFullMonth.period, '2026-10');
  assert.equal(r.latestFullMonth.sales, 2400);
  assert.equal(r.avg3FullMonths.value, (2639 + 2200 + 2400) / 3);
  assert.equal(r.recommendedMonthlySales, r.avg3FullMonths.value);
  // 2026-12-10 更正：当月那个数不是"已卖数"，是按当前速度推的整月估计，warnings 的说法跟着改
  assert.ok(r.warnings.some((w) => /最近 30 天/.test(w)));
  assert.equal(r.mtd.label, '当月那格（最近 30 天，不是月内累计）');
});

test('趋势里没有本月：就没有 MTD，不硬编', () => {
  const r = salesCaliber({points: basketPoints.slice(0, 6), asOf: '2026-11-26'});
  assert.equal(r.mtd, null);
  assert.equal(r.latestFullMonth.period, '2026-10');
});

test('点数不足三个月：退回最近完整月并标明', () => {
  const r = salesCaliber({
    points: [
      {period: '2026-09', sales: 255},
      {period: '2026-10', sales: 268},
    ],
    asOf: '2026-11-26',
  });
  assert.equal(r.avg3FullMonths.value, (255 + 268) / 2);
  assert.match(r.caliberLabel, /近 2 个完整月均值/);
});

test('空数据返回 ok:false + missing', () => {
  const r = salesCaliber({points: []});
  assert.equal(r.ok, false);
  assert.ok(r.missing.includes('trendPoints'));
});

test('样式点火月份：同比前三个月均值 1.8 倍的第一月', () => {
  const months = [
    {period: '2026-05', sales: 653},
    {period: '2026-06', sales: 700},
    {period: '2026-07', sales: 1500},
    {period: '2026-08', sales: 2639},
  ];
  assert.equal(detectTakeoff(months), '2026-07');
});

test('多个同款逐月求和，并给最新完整月相对前三月均值的增速', () => {
  const r = styleTrend(
    [
      {
        id: 'A',
        points: [
          {period: '2026-08', sales: 100},
          {period: '2026-09', sales: 120},
          {period: '2026-10', sales: 150},
        ],
      },
      {
        id: 'B',
        points: [
          {period: '2026-09', sales: 80},
          {period: '2026-10', sales: 100},
        ],
      },
    ],
    {asOf: '2026-11-26'},
  );
  assert.deepEqual(
    r.months.map((m) => [m.period, m.sales]),
    [
      ['2026-08', 100],
      ['2026-09', 200],
      ['2026-10', 250],
    ],
  );
  assert.equal(r.latestFull.period, '2026-10');
  assert.equal(r.priorAvg, 150);
  assert.equal(r.growthPct, 66.667);
  assert.equal(r.contributors.length, 2);
});

test('monthOf 与波动率', () => {
  assert.equal(monthOf('2026-11-26'), '2026-11');
  assert.equal(monthOf('20261126'), '2026-11');
  const v = volatility([{sales: 100}, {sales: 100}, {sales: 100}]);
  assert.equal(v, 0);
});
