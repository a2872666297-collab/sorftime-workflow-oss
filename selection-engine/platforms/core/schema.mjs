// schema.mjs — 全平台统一数据契约
//
// 设计原则（来自真实调用验证，不是设想）：
// 1. Sorftime 用 -1 表示"无数据"，用 "" 表示缺失，用 "17.16%" 这类字符串表示百分比。
//    直接参与计算会静默污染结果，所以所有入口先过归一化函数。
// 2. rate 字段（return_rate / conversion_rate / order_rate）里的 0 不能当真：
//    node 3744031 月销 50 万却返回 conversion_rate=0.0，说明 0 是"没采到"而非"没人买"。
//    这类字段 0 一律转 null，raw 原值另存，永不参与除法。
// 3. 每条记录必须带 provenance（哪个工具、什么参数、何时拉的、原始文件在哪），
//    否则事后无法区分"平台给的"和"我们算的"。
// 4. 派生字段一律带 source 标记：mcp=平台实测 / config=我们配的假设 / derived=本地计算。
//    利润模型里假设和实测必须能分开，否则结论不可审计。
// 5. 评分字段的 0 是"还没人评"，不是 0 星（见 knowledge/data-caliber.mjs）：契约层再归一次，
//    adapter 忘了也不会让 0 分漏进品级判定。

import {starOf} from '../../knowledge/data-caliber.mjs';

/** 平台标识 */
export const PLATFORMS = ['amazon', 'walmart', 'shopee', 'temu', 'tiktok', 'ali1688', 'mercado', 'social'];
/** 每个平台适配器声明的能力，pipeline 据此决定能跑哪些阶段 */
export const CAPABILITIES = [
  'market', // 类目/市场级供需与集中度
  'product', // 商品级列表与详情
  'trend', // 时间序列（历史趋势，通常月粒度）
  'keyword', // 关键词量/CPC/转化（利润侧必需）
  'ads', // 竞品广告结构
  'supply', // 供应链成本（1688）
  'content', // listing 内容/评论/卖点
  'ip', // 专利/TRO
  'social', // 社媒需求与讨论
  // —— 2026-11 新增：把"工具真能做但之前没进流程"的部分补成阶段 ——
  'keywordDiscovery', // 关键词扩展/榜单/ABA 反查（找词，不是算广告成本）
  'seller', // 卖家与竞品尽调（卖家画像、竞品流量词、排名趋势）
  'voice', // 买家声音（Customers Say / 评论结构化）
  'pricing', // 价格带与低价商城（价格分层、低价竞争压力）
  'history', // 历史回溯（历史商品/关键词快照）
  'serp', // 实时搜索结果页快照（CLI 独有）
  'salesHistory', // 每日一条记录的周销/月销序列（CLI 的 AsinSalesVolume，官方披露口径，非当月销量）
];
// 哨兵值：这些值出现时必须归一成 null，绝不能当真实数字参与计算。
// -1 是最常见的（"无数据"）；-9999 是 2026-11 在 keyword_search_from_name 的
// conversion_rate 上实测到的第二类哨兵——只挡 -1 会让 -9999 静默流进利润模型。
export const NULLISH = new Set([
  null,
  undefined,
  '',
  -1,
  '-1',
  -9999,
  '-9999',
  -999,
  '-999',
  'null',
  'N/A',
  'n/a',
  '--',
]);
/** 数值：-1/空串/无意义值 → null */
export function num(v) {
  if (NULLISH.has(v)) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const n = Number(String(v).replace(/[,，\s$]/g, ''));
  return Number.isFinite(n) ? n : null;
}
/** 整数（件数/条数），不可为负 */
export function int(v) {
  const n = num(v);
  return n === null ? null : Math.max(0, Math.round(n));
}
/**
 * 百分比 → 百分数（"17.16%" → 17.16；17.16 → 17.16；0.1716 → 17.16）
 * 用于 top3 shares、return_rate 等本来就是百分数的字段。
 *
 * ⚠️ 2026-12-03 修：裸数字 0<x<1 **不再** ×100。同一类目跨两个接口对账后确认，
 * Sorftime 的份额与退货率字段本来就以"百分数"给出，0.75 就是 0.75%：
 *   类目报表 return_rate=0.75  ↔ 同类目类目搜索 peak 同口径的退货率 0.73%
 *   类目报表 amazon_owned_sales_volume_share=0.71 ↔ 类目搜索 "0.73%"
 * 旧逻辑把 0.75 放大成 75，等于把"自营不到 1%"的最干净蓝海类目当成"自营占七成"杀掉，
 * 把退货率 0.27% 的类目当成 27% 否决。带 % 的字符串照旧按字面取；带小数的裸数字
 * 按百分数原值处理。只有调用方**明确知道**源头给的是比例（0–1 小数）时才用 ratioOf()。
 */
