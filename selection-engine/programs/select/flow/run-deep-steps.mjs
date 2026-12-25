// run-deep-steps.mjs — runDeepStage 的深挖准备/补数/图搜专利闸 helper（从 run-deep.mjs 拆出，行为逐字不变）
import {BudgetExceeded, reserveCallsForLater, stats as budgetStats} from '../../../platforms/core/budget.mjs';
import {decide} from '../rules.mjs';
import {usdOf} from '../../../economics/config.mjs';
import {deepQueue} from './call-budget.mjs';
import {trendSummary} from './stage-economics.mjs';
import {trialReadiness} from './capital.mjs';

export function releaseDeepStageCeiling(log) {
  // 算账开工：把预留的额度还回去（取消分段线，接下来只受整轮上限管）
  if (budgetStats().stageCeiling !== null && budgetStats().stageCeiling !== undefined) {
    const bsNow = budgetStats();
    reserveCallsForLater(null);
    log?.(
      `深挖算账开工：前面的步骤用了 ${bsNow.calls}/${bsNow.maxCalls} 次，接下来最多 ${Math.max(0, bsNow.maxCalls - bsNow.calls)} 次先给算账`,
    );
  }
}

export function buildDeepByMarket(deepMarkets, settings) {
  const diveTarget = Math.max(settings.deep, Math.ceil(settings.deep * (settings.deepBuffer ?? 1)));
  const queue = deepQueue(deepMarkets, diveTarget);
  const byMarket = new Map();
  for (const x of queue) {
    if (!byMarket.has(x.market)) byMarket.set(x.market, []);
    byMarket.get(x.market).push(x.pick);
  }
  return byMarket;
}

export async function fillMissingWeights(byMarket, {adapter, caps, log}) {
  if (caps.productFacts === true && typeof adapter.getDetail === 'function') {
    let filled = 0;
    let missing = 0;
    for (const list of byMarket.values()) {
      for (const item of list) {
        if (item.row.weightKg) continue;
        try {
          const d = await adapter.getDetail(item.row.id);
          if (d?.weightKg) {
            item.row.weightKg = d.weightKg;
            if (d.dimsCm && !item.row.dimsCm) item.row.dimsCm = d.dimsCm;
            filled += 1;
          } else {
            missing += 1;
          }
        } catch (err) {
          if (err instanceof BudgetExceeded || err?.quota) break;
          missing += 1;
        }
      }
    }
    if (filled || missing) log?.(`单品重量补齐：补到 ${filled} 个，仍缺 ${missing} 个`);
  }
}

export function convertPricesToUsd(byMarket, adapter) {
  if (adapter.currency && adapter.currency !== 'USD') {
    for (const list of byMarket.values()) {
      for (const item of list) {
        const conv = usdOf(item.row.price, adapter.currency);
        if (conv.ok) {
          item.row.priceUsd = conv.usd;
          item.row.priceFx = conv.basis;
        }
      }
    }
  }
}

export function applyAssumedWeight(byMarket, settings) {
  let assumedWeightUsed = 0;
  if (settings.assumeWeightKg) {
    for (const list of byMarket.values()) {
      for (const item of list) {
        if (item.row.weightKg) continue;
        item.row.weightKg = settings.assumeWeightKg;
        item.row.weightAssumed = true;
        assumedWeightUsed += 1;
      }
    }
  }
  return assumedWeightUsed;
}

