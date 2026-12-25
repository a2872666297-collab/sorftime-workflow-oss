// run-discovery-helpers.mjs — 蓝海发现阶段扫描/类目预排/并发取数/三类目闸判定（从 run-discovery.mjs 拆出，行为不变）
import {potentialProductKey} from './discovery-checkpoint.mjs';
import {categoryReportKey, categoryTrendKey} from './discovery-checkpoint.mjs';
import {dayOf, loadCategoryReport, loadCategoryTrend, reportCoarseSkip} from './discovery-cache.mjs';
import {marketCoverage} from './discovery-prior.mjs';
import {applyDeadWaterGate} from './signals.mjs';
import {structPrefilterForCtx} from './category-prefilter.mjs';

export async function scanMarketRows(ctx, discoveryCheckpoint) {
  const {SITE, INDEX_MAX_PAGES, INDEX_SCAN_ARGS, rows, guardedCall, log} = ctx;
  const byMarket = new Map();
  for (const dw of ctx.directions) {
    for (let page = 1; page <= INDEX_MAX_PAGES; page += 1) {
      let raw;
      const ppArgs = {
        amz_site: SITE,
        search_name: dw,
        page,
        ...INDEX_SCAN_ARGS,
      };
      const ppKey = potentialProductKey(ppArgs);
      try {
        if (discoveryCheckpoint.has(ppKey)) raw = discoveryCheckpoint.get(ppKey);
        else {
          raw = await guardedCall('potential_product', ppArgs);
          raw = discoveryCheckpoint.set(ppKey, raw, {tool: 'potential_product'});
        }
      } catch (e) {
        log(`  「${dw}」第 ${page} 页失败：${String(e?.message ?? e).slice(0, 80)}`);
        break;
      }
      const items = rows(raw);
      if (!items.length) break;
      let add = 0;
      for (const p of items) {
        const subs = Array.isArray(p.sub_category) ? p.sub_category : [];
        const sub = subs.find((s) => Array.isArray(s) && s[0] && s[1]);
        if (!sub) continue;
        const nodeId = String(sub[1]);
        const name = String(sub[0]);
        if (!byMarket.has(nodeId))
          byMarket.set(nodeId, {nodeId, name, hits: 0, asins: new Set(), rows: [], words: new Set()});
        const m = byMarket.get(nodeId);
        // 2026-12-10 补：记下"这个类目被哪些方向词带出来"——命中条数只说明货多，
        // 被多少个不同方向词带出来才说明这个类目的机会是不是广泛出现（评审提的偏差点）。
        m.words.add(dw);
        if (!m.asins.has(p.asin)) {
          m.asins.add(p.asin);
          if (!p.__dir) p.__dir = dw;
          m.hits += 1;
          add += 1;
          // 2026-12-10 用户定调：货只从隐赚榜来。所以榜上这一行本身就要留着当候选，
          // 不能只拿它反推类目、再回类目列表里另外拉货（那样出的品根本不是隐赚榜里的）。
          m.rows.push(p);
        }
      }
      log(`  「${dw}」第 ${page} 页 → ${items.length} 条，新增归堆 ${add} 条`);
      if (add < 3) break; // 这页基本没带回新货，下一页也白翻
    }
  }
  return byMarket;
}

