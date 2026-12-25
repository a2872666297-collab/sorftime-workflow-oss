// tiktok/market.mjs — TikTok 类目市场 → marketRecord
//
// 实测事实（2026-11-24 真实调用，夹具见 fixtures/）：
// 1. `tiktok_category_search` 回 {doc, data:[row]}，doc 原文口径是
//    "Monthly sales count of the category's **Top-300 products**" ——
//    所以本适配器的需求/集中度都是 **Top-300 窗口**，不是整类目总量（provenance.aggregation=top300_window）。
// 2. 集中度只有 **top10**（`top10_product_monthly_sale_count_share` /
//    `top10_seller_monthly_sale_count_share`），**没有 top3**。
//    schema 有 top10ProductShare/top10SellerShare 字段 → 填 top10、top3 保持 null，
//    绝不把 top10 改个名冒充 top3。
// 3. `*_share` / `*_mom` 字段**已经是百分数**（60.88 表示 60.88%，不是 0.6088），
//    必须走 schema.pctPoints()；若走 pct()，遇到 0.5% 这种值会被放大成 50%（差 100 倍）。
//    这与 Temu 的 `_ratio` 是同一类归一化陷阱。
// 4. 真实响应里没有退货率/转化率/订单率/利润/CPC → quality 与 profit 面全部 null。
// 5. `tiktok_category_search_from_name` 只返回 {node_id, category_name}，没有市场统计
//    （与 walmart/shopee 的 from_name 工具同构）→ 只能当种子发现，不能当市场数据源。
import {marketRecord, num, int, pctPoints, money, provenance} from '../core/schema.mjs';
import {fromPlatformCategoryReport} from '../core/category-report.mjs';
import {starOf} from '../../knowledge/data-caliber.mjs';
import {CATEGORY_TREND_INDEX, parseCategoryTrendSeries} from './trend.mjs';
import {MARKET_DEMAND_OMITTED, MARKET_TOP3_OMITTED} from '../core/market-defaults.mjs';

/** TikTok Shop 站点枚举（来自工具 schema；没有 SG）。currency 用于跨平台比价前的显式换算。 */
export const TIKTOK_CURRENCY = {
  US: 'USD',
  GB: 'GBP',
  JP: 'JPY',
  MY: 'MYR',
  PH: 'PHP',
  TH: 'THB',
  VN: 'VND',
  ID: 'IDR',
};

export const TIKTOK_SITES = Object.keys(TIKTOK_CURRENCY);

/** 站点本地先校验，避免拿错误枚举白烧一次调用 */
export function assertSite(site = 'US') {
  if (!TIKTOK_SITES.includes(site)) {
    throw new Error(`TikTok site 必须是 ${TIKTOK_SITES.join('/')}，收到 ${site}`);
  }
  return site;
}

const rowsOf = (raw) => {
  if (Array.isArray(raw)) return raw;
  const d = raw?.data;
  if (Array.isArray(d)) return d;
  if (d && typeof d === 'object') return [d];
  return null;
};

const noDataDetail = (raw) => (typeof raw === 'string' ? raw.slice(0, 80) : JSON.stringify(raw ?? null).slice(0, 80));

/** 种子发现：类目名 → [{nodeId, name}]。没有市场统计，别当结论。 */
export function parseCategorySearchFromName(raw) {
  const rows = rowsOf(raw);
  if (!rows) {
    throw new Error(`tiktok_category_search_from_name 未返回类目数组（${noDataDetail(raw)}）`);
  }
  return rows
    .filter((r) => r && r.node_id !== null && r.node_id !== undefined)
    .map((r) => ({nodeId: String(r.node_id), name: r.category_name ?? null, raw: r}));
}

/**
 * 类目统计 → marketRecord。
 * nodeId 不给时取响应里的 node_id；name 不给时取平台返回的 name。
 */
