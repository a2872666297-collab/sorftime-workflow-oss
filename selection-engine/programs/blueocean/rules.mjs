// blueocean/rules.mjs — 蓝海选品的纯判定层（不调接口，可离线测）
//
// 为什么单独一层：2026-12-09 那轮失败，代码没坏、逻辑坏了——"品只从隐赚榜来"配"不验类目"，
// 出来的全是便宜日用品。判定层能测，才有办法在下一次改阈值时立刻看出"哪些品会因此进出"。
//
// 口径（都是自定线，参数可改）：
//   · 类目在涨：最近完整月 vs 去年同月（同比）。**不许用环比**——10–12 月旺季会把所有类目抬起来，
//     2026-12-10 实测：可穿毯子环比 +252%、同比只有 +11%。
//   · 当月数据不完整：真跑日所在月必须剔除，否则所有类目看起来都在暴跌。
//   · 集中度：前三产品份额。行业常见线是 40%，这里默认 50%（更松，留给参数改）。
//   · 进入余量：评论 ≤500 的品占类目月销的百分比（category_report 的 ratings_list 现算）。
//     <10% 视为被老品焊死。
//   · 品级：评论 ≤1000、月销 ≥100 不设上限（>3000 打标签交竞争结构参考）、评分 ≥3.8、售价 25–60、上架 ≤24 个月硬门（2026-12-23 恢复卖家定死线）；排除已知大牌。
//     爆款处理口径（2026-12-23 用户确认）：月销 >3000 默认不硬淘汰，打标签并自动做类目竞争结构参考。

export const BLUEOCEAN_RULES_AS_OF = '2026-12-09';
export const BLUEOCEAN_RULES_VERSION = 1;
/**
 * 节日词（2026-12-10 补）：新品上架不足 9 个月，季节判不了——圣诞抱枕套上架 2 个月，
 * 正好卡在节日前，数据上完全看不出它是季节品。词面是唯一还能用的证据。
 * 现行行为（2026-12-10 更正，原文写"只降级"是错的）：**标题命中就不进候选**。
 * 理由：词面是唯一证据的情况下，"降级"等于没处理——它照样能排到前面去。
 * 专门做节日品是卖家的选择，但那个不该叫"蓝海"，也不该混进这份候选里。
 */
