// resume-entry-gate.mjs — 续跑时的候选补齐与入口硬门重判（2026-12-22 评审阻断项）。
//
// 为什么要有：resume 跳过发现/类目/入口，旧候选原样续跑。candidates 白名单又不存评论/评分/上架月数/
// 类目信号，于是新加的死水/新面孔硬门对续跑完全不生效——用户会以为新门已经管住了老候选。
// 这里只用已落盘的证据（旧 picks、旧榜单行、旧 passedMarkets）补齐并重判，0 积分。
//
// 口径必须和入口一模一样（2026-12-22 复评）：阈值一律走传入的 lines（= MARKET_LINES，含
// --dead-water-reviews / --dead-water-new-share / --new-product-min），不许在这里写字面量；
// 死水与新面孔都只对美国站硬砍，GB/DE 不判。
import {ageMonthsOf} from './rules.mjs';
import {isDeadWater, MARKET_SIGNAL_LINES, productRowSignals} from './signals.mjs';
import {freshFaceVerdict} from './run-entry-freshface.mjs';

/** 榜单行里的事实字段。只合并非空值：行里缺某字段时不能拿 null 盖掉旧 pick 的同名字段。 */
export function pickFactsFromRow(row) {
  if (!row || typeof row !== 'object') return {};
  const n = (v) => {
    const x = Number(String(v ?? '').replace(/[%,$]/g, ''));
    return Number.isFinite(x) ? x : null;
  };
  const out = {};
  const reviews = n(row.rating_count);
  if (reviews !== null) out.reviews = reviews;
  const star = n(row.ratings);
  if (star !== null) out.star = star;
  const onlineDate = row.online_date ?? null;
  if (onlineDate) {
    out.onlineDate = onlineDate;
    const age = ageMonthsOf(onlineDate);
    if (age !== null) out.ageMonths = age;
  }
  return out;
}

/** 类目级信号的四个原始输入（落盘的 marketSignals.metrics 优先，其次旧 picks/榜单行）。 */
function marketInputsOf(p, market) {
  const sig = market?.marketSignals ?? p.marketSignals ?? null;
  const m = sig?.metrics ?? sig ?? {};
  return {
    avgReviewCount: m.avgReviewCount ?? null,
    newProduct3mShare: m.newProduct3mShare ?? null,
    returnRate: m.returnRate ?? null,
    top3BrandShare: m.top3BrandShare ?? null,
    amazonOwnedShare: m.amazonOwnedShare ?? null,
    category: market?.name ?? p.market ?? '',
  };
}

/**
 * 续跑重判入口硬门（死水 + 新面孔），与入口同口径。
 * @returns {{kind:'reject'|'pending', gate:'死水'|'新面孔', reason:string}|null} null = 放行
 */
export function resumeEntryReject({p, market, site, newFaceGate, newFaceMonths, lines = MARKET_SIGNAL_LINES}) {
  const input = marketInputsOf(p, market);
  const avgRev = input.avgReviewCount;
  const newShare = input.newProduct3mShare;
  // 死水：与入口同一判定函数、同一阈值；只美国站硬砍。
  if (site === 'US' && isDeadWater({avgReviewCount: avgRev, newProduct3mShare: newShare}, lines)) {
    return {
      kind: 'reject',
      gate: '死水',
      reason: `老链接焊死（平均评论 ${avgRev} 条、近 3 个月新品占比 ${newShare}%）：新人分不到量（续跑按新硬门重判）`,
    };
  }
  if (!newFaceGate || site !== 'US') return null;
  // 上架月数：候选快照存的是 onlineDate（ISO 日期），入口路径存的是 ageMonths；两边都要认。
  const ageMonths = p.ageMonths ?? (p.onlineDate ? ageMonthsOf(p.onlineDate) : null);
  const verdict = freshFaceVerdict({
    categoryNewSharePct: newShare ?? null,
    ageMonths,
    newProductMinPct: lines?.newProductMinPct,
    newFaceMonths,
  });
  if (verdict.status === 'stale') {
    return {
      kind: 'reject',
      gate: '新面孔',
      reason: `类目近 3 个月新品占比 ${newShare}% 低于线，候选已上架 ${verdict.ageMonths} 个月，不是新面孔（续跑按新硬门重判）`,
    };
  }
  // 与入口对齐：判不了上架月数就转待核，不放进候选池——入口不放行，续跑也不许放行。
  if (verdict.status === 'age-unknown') {
    return {
      kind: 'pending',
      gate: '新面孔',
      reason: `类目近 3 个月新品占比 ${newShare}% 低于线，但上架月数没取到，不能证明自己是新面孔（续跑按新硬门重判）`,
    };
  }
  if (verdict.status === 'pass') p.freshFace = {status: 'pass', ageMonths: verdict.ageMonths ?? null, triggered: true};
  return null;
}

/**
 * 补齐类目/单品信号（都从已落盘证据现算）。
 * @returns {{kind:'reject'|'pending', gate:string, reason:string}|null} null = 放行
 */
export function hydrateResumeCandidate({
  p,
  market,
  row,
  site,
  newFaceGate,
  newFaceMonths,
  lines = MARKET_SIGNAL_LINES,
}) {
  if (!p.marketSignals && market?.marketSignals) p.marketSignals = structuredClone(market.marketSignals);
  if (!p.marketRisks && Array.isArray(market?.marketRisks)) p.marketRisks = [...market.marketRisks];
  if ((!p.signals || !Object.keys(p.signals).length) && row) p.signals = productRowSignals(row);
  return resumeEntryReject({p, market, site, newFaceGate, newFaceMonths, lines});
}

/** 续跑的待核项：字段与入口 recordEarlyPending 对齐，别在 candidates/evidence-index 里漏成 null。 */
export function resumePendingEntry({p, market, reason}) {
  return {
    asin: String(p.asin ?? ''),
    title: String(p.title ?? '').slice(0, 90),
    // 续跑的 p 来自旧 pick / 候选快照，图字段叫 image；入口路径才叫 main_image。两个都认。
    image: p.image ?? p.main_image ?? null,
    market: market?.name ?? p.market ?? null,
    direction: p.__dir ?? null,
    brand: p.brand ?? null,
    price: p.price ?? null,
    sales: p.sales ?? p.monthSales ?? null,
    reviews: p.reviews ?? null,
    star: p.star ?? null,
    source: 'resume_entry_recheck',
    decisionStatus: 'pending',
    flowStatus: 'paused',
    reasonCodes: ['AGE_UNKNOWN'],
    queueStatus: 'manual',
    queueStage: 'freshface',
    queueReason: reason,
  };
}
