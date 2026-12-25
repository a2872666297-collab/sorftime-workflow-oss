// 从 flow.mjs 拆出的子模块（F-008 文件规模治理）：answer.mjs
import {stats as budgetStats} from '../../../platforms/core/budget.mjs';
import {givenNumber} from '../rules.mjs';
import {readJson} from '../../shared.mjs';

/**
 * 算回答契约：问的是什么 → 给了什么 → 哪些没跑（三态）→ 满足了吗。
 * 三态是关键：`未取`（没去取，如深挖没开）与 `接口空`（取了没给）必须分开，
 * 否则又会把"我们没去取"写成"接口没给"。
 */
/**
 * 钱够不够：只有"调用上限用满且还差品"才叫钱不够，并算出补到要几个要多花多少。
 * 类目扫完了还差，那不是钱的问题（多半是判据或市场就这样），返回 null。
 * creditLine（2026-12-04）：停在积分额度线上——调用名额没用满，是积分先到线，同样算"钱不够"，但补多少算不出来，只给动作。
 */
export function moneyGap({
  gap = 0,
  testable = 0,
  scanned = 0,
  calls = 0,
  maxCalls = null,
  per = 6,
  creditLine = false,
} = {}) {
  if (!(Number(gap) > 0)) return null;
  if (maxCalls === null || Number(calls) < Number(maxCalls)) {
    if (!creditLine) return null;
    return {
      hitCeiling: true,
      extraMarkets: null,
      extraCalls: null,
      extraCredits: null,
      note: `停在积分额度线上（${calls} 次调用就累计到硬线，名额没用满），不是类目扫完了。要跑完得先向用户请示，再加 --approve-credits 续跑（--resume）`,
    };
  }
  const yieldPer = scanned ? testable / scanned : 0;
  // 一个品都没判完就撞上限：拿 0 当产出率会算出"还要 80 次调用"这种假精确。
  // 这时候只给下一步动作，不编数字。
  if (!(yieldPer > 0)) {
    return {
      hitCeiling: true,
      extraMarkets: null,
      extraCalls: null,
      extraCredits: null,
      note: `调用上限用满（${calls}/${maxCalls} 次），而且这一轮一个品都没判完——按 0 产出算不出要加多少。建议先把 --max 调到 ${Math.max(Number(maxCalls) * 2, 40)} 跑一轮，拿到真实产出率再算`,
    };
  }
  const extraMarkets = Math.max(1, Math.ceil(Number(gap) / Math.max(yieldPer, 0.2)));
  const callsPerMarket = scanned ? Math.max(1, Math.ceil(Number(calls) / scanned)) : 8;
  const extraCalls = extraMarkets * callsPerMarket;
  return {
    hitCeiling: true,
    extraMarkets,
    extraCalls,
    extraCredits: Math.round(extraCalls * per),
    note: `调用上限用满（${calls}/${maxCalls} 次）。要补 ${gap} 个，按本轮每类目约 ${yieldPer.toFixed(2)} 个算，还要多扫 ${extraMarkets} 个类目，约 ${extraCalls} 次调用 / ${Math.round(extraCalls * per)} 积分`,
  };
}

