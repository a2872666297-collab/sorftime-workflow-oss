// sales-caliber.mjs — 月销口径：本月至今 ≠ 完整月；样式走势按同款求和看点火月份。
//
// 口径（洗衣篮实例）：product_search 的 monthly_sales_volume 是"本月至今"，
// 10 月 26 号读到 187，若当成"月销 187"就错了；实际 8 月 374、9 月 255、10 月（26 天）268。
// 用 MTD 数比完整月、或拿 MTD 当稳定月销去算回本，都会低估或高估。
//
// 本模块只做口径整理，不取数：points 由平台适配器从 product_trend 解析后传进来。

const round1 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const round3 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);

/**
 * 季节脉冲与到仓时机判定线（2026-12-03 补：防止把圣诞/旺季脉冲当成全年稳态爆款）。
 * 均为本项目自定经验线，不是平台规则；可用参数覆写。
 */
export const SEASONALITY_THRESHOLDS = Object.freeze({
  minMonths: 9,
  leadMonths: 2,
  arrivalWindowMonths: 3,
  pulseRatio: 5,
  pulseConcentratedRatio: 4,
  pulseTop3SharePct: 50,
  pulseDormantMonths: 5,
  pulseDormantRatio: 3,
  seasonalRatio: 2.8,
  seasonalTop3SharePct: 45,
  seasonalDormantMonths: 4,
  dormantShareOfPeak: 0.15,
  dormantAbsFloor: 10,
  minPeakForDormant: 30,
  inPeakMultiple: 1.8,
  arrivalDropVsLatest: 0.45,
  arrivalDropVsPeak: 0.35,
  basis:
    '完整月 ≥9 个才判；峰值÷淡季中位 ≥5 倍、或 ≥4 倍且旺季 3 月占全年 ≥50%、或一年 ≥5 个月休眠（≤峰值 15% 或 ≤10 件）判强脉冲；备货+海运默认提前 2 个月看预计到仓后 3 个月历史同月均值——均为自定经验线',
});

const medianOf = (nums) => {
  const xs = [...nums].sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 === 1 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
};

/**
 * 季节脉冲与"现在下单、货到仓时撞不撞淡季"分析（纯函数，0 额外接口调用）。
 * @param {Array} points 趋势月序列（{period, sales|value}）
 * @param {object} [opts]
 * @param {string|Date|null} [opts.asOf] 观察日（默认今天）；传 includeLatest:true 时不裁掉当月点（用于类目已结月序列）
 * @param {boolean} [opts.includeLatest] 是否把与观察月同月的数据点视作已结完整月
 * @param {number} [opts.leadMonths] 备货 + 海运提前月数（默认 2）
 */
