// conclusion-half-life.mjs — 选品结论「半衰期」的本地实测脚本（2026-11-30 建）
//
// 用途：
//   报告里那句"数据有效期 = 跑批日 + 90 天"是拍脑袋定的，SHELF_LIFE.basis 自己都写着 'config'。
//   仓库根 demo_raw.jsonl 里已经留了 product_trend 的月度序列，够用来实测
//   "今天读到的数字，过多久就不能再用了"。这个脚本是这套实测的可复现入口。
//
// 口径（全部落在常量里，产物 JSON 原样带上，报告里能看见用了什么口径）：
//   1. 指标与阈值：
//      月销 SalesVolume   |Δ| ≥ 20%
//      价格 Price         |Δ| ≥ 5%
//      评论数 ReviewCount  增长 ≥ 20%（只算涨，掉评论不算"结论过期"）
//      评分 Star          |Δ| ≥ 0.2（绝对值，不是百分比）
//   2. 半衰期定义：从某个基线月开始，找**第一次**累计变化越过阈值的月份，
//      距离 = 跨越月数。是"相对基线累计"，不是环比；中途 -1 缺口跳过，不当 0。
//   3. 样本门槛：可用 ASIN ≥ 10 个、每序列有效月数 ≥ 6 个；不满足就**保持 90 天**，
//      把原因写进产物。宁可说实话，也不拿两三个样本推一个精确天数。
//   4. 汇总：取中位数（不是平均）；偶数个样本取偏小的那个（偏保守 = 保质期算短）。
//      中位月数 × 30 天，向下取整到 7 的倍数（复核节奏按周对齐）。
//   5. 建议保质期 = 有样本的各指标中位天数的较小者。留痕里只有月销，
//      所以这一步实际只有月销可用，另外三个指标明确标注"无样本"，不补数。
//
// 双口径交叉验证（产物里两个都给，别只信一个）：
//   主口径 all-baseline：每个有后续观测的基线月都算一个样本。样本多，且不会因为
//      "所有长序列的起点都是 202411" 而退化成单一队列。
//   对照 first-baseline：每条序列只用首个有效月当基线。perAsin 里的
//      baselineMonth / firstCrossMonth / crossMonths 就是这一口径，方便逐条复查。
//
// 数据来源：demo_raw.jsonl（仓库根），一行一条 {"collectedAt","tool","args","response"}。
//   记录可能重复（同一 ASIN 多次采集）：按月合并，采集时间晚的覆盖早的；
//   -1 只代表"这次没采到"，不覆盖早先采到的真实值。
//
// 全程离线：不联网、不调 MCP / CLI、不花额度。
//
// 用法：
//   node selection-engine/audit/conclusion-half-life.mjs
// 产物：
//   out/conclusion-half-life.json（每 ASIN 明细 + 每指标中位数 + 样本量 + 建议 days + 口径）

import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {readRawLinesSync, rawLogSources} from './raw-log-store.mjs';
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';

export const HERE = fileURLToPath(new URL('.', import.meta.url));
export const REPO = join(HERE, '..', '..');
export const RAW_PATH = join(REPO, 'demo_raw.jsonl');
export const OUT_PATH = join(REPO, 'out/conclusion-half-life.json');
// ───────────────────────── 常量：阈值 / 样本门槛 / 汇总口径 ─────────────────────────

/**
 * 所有口径都写成常量，产物 JSON 原样输出——报告里要能看见"用了什么阈值、多少样本"，
 * 不然读者没法判断这个天数能不能信。
 */
