// stage34-competition.mjs — blueocean 主流程的阶段 3 类目竞争结构富化（取数走 guardedCall 适配器，预算受限）
//
// 2026-12-23 用户确认接入：
//   · 默认开，按 marketNodeId 去重取 category_products Top100（实测 10 积分/次），最多取 --competition-max-cats（默认 8）个类目；
//   · 月销 >3000（salesOverHot）候选所在类目优先，自动给出低评论销量占比/品牌 Top3/集中度等竞争结构回应，不再只写一句提示；
//   · 结果挂到候选 p.competition（精简摘要），供本地模型排序输入、统一程序兜底参考分与报告共用；不进硬门、不删候选；
//   · 积分预算 / 调用次数不足时跳过并如实写明原因，绝不拖垮或中断主流程。

import {getAdapter} from '../../platforms/index.mjs';
import {callCapability} from '../../platforms/core/protocol.mjs';
import {
  CREDIT_PER_TOOL,
  isBudgetStopError as officialIsBudgetStopError,
  reserveCallsForLater,
  stats as budgetStats,
} from '../../platforms/core/budget.mjs';
import {analyzeCategoryCompetition, competitionSummaryOf} from '../../analyzers/competition-structure.mjs';
import {STAGE34_DEFAULTS} from './stage34-config.mjs';

/** 统一预算/护栏停机判断：走官方 isBudgetStopError（识别 BudgetExceeded 分段线、CircuitOpenError、QuotaExceeded） */
export function isBudgetStopLike(e, ctx = {}) {
  if (officialIsBudgetStopError(e)) return true;
  if (typeof ctx.isBudgetStopError === 'function') {
    try {
      if (ctx.isBudgetStopError(e)) return true;
    } catch {
      /* 判断器异常不阻断 */
    }
  }
  return /积分预算.*(超|到线)/.test(String(e?.message ?? e));
}

/**
 * 跑前预算/调用余量预检：先免费刷新余额（2026-12-26 起不占 --max 调用名额），再复核剩余调用与余额差已用预算。
 * 真正的硬兜底由 enterStageCallSegment 设在 guardedCall 上的分段额度线保证（不靠各处人肉算剩余）。
 */
export async function stage34BudgetGuard(ctx = {}, estCredits = 10, minCallsLeft = 8) {
  const hasBudget = Number(ctx.CREDIT_BUDGET) > 0 && typeof ctx.actualCredits === 'function';
  // 只要提供刷新函数就先刷新（即使只检查调用次数预留，也要先拿到刷新后的真实 remaining）
  if (typeof ctx.refreshBalanceIfSpent === 'function') {
    try {
      await ctx.refreshBalanceIfSpent();
    } catch {
      /* 刷新失败时 actualCredits 退回内部估算保守兜底 */
    }
  }
  // 刷新后复核（免费余额查询 2026-12-26 起不占调用名额）
  const st = typeof ctx.stats === 'function' ? ctx.stats() : null;
  const remaining = st && st.remaining !== null && st.remaining !== undefined ? Number(st.remaining) : null;
  if (remaining !== null && Number.isFinite(remaining) && remaining < minCallsLeft) {
    return {
      ok: false,
      reason: `剩余调用额度 ${remaining} 次（刷新余额后）低于预留线 ${minCallsLeft} 次，本次跳过`,
    };
  }
  if (hasBudget) {
    const used = Number(ctx.actualCredits());
    if (Number.isFinite(used) && used + estCredits > Number(ctx.CREDIT_BUDGET)) {
      return {
        ok: false,
        reason: `本轮积分预算余量不足（已用约 ${Math.round(used)} + 本步预计 ${estCredits} > 预算 ${ctx.CREDIT_BUDGET}），本次跳过`,
      };
    }
  }
  return {ok: true};
}

/**
 * 在额度守卫（guardedCall）上设置本段的分段调用硬上限（官方 reserveCallsForLater）：
 * 让从适配器内部发出的所有调用（含免费余额刷新）到线就抛 BudgetExceeded；外层已有分段线时不覆盖。
 */
