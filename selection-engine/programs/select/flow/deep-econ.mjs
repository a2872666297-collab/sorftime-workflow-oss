// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：diveMarketPicks
import {BudgetExceeded, stats as budgetStats} from '../../../platforms/core/budget.mjs';
import {runTask} from '../../../local/tasks.mjs';
import {headNouns, round, singular} from '../rules.mjs';
import {assessSupplyFit} from '../../../economics/supply-fit.mjs';
import {toCandidate} from '../report.mjs';
import {stageEconomics, trendSummary} from './stage-economics.mjs';
import {trialReadiness} from './capital.mjs';

export async function diveMarketPicks(ctx) {
  const {
    adapter,
    benchmarkReturnLabels,
    byMarket,
    candidates,
    caps,
    log,
    markSameOfferCostBasis,
    now,
    settings,
    strictTrend,
    useLocal,
  } = ctx;
  let {accountingStopped, benchmarkReturnUsed} = ctx;

  for (const [m, picks] of byMarket) {
    if (!caps.supplyQuote) {
      appendNoQuoteCandidates(m, picks, candidates);
      continue;
    }
    let econ = {rows: picks.map(() => null), stoppedBy: '没算', callsUsed: 0};
    const trendEligible = await selectTrendEligible({adapter, log, m, picks, now, strictTrend});
    // 没在涨的品照样进报告（要让人看见"为什么不做"），只是不算账
    appendTrendSkipped({m, picks, trendEligible, candidates, strictTrend, caps});
    const econPicks = trendEligible;
    if (!econPicks.length) continue;
    try {
      econ = await stageEconomics(
        adapter,
        econPicks,
        m.recFull,
        m.verify?.keywordRec ?? null,
        buildStageEconomicsOptions({adapter, settings, useLocal, log}),
      );
    } catch (err) {
      if (!(err instanceof BudgetExceeded)) throw err;
      econ = {...econ, stoppedBy: '调用上限'};
    }
    // 算账被调用上限掐断：记下来给回答契约用——"开了深挖"不等于"算了账"，没算成要照实写
    if (econ.stoppedBy === '调用上限' && !accountingStopped) accountingStopped = {picks: econPicks.length};
    if (econ.assumptions?.returnRate) {
      benchmarkReturnUsed += 1;
      benchmarkReturnLabels.add(econ.assumptions.returnRate.label);
    }
    log?.(
      `算账 ${m.market.name}：${econPicks.length} 个品用了 ${econ.callsUsed ?? 0} 次调用${econ.stoppedBy ? `，提前停止：${econ.stoppedBy}` : ''}`,
    );
    for (const [i, item] of econPicks.entries()) {
      const row = econ.rows?.[i] ?? null;
      // 货源校验：报价必须和本品是同一类产品，否则成本不可信 → 毛利留空。
      // 2026-12-03：joinSupply 内部在查报价前已跑过 supply-screen 的直接复用结果，不重复烧本地模型；
      // 没跑过的（例如外部适配器或旧缓存）仍由这里补判。
      if (row && row.offerTitle) await resolveSupplyMatch({row, item, settings, useLocal, markSameOfferCostBasis});
      appendWeightCaveat(row, item);
      candidates.push(buildEconCandidate({m, item, row, settings, caps, strictTrend}));
    }
  }
  return {accountingStopped, benchmarkReturnUsed};
}

function appendNoQuoteCandidates(m, picks, candidates) {
  for (const item of picks) {
    const candidate = toCandidate(m, item, null);
    // 没算账就没有整包/件数：写 null，不补 0
    candidate.itemsPerPackage = null;
    candidate.packagesWanted = null;
    // 没报价就没有起订量可判，标 unknown 而不是"可以小单"
    candidate.supplyFit = null;
    // 没算账必然进不了试水清单
    candidate.trial = {ready: false, reason: '没有接货源报价，算不出成本与毛利'};
    candidates.push(candidate);
  }
}