export const HALF_LIFE_CONSTANTS = Object.freeze({
  /** 天/月：月度数据只有月分辨率，统一按 30 天折算，不按自然月天数。 */
  daysPerMonth: 30,
  /** 建议天数向下取整到 7 的倍数：报告按周复核，取整是为了让复核节奏对得上周。 */
  roundToDays: 7,
  /** 样本门槛：可用 ASIN 少于 10 个，或单序列有效月少于 6 个 → 不推精确天数。 */
  minAsins: 10,
  minMonths: 6,
  /**
   * 边界比较容差：正好 20% 要算越线，但直接 >= 会被浮点误差吃掉
   * （120/100 - 1 === 0.19999999999999996）。所以判据含等号，再留 1e-9 的余量。
   */
  eps: 1e-9,
  /** 样本不足时保持的现行值（与 lifecycle-rules.mjs 改版前的 90 天一致）。 */
  fallbackDays: 90,
  /** 敏感性分析：只算基线月销 ≥ 这些件数的子样本，看结论稳不稳（不进主口径）。 */
  sensitivityBaselineUnits: Object.freeze([100, 500]),
  /** 指标 → 阈值。kind：relative=相对变化 / growth=只算增长 / absolute=绝对变化。 */
  thresholds: Object.freeze({
    SalesVolume: Object.freeze({kind: 'relative', value: 0.2, label: '月销 |Δ| ≥ 20%'}),
    Price: Object.freeze({kind: 'relative', value: 0.05, label: '价格 |Δ| ≥ 5%'}),
    ReviewCount: Object.freeze({kind: 'growth', value: 0.2, label: '评论数 增长 ≥ 20%'}),
    Star: Object.freeze({kind: 'absolute', value: 0.2, label: '评分 |Δ| ≥ 0.2'}),
  }),
});
/** 留痕里能被识别的指标名（顺序固定，报告表格按这个序）。 */
export const METRICS = Object.freeze(Object.keys(HALF_LIFE_CONSTANTS.thresholds));
/** 产物里的口径说明：这些字要能原样贴进报告，别让读者去猜。 */
export const HALF_LIFE_CALIBER = Object.freeze({
  primary: 'all-baseline',
  primaryNote:
    '每个有后续观测的基线月各算一个样本（同一序列可由多个基线贡献样本），' +
    '按 (ASIN, 基线月) 全部样本取中位数。样本多，也避免所有长序列共用同一个起点造成的队列偏差。',
  crossCheck: 'first-baseline',
  crossCheckNote:
    '每条序列只取首个有效月当基线；perAsin 里的 baselineMonth / firstCrossMonth / crossMonths 就是这一口径，' +
    '可逐条复查。两个口径的中位数一致才敢拿去改 SHELF_LIFE.days。',
  boundary: '越线判据含等号（≥），并用 1e-9 容差吸收浮点误差：100 → 120 算越线，100 → 119.9 不算。',
  median: '中位数；偶数个样本取偏小的那个（保质期宁可算短，不要算长）。',
  days: '中位月数 × 30 天，向下取整到 7 的倍数。',
  calendar: '按 30 天/月折算，不按自然月天数——月度数据本身只有月分辨率。',
  missing: '-1 是"该月没数据"，跳过，绝不当 0；信号缺失不参与任何中位数。',
});
// ───────────────────────── 纯函数：月份 / 序列 / 中位数 / 越线 ─────────────────────────

/** '202411' → 连续月序号（2024×12+10）；非法返回 null。跨年比较靠它，别用字符串排序。 */
export function monthToIndex(month) {
  if (typeof month !== 'string' || !/^\d{6}$/.test(month)) return null;
  const year = Number(month.slice(0, 4));
  const mon = Number(month.slice(4, 6));
  if (mon < 1 || mon > 12) return null;
  return year * 12 + (mon - 1);
}
/**
 * 平铺数组 → 有序点列。
 * 偶数位是 yyyyMM、奇数位是数值；-1 是缺测（跳过，不当 0）；同月重复按出现顺序后者覆盖。
 * @param {unknown} flat
 * @returns {{points:{month:string,value:number}[], negativeOne:number, invalid:number}}
 */