export const FESTIVAL_WORDS = Object.freeze([
  'christmas',
  'xmas',
  'halloween',
  'thanksgiving',
  'easter',
  'valentine',
  'st. patrick',
  'st patrick',
  '4th of july',
  'fourth of july',
  'patriotic',
  'memorial day',
  'labor day',
  'new year',
  'black friday',
  'cyber monday',
  'prime day',
  'back to school',
  'hanukkah',
  'kwanzaa',
  'diwali',
  'ramadan',
  'gingerbread',
  'snowman',
  'santa ',
  'reindeer',
  'pumpkin',
  'turkey day',
]);
/** 标题里命中哪个节日词（返回命中的词，没有返回 null） */
export function festivalOf(text) {
  const s = String(text ?? '').toLowerCase();
  return FESTIVAL_WORDS.find((w) => s.includes(w)) ?? null;
}
export const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[%,$]/g, ''));
  return Number.isFinite(n) ? n : null;
};
/** yyyyMM（北京时间当月），用于剔除不完整月 */
export function currentYearMonth(now = new Date()) {
  const d = new Date(now.getTime() + 8 * 3600 * 1000);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
/**
 * category_trend 回包 → 走势指标。
 * 回包是扁平数组：[yyyyMM, value, yyyyMM, value, ...]（2026-12-10 实测，不是对象数组）。
 * @returns {{ok:boolean, points:number, lastPeriod:string|null, lastValue:number|null,
 *            last3Avg:number|null, prev3Avg:number|null, yoy:number|null, qoq:number|null,
 *            series:string, droppedCurrent:boolean}}
 */
export function parseCategoryTrend(raw, {now = new Date()} = {}) {
  const flat = Array.isArray(raw?.data) ? raw.data : Array.isArray(raw) ? raw : [];
  const pts = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const period = String(flat[i] ?? '');
    const value = num(flat[i + 1]);
    if (/^\d{6}$/.test(period) && value !== null) pts.push({period, value});
  }
  const nowYm = currentYearMonth(now);
  // 按时间排一次：回包实测是有序的，但排序不花钱，能挡掉接口哪天返回乱序
  const complete = pts.filter((p) => p.period < nowYm).sort((a, b) => a.period.localeCompare(b.period));
  const droppedCurrent = complete.length !== pts.length;
  const avg = (a) => (a.length ? Math.round(a.reduce((s, x) => s + x.value, 0) / a.length) : null);
  const last = complete.at(-1) ?? null;
  const prevYear = last
    ? complete.find((p) => p.period === `${Number(last.period.slice(0, 4)) - 1}${last.period.slice(4)}`)
    : null;
  const last3Avg = avg(complete.slice(-3));
  const prev3Avg = avg(complete.slice(-6, -3));
  return {
    ok: complete.length > 0,
    points: complete.length,
    seriesPoints: complete,
    lastPeriod: last?.period ?? null,
    lastValue: last?.value ?? null,
    last3Avg,
    prev3Avg,
    yoy:
      last && prevYear && prevYear.value
        ? Math.round(((last.value - prevYear.value) / prevYear.value) * 1000) / 10
        : null,
    qoq: last3Avg !== null && prev3Avg ? Math.round(((last3Avg - prev3Avg) / prev3Avg) * 1000) / 10 : null,
    series: complete.map((x) => `${x.period}=${x.value}`).join(' '),
    droppedCurrent,
  };
}
/**
 * 季节强度：从月度序列算"峰值 / 淡季中位"和休眠月数。
 * 为什么必须有这一条（2026-12-10 真跑）：应急保温毯类目同比 +102%，看着最像蓝海；
 * 深挖一算，峰值 11 月 1943 件是淡季中位 57 件的 34 倍、一年 9 个月近乎休眠，
 * 备货海运 2 个月到仓正好撞 2 月淡季——那不是蓝海，是季节性脉冲。
 * 口径与 planning-lead-times 的季节判断一致：峰值÷淡季中位 ≥5 倍，或一年 ≥5 个月休眠 → 强脉冲。
 */
export function seasonalityOf(
  complete = [],
  {ratioThreshold = 5, dormantMonthsThreshold = 5, dormantRatio = 0.15, dormantFloor = 10} = {},
) {
  const vals = (complete ?? []).map((p) => Number(p?.value)).filter((v) => Number.isFinite(v) && v > 0);
  if (vals.length < 9) return {ok: false, note: '完整月不足 9 个，判不了季节性'};
  const sorted = [...vals].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const peak = Math.max(...vals);
  const cutoff = Math.max(peak * dormantRatio, dormantFloor);
  const dormantMonths = vals.filter((v) => v <= cutoff).length;
  const ratio = median > 0 ? Math.round((peak / median) * 10) / 10 : null;
  return {
    ok: true,
    peak,
    offSeasonMedian: median,
    ratio,
    dormantMonths,
    months: vals.length,
    strong: (ratio !== null && ratio >= ratioThreshold) || dormantMonths >= dormantMonthsThreshold,
  };
}
/**
 * 类目趋势判定（2026-12-11 第十一阶段，用户批准的严格二次判断）：
 *   同比 >= 0 → 过
 *   -5% <= 同比 < 0 → 近 3 月不再跌 **且** 至少一个增长的兄弟类目，两条都满足才过
 *   同比 < -5 → 拦
 *   无同比 → 退回环比老口径（环比 < 0 拦）
 *   近 3 月或兄弟类目数据缺失 → 不自动放行
 * 去年峰值 > 常年中位 1.5 倍 → highBase 标记（只标注，不推翻 -5 硬线）。
 * @returns {{pass:boolean, why:string|null, highBase:boolean, code:string}}
 */
