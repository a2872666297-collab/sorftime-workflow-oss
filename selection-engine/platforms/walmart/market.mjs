// walmart/market.mjs — Walmart 类目市场 → marketRecord
//
// 实测事实（2026-11-24 真实调用，夹具见 fixtures/）：
// 1. `walmart_category_search_from_name` 只返回 {node_id, category_name}（doc 也只描述这两个字段），
//    没有任何销量/集中度/价格统计 —— 所以它只能当"种子发现"，不能当市场数据源。
// 2. `walmart_category_report_by_node_id` 名为 report，实际返回的是**类目 Top100 商品数组**
//    （data.length=100，每行字段与 product_search 同构），不是 amazon category_report 那种统计对象。
//    因此本平台的市场指标全部是"Top100 窗口聚合派生"，不是平台直供的类目统计。
//    这与 amazon 的口径可以对齐（amazon 的 top3_*_share 本身就是 Top100 口径），
//    但**不能**把聚合值说成"整个类目"——provenance 里标了 aggregation。
// 3. 哨兵：非法 node_id 返回字符串 "no relevant data"；合法类目 100 行里实测没有 -1 污染。
import {marketRecord, num, int, pct, money, provenance} from '../core/schema.mjs';
import {fromPlatformCategoryReport} from '../core/category-report.mjs';
import {starOf} from '../../knowledge/data-caliber.mjs';

const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const mean = (xs) => (xs.length ? sum(xs) / xs.length : null);
const share = (part, whole) => (whole > 0 ? Math.round((part / whole) * 10000) / 100 : null);
/** 派生均值统一保留 2 位，避免浮点噪声（4.445744… → 4.45） */
const round2 = (x) => (x === null ? null : Math.round(x * 100) / 100);

/** 字符串金额/数值统一交给 schema（"$106,563.6" → 106563.6；-1 → null） */
const moneyOf = (v) => money(v);
const intOf = (v) => int(v);

/**
 * node_tree 实测是**扁平的 [name, node_id, date, rank] 四元组重复**（同一类目每天一条，7 天 28 项）。
 * 也有商品返回空数组（product_search 第 1 行就是 []）——此时 taxonomy 必须是 null，不能造。
 * @returns {{levels: {name:string,nodeId:string,rank:number|null}[], category: object|null, subCategory: object|null}}
 */
