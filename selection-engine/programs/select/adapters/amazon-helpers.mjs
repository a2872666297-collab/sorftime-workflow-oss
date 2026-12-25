// adapters/amazon-helpers.mjs — 亚马逊适配器的常量与纯解析函数
import {int, money} from '../../../platforms/core/schema.mjs';
import {starOf} from '../../../knowledge/data-caliber.mjs';
import {positive} from './common.mjs';

/** 报告原样带出的一句话：名次是怎么来的、能不能证实 */
export const ORDER_NOTE =
  '名次 = 在该 search_name 词榜内的名次，榜内按隐赚指数降序（Sorftime 产品方 2026-11-25 确认）。' +
  '同一批品换一个词就换一张榜，词必须和界面用词一致（实测：women\'s sweaters 能命中，"women sweaters" 少个 \'s 就不含同一个品）。' +
  '返回字段不含指数分数，名次没法用返回数据自查；跨词比名次只用于排序展示，不同词的榜不是同一把尺子。' +
  '注意：不带 search_name 调到的是另一个池子（2026-11-25 实测：上架中位 61.8 个月、一年内新品 0/20），不能当隐赚榜用。';

export const RANK_NOTE = '隐赚指数是同品类相对值：品只在同一细分类目内比较，跨类目不比名次。';

export const SOURCE_NOTE =
  '隐赚榜按定义就是"评论少 + 未进 Top100 + 综合销量/增长/广告花费"的池子，本身就是能做的基本条件；月销榜只是可选的交叉验证。';

/** 榜单每页条数（隐赚榜与月销榜实测都是 20） */
export const PAGE_SIZE = 20;

/**
 * 8 大日常轻小件安全行业顶级节点（全部取自 US 站 category_tree 实测 node_id slug；
 * 注意 category_search_from_top_node 必须传 slug，传数字 ID 会被服务端忽略并退回全站大盘）。
 * 故意避开电子/带电/服装鞋包/食品杂货/美妆个护/医疗保健/婴童玩具/强适配汽配/大型家电。
 *
 * tier = 扫描优先级（2026-12-03，按实测各行业第一页的成色定的，属于我们自己的口径，不是平台规则）：
 *   1 = 第一页多半是收纳/办公桌面/宠物日用/手工收纳这类正经轻小日用品；
 *   2 = 厨卫（大半是入口餐具，靠黑名单滤）与五金挂架（评论偏高）；
 *   3 = 第一页几乎全是灯具/节日装饰/服装（园艺庭院、运动户外），排最后，缓存里有就顺手扫，没有不专门花调用。
 */
export const SAFE_AMAZON_TOP_NODES = Object.freeze([
  Object.freeze({slug: 'home-garden', domain: 'homeOrg', label: '家居收纳', tier: 1}),
  Object.freeze({slug: 'office-products', domain: 'office', label: '办公桌面', tier: 1}),
  Object.freeze({slug: 'pet-supplies', domain: 'pet', label: '宠物日用', tier: 1}),
  Object.freeze({slug: 'arts-crafts', domain: 'crafts', label: '手工文创', tier: 1}),
  Object.freeze({slug: 'kitchen', domain: 'kitchenBath', label: '厨卫收纳', tier: 2}),
  Object.freeze({slug: 'hi', domain: 'toolsTravel', label: '五金挂架整理', tier: 2}),
  Object.freeze({slug: 'lawn-garden', domain: 'garden', label: '园艺庭院', tier: 3}),
  Object.freeze({slug: 'sporting-goods', domain: 'fitness', label: '运动户外', tier: 3}),
]);

/**
 * product_detail → 单品事实（跨平台统一的字段名）。2026-11-26 实测字段（B0H3P5XYD1）：
 *   is_fba / fba_fee / ship_cost / platform_fee / profit / profit_rate / weight_g / package_size_cm /
 *   seller_country / seller_name / seller_count / variation_count
 * 口径：fba_fee=0 且 is_fba=false 表示不走 FBA，不是免配送费；profit_rate 是平台按默认成本估的，只作参考。
 */
