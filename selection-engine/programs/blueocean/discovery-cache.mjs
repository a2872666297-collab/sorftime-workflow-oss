// discovery-cache.mjs — 蓝海发现阶段当日缓存与类目报告粗筛（2026-12-19）
//
// 用户定调：类目验证两层省钱 + 同日缓存：
//   ① 先看 2 积分的 category_report：前三产品份额超线、或进入余量低于线的类目，不再花 25 积分查 category_trend；
//   ② category_report 按天复用、category_trend 7 天内复用（与 select 适配器同一落盘位置），同一天反复跑/换种子不重复扣积分。
// 缓存写失败/读失败都不拦流程（退回现取）。
import {join} from 'node:path';
import {readFresh, writeCache, slug} from '../../platforms/core/response-cache.mjs';
import {isBudgetStopError} from '../../platforms/core/budget.mjs';

const fileSafe = (v) => String(v).replace(/[^0-9A-Za-z_-]/g, '-');
const dayOf = (now = new Date()) => new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);

export function reportCacheFile(REPO, day, site, nodeId, name = '') {
  return join(
    REPO,
    'out',
    'cache',
    'markets',
    String(day),
    `${slug(String(nodeId), 24)}-${slug(String(name), 24)}.json`,
  );
}

export function trendCacheFile(REPO, site, nodeId) {
  return join(REPO, 'out', 'cache', 'trend', `${String(site).toLowerCase()}-${fileSafe(nodeId)}.json`);
}

/** 当天日期（北京时间），缓存按天分桶用 */
export {dayOf};

export function readReportCache(REPO, day, site, nodeId, name) {
  try {
    return readFresh(reportCacheFile(REPO, day, site, nodeId, name));
  } catch {
    return null;
  }
}

export function writeReportCache(REPO, day, site, nodeId, name, payload) {
  try {
    writeCache(reportCacheFile(REPO, day, site, nodeId, name), payload);
  } catch {
    /* 缓存写失败不拦流程 */
  }
  return payload;
}

export function readTrendCache(REPO, site, nodeId) {
  try {
    return readFresh(trendCacheFile(REPO, site, nodeId), {maxAgeDays: 7});
  } catch {
    return null;
  }
}

export function writeTrendCache(REPO, site, nodeId, payload) {
  try {
    writeCache(trendCacheFile(REPO, site, nodeId), payload);
  } catch {
    /* 缓存写失败不拦流程 */
  }
  return payload;
}

/** 类目报告粗筛：前三份额超线或进入余量低于线 → 不用再花 25 积分查走势 */
export function reportCoarseSkip(market, {top3Max = 50, headroomMin = 10, num = Number} = {}) {
  const top3 = num(market?.competition?.top3ProductShare) ?? num(market?.raw?.top3_product_sales_share);
  const headroom = num(market?.competition?.reviewHeadroomPct);
  const reasons = [];
  if (top3 !== null && top3 !== undefined && top3 > top3Max) reasons.push(`前三份额 ${top3}% > ${top3Max}%`);
  if (headroom !== null && headroom !== undefined && headroom < headroomMin)
    reasons.push(`进入余量 ${headroom}% < ${headroomMin}%`);
  return {skip: reasons.length > 0, reasons, top3: top3 ?? null, headroom: headroom ?? null};
}

/**
 * 类目报告的 category_search 派生字段是否缺失（2026-12-19 复核补）：
 * select 扫描时用 search:false 落盘的缓存只有 category_report，没有 chinaSellerShare / newProduct3mShare / avgReviewCount；
 * 蓝海直接复用会静默丢类目信号，命中时要用 market.seeds 补搜一次并按同 node 合并回写。
 */
export function reportNeedsSearch(market) {
  if (!market || market.__searchMerged === true) return false;
  const c = market.competition ?? {};
  return c.chinaSellerShare == null && c.newProduct3mShare == null && c.avgReviewCount == null;
}

