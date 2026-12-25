// sales-history.mjs — ASIN 销量窗口（阶段 2，2026-12-23 实测后定稿；经独立评审修订）
//
// 实测（3 个 ASIN，CLI AsinSalesVolume，5 积分/次）：返回的是近 21–29 天里逐日的"月销披露快照"
// （{date, sales, type=2}），不是每日销量、也不是历史月序列——同一个值随日期在 50/100 间跳。
// 不能把条目相加当日销/30 天销量（会把同一个月度量重复累加，严重虚高）；
// 只能取最新一条做"官方披露月销"对照（样本：B07=50、B0GY=50、B0BVV=100，与榜行 106/177–201/149 差异大）。
// 所以 30/90/180 天需求窗口改由已落盘趋势月序列推（0 额外积分），并与主表月销保持同一数据源：
//   · 多子体（p.salesChild 存在，主表月销取代表子体）→ 优先 salesChild.trend.points（variation_sales_trend），
//     label 带代表子体 ASIN；代表子体序列缺失时不拿父体 trendPoints 顶替（避免与主表月销不同源）。
//   · 单品（无 p.salesChild）→ pick.trendPoints（product_trend SalesVolume）。
// 口径（自定，非平台官方日销）：
//   · 以观察日 asOf 所在月为观察月；当月那一格是滚动 30 天，不当完整月，只取 period < 观察月的完整月；
//   · 最近完整月（≈近 30 天）= 观察月前一个日历月；近 90 天 = 前 1–3 个日历月合计；近 180 天 = 前 1–6 个日历月合计；
//   · 窗口内日历月必须连续齐全：缺任何一个月（或序列过旧止于更早月份）都写"缺"并列出实有 periods / 缺月，不拿更早月份凑数；
//   · 负值与哨兵（-1、-9999 等）先剔除再算，0 是真零；
//   · 近 3 月 vs 前 3 月：需近 6 个日历月连续齐全；前 3 月合计为 0 时涨幅算不出，文案与"不足 6 个月"分开写；
//   · asOf 非法时全部窗口写缺，不把当月滚动格当完整月；本表只作展示参考，不进硬门/排序。
import {monthOf, normalizeTrendPoints} from '../../economics/sales-caliber.mjs';

const round1 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

/** 日历月平移（纯整数运算，不涉时区）：shiftMonth('2026-01', -1) → '2025-12' */
function shiftMonth(period, delta) {
  const y = Number(String(period).slice(0, 4));
  const m = Number(String(period).slice(5, 7));
  if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) return null;
  const total = y * 12 + (m - 1) + delta;
  const ny = Math.floor(total / 12);
  const nm = (((total % 12) + 12) % 12) + 1;
  return `${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}`;
}

/** 窗口应含的日历月列表（endBack=1 表示窗口最晚一个月是观察月的前一个日历月） */
function expectedPeriods(current, endBack, count) {
  const out = [];
  for (let i = 0; i < count; i += 1) out.push(shiftMonth(current, -(endBack + count - 1 - i)));
  return out;
}

/** 取这个候选可用的月销序列（与主表月销同源，并标明来源） */
export function seriesOfPick(p = {}) {
  if (p?.salesChild) {
    const childAsin = p.salesChild.asin ?? p.salesChild.trend?.asin ?? null;
    const label = childAsin ? `代表子体月销序列（${childAsin}）` : '代表子体月销序列';
    const childPoints = p.salesChild.trend?.points;
    return {
      source: 'variation_sales_trend',
      label,
      childAsin,
      points: Array.isArray(childPoints) ? childPoints : [],
    };
  }
  if (Array.isArray(p?.trendPoints) && p.trendPoints.length) {
    return {source: 'product_trend', label: '单品月销序列', childAsin: null, points: p.trendPoints};
  }
  return {source: null, label: '缺（此候选没落盘月销序列）', childAsin: null, points: []};
}