export function buildAnswer({
  picklist = [],
  settings = {},
  candidates = [],
  allMarkets = [],
  accountingStopped = null,
} = {}) {
  // 没说要几个就是没说：不能把 null 当成 0，否则 0 个品也写"满足"
  const want = givenNumber(settings.want);
  const count = (v) => picklist.filter((x) => x.verdict === v).length;
  const testable = count('可做') + count('擦线');
  // 每次调用多少积分：优先用本轮逐次累计的实测单价均值（2026-12-04 守卫按工具真实单价记账），没记到再按平台的保守单价
  const perStats = typeof budgetStats === 'function' ? budgetStats() : {};
  const per =
    Number(perStats?.calls) > 0 && Number(perStats?.creditUsedMeasured) > 0
      ? Math.round((Number(perStats.creditUsedMeasured) / Number(perStats.calls)) * 10) / 10
      : String(settings.platform ?? 'amazon').toLowerCase() === 'amazon'
        ? 6
        : 2;
  const s = typeof budgetStats === 'function' ? budgetStats() : {};
  const calls = Number(s?.calls) || 0;
  const maxCalls = Number(s?.maxCalls) || null;

  // ① 数据不够：分"未取"（没去取）与"接口空"（取了没给）
  const notRun = [];
  if (!(Number(settings.deep) > 0)) {
    notRun.push({
      stage: '深挖算账（到岸成本/毛利/首单）',
      why: '未取',
      note: '本轮没开深挖（--deep=0 或预设关了），不是接口没给',
    });
    notRun.push({stage: '专利初筛与走势复核', why: '未取', note: '同上，深挖没开'});
  } else if (!candidates.length) {
    notRun.push({stage: '深挖算账', why: '接口空', note: '开了深挖但这轮没有候选进入算账'});
  }
  // 开了深挖、也有候选，却有品的账没算成、额度又用完了（2026-12-08 沃尔玛真跑：扫描 40/40、算账 0 次，
  // 这里却写"该跑的都跑了"）。"开了深挖"不等于"算了账"，没算成几个就写几个
  const budgetOut = maxCalls !== null && calls >= maxCalls;
  const unaccounted = candidates.filter((c) => c?.econ?.status !== 'ok').length;
  if (Number(settings.deep) > 0 && unaccounted > 0 && (accountingStopped || budgetOut)) {
    notRun.push({
      stage: '深挖算账（到岸成本/毛利/首单）',
      why: '预算停',
      note: `开了深挖，但额度在前面就用完了，${unaccounted} 个品的账没算成（算成了 ${candidates.length - unaccounted} 个）——把 --max 调大再跑；没算成的品现在只表示"进得去"，挣不挣钱还不知道`,
    });
  }
  const unrunMarkets = allMarkets.filter((m) => !m.flagged?.length && m.market?.status === '候选').length;
  if (unrunMarkets)
    notRun.push({
      stage: `${unrunMarkets} 个候选类目未判品`,
      why: '预算停',
      note: '调用上限到了，这些类目没走到品级判定',
    });

  // ② 品不够：过筛的比要的少
  let products =
    want !== null && testable < want
      ? {need: want, got: testable, gap: want - testable, why: '这一轮扫到的类目里，过筛的只有这些'}
      : null;

  // ③ 钱不够：分清"上限用满"和"类目扫完了"——后者不是钱能解决的，不能挂"钱不够"的牌子
  let money = null;
  if (products) {
    money = moneyGap({
      gap: products.gap,
      testable,
      scanned: allMarkets.length,
      calls,
      maxCalls,
      per,
      creditLine: s?.stopReason === 'credit_line',
    });
    if (!money)
      products = {...products, why: '类目已经扫完，不是钱的问题：这套判据下能过线的就这些，再多扫也是同样的结论'};
  }

  // ④ 时间不够：季节品赶不赶得上（知识库 rules.mjs 已经算好 status）
  const seasons = allMarkets.map((m) => m.market?.seasonality).filter(Boolean);
  const tight = seasons.filter((x) => x.status === 'tight');
  const late = seasons.filter((x) => x.status === 'late');
  const unknownSeason = seasons.filter((x) => x.ok === false);
  let time = null;
  if (tight.length || late.length || unknownSeason.length) {
    const bits = [];
    if (late.length) bits.push(`${late.length} 个类目已过最晚下单日（这一季赶不上）`);
    if (tight.length) bits.push(`${tight.length} 个类目时间紧（要立刻下单）`);
    if (unknownSeason.length) bits.push(`${unknownSeason.length} 个类目旺季月份没解析出（判不了）`);
    time = {tight: tight.length, late: late.length, unknown: unknownSeason.length, note: bits.join('；')};
  }

  return {
    asked: {count: want, budgetUsd: givenNumber(settings.capitalCapUsd), preset: settings.preset ?? null},
    delivered: {
      count: testable,
      verdicts: {可做: count('可做'), 擦线: count('擦线'), 待核: count('待核'), 不做: count('不做')},
    },
    satisfied: want === null ? null : testable >= want,
    // 向后兼容的老字段
    shortfall: products,
    notRun,
    // 四类"不够"，分开摆：品 / 钱 / 数据 / 时间
    shortfalls: {products, money, data: notRun, time},
  };
}

export function safeJson(file, fallback) {
  try {
    return readJson(file);
  } catch {
    return fallback;
  }
}