export function parseFlatSeries(flat) {
  const byMonth = new Map();
  let negativeOne = 0;
  let invalid = 0;
  if (!Array.isArray(flat)) return {points: [], negativeOne, invalid};
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const month = flat[i];
    const value = flat[i + 1];
    if (monthToIndex(month) === null) {
      invalid += 1;
      continue;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      invalid += 1;
      continue;
    }
    if (value === -1) {
      negativeOne += 1;
      continue;
    }
    byMonth.set(month, value);
  }
  if (flat.length % 2 === 1) invalid += 1; // 尾巴上落了半个键值对
  const points = [...byMonth.entries()]
    .map(([month, value]) => ({month, value}))
    .sort((a, b) => monthToIndex(a.month) - monthToIndex(b.month));
  return {points, negativeOne, invalid};
}
/**
 * 把多条留痕记录合并成 seriesById：
 *   {[asin]: {[metric]: [{month, value}]}}
 * 同一 (ASIN, 指标) 多条记录按 collectedAt 升序合并，后采的月份值覆盖先采的；
 * -1 在 parseFlatSeries 里就被丢掉了，所以"这次没采到"不会抹掉早先采到的真实值。
 */
export function mergeSeriesRecords(records) {
  const stats = {
    records: 0,
    byMetric: {},
    asins: 0,
    duplicateRecords: 0,
    negativeOneSkipped: 0,
    invalidPairsSkipped: 0,
    skippedNoAsin: 0,
    skippedUnknownMetric: 0,
  };
  const store = new Map(); // `${asin}\u0000${metric}` → {asin, metric, months: Map}
  const ordered = [...(records ?? [])].sort((a, b) =>
    String(a?.collectedAt ?? '').localeCompare(String(b?.collectedAt ?? '')),
  );
  for (const rec of ordered) {
    const asin = rec?.asin === null || rec?.asin === undefined ? '' : String(rec.asin);
    if (!asin) {
      stats.skippedNoAsin += 1;
      continue;
    }
    const metric = rec?.metric;
    if (!METRICS.includes(metric)) {
      stats.skippedUnknownMetric += 1;
      continue;
    }
    const parsed = parseFlatSeries(rec?.data);
    stats.records += 1;
    stats.byMetric[metric] = (stats.byMetric[metric] ?? 0) + 1;
    stats.negativeOneSkipped += parsed.negativeOne;
    stats.invalidPairsSkipped += parsed.invalid;

    const key = `${asin}\u0000${metric}`;
    let slot = store.get(key);
    if (slot) stats.duplicateRecords += 1;
    else {
      slot = {asin, metric, months: new Map()};
      store.set(key, slot);
    }
    for (const {month, value} of parsed.points) slot.months.set(month, value);
  }

  const seriesById = {};
  for (const {asin, metric, months} of store.values()) {
    const points = [...months.entries()]
      .map(([month, value]) => ({month, value}))
      .sort((a, b) => monthToIndex(a.month) - monthToIndex(b.month));
    if (!points.length) continue;
    (seriesById[asin] ??= {})[metric] = points;
  }
  stats.asins = Object.keys(seriesById).length;
  return {seriesById, stats};
}
/** 序列内去重 / 排序 / 过滤非法点（computeHalfLife 对外来输入也做一遍）。 */
export function normalizePoints(points) {
  const byMonth = new Map();
  for (const p of Array.isArray(points) ? points : []) {
    const index = monthToIndex(p?.month);
    const value = p?.value;
    if (index === null) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value === -1) continue;
    byMonth.set(p.month, {month: p.month, value, index});
  }
  return [...byMonth.values()].sort((a, b) => a.index - b.index);
}
/**
 * 中位数：偶数个取偏小的那个（n=4 取第 2 小）。
 * 保质期越短越保守，所以往小的取；这里是有意的，不是 Math.floor 顺手。
 */