/** 按观察月回溯的连续日历月窗口统计（缺月不硬凑、不算部分合计） */
function windowStat(byPeriod, current, endBack, count, latestDataPeriod) {
  const expected = expectedPeriods(current, endBack, count);
  const havePeriods = expected.filter((p) => byPeriod.has(p));
  const missingPeriods = expected.filter((p) => !byPeriod.has(p));
  const span = expected[0] === expected[count - 1] ? expected[0] : `${expected[0]}–${expected[count - 1]}`;
  if (!missingPeriods.length) {
    const sum = round1(havePeriods.reduce((s, p) => s + byPeriod.get(p).sales, 0));
    return {
      ok: true,
      have: count,
      need: count,
      sum,
      avg: round1(sum / count),
      period: expected[count - 1],
      periods: expected,
      missingPeriods: [],
      why: null,
    };
  }
  let why;
  if (havePeriods.length) {
    why = `缺（${span} 只有 ${havePeriods.length}/${count} 个完整月，缺 ${missingPeriods.join('、')}）`;
  } else if (count === 1) {
    why = `缺（最近完整月 ${expected[0]} 无数据${latestDataPeriod ? `，序列止于 ${latestDataPeriod}` : ''}）`;
  } else {
    why = `缺（近 ${count} 个完整月 ${span} 无数据${latestDataPeriod ? `，序列止于 ${latestDataPeriod}` : ''}）`;
  }
  return {
    ok: false,
    have: havePeriods.length,
    need: count,
    sum: null,
    avg: null,
    period: expected[count - 1],
    periods: havePeriods,
    missingPeriods,
    why,
  };
}

/**
 * 由趋势月序列推算 ASIN 销量窗口（纯函数，0 积分）。
 * @param {object} p 候选（多子体读 salesChild.trend.points，单品读 trendPoints）
 * @param {{asOf?:string|Date|null}} [opts]
 */
export function salesHistoryOf(p = {}, {asOf = null} = {}) {
  const {source, label, childAsin, points} = seriesOfPick(p);
  const normalized = normalizeTrendPoints(points);
  // 哨兵（-1 / -9999）与负值一律剔除，不当 0 也不参与合计
  const valid = normalized.filter((r) => r.sales >= 0);
  const droppedPoints = normalized.length - valid.length;
  const currentRaw = monthOf(asOf ?? new Date());
  const current = typeof currentRaw === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(currentRaw) ? currentRaw : null;
  const base = {
    source,
    label,
    childAsin,
    asOfMonth: current,
    months: valid.length,
    droppedPoints,
    basis:
      '自定口径：以观察月往前回推日历月，不含当月滚动格；最近完整月=观察月前一日历月（≈近30天），近90/180天=前1–3/1–6个日历月合计且须连续齐全，缺月写缺；剔除负值/哨兵；非平台官方日销；仅展示参考，不进硬门/排序',
  };
  if (!valid.length || !current) {
    const missing = !current
      ? `缺（观察日 asOf 无效：${String(asOf ?? '')}，无法界定完整月）`
      : droppedPoints > 0
        ? `缺（没有有效非负月销序列，已剔除负值/哨兵 ${droppedPoints} 个点）`
        : source === 'variation_sales_trend'
          ? '缺（代表子体月销序列未落盘，不用父体序列顶替）'
          : '缺（没有月销序列：旧轮未落盘或接口没返回）';
    return {
      ...base,
      ok: false,
      missing,
      fullMonths: 0,
      latestFull: null,
      w30: null,
      w90: null,
      w180: null,
      trendPct: null,
      trendWhy: current ? '缺（无有效月销序列）' : '缺（观察日无效）',
    };
  }
  // 当月那一格是滚动 30 天，未来月也不算完整月
  const full = valid.filter((r) => r.period < current);
  const byPeriod = new Map(full.map((r) => [r.period, r]));
  const latest = full.length ? full[full.length - 1] : null;
  const latestDataPeriod = latest ? latest.period : null;
  const w30 = windowStat(byPeriod, current, 1, 1, latestDataPeriod);
  const w90 = windowStat(byPeriod, current, 1, 3, latestDataPeriod);
  const w180 = windowStat(byPeriod, current, 1, 6, latestDataPeriod);
  const prev3 = windowStat(byPeriod, current, 4, 3, latestDataPeriod);
  const last6Periods = expectedPeriods(current, 1, 6);
  const have6 = last6Periods.filter((m) => byPeriod.has(m)).length;

  let trendPct = null;
  let trendWhy = null;
  if (w90.ok && prev3.ok) {
    if (prev3.sum > 0) {
      trendPct = round1(((w90.sum - prev3.sum) / prev3.sum) * 100);
    } else {
      trendWhy = '缺（前 3 个完整月销量合计为 0，涨幅算不出）';
    }
  } else {
    trendWhy = `缺（近 6 个完整月需连续到 ${last6Periods[last6Periods.length - 1]}，窗口内只有 ${have6}/6 个）`;
  }

  return {
    ...base,
    ok: true,
    fullMonths: full.length,
    latestFull: latest ? {period: latest.period, sales: latest.sales} : null,
    w30,
    w90,
    w180,
    trendPct,
    trendWhy,
  };
}