export function pct(v) {
  if (typeof v === 'string') {
    const s = v.trim();
    if (s.endsWith('%')) {
      const n = num(s.slice(0, -1));
      return n === null ? null : n;
    }
  }
  return num(v);
}
/**
 * 已知源头给的是 0–1 比例时，才用它换算成百分数。目前仓库内没有这样的字段，
 * 留着是为了以后遇到时有一个**显式**的出口，而不是重新把猜测塞回 pct()。
 */
export function ratioOf(v) {
  const n = num(v);
  return n === null ? null : n * 100;
}
/**
 * 比率类字段（return_rate / conversion_rate / order_rate）：0 视为"未采到"。
 * 与 pct 的区别只在这一点，原因是实测发现 0 与"平台没数"不可区分。
 */
export function rate(v) {
  const n = pct(v);
  if (n === null || n === 0) return null;
  return n;
}
/** 订单/销量口径比率，允许 0（真有可能为 0） */
export function ratio(v) {
  return pct(v);
}
/**
 * 已经是"百分数点"的值直通，不做 ×100 换算。
 * 用于实测本来就以百分数给出小数的平台：Temu 的 monthly_sale_count_share_ratio=0.43
 * 表示 0.43%，若按比例放大成 43，差 100 倍。
 * 2026-12-03 起 pct() 对裸数字也不再 ×100，两者对裸数字等价；
 * 保留 pctPoints 是为了在调用点写明"这里确定是百分数点"，读代码时不用回头查 pct() 的语义。
 */
export function pctPoints(v) {
  return num(v);
}
/** 金额（本地货币） */
export function money(v) {
  const n = num(v);
  return n === null ? null : Math.round(n * 100) / 100;
}
/** 币种 → 报告里的符号。只管展示：算账一律用币种代码，别拿符号做判断 */
export const CURRENCY_SYMBOL = Object.freeze({
  USD: '$',
  SGD: 'S$',
  MYR: 'RM',
  THB: '฿',
  VND: '₫',
  IDR: 'Rp',
  TWD: 'NT$',
  PHP: '₱',
  BRL: 'R$',
  GBP: '£',
  JPY: '¥',
  EUR: '€',
});
/** 取数组首元素，容错各种嵌套 */
export function first(v) {
  return Array.isArray(v) ? v[0] : v;
}
/**
 * Amazon 的 category 字段是 [name, node_id]，sub_category 是 [[name,node,rank,date]]。
 * 统一成 {name, nodeId, rank}。
 */
export function amazonTaxonomy(raw) {
  const cat = Array.isArray(raw?.category) ? {name: first(raw.category), nodeId: num(raw.category[1])} : null;
  const subRaw = Array.isArray(raw?.sub_category) ? raw.sub_category[0] : null;
  const sub = Array.isArray(subRaw)
    ? {name: subRaw[0] ?? null, nodeId: num(subRaw[1]), rank: num(subRaw[2])}
    : Array.isArray(subRaw?.[0])
      ? {name: subRaw[0][0] ?? null, nodeId: num(subRaw[0][1]), rank: num(subRaw[0][2])}
      : null;
  return {category: cat, subCategory: sub};
}
/** provenance：任何一条记录都必须能回答"这数从哪来" */
export function provenance(tool, args, extra = {}) {
  return {
    tool,
    args,
    fetchedAt: new Date().toISOString(),
    source: 'mcp',
    // 原始响应落在哪个夹具文件；没有落盘时为 null（不许留空字符串糊弄）
    rawFile: extra.rawFile ?? null,
    // 聚合口径：walmart 的类目值是 Top100 窗口聚合、shopee 是单维趋势的最新点。
    // 不标出来的话，下游会把 Top100 销售额误读成整个类目总额。
    aggregation: extra.aggregation ?? null,
    window: extra.window ?? null,
    ...extra,
  };
}
/**
 * 市场记录（类目级）。字段全部允许 null——缺数据要显式缺，不能填 0 冒充。
 */
