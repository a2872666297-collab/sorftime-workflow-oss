// trends.mjs — 时间轴事实（纯函数）：日销快照趋势 + 类目走势。
//
// 口径（必须写清，否则报告会骗人）：
//   - `AsinSalesVolume` 返回的是**每天记录的一条月销/周销快照**，不是"当天卖了多少件"。
//     所以 14 天变化只能叫「月销快照变化」，不能叫「近 14 天卖出多少」。
//   - 月销低于 minUnits 的品，百分比没有统计意义：3 单变 3.5 单就是 +17%。
//     样本不够就返回 ok:false，报告写"样本不足"，不硬算。
//   - 类目走势用月序列：最近 N 个月均值 vs 前 N 个月均值。只有跌幅到"腰斩级"才判退潮，
//     一般下滑只标"在缩"，因为季节品连跌三个月很正常。
//
// 阈值是我们自己定的（铁律 4：自己定的线要标出来），不是平台口径。

import {analyzeSeasonality} from '../../economics/sales-caliber.mjs';

export const TREND_THRESHOLDS = Object.freeze({
  days: 14,
  minUnits: 30,
  restockDropPct: -10,
  categoryMonths: 3,
  ebbWarnPct: -20,
  ebbSeverePct: -40,
  basis:
    '日销快照窗口 14 天、最小样本 30 件、补货嫌疑 -10%、类目 3 个月对比、退潮 -40%——都是本项目自定的经验线，不是平台规则；可用参数改',
});

const dayMs = 24 * 3600 * 1000;
const parseDay = (s) => {
  const t = Date.parse(`${String(s).slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(t) ? t : null;
};

/**
 * 月销（或周销）快照的趋势：最新一条 vs 窗口起点之前最近的一条。
 * @param {Array<{date:string, sales:number|null, kind?:string}>} points
 * @param {{days?:number, minUnits?:number, kind?:'monthly'|'weekly'}} [opts]
 */
export function dailySnapshotTrend(
  points,
  {days = TREND_THRESHOLDS.days, minUnits = TREND_THRESHOLDS.minUnits, kind = 'monthly'} = {},
) {
  const all = (Array.isArray(points) ? points : [])
    .filter((p) => p && p.date && Number.isFinite(Number(p.sales)) && (!p.kind || p.kind === kind))
    .map((p) => ({date: String(p.date).slice(0, 10), sales: Number(p.sales), t: parseDay(p.date)}))
    .filter((p) => p.t !== null)
    .sort((a, b) => a.t - b.t);
  if (all.length < 2) return {ok: false, pct: null, days, note: '快照点不足 2 个，判断不了趋势'};

  const latest = all[all.length - 1];
  const cutoff = latest.t - days * dayMs;
  // 取"窗口起点及之前最近的一条"；没有就说明历史不够一个窗口
  const prior = [...all].reverse().find((p) => p.t <= cutoff) ?? null;
  if (!prior) return {ok: false, pct: null, days, note: `历史不足 ${days} 天，判断不了趋势`};
  if (latest.sales < minUnits || prior.sales < minUnits) {
    return {
      ok: false,
      pct: null,
      days,
      note: `样本不足（最新快照 ${latest.sales} 件 / 起点 ${prior.sales} 件，低于 ${minUnits} 件不判百分比）`,
    };
  }
  const pct = Math.round(((latest.sales - prior.sales) / prior.sales) * 1000) / 10;
  return {
    ok: true,
    pct,
    days,
    unit: kind === 'monthly' ? '月销快照' : '周销快照',
    latest: latest.sales,
    prior: prior.sales,
    fromDate: prior.date,
    toDate: latest.date,
    note: null,
  };
}

/**
 * 类目走势：月序列，最近 N 个月均值 vs 前 N 个月均值。
 * @param {Array<{period:string, value:number}>} points  period 形如 2026-11
 */
export function categoryTrend(
  points,
  {
    months = TREND_THRESHOLDS.categoryMonths,
    warnPct = TREND_THRESHOLDS.ebbWarnPct,
    severePct = TREND_THRESHOLDS.ebbSeverePct,
    asOf = null,
    leadMonths = 2,
  } = {},
) {
  const rows = (Array.isArray(points) ? points : [])
    .map((p) => {
      const m = /^(\d{4})-(\d{2})$/.exec(String(p?.period ?? ''));
      const value = Number(p?.value);
      if (!m || !Number.isFinite(value) || value < 0) return null;
      return {period: String(p.period), value, key: Number(m[1]) * 12 + Number(m[2])};
    })
    .filter(Boolean)
    .sort((a, b) => a.key - b.key);
  if (rows.length < months * 2) {
    return {
      ok: false,
      pct: null,
      months,
      seasonality: {ok: false, level: null, monthsUsed: rows.length, reason: '月序列不足'},
      note: `月序列只有 ${rows.length} 个点，不足 ${months * 2} 个，判断不了`,
    };
  }
  const recent = rows.slice(-months);
  const prior = rows.slice(-months * 2, -months);
  const avg = (xs) => xs.reduce((n, x) => n + x.value, 0) / xs.length;
  const r = avg(recent);
  const p = avg(prior);
  if (p <= 0)
    return {
      ok: false,
      pct: null,
      months,
      seasonality: {ok: false, level: null, monthsUsed: rows.length, reason: '前段均值为 0'},
      note: '前一段均值为 0，算不了变化',
    };
  const pct = Math.round(((r - p) / p) * 1000) / 10;
  // 同一组已拉下来的类目月序列顺手算季节峰谷比与到仓时机（0 额外调用）
  const seasonality = analyzeSeasonality(
    rows.map((x) => ({period: x.period, sales: x.value})),
    {asOf, includeLatest: true, leadMonths},
  );
  return {
    ok: true,
    pct,
    months,
    recentAvg: Math.round(r),
    priorAvg: Math.round(p),
    fromPeriod: prior[0]?.period ?? null,
    toPeriod: recent[recent.length - 1]?.period ?? null,
    down: pct < 0,
    warn: pct <= warnPct,
    severe: pct <= severePct,
    seasonality,
    note: null,
  };
}

/** 报告里的一句话（没有数据也要说清为什么没有） */
export function trendLine(t, {kind = 'product'} = {}) {
  if (!t) return null;
  if (!t.ok) return `${kind === 'market' ? '类目走势' : '日销快照'}：判不了（${t.note}）`;
  if (kind === 'market') {
    const s = t.seasonality;
    const seasonPart =
      s?.ok && s.level !== 'steady'
        ? `；${s.level === 'pulse' ? '强季节脉冲' : '季节波动'}（峰谷比 ${s.peakToOffRatio}x${s.arrival?.missesPeak ? `，预计 ${s.arrival.arrivalMonth} 月到仓撞淡季` : ''}）`
        : '';
    return `类目近 ${t.months} 个月 ${t.pct > 0 ? '+' : ''}${t.pct}%${t.severe ? '，判退潮' : t.warn ? '，在缩' : '，平稳'}${seasonPart}`;
  }
  return `${t.unit}近 ${t.days} 天 ${t.pct > 0 ? '+' : ''}${t.pct}%（${t.fromDate} → ${t.toDate}）`;
}
