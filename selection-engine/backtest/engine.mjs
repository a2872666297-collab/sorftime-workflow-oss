// engine.mjs — 历史回测的纯函数：套门槛、算结果、扫阈值、算存活率。不联网、不读文件。
//
// 为什么要单独一套"回测"口径，而不是直接复用选品程序的判定：
//   选品程序回答"这个品现在能不能做"，回测回答"当年按这条线选出来的品，后来涨没涨"。
//   前者是横截面判断，后者要时间窗口；混在一起会把"现在的门槛"说成"历史验证过的门槛"。
//
// 口径（报告会原样引用，别只写在代码里）：
//   - 回测样本不是随机抽样：run-backtest 只对"当月月销 top N"取走势，低销品被系统性排除，
//     所以命中率回答的是"榜头这批品后来涨没涨"，不是"整个类目涨没涨"。
//   - 涨/跌按阈值算：|变化| < upPct 的算"没动"（flat），不硬塞进涨或跌。
//   - 样本 < MIN_SAMPLE 的组合一律标"样本不足"：2 个品 100% 上涨不是策略，是噪声。
//     20 是自定的经验线，不是平台口径（铁律 4：自己定的线要标出来）。
//   - 数据不足返回 {ok:false, note}，不补数、不猜：缺一个月的走势就判不了这个窗口。

/** 样本量下限：低于它只报数不排序（20 是自定经验线，不是平台规则） */
export const MIN_SAMPLE = 20;

import {nonNeg, num} from './numbers.mjs';
const round1 = (v) => (num(v) === null ? null : Math.round(v * 10) / 10);

/** yyyy-MM 是否合法；不合法返回 null（不认 "2026-13" 这种） */
export function normalizeMonth(text) {
  const s = String(text ?? '').trim();
  const m = /^(\d{4})-(\d{2})$/.exec(s);
  if (!m) return null;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return `${m[1]}-${m[2]}`;
}

/**
 * yyyy-MM 加 n 个月（n 可为负）。
 * 回测里所有"从某月往后数几个月"都走这里，避免各算各的跨年进位。
 */
export function addMonths(month, n = 0) {
  const key = normalizeMonth(month);
  if (!key) return null;
  const total = Number(key.slice(0, 4)) * 12 + (Number(key.slice(5, 7)) - 1) + Math.trunc(Number(n) || 0);
  const year = Math.floor(total / 12);
  const mm = ((total % 12) + 12) % 12;
  return `${year}-${String(mm + 1).padStart(2, '0')}`;
}

/** 取商品月销（兼容归一化后的 salesMonthly 与接口原始 monthly_sales_volume） */
const salesOf = (row) => nonNeg(row?.salesMonthly ?? row?.monthly_sales_volume);
const reviewOf = (row) => nonNeg(row?.reviewCount ?? row?.rating_count);
const starOf = (row) => {
  const n = num(row?.star ?? row?.ratings);
  return n !== null && n > 0 ? n : null;
};
const priceOf = (row) => {
  const n = num(row?.price);
  return n !== null && n > 0 ? n : null;
};

/**
 * 门槛规则表。每条写清"缺数据"和"没过线"两种说法——报告里要能看出是没采到还是真的不达标。
 * 只对 gates 里给了有限数字的键生效；null/undefined = 这条线不设。
 */
export const GATE_RULES = Object.freeze([
  {key: 'salesMin', label: '月销低于下限', missing: '月销没采到', value: salesOf, test: (v, g) => v >= g},
  {key: 'reviewMax', label: '评论数超上限', missing: '评论数没采到', value: reviewOf, test: (v, g) => v <= g},
  {key: 'starMin', label: '评分低于下限', missing: '评分没采到', value: starOf, test: (v, g) => v >= g},
  {key: 'priceMin', label: '售价低于下限', missing: '售价没采到', value: priceOf, test: (v, g) => v >= g},
  {key: 'priceMax', label: '售价超上限', missing: '售价没采到', value: priceOf, test: (v, g) => v <= g},
  {
    key: 'revenueMin',
    label: '月销售额低于下限',
    missing: '月销售额算不了（售价或月销没采到）',
    value: (row) => {
      const p = priceOf(row);
      const s = salesOf(row);
      return p !== null && s !== null ? p * s : null;
    },
    test: (v, g) => v >= g,
  },
]);