export function fromProductDetail(raw) {
  const d = raw?.data ?? raw ?? {};
  // 实测既可能是 ["30 x 20 x 12"] 这种单串数组，也可能是 [30, 20, 12]：拼成一个串再拆，不能只取第一个数
  const sizeRaw = Array.isArray(d.package_size_cm) ? d.package_size_cm.join(' ') : d.package_size_cm;
  const dims = String(sizeRaw ?? '')
    .split(/[^0-9.]+/)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
  return {
    id: d.asin ?? null,
    platformFulfilled: typeof d.is_fba === 'boolean' ? d.is_fba : null,
    // 2026-12-03：fba_fee 只有 -1/0（没给）时不能一律当"没采到"。自发货（is_fba=false）的 ship_cost
    // 就是卖家自己出的那笔运费，按售价一除就是履约费占比——不认它，洗衣篮那种 44% 的品会被放成"可做"。
    fulfillmentFee: positive(d.fba_fee) ?? (d.is_fba === false ? positive(d.ship_cost) : null),
    weightKg: positive(d.weight_g) !== null ? Math.round(d.weight_g) / 1000 : null,
    dimsCm: dims.length === 3 ? dims : null,
    sellerCountry: d.seller_country ?? null,
    sellerName: d.seller_name ?? null,
    // 以下只作参考，不进判定
    shipCost: positive(d.ship_cost),
    platformFee: positive(d.platform_fee),
    profitRate: typeof d.profit_rate === 'number' && Number.isFinite(d.profit_rate) ? d.profit_rate : null,
    sellerCount: typeof d.seller_count === 'number' ? d.seller_count : null,
    variationCount: typeof d.variation_count === 'number' ? d.variation_count : null,
    imageUrl: Array.isArray(d.main_image)
      ? (d.main_image[0] ?? null)
      : typeof d.main_image === 'string'
        ? d.main_image
        : null,
  };
}

/** product_detail → 商品记录（深挖用：标题、售价、上架日、卖家、链接） */
export function productFromDetail(raw) {
  const d = raw?.data ?? raw ?? {};
  return {
    platform: 'amazon',
    id: d.asin ?? null,
    // product_detail 本来就有 parent_asin；以前没搬，深挖里的变体归因检查拿不到父体 ID。
    parentId: d.parent_asin ?? null,
    title: d.title ?? null,
    brand: d.brand ?? null,
    price: money(d.price),
    currency: 'USD',
    onlineDate: d.online_date ?? null,
    buyboxSeller: d.seller_name ?? null,
    // 2026-12-02 补：product_detail 其实回 star_rating / review_count / monthly_sales_volume /
    // monthly_sales_amount / a_plus / has_video / variation_count / badges / days_on_shelf，
    // 以前这个映射一个都没搬 → "给一个 ASIN 做环节诊断"时评分、评论、月销全显示"没采到"，
    // 明明接口给了。这类"接口给了但映射没搬"是最容易白跑的一类缺口。
    star: starOf('amazon', d.star_rating),
    reviewCount: int(d.review_count),
    salesMonthly: int(d.monthly_sales_volume),
    salesMonthlyAmount: money(d.monthly_sales_amount),
    hasAPlus: typeof d.a_plus === 'boolean' ? d.a_plus : null,
    hasVideo: typeof d.has_video === 'boolean' ? d.has_video : null,
    variationCount: int(d.variation_count),
    ageMonths: int(d.days_on_shelf) !== null ? Math.round((int(d.days_on_shelf) / 30) * 10) / 10 : null,
    badges: Array.isArray(d.badges) ? d.badges : null,
    sellerName: d.seller_name ?? null,
    sellerCountry: d.seller_country ?? null,
    category: d.category ?? null,
    // product_detail 的 category 实测是 [大类名, 英文别名] 这样的数组，sub_category 才是细分类（定价/竞争要看细分类）
    subCategory: d.sub_category ?? null,
    url: d.asin ? `https://www.amazon.com/dp/${d.asin}` : null,
    raw: d,
  };
}