export function trendVerdict({
  yoy = null,
  qoq = null,
  last3Avg = null,
  prev3Avg = null,
  peakPrev = null,
  medPrev = null,
  siblingGrowth = null,
} = {}) {
  const highBase =
    peakPrev !== null && medPrev !== null && Number(medPrev) > 0 && Number(peakPrev) > Number(medPrev) * 1.5;
  if (yoy === null || yoy === undefined) {
    if (qoq === null || qoq === undefined) return {pass: false, why: '无同比也无环比', highBase, code: 'no_yoy_no_qoq'};
    if (qoq < 0) return {pass: false, why: `无同比，环比 ${qoq}% < 0%`, highBase, code: 'qoq_negative'};
    return {pass: true, why: null, highBase, code: 'ok'};
  }
  if (yoy >= 0) return {pass: true, why: null, highBase, code: 'ok'};
  if (yoy < -5) return {pass: false, why: `同比 ${yoy}% < -5%`, highBase, code: 'yoy_below_min'};
  if (last3Avg === null || last3Avg === undefined || prev3Avg === null || prev3Avg === undefined) {
    return {pass: false, why: `同比 ${yoy}%，近 3 月数据缺失`, highBase, code: 'recent_missing'};
  }
  if (Number(last3Avg) < Number(prev3Avg))
    return {pass: false, why: `同比 ${yoy}%，近 3 月仍下跌`, highBase, code: 'recent_declining'};
  if (siblingGrowth === null || siblingGrowth === undefined)
    return {pass: false, why: `同比 ${yoy}%，兄弟类目数据缺失`, highBase, code: 'sibling_missing'};
  if (Number(siblingGrowth) < 1)
    return {pass: false, why: `同比 ${yoy}%，没有增长的兄弟类目`, highBase, code: 'no_sibling_growth'};
  return {pass: true, why: null, highBase, code: 'ok'};
}
/**
 * 兄弟类目匹配（2026-12-11 第十三阶段后，用户定调）：
 * 类目名共享 ≥4 字符实词还不够——`filters` 会让"茶叶滤网"和"相机滤镜"成兄弟。
 * 七个通用词只做线索、不能单独构成兄弟关系：accessories / tools / kits / storage / filters / sets / organizers。
 * 必须至少一个非通用共享词；`notions` 这种领域词保留。
 * 拿不到可确认的兄弟 → 不返回 → 调用方按"没兄弟"保守处理（不放行）。
 * @param {string} name
 * @param {Array<{name:string, yoy:number|null}>} others
 * @returns {Array<{name:string, yoy:number, shared:string[]}>}
 */
