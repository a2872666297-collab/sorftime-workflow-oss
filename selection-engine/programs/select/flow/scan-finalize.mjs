// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：finalizeMarketPicks
import {BudgetExceeded} from '../../../platforms/core/budget.mjs';
import {keywordInput, runTask} from '../../../local/tasks.mjs';
import {dailySnapshotTrend, TREND_THRESHOLDS} from '../trends.mjs';
import {caveatCountOf, caveatHintsOf, chooseMainKeyword, isMissing, pickViable} from '../rules.mjs';

export async function finalizeMarketPicks(ctx) {
  const {
    adapter,
    caps,
    chosenEarly,
    log,
    m,
    rows,
    settings,
    trendCheckedCount,
    trendGate,
    trendMode,
    useLocal,
    wantSalesRefill,
  } = ctx;
  let {trendDone, trendPaidLeft} = ctx;

  // 一类一个（2026-12-03 用户定调）：同一个类目里留最该试的那个（评论最少、卖得最多），
  // 其余降成待核当备胎——并列两个同款类目，对新手等于没多一个选择。
  const perCategoryCap = Math.max(0, Number(settings.maxPicksPerCategory) || 0);
  if (perCategoryCap > 0) {
    const oks = m.flagged.filter((x) => x.verdict === '可做');
    if (oks.length > perCategoryCap) {
      // 不带提醒的先留（2026-12-04）：同样是可做，不用靠长尾/自然流、不用先核高价的那个更该先试；再按评论最少、卖得最多
      const keep = [...oks]
        .sort(
          (a, b) =>
            caveatCountOf(a) - caveatCountOf(b) ||
            (a.row?.reviewCount ?? 1e9) - (b.row?.reviewCount ?? 1e9) ||
            (b.row?.salesMonthly ?? 0) - (a.row?.salesMonthly ?? 0),
        )
        .slice(0, perCategoryCap);
      const keepSet = new Set(keep.map((x) => String(x.row?.id)));
      m.flagged = m.flagged.map((x) =>
        x.verdict === '可做' && !keepSet.has(String(x.row?.id))
          ? {...x, verdict: '待核', pending: [...(x.pending ?? []), '同类目已选更优的那个，这个留作备胎']}
          : x,
      );
      log?.(
        `细分类目 ${m.rec.name}：同类目只留 ${perCategoryCap} 个可做，其余 ${oks.length - keep.length} 个转待核备胎`,
      );
      // 留下的可做要排到备胎前面（2026-12-04 修）：flagged 是转备胎之前排的序，备胎要是排在它前面，
      // 下面"每类目取前几个"会先把备胎取满、把这个类目唯一的可做挤出去
      m.flagged = [...m.flagged].sort((a, b) => (a.verdict === '可做' ? 0 : 1) - (b.verdict === '可做' ? 0 : 1));
    }
  }
  // 1.5' 走势补查（--trend-check=yielding）：前面没查（因为要现取、25 额度一次）的类目，出了可做才查，每轮最多 --trend-max 个。
  // 查出来是季节撞淡季 / 腰斩退潮 → 下面"市场已排除"那段会把这个类的品挡在清单外，详情没白花在能进清单的品上。
  // 没轮到补查的（名额用完）不算错：m.trendChecked 留 false，报告里写"类目走势没查"。
  if (
    trendMode === 'yielding' &&
    !trendDone &&
    trendPaidLeft > 0 &&
    caps.categoryTrend &&
    m.recFull &&
    !m.stoppedBy &&
    m.flagged.some((x) => x.verdict === '可做')
  ) {
    trendPaidLeft -= 1;
    const st = await trendGate(true);
    trendDone = st !== 'stop';
    if (st === 'skip')
      log?.(
        `细分类目 ${m.rec.name}：出了可做才补查走势，查完是"${m.market.reason ?? m.market.status}"——这一类的品不进清单`,
      );
    if (st === 'stop') return {flow: 'break', trendDone, trendPaidLeft};
  } else if (trendMode === 'yielding' && !trendDone && m.flagged.some((x) => x.verdict === '可做')) {
    trendCheckedCount.skipped += 1;
  }
  m.trendChecked = Boolean(m.market.categoryTrend);
  m.counts = {
    可做: m.flagged.filter((x) => x.verdict === '可做').length,
    待核: m.flagged.filter((x) => x.verdict === '待核').length,
    不做: m.flagged.filter((x) => x.verdict === '不做').length,
  };
  // 取一批：可做排在待核前面，组内保持原顺序（2026-12-08 Shopee 真跑：--deep=1 的那一次算账名额花在了常识闸判
  // "用了宜家品牌名"的待核上，两个可做的衣架一个没算——榜上的先后不等于值不值得先花积分）
  const verdictRank = (v) => (v === '可做' ? 0 : v === '待核' ? 1 : 2);
  const ordered = m.flagged
    .map((x, i) => ({x, i}))
    .sort((a, b) => verdictRank(a.x.verdict) - verdictRank(b.x.verdict) || a.i - b.i)
    .map((y) => y.x);
  m.picks = pickViable(ordered, {count: settings.perMarket, maxPerType: settings.maxPerType ?? 3});
  // 排序层：扫到的行要**留下来**，只留三个计数（可做/待核/不做）就没法排名次。
  // 这里只负责不丢数据，排序与名次在渲染层做（card.mjs 的 buildRanks），不在流程里重算判据。
  const numOf = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  m.rankRows = m.flagged.map((x) => {
    const r = x.row ?? {};
    return {
      id: String(r.id ?? ''),
      title: String(r.title ?? '').slice(0, 80),
      price: numOf(r.priceUsd ?? r.price),
      salesMonthly: numOf(r.salesMonthly),
      reviewCount: numOf(r.reviewCount),
      star: numOf(r.star),
      weightKg: numOf(r.weightKg),
      verdict: x.verdict ?? null,
      reason: Array.isArray(x.reasons) ? (x.reasons[0] ?? null) : null,
    };
  });
  // 市场已被硬线排除（退货率/中国卖家）时，里面的品不进清单、也不写台账
  if (String(m.market.status).startsWith('排除')) {
    m.picksSkipped = {count: m.picks.length, reason: m.market.reason ?? m.market.status};
    log?.(`细分类目 ${m.rec.name}：市场已排除（${m.picksSkipped.reason}），${m.picks.length} 个品不进清单`);
    m.picks = [];
  }
  // 5.5 日销快照（2026-11-30 / 2026-12-03 节流）：CLI 的 AsinSalesVolume 每次花 1 次调用，初筛默认关闭（留到深挖或显式传 salesTrendSample 时才查），
  // 省 6 次/类目，让 60–80 次上限够扫完 6–8 个健康类目而不是才扫 2 个类目就撞墙。
  const salesTrendN = settings.salesTrendSample ?? (settings.deep > 0 ? 6 : 0);
  if (caps.salesHistory && m.picks.length && salesTrendN > 0) {
    const sample = Math.min(m.picks.length, salesTrendN);
    for (const p of m.picks.slice(0, sample)) {
      try {
        const h = await adapter.getSalesHistory(p.row.id);
        // kind 由适配器给：亚马逊/CLI 是 'monthly'（每天记一条月销），
        // Walmart 是 'daily'（父体日销序列）。两者都是一条时间序列，但单位不同，
        // 传错会让"近 14 天跌了 X%"被读成月销在跌。
        const t = dailySnapshotTrend(h?.monthly ?? [], {
          days: settings.salesTrendDays ?? TREND_THRESHOLDS.days,
          kind: h?.kind ?? 'monthly',
        });
        p.salesTrend = t;
        if (t.ok && t.pct <= TREND_THRESHOLDS.restockDropPct) {
          const caliber = h?.kind === 'daily' ? '日销序列' : '月销快照';
          p.trendDowngrade = `${caliber}近 ${t.days} 天 ${t.pct}%，疑似补货撑的`;
          if (p.verdict === '可做') p.verdict = '待核';
        }
      } catch (err) {
        if (!(err instanceof BudgetExceeded)) throw err;
        p.salesTrend = {ok: false, note: '调用上限'};
      }
    }
    m.counts = {
      可做: m.flagged.filter((x) => x.verdict === '可做').length,
      待核: m.flagged.filter((x) => x.verdict === '待核').length,
      不做: m.flagged.filter((x) => x.verdict === '不做').length,
    };
  }
  // 可做里带"只提醒"标签的要说清（2026-12-04）：日志是排查"这个类目出的货干不干净"的第一手
  const caveatedOk = m.flagged.filter((x) => x.verdict === '可做' && caveatCountOf(x) > 0);
  const caveatLabels = [...new Set(caveatedOk.flatMap(caveatHintsOf))];
  // 月销哨兵（2026-12-08）："月销缺 N"里的 N 大半是平台没给月销（整榜回 0、累计有数），不是这些品真没销量——
  // 日志要把这个说破，不然读日志的人会把整榜待核理解成"整榜没销量"
  const sentinelNoSales = (m.dropped.indexNoSalesSentinel ?? 0) + (m.dropped.salesNoSalesSentinel ?? 0);
  log?.(
    `细分类目 ${m.rec.name}：机会榜 ${m.dropped.indexTotal} 条（跨类 ${m.dropped.indexCrossCategory}、月销缺 ${m.dropped.indexNoSales}），` +
      `畅销榜 ${m.dropped.salesTotal} 条（跨类 ${m.dropped.salesCrossCategory}、月销缺 ${m.dropped.salesNoSales}），合并剩 ${rows.length} 条；` +
      `可做 ${m.counts.可做}、待核 ${m.counts.待核}、不做 ${m.counts.不做}；蓝海分 ${isMissing(m.score?.total) ? '缺' : m.score.total}，` +
      `满足 ${m.market.passCount ?? 0}/${(m.market.passCount ?? 0) + (m.market.failCount ?? 0)} 条判据，${m.market.status}` +
      (caveatedOk.length ? `；可做里 ${caveatedOk.length} 个带提醒：${caveatLabels.join('、')}` : '') +
      (sentinelNoSales > 0
        ? `；其中 ${sentinelNoSales} 行的月销是 0 哨兵（累计销量有数，接口这轮没给月销），按"月销没采到"判不了月销线${wantSalesRefill ? '，查详情带回月销后再判' : '（这轮不查详情补月销）'}`
        : ''),
  );
  // 6 验证流量侧：关键词分组（本地模型）→ 主词 → CPC 与购买转化率
  try {
    let grouping = null;
    if (useLocal && m.keywords.length) grouping = await runTask('keyword-grouping', keywordInput(m.keywords));
    const chosen = caps.keywords
      ? chooseMainKeyword(m.keywords, grouping, m.picks?.[0]?.row?.title ?? m.rows?.[0]?.title ?? null, {
          needAd: caps.adData === true,
        })
      : chosenEarly;
    // 2026-11-30 补：类目树展开出来的类目没有关键词数据，主词退到"类目名当榜词"那个词，
    // 否则拿不到 CPC/转化率 → 广告可投性永远判不了（一批全卡在"判不了"）。
    const main = chosen.main ?? m.names?.[0] ?? null;
    m.verify = {grouping, main, by: chosen.by};
    const reusedKw = main
      ? m.keywords.find((k) => k.keyword === main && !isMissing(k.cpc) && !isMissing(k.purchaseCvr))
      : null;
    if (reusedKw && !settings.deep) {
      // category_keywords 已返回主词 CPC 与转化率，纯初筛阶段直接复用，不重复花 1 次 keyword_detail
      m.verify.keywordRec = {name: main, keywords: reusedKw, reusedFromCategoryKeywords: true};
    } else if (main && typeof adapter.keywordDetail === 'function') {
      m.verify.keywordRec = await adapter.keywordDetail(main);
    }
  } catch (err) {
    if (!(err instanceof BudgetExceeded)) throw err;
    m.verify = {grouping: null, main: null, by: null, error: '调用上限'};
  }
  return {flow: 'next', trendDone, trendPaidLeft};
}
