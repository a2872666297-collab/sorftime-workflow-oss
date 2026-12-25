// run-entry-screen.mjs — 蓝海入口：跨类目名额分配、逐类目调用准备与候选核查、漏斗汇总
// （2026-12-18 从 blueocean.mjs 拆出；执行顺序/日志/异常行为不变）
import {explorationSlots} from './exploration.mjs';
import {prepareEntryCategory} from './run-entry-category.mjs';
import {evaluateEntryCandidate} from './run-entry-candidate.mjs';

export async function runEntryScreen(ctx) {
  const {
    LEGACY_SINGLE_SHOT,
    WANT,
    CANDIDATE_POOL,
    CREDIT_BUDGET,
    SCAN_CREDIT_SHARE,
    EXPLORE_RATIO,
    EXPLORE_MAX,
    log,
    num,
    stats,
    refreshBalance,
    refreshBalanceIfSpent,
    actualCredits,
    actualCreditsFresh,
    beginSpan,
    endSpan,
    hasEntryGate,
  } = ctx;
  const {passed} = ctx;

  // ④⑤ 过闸类目里拉品 + 品级判据
  // 名额跨类目分：每个过闸类目至少 1 个，别让排第一的类目把 want 全吃掉（否则永远只看到一个品类）
  // 类目不够填满 want 时允许一个类目出 2 个，否则永远凑不到 want，也没得比（2026-12-10 用户定调）
  if (CREDIT_BUDGET > 0) await refreshBalance();
  const scanStartFresh = CREDIT_BUDGET > 0 && actualCreditsFresh();
  const scanStartCredits = actualCredits();
  const scanStartCreditUsed = Number(stats().creditUsed ?? 0);
  const spanEntryScreen = beginSpan('entry_screen', {categories: passed.length});
  const poolTarget = LEGACY_SINGLE_SHOT ? WANT : CANDIDATE_POOL;
  const perMarketCap =
    passed.length >= poolTarget ? 1 : Math.min(2, Math.ceil(poolTarget / Math.max(1, passed.length)));
  const EXPLORE_SLOTS = LEGACY_SINGLE_SHOT ? 0 : explorationSlots(poolTarget, {ratio: EXPLORE_RATIO, max: EXPLORE_MAX});
  const EXPLORE_FRAME = [];
  const EXPLORE_SELECTED = [];
  log(`④ 每类目最多出 ${perMarketCap} 个（候选池 ${poolTarget} / want ${WANT} / 过闸 ${passed.length} 个类目）`);
  const es = {
    picks: [],
    senseBlocks: [],
    entryRankings: [],
    // 漏斗计数（2026-12-11 审计后补）：以前日志把"候选数"叫成"过品级"，报告又写"没有品满足品级线"，
    // 读的人会以为所有榜上行都被品级线筛死。这里把每一步分开数，报告和日志都从这里取。
    FUNNEL: {
      rows: 0,
      gatePassed: 0,
      deepChecked: 0,
      taboo: 0,
      senseWarnings: 0,
      welded: 0,
      keywordBlocked: 0,
      patentKeywordChecked: 0,
      imageChecked: 0,
      imagePaused: 0,
      released: 0,
    },
    // 判广告闸时取过的反查词行，存着给后面的广告账用（同一份数据不再花第二次钱）
    trafficByAsin: new Map(),
    // 扫描淘汰留痕（2026-12-11 第四轮后用户定调）：每个品的首个淘汰原因 + 已知的全部命中条件 + 方向词，
    // 落进 json 和 drops.jsonl；不改变任何判定，只把以前只在日志合计里的东西按 ASIN 留下来。
    DROP_LOG: [],
    EARLY_PENDING: [],
    hasFiniteNumber: (v) => v !== null && v !== undefined && String(v).trim() !== '' && Number.isFinite(Number(v)),
    // 模型常识闸的提示（只提示，不删候选）；报告里列出来供人工复核
    sellerSenseWarnings: [],
    budgetStop: null,
    scanStopped: null,
    perMarketCap,
    EXPLORE_FRAME,
    EXPLORE_SELECTED,
    EXPLORE_SLOTS,
  };
  /** 入口阶段缺关键证据（变体数/重量/包装尺寸/上架月数）的候选留存为待核实，不混进 drop。 */
  es.recordEarlyPending = function recordEarlyPending(p, m, stage, code, reason) {
    es.EARLY_PENDING.push({
      asin: String(p.asin ?? ''),
      title: String(p.title ?? '').slice(0, 90),
      brand: p.brand ?? null,
      market: m?.name ?? null,
      direction: p.__dir ?? null,
      price: num(p.price),
      sales: num(p.monthly_sales_volume),
      reviews: num(p.rating_count),
      star: num(p.ratings),
      image: p.main_image ?? null,
      source: 'early_scan',
      decisionStatus: 'pending',
      flowStatus: 'paused',
      reasonCodes: [code],
      queueStatus: 'manual',
      queueStage: stage,
      queueReason: reason,
    });
  };
  es.recordDrop = function recordDrop(p, m, gate, tags) {
    es.DROP_LOG.push({
      asin: String(p.asin ?? ''),
      title: String(p.title ?? '').slice(0, 90),
      market: m?.name ?? null,
      direction: p.__dir ?? null,
      gate,
      tags: (Array.isArray(tags) ? tags : [tags]).filter(Boolean).map(String),
    });
  };

  // 2026-12-24：逆势小配额不能被「主通道填满候选池就停」饿死。
  // 主通道先扫到 poolTarget - reserve；再扫逆势类目到 poolTarget；若逆势没补满，最后用主通道剩余类目补足。
  const contrarianMarkets = passed.filter((m) => m.contrarian === true);
  const mainMarkets = passed.filter((m) => m.contrarian !== true);
  const reserve = Math.min(contrarianMarkets.length, poolTarget);
  const mainTarget = Math.max(0, poolTarget - reserve);
  const phases = [
    {list: mainMarkets, cap: mainTarget},
    {list: contrarianMarkets, cap: poolTarget},
    {list: mainMarkets, cap: poolTarget},
  ];
  const visitedMarkets = new Set();
  if (reserve > 0) log(`逆势类目小配额：${contrarianMarkets.length} 个，预留最多 ${reserve} 个候选位（入口扫描）`);
  outer: for (const phase of phases) {
    for (const m of phase.list) {
      if (visitedMarkets.has(m.nodeId)) continue;
      if (es.picks.length >= phase.cap) break;
      if (es.budgetStop) break outer;
      // 扫描阶段也要有预算线（2026-12-11 第二阶段）：不能把候选检查的钱花在扫榜上。
      // 2026-12-18：按入口扫描阶段自身的**实际余额差**算（刷新余额后 actualCredits - 入口起点），
      // 不用累计内部估算——内部估算带 1.5 倍余量，会把前面发现阶段的花费放大，导致还没扫就停。
      if (CREDIT_BUDGET > 0) {
        // 没新增计费调用就不重复查余额（免费查询也占 --max 调用数）；有新消费才刷新
        await refreshBalanceIfSpent();
        // 只有起点和当前都能拿到实际余额时才用余额差；否则用本阶段自己的内部估算增量
        // （入口起点余额刷新失败、循环中恢复时，两种口径不能混减）
        const scanUsed =
          scanStartFresh && actualCreditsFresh()
            ? Math.max(0, actualCredits() - scanStartCredits)
            : Math.max(0, Number(stats().creditUsed ?? 0) - scanStartCreditUsed);
        if (scanUsed >= CREDIT_BUDGET * SCAN_CREDIT_SHARE) {
          es.scanStopped = `扫描阶段自身已用 ${Math.round(scanUsed)} 积分（预算 ${CREDIT_BUDGET} 的 ${Math.round(SCAN_CREDIT_SHARE * 100)}%），停止扫描`;
          break outer;
        }
      }
      const callsLeftScan = stats().remaining;
      if (callsLeftScan !== null && callsLeftScan < 120) {
        es.scanStopped = `调用只剩 ${callsLeftScan} 次，留给候选检查，停止扫描`;
        break outer;
      }
      if (LEGACY_SINGLE_SHOT && es.picks.length >= WANT) break outer;
      visitedMarkets.add(m.nodeId);
      // 货只从隐赚榜来（2026-12-10 用户定调）：过闸类目的候选品，就是这个类目在隐赚榜回包里的那几行。
      // 以前这里按 node_id 回类目列表另拉一批（product_search），出来的品根本不在隐赚榜里——
      // 用户当天就抓到"这品是隐赚指数里选出来的吗"，答案是"不是"。那条路已经删掉。
      let items = (m.rows ?? []).slice();
      es.FUNNEL.rows += items.length;
      if (!items.length) {
        log(`  ${m.name}：隐赚榜里这个类目没有货，跳过（不回类目列表补货）`);
        continue;
      }
      const categorySpan = beginSpan('category_entry_screen', {category: m.name, nodeId: m.nodeId, rows: items.length});
      const st = {
        kept: 0,
        capHit: false,
        expensive: 0,
        sameGoodsCap: Math.min(30, Math.max(12, perMarketCap * 30)),
        sameGoodsChecked: 0,
        gatePassed: 0,
        dropped: null,
      };
      try {
        const prep = await prepareEntryCategory(ctx, es, m, items);
        if (!prep.ok) continue;
        items = prep.items;
        st.dropped = prep.dropped;
        for (const p of items) {
          const outcome = await evaluateEntryCandidate(ctx, es, m, p, st, {
            perMarketCap,
            expensiveCap: prep.expensiveCap,
            senseById: prep.senseById,
          });
          if (outcome === 'stop') break;
        }
        const {dropped, senseStats} = prep;
        // 硬不变量（2026-12-17 事故）：没过品级线的行绝不能凭排序/名额进候选。
        if (st.kept > st.gatePassed) {
          throw new Error(`内部不变量破坏：${m.name} 过品级线 ${st.gatePassed} 条，却出候选 ${st.kept} 个`);
        }
        es.FUNNEL.gatePassed += st.gatePassed;
        es.FUNNEL.deepChecked += st.expensive;
        es.FUNNEL.taboo += dropped.taboo;
        es.FUNNEL.senseWarnings += dropped.senseFlagged ?? 0;
        es.FUNNEL.welded += dropped.welded;
        es.FUNNEL.keywordBlocked += dropped.patentLegal;
        log(
          `  ${m.name}：隐赚榜这一堆 ${items.length} 条，过品级线 ${st.gatePassed} 条、出候选 ${st.kept} 个（无有效售价/Buybox ${dropped.dataQuality ?? 0}、月销超上限 ${dropped.big}、大牌 ${dropped.brand}、太老 ${dropped.old}、节日品 ${dropped.festival ?? 0}、季节品 ${dropped.seasonal ?? 0}、运费超线 ${dropped.cost ?? 0}、经济预检 ${dropped.econPrecheck ?? 0}、同款焊死 ${dropped.welded ?? 0}、专利在权 ${dropped.patentLegal ?? 0}、卖家禁忌 ${dropped.taboo ?? 0}、画像禁忌 ${dropped.profileTaboo ?? 0}、变体超限 ${dropped.profileVariation ?? 0}、新面孔 ${dropped.profileStale ?? 0}、子体月销没拿到 ${dropped.multiSales ?? 0}、模型常识提示 ${dropped.senseFlagged ?? 0}、其他 ${dropped.other}）${st.capHit ? `｜深检查名额用完（每类目 ${prep.expensiveCap} 个）` : ''}`,
        );
        if (senseStats) es.senseBlocks.push({market: m.name, ...senseStats});
      } finally {
        endSpan(categorySpan, {data: {candidates: st.kept, deepChecked: st.expensive}});
      }
    }
  }
  endSpan(spanEntryScreen, {data: {picks: es.picks.length, rows: es.FUNNEL.rows}});
  for (const p of es.picks) {
    if (!hasEntryGate(p)) throw new Error(`入口资格不变量破坏：${p.asin} 进候选但没有入口准入凭证`);
  }
  return {
    picks: es.picks,
    senseBlocks: es.senseBlocks,
    entryRankings: es.entryRankings,
    FUNNEL: es.FUNNEL,
    trafficByAsin: es.trafficByAsin,
    DROP_LOG: es.DROP_LOG,
    EARLY_PENDING: es.EARLY_PENDING,
    sellerSenseWarnings: es.sellerSenseWarnings,
    budgetStop: es.budgetStop,
    scanStopped: es.scanStopped,
    poolTarget,
    perMarketCap,
    EXPLORE_SLOTS,
    EXPLORE_FRAME,
    EXPLORE_SELECTED,
  };
}
