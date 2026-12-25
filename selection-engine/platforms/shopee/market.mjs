// shopee/market.mjs — Shopee 类目市场 → marketRecord
//
// 实测事实（2026-11-24，fixtures/shopee.category_trend.water-bottles.json）：
// 1. Shopee **没有市场快照工具**。`shopee_category_request` 是"类目下产品"，`shopee_category_search_from_name`
//    只返回 {node_id, category_name}。类目级指标只在 `shopee_category_trend` 里，而它**一次只返回一个维度**。
// 2. 返回是 {doc:{_note}, data:[...]}，data 是**扁平交错数组** [YYYYMMDD, value, ...]（实测 208 项 = 104 个月点）。
//    日期是整数 20241201，值是数字（不是字符串）。
// 3. 维度枚举来自 schema 文档（Weekly/Monthly/... 共 72+），这里只映射能塞进 marketRecord 的那几个；
//    未知维度不猜，留在 series 里。
import {marketRecord, num, int, pct, money, provenance} from '../core/schema.mjs';
import {fromPlatformCategoryReport} from '../core/category-report.mjs';
import {parseShopeeSeries} from './trend.mjs';

/** 站点 → 币种（Shopee 8 站，无 US/JP） */
export const SHOPEE_CURRENCY = {
  SG: 'SGD',
  MY: 'MYR',
  TH: 'THB',
  VN: 'VND',
  ID: 'IDR',
  TW: 'TWD',
  PH: 'PHP',
  BR: 'BRL',
};

/**
 * 文档枚举 → marketRecord 字段。
 * 只收语义明确、口径一致的维度；`Listed1Month*`/`Top5*` 这类不进（schema 没对应字段，硬塞会口径混乱）。
 */
export const TREND_METRIC_MAP = {
  MonthlySalesVolume: {path: ['demand', 'monthlySalesVolume'], kind: 'int'},
  MonthlySalesAmount: {path: ['demand', 'monthlySalesAmount'], kind: 'money'},
  AveragePrice: {path: ['demand', 'avgPrice'], kind: 'money'},
  Top3ProductSalesVolumeRatio: {path: ['competition', 'top3ProductShare'], kind: 'pct'},
  Top3SellerSalesVolumeRatio: {path: ['competition', 'top3SellerShare'], kind: 'pct'},
  AverageStarRating: {path: ['competition', 'avgStar'], kind: 'num'},
  AverageReviewCount: {path: ['competition', 'avgReviewCount'], kind: 'int'},
  SellerCount: {path: ['competition', 'sellerCount'], kind: 'int'},
  BrandCount: {path: ['competition', 'brandCount'], kind: 'int'},
};

/** 建议一次抓这几个维度（每次一个 trend_index = 一次真实调用，成本按维度线性增长） */
export const SUGGESTED_METRICS = ['MonthlySalesVolume', 'Top3ProductSalesVolumeRatio', 'AveragePrice'];

/**
 * @param {{nodeId:string, name?:string, site?:string, entries:{index:string, raw:any}[]}} input
 *   entries 每项是一次 shopee_category_trend 的原始回包；index 必须是请求时用的 trend_index
 */
export function fromCategoryTrend({nodeId, name = null, site = 'SG', entries = []} = {}) {
  if (!nodeId) throw new Error('Shopee 市场记录必须显式给 node_id（trend 回包里没有类目 id）');
  const series = {};
  for (const e of entries) {
    if (!e || !e.index) throw new Error('entries 每项必须带 trend_index');
    series[e.index] = parseShopeeSeries(e.raw);
  }
  const latest = (index) => {
    const s = series[index];
    return s && s.length ? s[s.length - 1].value : null;
  };

  const input = {demand: {}, competition: {}};
  for (const [index, spec] of Object.entries(TREND_METRIC_MAP)) {
    const v = latest(index);
    const [section, field] = spec.path;
    const mapped =
      spec.kind === 'int' ? int(v) : spec.kind === 'money' ? money(v) : spec.kind === 'pct' ? pct(v) : num(v);
    input[section][field] = mapped;
  }
  // 价格在 economics 也留一份锚点（与 amazon 的 demand.avgPrice/economics.priceAvg 同源同值）
  const priceAvg = input.demand.avgPrice ?? null;

  const rec = marketRecord({
    platform: 'shopee',
    kind: 'category',
    id: String(nodeId),
    name,
    currency: SHOPEE_CURRENCY[site] ?? null,
    locale: site,
    demand: input.demand,
    competition: input.competition,
    quality: {}, // Shopee 17 个工具里没有退货率/转化率/订单率
    economics: {priceMin: null, priceAvg, priceMax: null, profitAvg: null, profitMax: null, profitMin: null},
    growth: {forecast: null, momPct: null}, // 单维趋势点不给 MoM，算出来的东西得标 derived，这里不掺
    keywords: null,
    raw: entries.map((e) => ({index: e.index, data: e.raw?.data ?? e.raw})),
    provenance: provenance(
      'shopee_category_trend',
      {node_id: String(nodeId), site, trend_index: Object.keys(series)},
      {aggregation: 'latest_point_of_each_dimension'},
    ),
  });
  // 旁挂原始序列（marketRecord 契约里没有序列字段，但监控/画图要用，丢了可惜）
  rec.trendSeries = series;
  return rec;
}

/**
 * shopee_category_report（2026-12-15 接入）→ marketRecord。
 * 平台直报的 Top500 窗口统计，不含商品排名；与 fromCategoryTrend 的逐维度趋势不是同一口径。
 */
export function fromCategoryReport(raw, {nodeId = null, name = null, site = 'SG'} = {}) {
  return fromPlatformCategoryReport(raw, {
    platform: 'shopee',
    tool: 'shopee_category_report',
    window: 500,
    nodeId,
    name,
    site,
    currency: SHOPEE_CURRENCY[site] ?? null,
    args: {node_id: String(nodeId ?? ''), shopee_site: site},
  });
}