/**
 * 套门槛。
 * @param {Array<object>} rows 商品行（salesMonthly / reviewCount / star / price；也认接口原始字段名）
 * @param {object} gates {salesMin, reviewMax, starMin, priceMin, priceMax, revenueMin}
 * @returns {{pass:Array<object>, passCount:number, total:number, fail:Record<string,number>, rows:Array<object>}}
 *   pass=通过的行（已附 gatePass / gateFail）；fail=按原因计数（一行同一原因只计一次）；
 *   rows=全部行（每条都带结论，报告可以直接列"为什么没过"）。
 */
export function applyGates(rows, gates = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const fail = {};
  const pass = [];
  const annotated = [];
  for (const row of list) {
    const reasons = new Set();
    for (const rule of GATE_RULES) {
      const limit = num(gates?.[rule.key]);
      if (limit === null) continue;
      const value = rule.value(row);
      if (value === null) reasons.add(rule.missing);
      else if (!rule.test(value, limit)) reasons.add(rule.label);
    }
    const gateFail = [...reasons];
    const item = {...row, gatePass: gateFail.length === 0, gateFail};
    annotated.push(item);
    if (item.gatePass) pass.push(item);
    for (const reason of gateFail) fail[reason] = (fail[reason] ?? 0) + 1;
  }
  return {pass, passCount: pass.length, total: list.length, fail, rows: annotated};
}

/** 中位数（偶数个取中间两个的平均）；空数组返回 null */
function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * 看一个窗口的结果：从 startMonth 起连续 months 个月，首末变化 / 平均月值 / 最大回撤。
 *
 * 窗口按"日历月连续"算：缺任何一个月就返回 {ok:false}，不去拿相邻月顶替。
 * 最大回撤是窗口内"从阶段最高点跌下来的最大幅度"（负数或 0），不是首末差。
 *
 * @param {Array<{month?:string, period?:string, value?:number, sales?:number}>} points 走势点（-1/负数已在解析层跳过）
 * @param {{startMonth:string, months?:number}} opts
 * @returns {{ok:boolean, startMonth:string, endMonth?:string, months:number, window?:Array, first?:number,
 *   last?:number, changePct?:number, avgMonthly?:number, maxDrawdownPct?:number, note:string|null}}
 */
export function measureOutcome(points, {startMonth, months = 3} = {}) {
  const need = num(months);
  const start = normalizeMonth(startMonth);
  if (!start)
    return {
      ok: false,
      startMonth: null,
      months: Number.isFinite(need) ? need : 0,
      note: `起点月份不合法：${startMonth}（要 yyyy-MM）`,
    };
  if (!Number.isInteger(need) || need < 2)
    return {ok: false, startMonth: start, months: need, note: `窗口至少要 2 个月，收到 ${months}`};

  const byMonth = new Map();
  for (const p of Array.isArray(points) ? points : []) {
    const month = normalizeMonth(p?.month ?? p?.period);
    const value = nonNeg(p?.value ?? p?.sales);
    // 同月重复取最后一条：接口按时间给序列，后者更新
    if (month && value !== null) byMonth.set(month, value);
  }

  const window = [];
  const missing = [];
  for (let i = 0; i < need; i += 1) {
    const month = addMonths(start, i);
    if (byMonth.has(month)) window.push({month, value: byMonth.get(month)});
    else missing.push(month);
  }
  if (missing.length) {
    return {ok: false, startMonth: start, months: need, note: `走势缺 ${missing.join('、')}，不满 ${need} 个月，不猜`};
  }

  const first = window[0].value;
  const last = window[window.length - 1].value;
  if (!(first > 0)) {
    return {
      ok: false,
      startMonth: start,
      months: need,
      window,
      first,
      last,
      note: `起点 ${start} 的值是 ${first}，算不了变化百分比`,
    };
  }
  const values = window.map((p) => p.value);
  const avgMonthly = values.reduce((a, b) => a + b, 0) / values.length;
  let peak = values[0];
  let drawdown = 0;
  for (const v of values) {
    if (v > peak) peak = v;
    const dd = ((v - peak) / peak) * 100;
    if (dd < drawdown) drawdown = dd;
  }
  return {
    ok: true,
    startMonth: start,
    endMonth: window[window.length - 1].month,
    months: need,
    window,
    first,
    last,
    changePct: round1(((last - first) / first) * 100),
    avgMonthly: round1(avgMonthly),
    maxDrawdownPct: round1(drawdown),
    note: null,
  };
}

