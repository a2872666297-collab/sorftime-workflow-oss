// programs/select/one-page-context.mjs — 一页结论版输入归一化
import {strategyCards} from './card.mjs';
import {num} from './one-page-common.mjs';

/** 从 report/stats 里取出渲染一页结论所需的数据，不重算业务判定 */
export function onePageContext({report = {}, stats = {}, day = null, creditsEstimate = null} = {}) {
  const s = report.summary ?? {};
  const ops = s.ops ?? report.ops ?? {};
  const plan = report.trialPlan ?? {};
  const main = Array.isArray(plan.main) ? plan.main : [];
  const trial = Array.isArray(plan.trial) ? plan.trial : [];
  const watch = Array.isArray(plan.watch) ? plan.watch : [];
  const shortfall = num(plan.shortfall);
  const candidates = Array.isArray(report.candidates) ? report.candidates : [];
  const byId = new Map(candidates.map((c) => [String(c.id), c]));
  const vertical = report.vertical ?? null;
  // 2026-12-01：以前这里写死 'USD'——Shopee/TikTok 非美站跑出来的 VND、THB 会被印成 $。
  // 币种只能从报告里读，读不到就不印符号（宁可难看，也不给错单位）。
  const currency = report.meta?.currency ?? null;
  const validUntil = s.validUntil ?? ops.validUntil ?? report.meta?.validUntil ?? null;
  // 深挖没跑完（撞调用上限）时 trialPlan 是空的：这时不能写"0 个能上手"就完事，
  // 要退回到"可做"清单——读者至少知道这轮筛出了哪些品，还差哪一步。
  const planRows = [...main, ...trial];
  const planEmpty = planRows.length === 0;
  const picklist = Array.isArray(report.picklist) ? report.picklist : [];
  const fallback = picklist.filter((p) => p?.verdict === '可做');
  const pendingFallback = picklist.filter((p) => p?.verdict === '待核');
  const nearMisses = Array.isArray(report.nearMisses) ? report.nearMisses : [];
  // 初筛的可做清单最多列 10 个（2026-12-04）：初筛本来就是要"一次出十个八个"，只列 5 个等于把一半藏进完整报告。
  // 深挖分档出来以后（主力 / 试款）照旧只列最值得看的 5 个
  const top = (planRows.length ? planRows : fallback.length ? fallback : pendingFallback).slice(
    0,
    planRows.length ? 5 : 10,
  );
  // 半成品标记（2026-12-01）：撞上限 / 深挖没跑完时，这一页必须先说明白
  const completion = report.meta?.completion ?? null;
  const completionBlocked = Array.isArray(completion?.blocked) ? completion.blocked : [];
  // 精品模式（2026-12-01）：它产出的是"单品评审 + 报价单"，本来就不分主力/试款。
  // 以前这里照样印"没开 --spread 所以没有分档"、"深挖没跑完"，读起来像这轮失败了——
  // 实际上评审表就在完整报告里，三个品过了 35% 毛利线。
  const premiumMode = report.meta?.settings?.mode === 'premium';
  // 初筛跑完了、但本来就没开精铺 / 深挖（2026-12-04）：以前照旧写"深挖没跑完"，读起来像这轮失败了。
  // 这种情况说实话：这是初筛，可做 = 过了初筛全部门槛，分档要另开 --spread 或 dive
  const screenOnly =
    planEmpty &&
    fallback.length > 0 &&
    !completionBlocked.length &&
    report.meta?.spread === false &&
    completion?.status !== 'partial';
  // 注意：groups 必须在这里之前算好（const 有 TDZ，放到后面用会直接抛错）。
  const cardRows = candidates.length ? candidates : Array.isArray(report.picklist) ? report.picklist : [];
  const groups = cardRows.length ? strategyCards(report) : [];
  return {
    report,
    stats,
    day,
    creditsEstimate,
    s,
    ops,
    plan,
    main,
    trial,
    watch,
    shortfall,
    candidates,
    byId,
    vertical,
    currency,
    validUntil,
    planRows,
    planEmpty,
    picklist,
    fallback,
    pendingFallback,
    nearMisses,
    top,
    completion,
    completionBlocked,
    premiumMode,
    screenOnly,
    cardRows,
    groups,
  };
}