export function enterStageCallSegment(reserveCalls, log = null) {
  const st = budgetStats();
  if (st.maxCalls === null || st.maxCalls === undefined) return {active: false};
  if (st.stageCeiling !== null && st.stageCeiling !== undefined) return {active: false};
  const ceiling = reserveCallsForLater(reserveCalls);
  if (ceiling === null) return {active: false};
  log?.(
    `   参考补充分段额度线：本段调用最多累计到第 ${ceiling} 次（整轮上限 ${st.maxCalls}，给后续环节至少留出 ${st.maxCalls - ceiling} 次调用）`,
  );
  return {active: true, ceiling};
}

export function exitStageCallSegment(seg) {
  if (seg?.active) reserveCallsForLater(null);
}

/** 给精简报告用的单类目节点摘要（不重复存 100 行原始行，原始返回已在 demo_raw 留痕） */
function compactNodeSummary(analysis, nodeId, categoryName, cands) {
  return {
    nodeId: String(nodeId),
    categoryName: analysis?.categoryName ?? categoryName ?? null,
    ok: analysis?.ok === true,
    dataState: analysis?.dataState ?? 'unavailable',
    sampleSize: analysis?.sampleSize ?? 0,
    top3ProductSharePct: analysis?.top3ProductSharePct ?? null,
    top3BrandSharePct: analysis?.top3BrandSharePct ?? null,
    brandCount: analysis?.brandCount ?? null,
    new3mCountSharePct: analysis?.newWindows?.m3?.countSharePct ?? null,
    new12mCountSharePct: analysis?.newWindows?.m12?.countSharePct ?? null,
    lowReviewSalesSharePct: analysis?.lowReview?.salesSharePct ?? null,
    lowReviewMax: analysis?.lowReview?.maxReviewsLine ?? null,
    amazonOwnedSalesSharePct: analysis?.amazonOwned?.salesSharePct ?? null,
    priceMedian: analysis?.priceQuartiles?.median ?? null,
    tailMedianSales: analysis?.tailRank?.medianSales ?? null,
    signals: (analysis?.signals ?? []).map((s) => ({level: s.level, code: s.code, text: s.text})),
    hotCandidates: cands.filter((c) => c.salesOverHot === true).map((c) => String(c.asin)),
    candidatesInNode: cands.map((c) => String(c.asin)),
    reason: analysis?.ok === true ? null : (analysis?.reason ?? '接口失败或未取到有效行'),
  };
}

/**
 * 给候选列表挂载 p.competition（同一 nodeId 本轮只拉一次）。
 * 在 runWeightRank 之前调用，使重量后本地排序、参考物排序与兜底排序都能看到竞争结构字段。
 */
