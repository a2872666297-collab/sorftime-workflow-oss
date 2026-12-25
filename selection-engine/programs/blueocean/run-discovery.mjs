// run-discovery.mjs — 蓝海主程序：扫隐赚榜 → 类目预排 → 三道类目闸（从 blueocean.mjs 拆出，行为不变）
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {openDiscoveryCheckpoint} from './discovery-checkpoint.mjs';
import {sortMarketsByPrior} from './discovery-prior.mjs';
import {pickContrarianMarkets, sortPassedByWeakest} from './contrarian-quota.mjs';
import {summarizeStructSkipped} from './category-prefilter.mjs';
import {
  evaluateCategoryGates,
  prefetchCategories,
  rankMarketsForValidation,
  scanMarketRows,
} from './run-discovery-helpers.mjs';

export async function runDiscovery(ctx) {
  const {
    SITE,
    SEEDS,
    TREND_MIN,
    TOP3_MAX,
    HEADROOM_MIN,
    REPO,
    EXPERIMENT_KEY,
    log,
    refreshBalance,
    beginSpan,
    endSpan,
  } = ctx;

  const discoveryCheckpoint = openDiscoveryCheckpoint(REPO, EXPERIMENT_KEY, (e) =>
    log(`   发现阶段断点写盘失败（本轮照常继续，仅本进程内缓存）：${String(e?.message ?? e).slice(0, 120)}`),
  );
  if (discoveryCheckpoint.size > 0)
    log(`   发现阶段断点：复用已落盘 ${discoveryCheckpoint.size} 条取数结果（不重复扣积分）`);
  const spanDiscovery = beginSpan('direction_scan', {site: SITE, seeds: SEEDS});
  await refreshBalance();
  const byMarket = await scanMarketRows(ctx, discoveryCheckpoint);
  // 2026-12-20：0 成本粗排——命中数 × 方向词数（多词共同指向的先排）；模型没排成也用这个顺序。
  const allMarkets = sortMarketsByPrior([...byMarket.values()]);
  endSpan(spanDiscovery, {
    data: {
      directions: ctx.directions.length,
      markets: allMarkets.length,
      rows: allMarkets.reduce((n, m) => n + (m.rows?.length ?? 0), 0),
    },
  });
  const spanCategoryRank = beginSpan('category_rank', {categories: allMarkets.length});
  const {rankedMarkets, candidates, categoryRanking, structSkipped} = await rankMarketsForValidation(
    ctx,
    allMarkets,
    spanCategoryRank,
    byMarket,
  );

  // 台账（2026-12-10）：往轮出过的品标出来，别每次推同一批。
  // 只标不踢——同一个品隔几周再看一次是正常的，重复推没有信息量才是问题。
  const LEDGER = join(REPO, 'out/blueocean/seen.jsonl');
  const seenBefore = new Map();
  if (existsSync(LEDGER)) {
    for (const line of readFileSync(LEDGER, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const j = JSON.parse(line);
        if (j?.asin) seenBefore.set(String(j.asin), j);
      } catch {
        /* 坏行跳过 */
      }
    }
  }
  log(`   台账：往轮看过 ${seenBefore.size} 个品`);

  // ③ 三道闸
  const spanCategoryValidate = beginSpan('category_validate', {categories: candidates.length});
  const categoryCache = {reportHits: 0, reportMisses: 0, trendHits: 0, trendMisses: 0, trendSkipped: 0};
  const prefetched = await prefetchCategories(ctx, candidates, discoveryCheckpoint, categoryCache);
  const {passed, blocked} = evaluateCategoryGates(ctx, candidates, prefetched);
  log(`③ 过闸 ${passed.length} / ${candidates.length} 个类目`);
  if (categoryCache.reportHits || categoryCache.trendHits || categoryCache.trendSkipped)
    log(
      `   类目验证省钱：报告当日缓存命中 ${categoryCache.reportHits}｜走势缓存命中 ${categoryCache.trendHits}｜报告粗筛跳过走势 ${categoryCache.trendSkipped}（没花 25 积分/个）`,
    );

  // 类目排序（2026-12-10 用户定调）：按"最弱那一项"余量排（原逻辑抽到 contrarian-quota.mjs）。
  sortPassedByWeakest(passed, {
    trendMin: TREND_MIN,
    top3Max: TOP3_MAX,
    headroomMin: HEADROOM_MIN,
    marginOver: ctx.marginOver,
    marginUnder: ctx.marginUnder,
    rankOf: ctx.rankOf,
    weakestOf: ctx.weakestOf,
    log,
  });
  // 2026-12-24：逆势类目小配额（默认 5 个，--contrarian-quota 可改；只放仅同比一项没过的类目）。
  const quotaPicked = pickContrarianMarkets(blocked, {...ctx, quota: ctx.CONTRARIAN_QUOTA, now: new Date()});
  if (quotaPicked.length) {
    const ids = new Set(quotaPicked.map((x) => x.market.nodeId));
    for (let i = blocked.length - 1; i >= 0; i -= 1) if (ids.has(blocked[i].nodeId)) blocked.splice(i, 1);
    for (const x of quotaPicked) passed.push({...x.market, contrarian: true, contrarianCheapRows: x.cheapRows});
    log(
      `   逆势类目小配额：${quotaPicked.length} 个（仅类目同比未过）→ ${quotaPicked.map((x) => x.market.name).join(' / ')}`,
    );
  }
  endSpan(spanCategoryValidate, {data: {passed: passed.length, blocked: blocked.length}});

  return {
    byMarket,
    allMarkets,
    categoryRanking,
    rankedMarkets,
    candidates,
    seenBefore,
    passed,
    blocked,
    // 2026-12-25 结构预筛跳过（不送付费验证）的类目摘要（只留字段，不带 rows，避免 JSON 变大）
    structSkipped: summarizeStructSkipped(structSkipped),
    LEDGER,
    categoryCache,
  };
}