export function analyzeSeasonality(points = [], opts = {}) {
  const cfg = {...SEASONALITY_THRESHOLDS, ...opts};
  const rows = normalizeTrendPoints(points);
  const current = opts.asOf
    ? monthOf(opts.asOf)
    : opts.includeLatest && rows.length
      ? rows[rows.length - 1].period
      : monthOf(new Date());
  const full = opts.includeLatest ? rows : rows.filter((r) => r.period < current);
  if (full.length < cfg.minMonths) {
    return {
      ok: false,
      level: null,
      monthsUsed: full.length,
      reason: `完整月只有 ${full.length} 个（不足 ${cfg.minMonths} 个），判不了季节性`,
    };
  }
  const win = full.slice(-12);
  const monthNumOf = (period) => Number(String(period).slice(5, 7));
  const totalSales = win.reduce((s, r) => s + r.sales, 0);
  const bySalesDesc = [...win].sort((a, b) => b.sales - a.sales);
  const peak = bySalesDesc[0];
  const top3 = bySalesDesc.slice(0, 3);
  const offSeason = bySalesDesc.slice(3);
  const offSeasonMedian = round1(medianOf(offSeason.map((r) => r.sales)));
  const yearMedian = round1(medianOf(win.map((r) => r.sales)));
  const yearAvg = round1(totalSales / win.length);
  const top3Sum = top3.reduce((s, r) => s + r.sales, 0);
  const top3SharePct = totalSales > 0 ? round1((top3Sum / totalSales) * 100) : null;
  const peakToOffRatio =
    peak.sales > 0 ? (offSeasonMedian > 0 ? round1(peak.sales / offSeasonMedian) : round1(peak.sales)) : null;
  const dormantCutoff = Math.max(cfg.dormantAbsFloor, peak.sales * cfg.dormantShareOfPeak);
  const dormantMonths = peak.sales >= cfg.minPeakForDormant ? win.filter((r) => r.sales <= dormantCutoff).length : 0;

  let level = 'steady';
  if (
    peak.sales > 0 &&
    ((dormantMonths >= cfg.pulseDormantMonths && (peakToOffRatio ?? 0) >= cfg.pulseDormantRatio) ||
      (peakToOffRatio ?? 0) >= cfg.pulseRatio ||
      ((peakToOffRatio ?? 0) >= cfg.pulseConcentratedRatio && (top3SharePct ?? 0) >= cfg.pulseTop3SharePct))
  ) {
    level = 'pulse';
  } else if (
    peak.sales > 0 &&
    ((peakToOffRatio ?? 0) >= cfg.seasonalRatio ||
      (top3SharePct ?? 0) >= cfg.seasonalTop3SharePct ||
      dormantMonths >= cfg.seasonalDormantMonths)
  ) {
    level = 'seasonal';
  }

  // 到仓时机：以观察月为下单月，加备货+海运 leadMonths 推预计到仓月及随后共 arrivalWindowMonths 个月
  const latestFull = full[full.length - 1];
  const basePeriod = current ?? latestFull.period;
  const baseMonth = monthNumOf(basePeriod);
  const wrapMonth = (m) => ((m - 1) % 12) + 1;
  const arrivalMonth = wrapMonth(baseMonth + cfg.leadMonths);
  const windowMonths = Array.from({length: cfg.arrivalWindowMonths}, (_, i) => wrapMonth(arrivalMonth + i));
  const byMonthNum = new Map();
  for (const r of win) byMonthNum.set(monthNumOf(r.period), r.sales);
  const arrivalSamples = windowMonths.map((m) => byMonthNum.get(m)).filter((v) => typeof v === 'number');
  const arrivalAvg = arrivalSamples.length
    ? round1(arrivalSamples.reduce((s, v) => s + v, 0) / arrivalSamples.length)
    : null;
  const inPeakNow =
    offSeasonMedian > 0 ? latestFull.sales >= offSeasonMedian * cfg.inPeakMultiple : latestFull.sales > 0;
  const vsLatestPct =
    latestFull.sales > 0 && arrivalAvg !== null ? round1((arrivalAvg / latestFull.sales) * 100) : null;
  const vsPeakPct = peak.sales > 0 && arrivalAvg !== null ? round1((arrivalAvg / peak.sales) * 100) : null;
  const missesPeak = Boolean(
    level !== 'steady' &&
    arrivalAvg !== null &&
    ((latestFull.sales > 0 &&
      arrivalAvg / latestFull.sales <= cfg.arrivalDropVsLatest &&
      (inPeakNow || arrivalAvg <= (offSeasonMedian ?? 0) * 1.35)) ||
      (inPeakNow && peak.sales > 0 && arrivalAvg / peak.sales <= cfg.arrivalDropVsPeak)),
  );

  // 假增长识别：近 3 完整月比前 3 完整月大涨，但产品/类目本身是非平稳季节品且近 3 月落进旺季
  const last3 = full.slice(-3);
  const prev3 = full.slice(-6, -3);
  const last3Avg = last3.length === 3 ? last3.reduce((s, r) => s + r.sales, 0) / 3 : null;
  const prev3Avg = prev3.length === 3 ? prev3.reduce((s, r) => s + r.sales, 0) / 3 : null;
  const qoqPct =
    last3Avg !== null && prev3Avg !== null && prev3Avg > 0 ? round1(((last3Avg - prev3Avg) / prev3Avg) * 100) : null;
  const top3Periods = new Set(top3.map((r) => r.period));
  const last3HitsPeak = last3.some((r) => top3Periods.has(r.period));
  const growthIsSeasonal = Boolean(
    level !== 'steady' && qoqPct !== null && qoqPct >= 30 && (inPeakNow || last3HitsPeak),
  );

  // 若历史够长（有去年同月），补一条真同比（同季节比同季节）
  const latestYear = Number(latestFull.period.slice(0, 4));
  const latestMo = latestFull.period.slice(5, 7);
  const lastYearSame = full.find((r) => r.period === `${latestYear - 1}-${latestMo}`) ?? null;
  const yoyPct =
    lastYearSame && lastYearSame.sales > 0
      ? round1(((latestFull.sales - lastYearSame.sales) / lastYearSame.sales) * 100)
      : null;

  const peakMonths = [...new Set(top3.map((r) => monthNumOf(r.period)))].sort((a, b) => a - b);
  return {
    ok: true,
    level,
    monthsUsed: win.length,
    peak: {period: peak.period, sales: peak.sales, month: monthNumOf(peak.period)},
    peakMonths,
    top3SharePct,
    offSeasonMedian,
    yearMedian,
    yearAvg,
    peakToOffRatio,
    dormantMonths,
    dormantCutoff: round1(dormantCutoff),
    inPeakNow,
    growthIsSeasonal,
    qoqPct,
    yoy: lastYearSame
      ? {
          period: latestFull.period,
          prevPeriod: lastYearSame.period,
          current: latestFull.sales,
          prev: lastYearSame.sales,
          pct: yoyPct,
        }
      : null,
    arrival: {
      leadMonths: cfg.leadMonths,
      arrivalMonth,
      windowMonths,
      arrivalAvg,
      vsLatestPct,
      vsPeakPct,
      missesPeak,
      note: missesPeak
        ? `按备货+海运约 ${cfg.leadMonths} 个月算，预计 ${arrivalMonth} 月到仓；历史 ${windowMonths.join('/')} 月月均仅 ${arrivalAvg} 件（${
            vsLatestPct !== null && vsLatestPct <= cfg.arrivalDropVsLatest * 100
              ? `仅为最近完整月 ${latestFull.sales} 件的 ${vsLatestPct}%`
              : `仅为旺季峰值 ${peak.sales} 件的 ${vsPeakPct}%`
          }），货到即撞淡季`
        : null,
    },
    basis: cfg.basis,
  };
}