/** 给候选挂 salesHistory（JSON 与报告同源）；旧轮无序列时标缺不报错 */
export function attachSalesHistory(list = [], opts = {}) {
  for (const p of Array.isArray(list) ? list : []) {
    if (!p || typeof p !== 'object') continue;
    p.salesHistory = salesHistoryOf(p, opts);
  }
  return list;
}

const cellOf = (w, fallback = '缺') => {
  if (!w) return fallback;
  if (!w.ok) return w.why ?? fallback;
  return w.need === 1 ? `${w.sum} 件（${w.period}）` : `${w.sum} 件（月均 ${w.avg}）`;
};

/**
 * 报告小节：ASIN 销量窗口表（对有月销序列来源的候选渲染；全无序列来源返回 []，混合时脚注写略过数）
 * @param {Array} picks
 * @param {{asOf?:string|Date|null}} [opts]
 * @returns {string[]}
 */
export function salesHistoryLines(picks = [], opts = {}) {
  const rows = [];
  let skipped = 0;
  for (const p of Array.isArray(picks) ? picks : []) {
    const h = p?.salesHistory ?? salesHistoryOf(p, opts);
    if (!h?.source) {
      skipped += 1; // 旧数据完全没序列来源：不渲染空行，但在脚注交代略过数量
      continue;
    }
    const fallback = h.missing ?? '缺';
    const w30 = cellOf(h.w30, fallback);
    const w90 = cellOf(h.w90, fallback);
    const w180 = cellOf(h.w180, fallback);
    const trend =
      h.trendPct === null || h.trendPct === undefined
        ? (h.trendWhy ?? '缺')
        : `${h.trendPct > 0 ? '+' : ''}${h.trendPct}%`;
    rows.push(
      `| ${p.asin ?? '缺'} | ${h.label ?? '缺'} | ${h.fullMonths ?? 0} | ${w30} | ${w90} | ${w180} | ${trend} |`,
    );
  }
  if (!rows.length) return [];
  const lines = [
    '',
    '**ASIN 销量窗口（由趋势月序列推算，自定口径；非平台官方日销；仅展示参考，不进门槛/排序）**：',
    '',
    '| ASIN | 序列来源 | 完整月数 | 最近完整月（观察月前一月≈30 天） | 近 90 天累计（月均） | 近 180 天累计（月均） | 近 3 月 vs 前 3 月 |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
    ...rows,
    '',
    '> 口径：以观察日所在月为界，不含当月滚动格；最近完整月 = 观察月前一个日历月，近 90/180 天 = 观察月前 1–3 / 1–6 个日历月合计，须日历月连续齐全，缺月或序列过旧写缺并列出实有月份，不拿更早月份凑数、不补 0；多子体与主表月销同源取代表子体序列；负值/哨兵已剔除。近 3 月 vs 前 3 月需近 6 个完整月连续齐全且前 3 月合计 >0。CLI `AsinSalesVolume` 经 2026-12-23 实测是逐日的"月销披露快照"（5 积分/次），不可相加，仅作官方披露月销对照。',
  ];
  if (skipped > 0) {
    lines.push(`> 另有 ${skipped} 个候选未落盘月销序列（多为旧轮数据），已略过未列入上表，其销量窗口为「缺」而非 0。`);
  }
  return lines;
}