/**
 * 命中率。涨 = 变化 ≥ upPct；跌 = 变化 ≤ −upPct（先判涨，避免 upPct=0 时 0 同时算涨跌）；
 * 其余算"没动"（flat 不是严格 0，是没超过线）。
 * @param {Array<{changePct:number}>} records
 * @param {{upPct?:number}} [opts]
 */
export function computeHitRate(records, {upPct = 20} = {}) {
  const list = Array.isArray(records) ? records : [];
  const changes = list.map((r) => num(r?.changePct)).filter((v) => v !== null);
  const n = changes.length;
  const threshold = num(upPct) ?? 20;
  if (!n) {
    return {
      n: 0,
      up: 0,
      down: 0,
      flat: 0,
      upRate: null,
      downRate: null,
      avgChangePct: null,
      medianChangePct: null,
      upPct: threshold,
      insufficient: true,
      note: '没有可用的变化值，算不了命中率',
    };
  }
  const up = changes.filter((v) => v >= threshold).length;
  const down = changes.filter((v) => v < threshold && v <= -threshold).length;
  const flat = n - up - down;
  return {
    n,
    up,
    down,
    flat,
    upRate: round1((up / n) * 100),
    downRate: round1((down / n) * 100),
    avgChangePct: round1(changes.reduce((a, b) => a + b, 0) / n),
    medianChangePct: round1(median(changes)),
    upPct: threshold,
    insufficient: n < MIN_SAMPLE,
    note: n < MIN_SAMPLE ? `样本不足（n=${n} < ${MIN_SAMPLE}）` : null,
  };
}

/**
 * 跑赢同池中位数（2026-12-02 加的第二个效标）。
 *
 * 为什么加：拿"月销涨 ≥20%"当效标时，池子自己只有 15% 做得到（对照组实测），
 * 这个尺子天然极难达成——判据再好也显不出来。换成"跑赢同池中位数"，
 * 基准率天然是 50%：判据组明显高于 50% 才说明它真有区分力，接近 50% 就是没区分力。
 *
 * @param {Array<{changePct:number}>} records
 * @param {{baselinePct?:number}} [opts] baselinePct = 对照组（同池全体）的中位变化
 */
export function computeBeatRate(records, {baselinePct = null} = {}) {
  const list = Array.isArray(records) ? records : [];
  const changes = list.map((r) => num(r?.changePct)).filter((v) => v !== null);
  const n = changes.length;
  const base = num(baselinePct);
  if (base === null) {
    return {
      n,
      beat: 0,
      beatRate: null,
      baselinePct: null,
      insufficient: true,
      note: '对照组中位数没算出来，这个效标用不了',
    };
  }
  if (!n) {
    return {n: 0, beat: 0, beatRate: null, baselinePct: base, insufficient: true, note: '没有可用的变化值'};
  }
  const beat = changes.filter((v) => v > base).length;
  return {
    n,
    beat,
    beatRate: round1((beat / n) * 100),
    baselinePct: base,
    insufficient: n < MIN_SAMPLE,
    note: n < MIN_SAMPLE ? `样本不足（n=${n} < ${MIN_SAMPLE}）` : null,
  };
}

/** 取维度的候选值：数组按原样；单值包一层；没给就用固定值（null=这条线不设） */
function axisOf(value, fixed = null) {
  const raw = value === undefined ? [fixed] : Array.isArray(value) ? value : [value];
  const out = [];
  for (const v of raw) {
    const n = v === null || v === undefined || v === '' ? null : num(v);
    if (v !== null && v !== undefined && v !== '' && n === null) continue; // 认不出的值不塞进网格
    if (!out.includes(n)) out.push(n);
  }
  return out.length ? out : [null];
}