export async function attachCompetitionStructure(ctx, candidates, opts = {}) {
  const cfg = opts.cfg ?? {};
  const enabled = cfg.competitionEnabled !== false;
  const maxCats = Number.isFinite(Number(cfg.competitionMaxCats))
    ? Math.max(0, Number(cfg.competitionMaxCats))
    : STAGE34_DEFAULTS.competitionMaxCats;
  const list = (Array.isArray(candidates) ? candidates : []).filter((c) => c && typeof c === 'object');
  // 默认走平台注册表能力（market.categoryTopProducts → catalog.fetchCategoryProducts，内部走 guardedCall 记账留痕），不静态直连平台目录
  const fetchFn =
    opts.fetchCategoryProductsFn ??
    (async (nid, o) => {
      const adapter = opts.adapter ?? ctx.amazonAdapter ?? (await getAdapter('amazon'));
      return callCapability(adapter, 'market.categoryTopProducts', nid, o);
    });
  const analyzeFn = opts.analyzeFn ?? analyzeCategoryCompetition;
  const site = ctx.SITE ?? 'US';
  const asOf = opts.asOf ?? new Date().toISOString();
  const log = ctx.log ?? (() => {});
  const unitCat = CREDIT_PER_TOOL.category_products ?? STAGE34_DEFAULTS.categoryProductsUnitCredits;

  const summary = {
    enabled,
    maxCats,
    unitCredits: unitCat,
    priceBasis: 'category_products 单价按 2026-12-23 实测 10 积分/次预估；实际扣费以调用台账与后台余额差为准',
    candidatesConsidered: list.length,
    candidatesWithoutNodeId: list.filter((c) => !c.marketNodeId && c.marketNodeId !== 0).length,
    nodesTotalDistinct: 0,
    nodesTargeted: 0,
    nodesChecked: 0,
    nodesOk: 0,
    nodesSkippedByLimit: 0,
    creditsEstimate: 0,
    stoppedByBudget: null,
    reason: enabled ? null : '已通过 --no-competition-structure（或 --competition-structure=0）关闭',
    nodes: [],
  };
  if (!enabled || maxCats === 0) {
    summary.reason = enabled ? '本次 --competition-max-cats=0，未拉取类目竞争结构' : summary.reason;
    return summary;
  }

  const groups = new Map();
  for (const c of list) {
    const nid = c.marketNodeId !== null && c.marketNodeId !== undefined ? String(c.marketNodeId).trim() : '';
    if (!nid) continue;
    if (!groups.has(nid)) groups.set(nid, []);
    groups.get(nid).push(c);
  }
  const allIds = [...groups.keys()];
  summary.nodesTotalDistinct = allIds.length;
  // 爆款 >3000 所在类目优先，其余保持候选出现顺序（稳定、可复现）
  const hotFirst = allIds
    .map((nid, idx) => ({
      nid,
      idx,
      hasHot: groups.get(nid).some((c) => c.salesOverHot === true || (Number(c.sales) || 0) > 3000),
    }))
    .sort((a, b) => Number(b.hasHot) - Number(a.hasHot) || a.idx - b.idx)
    .map((x) => x.nid);
  const chosen = hotFirst.slice(0, maxCats);
  const chosenSet = new Set(chosen);
  summary.nodesTargeted = chosen.length;
  summary.nodesSkippedByLimit = Math.max(0, allIds.length - chosen.length);
  const skippedReasonByNode = new Map();
  const markSkippedFrom = (startIdx, fromReason, uniform = false) => {
    for (let k = startIdx; k < chosen.length; k++) {
      const rnid = chosen[k];
      if (summary.nodes.some((n) => n.nodeId === rnid)) continue;
      const cs = groups.get(rnid) ?? [];
      const r = uniform || k === startIdx ? fromReason : `前置类目触发预算/调用额度守卫，本类目未拉取：${fromReason}`;
      skippedReasonByNode.set(rnid, r);
      summary.nodes.push({
        nodeId: rnid,
        categoryName: cs.find((x) => x.market)?.market ?? null,
        ok: false,
        dataState: 'not_run',
        reason: r,
        candidatesInNode: cs.map((x) => String(x.asin)),
      });
    }
  };

  // 阶段 3 在后续硬门（专利/广告/算账）之前跑：默认预留 maxCalls 的一半给后续（reserveCallsForLater 自带一半封顶保护）；
  // finally 保证分段线一定还给后续步骤，后续硬门照原规则跑。
  const stBudget = budgetStats();
  const segReserve = opts.segmentReserveCalls !== undefined ? opts.segmentReserveCalls : (stBudget.maxCalls ?? 0);
  // 2026-12-26：进入前先看本段的封顶线。入口筛查已把调用用超这条线时（默认 1200 上限 → 本段线 600，
  // 而入口筛查已用 834 次，旧行为是"设了线再被拦"），直接写明参考项跳过、把额度留给后续硬门（0 积分）。
  const segCeilingWould =
    stBudget.maxCalls && stBudget.maxCalls > 0
      ? Math.max(0, stBudget.maxCalls - Math.min(Math.ceil(Number(segReserve) || 0), Math.floor(stBudget.maxCalls / 2)))
      : null;
  const skipBecauseCallsUsed = segCeilingWould !== null && Number(stBudget.calls ?? 0) >= segCeilingWould;
  if (skipBecauseCallsUsed) {
    const reason = `参考项跳过：本轮调用已用 ${stBudget.calls} 次，达到本段可用上限 ${segCeilingWould}（整轮上限 ${stBudget.maxCalls}，给后续硬门留 ${stBudget.maxCalls - segCeilingWould} 次），不占用后续额度`;
    summary.stoppedByBudget = reason;
    markSkippedFrom(0, reason, true); // 整段跳过：所有类目同一个原因，不写成「前置类目触发」
  }
  const seg = skipBecauseCallsUsed ? {active: false} : enterStageCallSegment(segReserve, ctx.log);
  try {
    for (let ci = 0; ci < (skipBecauseCallsUsed ? 0 : chosen.length); ci++) {
      const nid = chosen[ci];
      const cands = groups.get(nid) ?? [];
      const catName = cands.find((c) => c.market)?.market ?? null;
      const guard = await stage34BudgetGuard(ctx, unitCat, 6);
      if (!guard.ok) {
        summary.stoppedByBudget = guard.reason;
        markSkippedFrom(ci, guard.reason);
        break;
      }
      try {
        const res = await fetchFn(nid, {site, page: 1});
        summary.nodesChecked += 1; // 拿到接口回包才计 nodesChecked（未发网即被分段线拦截的不算实拉）
        const analysis = analyzeFn(res?.products ?? [], {
          nodeId: nid,
          categoryName: catName,
          site,
          asOf,
          candidates: cands.map((c) => ({
            asin: c.asin,
            sales: c.sales,
            price: c.price,
            salesOverHot: c.salesOverHot === true || (Number(c.sales) || 0) > 3000,
          })),
        });
        summary.creditsEstimate += unitCat;
        if (analysis.ok) summary.nodesOk += 1;
        summary.nodes.push(compactNodeSummary(analysis, nid, catName, cands));
        for (const c of cands) c.competition = competitionSummaryOf(analysis, {asin: c.asin});
      } catch (e) {
        const msg = String(e?.message ?? e).slice(0, 180);
        if (isBudgetStopLike(e, ctx)) {
          summary.stoppedByBudget = `额度/预算守卫触发：${msg}`;
          markSkippedFrom(ci, summary.stoppedByBudget);
          break;
        }
        const failSummary = {
          ok: false,
          nodeId: nid,
          categoryName: catName,
          reason: `category_products 取数失败：${msg}`,
          dataState: 'unavailable',
        };
        summary.nodes.push(compactNodeSummary(failSummary, nid, catName, cands));
        for (const c of cands) c.competition = competitionSummaryOf(failSummary, {asin: c.asin});
      }
    }

    // 没有挂到结果的候选写明「为什么没挂」，不留空歧义
    for (const c of list) {
      if (c.competition) continue;
      const nid = c.marketNodeId !== null && c.marketNodeId !== undefined ? String(c.marketNodeId).trim() : '';
      const reason = !nid
        ? '候选缺 marketNodeId，无法定位类目节点（未盲猜类目名）'
        : !chosenSet.has(nid)
          ? `该类目排在候选池前 ${maxCats} 个去重类目之外（共 ${allIds.length} 个），受 --competition-max-cats=${maxCats} 预算线限制本轮未拉取`
          : (skippedReasonByNode.get(nid) ?? '本轮未取到该类目结果');
      c.competition = competitionSummaryOf(
        {ok: false, nodeId: nid || null, categoryName: c.market ?? null, reason},
        {asin: c.asin},
      );
    }
  } finally {
    exitStageCallSegment(seg);
  }

  log(
    `   阶段 3 竞争结构参考：涉及 ${allIds.length} 个去重类目，实拉 ${summary.nodesChecked} 个（成功 ${summary.nodesOk}，预计 ${summary.creditsEstimate} 积分；预算上限 ${maxCats} 类）` +
      (summary.stoppedByBudget ? `；因预算/额度提前停：${summary.stoppedByBudget}` : ''),
  );
  return summary;
}

/** 把 picks 上已算好的 marketNodeId / competition / referenceScore / voicePack 同步到 candidateData 快照（同 asin） */
export function syncStage34ToCandidateData(picks = [], candidateData = []) {
  const byAsin = new Map((Array.isArray(picks) ? picks : []).filter(Boolean).map((p) => [String(p.asin), p]));
  for (const cd of Array.isArray(candidateData) ? candidateData : []) {
    if (!cd) continue;
    const p = byAsin.get(String(cd.asin));
    if (!p) continue;
    if (p.marketNodeId !== undefined) cd.marketNodeId = p.marketNodeId;
    if (p.competition !== undefined) cd.competition = p.competition;
    if (p.referenceScore !== undefined) cd.referenceScore = p.referenceScore;
    if (p.voicePack !== undefined) cd.voicePack = p.voicePack;
  }
  return candidateData;
}