export function medianLower(values) {
  const nums = (values ?? [])
    .filter((v) => typeof v === 'number' && Number.isFinite(v))
    .slice()
    .sort((a, b) => a - b);
  if (!nums.length) return null;
  return nums[Math.floor((nums.length - 1) / 2)];
}
/** 中位月数 → 建议天数：×30 后向下取整到 7 的倍数。 */
export function roundDaysDown(months, {daysPerMonth, roundToDays} = HALF_LIFE_CONSTANTS) {
  if (typeof months !== 'number' || !Number.isFinite(months) || months < 0) return null;
  return Math.floor((months * daysPerMonth) / roundToDays) * roundToDays;
}
/** 单个比较：值为 v 时，相对基线 base 是否越线。 */
export function isCrossed(base, value, threshold, eps) {
  if (threshold.kind === 'absolute') return Math.abs(value - base) >= threshold.value - eps;
  if (base <= 0) return false; // 相对变化要正基线；0 基线算不了百分比
  if (threshold.kind === 'growth') return (value - base) / base >= threshold.value - eps;
  return Math.abs(value - base) / base >= threshold.value - eps;
}
/**
 * 从 points[startIndex] 出发找第一次越线。
 * @returns {{baseline:string, firstCross:string|null, months:number|null}|null}
 *   null = 这个基线不可用（基线 ≤0 算不了相对变化，或被 minBaselineValue 过滤）。
 */
export function sampleFromBaseline(points, startIndex, threshold, {eps, minBaselineValue}) {
  const base = points[startIndex];
  if (!base) return null;
  if (threshold.kind !== 'absolute' && base.value <= 0) return null;
  if (base.value < minBaselineValue) return null;
  for (let i = startIndex + 1; i < points.length; i += 1) {
    if (isCrossed(base.value, points[i].value, threshold, eps)) {
      return {baseline: base.month, firstCross: points[i].month, months: points[i].index - base.index};
    }
  }
  // 到序列末尾都没越线：右删失样本，月份记 null，不进中位数但要计数
  return {baseline: base.month, firstCross: null, months: null};
}

// ───────────────────────── 核心：半衰期计算 ─────────────────────────

/**
 * 纯函数：算每个 (ASIN, 指标) 的半衰期，汇总成建议保质期。测试直接喂合成序列。
 *
 * @param {object} seriesById 形如 {'B0...': {SalesVolume: [{month:'202401', value: 120}]}}
 * @param {object} [options]
 * @param {object} [options.thresholds] 覆盖默认阈值（按指标合并，不是整体替换）
 * @param {number} [options.minAsins=10] 可用 ASIN 门槛
 * @param {number} [options.minMonths=6] 单序列有效月数门槛
 * @param {number} [options.minBaselineValue=0] 敏感性分析：只算基线值 ≥ 它的样本
 * @returns {object} 含 metrics / perAsin / recommendedDays / basis / insufficient / reason
 */
