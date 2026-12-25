// scan-tail-refill.mjs — 类目池空缺时的动态补货/换词分支（从 scan-tail.mjs 拆出，行为不变）
import {rankMarkets} from '../rules.mjs';
import {screenCategoriesLocally, stageMarkets, stageOptionsBase} from './market-discovery.mjs';
import {interleaveMarketsByDirection} from './market-rules.mjs';

export async function refillScanPool(ctx, state) {
  const {adapter, allowReg, canIndexDiscover, cats, day, directed, directions, discoverIndex, flopDays} = ctx;
  const {formSig, history, log, marketNarrow, mergeRanked, now, policy} = ctx;
  const {processed, productNarrow, provenForRun, ruleSig, runLocal, scanCap, scanSig, seed, settings} = ctx;
  const {spareDirections, tierOfRec, useLocal, usedDirections} = ctx;
  const {allMarkets} = ctx;
  let {ranked, dynamicRefills} = state;
  const {dynamicWordSwitches, yieldingMarkets, goalMet, hitCeiling, healthyEntered, minDistinctMarkets} = state;
  let rest = ranked.filter((x) => !processed.has(String(x.rec.id)));
  // 2026-12-03 动态补货：先验市场毙掉太多或前面类目 0 货导致未达到跨类目出货目标，且预算还够时，
  // 从尚未用过的跨行业方向词再捞一批新类目，绝不在预算剩一半时憋屈提前收工。
  const needMoreMarketsNow = !goalMet && (healthyEntered < settings.markets || minDistinctMarkets !== null);
  const carryIndex = (x) => ({
    rec: x.rec ?? x,
    score: x.score ?? null,
    tier: x.tier ?? 0,
    weight: x.weight ?? 0,
    seenRank: x.seenRank ?? 0,
    indexRows: Array.isArray(x.indexRows) ? x.indexRows : undefined,
    indexTerms: Array.isArray(x.indexTerms) ? x.indexTerms : undefined,
  });
  // 隐赚路线的池子空了（2026-12-04）：品只从隐赚榜来，类目也只能从榜上反推——换几个没捞过的方向词再翻榜，
  // 不走按类目名搜的那条老路（那条路带回来的类目手里没有隐赚行，进了也判不了）
  if (
    !rest.length &&
    !hitCeiling &&
    !directed &&
    dynamicRefills < 3 &&
    needMoreMarketsNow &&
    allMarkets.length < scanCap &&
    canIndexDiscover
  ) {
    dynamicRefills += 1;
    const batchSeeds = Math.min(6, Math.max(1, Number(settings.indexSeedCount) || 10));
    log?.(
      `候选类目池已空（已进 ${healthyEntered}/${settings.markets} 个健康类目，出货 ${yieldingMarkets} 类），换 ${batchSeeds} 个没捞过的方向词再翻隐赚榜`,
    );
    const more = await discoverIndex(Number(seed) + dynamicRefills * 31, {maxKeywords: batchSeeds});
    const moreKept = (
      await screenCategoriesLocally(more.list ?? [], {
        useLocal,
        allowRegulated: allowReg,
        run: runLocal,
        log,
        keepIf: provenForRun,
      })
    ).kept;
    const fresh = moreKept.filter((x) => x?.rec?.id && !processed.has(String(x.rec.id)));
    if (fresh.length) {
      ranked = mergeRanked(
        ranked,
        rankMarkets(fresh, {
          take: Math.max(settings.markets * 2, fresh.length),
          history,
          day,
          ruleSig,
          formSig,
          tierOf: tierOfRec,
          flopSkipDays: flopDays,
          preset: settings.preset ?? null,
          adExcludeHard: settings.adShareSoft === false,
          scanSig,
          freshFirst: settings.freshFirst === true,
        }).map(carryIndex),
      );
      rest = ranked.filter((x) => !processed.has(String(x.rec.id)));
    }
    log?.(`换词后新进 ${fresh.length} 个类目（累计池 ${ranked.length} 个）`);
  } else if (
    !rest.length &&
    !hitCeiling &&
    !directed &&
    dynamicRefills < 3 &&
    needMoreMarketsNow &&
    allMarkets.length < scanCap &&
    typeof adapter.findMarkets === 'function'
  ) {
    const remainingDirs = [...directions, ...spareDirections].filter((w) => !usedDirections.has(w));
    if (remainingDirs.length) {
      dynamicRefills += 1;
      const refillDirs = remainingDirs.slice(0, Math.min(4, remainingDirs.length));
      for (const w of refillDirs) usedDirections.add(w);
      log?.(
        `候选类目池已空（已进 ${healthyEntered}/${settings.markets} 个健康类目，出货 ${yieldingMarkets} 类），跨行业补抽 ${refillDirs.length} 个方向词：${refillDirs.join('、')}`,
      );
      const refilled = await stageMarkets({
        ...stageOptionsBase({adapter, marketNarrow, productNarrow, policy, now, log, useLocal, settings, allowReg}),
        directions: refillDirs,
        needMarkets: Math.max(4, settings.markets - yieldingMarkets),
        stopWhenEnough: true,
      });
      const screenedRefill = await screenCategoriesLocally(refilled.list, {
        useLocal,
        allowRegulated: allowReg,
        run: runLocal,
        log,
        keepIf: provenForRun,
      });
      cats.skipped = [...(cats.skipped ?? []), ...(refilled.skipped ?? []), ...screenedRefill.blocked];
      const fresh = screenedRefill.kept.filter((x) => x?.rec?.id && !processed.has(String(x.rec.id)));
      if (fresh.length) {
        const freshRanked = interleaveMarketsByDirection(
          rankMarkets(fresh, {
            take: Math.max(settings.markets * 2, fresh.length),
            history,
            day,
            ruleSig,
            formSig,
          }).map((x) => ({
            rec: x.rec ?? x,
            score: x.score ?? null,
            tier: x.tier ?? 0,
          })),
        );
        ranked = mergeRanked(ranked, freshRanked);
        rest = ranked.filter((x) => !processed.has(String(x.rec.id)));
      }
    }
  }
  return {rest, ranked, dynamicRefills, dynamicWordSwitches};
}
