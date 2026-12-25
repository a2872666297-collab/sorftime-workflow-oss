// rows.mjs — 快照行的进出：写进快照的行从哪来，从快照读出来的行怎么看
//
// 职责：统一"接口响应 → 快照行"的字段映射。两套映射（replay.mjs / store.mjs 手写一套、
// platforms/<平台>/ 适配器一套标准）会在同一个响应上算出两个答案：
//   1) 手写的 TikTok 类目归一化用 schema.pct() 去读"本来就是百分数"的份额字段，原始值 0.05（=0.05%）
//      被放大成 5（=5%）。2026-11-24 的 90 行 TikTok 类目快照里，25 行的新品占比因此错了 100 倍
//      （2026-11-27 逐行对照 demo_raw.jsonl 核实：月销、月环比、周销、周环比、top10 份额、店铺数 90 行全对，
//      只有新品占比错了 25 行）。那些行是只追加的历史，不改；读的时候怎么处理见 categoryView。
//   2) 手写的 TikTok 商品归一化把 star=0（平台表示"还没有评价"）当 0 星存了下来。
// 所以这里不再自己映射任何业务字段。每个写入函数只做两件事：调平台适配器归一化，再补快照层才要的留痕
// （provenance 里的调用参数、原始文件、采集模式、抓取时间）和 marketRecord / productRecord 不带的周销等信号。
// 适配器修一次，这里自动跟着对。
//
// 读的方向同理：快照是只追加的历史，存量商品行有三种形状、类目行有两种形状，统一由 productView / categoryView
// 吃掉，上层只认一种视图。
import {num, int, pctPoints, provenance} from '../../platforms/core/schema.mjs';
import {fromCategoryReport} from '../../platforms/amazon/market.mjs';
import {fromKeywordDetail} from '../../platforms/amazon/keyword.mjs';
import {fromProductSearchItem} from '../../platforms/amazon/product.mjs';
import {fromCategorySearch, parseCategoryTree} from '../../platforms/tiktok/market.mjs';
import {fromProductItem, productSignals} from '../../platforms/tiktok/product.mjs';
// 2026-12-08：日报采集接入 Walmart / Shopee / Temu。行归一化一律走各平台适配器（和选品同一套解析），这里不自己映射业务字段
import {fromTop100} from '../../platforms/walmart/market.mjs';
import {fromProductSearchItem as fromWalmartProductItem} from '../../platforms/walmart/product.mjs';
import {fromCategoryTrend} from '../../platforms/shopee/market.mjs';
import {fromProductSearchItem as fromShopeeProductItem} from '../../platforms/shopee/product.mjs';
import {fromCategorySearch as fromTemuCategoryRow} from '../../platforms/temu/market.mjs';
import {fromProductSearchItem as fromTemuProductItem} from '../../platforms/temu/product.mjs';

/**
 * 一次调用的留痕，写入函数的第二个参数：
 *   {args, sourceFile, fetchedAt, mode}
 *     args        实际发出去的参数（父类目一次调用会落下多行子类目，所以每行都记调用参数，而不是只记自己的 id）
 *     sourceFile  原始响应另存的文件（相对仓库根）；没有就 null，不编
 *     fetchedAt   响应回来的时间；没有就 null
 *     mode        'live' 实采 / 'replay' 回放
 */

/** 把调用留痕并进适配器给的 provenance（适配器标的 aggregation/window 等口径说明原样保留） */
function withCall(rec, {args = {}, sourceFile = null, fetchedAt = null, mode = 'live'} = {}) {
  rec.provenance = {...(rec.provenance ?? provenance('unknown', args)), args, fetchedAt, sourceFile, mode};
  return rec;
}

/** category_report 响应 → Amazon 类目行。报表不返回类目名时用 name 补（来源是关键词关联表），补不到就 null */
export function fromAmazonCategoryReport(response, call = {}, {name = null} = {}) {
  const rec = fromCategoryReport(response, {platform: 'amazon'});
  rec.name ??= name ?? null;
  // 质量字段的"原始值"只留可解释的那一种：conversion_rate 实测会返回 0，schema.rate 按"未采到"转成 null，
  // 日报要能说清"不是 0%，是接口给了 0"，所以把 0 这个证据单独记下（metrics.mjs 读它），其余脏值不记。
  const d = response?.data ?? response ?? {};
  rec.extra = {
    qualityRaw: {
      returnRate: d.return_rate === 0 ? 0 : null,
      conversionRate: d.conversion_rate === 0 ? 0 : null,
      orderRate: d.order_rate === 0 ? 0 : null,
    },
  };
  return withCall(rec, call);
}

