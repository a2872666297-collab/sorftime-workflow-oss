// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：scanMarketPrior
import {BudgetExceeded} from '../../../platforms/core/budget.mjs';
import {EARLY_GUARDRAILS, givenNumber, isMissing, marketScore, narrowMarket, round} from '../rules.mjs';
import {assessReturnRate} from '../../../knowledge/return-rate-benchmarks.mjs';
import {mergeMarketSeed} from './market-rules.mjs';
import {PRIOR_PAID_CALLS_PER_MARKET} from './call-budget.mjs';

export async function scanMarketPrior(ctx) {
  const {
    adapter,
    allowReg,
    caps,
    directed,
    gateSet,
    log,
    m,
    marketNarrow,
    policy,
    priorBudgetOk,
    productNarrow,
    settings,
    skipPriorForBudget,
    symbol,
  } = ctx;

  // 1 先验市场（先只花大盘那 1 次调用）：垃圾类目当场排除，绝不花 5–10 次调用拉垃圾类目的关键词、榜单与详情。
  // "集中度 / 中国卖家占比 / 新品占比"那一搜不在这里做：等大盘判不死之后再补（见下面 1.1.5）。
  // 适配器没有 completeMarket 的（别的平台 / 假端点）走老行为，getMarket 里一并搜
  const canDeferSearch = typeof adapter.completeMarket === 'function';
  try {
    m.recFull = mergeMarketSeed(await adapter.getMarket(m.rec, canDeferSearch ? {search: false} : undefined), m.rec);
  } catch (err) {
    if (err instanceof BudgetExceeded) {
      m.recFull = null;
      m.stoppedBy = '调用上限';
    } else if (err?.quota) {
      throw err;
    } else {
      // 2026-12-01 补：类目树展开出来的一些节点，category_report 直接没有这个 node。
      // 不能让整批全判"未取到"——按"类目数据缺"继续，报告里写明这个类目是缺数据判的。
      m.recFull = {
        id: String(m.rec.id),
        name: m.rec.name,
        direction: m.rec.direction ?? null,
        demand: m.rec.demand ?? {},
        competition: m.rec.competition ?? {},
        quality: m.rec.quality ?? {},
      };
      m.marketDataMissing = `类目数据没取到：${String(err?.message ?? err).slice(0, 60)}`;
      log?.(`细分类目 ${m.rec.name}：${m.marketDataMissing}，按缺数据继续`);
    }
  }
  if (m.stoppedBy) {
    m.market = narrowMarket(m.recFull, [], marketNarrow, {allowRegulated: allowReg});
    return {flow: 'break'};
  }
  // 判大盘：蓝海分 + 逐条判 + 硬排除。补搜完占比还要再判一遍，所以包成函数（判两次，逻辑只写一份）
  const judgeMarket = () => {
    // 蓝海分用拉到的大盘重算：选市场那一步种子多半没有数据，分是 0，报告里不能拿 0 分充数
    if (m.recFull) m.score = marketScore(m.recFull, marketNarrow);
    m.market = narrowMarket(m.recFull, [], marketNarrow, {allowRegulated: allowReg});

    // 1.2 市场级前置硬排除（退货率 / 中国卖家 / 季节性 / 亚马逊自营垄断 / 品牌垄断 / 死红海 / 均价远超预算带）
    const rr = m.recFull?.quality?.returnRate;
    const cs = m.recFull?.competition?.chinaSellerShare;
    const amzOwned = m.recFull?.competition?.amazonOwnedShare;
    const top3Brand = m.recFull?.competition?.top3BrandShare;
    const avgRev = m.recFull?.competition?.avgReviewCount;
    const newSh = m.recFull?.competition?.newProduct3mShare;
    const mktAvgP = m.recFull?.demand?.avgPrice;
    const bench = !isMissing(rr)
      ? assessReturnRate({ratePct: rr, category: m.market?.name ?? m.recFull?.name ?? ''})
      : null;
    const rrExplicitMax = givenNumber(settings.maxReturnRate);
    const rrExclude =
      !isMissing(rr) &&
      (rrExplicitMax !== null ? rr > rrExplicitMax : policy.strictReturnRate ? rr > 10 : bench?.band === '极高');
    if (rrExclude) {
      m.market.status = '排除：退货率高';
      m.market.reason = `退货率 ${round(rr)}% ${
        rrExplicitMax !== null
          ? `超过设定上限 ${rrExplicitMax}%`
          : policy.strictReturnRate
            ? `超过新手/小卖家上限 10%`
            : `超过 ${bench.benchmark.label} 行业上限 ${bench.benchmark.high}%（${bench.benchmark.sources} 源）`
      }`;
    } else {
      if (!isMissing(rr) && rr > 10) {
        m.market.warnings = [
          ...(m.market.warnings ?? []),
          `退货率 ${round(rr)}% 偏高${bench?.benchmark ? `（${bench.benchmark.label}常态 ${bench.benchmark.low}–${bench.benchmark.high}%）` : ''}，算账时需把退货损耗与处理费算足`,
        ];
      }
      if (caps.chinaSeller && !isMissing(cs) && cs > 90) {
        if (policy.strictChinaSeller) {
          m.market.status = '排除：中国卖家过度集中';
          m.market.reason = `中国卖家 ${round(cs)}% 超过 90%：新手没有供应链优势，不去挤`;
        } else {
          m.market.warnings = [...(m.market.warnings ?? []), `中国卖家占 ${round(cs)}%，偏红海/拼供应链与差异化`];
        }
      } else if (caps.ownedShare && !isMissing(amzOwned) && amzOwned >= gateSet.amazonOwnedExcludePct) {
        m.market.status = '排除：亚马逊自营垄断';
        m.market.reason = `平台自营占 ${round(amzOwned)}%（≥${gateSet.amazonOwnedExcludePct}%）：自营垄断市场，小卖家不硬碰`;
      } else if (!isMissing(top3Brand) && top3Brand >= gateSet.top3BrandExcludePct) {
        m.market.status = '排除：品牌高度垄断';
        m.market.reason = `前三品牌占 ${round(top3Brand)}%（≥${gateSet.top3BrandExcludePct}%）：头部焊死，新品难进`;
      } else if (
        !isMissing(avgRev) &&
        ((avgRev >= gateSet.redOceanExcludeReviews &&
          (!directed || (!isMissing(newSh) && newSh <= gateSet.redOceanExcludeNewSharePct))) ||
          (!directed &&
            avgRev >= gateSet.deadWaterAvgReviews &&
            !isMissing(newSh) &&
            newSh <= gateSet.extremeLowNewSharePct))
      ) {
        m.market.status = '排除：红海且新品难进';
        m.market.reason = `类目平均评论 ${round(avgRev, 0)} 条${!isMissing(newSh) ? `（近 3 个月新品占比 ${round(newSh, 1)}%）` : ''}：达到红海/死水线，老链接焊死`;
      } else if (
        !isMissing(productNarrow.priceMax) &&
        !isMissing(mktAvgP) &&
        mktAvgP > productNarrow.priceMax * EARLY_GUARDRAILS.priceBandExcludeRatio
      ) {
        m.market.status = '排除：类目均价远超预算带';
        m.market.reason = `类目均价 ${symbol}${round(mktAvgP, 2)} 超过预设售价上限 ${symbol}${productNarrow.priceMax} 的 ${EARLY_GUARDRAILS.priceBandExcludeRatio} 倍`;
      } else if (caps.seasonFlag && marketNarrow.seasonal === 'only' && !m.market.seasonal) {
        m.market.status = '排除：非季节品';
        m.market.reason = '类目没有旺季月份';
      } else if (caps.seasonFlag && marketNarrow.seasonal === 'none' && m.market.seasonal) {
        m.market.status = '排除：季节品';
        m.market.reason = '类目有旺季月份，不是全年款';
      }
    }
  };
  const marketDead = () => m.market.status === '禁区待确认' || String(m.market.status).startsWith('排除');
  judgeMarket();

  // 1.1.5 大盘判不死的类目，才补搜"集中度 / 中国卖家占比 / 新品占比"（1 次调用，按类目名缓存 30 天）。
  // 2026-12-04 真跑：60 次调用里 11 次花在这一搜，其中 5 个类目随即被大盘自己的数据判死（自营高 / 退货率高），那 5 次白花。
  // 发现层已经免费带回这几项的类目不搜（completeMarket 自己认）；搜完再判一遍，中国卖家 / 红海线这时才轮得到
  if (!marketDead() && canDeferSearch && m.recFull && priorBudgetOk(PRIOR_PAID_CALLS_PER_MARKET)) {
    try {
      const full = await adapter.completeMarket(m.rec, m.recFull);
      if (full !== m.recFull) {
        m.recFull = mergeMarketSeed(full, m.rec);
        judgeMarket();
      }
    } catch (err) {
      if (err instanceof BudgetExceeded) m.stoppedBy = '调用上限';
      else if (err?.quota) throw err;
      else
        log?.(`细分类目 ${m.rec.name}：占比没补到（${String(err?.message ?? err).slice(0, 60)}），这几项按缺数据继续`);
    }
  } else if (!marketDead() && canDeferSearch && m.recFull) {
    // 额度不够先查完先验再拉榜（见 priorBudgetOk）：占比不补，按缺数据继续
    skipPriorForBudget(m, '占比');
  }
  if (m.stoppedBy) return {flow: 'break'};
  if (marketDead()) {
    log?.(`细分类目 ${m.rec.name}：先验市场即跳过（${m.market.reason ?? m.market.status}），省下关键词与拉榜调用`);
    return {flow: 'continue'};
  }
  return {flow: 'next'};
}