/** product_trend 的扁平数组 ["202608", 374, "202609", 255, …] → [{period:"2026-08", sales}]；哨兵值不参与 */
export function trendPoints(trend) {
  const data = Array.isArray(trend?.data) ? trend.data : Array.isArray(trend) ? trend : [];
  const points = [];
  for (let i = 0; i + 1 < data.length; i += 2) {
    const raw = String(data[i] ?? '');
    const period = /^\d{6}$/.test(raw) ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}` : raw.slice(0, 7);
    const sales = Number(data[i + 1]);
    if (/^\d{4}-\d{2}$/.test(period) && Number.isFinite(sales) && sales >= 0) points.push({period, sales});
  }
  return points;
}

/**
 * 对手侧四个信号 → 只留判断需要的字段，原文照旧落盘。
 * 2026-11-26 实测：黑色大理石杯垫在投 52 个词、自然排名 18–43 摆动、卖家是泉州小卖（10 个 SKU、0 反馈）——
 * 这些决定了"怎么打"，之前深挖只算自己的毛利，看不到对手怎么打。
 * 2026-12-07 修：product_sp_ad_structure 的回包有两种形态（嵌套 campaigns[].ad_groups[].keywords[] 和扁平行），
 * 老解析只认扁平，嵌套的回包被读成"0 个关键词"——297 次调用里 177 次是嵌套的，等于一直没读到。
 * 现在三种输入都认：原始回包 / 扁平或嵌套的行数组 / fetchAdStructure 已汇总的对象。
 */
export function summarizeAdsWith(raw, normalizeAdRows) {
  if (raw && !Array.isArray(raw) && Array.isArray(raw.campaigns)) {
    const keywords = new Set((raw.campaigns ?? []).flatMap((c) => (c.adGroups ?? []).flatMap((g) => g.keywords ?? [])));
    return {
      records: raw.keywordCount ?? keywords.size,
      keywordCount: keywords.size || (raw.keywordCount ?? 0),
      campaignCount: raw.campaignCount ?? raw.campaigns.length,
      adGroupCount: raw.adGroupCount ?? null,
      sample: [...keywords].slice(0, 8),
    };
  }
  // 只有汇总数、没有明细的（别处已经聚合过）：原样透传，不重读成 0
  if (raw && !Array.isArray(raw) && typeof raw.keywordCount === 'number' && raw.data == null) {
    return {
      records: raw.records ?? raw.keywordCount,
      keywordCount: raw.keywordCount,
      campaignCount: raw.campaignCount ?? 0,
      sample: raw.sample ?? [],
    };
  }
  const rows = normalizeAdRows(raw?.data ?? raw);
  const keywords = new Set(rows.map((x) => x?.keyword).filter(Boolean));
  const campaigns = new Set(rows.map((x) => x?.campaign_id).filter(Boolean));
  return {
    records: rows.length,
    keywordCount: keywords.size,
    campaignCount: campaigns.size,
    sample: [...keywords].slice(0, 8),
  };
}

export function summarizeTraffic(raw) {
  const list = Array.isArray(raw?.data) ? raw.data : [];
  const rows = list
    .map((x) => ({
      keyword: x?.keyword ?? null,
      volume: typeof x?.monthly_search_volume === 'number' ? x.monthly_search_volume : null,
      bid: Number(x?.recommended_bid) || null,
      organic: x?.latest_organic_position || null,
      exposure: x?.exposure_position ?? null,
    }))
    .filter((x) => x.keyword);
  rows.sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0));
  return {count: rows.length, top: rows.slice(0, 8)};
}

export function summarizeRank(raw) {
  const list = Array.isArray(raw?.data) ? raw.data : [];
  const pos = list
    .map((x) => {
      const m = /Pos\s+(\d+)/i.exec(String(x?.position ?? ''));
      return m ? Number(m[1]) : null;
    })
    .filter((v) => Number.isFinite(v));
  if (!pos.length) return {points: 0, min: null, max: null, latest: null, swing: null};
  return {
    points: pos.length,
    min: Math.min(...pos),
    max: Math.max(...pos),
    latest: pos[0],
    swing: Math.max(...pos) - Math.min(...pos),
  };
}

export function summarizeSeller(raw) {
  const d = raw?.data ?? raw ?? {};
  return {
    name: d.seller_name ?? null,
    nationality: d.seller_nationality ?? null,
    productCount: typeof d.total_product_count === 'number' ? d.total_product_count : null,
    feedback: typeof d.feedback_count === 'number' ? d.feedback_count : null,
  };
}

/** 类目关键词行 → 跨平台键名（searchVolume / cpc / purchaseCvr）；原始字段留着 */
export function normalizeKeywordRows(rows) {
  return (rows ?? []).map((r) => {
    const purchaseCvr =
      r.clickVolume90d > 0 && r.purchaseVolume90d !== null && r.purchaseVolume90d !== undefined
        ? (r.purchaseVolume90d / r.clickVolume90d) * 100
        : null;
    return {
      ...r,
      searchVolume: r.searchVolume30d ?? null,
      cpc: r.cpcExactBid ?? null,
      purchaseCvr: purchaseCvr !== null && Number.isFinite(purchaseCvr) ? purchaseCvr : null,
    };
  });
}