export function fromCategorySearch(raw, {nodeId = null, name = null, site = 'US'} = {}) {
  assertSite(site);
  if (typeof raw === 'string') {
    throw new Error(`tiktok_category_search 返回非对象字符串（${raw.slice(0, 80)}）：node_id 可能非法或该站无数据`);
  }
  const rows = rowsOf(raw);
  if (!rows || !rows.length) {
    throw new Error('tiktok_category_search 返回空数组：该 node_id 在本站没有类目统计（不许返回空市场记录）');
  }
  const row = (nodeId !== null && rows.find((r) => String(r.node_id) === String(nodeId))) ?? rows[0];
  const id = String(nodeId ?? row.node_id ?? '');
  if (!id) throw new Error('tiktok_category_search 响应缺少 node_id，且调用方未给 nodeId');

  const avgPrice = money(row.avg_price);
  const newProduct3mShare = pctPoints(row.new_product_monthly_sale_count_share);

  const rec = marketRecord({
    platform: 'tiktok',
    kind: 'category',
    id,
    name: name ?? row.name ?? null,
    currency: TIKTOK_CURRENCY[site] ?? null,
    locale: site,
    demand: {
      // Top-300 窗口口径，不是整类目
      monthlySalesVolume: int(row.monthly_sale_count),
      monthlySalesAmount: money(row.monthly_sale_amount),
      avgPrice,
      // 平台只给 Top-300 窗口，不给类目商品总数/上架天数/商品年龄 → 必须 null
      ...MARKET_DEMAND_OMITTED,
    },
    competition: {
      // 只有 top10 口径，没有 top3 → top3 一律 null
      ...MARKET_TOP3_OMITTED,
      top10ProductShare: pctPoints(row.top10_product_monthly_sale_count_share),
      top10SellerShare: pctPoints(row.top10_seller_monthly_sale_count_share),
      amazonOwnedShare: null, // TikTok 无 Amazon 自营概念
      chinaSellerShare: null, // 无中国卖家占比字段
      brandCount: null, // 只有 shop_count，没有品牌数
      sellerCount: int(row.shop_count), // doc: Top-300 商品来自多少个店铺
      // avg_star=0 是"类目里还没有评分"的哨兵，不是 0 分（见 knowledge/data-caliber.mjs）。
      // 2026-11-27 修：这里原先是裸 num()，无评分类目会被读成 0 分——评分直接进品级硬线，漏一个就误杀新品
      avgStar: starOf('tiktok', row.avg_star),
      avgReviewCount: int(row.avg_review_count),
      newProduct3mShare,
    },
    // TikTok 18 个工具里没有退货率/转化率/订单率来源 → 全部 null
    quality: {},
    economics: {
      priceAvg: avgPrice,
      priceMin: null, // 类目统计只给均价
      priceMax: null,
      // 利润字段不存在，不许用 "均价 - 猜的成本" 冒充平台利润
      profitAvg: null,
      profitMax: null,
      profitMin: null,
    },
    growth: {
      forecast: null, // 无预测字段
      // monthly_sale_count_mom 已是百分数（32.98 = +32.98%），负数代表下滑，属正常值
      momPct: pctPoints(row.monthly_sale_count_mom),
    },
    keywords: null,
    raw: row,
    provenance: provenance(
      'tiktok_category_search',
      {node_id: id, page: 1, site},
      {
        aggregation: 'top300_window',
        window: 300,
        shareBasis: 'percent_points',
        note: 'Top-300 窗口口径；集中度只有 top10，没有 top3',
      },
    ),
  });

  // marketRecord 的 newProduct3mShare 走 pct()，而 TikTok 给的是百分数。
  // 值 <1 时 pct() 会放大 100 倍（0.5 → 50），所以用已归一化的 pctPoints 值覆盖，
  // 保持"数据正确"优先于"只走一遍构造函数"。
  rec.competition.newProduct3mShare = newProduct3mShare;
  return rec;
}

/** 类目树：{node_id,category_name,children?} → [{nodeId,name,children}]；children 可递归。 */
export function parseCategoryTree(raw) {
  const rows = rowsOf(raw);
  if (!rows) throw new Error(`tiktok_category_tree 未返回数组（${noDataDetail(raw)}）`);
  const mapRow = (r) => ({
    nodeId: r.node_id === null || r.node_id === undefined ? null : String(r.node_id),
    name: r.category_name ?? null,
    children: Array.isArray(r.children) ? r.children.map(mapRow) : null,
    raw: r,
  });
  return rows.map(mapRow);
}

/**
 * 逐维度取最新点拼 marketRecord（等价 Shopee 的"没有市场快照工具"路线）。
 * 每个 entry 是**一次** tiktok_category_trend 的原始回包；index 必须是请求时的 trend_index。
 * 一次调用只给一个维度，抓 N 个维度 = N 次真实调用。
 */