/**
 * 阈值扫描：对 grid 的每一组合套 applyGates，再用有走势的结果算命中率，按 upRate 排序。
 *
 * 排序规则：**样本足的排前面**，再按 upRate 降序、有效样本降序。
 * 为什么不严格按 upRate 排：2 个品 100% 上涨会顶掉 18 个品 70% 上涨，那是噪声不是策略。
 * 样本不足的行不隐藏，放表尾并标 note，报告里单独提醒。
 *
 * @param {Array<object>} pool 商品行
 * @param {Map<string,{ok:boolean, changePct?:number, note?:string}>|Record<string,object>} outcomes ASIN → 结果
 * @param {{salesMin?:number|number[], reviewMax?:number|number[], priceMin?:number|number[], base?:object}} grid
 * @returns {Array<object>} 每行：{gates, passCount, withOutcome, up, down, flat, upRate, downRate,
 *   avgChangePct, medianChangePct, insufficient, note}
 */
export function sweepThresholds(pool, outcomes, grid = {}) {
  const rows = Array.isArray(pool) ? pool : [];
  const lookup = outcomes instanceof Map ? (asin) => outcomes.get(asin) : (asin) => outcomes?.[asin];
  const base = grid?.base ?? {};
  const salesAxis = axisOf(grid?.salesMin, base?.salesMin);
  const reviewAxis = axisOf(grid?.reviewMax, base?.reviewMax);
  const priceAxis = axisOf(grid?.priceMin, base?.priceMin);

  const table = [];
  for (const salesMin of salesAxis) {
    for (const reviewMax of reviewAxis) {
      for (const priceMin of priceAxis) {
        const gates = {...base};
        // 扫描轴显式覆盖 base；值为 null 表示这条线不设（不是"用 base 的值"）
        gates.salesMin = salesMin;
        gates.reviewMax = reviewMax;
        gates.priceMin = priceMin;
        const gated = applyGates(rows, gates);
        const records = [];
        for (const row of gated.pass) {
          const outcome = lookup(row?.asin);
          const changePct = num(outcome?.changePct);
          if (outcome?.ok && changePct !== null) records.push({asin: row.asin, changePct});
        }
        const hit = computeHitRate(records);
        table.push({
          gates: Object.freeze(gates),
          passCount: gated.passCount,
          withOutcome: hit.n,
          up: hit.up,
          down: hit.down,
          flat: hit.flat,
          upRate: hit.upRate,
          downRate: hit.downRate,
          avgChangePct: hit.avgChangePct,
          medianChangePct: hit.medianChangePct,
          insufficient: hit.insufficient,
          note: hit.insufficient ? hit.note : null,
        });
      }
    }
  }
  table.sort((a, b) => {
    if (a.insufficient !== b.insufficient) return a.insufficient ? 1 : -1;
    const rate = (b.upRate ?? -Infinity) - (a.upRate ?? -Infinity);
    if (rate) return rate;
    const n = b.withOutcome - a.withOutcome;
    if (n) return n;
    return (b.avgChangePct ?? -Infinity) - (a.avgChangePct ?? -Infinity);
  });
  return table;
}

/**
 * 存活率：上期榜里有多少还在下期榜。
 * 传 ASIN 数组或 Set 都行；重复 ASIN 去重（一个品只算一次）。
 * rate 是百分数；上期为空返回 null，不写 0——"没有样本"和"全掉榜"是两回事。
 */
export function survivalRate(prevTop, nextTop) {
  const prev = [
    ...new Set(
      (Array.isArray(prevTop) ? prevTop : [...(prevTop ?? [])]).map((x) => String(x ?? '').trim()).filter(Boolean),
    ),
  ];
  const next = new Set(
    (Array.isArray(nextTop) ? nextTop : [...(nextTop ?? [])]).map((x) => String(x ?? '').trim()).filter(Boolean),
  );
  const kept = prev.filter((asin) => next.has(asin)).length;
  const total = prev.length;
  return {kept, total, rate: total ? round1((kept / total) * 100) : null};
}

/** 按月销降序取 top N；月销缺失的排最后（不当 0 参与排序） */
export function rankTopBySales(rows, n = 50) {
  const list = Array.isArray(rows) ? [...rows] : [];
  const key = (row) => {
    const s = salesOf(row);
    return s === null ? -Infinity : s;
  };
  list.sort((a, b) => key(b) - key(a));
  const take = Number.isFinite(Number(n)) ? Math.max(0, Math.trunc(Number(n))) : list.length;
  return list.slice(0, take);
}