export const SIBLING_GENERIC_TOKENS = Object.freeze([
  'accessories',
  'tools',
  'kits',
  'storage',
  'filters',
  'sets',
  'organizers',
]);
export function siblingCategoryMatches(name, others = []) {
  const toks = (n) =>
    new Set(
      String(n ?? '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4),
    );
  const mine = toks(name);
  const generic = new Set(SIBLING_GENERIC_TOKENS);
  const out = [];
  for (const o of others ?? []) {
    if (!o || o.name === name) continue;
    if (o.yoy === null || o.yoy === undefined || Number(o.yoy) < 0) continue;
    const shared = [...mine].filter((x) => toks(o.name).has(x));
    if (!shared.length) continue;
    if (!shared.some((x) => !generic.has(x))) continue;
    out.push({name: o.name, yoy: Number(o.yoy), shared});
  }
  return out;
}
/**
 * 类目三道闸。
 * @returns {{pass:boolean, why:string[]}}
 */
export function gateMarket(
  {trend, top3ProductShare, headroomPct, seasonal} = {},
  {top3Max = 50, headroomMin = 10, blockSeasonal = true, siblingGrowth = null} = {},
) {
  const why = [];
  const yoy = trend?.yoy ?? null;
  const qoq = trend?.qoq ?? null;
  const pts = Array.isArray(trend?.seriesPoints) ? trend.seriesPoints : [];
  const v = (p) => Number(p?.value) || 0;
  const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
  const last3Avg = avg(pts.slice(-3).map(v));
  const prev3Avg = avg(pts.slice(-6, -3).map(v));
  const prev12 = pts.slice(-24, -12).map(v);
  const sorted = [...prev12].sort((a, b) => a - b);
  const peakPrev = prev12.length ? Math.max(...prev12) : null;
  const medPrev = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
  let highBase = false;
  let trendCode = null;
  if (!trend?.ok) {
    why.push(trend?.skipped ? '走势未查（类目报告粗筛未过）' : '走势取不到');
    trendCode = trend?.skipped ? 'trend_not_checked' : 'trend_unavailable';
  } else {
    const tv = trendVerdict({yoy, qoq, last3Avg, prev3Avg, peakPrev, medPrev, siblingGrowth});
    highBase = tv.highBase;
    if (!tv.pass) {
      why.push(tv.why);
      trendCode = tv.code;
    }
  }

  const top3 = num(top3ProductShare);
  if (top3 === null) why.push('前三份额取不到');
  else if (top3 > top3Max) why.push(`前三份额 ${top3}% > ${top3Max}%`);

  const headroom = num(headroomPct);
  if (headroom === null) why.push('进入余量取不到');
  else if (headroom < headroomMin) why.push(`进入余量 ${headroom}% < ${headroomMin}%（新面孔分不到量）`);

  // 第四道：季节脉冲。缺数据不拦（标出来），判成强脉冲才拦
  if (blockSeasonal && seasonal?.ok && seasonal.strong) {
    why.push(`强季节脉冲（峰值/淡季 ${seasonal.ratio} 倍，${seasonal.dormantMonths} 个月休眠）`);
  }

  return {pass: why.length === 0, why, highBase, ...(trendCode ? {trendCode} : {})};
}
/** 上架月数（缺日期返回 null；1970-01-01 这种哨兵返回 null） */
export function ageMonthsOf(onlineDate, {now = new Date()} = {}) {
  if (!onlineDate) return null;
  const t = new Date(onlineDate).getTime();
  if (!Number.isFinite(t) || t <= 0) return null;
  const months = Math.round((now.getTime() - t) / (30.44 * 864e5));
  if (months < 0 || new Date(onlineDate).getUTCFullYear() < 2000) return null;
  return months;
}
/**
 * 裸开关解析（2026-12-11 修）：`--no-patent`、`--no-same-goods-gate`、`--no-seller-sense`
 * 这类开关以前用 `arg('x','')` 读——它只认 `--x=值`，裸写等于没给，整条开关是哑的
 * （2026-12-11 冒烟：传了 `--no-patent` 照样花了 60 + 450 积分）。
 * 现在 `--x` / `--x=1` / `=true` / `=on` 都算开；`=0` / `=false` 仍关；没给也是关。
 * @param {string[]} argv
 * @param {string} name
 * @returns {boolean}
 */
export function switchOn(argv = [], name = '') {
  const hit = (argv ?? []).find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return false;
  const value = hit.includes('=') ? hit.split('=').slice(1).join('=') : '';
  return ['1', 'true', 'on', ''].includes(String(value).toLowerCase());
}
/**
 * 每单广告费占售价（%）：主词点击价 ÷ 购买转化率 ÷ 售价。
 * 假设每单都靠广告带来（保守口径，与深挖档案一致）。
 *
 * 2026-12-10 修的真 bug：这条闸一直在查**空字符串**——传的是品行上不存在的字段，
 * `keyword_detail` 回了空，10 个候选全标"广告判不了"，闸等于没装。留痕里能对上：
 * 台账 `args:{keyword:""}` 连发 13 次、每次 `ok:true` 却什么都没带回来。
 * 所以这里把"读回包"和"传什么词"分开测：读回包是纯函数，词由调用方给。
 *
 * 只用 purchaseCvr（选品 / 深挖的广告闸同一个口径）。不要拿 clickConversionRate90d 顶上:
 * 同一件商品 purchaseCvr 13.2%、点击转化率 1.04%，换算成每单广告费差 10 倍（$8.75 vs $110），
 * 口径没核实之前宁可标"判不了"。
 */
export function adShareOf(kwRec, price) {
  const k = kwRec?.keywords ?? kwRec ?? {};
  const cpc = num(k.cpc);
  const cvr = num(k.purchaseCvr);
  const p = num(price);
  if (cpc === null || cpc <= 0 || cvr === null || cvr <= 0 || p === null || p <= 0) return null;
  const conv = cvr > 1 ? cvr / 100 : cvr; // 接口可能回百分数也可能回小数
  const share = Math.round((cpc / conv / p) * 1000) / 10;
  return Number.isFinite(share) ? share : null;
}
/**
 * 从反查词里挑"这个品自己的主词"。
 * 为什么用它（2026-12-10）：蓝海选品手上只有类目名，而类目名不是买家搜的词
 * （"Open Home Storage Bins" 没人这么搜）——拿它查出来的点击价跟这个品的投放成本不是一回事。
 * 反查词（`product_traffic_terms`）是接口按这个 ASIN 实际吃到流量的词给的，还带点击占比。
 *
 * 拣词规则（2026-12-10 真跑改的第二版）：光按点击占比排会挑出"welcome to derry."、
 * "you can see everything" 这种品牌口号词——它们占了点击但**没有出价、没有转化率**，
 * 结果 6 个候选全标"判不了"。现在按下面三步：
 *   ① 丢掉品牌词（`keywordCategory` 带「品牌词」）——新卖家在品牌词上根本抢不到位置；
 *   ② 只在"算得出来"的那批里挑：先要有推荐点击价和现算转化率，都没有才退到理论 ACOS；
 *   ③ 按点击占比排，其次按月搜量。
 * 一个算得出来的都没有就返回 null，让调用方标"判不了"——不拿算不出的词硬凑。
 */
export function pickMainTerm(terms = []) {
  const list = (terms ?? []).filter(
    (t) => t && String(t.keyword ?? '').trim() && !/品牌词/.test(String(t.keywordCategory ?? '')),
  );
  if (!list.length) return null;
  // 样本够不够算这个词的转化率：`derivedCvrReliable` 由解析层给（90 天不到 500 次点击 / 20 单就算不可信）
  const reliable = (t) => t.derivedCvrReliable !== false;
  const hasDirect = (t) => reliable(t) && (num(t.recommendedBid) ?? 0) > 0 && (num(t.derivedCvr) ?? 0) > 0;
  const hasAcos = (t) => (num(t.theoreticalAcos) ?? 0) > 0;
  const direct = list.filter(hasDirect);
  const pool = direct.length ? direct : list.filter(hasAcos);
  if (!pool.length) return null;
  const score = (t) => num(t.shareClickRate) ?? -1;
  const volume = (t) => num(t.monthlySearchVolume) ?? -1;
  return [...pool].sort((a, b) => score(b) - score(a) || volume(b) - volume(a))[0];
}
/**
 * 广告占售价（%），用这个品自己的词算。
 * 主口径：这个词的推荐点击价 ÷ 转化率 ÷ 本品售价（和选品 / 深挖的广告闸同一套算法，同一件品的价）。
 * 转化率用反查词回包里的 clicks / sales 现算（`derivedCvr`），不用同名字段——两个接口的
 * `click_conversion_rate` 不是一回事（实测同一件商品一边 0.95、一边 3.36）。
 * 回包自带 `theoretical_acos_90d`（平台算的理论 ACOS）：只在算不出主口径时兜底，
 * 因为它按类目均价算，跟本品售价不是一回事。
 * @returns {{pct:number, basis:string}|null}
 */
export function adShareOfTerm(term, price) {
  if (!term) return null;
  const direct = adShareOf({keywords: {cpc: term.recommendedBid, purchaseCvr: term.derivedCvr}}, price);
  if (direct !== null) return {pct: direct, basis: '这个词的推荐点击价 ÷ 转化率 ÷ 本品售价'};
  const acos = num(term.theoreticalAcos);
  if (acos !== null && acos > 0)
    return {pct: Math.round(acos * 10) / 10, basis: '平台算的理论 ACOS（按类目均价，不是本品价）'};
  return null;
}
/**
 * 排序层（2026-12-10 用户定调）：每道硬的闸只判对错，把"差多少"这个数字丢了，
 * 结果就是所有品都只分"过 / 不过"两类——差一个点就归零。
 * 这里把每个判据折成"余量"：0 = 刚好贴着线，越大越宽裕，负数 = 已经超线。
 * 单位不统一（评论是条数、同比是百分比），所以只拿来做**先后**，不当成"好多少倍"。
 */

/** 上界型判据（越小越好）：离上界还剩多少，按线折算成比例 */
export function marginUnder(value, max) {
  const v = num(value);
  const m = num(max);
  if (v === null || m === null || m <= 0) return null;
  return Math.round(((m - v) / m) * 1000) / 1000;
}

/** 下界型判据（越大越好）：比线下限高多少，按线折算成比例 */
export function marginOver(value, min) {
  const v = num(value);
  const m = num(min);
  if (v === null || m === null) return null;
  const base = Math.abs(m);
  const out = base > 0 ? (v - m) / base : v - m;
  return Math.round(out * 1000) / 1000;
}
/** 区间型判据（月销带 / 售价带）：离最近的边界有多远，0 = 贴边，0.5 = 正中 */
export function marginBand(value, min, max) {
  const v = num(value);
  const lo = num(min);
  const hi = num(max);
  if (v === null || lo === null || hi === null || hi <= lo) return null;
  const span = hi - lo;
  return Math.round((Math.min(v - lo, hi - v) / span) * 1000) / 1000;
}
/**
 * 一组判据的余量 → 一个先后顺序。
 * `weak` = 最弱那一项（木桶最短板）：短板越宽越排前面。这样排序不会让某一项把别的项的短板盖住。
 * `sum` 只在 `weak` 相同时当第二把尺子。算不出的项（判不了）不参与，但要报出有几个。
 * @param {Array<{name:string, value:number|null}>} margins
 */
export function rankOf(margins = []) {
  const known = (margins ?? []).filter((m) => m && m.value !== null && Number.isFinite(Number(m.value)));
  const unknown = (margins ?? []).length - known.length;
  if (!known.length) return {weak: null, sum: null, unknown, known: 0};
  const weak = Math.min(...known.map((m) => Number(m.value)));
  const sum = Math.round(known.reduce((a, m) => a + Number(m.value), 0) * 1000) / 1000;
  return {weak, sum, unknown, known: known.length};
}
/** 最弱的那一项是谁（报告里要写"卡在哪一项、差多少"） */
export function weakestOf(margins = []) {
  const known = (margins ?? []).filter((m) => m && m.value !== null && Number.isFinite(Number(m.value)));
  if (!known.length) return null;
  return known.reduce((a, b) => (Number(b.value) < Number(a.value) ? b : a));
}
/**
 * 月销带（品级线的一条，自定线）。多子体候选用子体最高月销判，不在父体合计上判。
 * @returns {string|null} 不通过的原因；null = 落在带内
 */
export function salesBandReason(sales, {salesMin = 100, salesMax = 3000} = {}) {
  const s = num(sales);
  // 2026-12-19：软门槛时上下限可传 null（不判这一侧）；两侧都 null = 这条不是硬门槛
  const lo = salesMin === null || salesMin === undefined ? null : num(salesMin);
  const hi = salesMax === null || salesMax === undefined ? null : num(salesMax);
  if (lo === null && hi === null) return null;
  if (s === null || (lo !== null && s < lo)) return `月销 ${s ?? '缺'} < ${lo ?? '下限'}`;
  if (hi !== null && s > hi) return `月销 ${s} > ${hi}（爆款，不是蓝海）`;
  return null;
}
/**
 * 品级判据（蓝海口径：近两年起量、还没被评论卷死、不是爆款）。
 * deferSales=true：月销带先不判（多子体候选的榜单月销可能是父体合计，等查完子体月销再用 salesBandReason 判）。
 * @returns {{pass:boolean, why:string[]}}
 */
export function gateProduct(
  {reviews, sales, star, price, brand, onlineDate, title} = {},
  {
    reviewMax = 300,
    salesMin = 100,
    salesMax = 3000,
    priceMin = 15,
    priceMax = 50,
    ageMaxMonths = 24,
    ratingMin = 4,
    isKnownBrand = () => false,
    blockFestival = true,
    deferSales = false,
    now = new Date(),
  } = {},
) {
  const why = [];
  const r = num(reviews);
  const st = num(star);
  const p = num(price);
  if (r === null || r > reviewMax) why.push(`评论 ${r ?? '缺'} > ${reviewMax}`);
  if (!deferSales && ((salesMin !== null && salesMin !== undefined) || (salesMax !== null && salesMax !== undefined))) {
    const salesWhy = salesBandReason(sales, {salesMin, salesMax});
    if (salesWhy) why.push(salesWhy);
  }
  // 评分线默认 4；四档变体里精品 / 品牌化会调到 4.3 / 4.4（自定线，可 --rating-min 改）
  if (st === null || st < ratingMin) why.push(`评分 ${st ?? '缺'} < ${ratingMin}`);
  // 2026-12-19：门槛值传 null = 画像策略把这一条设为软门槛（不在这里硬淘汰，改在入口打标签）
  const hasPriceLine = (priceMin !== null && priceMin !== undefined) || (priceMax !== null && priceMax !== undefined);
  if (
    hasPriceLine &&
    (p === null ||
      (priceMin !== null && priceMin !== undefined && p < priceMin) ||
      (priceMax !== null && priceMax !== undefined && p > priceMax))
  )
    why.push(`售价 ${p ?? '缺'} 不在 ${priceMin ?? '不限'}–${priceMax ?? '不限'}`);
  if (brand && isKnownBrand(brand)) why.push(`已知大牌「${brand}」`);
  const age = ageMonthsOf(onlineDate, {now});
  if (ageMaxMonths !== null && ageMaxMonths !== undefined && age !== null && age > ageMaxMonths)
    why.push(`上架 ${age} 个月 > ${ageMaxMonths}`);
  if (blockFestival) {
    const f = festivalOf(title);
    if (f) why.push(`节日品（标题含「${f}」，季节判不了时不能当蓝海）`);
  }
  return {pass: why.length === 0, why};
}
/**
 * 入口的数据资格硬门（2026-12-17 事故后补）：没有有效的售价/Buybox 是缺数据，
 * 不是"价格没落在偏好带里"，不能只记软提醒后继续。
 * @returns {string|null} 问题说明；null = 数据可用
 */
export function saleDataIssue({price, buyboxSeller} = {}) {
  const p = Number(price);
  if (!Number.isFinite(p) || p <= 0) return `无有效售价（price=${price ?? '缺'}）`;
  // 只有接口确实返回了这个字段，才用它的空值/N/A 判"无 Buybox"。
  // GB/DE 的 potential_product 是否带该字段尚未核；字段本身缺失时不能一律当 N/A，否则会误杀整站。
  if (buyboxSeller !== null && buyboxSeller !== undefined) {
    const seller = String(buyboxSeller).trim();
    if (!seller || /^n\/?a$/i.test(seller)) return `无有效 Buybox（${seller || '缺'}）`;
  }
  return null;
}