// 趋势前置（2026-12-01 换思路之后必须这么做）：趋势是第一道闸，没在涨的品不该再花算账的钱
// （算账 3+ 次/品，走势 1 次/品）。不前置的话，预算先被算账吃掉，走势全记"判不了"——
// 实跑两次都是这个死法：24 个品 18 个"走势判不了（调用上限）"。
async function selectTrendEligible({adapter, log, m, picks, now, strictTrend}) {
  const trendEligible = [];
  if (typeof adapter.getTrend === 'function') {
    for (const item of picks) {
      try {
        item.row.trendPre = trendSummary(await adapter.getTrend(item.row.id), now);
      } catch (err) {
        if (err instanceof BudgetExceeded) {
          item.row.trendPre = {points: 0, growthPct: null, note: '调用上限'};
        } else {
          item.row.trendPre = {
            points: 0,
            growthPct: null,
            note: `走势取数失败：${String(err?.message ?? err).slice(0, 40)}`,
          };
        }
      }
      const t = item.row.trendPre;
      // 2026-12-02 校准：只挡明确塌方式暴跌（≤-30% 且基数 ≥30），全年常青稳销品、新品基数小和走势缺失都照常算账
      const growing =
        Number.isFinite(t?.growthPct) && t.growthPct > 0 && Number.isFinite(t?.priorAvg) && t.priorAvg >= 30;
      const skip = strictTrend
        ? !growing
        : Number.isFinite(t?.growthPct) && t.growthPct <= -30 && Number.isFinite(t?.priorAvg) && t.priorAvg >= 30;
      if (!skip) trendEligible.push(item);
    }
    if (trendEligible.length !== picks.length) {
      log?.(
        `趋势前置 ${m.market.name}：${picks.length} 个品里 ${picks.length - trendEligible.length} 个大幅下滑跳过算账，其余 ${trendEligible.length} 个正常算账`,
      );
    }
  } else {
    trendEligible.push(...picks);
  }
  return trendEligible;
}

function appendTrendSkipped({m, picks, trendEligible, candidates, strictTrend, caps}) {
  for (const item of picks) {
    if (trendEligible.includes(item)) continue;
    const candidate = toCandidate(m, item, null);
    candidate.trend = item.row.trendPre ?? null;
    candidate.itemsPerPackage = null;
    candidate.packagesWanted = null;
    candidate.supplyFit = null;
    candidate.trial = trialReadiness(candidate, {strictTrend, adsKnown: caps.keywordCpc === true});
    candidates.push(candidate);
  }
}

function buildStageEconomicsOptions({adapter, settings, useLocal, log}) {
  return {
    qty: settings.qty,
    maxOffers: settings.maxOffers,
    maxCalls: budgetStats().maxCalls,
    hts: settings.hts ?? null,
    origin: settings.origin ?? 'CN',
    returnRate: settings.returnRate ?? null,
    // 平台不回退货率时按类目行业基准估（默认开，--no-return-benchmark 关）；履约费的人工假设（--assume-fulfillment-usd）；
    // 平台不给广告数据时广告占比的人工假设（--assume-ad-share）
    returnBenchmark: settings.returnBenchmark !== false,
    assumeFulfillmentUsd: settings.assumeFulfillmentUsd ?? null,
    assumeAdShare: settings.assumeAdShare ?? null,
    // Temu 的账（2026-12-09）：全托管走供货价账（供货价 / 后台扣点率 / 平台运费 / 国内段单价全由卖家给）；
    // 半托管走跨境模板 + 卖家按后台填的类目佣金
    temuSupply:
      adapter.platform === 'temu' && settings.temuMode !== 'semi'
        ? {
            supplyPriceCny: settings.temuSupplyPriceCny ?? null,
            commissionPct: settings.temuCommissionPct ?? null,
            shippingFeeUsd: settings.temuShippingFeeUsd ?? null,
            domesticFreightPerKgCny: settings.temuDomesticFreightCny ?? null,
          }
        : null,
    temuSemi: adapter.platform === 'temu' && settings.temuMode === 'semi',
    temuCommissionPct: adapter.platform === 'temu' ? (settings.temuCommissionPct ?? null) : null,
    useLocal,
    log,
  };
}