export async function rankMarketsForValidation(ctx, allMarkets, spanCategoryRank, byMarket) {
  const {MARKETS, CREDIT_BUDGET, CREDIT_PER_TOOL, runLocalTask, blueoceanCategoryRankInput, log, endSpan} = ctx;
  // 类目验证最多占本轮积分预算的 40%（每类目约 category_report 2 + category_trend 25 积分）；显式 --markets 超预算时截断并打印；--credit-budget=0 是不设限，不能按 0 截成 0 个类目（评审 N1）
  const marketUnitCredits = (CREDIT_PER_TOOL?.category_report ?? 2) + (CREDIT_PER_TOOL?.category_trend ?? 25);
  const budgetCapMarkets =
    CREDIT_BUDGET > 0 ? Math.max(0, Math.floor((CREDIT_BUDGET * 0.4) / marketUnitCredits)) : MARKETS;
  const paidMarketCap = Math.min(MARKETS, budgetCapMarkets);
  // 2026-12-25 用户定调"做 1"：类目付费验证前的结构预筛（0 积分，只用榜上行免费字段，见 category-prefilter.mjs）
  const structPre = structPrefilterForCtx({...ctx, allMarkets}, {unitCredits: marketUnitCredits});
  const viableMarkets = structPre.kept;
  const structSkipped = structPre.skipped;
  if (structPre.note) log(structPre.note);
  let rankedMarkets = viableMarkets;
  const categoryRanking = {
    attempted: false,
    ok: null,
    total: allMarkets.length,
    structPrefilter: {min: structPre.minRows, skipped: structSkipped.length, viable: viableMarkets.length},
    paid: 0,
    model: null,
    calls: 0,
    errors: [],
    notes: {},
  };
  if (viableMarkets.length > 1) {
    try {
      const input = blueoceanCategoryRankInput(viableMarkets, {want: MARKETS});
      const res = await runLocalTask('blueocean-category-rank', input);
      categoryRanking.attempted = true;
      categoryRanking.ok = Boolean(res?.ok);
      categoryRanking.model = res?.model ?? null;
      categoryRanking.calls = 1;
      if (res?.ok) {
        const byId = new Map(viableMarkets.map((m, i) => [String(i + 1), m]));
        rankedMarkets = (res.value?.order ?? []).map((id) => byId.get(String(id))).filter(Boolean);
        categoryRanking.notes = res.value?.notes ?? {};
        log(
          `⓪ 类目预排：本地模型 ${res.model ?? 'qwen4'} 排了 ${viableMarkets.length} 个类目，前 ${Math.min(paidMarketCap, viableMarkets.length)} 个送付费验证`,
        );
      } else {
        categoryRanking.errors = res?.errors ?? ['本地类目排序没返回结果'];
      }
    } catch (e) {
      categoryRanking.attempted = true;
      categoryRanking.errors = [String(e?.message ?? e).slice(0, 160)];
    }
  }
  // 模型排的是先验顺序、不是证据；只把预算内前 paidMarketCap 个（≤--markets）送去花 25 积分验走势，失败退回粗排。
  const candidates = rankedMarkets.slice(0, paidMarketCap);
  Object.assign(categoryRanking, marketCoverage(allMarkets.length, candidates.length));
  log(
    `② 类目候选 ${byMarket.size} 个（结构预筛跳过 ${structSkipped.length} 个）→ 本地预排后验前 ${candidates.length} 个（--markets 上限 ${MARKETS}）`,
  );
  if (paidMarketCap < MARKETS)
    log(
      `   积分预算 ${CREDIT_BUDGET} 只够验前 ${paidMarketCap} 个类目（类目验证最多占预算 40%，每类目约 ${marketUnitCredits} 积分），后面的类目没验`,
    );
  endSpan(spanCategoryRank, {data: {ok: categoryRanking.ok, paid: candidates.length}});
  return {rankedMarkets, candidates, categoryRanking, structSkipped};
}