export function computeHalfLife(seriesById, options = {}) {
  const daysPerMonth = options.daysPerMonth ?? HALF_LIFE_CONSTANTS.daysPerMonth;
  const roundToDays = options.roundToDays ?? HALF_LIFE_CONSTANTS.roundToDays;
  const minAsins = options.minAsins ?? HALF_LIFE_CONSTANTS.minAsins;
  const minMonths = options.minMonths ?? HALF_LIFE_CONSTANTS.minMonths;
  const fallbackDays = options.fallbackDays ?? HALF_LIFE_CONSTANTS.fallbackDays;
  const eps = options.eps ?? HALF_LIFE_CONSTANTS.eps;
  const minBaselineValue = options.minBaselineValue ?? 0;
  const thresholds = {...HALF_LIFE_CONSTANTS.thresholds, ...(options.thresholds ?? {})};

  const metrics = {};
  const perAsin = [];
  const sampleOpts = {eps, minBaselineValue};

  for (const metric of Object.keys(thresholds)) {
    const threshold = thresholds[metric];
    const rows = [];
    const seriesLengths = [];
    const allMonths = [];
    const firstMonths = [];
    let baselineSamples = 0;
    let crossingSamples = 0;
    let firstSamples = 0;
    let firstCrossings = 0;

    for (const [asin, byMetric] of Object.entries(seriesById ?? {})) {
      const raw = byMetric?.[metric];
      if (!Array.isArray(raw) || raw.length === 0) continue;
      const points = normalizePoints(raw);
      if (!points.length) continue;
      seriesLengths.push(points.length);
      const eligible = points.length >= minMonths;
      const row = {
        asin,
        metric,
        validMonths: points.length,
        firstMonth: points[0].month,
        lastMonth: points.at(-1).month,
        eligible,
        ineligibleReason: eligible ? null : `有效月数 ${points.length} < 门槛 ${minMonths}`,
        // 下面三个是 first-baseline 口径，spec 要求的"基线月 / 首次越线月 / 跨越月数"逐条明细
        baselineMonth: null,
        firstCrossMonth: null,
        crossMonths: null,
        baselineSamples: 0,
        crossingBaselines: 0,
        // all-baseline 明细：每个基线一行，含没越线的（firstCross=null）
        baselines: [],
      };

      if (eligible) {
        for (let i = 0; i < points.length - 1; i += 1) {
          const sample = sampleFromBaseline(points, i, threshold, sampleOpts);
          if (!sample) continue;
          baselineSamples += 1;
          row.baselineSamples += 1;
          row.baselines.push(sample);
          if (sample.months !== null) {
            crossingSamples += 1;
            row.crossingBaselines += 1;
            allMonths.push(sample.months);
          }
        }
        const first = sampleFromBaseline(points, 0, threshold, sampleOpts);
        if (first) {
          firstSamples += 1;
          row.baselineMonth = first.baseline;
          row.firstCrossMonth = first.firstCross;
          row.crossMonths = first.months;
          if (first.months !== null) {
            firstCrossings += 1;
            firstMonths.push(first.months);
          }
        }
      }
      rows.push(row);
      perAsin.push(row);
    }

    const eligibleRows = rows.filter((r) => r.eligible);
    const eligibleAsins = eligibleRows.length;
    const medianMonths = medianLower(allMonths);
    const firstMedian = medianLower(firstMonths);
    const status = rows.length === 0 ? 'no-samples' : eligibleAsins < minAsins ? 'insufficient-samples' : 'measured';
    metrics[metric] = {
      metric,
      label: threshold.label,
      threshold: {kind: threshold.kind, value: threshold.value},
      status,
      seriesCount: rows.length,
      eligibleAsins,
      sufficient: status === 'measured' && medianMonths !== null,
      seriesMonths: seriesLengths.length
        ? {
            min: Math.min(...seriesLengths),
            median: medianLower(seriesLengths),
            max: Math.max(...seriesLengths),
          }
        : {min: null, median: null, max: null},
      // 只统计算进建议值的序列（有效月数 ≥ minMonths）：note 里的"每序列 m 月"用这个
      eligibleSeriesMonths: eligibleRows.length
        ? {
            min: Math.min(...eligibleRows.map((r) => r.validMonths)),
            median: medianLower(eligibleRows.map((r) => r.validMonths)),
            max: Math.max(...eligibleRows.map((r) => r.validMonths)),
          }
        : {min: null, median: null, max: null},
      baselineSamples,
      crossingSamples,
      censoredSamples: baselineSamples - crossingSamples,
      medianMonths,
      medianDays: roundDaysDown(medianMonths, {daysPerMonth, roundToDays}),
      crossCheck: {
        caliber: HALF_LIFE_CALIBER.crossCheck,
        samples: firstSamples,
        crossings: firstCrossings,
        censoredSamples: firstSamples - firstCrossings,
        medianMonths: firstMedian,
        medianDays: roundDaysDown(firstMedian, {daysPerMonth, roundToDays}),
      },
      note:
        status === 'no-samples'
          ? `留痕里没有 ${metric} 的 product_trend 记录，不补数、不参与汇总。`
          : status === 'insufficient-samples'
            ? `有效月数 ≥ ${minMonths} 的 ASIN 只有 ${eligibleAsins} 个 < 门槛 ${minAsins} 个，不推精确天数。`
            : `中位 ${medianMonths} 个月 → ${roundDaysDown(medianMonths, {daysPerMonth, roundToDays})} 天；` +
              `全基线 ${baselineSamples} 个样本，未越线 ${baselineSamples - crossingSamples} 个按右删失计数、不进中位数。`,
    };
  }

  // 汇总：有样本且够门槛的指标里，中位天数最小的那个说了算
  const usable = Object.values(metrics).filter((m) => m.sufficient && m.medianDays !== null);
  const insufficient = usable.length === 0;
  const tightest =
    usable.slice().sort((a, b) => a.medianDays - b.medianDays || a.medianMonths - b.medianMonths)[0] ?? null;
  const recommendedDays = insufficient ? fallbackDays : Math.min(...usable.map((m) => m.medianDays));
  const basis = insufficient ? 'config' : 'measured';

  // 样本不足时按 spec 的原话写原因；哪个门槛没过，另放在 details 里
  let reason = null;
  const insufficientDetails = [];
  if (insufficient) {
    const topMetric =
      Object.values(metrics)
        .slice()
        .sort((a, b) => b.seriesCount - a.seriesCount)[0] ?? null;
    const asinCount = topMetric?.seriesCount ?? 0;
    const monthMedian = topMetric?.seriesMonths?.median ?? 0;
    reason = `样本不足（ASIN ${asinCount} 个 / 每序列 ${monthMedian} 月），保持 ${fallbackDays} 天`;
    for (const m of Object.values(metrics)) {
      if (m.status === 'no-samples') insufficientDetails.push(`${m.metric}：留痕里没有该指标的记录`);
      else if (m.eligibleAsins < minAsins) {
        insufficientDetails.push(`${m.metric}：有效月数达标的 ASIN 只有 ${m.eligibleAsins} 个 < ${minAsins}`);
      } else insufficientDetails.push(`${m.metric}：样本够但全部未越线，中位数算不出来`);
    }
  }

  const statement = insufficient
    ? `${reason}；口径与阈值见 caliber / constants，逐条明细见 metrics 与 perAsin。`
    : `建议保质期 ${recommendedDays} 天（basis=measured）：中位 ${tightest.medianMonths} 个月 × ${daysPerMonth} 天` +
      ` = ${tightest.medianMonths * daysPerMonth} 天，向下取整到 ${roundToDays} 的倍数 → ${recommendedDays} 天；` +
      `最紧的指标是 ${tightest.metric}（${tightest.label}）。`;

  // perAsin 按指标顺序 + ASIN 排序，方便人从上往下核对
  perAsin.sort((a, b) => METRICS.indexOf(a.metric) - METRICS.indexOf(b.metric) || a.asin.localeCompare(b.asin));

  return {
    ok: !insufficient,
    insufficient,
    reason,
    insufficientDetails,
    basis,
    recommendedDays,
    tightestMetric: tightest?.metric ?? null,
    metricsWithSamples: usable.map((m) => m.metric),
    metricsWithoutSamples: Object.values(metrics)
      .filter((m) => m.status === 'no-samples')
      .map((m) => m.metric),
    constants: {daysPerMonth, roundToDays, minAsins, minMonths, eps, fallbackDays, thresholds},
    caliber: HALF_LIFE_CALIBER,
    statement,
    metrics,
    perAsin,
  };
}
// ───────────────────────── 读留痕 ─────────────────────────

