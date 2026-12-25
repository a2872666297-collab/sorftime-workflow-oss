// load.mjs — 日报读快照的唯一入口（只读，不发请求）
//
// 为什么日报不直接读文件：几节看板都要处理同一件事——"某平台这会儿该用哪份快照、是哪天的、全不全"。
// 这层统一处理，缺数据就返回 date:null，让上层显式写"缺"，而不是到处 try/catch 后静默给空数组。
//
// 读取规则（2026-11-27 改）：每个平台、每类数据（类目 / 商品 / 关键词）各取"最新的一天"，不按天整包取。
// 整包取的错法：TikTok 2026-11-26 只采了商品，按"平台最新一天"取，2026-11-24 采到的 90 个类目就从日报里消失了。
import {latestSnapshot, seriesRoot, SNAPSHOT_KINDS} from './store.mjs';
import {PLATFORM_ORDER, platformSpec, platformLabel} from './platforms.mjs';
import {categoryView, productView} from './rows.mjs';
import {marketMetrics} from './metrics.mjs';

/** 日期差（天）；解析失败返回 null */
function dayDiff(from, to) {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
}

/**
 * 一批行的来源模式（行上写入时盖的章 mode）：'实时采集' | '真实调用回放' | '实采+回放' | '来源未记录'。
 * 按行算、不按天的 manifest 算：同一天里可能类目是实采、商品是回放，manifest 的 modes 是整天混在一起的。
 */
export function rowsOrigin(rows) {
  if (!rows.length) return null;
  const modes = new Set(rows.map((r) => r.mode).filter(Boolean));
  if (!modes.size) return '来源未记录';
  if (modes.has('live') && modes.has('replay')) return '实采+回放';
  return modes.has('replay') ? '真实调用回放' : '实时采集';
}

/**
 * 一批快照行的来源汇总（日报"口径与来源"表用）：回答"哪个工具、实采还是回放、什么时候、原始响应在哪"。
 * 旧行没有 provenance 就如实记成"未记录来源"，不替它补。
 */
export function sourceSummary(rows) {
  const unique = (xs) => [...new Set(xs.filter(Boolean))];
  const provs = rows.map((r) => r.provenance).filter(Boolean);
  const times = rows
    .map((r) => r.provenance?.fetchedAt ?? r.fetchedAt)
    .filter(Boolean)
    .sort();
  return {
    rows: rows.length,
    withProvenance: provs.length,
    tools: unique(provs.map((p) => p.tool)),
    modes: unique(rows.map((r) => r.mode)),
    firstAt: times[0] ?? null,
    lastAt: times.at(-1) ?? null,
    files: unique(rows.map((r) => r.rawRef ?? r.provenance?.sourceFile)),
  };
}

/**
 * 行上的来源压成四个字段（工具 / 模式 / 抓取时间 / 原始文件）。
 * 榜单动辄几百行，整份 provenance（带参数、口径说明）逐行塞进 JSON 会有几百 KB；全量 provenance 在快照行里，查得到。
 */
export function compactSource(prov) {
  if (!prov) return null;
  return {
    tool: prov.tool ?? null,
    mode: prov.mode ?? null,
    fetchedAt: prov.fetchedAt ?? null,
    sourceFile: prov.sourceFile ?? null,
  };
}

/**
 * 某平台"截至 asOf 该用哪份快照"：三类数据各取最新的一天。
 * @returns {{platform:string, label:string, spec:object, asOf:string,
 *            kinds:Record<'markets'|'products'|'keywords', {date:string|null, rows:object[], count:number, partial:boolean,
 *                   superseded:{date:string,count:number}[], origin:string|null, staleDays:number|null}>,
 *            markets:object[], products:object[], keywords:object[], date:string|null}}
 *   kinds.<类>.superseded  比采用的那天更新、但采到一半没采用的日子（日报要向读者交代）
 *   date                   三类里最新的一天（没有快照时为 null）
 */
export function loadPlatform(platform, {asOf, series = seriesRoot} = {}) {
  const spec = platformSpec(platform);
  const kinds = {};
  for (const kind of SNAPSHOT_KINDS) {
    const snap = latestSnapshot(platform, kind, {date: asOf, series});
    kinds[kind] = {
      date: snap.date,
      rows: snap.rows,
      count: snap.rows.length,
      partial: snap.partial,
      superseded: snap.superseded,
      origin: rowsOrigin(snap.rows),
      staleDays: snap.date ? dayDiff(snap.date, asOf) : null,
    };
  }
  const dates = SNAPSHOT_KINDS.map((kind) => kinds[kind].date)
    .filter(Boolean)
    .sort();
  return {
    platform,
    label: platformLabel(platform),
    spec,
    asOf,
    kinds,
    // 行数组直接挂出来：各节看板只用行，不用每次写 kinds.markets.rows
    markets: kinds.markets.rows,
    products: kinds.products.rows,
    keywords: kinds.keywords.rows,
    date: dates.at(-1) ?? null,
  };
}

/** 全部平台（固定 8 个，缺数据的也返回，日报才能说清"哪些没接"） */
export function loadPlatforms({asOf, series = seriesRoot, platforms = PLATFORM_ORDER} = {}) {
  return platforms.map((p) => loadPlatform(p, {asOf, series}));
}

/**
 * 某平台的商品统一视图，按月销降序（样本口径，不是类目榜：调用方必须在标题里写清）。
 * 样本明细、周销爆款榜共用；缺月销的排在最后，不会因为缺数被悄悄丢掉。
 */
export function rankedProducts(day) {
  if (!day || !day.products.length) return [];
  return day.products
    .map(productView)
    .filter((p) => p && p.id)
    .sort((a, b) => (b.monthlySales ?? -1) - (a.monthlySales ?? -1));
}

const ranked = new WeakMap(); // day → 按月销降序的 [{market, metrics, view}]，算过一次就记住

/**
 * 某平台的类目按月销降序，每条带统一指标（marketMetrics）和统一视图（categoryView）。
 * 概览、利润看板、跨平台对比、增幅榜都要用同一批，所以在这里算一次、几节共用，口径不会各算各的。
 * 没有月销的类目排在最后（按 -1 参与排序），不会因为缺数被悄悄丢掉。
 */
export function rankedMarkets(day) {
  if (!day || !day.markets.length) return [];
  let list = ranked.get(day);
  if (!list) {
    list = day.markets
      .map((market) => ({
        market,
        view: categoryView(market),
        metrics: marketMetrics(day.platform, market, {keywords: day.keywords}),
      }))
      .sort((a, b) => (b.metrics.demand.monthlySalesVolume ?? -1) - (a.metrics.demand.monthlySalesVolume ?? -1));
    ranked.set(day, list);
  }
  return list;
}
