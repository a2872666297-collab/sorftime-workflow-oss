// run-scan-controls.mjs — 类目扫描的控制状态与止损/预留/预算闭包（从 run-scan.mjs 拆出，行为不变）
import {stats as budgetStats} from '../../../platforms/core/budget.mjs';
import {isMissing} from '../rules.mjs';
import {DEFAULT_TARGET_MARKETS} from './market-rules.mjs';
import {zeroStreakOf} from './scan-decisions.mjs';
import {BOARD_PULL_CALLS, SCAN_CALLS_PER_MARKET} from './call-budget.mjs';

export function createScanControls(ctx, allMarkets) {
  const {adapter, caps, cats, directed, log, settings, wantMarkets, wantN} = ctx;
  const salesRefillOn = caps.detailSalesMonthly === true;
  const sentinelNoSalesOf = (rows) =>
    rows.filter((r) => isMissing(r.salesMonthly) && Number(r.product?.salesCumulative) > 0).length;
  const emptyDropped = () => ({
    indexTotal: 0,
    indexCrossCategory: 0,
    indexNoSales: 0,
    indexNoSalesSentinel: 0,
    salesTotal: 0,
    salesCrossCategory: 0,
    salesNoSales: 0,
    salesNoSalesSentinel: 0,
    belowFloor: 0,
  });
  const healthyEntered = 0;
  const dynamicRefills = 0;
  const dynamicWordSwitches = 0; // 2026-12-03：出货率太低时换一批词，最多换一次，防一条道烧到上限
  // 跨类目出货目标（盲扫且没给 --want 时）：至少 minDistinctMarkets 个不同类目、且跨 minIndustries 个行业各出"可做"才收手。
  // --categories=N / --industries=K 显式给；不给时出货类目目标是 DEFAULT_TARGET_MARKETS（2026-12-04 从 3 放到 10，之前 12-03 复盘就说过 3 个太少）
  const blindScan =
    !directed &&
    wantN === null &&
    settings.vertical !== 'cluster' &&
    settings.vertical !== 'auto' &&
    (wantMarkets !== null || settings.markets >= 3);
  const minDistinctMarkets = blindScan ? (wantMarkets ?? DEFAULT_TARGET_MARKETS) : null;
  const minIndustries =
    minDistinctMarkets !== null && Number.isFinite(Number(settings.industries)) && Number(settings.industries) > 0
      ? Number(settings.industries)
      : 1;
  const isYielding = (m) => (m.picks ?? []).some((p) => p?.verdict === '可做' || p?.verdict === '擦线');
  const distinctYielding = () =>
    new Set(allMarkets.filter(isYielding).map((m) => String(m.rec?.id ?? m.rec?.name ?? ''))).size;
  const distinctIndustries = () =>
    new Set(
      allMarkets
        .filter(isYielding)
        .map((m) => String(m.rec?.direction ?? '').toLowerCase())
        .filter(Boolean),
    ).size;
  const distinctGoalMet = () =>
    minDistinctMarkets !== null && distinctYielding() >= minDistinctMarkets && distinctIndustries() >= minIndustries;
  // 零出货硬止损（2026-12-03 夜）：连续 N 个类目没出可做品就停，不再往下烧调用。
  // 当晚实证：出货好的几轮最长连续 10 个没货，差的几轮连续 13–18 个；21:02 那轮 34 个类目里 31 个连续没货，
  // 300 次调用只换来 1 个可做。原来的"出货率止损"只换一次词、不停，照样烧到上限。
  // 默认 15（自定线，--zero-streak 可改，0 = 关闭）：高于好几轮的最长空档，不至于把后来能出货的轮次提前掐掉
  const zeroStreakN = Math.max(0, Math.floor(Number(settings.zeroStreak ?? 15)) || 0);
  const zeroBaseline = {value: 0}; // 换词后从这里重新数：新词捞到的类目也要有"连续 N 个"的机会
  const zeroStreakStopped = null; // 停扫时记 {streak, scanned, yielding, limit}
  const zeroStreakNow = () => zeroStreakOf(allMarkets, {baseline: zeroBaseline.value, isYielding});
  const zeroStreakStop = () => zeroStreakN > 0 && !distinctGoalMet() && zeroStreakNow() >= zeroStreakN;
  // 类目走势什么时候查（2026-12-04）：这一调用实测 25 额度一次，是整轮最贵的一笔。以前每个过了大盘的类目都查，
  // 没出货的类目也各花 25。现在（--trend-check=yielding，默认）：
  //   · 缓存里已有走势的类目（7 天内取过，不花钱）照旧在拉榜之前查——季节撞淡季、腰斩退潮的类目照样不花拉榜与详情；
  //   · 要现取的，等这个类目出了可做再补查，每轮最多 --trend-max 个（默认 3）；没轮到补查的，报告写明"类目走势没查"。
  //   --trend-check=all 回到老行为（每个健康类目先查），off 不查。
  const trendModeRaw = String(settings.trendCheck ?? 'yielding');
  const trendMode = trendModeRaw === 'all' || trendModeRaw === 'off' ? trendModeRaw : 'yielding';
  // 适配器能回答"走势在不在缓存里"才分先查 / 后查；答不了的（别的平台、测试假端点）一律先查，老行为不变
  const canPeekTrend = typeof adapter.hasCategoryTrend === 'function';
  const trendPaidLeft = trendMode === 'yielding' ? Math.max(0, Math.trunc(Number(settings.trendMax ?? 3)) || 0) : 0;
  const trendCheckedCount = {paid: 0, cached: 0, skipped: 0};
  // 类目精准捞品开没开（--node-pages，非隐赚货源）：默认 0 = 关，品只从隐赚榜来；显式开了报告首屏"品从哪来"才照实写
  const nodeTopupPagesWanted = Math.max(0, Math.trunc(Number(settings.indexNodePages ?? 0)) || 0);
  const nodeTopupOn =
    settings.indexOnly && nodeTopupPagesWanted > 0 && caps.bestSellers && typeof adapter.listBestSellers === 'function';
  // 广告费闸的本站可用性（2026-12-03 夜）：数一数本轮每个类目主词拿没拿到转化率。
  // 德站实测：关键词接口不返回转化率（当晚 16 个词全是 0），"广告费占售价比"全站算不出来，
  // 而这条线默认"必须能算"→ 每个品最多到待核，"可做"结构上不可能出现。报告必须把这话说出来，不能只写"可做 0"
  const adCvrStats = {total: 0, withCvr: 0};
  const adCvrBlind = () => !(!caps.keywordCpc || adCvrStats.total < 3 || adCvrStats.withCvr > 0);
  // 安全行业直筛来的类目先查关键词再查走势（非叶子大类多）；别的发现通道保持"先走势后关键词"
  const keywordsBeforeTrend = Boolean(cats.topNodesUsed?.length) && !directed;
  // 给深挖算账预留额度（2026-12-08 修）：开了深挖、手里已经有可做的品，再扫一个类目的预算不够就不再开扫。
  // 额度守卫上另有分段线兜底（见 runFlow 开头的 reserveCallsForLater）：这条只是"明知不够就别开扫"，省得扫一半被掐。
  // 以前只在一整批类目扫完后才看一眼"用了 55% 没有"——一批 8 个类目能在批内把上限吃光，算账一次调用都没轮到。
  const deliverableSoFar = () =>
    allMarkets.reduce(
      (n, m) => n + (m.picks ?? []).filter((p) => p?.verdict === '可做' || p?.verdict === '擦线').length,
      0,
    );
  const deepReserveReached = () => {
    const bs = budgetStats();
    if (!(settings.deep > 0) || deliverableSoFar() === 0 || bs.stageCeiling === null || bs.stageCeiling === undefined)
      return false;
    // 分段线本身连一个类目都装不下（上限很小的时候）：这条"明知不够就别开扫"不适用，交给分段线硬拦
    if (bs.stageCeiling < SCAN_CALLS_PER_MARKET) return false;
    return bs.calls + SCAN_CALLS_PER_MARKET > bs.stageCeiling;
  };
  // 先验也要给拉榜留后手（2026-12-08 TikTok 真跑）：先验里要花钱的两步（补占比、类目走势）每个类目 2 次，
  // 12 个方向词 + 8 个类目的先验把扫描额度吃到分段线，查完全该跳过，榜一次没拉、0 个品。
  // 扫描额度扣掉还没花的那几步之后连"主词 + 拉一次榜"都不够的，这个类目的先验不查了、直接往下拉榜；
  // 代价是这个类目的季节 / 退潮线没判，记在 m.priorSkippedForBudget 上，报告的局限段照实写。
  // 没开深挖算账（没有分段线）时按整轮上限算，同样留后手。
  // keep = 查完这一步以后还得剩几次；榜已经拉完才回头补查的那一步传 0（后面没有榜要拉了）
  const priorBudgetOk = (paidLeft, keep = BOARD_PULL_CALLS) => {
    const bs = budgetStats();
    const cap = bs.stageCeiling !== null && bs.stageCeiling !== undefined ? bs.stageCeiling : bs.maxCalls;
    if (!(cap > 0)) return true;
    return cap - bs.calls - paidLeft >= keep;
  };
  const skipPriorForBudget = (m, what, afterBoard = false) => {
    // 同一个类目可能两步都跳（占比、走势各一条日志，字段上并成一句）
    m.priorSkippedForBudget = m.priorSkippedForBudget ? `${m.priorSkippedForBudget}、${what}` : what;
    // afterBoard：榜已经拉完、出了可做才回头补查走势的那一步（1.5'）——这时说"直接拉榜"就不对了
    log?.(
      afterBoard
        ? `细分类目 ${m.rec.name}：额度不够补查先验里的${what}，榜已经拉完、这一步不查了（这个类目的季节 / 退潮线没判，报告里照实写）`
        : `细分类目 ${m.rec.name}：额度不够先查完先验再拉榜，${what}不查了、直接拉榜（这个类目的季节 / 退潮线没判，报告里照实写）`,
    );
  };
  return {
    salesRefillOn,
    sentinelNoSalesOf,
    emptyDropped,
    healthyEntered,
    dynamicRefills,
    dynamicWordSwitches,
    blindScan,
    minDistinctMarkets,
    minIndustries,
    isYielding,
    distinctYielding,
    distinctIndustries,
    distinctGoalMet,
    zeroStreakN,
    zeroBaseline,
    zeroStreakStopped,
    zeroStreakNow,
    zeroStreakStop,
    trendMode,
    canPeekTrend,
    trendPaidLeft,
    trendCheckedCount,
    nodeTopupPagesWanted,
    nodeTopupOn,
    adCvrStats,
    adCvrBlind,
    keywordsBeforeTrend,
    deliverableSoFar,
    deepReserveReached,
    priorBudgetOk,
    skipPriorForBudget,
  };
}
