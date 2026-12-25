// conclusion-half-life.test.mjs — 结论半衰期实测（audit/conclusion-half-life.mjs）的离线回归测试（2026-11-30 建）
//
// 测什么：这是"数据有效期"的唯一算法出处。算错不会报错，只会让报告里的有效期悄悄错，
// 所以用**合成序列**把每个口径钉死，不读 47MB 的 demo_raw.jsonl：
//   越线发生在第几个月、一直不越线、-1 缺口、重复月份、样本不足、中位数取偏小、阈值边界。
//
// 口径约定（测试即文档）：
//   · 越线判据含等号（≥）：100 → 120 算越线，100 → 119.9 不算；浮点误差用 1e-9 容差吸收。
//   · 跨越月数按**日历月差**算，不是数组下标差；中间缺测的月份照样占一个月。
//   · 中位数偶数个取偏小的那个（保质期宁可算短）。
//   · 样本不足（可用 ASIN <10 或每序列有效月 <6）时返回 90 天 + basis='config'，不推精确值。
//
// 全程离线：只 import 本地模块，外加往系统临时目录写一个几行的小 jsonl，不发任何网络请求。
import test from 'node:test';
import assert from 'node:assert/strict';
import {rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

import {
  HALF_LIFE_CONSTANTS,
  computeHalfLife,
  loadProductTrendSeries,
  medianLower,
  mergeSeriesRecords,
  monthToIndex,
  normalizePoints,
  parseFlatSeries,
  roundDaysDown,
} from '../audit/conclusion-half-life.mjs';
import {tempDir} from './_tmpdir.mjs';

/** 数值数组 → 连续月份的序列（startMonth 用 yyyyMM）。 */
function series(values, startMonth = '202401') {
  const start = monthToIndex(startMonth);
  return values.map((value, i) => {
    const idx = start + i;
    const year = Math.floor(idx / 12);
    const mon = (idx % 12) + 1;
    return {month: `${year}${String(mon).padStart(2, '0')}`, value};
  });
}

/** 造 n 个 ASIN，每个都挂同一条序列。 */
function asins(n, values, metric = 'SalesVolume', startMonth = '202401') {
  const out = {};
  for (let i = 0; i < n; i += 1) {
    out[`B0TEST${String(i).padStart(4, '0')}`] = {[metric]: series(values, startMonth)};
  }
  return out;
}

/** 找某指标第一个 perAsin 明细行（单 ASIN 场景用）。 */
function onlyRow(result, metric = 'SalesVolume') {
  const rows = result.perAsin.filter((r) => r.metric === metric);
  assert.equal(rows.length, 1, `期望 1 行 ${metric} 明细，实际 ${rows.length} 行`);
  return rows[0];
}

// ───────────────────────── 月份 / 序列解析 ─────────────────────────

test('月份换算：跨年按序号算，非法月份返回 null', () => {
  assert.equal(monthToIndex('202401'), 2024 * 12 + 0);
  assert.equal(monthToIndex('202501') - monthToIndex('202411'), 2);
  assert.equal(monthToIndex('202511') - monthToIndex('202411'), 12);
  for (const bad of ['2024-11', '202413', '202400', 'abcdef', '', null, undefined, 202411]) {
    assert.equal(monthToIndex(bad), null, `${String(bad)} 应判非法月份`);
  }
});

test('平铺数组解析：-1 是缺测跳过（不当 0），非法键值丢掉，同月重复取最后', () => {
  const parsed = parseFlatSeries([
    '202401',
    100,
    '202402',
    -1,
    '202403',
    120,
    '202404',
    130,
    '202404',
    150, // 同月重复：后者覆盖
    '2024',
    5, // 非法月份
    '202406',
    null, // 非法数值
  ]);
  assert.deepEqual(parsed.points, [
    {month: '202401', value: 100},
    {month: '202403', value: 120},
    {month: '202404', value: 150},
  ]);
  assert.equal(parsed.negativeOne, 1);
  assert.equal(parsed.invalid, 2);

  // 尾巴上落半个键值对也算非法
  assert.equal(parseFlatSeries(['202401', 100, '202402']).invalid, 1);
  // 非数组不炸
  assert.deepEqual(parseFlatSeries(null), {points: [], negativeOne: 0, invalid: 0});
});

test('重复采集合并：后采覆盖先采，-1 不抹掉早先采到的真实值', () => {
  const {seriesById, stats} = mergeSeriesRecords([
    {asin: 'B0A', metric: 'SalesVolume', collectedAt: '2026-11-24T09:16:21Z', data: ['202401', 100, '202402', 110]},
    {
      asin: 'B0A',
      metric: 'SalesVolume',
      collectedAt: '2026-11-24T09:40:58Z',
      data: ['202401', 140, '202402', -1, '202403', 150],
    },
    {asin: 'B0A', metric: 'Price', collectedAt: '2026-11-24T09:40:58Z', data: ['202401', 19.9, '202402', 20.5]},
    {asin: 'B0A', metric: 'NotAMetric', collectedAt: '2026-11-24T09:40:58Z', data: ['202401', 1]},
    {asin: '', metric: 'SalesVolume', collectedAt: '2026-11-24T09:40:58Z', data: ['202401', 1]},
  ]);
  // 202401 被后采的 140 覆盖；202402 后采是 -1，但早先的 110 保留；202403 只有后采有
  assert.deepEqual(seriesById.B0A.SalesVolume, [
    {month: '202401', value: 140},
    {month: '202402', value: 110},
    {month: '202403', value: 150},
  ]);
  // 指标分开存，别混成一条
  assert.deepEqual(seriesById.B0A.Price, [
    {month: '202401', value: 19.9},
    {month: '202402', value: 20.5},
  ]);
  assert.equal(stats.records, 3, '只算合法记录（未知指标与空 ASIN 不计）');
  assert.equal(stats.duplicateRecords, 1, 'B0A/SalesVolume 采了两次 = 1 条重复');
  assert.equal(stats.negativeOneSkipped, 1);
  assert.equal(stats.skippedUnknownMetric, 1);
  assert.equal(stats.skippedNoAsin, 1);
  assert.equal(stats.asins, 1);
});

test('normalizePoints 再去一遍重：-1 过滤、同月取最后、按月排序', () => {
  assert.deepEqual(
    normalizePoints([
      {month: '202403', value: 30},
      {month: '202401', value: 10},
      {month: '202403', value: 33},
      {month: '202402', value: -1},
    ]).map((p) => [p.month, p.value]),
    [
      ['202401', 10],
      ['202403', 33],
    ],
  );
});

// ───────────────────────── 越线 / 缺口 / 不越线 ─────────────────────────

test('越线发生在第 2 个月：perAsin 给出基线月、首次越线月、跨越月数，能逐条复查', () => {
  const result = computeHalfLife({B0A: {SalesVolume: series([100, 100, 125, 120, 130, 140])}});
  const row = onlyRow(result);
  assert.equal(row.eligible, true);
  assert.equal(row.validMonths, 6);
  assert.equal(row.baselineMonth, '202401');
  assert.equal(row.firstCrossMonth, '202403', '125 比基线 100 高 25%，应在第 3 个自然月越线');
  assert.equal(row.crossMonths, 2);

  // 每个基线都有明细：baseline + firstCross + months 三个字段，逐条可复算
  assert.equal(row.baselines.length, row.validMonths - 1);
  for (const b of row.baselines) {
    assert.equal(typeof b.baseline, 'string');
    assert.ok('months' in b, '每个基线样本必须带跨越月数（未越线时为 null）');
    if (b.months !== null) {
      assert.equal(b.months, monthToIndex(b.firstCross) - monthToIndex(b.baseline));
    } else {
      assert.equal(b.firstCross, null);
    }
  }
});

test('一直不越线 → null，且按右删失计数、不进中位数', () => {
  const result = computeHalfLife({B0A: {SalesVolume: series([100, 102, 99, 101, 100, 103])}});
  const row = onlyRow(result);
  assert.equal(row.firstCrossMonth, null);
  assert.equal(row.crossMonths, null);
  const m = result.metrics.SalesVolume;
  assert.equal(m.crossingSamples, 0);
  assert.equal(m.censoredSamples, m.baselineSamples, '一个都没越线时全是删失样本');
  assert.equal(m.medianMonths, null);
  assert.equal(result.insufficient, true, '一个 ASIN 推不出天数');
  assert.equal(result.basis, 'config');
});

test('缺测月不切断序列：跨越月数按日历月差算，不是数组下标差', () => {
  // 202402 / 202403 没有数据，但 202401 → 202404 仍算 3 个月
  const points = series([100, 130, 128, 131, 129, 132]);
  points.splice(1, 2);
  const result = computeHalfLife({B0A: {SalesVolume: points}});
  const row = onlyRow(result);
  assert.equal(row.validMonths, 4, '缺测后只剩 4 个有效月，不够 6 个月门槛');
  assert.equal(row.eligible, false);
  assert.equal(row.baselineMonth, null, '不够门槛的序列不算基线，但明细还在（validMonths 可见）');
  assert.match(row.ineligibleReason, /4 < 门槛 6/);

  // 再补到 6 个有效月，确认跨越月数 = 3（日历月）而不是 1（下标）
  const longer = [
    {month: '202401', value: 100},
    {month: '202404', value: 130},
    {month: '202405', value: 128},
    {month: '202406', value: 131},
    {month: '202407', value: 129},
    {month: '202408', value: 132},
  ];
  const row2 = onlyRow(computeHalfLife({B0A: {SalesVolume: longer}}));
  assert.equal(row2.eligible, true);
  assert.equal(row2.firstCrossMonth, '202404');
  assert.equal(row2.crossMonths, 3);
});

// ───────────────────────── 样本门槛 ─────────────────────────

test('样本不足（可用 ASIN < 10）：保持 90 天，原因写清 ASIN 数与序列长度', () => {
  const result = computeHalfLife(asins(3, [100, 110, 130, 120, 140, 130, 150, 160]));
  assert.equal(result.insufficient, true);
  assert.equal(result.recommendedDays, HALF_LIFE_CONSTANTS.fallbackDays);
  assert.equal(result.basis, 'config');
  assert.equal(result.reason, '样本不足（ASIN 3 个 / 每序列 8 月），保持 90 天');
  assert.ok(result.insufficientDetails.some((x) => /只有 3 个 < 10/.test(x)));
  // 明细仍然照常给，不因为样本不足就丢掉可复查的证据
  assert.equal(result.perAsin.length, 3);
  assert.ok(result.perAsin.every((r) => r.eligible));
});

test('样本不足（每序列有效月 < 6）：同样保持 90 天，不推精确值', () => {
  const result = computeHalfLife(asins(12, [100, 110, 130, 120, 140]));
  assert.equal(result.insufficient, true);
  assert.equal(result.recommendedDays, 90);
  assert.equal(result.basis, 'config');
  assert.equal(result.reason, '样本不足（ASIN 12 个 / 每序列 5 月），保持 90 天');
  assert.equal(result.metrics.SalesVolume.eligibleAsins, 0);
  assert.equal(result.metrics.SalesVolume.status, 'insufficient-samples');
});

test('样本够 10 个 ASIN → basis=measured；全基线中位与首基线对照口径分别给出', () => {
  // 每条序列 100,100,100,100,125,...：
  //   首基线越线在第 4 个月；全基线分别在第 4/3/2/1 个月 → 中位数取偏小的 2 个月
  const result = computeHalfLife(asins(12, [100, 100, 100, 100, 125, 120, 130, 140]));
  assert.equal(result.insufficient, false);
  assert.equal(result.basis, 'measured');
  assert.equal(result.metrics.SalesVolume.eligibleAsins, 12);
  assert.equal(result.metrics.SalesVolume.medianMonths, 2);
  assert.equal(result.recommendedDays, 56); // 2 个月 ×30 = 60 → 向下取整到 7 的倍数 = 56
  // 对照口径（只用首个有效月当基线）：4 个月 → 119 天；两个口径都摆出来，别只信一个
  assert.equal(result.metrics.SalesVolume.crossCheck.medianMonths, 4);
  assert.equal(result.metrics.SalesVolume.crossCheck.medianDays, 119);
  assert.equal(result.metricsWithSamples.includes('SalesVolume'), true);
  assert.deepEqual(result.metricsWithoutSamples.sort(), ['Price', 'ReviewCount', 'Star']);
});

test('各指标取较小者：价格更紧就按价格算，并标出最紧指标', () => {
  const seriesById = {};
  for (const [asin, byMetric] of Object.entries(asins(12, [100, 100, 100, 100, 125, 120, 130, 140], 'SalesVolume'))) {
    seriesById[asin] = {...byMetric};
  }
  // 价格：100 → 106 就是 6%，首月越线；各基线里 1 个月与 6 个月各半 → 中位取偏小的 1 个月
  for (const [asin, byMetric] of Object.entries(asins(12, [100, 106, 107, 108, 109, 110, 111, 112], 'Price'))) {
    seriesById[asin] = {...(seriesById[asin] ?? {}), ...byMetric};
  }
  const result = computeHalfLife(seriesById);
  assert.equal(result.metrics.SalesVolume.medianDays, 56);
  assert.equal(result.metrics.Price.medianDays, 28);
  assert.equal(result.recommendedDays, 28, '两个指标都够样本时取较小的那个');
  assert.equal(result.tightestMetric, 'Price');
  assert.deepEqual(result.metricsWithSamples.sort(), ['Price', 'SalesVolume']);
});

test('敏感性：minBaselineValue 会把小基数基线剔掉（只做稳健性检查，不改主口径）', () => {
  const tiny = {B0A: {SalesVolume: series([10, 20, 20, 20, 20, 20])}};
  const base = computeHalfLife(tiny);
  assert.equal(base.metrics.SalesVolume.baselineSamples, 5);
  assert.equal(base.metrics.SalesVolume.crossingSamples, 1);
  assert.equal(base.metrics.SalesVolume.medianMonths, 1);

  const strict = computeHalfLife(tiny, {minBaselineValue: 100});
  assert.equal(strict.metrics.SalesVolume.baselineSamples, 0, '基线都 <100 件时应一个样本都不剩');
  assert.equal(strict.metrics.SalesVolume.medianMonths, null);
});

// ───────────────────────── 阈值边界 / 中位数 / 取整 ─────────────────────────

test('阈值边界：正好 20% 算越线（含等号），19% 不算；浮点误差不许吃掉边界', () => {
  const exact = onlyRow(computeHalfLife({B0A: {SalesVolume: series([100, 100, 100, 100, 100, 120])}}));
  assert.equal(exact.crossMonths, 5, '120 比 100 正好高 20%，必须算越线');
  // 参照：JS 里 120/100-1 = 0.19999999999999996，直接 >= 0.2 会漏判——这条就是防这个
  assert.ok(120 / 100 - 1 < 0.2);

  const below = onlyRow(computeHalfLife({B0A: {SalesVolume: series([100, 100, 100, 100, 100, 119])}}));
  assert.equal(below.crossMonths, null, '119 只高 19%，不算越线');

  // 价格阈值 5%：正好 105 也算
  const price = onlyRow(computeHalfLife({B0A: {Price: series([100, 100, 100, 100, 100, 105])}}), 'Price');
  assert.equal(price.crossMonths, 5);
});

test('中位数：偶数个取偏小的那个（保质期宁可算短）', () => {
  assert.equal(medianLower([1, 2]), 1);
  assert.equal(medianLower([2, 1]), 1);
  assert.equal(medianLower([2, 4, 6, 8]), 4);
  assert.equal(medianLower([5]), 5);
  assert.equal(medianLower([3, 1, 2]), 2);
  assert.equal(medianLower([]), null);
  assert.equal(medianLower([null, undefined, NaN, '3', 4]), 4);
});

test('建议天数：中位月数 ×30 后向下取整到 7 的倍数', () => {
  assert.equal(roundDaysDown(1), 28);
  assert.equal(roundDaysDown(2), 56);
  assert.equal(roundDaysDown(3), 84);
  assert.equal(roundDaysDown(4), 119); // 120 → 17×7
  assert.equal(roundDaysDown(0), 0);
  assert.equal(roundDaysDown(null), null);
});

test('口径常量写死并对外可读：阈值 / 门槛 / 折算天数都在 HALF_LIFE_CONSTANTS', () => {
  const c = HALF_LIFE_CONSTANTS;
  assert.equal(c.minAsins, 10);
  assert.equal(c.minMonths, 6);
  assert.equal(c.daysPerMonth, 30);
  assert.equal(c.roundToDays, 7);
  assert.equal(c.fallbackDays, 90);
  assert.equal(c.thresholds.SalesVolume.value, 0.2);
  assert.equal(c.thresholds.SalesVolume.kind, 'relative');
  assert.equal(c.thresholds.Price.value, 0.05);
  assert.equal(c.thresholds.ReviewCount.kind, 'growth', '评论数只算增长');
  assert.equal(c.thresholds.ReviewCount.value, 0.2);
  assert.equal(c.thresholds.Star.kind, 'absolute');
  assert.equal(c.thresholds.Star.value, 0.2);
});

// ───────────────────────── 读留痕（只读临时小文件，不碰 47MB） ─────────────────────────

test('读留痕：只认 product_trend，指标名回包优先，-1 计数，其他工具行跳过', () => {
  const dir = tempDir('half-life-');
  const raw = join(dir, 'demo_raw.jsonl');
  const lines = [
    {
      collectedAt: '2026-11-30T00:00:00Z',
      tool: 'product_trend',
      args: {asin: 'B0AAA', amz_site: 'US', type: 'SalesVolume'},
      response: {data: {asin: 'B0AAA', type: 'SalesVolume', data: ['202601', 100, '202602', -1, '202603', 140]}},
    },
    {
      // args 里没写 type：按回包的 data.type 认（真实留痕里就有这种）
      collectedAt: '2026-11-30T00:00:01Z',
      tool: 'product_trend',
      args: {asin: 'B0BBB', amz_site: 'US'},
      response: {data: {asin: 'B0BBB', type: 'Price', data: ['202601', 10, '202602', 11]}},
    },
    {collectedAt: '2026-11-30T00:00:02Z', tool: 'category_report', args: {}, response: {data: {}}},
  ];
  try {
    writeFileSync(raw, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
    const {seriesById, stats} = loadProductTrendSeries(raw);
    assert.deepEqual(seriesById.B0AAA.SalesVolume, [
      {month: '202601', value: 100},
      {month: '202603', value: 140},
    ]);
    assert.deepEqual(seriesById.B0BBB.Price, [
      {month: '202601', value: 10},
      {month: '202602', value: 11},
    ]);
    assert.equal(stats.productTrendRecords, 2);
    assert.equal(stats.otherToolLines, 1);
    assert.equal(stats.negativeOneSkipped, 1);
    assert.equal(stats.asins, 2);
    assert.equal(stats.byMetric.SalesVolume, 1);
    assert.equal(stats.byMetric.Price, 1);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('留痕文件不存在时不炸，明确返回 fileMissing', () => {
  const {seriesById, stats} = loadProductTrendSeries(join(tmpdir(), 'definitely-not-here-half-life.jsonl'));
  assert.deepEqual(seriesById, {});
  assert.equal(stats.fileMissing, true);
});
