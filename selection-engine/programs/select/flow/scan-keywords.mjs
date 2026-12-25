// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：scanMarketKeywords
import {BudgetExceeded} from '../../../platforms/core/budget.mjs';
import {categoryTrend} from '../trends.mjs';
import {
  AD_EXCLUDE_STATUS,
  AD_HEAVY_HINT,
  adGate,
  chooseMainKeyword,
  excludeCategory,
  isMissing,
  pickNames,
  round,
  volumeOf,
} from '../rules.mjs';
import {boardWordForCategory} from '../vertical.mjs';

export async function scanMarketKeywords(ctx) {
  const {
    adCvrStats,
    adapter,
    canPeekTrend,
    caps,
    categoryMode,
    day,
    directed,
    keywordsBeforeTrend,
    log,
    m,
    marketNarrow,
    nodeId,
    priorBudgetOk,
    productNarrow,
    settings,
    skipPriorForBudget,
    symbol,
    trendCheckedCount,
    trendMode,
  } = ctx;
  let {healthyEntered} = ctx;

  // 关键词与类目走势的先后按发现通道定（2026-12-03）：
  //   · 安全行业直筛（category_search_from_top_node）会把非叶子大类一起带回来（实测 9 个里 5 个查不到关键词词表）——
  //     先查关键词，词表为空当场止步，不花走势那 1 次；
  //   · 方向词 / 全站直筛带回来的基本是叶子类目——保持老顺序先查走势，季节撞淡季的类目不花关键词。
  // trendGate 返回 'skip'（当场排除）/ 'stop'（调用上限）/ 'next'（继续）
  // 拉榜之前查不查走势：all 一律查；yielding 只在"缓存里已有、不花钱"时先查，要现取的等出了可做再补查（见 1.5'）；off 不查
  // 走势在不在缓存里：适配器答不了的（别的平台、假端点）→ null，一律先查；只认严格的 true
  //（适配器要是写成 async，返回的是 Promise，不算"有缓存"）
  const trendCachedHere = !canPeekTrend ? null : adapter.hasCategoryTrend(m.rec.id) === true;
  const trendUpFront = trendMode === 'all' || (trendMode === 'yielding' && trendCachedHere !== false);
  let trendDone = false;
  const trendGate = async (afterBoard = false) => {
    // 1.5 类目走势（2026-11-30 / 2026-12-03 升级）：
    //     腰斩级下滑降级沉底；非季节专场下命中强脉冲或到仓撞淡季的类目，在拉榜之前当场跳过（省下 10+ 次调用、不占健康类目名额）
    if (!(caps.categoryTrend && m.recFull)) return 'next';
    // 额度不够查完走势再拉榜（见 priorBudgetOk）：走势不查、接着往下拉榜；这个类目的季节 / 退潮线没判。
    // 榜拉完才补查的那一步不用给拉榜留后手，只要还够这一次调用就查
    if (!(afterBoard ? priorBudgetOk(1, 0) : priorBudgetOk(1))) {
      skipPriorForBudget(m, '走势', afterBoard);
      trendCheckedCount.skipped += 1;
      return 'next';
    }
    try {
      const wasCached = trendUpFront && trendMode !== 'all';
      const rawTrend = await adapter.getCategoryTrend(m.rec.id);
      trendCheckedCount[wasCached ? 'cached' : 'paid'] += 1;
      const t = categoryTrend(rawTrend?.points ?? rawTrend?.data ?? rawTrend, {asOf: day});
      m.market.categoryTrend = t;
      const sn = t.seasonality;
      const skipSeasonal =
        marketNarrow.seasonal !== 'only' &&
        sn?.ok &&
        (sn.level === 'pulse' || (sn.level === 'seasonal' && sn.arrival?.missesPeak));
      if (skipSeasonal) {
        m.market.status = '排除：季节脉冲/到仓撞淡季';
        m.market.reason = `类目季节波动大（峰谷比 ${sn.peakToOffRatio} 倍，旺季 ${(sn.peakMonths ?? []).join('/')} 月${sn.arrival?.missesPeak ? `；预计 ${sn.arrival.arrivalMonth} 月到仓撞淡季` : ''}），不适合当下当全年稳态款压货`;
        log?.(
          `细分类目 ${m.rec.name}：先验走势即跳过（${m.market.reason}），省下${keywordsBeforeTrend ? '拉榜与详情' : '关键词与拉榜'}调用`,
        );
        return 'skip';
      }
      if (t.ok && t.severe) {
        if (!directed) {
          m.market.status = '排除：类目腰斩退潮';
          m.market.trendPenalty = true;
          m.market.reason = `类目近 ${t.months} 个月 ${t.pct}%（${t.fromPeriod} → ${t.toPeriod}），腰斩级下滑——盲扫直接跳过，省下拉榜与详情调用`;
          log?.(`细分类目 ${m.rec.name}：先验走势即跳过（${m.market.reason}）`);
          return 'skip';
        }
        m.market.status = '候选（退潮降级）';
        m.market.trendPenalty = true;
        m.market.reason = `类目近 ${t.months} 个月 ${t.pct}%（${t.fromPeriod} → ${t.toPeriod}），腰斩级下滑——降级沉底，不排除`;
      }
    } catch (err) {
      if (!(err instanceof BudgetExceeded)) throw err;
      m.market.categoryTrend = {ok: false, note: '调用上限'};
      m.stoppedBy = '调用上限';
    }
    return m.stoppedBy ? 'stop' : 'next';
  };
  if (!keywordsBeforeTrend && trendMode !== 'off' && trendUpFront) {
    const st = await trendGate();
    trendDone = caps.categoryTrend && Boolean(m.recFull);
    if (st === 'skip') return {flow: 'continue', healthyEntered};
    if (st === 'stop') return {flow: 'break', healthyEntered};
  }

  // 2 定关键词 + 广告闸：只给过了市场体检的健康类目花关键词调用
  //   （2026-12-03 调序：关键词提到类目走势前面——词表为空的类目连走势那 1 次都不该花）
  if (caps.keywords) {
    try {
      const kwRows = await adapter.listKeywords(nodeId, m.rec.name ?? null);
      m.keywords = kwRows.filter((k) => !isMissing(volumeOf(k))).sort((a, b) => volumeOf(b) - volumeOf(a));
    } catch (err) {
      if (!(err instanceof BudgetExceeded)) throw err;
      m.stoppedBy = '调用上限';
    }
    const vetoWord =
      categoryMode === 'block'
        ? (kw) =>
            excludeCategory({name: String(kw ?? '')}, settings.excludeWords ?? [], {allowRegulated: false}).reasons
              .length > 0
        : null;
    m.names = pickNames(m.keywords, m.rec.name, {max: settings.namesPerMarket, avoid: vetoWord});
  }
  if (m.stoppedBy) return {flow: 'break', healthyEntered};
  // 2.1 关键词词表止损（2026-12-03）：词表为空 = 非叶子大类或过细类目（实测 Garden Sculptures / Carts & Stands /
  //     Car Travel Accessories / Cricket 全是这样）：没有主词就算不出广告费占售价比，里面的品最多只能算待核。
  //     以前这种类目照样花走势 + 2 页拉榜 + 3–7 次详情，上一轮 27 次调用换来 0 个可做。记成"排除"，同一套规则 7 天内不再进
  if (caps.keywords && caps.adData && !directed && m.keywords.length === 0) {
    m.market.status = '排除：无关键词词表';
    m.market.reason =
      '这个节点查不到带搜索量的关键词（多半是非叶子大类或过细类目）：没有主词就算不出广告费占售价比，里面的品最多只能算待核——不花走势、拉榜与详情调用';
    log?.(`细分类目 ${m.rec.name}：关键词词表为空，按非叶子大类跳过（省下走势、拉榜与详情调用）`);
    return {flow: 'continue', healthyEntered};
  }
  const needBoardWords = settings.source !== 'sales' && caps.opportunityBoard;
  if (needBoardWords && !m.names.length) {
    const fallback = boardWordForCategory(m.rec.name);
    if (fallback) {
      m.names = [fallback];
      log?.(`细分类目 ${m.rec.name}：没有关键词数据，用类目名当榜词`);
    } else {
      m.market = {
        nodeId,
        name: m.rec.name,
        status: '未取到',
        pass: [],
        fail: [],
        unknown: [],
        passCount: 0,
        failCount: 0,
      };
      if (!m.stoppedBy) m.stoppedBy = '没有取到关键词';
      log?.(`细分类目 ${m.rec.name}：没有可用关键词，跳过`);
      return {flow: 'continue', healthyEntered};
    }
  }
  const chosenEarly = caps.keywords
    ? chooseMainKeyword(m.keywords, null, m.rec.name, {needAd: caps.adData === true})
    : {main: m.rec.direction ?? null, by: null};
  const kwRow = m.keywords.find((x) => x.keyword === chosenEarly.main) ?? {};
  const cvr = !isMissing(kwRow.purchaseCvr) ? kwRow.purchaseCvr : null;
  if (caps.adData === true) {
    adCvrStats.total += 1;
    if (!isMissing(cvr) && Number(cvr) > 0) adCvrStats.withCvr += 1;
  }
  if (caps.keywordCpc) {
    const refAvg = m.recFull?.demand?.avgPrice ?? m.rec.demand?.avgPrice ?? null;
    const gate = adGate({
      cpc: kwRow.cpc,
      cvr,
      price: refAvg,
      maxShare: settings.adShareMax,
      priceCeiling: settings.priceCeiling ?? productNarrow.priceMax,
      symbol,
    });
    const lowPricePreset = productNarrow.priceMax !== null && productNarrow.priceMax <= 25;
    const extremeAd =
      !isMissing(gate.adCostPerOrder) &&
      !isMissing(productNarrow.priceMax) &&
      gate.adCostPerOrder > productNarrow.priceMax * 0.75;
    m.adGate = {main: chosenEarly.main, cpc: kwRow.cpc ?? null, cvr: round(cvr, 2), extreme: extremeAd, ...gate};
    // 类目级的广告闸只贴提醒、不拦路（2026-12-04 用户定调）：主词广告费是"每单都靠大词广告带来"的保守估算，
    // 不代表本品的长尾词，也不算自然流出的单。以前主词每单广告费超过售价上限 75% 就整个类目不拉榜，
    // 新类目在拉榜之前就被打发了。要硬卡显式传 adShareSoft: false（保持原口径）
    if (
      settings.adShareSoft === false &&
      ((gate.hopeless === true && !lowPricePreset) || (extremeAd && gate.pass === false))
    ) {
      m.market.status = AD_EXCLUDE_STATUS;
      m.market.reason = gate.reason ?? `主词每单广告费 ${symbol}${gate.adCostPerOrder} 超过售价上限的 75%`;
      log?.(`细分类目 ${m.rec.name}：${m.market.reason} → 不拉榜`);
      return {flow: 'continue', healthyEntered};
    }
    if (gate.hopeless === true || gate.pass === false || extremeAd) {
      log?.(
        `细分类目 ${m.rec.name}：大词广告费偏高（${gate.reason ?? `主词每单广告费 ${symbol}${gate.adCostPerOrder} 超过售价上限的 75%`}），只贴提醒不拦路，继续拉榜；品级照常判，报告里标"${AD_HEAVY_HINT}"`,
      );
    }
  }

  // 类目走势放在关键词之后（安全行业直筛通道）：非叶子大类在关键词处就止住，连走势那 1 次都不花
  if (keywordsBeforeTrend && trendMode !== 'off' && trendUpFront) {
    const st = await trendGate();
    trendDone = caps.categoryTrend && Boolean(m.recFull);
    if (st === 'skip') return {flow: 'continue', healthyEntered};
    if (st === 'stop') return {flow: 'break', healthyEntered};
  }

  // 通过市场体检 + 关键词 + 广告闸 + 季节走势校验，正式进入这个健康类目！
  // （2026-12-03 后移：被关键词止损 / 广告闸 / 走势拦下的类目不算健康类目，不占名额）
  healthyEntered += 1;
  return {flow: 'next', healthyEntered, chosenEarly, cvr, kwRow, trendDone, trendGate};
}