/** 日期 → "YYYY-MM"（本地时区按调用方给的字符串，不做时区换算） */
export function monthOf(value) {
  if (typeof value === 'string') {
    const m = value.match(/^(\d{4})[-/]?(\d{2})/);
    if (m) return `${m[1]}-${m[2]}`;
  }
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** 统一趋势点：{period|month|date, value|sales|salesVolume} → {period, sales} */
export function normalizeTrendPoints(points = []) {
  const out = [];
  for (const p of points ?? []) {
    if (!p) continue;
    const period = monthOf(p.period ?? p.month ?? p.date ?? p.key);
    const sales = Number(p.sales ?? p.value ?? p.salesVolume ?? p.sales_volume);
    if (!period || !Number.isFinite(sales)) continue;
    out.push({period, sales});
  }
  // 同月去重（保留最后一条），按月份升序
  const byMonth = new Map();
  for (const p of out) byMonth.set(p.period, p);
  return [...byMonth.values()].sort((a, b) => a.period.localeCompare(b.period));
}

/**
 * 月销口径。
 * @param {object} p
 * @param {Array} p.points 趋势点
 * @param {string|Date} [p.asOf] 观察日（默认今天）
 */
export function salesCaliber({points = [], asOf = null} = {}) {
  const rows = normalizeTrendPoints(points);
  if (!rows.length) {
    return {
      ok: false,
      mtd: null,
      latestFullMonth: null,
      avg3FullMonths: null,
      recommendedMonthlySales: null,
      caliberLabel: '没有趋势数据',
      seasonality: {ok: false, level: null, monthsUsed: 0, reason: '没有趋势数据'},
      months: [],
      missing: ['trendPoints'],
      warnings: [],
    };
  }
  const current = monthOf(asOf ?? new Date());
  const mtdRow = rows.find((r) => r.period === current) ?? null;
  const full = rows.filter((r) => r.period < current);
  const latestFull = full.length ? full[full.length - 1] : null;
  const last3 = full.slice(-3);
  const avg3 = last3.length ? last3.reduce((s, r) => s + r.sales, 0) / last3.length : null;
  const seasonality = analyzeSeasonality(rows, {asOf: asOf ?? new Date()});
  const warnings = [];
  if (mtdRow && latestFull) {
    // 2026-12-10 更正两次，最后定在实测上：月序列里**当月那一格装的是"最近 30 天"，不是这个月 1 号到今天**。
    // 实测（刺绣收纳包 B0H19X9426）：月序列写 12 月 1355 件；逐日序列最近 30 天加起来 1338、31 天 1348——基本一致；
    // 而 12/01–12/10 只卖了 490–536 件。所以那格是滚动窗口，不是月内累计（先前我先写成"本月至今"、
    // 又猜成"按速度推的整月"，两次都不对，用户当场问"12 月 10 号哪来的整月数据"）。
    warnings.push(
      `当月的 ${mtdRow.sales} 件（${mtdRow.period}）是**最近 30 天**的合计，不是这个月 1 号到今天的数；完整月请看 ${latestFull.period} 的 ${latestFull.sales} 件，月内进度要看逐日序列`,
    );
  }
  if (seasonality.ok && seasonality.level === 'pulse') {
    warnings.push(
      `强季节脉冲品：峰值 ${seasonality.peak.period}（${seasonality.peak.sales} 件）是淡季中位（${seasonality.offSeasonMedian} 件）的 ${seasonality.peakToOffRatio} 倍，一年有 ${seasonality.dormantMonths} 个月近乎休眠`,
    );
  }
  if (seasonality.ok && seasonality.arrival?.missesPeak && seasonality.arrival.note) {
    warnings.push(`到仓撞淡季：${seasonality.arrival.note}`);
  }
  const recommended = avg3 ?? latestFull?.sales ?? mtdRow?.sales ?? null;
  return {
    ok: true,
    asOf: current,
    mtd: mtdRow ? {period: mtdRow.period, sales: mtdRow.sales, label: '当月那格（最近 30 天，不是月内累计）'} : null,
    latestFullMonth: latestFull ? {period: latestFull.period, sales: latestFull.sales} : null,
    avg3FullMonths: avg3 === null ? null : {value: round1(avg3), months: last3.map((r) => r.period)},
    recommendedMonthlySales: recommended === null ? null : round1(recommended),
    steadyMonthlySales: seasonality.ok ? seasonality.yearMedian : null,
    caliberLabel:
      avg3 !== null
        ? `近 ${last3.length} 个完整月均值`
        : latestFull
          ? `最近完整月 ${latestFull.period}`
          : '当月（最近 30 天，不能当完整月）',
    seasonality,
    months: rows,
    missing: [],
    warnings,
  };
}

/**
 * 同款样式走势：把多个同款 ASIN 的月销逐月相加。
 * @param {Array<{id?:string, points:Array}>} seriesList
 */
export function styleTrend(seriesList = [], {asOf = null} = {}) {
  const byMonth = new Map();
  const contributors = [];
  for (const s of seriesList ?? []) {
    const rows = normalizeTrendPoints(s?.points ?? []);
    if (!rows.length) continue;
    contributors.push({id: s.id ?? null, months: rows.length, latest: rows[rows.length - 1]});
    for (const r of rows) byMonth.set(r.period, (byMonth.get(r.period) ?? 0) + r.sales);
  }
  const months = [...byMonth.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([period, sales]) => ({period, sales: round1(sales)}));
  if (!months.length) return {ok: false, months: [], takeoffPeriod: null, growthPct: null, missing: ['seriesList']};
  const current = monthOf(asOf ?? new Date());
  const full = months.filter((m) => m.period < current);
  const latestFull = full.length ? full[full.length - 1] : null;
  const prior = latestFull ? full.filter((m) => m.period < latestFull.period).slice(-3) : [];
  const priorAvg = prior.length ? prior.reduce((s, m) => s + m.sales, 0) / prior.length : null;
  const growthPct = prevAvgToGrowth(latestFull?.sales ?? null, priorAvg);
  return {
    ok: true,
    months,
    latestFull,
    takeoffPeriod: detectTakeoff(months),
    priorAvg: priorAvg === null ? null : round1(priorAvg),
    growthPct,
    contributors,
    missing: [],
    note: '同款按月求和只是"可见样本"的走势，不是全类目需求；样本由盘点清单决定',
  };
}

function prevAvgToGrowth(latest, priorAvg) {
  if (latest === null || priorAvg === null || priorAvg === 0) return null;
  return round3(((latest - priorAvg) / priorAvg) * 100);
}

/**
 * 点火月份：某月销量 ≥ 前 3 个月均值的 1.8 倍，且之前没有更高基线。
 * 阈值 1.8 是我们的判断线（不是平台定义），用于回答"这个样式什么时候火起来的"。
 */
export function detectTakeoff(months = [], {multiple = 1.8} = {}) {
  if (!Array.isArray(months) || months.length < 2) return null;
  for (let i = 2; i < months.length; i += 1) {
    const prior = months.slice(Math.max(0, i - 3), i);
    const avg = prior.reduce((s, m) => s + m.sales, 0) / prior.length;
    if (avg > 0 && months[i].sales >= avg * multiple) return months[i].period;
  }
  return null;
}

/** 销量波动：最近完整月的变异系数（标准差/均值），用来判断"月销稳不稳" */
export function volatility(months = []) {
  const vals = months.map((m) => Number(m.sales)).filter((v) => Number.isFinite(v));
  if (vals.length < 2) return null;
  const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
  if (mean === 0) return null;
  const sd = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length);
  return round3(sd / mean);
}
