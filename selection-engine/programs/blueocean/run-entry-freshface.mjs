// run-entry-freshface.mjs — 蓝海入口"新面孔"硬门（2026-12-22 用户定调）。
// 客户反馈选出来的都是大众老品：类目里新面孔分不到量时，候选自己必须是新上架的链接，
// 否则"过了门也只是又一个跟卖老链接"，不该进候选。
//
// 为什么不把"类目新品占比 < 5%"直接写成类目硬门：美站日常类目该值普遍很低（select 有历史实证），
// 单门会把绝大多数过闸类目砍光、每轮接近 0 候选（比例用 audit/market-new-share-impact.mjs 现算）。
// 所以类目层只拦"死水"（平均评论 ≥2500 且近 3 个月新品严格 0%，见 signals.mjs 的 applyDeadWaterGate），
// 这里管"候选自己新不新"。
//
// 站点口径（2026-12-22 复评）：触发线按美国站校准（select 只跑 US），GB/DE 的新品占比与上架日期覆盖率没采过，
// 所以只对美国站生效；其余站点不触发、记"未判"，不许当作判过。
// 缺类目新品占比：不触发（判不了就不判，不误杀）；类目占比低但缺上架月数：转待核，不淘汰。
import {ageMonthsOf} from './rules.mjs';
import {MARKET_SIGNAL_LINES} from './signals.mjs';

/** 纯函数：类目新品占比低时，候选上架月数是否够新。 */
export function freshFaceVerdict({
  categoryNewSharePct = null,
  ageMonths = null,
  newProductMinPct = 5,
  newFaceMonths = 12,
} = {}) {
  const share = Number(categoryNewSharePct);
  const known = categoryNewSharePct !== null && categoryNewSharePct !== '' && Number.isFinite(share);
  if (!known) return {status: 'not-applicable', triggered: false};
  if (share >= Number(newProductMinPct)) return {status: 'pass', triggered: false};
  const age = Number(ageMonths);
  const ageKnown = ageMonths !== null && ageMonths !== undefined && ageMonths !== '' && Number.isFinite(age);
  if (!ageKnown) return {status: 'age-unknown', triggered: true};
  if (age <= Number(newFaceMonths)) return {status: 'pass', triggered: true, ageMonths: age};
  return {status: 'stale', triggered: true, ageMonths: age};
}

/**
 * 流程：按新面孔判定记录淘汰/待核。
 * @returns {'stop'|'continue'|undefined}
 */
export function applyFreshFaceGate({
  p,
  m,
  es,
  st,
  on,
  site = 'US',
  newProductMinPct = MARKET_SIGNAL_LINES.newProductMinPct,
  newFaceMonths = 12,
}) {
  if (!on) return undefined;
  // 只对美国站硬砍：触发线 5% 是美站校准值，GB/DE 没校准就不许拿它淘汰候选。
  if (site !== 'US') return undefined;
  const {recordDrop, recordEarlyPending} = es;
  const {dropped} = st;
  const ageMonths = p.ageMonths ?? ageMonthsOf(p.online_date) ?? null;
  const verdict = freshFaceVerdict({
    categoryNewSharePct: m?.marketSignals?.newProduct3mShare ?? null,
    ageMonths,
    newProductMinPct,
    newFaceMonths,
  });
  if (verdict.status === 'age-unknown') {
    recordEarlyPending(
      p,
      m,
      'freshface',
      'AGE_UNKNOWN',
      `类目近 3 个月新品占比 ${m?.marketSignals?.newProduct3mShare}% 低于线 ${newProductMinPct}%，但上架月数没取到，不能证明自己是新面孔`,
    );
    return 'continue';
  }
  if (verdict.status === 'stale') {
    dropped.profileStale = (dropped.profileStale ?? 0) + 1;
    recordDrop(p, m, '新面孔', [
      `newProduct3mShare=${m?.marketSignals?.newProduct3mShare}%`,
      `ageMonths=${verdict.ageMonths}`,
      `线=${newFaceMonths}个月`,
    ]);
    return 'continue';
  }
  p.freshFace = {status: verdict.status, ageMonths: verdict.ageMonths ?? ageMonths, triggered: verdict.triggered};
  return undefined;
}

/** 入口调用点专用：开关与三条线都从运行期配置取，调用处不再重复传 6 个参数。 */
export function applyFreshFaceGateCtx({p, m, es, st, SITE, NEW_FACE_GATE, NEW_FACE_MONTHS, MARKET_LINES}) {
  return applyFreshFaceGate({
    p,
    m,
    es,
    st,
    on: NEW_FACE_GATE,
    site: SITE,
    newProductMinPct: MARKET_LINES.newProductMinPct,
    newFaceMonths: NEW_FACE_MONTHS,
  });
}