/**
 * keyword_detail 响应 → 关键词市场记录。指标口径直接用适配器的 fromKeywordDetail（与 economics 同式），
 * 这里只补快照层才要的三样：
 *   relatedMarketIds    看板按它把关键词挂到类目上（进入成本的唯一来源）
 *   relatedMarketNames  category_report 补类目名的唯一实测依据（报表自己不返回名字）
 *   dataAsOf            接口自报的数据截止日（关键词数据的"日期"以它为准，不拿抓取日冒充）
 */
export function fromAmazonKeyword(raw, call = {}) {
  const d = raw?.data ?? raw;
  if (!d?.keyword) throw new Error('keyword_detail 响应缺少 data.keyword');
  const rec = withCall(fromKeywordDetail(raw, {platform: 'amazon'}), call);
  rec.relatedMarketIds = (d.associated_with_category ?? []).map(String);
  rec.relatedMarketNames = Object.fromEntries(
    (d.associated_with_category_detail ?? [])
      .filter((row) => Array.isArray(row) && row[0] != null && row[1])
      .map((row) => [String(row[0]), String(row[1])]),
  );
  rec.dataAsOf = d.update ?? null;
  return rec;
}

/** amazon product_search 单行 → 商品行（productRecord 统一形状） */
export function fromAmazonProductRow(row, {site = 'US', ...call} = {}) {
  return withCall(fromProductSearchItem(row, {site}), call);
}

/**
 * tiktok_category_search 的单行 → 类目行。份额与月环比走适配器的 pctPoints（百分数原值），不会被放大 100 倍。
 * 父类目一次调用会返回多行子类目，所以按行归一化：适配器收的是整份响应，这里给单行套一个最小的响应外壳。
 */
export function fromTiktokCategoryRow(row, {site = 'US', ...call} = {}) {
  const rec = withCall(fromCategorySearch({data: row}, {nodeId: row?.node_id, site}), call);
  // 适配器的 marketRecord 只带月销和月环比，没有周销；而"类目增幅榜"要看周环比。
  // 和商品行的 signals 是同一个做法：只补这两个数值信号，并且过 schema 归一化（-1 之类的哨兵进不来）。
  // 这两个值本来就是件数 / 百分数，走 int / pctPoints，不走会把 0.5 放大成 50 的 pct。
  rec.signals = {
    weeklySalesVolume: int(row?.weekly_sale_count),
    weeklyMomPct: pctPoints(row?.weekly_sale_count_mom),
  };
  return rec;
}

/**
 * tiktok_product_search 的单行 → 商品行（productRecord 统一形状）。
 * signals 只留周销这几个数值信号：productRecord 没有周销字段，而回填队列按周销排；它们都过了 schema 归一化，
 * 不会把 -1 之类哨兵带进快照。
 */
export function fromTiktokProductRow(row, {site = 'US', tool = 'tiktok_product_search', ...call} = {}) {
  const rec = withCall(fromProductItem(row, {site, tool}), call);
  const {weeklySales, weeklySalesAmount, videoCount, authorCount} = productSignals(row);
  rec.signals = {weeklySales, weeklySalesAmount, videoCount, authorCount};
  return rec;
}

/** tiktok_category_tree 响应 → 要采的 node id（去重）。带 children 的节点取其子节点，不带的取它自己 */
export function tiktokChildNodes(response) {
  const picked = parseCategoryTree(response).flatMap((node) =>
    node.children !== null ? node.children : node.nodeId ? [node] : [],
  );
  return [...new Set(picked.map((node) => node.nodeId).filter(Boolean))];
}

/** walmart_category_report_by_node_id 响应 → Walmart 类目行（Top100 窗口）。类目名报表的 node_tree 自带 */
export function fromWalmartCategoryReport(response, call = {}, {categoryId = null} = {}) {
  return withCall(fromTop100(response, {nodeId: categoryId === null ? null : String(categoryId)}), call);
}

/**
 * shopee_category_trend 的几次回包 → Shopee 类目行。一个维度一次调用；回包里既没有类目 id 也没有维度名，
 * 所以每次调用的 trend_index 必须跟着回包一起给（entries）。行里只落"各维度的最新一点"。
 */
export function fromShopeeCategoryTrend(response, call = {}, {categoryId, site = 'SG', entries = []} = {}) {
  const rec = withCall(
    fromCategoryTrend({
      nodeId: String(categoryId),
      name: null,
      site,
      entries: entries.map((e) => ({index: e.index, raw: e.response})),
    }),
    call,
  );
  // 整条走势序列每天都会变、又很大：不进快照行（要序列走 platforms/shopee 另取）
  delete rec.trendSeries;
  return rec;
}

/** temu_category_search 响应 → Temu 类目行（优先取与 nodeId 匹配的那一行，回包里带类目名） */
export function fromTemuCategorySearch(response, call = {}, {categoryId = null, site = 'US'} = {}) {
  return withCall(fromTemuCategoryRow(response, {nodeId: categoryId === null ? null : String(categoryId), site}), call);
}