export function marketRecord(input) {
  const r = {
    platform: input.platform,
    kind: input.kind ?? 'category',
    id: String(input.id ?? ''),
    name: input.name ?? null,
    currency: input.currency ?? null,
    locale: input.locale ?? null,

    demand: {
      monthlySalesVolume: int(input.demand?.monthlySalesVolume),
      monthlySalesAmount: money(input.demand?.monthlySalesAmount),
      avgPrice: money(input.demand?.avgPrice),
      productCount: int(input.demand?.productCount),
      availableProductCount: int(input.demand?.availableProductCount),
      avgListingDays: int(input.demand?.avgListingDays),
      productAgeAvgDays: int(input.demand?.productAgeAvgDays),
    },

    competition: {
      top3ProductShare: pct(input.competition?.top3ProductShare),
      top3BrandShare: pct(input.competition?.top3BrandShare),
      top3SellerShare: pct(input.competition?.top3SellerShare),
      // Temu 只给 top10 集中度，没有 top3；用 pctPoints 因为其 _ratio 已是百分数
      top10ProductShare: pctPoints(input.competition?.top10ProductShare),
      top10SellerShare: pctPoints(input.competition?.top10SellerShare),
      amazonOwnedShare: pct(input.competition?.amazonOwnedShare),
      chinaSellerShare: pct(input.competition?.chinaSellerShare),
      brandCount: int(input.competition?.brandCount),
      sellerCount: int(input.competition?.sellerCount),
      // 兜底再归一次：没有哪个市场会真的给 0 星，0 一定是"还没人评"。
      // adapter 层已经归一过（见 knowledge/data-caliber.mjs），这里是防新 adapter 忘了
      avgStar: starOf(null, input.competition?.avgStar),
      avgReviewCount: int(input.competition?.avgReviewCount),
      newProduct3mShare: pct(input.competition?.newProduct3mShare),
      // 评论 ≥501 条的 listing 吃掉多少销量份额：越高说明口碑壁垒越厚，新品越难挤进去
      reviewHeavyShare: pct(input.competition?.reviewHeavyShare),
      // 2026-11-27 新增：反过来看"新人还能分到多少"。评论 ≤cap 的品占类目月销的百分比。
      // 这个数才是"我这种新面孔进得去吗"，reviewHeavyShare 只说了"谁在吃肉"。
      reviewHeadroomPct: pct(input.competition?.reviewHeadroomPct),
      reviewHeadroomTier: input.competition?.reviewHeadroomTier ?? null,
      reviewHeadroomNote: input.competition?.reviewHeadroomNote ?? null,
      // 集中度分布自检用（分层销量份额之和应≈100），不参与打分
      starShareTotal: pct(input.competition?.starShareTotal),
    },

    // 质量/风险：0 一律视为未采到
    quality: {
      returnRate: rate(input.quality?.returnRate),
      conversionRate: rate(input.quality?.conversionRate),
      orderRate: rate(input.quality?.orderRate),
    },

    // 利润锚点：Sorftime 直接给每 listing 利润分布，不要自己编 FBA 费
    economics: {
      priceMin: money(input.economics?.priceMin),
      priceAvg: money(input.economics?.priceAvg),
      priceMax: money(input.economics?.priceMax),
      profitAvg: money(input.economics?.profitAvg),
      profitMax: money(input.economics?.profitMax),
      profitMin: money(input.economics?.profitMin),
    },

    growth: {
      forecast: Array.isArray(input.growth?.forecast) ? input.growth.forecast : null,
      momPct: num(input.growth?.momPct),
    },

    // 平台直供的旺季文本（如 "均衡" / "11月, 12月"），从搜索接口透传进标准记录，不丢字段
    platformPeakSeason: input.platformPeakSeason ?? null,

    keywords: input.keywords ? {...defaultKeywords(), ...input.keywords} : null,

    raw: input.raw ?? null,
    provenance: input.provenance ?? null,
    // 口径说明：例如"1688 销量是批发累计件数、不是零售月销""本类目为样本非全量"
    notes: input.notes ?? null,
  };
  return r;
}
export function defaultKeywords() {
  return {
    // 需求侧
    monthlySearchVolume: null,
    weeklySearchRank: null,
    rankChangeWeekly: null,
    // 广告侧（利润成本核心）
    cpc: null,
    cpcMin: null,
    cpcMax: null,
    clickConversionRate90d: null,
    searchConversionRate90d: null,
    theoreticalAcos90d: null,
    cpo: null,
    cpoMin: null,
    cpoMax: null,
    // 赛位竞争
    adSlotCount: null,
    organicSlotCount: null,
    totalSlotCount: null,
    slotAsinCount: null,
    slotRatio: null,
    adRatio: null,
    organicRatio: null,
    // 进入成本
    page1AdBudgetDaily: null,
    page1DailySalesNeeded: null,
    // 购买转化率（自校验得出）与据此推导的 ACOS。
    // 不用 theoretical_acos_90d：实测该字段常返回 -1（无数据），必须自己算。
    purchaseCvr: null,
    purchaseCvrBasis: null,
    purchaseCvrSource: null,
    purchaseCvrIdentityOk: null,
    acosDerived: null,
  };
}
/** 商品记录（商品级） */
export function productRecord(input) {
  return {
    platform: input.platform,
    id: String(input.id ?? ''),
    parentId: input.parentId ? String(input.parentId) : null,
    // 币种必须能落在商品上：1688 是 CNY、Amazon 是 USD，缺了就只能靠猜
    currency: input.currency ?? null,
    title: String(input.title ?? '').slice(0, 300),
    brand: input.brand ?? null,
    price: money(input.price),
    listPrice: money(input.listPrice),
    // 阶梯价/区间价平台（1688）单值会失真，必须能表达区间与口径
    priceMin: money(input.priceMin),
    priceMax: money(input.priceMax),
    priceBasis: input.priceBasis ?? null, // 'own-offer' | 'similar-listing' | ...
    minOrderQty: int(input.minOrderQty),
    salesBasis: input.salesBasis ?? null, // 'retail-monthly' | 'wholesale-cumulative'
    supplier: input.supplier ?? null, // {storeName, serviceScore, stockCount, skuCount}
    salesMonthly: int(input.salesMonthly),
    salesMonthlyAmount: money(input.salesMonthlyAmount),
    salesYearly: int(input.salesYearly),
    // 平台给的"累计销量"（Temu cumulative_sale_count / Shopee his_sales_count）。
    // 口径是历史累计，不是年销，绝不能塞进 salesYearly 混算。
    salesCumulative: int(input.salesCumulative),
    // 兜底再归一次：0 星是"还没人评"，不是 0 分（见 knowledge/data-caliber.mjs）
    star: starOf(null, input.star),
    reviewCount: int(input.reviewCount),
    hasAPlus: input.hasAPlus ?? null,
    hasVideo: input.hasVideo ?? null,
    hasBrandStore: input.hasBrandStore ?? null,
    badges: Array.isArray(input.badges) ? input.badges : null,
    variationCount: int(input.variationCount),
    sellerCount: int(input.sellerCount),
    buyboxSeller: input.buyboxSeller ?? null,
    // 店铺 id（2026-12-01）：Shopee/Temu/TikTok 的店铺画像接口要它。
    // 以前它只躺在 channel.shopId 里，产品行上没有，选品流程就拿不到 → 店铺画像永远接不上。
    shopId: input.shopId ? String(input.shopId) : input.channel?.shopId ? String(input.channel.shopId) : null,
    onlineDate: input.onlineDate ?? null,
    rank: int(input.rank),
    taxonomy: input.taxonomy ?? null,
    peakSeason: input.peakSeason ?? null,
    // 渠道结构：跨境可行性直接依赖这些（全托管/半托管、本土店/跨境店、星店等级、折扣）
    channel: input.channel
      ? {
          managedType: input.channel.managedType ?? null, // 'semi-managed' | 'fully-managed'
          shopLocType: input.channel.shopLocType ?? null, // 'local' | 'cross-border'
          shopType: input.channel.shopType ?? null, // 官方店/金星级…
          shopName: input.channel.shopName ?? null,
          // 2026-12-01：店铺 id 进 channel，再由 productRecord 提到行顶层
          shopId:
            input.channel.shopId === null || input.channel.shopId === undefined ? null : String(input.channel.shopId),
          discount: num(input.channel.discount),
          discountText: input.channel.discountText ?? null,
        }
      : null,
    raw: input.raw ?? null,
    provenance: input.provenance ?? null,
    notes: input.notes ?? null,
  };
}
/**
 * 校验：拦下"看起来有值但实际是脏数据"的记录。
 * 返回问题列表，空数组表示通过。
 * 注意：不检查 raw —— raw 是平台原始回包，里面出现 -1 是正常的，
 * 检查它只会让每条真实记录都"校验不通过"。校验只针对归一化后的字段。
 */