export function parseNodeTree(nodeTree) {
  if (!Array.isArray(nodeTree) || nodeTree.length < 4) return {levels: [], category: null, subCategory: null};
  const levels = [];
  const seen = new Set();
  for (let i = 0; i + 3 < nodeTree.length; i += 4) {
    const name = nodeTree[i];
    const nodeId = nodeTree[i + 1];
    if (name == null || nodeId == null) continue;
    const key = `${name}|${nodeId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    levels.push({name: String(name), nodeId: String(nodeId), rank: num(nodeTree[i + 3])});
  }
  if (!levels.length) return {levels: [], category: null, subCategory: null};
  return {levels, category: levels[levels.length - 1], subCategory: levels[0]};
}

/** 种子发现：只返回 node_id + category_name，禁止在这层假装有市场规模 */
export function parseCategorySearch(raw) {
  const rows = Array.isArray(raw) ? raw : raw?.data;
  if (!Array.isArray(rows)) throw new Error('walmart_category_search_from_name 的 data 不是数组');
  return rows.map((r) => ({nodeId: String(r.node_id), name: r.category_name ?? null}));
}

/**
 * Top100 商品数组 → marketRecord。
 * 每行只取实测存在的字段；缺的保持 null（例如无 return_rate / conversion_rate，
 * walmart 全平台没有任何退货率/转化率工具）。
 */
export function fromTop100(raw, {platform = 'walmart', nodeId = null, name = null, currency = 'USD'} = {}) {
  const rows = Array.isArray(raw) ? raw : raw?.data;
  if (typeof raw === 'string')
    throw new Error(`walmart_category_report_by_node_id 返回非数组字符串（${raw.slice(0, 40)}）：node_id 可能非法`);
  if (typeof rows === 'string')
    throw new Error(`walmart_category_report_by_node_id 的 data 返回非数组（${rows.slice(0, 40)}）：node_id 可能非法`);
  if (!Array.isArray(rows)) throw new Error('walmart_category_report_by_node_id 的 data 不是数组');
  if (!rows.length)
    throw new Error('walmart_category_report_by_node_id 返回空数组：非法 node_id 实测返回 "no relevant data"');

  const tree = parseNodeTree(rows[0]?.node_tree);
  const id = String(nodeId ?? tree.subCategory?.nodeId ?? '');
  if (!id) throw new Error('无法确定类目 id：node_id 参数与 node_tree 都缺失');

  const items = rows.map((r) => ({
    volume: intOf(r.listing_sales_volume_of_month),
    amount: moneyOf(r.listing_sales_of_month),
    price: moneyOf(r.price),
    brand: r.brand ? String(r.brand) : null,
    seller: r.seller ? String(r.seller) : null,
    // ratings=0 是"还没有评分"的哨兵（见 knowledge/data-caliber.mjs），不是 0 分
    star: starOf('walmart', r.ratings),
    reviews: intOf(r.reviews_count),
  }));

  const withVol = items.filter((i) => i.volume !== null);
  const totalVolume = withVol.length ? sum(withVol.map((i) => i.volume)) : null;
  const amounts = items.map((i) => i.amount).filter((v) => v !== null);
  const prices = items.map((i) => i.price).filter((v) => v !== null);
  const stars = items.map((i) => i.star).filter((v) => v !== null && v > 0); // ratings=0 表示无评分，不是 0 星
  const reviews = items.map((i) => i.reviews).filter((v) => v !== null);

  const byBrand = new Map();
  const bySeller = new Map();
  for (const i of withVol) {
    if (i.brand) byBrand.set(i.brand, (byBrand.get(i.brand) ?? 0) + i.volume);
    if (i.seller) bySeller.set(i.seller, (bySeller.get(i.seller) ?? 0) + i.volume);
  }
  const topSum = (m) => sum([...m.values()].sort((a, b) => b - a).slice(0, 3));
  const top3ProductVolume = sum(
    withVol
      .map((i) => i.volume)
      .sort((a, b) => b - a)
      .slice(0, 3),
  );

  const priceAvg = prices.length ? money(mean(prices)) : null;
  return marketRecord({
    platform,
    kind: 'category',
    id,
    name: name ?? tree.subCategory?.name ?? null,
    currency,
    locale: 'US',
    demand: {
      monthlySalesVolume: totalVolume,
      monthlySalesAmount: amounts.length ? money(sum(amounts)) : null,
      avgPrice: priceAvg,
      // 平台不给类目商品总数 / 上架天数，只有 Top100 窗口 → 一律 null
      productCount: null,
      availableProductCount: null,
      avgListingDays: null,
      productAgeAvgDays: null,
    },
    competition: {
      top3ProductShare: totalVolume ? share(top3ProductVolume, totalVolume) : null,
      top3BrandShare: totalVolume ? share(topSum(byBrand), totalVolume) : null,
      top3SellerShare: totalVolume ? share(topSum(bySeller), totalVolume) : null,
      amazonOwnedShare: null, // walmart 无 amazon 自营概念
      chinaSellerShare: null,
      brandCount: byBrand.size || null,
      sellerCount: bySeller.size || null,
      avgStar: round2(mean(stars)),
      avgReviewCount: mean(reviews) === null ? null : int(mean(reviews)),
      newProduct3mShare: null,
    },
    // walmart 19 个工具里没有任何退货率/转化率/订单率来源
    quality: {},
    economics: {
      priceMin: prices.length ? money(Math.min(...prices)) : null,
      priceAvg,
      priceMax: prices.length ? money(Math.max(...prices)) : null,
      // 利润分布是 amazon category_report 专属字段，walmart 不提供，不许自己编
      profitAvg: null,
      profitMax: null,
      profitMin: null,
    },
    growth: {forecast: null, momPct: null},
    keywords: null,
    raw: rows,
    provenance: provenance(
      'walmart_category_report_by_node_id',
      {node_id: id},
      {aggregation: 'top100_window', window: rows.length},
    ),
  });
}

/** 便捷：不给 node_id 时从 Top100 的 node_tree 反推 */
export function inferNodeId(rows) {
  return parseNodeTree(Array.isArray(rows) ? rows[0]?.node_tree : null).subCategory?.nodeId ?? null;
}

/**
 * walmart_category_report（2026-12-15 接入）→ marketRecord。
 * 平台直报的 Top100 统计（商品数、销量规模、集中度、自营占比、价格带、平均 WFS 费），不含商品排名；
 * 与 walmart_category_report_by_node_id（返回 Top100 商品数组）是两件事。
 */
export function fromCategoryReport(raw, {nodeId = null, name = null} = {}) {
  return fromPlatformCategoryReport(raw, {
    platform: 'walmart',
    tool: 'walmart_category_report',
    window: 100,
    nodeId,
    name,
    site: 'US',
    currency: 'USD',
    args: {node_id: String(nodeId ?? '')},
  });
}

/** 集中度分档：Top100 窗口下前三占比越高越难进（供 scoring 用；null 不参与） */
export function concentrationBand(top3ProductShare) {
  const v = pct(top3ProductShare);
  if (v === null) return null;
  if (v >= 60) return 'very-high';
  if (v >= 40) return 'high';
  if (v >= 25) return 'medium';
  return 'low';
}