/** walmart_product_search_from_name 单行 → 商品行 */
export function fromWalmartProductRow(row, call = {}) {
  return withCall(fromWalmartProductItem(row), call);
}

/** shopee_category_request / shopee_product_search 单行 → 商品行 */
export function fromShopeeProductRow(row, {site = 'SG', ...call} = {}) {
  return withCall(fromShopeeProductItem(row, {site}), call);
}

/** temu_category_request / temu_product_search 单行 → 商品行 */
export function fromTemuProductRow(row, {site = 'US', ...call} = {}) {
  return withCall(fromTemuProductItem(row, {site}), call);
}

/**
 * 快照商品行 → 统一视图（读方向）。存量快照里有三种形状，在这里一次吃掉：
 *   1) TikTok 旧行（2026-11-26 及之前的每日采集）：name / store / monthly / weekly / reviews / star / liveSince / categoryId / category
 *   2) 旧回放写入的 Amazon / Walmart 行：title / monthlySales / monthlyAmount / seller / reviewCount / onlineDate / categoryName
 *   3) 之后实采写入的标准行（适配器的 productRecord）：title / salesMonthly / salesMonthlyAmount / buyboxSeller / taxonomy，
 *      TikTok 另带 signals.weeklySales
 * 缺的就是 null：旧行里 star=0 是平台"还没有评价"的哨兵（platforms/tiktok/product.mjs 实测口径），不是 0 星。
 */
export function productView(row) {
  if (!row || row.id === null || row.id === undefined) return null;
  const legacy = !('title' in row);
  const taxonomy = row.taxonomy ?? null;
  return {
    platform: row.platform ?? 'tiktok',
    id: String(row.id),
    title: String(row.title ?? row.name ?? ''),
    brand: row.brand ?? null,
    seller: row.buyboxSeller ?? row.seller ?? row.store ?? null,
    price: num(row.price),
    monthlySales: num(row.salesMonthly ?? row.monthlySales ?? row.monthly),
    monthlyAmount: num(row.salesMonthlyAmount ?? row.monthlyAmount),
    weeklySales: num(row.signals?.weeklySales ?? row.weeklySales ?? row.weekly),
    star: legacy && row.star === 0 ? null : num(row.star),
    reviewCount: num(row.reviewCount ?? row.reviews),
    onlineDate: (row.onlineDate ?? row.liveSince) || null,
    categoryId: taxonomy
      ? (taxonomy.subCategory?.nodeId ?? taxonomy.category?.nodeId ?? null)
      : (row.categoryId ?? null),
    categoryName: taxonomy
      ? (taxonomy.subCategory?.name ?? taxonomy.category?.name ?? null)
      : (row.categoryName ?? row.category ?? null),
    provenance: row.provenance ?? null,
  };
}

/**
 * 快照类目行 → 统一视图（读方向）。存量 TikTok 类目行有两种形状，在这里一次吃掉：
 *   1) 2026-11-24 手写归一化的老行：top10 份额 / 店铺数 / 周销放在 extra，月环比在 growth.momPct
 *   2) 之后实采写入的适配器行：top10 份额 / 店铺数在 competition，月环比在 growth.momPct，周销挂在 signals
 * 不读新品占比：老行里 90 行有 25 行被放大了 100 倍，分不清是哪 25 行，所以这个字段整列不进日报。
 */
export function categoryView(row) {
  if (!row || row.id === null || row.id === undefined) return null;
  const demand = row.demand ?? {};
  const competition = row.competition ?? {};
  const extra = row.extra ?? {};
  const signals = row.signals ?? {};
  return {
    platform: row.platform,
    id: String(row.id),
    name: row.name ?? null,
    currency: row.currency ?? null,
    monthlySalesVolume: num(demand.monthlySalesVolume),
    monthlySalesAmount: num(demand.monthlySalesAmount),
    avgPrice: num(demand.avgPrice),
    monthlyMomPct: num(row.growth?.momPct),
    weeklySalesVolume: num(signals.weeklySalesVolume ?? extra.weeklySaleCount),
    weeklyMomPct: num(signals.weeklyMomPct ?? extra.weeklySaleCountMomPct),
    top3ProductShare: num(competition.top3ProductShare),
    top3BrandShare: num(competition.top3BrandShare),
    top3SellerShare: num(competition.top3SellerShare),
    top10ProductShare: num(competition.top10ProductShare ?? extra.top10ProductShare),
    top10SellerShare: num(competition.top10SellerShare ?? extra.top10SellerShare),
    amazonOwnedShare: num(competition.amazonOwnedShare),
    shopCount: num(competition.sellerCount ?? extra.shopCount),
    avgStar: num(competition.avgStar),
    provenance: row.provenance ?? null,
  };
}