export function validateMarket(r) {
  const problems = [];
  const walk = (obj, path) => {
    for (const [k, v] of Object.entries(obj ?? {})) {
      if (k === 'raw') continue;
      const p = path ? `${path}.${k}` : k;
      if (v === -1) problems.push(`${p}: 哨兵值 -1 未归一化`);
      if (typeof v === 'number' && Number.isNaN(v)) problems.push(`${p}: NaN`);
      if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, p);
    }
  };
  walk(r, '');
  if (!r.platform) problems.push('platform 缺失');
  for (const f of ['returnRate', 'conversionRate', 'top3ProductShare', 'top3BrandShare', 'top3SellerShare']) {
    const v = r.quality?.[f] ?? r.competition?.[f];
    if (v !== null && v !== undefined && (v < 0 || v > 100)) problems.push(`${f}=${v} 超出 0-100`);
  }
  for (const f of ['cpc', 'cpcMin', 'cpcMax', 'theoreticalAcos90d']) {
    const v = r.keywords?.[f];
    if (v !== null && v !== undefined && v < 0) problems.push(`keywords.${f}=${v} 为负`);
  }
  return problems;
}

/** 覆盖率：这条记录有多少必填面拿到了真值（用于"数据不足就别下结论"） */
export function coverage(r) {
  // 供应链记录（1688）没有市场需求/退货率这些字段，用零售口径的覆盖率衡量它，
  // 会恒为 0/6 并把"平台本来就没这些统计"误判成"数据不足"。所以显式不适合。
  if (r?.kind === 'supply' || r?.kind === 'ip') {
    return {got: [], missing: [], ratio: null, notApplicable: true, reason: `${r.kind} 记录不适用零售市场覆盖率口径`};
  }
  // 注意：必须用 != null 同时挡掉 null 和 undefined。
  // 用 !== null 时，整体缺失的 keywords（null）会让 keywords?.cpc 变成 undefined，
  // undefined !== null 为真，于是"广告数据缺失"会被误报成"已有"。
  const has = (v) => v !== null && v !== undefined;
  const checks = [
    ['demand', () => has(r.demand?.monthlySalesVolume)],
    ['price', () => has(r.demand?.avgPrice) || has(r.economics?.priceAvg)],
    ['competition', () => has(r.competition?.top3ProductShare)],
    ['quality', () => has(r.quality?.returnRate) || has(r.quality?.conversionRate)],
    ['profit', () => has(r.economics?.profitAvg)],
    ['ads', () => has(r.keywords?.cpc) || has(r.keywords?.theoreticalAcos90d)],
  ];
  const got = checks.filter(([, fn]) => fn()).map(([k]) => k);
  return {got, missing: checks.map(([k]) => k).filter((k) => !got.includes(k)), ratio: got.length / checks.length};
}
