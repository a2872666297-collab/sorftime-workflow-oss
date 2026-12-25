// run-entry-candidate.mjs — 蓝海入口：单个榜单候选的付费核查与筛选（从 blueocean.mjs 的入口循环拆出，行为不变）
import {finishEntryCandidate} from './run-entry-pick.mjs';
import {
  fetchChildSalesAndTraffic,
  fetchEntryDetailAndWeight,
  fetchEntryTrendAndSeason,
  prePaidEntryChecks,
  runAdAndSameGoodsChecks,
} from './run-entry-helpers.mjs';

export async function evaluateEntryCandidate(ctx, es, m, p, st, {perMarketCap, expensiveCap, senseById}) {
  const pre = await prePaidEntryChecks(ctx, es, m, p, st, {perMarketCap, expensiveCap, senseById});
  if (typeof pre === 'string') return pre;
  const {isExplore, variationHard, sense, softWarnings, rowSig, deferSalesBand, cert} = pre;
  // 入口当前能判的硬门已过，才发一张进程内准入凭证（只准进入付费核查，不是资格证明）；下面的单品付费调用只认它。
  ctx.grantEntryGate(p);
  st.expensive += 1;
  const detail = await fetchEntryDetailAndWeight(ctx, es, m, p, st, {rowSig, variationHard});
  if (typeof detail === 'string') return detail;
  const {costPct, detailSig, detailParentAsin, earlyMerged} = detail;
  const child = await fetchChildSalesAndTraffic(ctx, es, m, p, st, {detailParentAsin, earlyMerged, deferSalesBand});
  if (typeof child === 'string') return child;
  const {effectiveSales, salesChild, mainTerm, adKeyword: initialAdKeyword, trafficTerms} = child;
  const ad = await runAdAndSameGoodsChecks(ctx, es, m, p, st, {
    softWarnings,
    mainTerm,
    trafficTerms,
    adKeyword: initialAdKeyword,
    costPct,
  });
  if (typeof ad === 'string') return ad;
  const {adSharePct, adBasis, adKeyword, econ, sameGoods} = ad;
  const trend = await fetchEntryTrendAndSeason(ctx, es, m, p, st);
  if (typeof trend === 'string') return trend;
  const {season, trendSig, trendPoints, lifeAvg} = trend;
  finishEntryCandidate(ctx, es, m, p, st, {
    isExplore,
    rowSig,
    detailSig,
    effectiveSales,
    salesChild,
    costPct,
    cert,
    sense,
    softWarnings,
    sameGoods,
    adSharePct,
    adKeyword,
    adBasis,
    season,
    trendSig,
    trendPoints,
    lifeAvg,
    econ,
    weightSource: p.weightSource ?? null,
    adShareSource: p.adShareSource ?? null,
  });
  return undefined;
}