/**
 * 读 demo_raw.jsonl，挑出 product_trend 记录，合并成 seriesById。
 * 只碰本地文件，不发请求。
 */
export function loadProductTrendSeries(rawPath = RAW_PATH) {
  const stats = {
    lines: 0,
    productTrendRecords: 0,
    otherToolLines: 0,
    badJsonLines: 0,
    skippedNoData: 0,
    skippedNoAsin: 0,
    skippedUnknownMetric: 0,
    negativeOneSkipped: 0,
    invalidPairsSkipped: 0,
    duplicateRecords: 0,
    asins: 0,
    byMetric: {},
  };
  // 留痕已按日 / 按 run 切成多份（2026-12-14）：来源 = 迁移过的切分文件 → 遗留文件未迁移尾部 → 新写的切分文件。
  // 遗留文件和切分目录里都没有才算"找不到"（原来只看遗留文件在不在）：换机后只剩切分文件时也要读得到。
  const sources = rawLogSources({rawPath});
  if (!sources.length && !existsSync(rawPath)) {
    return {seriesById: {}, stats: {...stats, fileMissing: true}, rawPath};
  }
  const records = [];
  // 同步入口：loadProductTrendSeries 的签名是同步的，口径与统一入口一致（按来源顺序、跳过空行）
  for (const line of readRawLinesSync({rawPath, sources})) {
    stats.lines += 1;
    let j;
    try {
      j = JSON.parse(line);
    } catch {
      stats.badJsonLines += 1;
      continue;
    }
    if (j?.tool !== 'product_trend') {
      stats.otherToolLines += 1;
      continue;
    }
    stats.productTrendRecords += 1;
    const data = j.response?.data;
    if (!Array.isArray(data?.data)) {
      stats.skippedNoData += 1;
      continue;
    }
    records.push({
      asin: j.args?.asin ?? data?.asin ?? null,
      // 指标名优先取接口回包里的 type（args 里可能没写），其次 args
      metric: data?.type ?? j.args?.type ?? null,
      collectedAt: j.collectedAt ?? null,
      data: data.data,
    });
  }
  const merged = mergeSeriesRecords(records);
  return {
    seriesById: merged.seriesById,
    rawPath,
    stats: {
      ...stats,
      ...merged.stats,
      // mergeSeriesRecords 的 records 计数与这里同义，用它的覆盖，避免两套数不一致
      productTrendRecords: stats.productTrendRecords,
    },
  };
}
// ───────────────────────── 命令行入口 ─────────────────────────