export function fromCategoryTrendEntries({nodeId, name = null, site = 'US', entries = []} = {}) {
  assertSite(site);
  if (!nodeId) throw new Error('TikTok 类目趋势记录必须显式给 nodeId（trend 回包里没有类目 id）');

  /** trend_index → marketRecord 字段。只映射语义明确、口径一致的维度。 */
  const METRIC_FIELDS = {
    0: {section: 'demand', field: 'monthlySalesVolume', kind: 'int'},
    2: {section: 'demand', field: 'monthlySalesAmount', kind: 'money'},
    9: {section: 'demand', field: 'avgPrice', kind: 'money'},
    13: {section: 'competition', field: 'avgReviewCount', kind: 'int'},
    14: {section: 'competition', field: 'avgStar', kind: 'num'},
    15: {section: 'competition', field: 'top10ProductShare', kind: 'pctPoints'},
    17: {section: 'competition', field: 'top10SellerShare', kind: 'pctPoints'},
    23: {section: 'competition', field: 'newProduct3mShare', kind: 'pctPoints'},
    1: {section: 'growth', field: 'momPct', kind: 'pctPoints'},
  };

  const series = {};
  for (const e of entries) {
    if (!e || e.index === undefined || e.index === null) throw new Error('entries 每项必须带 trend_index');
    const index = Number(e.index);
    if (!Number.isInteger(index) || !(index in CATEGORY_TREND_INDEX)) {
      throw new Error(`非法 trend_index: ${e.index}（合法 0-33，见 CATEGORY_TREND_INDEX）`);
    }
    series[index] = parseCategoryTrendSeries(e.raw);
  }
  const latest = (index) => {
    const s = series[index];
    if (!s || !s.length) return null;
    const valid = s.filter((p) => p.value !== null);
    return valid.length ? valid[valid.length - 1].value : null;
  };

  const input = {demand: {}, competition: {}, growth: {}};
  for (const [rawIndex, spec] of Object.entries(METRIC_FIELDS)) {
    const v = latest(Number(rawIndex));
    const mapped =
      v === null
        ? null
        : spec.kind === 'int'
          ? int(v)
          : spec.kind === 'money'
            ? money(v)
            : spec.kind === 'pctPoints'
              ? pctPoints(v)
              : num(v);
    input[spec.section][spec.field] = mapped;
  }

  const priceAvg = input.demand.avgPrice ?? null;
  const verifiedDimensions = [0]; // 本轮真实抓过夹具的维度；其余维度语义按工具 schema，未逐个调用验证
  const rec = marketRecord({
    platform: 'tiktok',
    kind: 'category',
    id: String(nodeId),
    name,
    currency: TIKTOK_CURRENCY[site] ?? null,
    locale: site,
    demand: input.demand,
    competition: input.competition,
    quality: {},
    economics: {priceMin: null, priceAvg, priceMax: null, profitAvg: null, profitMax: null, profitMin: null},
    growth: {forecast: null, momPct: input.growth.momPct ?? null},
    keywords: null,
    raw: entries.map((e) => ({trend_index: e.index, data: e.raw?.data ?? e.raw})),
    provenance: provenance(
      'tiktok_category_trend',
      {node_id: String(nodeId), site, trend_index: Object.keys(series).map(Number)},
      {
        aggregation: 'latest_point_of_each_dimension',
        verifiedDimensions,
        note: '每个 trend_index 单独一次调用，取该维度最后一个非空点；类目趋势日期是整数 YYYYMMDD',
      },
    ),
  });
  // 同 fromCategorySearch：newProduct3mShare 已是百分数，覆盖 pct() 的潜在 ×100
  rec.competition.newProduct3mShare = input.competition.newProduct3mShare ?? null;
  // 旁挂原始序列：marketRecord 契约里没有序列字段，但监控/画图要用
  rec.trendSeries = series;
  return rec;
}

/**
 * tiktok_category_report（2026-12-15 接入）→ marketRecord。
 * 平台直报的 Top300 窗口统计，不含商品排名；与 tiktok_category_search 的 Top300 窗口字段口径各算各的。
 */
export function fromCategoryReport(raw, {nodeId = null, name = null, site = 'US'} = {}) {
  assertSite(site);
  return fromPlatformCategoryReport(raw, {
    platform: 'tiktok',
    tool: 'tiktok_category_report',
    window: 300,
    nodeId,
    name,
    site,
    currency: TIKTOK_CURRENCY[site] ?? null,
    args: {node_id: String(nodeId ?? ''), tiktok_site: site},
  });
}