let mergeSearchRowFn;
async function mergeSearchRow(market, raw) {
  if (mergeSearchRowFn === undefined) {
    try {
      // 走平台注册表拿同一个解析器（上层不直接静态引平台模块；platform-seams 守卫）
      const {getAdapter} = await import('../../platforms/index.mjs');
      const adapter = await getAdapter('amazon');
      mergeSearchRowFn = adapter?.modules?.market?.mergeCategorySearch ?? null;
    } catch {
      mergeSearchRowFn = null;
    }
  }
  return typeof mergeSearchRowFn === 'function' ? mergeSearchRowFn(market, raw) : market;
}

async function completeReport(market, {nodeId, fetchSeeds}) {
  if (!reportNeedsSearch(market) || typeof fetchSeeds !== 'function') return {market, completed: false};
  try {
    const hits = await fetchSeeds();
    const row = (Array.isArray(hits) ? hits : []).find(
      (h) => String(h?.nodeId ?? h?.raw?.node_id ?? '') === String(nodeId),
    );
    const raw = row?.raw ?? row;
    // seeds 成功但没有同 node 行：记当天的负缓存标记，避免同一份缓存反复重调 market.seeds
    if (!raw) return {market: {...market, __searchMerged: true, __searchNoRow: true}, completed: true};
    const base = {
      ...market,
      id: market.id ?? String(nodeId),
      demand: {...(market.demand ?? {})},
      competition: {...(market.competition ?? {})},
    };
    const merged = await mergeSearchRow(base, raw);
    return {market: {...merged, __searchMerged: true}, completed: true};
  } catch (e) {
    // 额度/熔断类错误用统一判定（BudgetExceeded/QuotaExceeded/CircuitOpenError/quota 等）上抛给 prefetchOne
    if (isBudgetStopError(e)) throw e;
    return {market, completed: false};
  }
}

/** 取类目报告：先断点 → 当日缓存 → 现取并写缓存；缓存缺 search 派生字段时补搜合并，命中/新取记账在 cacheStats。 */
export async function loadCategoryReport({
  REPO,
  day,
  site,
  nodeId,
  name,
  checkpoint,
  reportKey,
  fetchReport,
  fetchSeeds,
  cacheStats,
}) {
  let market;
  let from;
  if (checkpoint.has(reportKey)) {
    market = checkpoint.get(reportKey);
    from = 'checkpoint';
  } else {
    const cached = readReportCache(REPO, day, site, nodeId, name);
    if (cached !== null) {
      market = cached;
      from = 'cache';
      cacheStats.reportHits += 1;
    } else {
      const fetched = await fetchReport();
      market = {...(fetched ?? {}), __searchMerged: true};
      const wired = checkpoint.set(reportKey, market, {tool: 'category_report', nodeId});
      writeReportCache(REPO, day, site, nodeId, name, wired);
      cacheStats.reportMisses += 1;
      return wired;
    }
  }
  const done = await completeReport(market, {nodeId, fetchSeeds});
  market = done.market;
  const wired = checkpoint.set(
    reportKey,
    market,
    from === 'cache' ? {tool: 'category_report', cached: true} : {tool: 'category_report', nodeId},
  );
  if (from === 'cache' || done.completed) writeReportCache(REPO, day, site, nodeId, name, wired);
  return wired;
}

/** 取类目走势：先断点 → 7 天缓存 → 现取并写缓存；缓存命中/新取记账在 cacheStats。 */
export async function loadCategoryTrend({REPO, site, nodeId, checkpoint, trendKey, fetchTrend, cacheStats}) {
  if (checkpoint.has(trendKey)) return checkpoint.get(trendKey);
  const cached = readTrendCache(REPO, site, nodeId);
  if (cached !== null) {
    cacheStats.trendHits += 1;
    return checkpoint.set(trendKey, cached, {tool: 'category_trend', cached: true});
  }
  const t = await fetchTrend();
  writeTrendCache(REPO, site, nodeId, t);
  cacheStats.trendMisses += 1;
  return checkpoint.set(trendKey, t, {tool: 'category_trend', nodeId});
}