async function resolveSupplyMatch({row, item, settings, useLocal, markSameOfferCostBasis}) {
  const product = String(item.row.title ?? '');
  const offerTitle = String(row.offerTitle ?? '');
  let same = row.supplyMatch?.same ?? null;
  let why = row.supplyMatch?.why ?? null;
  if (same === null && useLocal) {
    const res = await runTask('supply-match', {product, offer: offerTitle});
    if (res.ok) {
      same = res.value.same;
      why = res.value.reason;
    } else {
      why = '本地模型没判出来';
    }
  }
  if (same === null) {
    const hasLatin = /[a-z]/i.test(offerTitle);
    const heads = new Set(headNouns(product));
    const offer = offerTitle
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .map(singular);
    if (hasLatin && heads.size) same = offer.some((t) => heads.has(t));
  }
  row.supplyMatch = {same, why};
  if (same === false && !settings.spread) {
    // 精品模式：同款没验证，成本不能用（宁可缺，不拿错配价算账）
    row.status = 'undetermined';
    row.missing = [...(row.missing ?? []), '1688 报价不是同款'];
    row.marginPct = null;
    row.impliedAcosPct = null;
    row.gapPt = null;
    row.caveats = [...(row.caveats ?? []), `1688 报价「${offerTitle.slice(0, 24)}」判为不同款：${why ?? '无理由'}`];
  } else if (same === false && settings.spread) {
    // 精铺模式（2026-11-30）：要的是“成本数量级”，不是同款证明。
    // 保留毛利并把口径标出来，让它进试水清单；上架前仍要拿样核。
    row.costBasis = 'similar-estimate';
    row.caveats = [...(row.caveats ?? []), `同款未验证，按相似品报价估算成本（${why ?? '无理由'}）`];
  } else if (same === true) {
    markSameOfferCostBasis(row, why);
  }
}

function appendWeightCaveat(row, item) {
  if (row && item.row.weightKg && row.status === 'ok') {
    row.caveats = [
      ...(row.caveats ?? []),
      item.row.weightAssumed
        ? `重量按你给的假设 ${round(item.row.weightKg, 3)}kg 算（平台不回重量）：${row.temu ? '国内段运费随这个假设变' : '运费和履约费都随这个假设变'}`
        : `运费按本品实测重量 ${round(item.row.weightKg, 3)}kg 估算（1688 报价未给包装重量）`,
    ];
  }
}

function buildEconCandidate({m, item, row, settings, caps, strictTrend}) {
  const candidate = toCandidate(m, item, row);
  // 趋势前置已经取过，直接挂上，后面不再重复请求
  candidate.trend = item.row.trendPre ?? null;
  // 首单资金占用要按**整包**算（2026-11-30）：econ.landedCost 是整包价，--qty 是散件数，
  // 直接相乘会放大 itemsPerPackage 倍。整包数直接取算账行上的 packagesWanted。
  candidate.itemsPerPackage =
    Number.isInteger(row?.itemsPerPackage) && row.itemsPerPackage > 0 ? row.itemsPerPackage : null;
  candidate.packagesWanted =
    Number.isInteger(row?.packagesWanted) && row.packagesWanted > 0 ? row.packagesWanted : null;
  // 供应商能不能接小单（2026-11-30）：起订量的单位是"1688 件/包"，与整包数同口径；
  // 拿散件数比会把 6 件装判成"起订量不够"，所以这里用整包数。
  const packages =
    candidate.packagesWanted ??
    (candidate.itemsPerPackage
      ? Math.max(1, Math.floor((settings.qty ?? 150) / candidate.itemsPerPackage))
      : (settings.qty ?? 150));
  candidate.supplyFit = assessSupplyFit({
    moq: row?.moq ?? null,
    qty: packages,
    unitCostPerPackage: row?.landedCostUsd ?? null,
    price: row?.priceUsd ?? null,
  });
  candidate.trial = trialReadiness(candidate, {strictTrend, adsKnown: caps.keywordCpc === true});
  return candidate;
}
