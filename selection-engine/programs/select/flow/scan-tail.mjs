// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：advanceScanBatch
import {stats as budgetStats} from '../../../platforms/core/budget.mjs';
import {screenCategoriesLocally} from './market-discovery.mjs';
import {sortByIndustryProgress} from './market-rules.mjs';
import {refillScanPool} from './scan-tail-refill.mjs';
import {scanDecision} from './scan-decisions.mjs';

export async function advanceScanBatch(ctx) {
  const {
    allMarkets,
    allowReg,
    canIndexDiscover,
    deepReserveReached,
    describeMarket,
    discoverIndex,
    distinctGoalMet,
    distinctIndustries,
    distinctYielding,
    healthyEntered,
    log,
    minDistinctMarkets,
    minIndustries,
    processed,
    provenForRun,
    runLocal,
    scanCap,
    seed,
    settings,
    useLocal,
    wantN,
    writeResumeState,
    zeroStreakN,
    zeroStreakNow,
    zeroStreakStop,
  } = ctx;
  let {batch, dynamicRefills, dynamicWordSwitches, ranked, zeroStreakStopped} = ctx;
  let rest;
  const zeroBaseline = ctx.zeroBaseline;

  // 收工条件（2026-12-02 / 2026-12-03 升级）：
  // 1) 给了 --want 就凑够才停；
  // 2) 未给 --want 的跨行业盲扫（settings.markets >= 3），0 货类目不占出货名额，至少覆盖 minDistinctMarkets 个不同类目出“可做”才收手；
  // 3) 开启深挖时预留 45% 调用预算给深挖，防止前面扫市场把额度吃光。
  const deliverable = allMarkets.reduce(
    (n, m) => n + (m.picks ?? []).filter((p) => p?.verdict === '可做' || p?.verdict === '擦线').length,
    0,
  );
  const yieldingMarkets = distinctYielding();
  // 跨类目出货目标已达成：不再为了"凑满 N 个健康类目"继续扫（2026-12-03，否则 3 个类目出货后还要再烧 5 个）
  const goalMet = distinctGoalMet();
  const industriesNow = distinctIndustries();
  const bs = budgetStats();
  const reserveHit = deepReserveReached();
  const hitCeiling = batch.some((m) => m.stoppedBy === '调用上限') || reserveHit;
  if (reserveHit) log?.(`市场扫描收工：已用 ${bs.calls}/${bs.maxCalls} 次，剩下的留给深挖算账`);
  const refilled = await refillScanPool(ctx, {
    ranked,
    dynamicRefills,
    dynamicWordSwitches,
    yieldingMarkets,
    goalMet,
    hitCeiling,
    healthyEntered,
    minDistinctMarkets,
  });
  ({rest, ranked, dynamicRefills, dynamicWordSwitches} = refilled);
  // 被先验市场秒毙的垃圾类目不占名额；0 货类目也不占跨类目出货名额；出满跨类目目标后不再为了凑满 N 个健康类目继续烧调用（2026-12-03）
  const needMoreHealthy =
    !goalMet && !hitCeiling && healthyEntered < settings.markets && allMarkets.length < scanCap && rest.length > 0;
  const scanStop = scanDecision({
    want: wantN,
    deliverable,
    scanned: allMarkets.length,
    cap: scanCap,
    hitCeiling,
    distinctMarkets: yieldingMarkets,
    minDistinctMarkets,
    distinctIndustries: industriesNow,
    minIndustries,
  });
  if (scanStop.stop && !needMoreHealthy) {
    log?.(scanStop.reason);
    return {
      flow: 'break',
      batch,
      dynamicRefills,
      dynamicWordSwitches,
      ranked,
      zeroBaseline: zeroBaseline.value,
      zeroStreakStopped,
    };
  }
  if (!rest.length) {
    log?.(`类目池用完了，可测 ${deliverable}/${wantN ?? '不限'} 个（覆盖 ${yieldingMarkets} 个出货类目）`);
    return {
      flow: 'break',
      batch,
      dynamicRefills,
      dynamicWordSwitches,
      ranked,
      zeroBaseline: zeroBaseline.value,
      zeroStreakStopped,
    };
  }
  // 出货率止损（2026-12-03）：扫了 10 个类目还远达不到目标，说明这批词/这批类目不行。
  // 先换一批词再试一次（只换一次），换完还不行就停，别一条道烧到调用上限。
  // 连续没出货到了线（2026-12-03 夜）也走这里：还有词可换就换，换过一次还没货就由下面的硬止损停。
  // 出货率那条要看够 10 个类目再判；连续没货本身就是证据，不用等
  const scannedSoFar = allMarkets.length;
  const yieldRate = scannedSoFar > 0 ? yieldingMarkets / scannedSoFar : 0;
  const streakHit = zeroStreakStop();
  const yieldTooLow =
    scannedSoFar >= 10 &&
    minDistinctMarkets !== null &&
    yieldingMarkets < minDistinctMarkets &&
    yieldRate < Math.max(0.01, Number(settings.minYield ?? 0.1));
  if (canIndexDiscover && (yieldTooLow || streakHit) && dynamicWordSwitches < 1 && !hitCeiling) {
    dynamicWordSwitches += 1;
    log?.(
      streakHit
        ? `连续 ${zeroStreakNow()} 个类目没出货，换一批词再试`
        : `出货率 ${(yieldRate * 100).toFixed(0)}%（${yieldingMarkets}/${scannedSoFar}）低于 ${(Number(settings.minYield ?? 0.1) * 100).toFixed(0)}%，换一批词再试`,
    );
    // 换词只换一小批（2026-12-04）：以前一换就是整批宽度（--seeds 那么多个词），换一次要 10–20 次调用，多数时候换完就撞上限
    const switchSeeds = Math.min(8, Math.max(1, Number(settings.indexSeedCount) || 10));
    const switched = await discoverIndex(Number(seed) + 97, {maxKeywords: switchSeeds});
    const switchedKept = (
      await screenCategoriesLocally(switched.list ?? [], {
        useLocal,
        allowRegulated: allowReg,
        run: runLocal,
        log,
        keepIf: provenForRun,
      })
    ).kept;
    const fresh = switchedKept.filter((x) => x?.rec?.id && !processed.has(String(x.rec.id)));
    if (fresh.length) {
      // 新词捞到的类目排在旧池子前面：旧池子刚连续没货，还先扫它们等于没换
      ranked = [...fresh, ...ranked];
      rest = ranked.filter((x) => !processed.has(String(x.rec.id)));
      // 重新计数：新词的类目也要有"连续 N 个"的机会，不是一进来就背着旧账
      zeroBaseline.value = allMarkets.length;
      log?.(`换词后新进 ${fresh.length} 个类目（累计池 ${ranked.length} 个）`);
    } else {
      log?.('换词也没捞到新类目，停在这里（钱花在已知出不了货的词上没意义）');
      return {
        flow: 'break',
        batch,
        dynamicRefills,
        dynamicWordSwitches,
        ranked,
        zeroBaseline: zeroBaseline.value,
        zeroStreakStopped,
      };
    }
  }
  // 零出货硬止损：没词可换（不在隐赚路线 / 已经换过一次）就停，不烧到调用上限
  if (zeroStreakStop()) {
    zeroStreakStopped = {
      streak: zeroStreakNow(),
      scanned: allMarkets.length,
      yielding: yieldingMarkets,
      limit: zeroStreakN,
    };
    log?.(
      `连续 ${zeroStreakStopped.streak} 个类目没出货（已扫 ${allMarkets.length} 个，${yieldingMarkets} 个出了可做品），止损停扫：不再往下烧调用`,
    );
    return {
      flow: 'break',
      batch,
      dynamicRefills,
      dynamicWordSwitches,
      ranked,
      zeroBaseline: zeroBaseline.value,
      zeroStreakStopped,
    };
  }
  // 补批按行业出货进度排（2026-12-03）：没出过货的行业在前，出过但没到上限的居中，已到上限（ceil(N/K) 个）的排最后，
  // 避免在同一个行业里连扫好几个
  if (minDistinctMarkets !== null) {
    rest = sortByIndustryProgress(rest, allMarkets, {targetMarkets: minDistinctMarkets, minIndustries});
  }
  const gapForDistinct =
    minDistinctMarkets !== null ? Math.max(1, minDistinctMarkets - yieldingMarkets) : settings.markets;
  const nextCount =
    needMoreHealthy && scanStop.stop
      ? Math.max(1, settings.markets - healthyEntered)
      : minDistinctMarkets !== null && yieldingMarkets < minDistinctMarkets
        ? gapForDistinct
        : settings.markets;
  batch = rest.slice(0, nextCount);
  writeResumeState();
  log?.(
    `${needMoreHealthy && scanStop.stop ? `仅进了 ${healthyEntered}/${settings.markets} 个健康类目（其余被先验市场拦截），补位` : scanStop.reason}，补下一批 ${batch.length} 个：${batch.map(describeMarket).join('、')}`,
  );
  return {
    flow: 'next',
    batch,
    dynamicRefills,
    dynamicWordSwitches,
    ranked,
    zeroBaseline: zeroBaseline.value,
    zeroStreakStopped,
    hitCeiling,
    scanStop,
  };
}