// 2026-12-11 第十一阶段：先把所有类目的指标取齐，再统一判。
// "增长的兄弟类目"要等所有类目的走势都在手里才算得出来；分两趟不增加调用。
export async function prefetchCategories(ctx, candidates, discoveryCheckpoint, categoryCache) {
  const {
    REPO,
    SITE,
    TOP3_MAX,
    HEADROOM_MIN,
    num,
    callCapability,
    amazonAdapter,
    guardedCall,
    parseCategoryTrend,
    seasonalityOf,
    isBudgetStopError,
  } = ctx;
  const prefetched = new Map();
  const cacheDay = dayOf();
  const PREFETCH_CONCURRENCY = Math.max(1, Math.min(4, candidates.length || 1));
  let prefetchCursor = 0;
  let prefetchStopped = false;
  const prefetchOne = async (c) => {
    if (prefetchStopped) {
      prefetched.set(c.nodeId, {error: '类目指标没去取：前面的调用已到额度/熔断线'});
      return;
    }
    let market;
    const reportKey = categoryReportKey(SITE, c.nodeId, c.name);
    try {
      market = await loadCategoryReport({
        REPO,
        day: cacheDay,
        site: SITE,
        nodeId: c.nodeId,
        name: c.name,
        checkpoint: discoveryCheckpoint,
        reportKey,
        cacheStats: categoryCache,
        fetchReport: () =>
          callCapability(amazonAdapter, 'market.categoryReport', c.nodeId, {site: SITE, keyword: c.name}),
        fetchSeeds: () => callCapability(amazonAdapter, 'market.seeds', c.name, {site: SITE}),
      });
    } catch (e) {
      const msg = String(e?.message ?? e).slice(0, 60);
      prefetched.set(c.nodeId, {
        error: /terminated/i.test(msg)
          ? `类目指标请求中断：${msg}（调用连接断了，不是接口返回无数据）`
          : `类目指标取不到：${msg}`,
      });
      if (isBudgetStopError?.(e) === true || String(e?.name ?? '') === 'BudgetExceeded') prefetchStopped = true;
      return;
    }
    const coarse = reportCoarseSkip(market, {top3Max: TOP3_MAX, headroomMin: HEADROOM_MIN, num});
    if (coarse.skip) {
      categoryCache.trendSkipped += 1;
      prefetched.set(c.nodeId, {
        market,
        trend: {ok: false, skipped: true, seriesPoints: [], reason: coarse.reasons.join('；')},
        seasonal: null,
      });
      return;
    }
    // 走势（判定口径在 blueocean/rules.mjs：扁平数组、剔除当月、同比优先）
    let trend;
    let seasonal = null;
    try {
      const t = await loadCategoryTrend({
        REPO,
        site: SITE,
        nodeId: c.nodeId,
        checkpoint: discoveryCheckpoint,
        trendKey: categoryTrendKey(SITE, c.nodeId),
        cacheStats: categoryCache,
        fetchTrend: () => guardedCall('category_trend', {node_id: c.nodeId, amz_site: SITE, trend_index: 0}),
      });
      trend = parseCategoryTrend(t);
      seasonal = seasonalityOf(trend.seriesPoints);
    } catch (e) {
      trend = {ok: false, error: String(e?.message ?? e).slice(0, 60)};
    }
    prefetched.set(c.nodeId, {market, trend, seasonal});
  };
  // 2026-12-16：类目报告按 node 彼此独立，串行等 604 个类目曾占全流程最多时间（留痕总等待 5147s）；
  // 只并发 4 个，调用次数、判定顺序、预算守卫都不变；哪个类目先回只影响等待时间，不影响按 candidates 原顺序统一判。
  await Promise.all(
    Array.from({length: PREFETCH_CONCURRENCY}, async () => {
      for (;;) {
        const i = prefetchCursor++;
        if (i >= candidates.length) return;
        await prefetchOne(candidates[i]);
      }
    }),
  );
  return prefetched;
}