/** 半角宽度近似：中文算 2 列，用于终端短表对齐（只为好看，不影响数据）。 */
export const width = (s) => [...String(s)].reduce((n, ch) => n + (/[\u4e00-\u9fa5]/.test(ch) ? 2 : 1), 0);
export const pad = (s, n) => String(s) + ' '.repeat(Math.max(0, n - width(s)));
export function formatTable(result) {
  const lines = [];
  const rows = [
    ['指标', '可用ASIN/总', '基线样本', '中位月数', '建议天数', '结论'],
    ...Object.values(result.metrics).map((m) => [
      m.metric,
      `${m.eligibleAsins}/${m.seriesCount}`,
      String(m.baselineSamples),
      m.medianMonths === null ? '-' : String(m.medianMonths),
      m.medianDays === null ? '-' : String(m.medianDays),
      m.status === 'measured'
        ? `实测（对照口径 ${m.crossCheck.medianMonths ?? '-'} 个月）`
        : m.status === 'no-samples'
          ? '无样本'
          : '样本不足',
    ]),
  ];
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => width(r[i]))) + 2);
  for (const r of rows)
    lines.push(
      r
        .map((cell, i) => pad(cell, widths[i]))
        .join('')
        .trimEnd(),
    );
  return lines.join('\n');
}

