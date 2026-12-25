import assert from 'node:assert/strict';
import test from 'node:test';
import {categoryTrend, dailySnapshotTrend, trendLine} from '../programs/select/trends.mjs';

test('日销快照：14 天 100 → 118，报 +18%', () => {
  const t = dailySnapshotTrend([
    {date: '2026-11-01', sales: 100, kind: 'monthly'},
    {date: '2026-11-08', sales: 109, kind: 'monthly'},
    {date: '2026-11-15', sales: 118, kind: 'monthly'},
  ]);
  assert.equal(t.ok, true);
  assert.equal(t.pct, 18);
  assert.equal(t.latest, 118);
  assert.equal(t.prior, 100);
  assert.match(trendLine(t), /\+18%/);
});

test('日销快照：样本不足不硬算百分比', () => {
  const t = dailySnapshotTrend([
    {date: '2026-11-01', sales: 10, kind: 'monthly'},
    {date: '2026-11-15', sales: 20, kind: 'monthly'},
  ]);
  assert.equal(t.ok, false);
  assert.equal(t.pct, null);
  assert.match(t.note, /样本不足/);
  assert.match(trendLine(t), /判不了/);
});

test('日销快照：历史不足一个窗口就不算', () => {
  const t = dailySnapshotTrend([
    {date: '2026-11-10', sales: 100, kind: 'monthly'},
    {date: '2026-11-20', sales: 120, kind: 'monthly'},
  ]);
  assert.equal(t.ok, false);
  assert.match(t.note, /历史不足/);
});

test('日销快照：只认 monthly，周销不混进来', () => {
  const t = dailySnapshotTrend(
    [
      {date: '2026-11-01', sales: 100, kind: 'monthly'},
      {date: '2026-11-15', sales: 120, kind: 'monthly'},
      {date: '2026-11-10', sales: 999, kind: 'weekly'},
    ],
    {kind: 'monthly'},
  );
  assert.equal(t.pct, 20);
});

test('类目走势：3 个月均值 100 → 80 是在缩，不是退潮', () => {
  const points = [
    ['2026-05', 100],
    ['2026-06', 100],
    ['2026-07', 100],
    ['2026-08', 80],
    ['2026-09', 80],
    ['2026-10', 80],
  ].map(([period, value]) => ({period, value}));
  const t = categoryTrend(points);
  assert.equal(t.ok, true);
  assert.equal(t.pct, -20);
  assert.equal(t.warn, true);
  assert.equal(t.severe, false);
  assert.match(trendLine(t, {kind: 'market'}), /在缩/);
});

test('类目走势：腰斩级才判退潮', () => {
  const points = [
    ['2026-05', 100],
    ['2026-06', 100],
    ['2026-07', 100],
    ['2026-08', 60],
    ['2026-09', 60],
    ['2026-10', 60],
  ].map(([period, value]) => ({period, value}));
  const t = categoryTrend(points);
  assert.equal(t.severe, true);
  assert.match(trendLine(t, {kind: 'market'}), /判退潮/);
});

test('类目走势：点数不够就说判不了，不猜', () => {
  const t = categoryTrend([
    {period: '2026-09', value: 100},
    {period: '2026-10', value: 90},
  ]);
  assert.equal(t.ok, false);
  assert.match(t.note, /不足/);
});