export async function fillCandidateDetails(
  candidates,
  {adapter, caps, log, now, strictTrend, productNarrow, marketNarrow},
) {
  for (const c of candidates) {
    try {
      // 趋势前置那一步已经取过就直接用，不重复花调用（2026-12-01）
      c.trend = c.trend ?? null;
      if (typeof adapter.getTrend === 'function' && !c.trend) {
        try {
          c.trend = trendSummary(await adapter.getTrend(c.id), now);
        } catch (err) {
          if (err instanceof BudgetExceeded) {
            c.trend = {points: 0, growthPct: null, note: '调用上限'};
          } else {
            // 2026-12-01 实测（Temu）：某个平台的一种走势数组回了奇数长度，解析直接抛错，
            // 整个跑批在深挖这一步崩掉——一个品的一种数据格式异常，不该让这一轮全部作废。
            c.trend = {points: 0, growthPct: null, note: `走势取数失败：${String(err?.message ?? err).slice(0, 60)}`};
          }
        }
      }
      if (typeof adapter.checkPatent === 'function' && c.mainKeyword) {
        try {
          c.patent = await adapter.checkPatent(c.mainKeyword);
        } catch (err) {
          if (err instanceof BudgetExceeded) {
            c.patent = {riskLevel: null, reason: null, counts: null, error: '调用上限', caveats: []};
          } else {
            c.patent = {
              riskLevel: null,
              reason: null,
              counts: null,
              error: String(err?.message ?? err).slice(0, 60),
              caveats: [],
            };
          }
        }
      }
      if (typeof adapter.signals === 'function')
        c.signals = await adapter.signals({id: c.id, keyword: c.mainKeyword, sellerName: c.sellerName});
    } catch (err) {
      if (err instanceof BudgetExceeded || err?.quota) {
        log?.('调用上限触发，深挖提前停止');
        break;
      }
      // 对手侧信号取不到只影响这一个品的解读，不该让整轮崩（同上一条：单点格式异常 ≠ 这一轮作废）
      c.signals = {
        ads: null,
        traffic: null,
        rank: null,
        seller: null,
        error: String(err?.message ?? err).slice(0, 60),
      };
    }
    // 趋势是新的第一准入条件，所以 trial 必须在拿到走势之后重算一遍
    c.trial = trialReadiness(c, {strictTrend, adsKnown: caps.keywordCpc === true});
    c.decision = decide(c, productNarrow, marketNarrow);
  }
}

export async function runImagePatentGate(candidates, {adapter, settings, log}) {
  // 8.4c 图搜外观专利闸（2026-12-10 用户定调：宁可错杀，不能错放）——只查排最前面的 N 个候选。
  // 一次图搜 450 积分 + 状态核实 150/件，所以默认 3 个、每件核 2 条状态；查出身权命中就直接进双闸的"挂"。
  // 为什么加这道：关键词搜同名不同物（"squeegee" 会带出丝网印刷机的磨刀装置），免费关键词源又只给"命中几条"，
  // 真正的"这个品上架会不会被投诉"只有图搜能给。
  if (
    adapter.platform === 'amazon' &&
    Number(settings.patentImageGate) > 0 &&
    typeof adapter.checkPatentImage === 'function' &&
    candidates.length > 0
  ) {
    const gateTargets = [...candidates]
      .filter((c) => c?.decision && c.decision.stop.length === 0)
      .sort(
        (a, b) => a.decision.stop.length - b.decision.stop.length || (b.econ?.gapPt ?? -1e9) - (a.econ?.gapPt ?? -1e9),
      )
      .slice(0, Number(settings.patentImageGate));
    const worst = gateTargets.length * (450 + 150 * 2);
    if (gateTargets.length) {
      log?.(`图搜专利闸：查 ${gateTargets.length} 个候选，最坏约 ${worst} 积分（一次图搜 450 + 状态核实 150/件 ×2）`);
    }
    let checked = 0;
    for (const c of gateTargets) {
      const img = c.image ?? c.row?.image ?? c.product?.image ?? null;
      if (!img) continue;
      try {
        const r = await adapter.checkPatentImage(c.id, img, {statusLookups: 2});
        const blocking = Number(r?.counts?.blockingCount ?? 0);
        c.patentImage = {
          riskLevel: r?.riskLevel ?? null,
          reason: r?.reason ?? null,
          blocking: Number.isFinite(blocking) ? blocking : null,
          total: Number(r?.counts?.totalCount ?? 0) || null,
          design: Number(r?.counts?.designCount ?? 0) || null,
        };
        // 有在权命中 = 双闸直接挂（判定档仍在前，只在同档内沉底）
        if (Number.isFinite(blocking) && blocking > 0) c.patentDense = true;
        checked += 1;
      } catch (err) {
        c.patentImage = {
          riskLevel: null,
          reason: `图搜没做成：${String(err?.message ?? err).slice(0, 80)}`,
          blocking: null,
          total: null,
          design: null,
        };
      }
    }
    if (checked) log?.(`图搜专利闸：查成 ${checked} 个`);
  }
}