export function evaluateCategoryGates(ctx, candidates, prefetched) {
  const {
    SITE,
    TREND_MIN,
    TOP3_MAX,
    HEADROOM_MIN,
    BLOCK_SEASONAL,
    MARKET_LINES,
    num,
    log,
    gateMarket,
    marketSignals,
    categoryGatingOf,
    siblingCategoryMatches,
  } = ctx;
  const passed = [];
  const blocked = [];
  function siblingGrowthOf(nodeId, name) {
    const others = candidates
      .filter((o) => o.nodeId !== nodeId)
      .map((o) => {
        const t = prefetched.get(o.nodeId)?.trend;
        return {name: o.name, yoy: t?.ok ? t.yoy : null};
      })
      .filter((o) => o.yoy !== null && o.yoy !== undefined);
    return siblingCategoryMatches(name, others);
  }
  for (const c of candidates) {
    const pre = prefetched.get(c.nodeId);
    if (!pre || pre.error) {
      blocked.push({...c, why: [pre?.error ?? '类目指标取不到']});
      continue;
    }
    const {market, trend, seasonal} = pre;

    const top3 = num(market?.competition?.top3ProductShare) ?? num(market?.raw?.top3_product_sales_share);
    const headroom = num(market?.competition?.reviewHeadroomPct);
    const sib = siblingGrowthOf(c.nodeId, c.name);
    const {why, highBase, trendCode} = gateMarket(
      {trend, top3ProductShare: top3, headroomPct: headroom, seasonal},
      {
        trendMin: TREND_MIN,
        top3Max: TOP3_MAX,
        headroomMin: HEADROOM_MIN,
        blockSeasonal: BLOCK_SEASONAL,
        siblingGrowth: sib.length,
      },
    );
    // 类目信号：只判已付费拿回的字段；退货率/自营/前三品牌贴标签沉底，死水（2026-12-22）例外，是硬淘汰。
    const comp = market?.competition ?? {};
    const marketSig = marketSignals(
      {
        category: c.name,
        returnRate: market?.quality?.returnRate,
        top3ProductShare: top3,
        top3BrandShare: comp.top3BrandShare,
        top3SellerShare: comp.top3SellerShare,
        amazonOwnedShare: comp.amazonOwnedShare,
        newProduct3mShare: comp.newProduct3mShare,
        chinaSellerShare: comp.chinaSellerShare,
        avgReviewCount: comp.avgReviewCount,
      },
      MARKET_LINES,
    );
    applyDeadWaterGate({why, site: SITE, marketSig}); // 死水硬门：见 signals.applyDeadWaterGate
    // 类目审核关卡（本地知识，0 积分）：只提示，不否决
    const gating = categoryGatingOf({category: c.name});

    const rec = {
      nodeId: c.nodeId,
      name: c.name,
      hits: c.hits,
      // 被多少个不同方向词带出来（判"机会是广泛出现还是只有某个词沾边"）
      wordCount: c.words ? c.words.size : null,
      // 隐赚榜里属于这个类目的那几行——过闸后直接从这里面挑品（货只从榜来）
      rows: c.rows ?? [],
      monthlySales: num(market?.demand?.monthlySalesVolume),
      monthlyAmount: num(market?.demand?.monthlySalesAmount),
      avgPrice: num(market?.demand?.avgPrice),
      top3ProductShare: top3,
      headroomPct: headroom,
      headroomTier: market?.competition?.reviewHeadroomTier ?? null,
      returnRate: marketSig.metrics.returnRate,
      // 补进来的类目信号：退货率 / 自营 / 前三品牌 / 新品占比 / 中国卖家占比 / 平均评论数
      marketSignals: marketSig.metrics,
      marketRisks: marketSig.risks,
      marketNotes: marketSig.notes,
      gating,
      trend,
      trendCode: trendCode ?? null,
      seasonal,
      trendSiblings: sib,
    };
    // 类目闸恢复硬淘汰：不满足就 blocked，不能进候选池。
    if (why.length) blocked.push({...rec, why, highBase});
    else passed.push({...rec, highBase});
    log(
      `  ${why.length ? '✗' : '✓'} ${c.name}（同比 ${trend?.yoy ?? '无'}% / 前三 ${top3 ?? '缺'}% / 余量 ${headroom === null ? '缺' : `${headroom}%`} / 季节 ${seasonal?.ok ? `${seasonal.ratio}倍` : '判不了'}）${highBase ? '｜high-base' : ''}${why.length ? ` → ${why.join('；')}` : ''}${marketSig.risks.length ? `｜提醒：${marketSig.risks.join('；')}` : ''}`,
    );
  }
  return {passed, blocked};
}