export async function main() {
  const t0 = Date.now();
  const {seriesById, stats} = loadProductTrendSeries(RAW_PATH);
  if (stats.fileMissing) {
    console.error(`找不到留痕文件：${RAW_PATH}`);
    return {ok: false, reason: 'missing-raw'};
  }

  const result = computeHalfLife(seriesById);

  // 敏感性：把基线月销太低的样本剔掉，看中位数会不会翻倍（低频小销量本身波动大）
  const sensitivity = HALF_LIFE_CONSTANTS.sensitivityBaselineUnits.map((minBaselineUnits) => {
    const sub = computeHalfLife(seriesById, {minBaselineValue: minBaselineUnits});
    const m = sub.metrics.SalesVolume;
    return {
      minBaselineUnits,
      samples: m.baselineSamples,
      crossings: m.crossingSamples,
      medianMonths: m.medianMonths,
      medianDays: m.medianDays,
      note: `只算基线月销 ≥ ${minBaselineUnits} 件的样本；不进主口径，只用来判断结论稳不稳。`,
    };
  });

  // 与知识库现值对一下，防止"脚本改了、SHELF_LIFE 忘了改"
  let knowledge;
  try {
    const mod = await import('../knowledge/lifecycle-rules.mjs');
    knowledge = {
      currentDays: mod.SHELF_LIFE?.days ?? null,
      currentBasis: mod.SHELF_LIFE?.basis ?? null,
      matches: mod.SHELF_LIFE?.days === result.recommendedDays,
      confidenceLevels: mod.CONFIDENCE_LEVELS ?? null,
    };
  } catch (err) {
    knowledge = {error: String(err?.message ?? err).slice(0, 120)};
  }

  const report = {
    generatedAt: new Date().toISOString(),
    source: 'demo_raw.jsonl 的 product_trend 留痕（离线读取；未发网络请求、未调接口）',
    rawPath: RAW_PATH,
    dataStats: stats,
    constants: result.constants,
    caliber: result.caliber,
    recommendedDays: result.recommendedDays,
    basis: result.basis,
    insufficient: result.insufficient,
    reason: result.reason,
    insufficientDetails: result.insufficientDetails,
    tightestMetric: result.tightestMetric,
    metricsWithSamples: result.metricsWithSamples,
    metricsWithoutSamples: result.metricsWithoutSamples,
    statement: result.statement,
    metrics: result.metrics,
    sensitivity,
    knowledge,
    perAsin: result.perAsin,
  };

  mkdirSync(join(REPO, 'out'), {recursive: true});
  writeFileSync(OUT_PATH, `${JSON.stringify(report, null, 2)}\n`);

  const ms = Date.now() - t0;
  console.log(
    `结论半衰期实测｜源：demo_raw.jsonl 的 product_trend（${stats.productTrendRecords} 条 / ` +
      `${stats.asins} 个 ASIN；${stats.byMetric?.SalesVolume ?? 0} 条 SalesVolume）`,
  );
  console.log(formatTable(result));
  console.log('');
  console.log(`结论：${result.statement}`);
  if (result.insufficient) {
    for (const d of result.insufficientDetails) console.log(`  门槛未过：${d}`);
  }
  console.log(
    `口径：主口径 ${result.caliber.primary}（${result.constants.minAsins} 个 ASIN / 每序列 ` +
      `${result.constants.minMonths} 月门槛；${result.caliber.median}）；对照口径 ${result.caliber.crossCheck}。`,
  );
  const sens = sensitivity.map((s) => `≥${s.minBaselineUnits} 件 → ${s.medianMonths} 个月 ${s.medianDays} 天`);
  console.log(`敏感性（不进主口径）：${sens.join('；')}`);
  if (knowledge?.currentDays != null) {
    console.log(
      `知识库现值：SHELF_LIFE.days=${knowledge.currentDays}（basis=${knowledge.currentBasis}）` +
        ` → ${knowledge.matches ? '与本次实测一致' : `与实测 ${result.recommendedDays} 天不一致，要改`}`,
    );
  }
  console.log(`产物：${OUT_PATH}（用时 ${ms}ms）`);
  return report;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
