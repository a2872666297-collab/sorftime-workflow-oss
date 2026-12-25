// amazon/keyword.mjs — 关键词市场 → marketRecord(kind='keyword')
// 这是利润侧的第二个锚点：CPC / 点击转化 / 理论 ACOS / 首页广告预算 / 坑位竞争。
// 没有这层，"这个品能不能打得起广告"就只能靠猜。

import {marketRecord, num, int, pct, provenance, defaultKeywords, money} from '../core/schema.mjs';
import {guardedCall as callTool} from '../core/budget.mjs';

/** "0.34-0.56" → {min:0.34,max:0.56}；"0-0" 视为无范围（返回 null） */
export function parseRange(v) {
  if (typeof v !== 'string') return {min: null, max: null};
  const m = v.match(/^(-?[\d.]+)\s*-\s*(-?[\d.]+)$/);
  if (!m) return {min: null, max: null};
  const min = num(m[1]);
  const max = num(m[2]);
  if (min === null || max === null) return {min: null, max: null};
  if (min === 0 && max === 0) return {min: null, max: null}; // 实测 "0-0" 即无数据
  return {min, max};
}
/**
 * pit_competition_of_fp 实测：["总坑位,1153,256,4.50","自然位,448,163,2.75","广告位,780,112,6.96"]
 * 语义 = 类型,坑位总数,ASIN数,坑位/ASIN 比值。
 * 比值越接近 1 越挤；这里只做解析，阈值判断交给评分引擎。
 */
export function parseSlotCompetition(arr) {
  const out = {
    totalSlotCount: null,
    organicSlotCount: null,
    adSlotCount: null,
    slotAsinCount: null,
    organicAsinCount: null,
    adAsinCount: null,
    slotRatio: null,
    organicRatio: null,
    adRatio: null,
  };
  if (!Array.isArray(arr)) return out;
  for (const line of arr) {
    const parts = String(line).split(',');
    if (parts.length < 4) continue;
    const kind = parts[0].trim();
    const slots = num(parts[1]);
    const asins = num(parts[2]);
    const ratio = num(parts[3]);
    if (kind.includes('总')) {
      out.totalSlotCount = slots;
      out.slotAsinCount = asins;
      out.slotRatio = ratio;
    } else if (kind.includes('自然')) {
      out.organicSlotCount = slots;
      out.organicAsinCount = asins;
      out.organicRatio = ratio;
    } else if (kind.includes('广告')) {
      out.adSlotCount = slots;
      out.adAsinCount = asins;
      out.adRatio = ratio;
    }
  }
  return out;
}
/** page_estimate_* 实测：["第1页",37.92,"第2页",25.28,"第3页",12.64] —— 标签与数值交替 */
export function parsePageEstimate(arr, page = 1) {
  if (!Array.isArray(arr)) return null;
  const wanted = `第${page}页`;
  for (let i = 0; i < arr.length; i++) {
    if (String(arr[i]).trim() === wanted) return num(arr[i + 1]);
  }
  return null;
}
/**
 * 购买转化率。必须用 sales_90d / click_90d，并有恒等式互验：
 *   实测 storage organizer: 591 / 16607 = 3.559% ≡ search_conversion_rate_90d = 3.56 ✅
 * 反例警告：同一条数据里 click_conversion_rate_90d = 0.38，但它不是购买转化率。
 *   误用它算 ACOS → 0.45/(0.38%×48.68) = 243%（荒谬，等于"广告永远打不起"）；
 *   用真实 CVR → 0.45/(3.56%×48.68) = 25.98%（合理）。
 * 这一条决定了"能不能投广告"的结论方向，绝不能想当然。
 */
export function derivePurchaseCvr(d) {
  const clicks = num(d.click_90d);
  const sales = num(d.sales_volume_90d);
  const declared = num(d.search_conversion_rate_90d);
  if (clicks !== null && clicks > 0 && sales !== null) {
    const p = (sales / clicks) * 100;
    const identityOk = declared === null ? null : Math.abs(p - declared) <= 0.05;
    return {pct: p, source: 'derived', basis: 'sales_volume_90d/click_90d', identityOk, declared};
  }
  if (declared !== null && declared > 0) {
    return {pct: declared, source: 'mcp', basis: 'search_conversion_rate_90d', identityOk: null, declared};
  }
  return {pct: null, source: null, basis: null, identityOk: null, declared};
}
/**
 * ACOS(%) = CPC / (购买转化率 × 客单价) × 100
 * 不用 theoretical_acos_90d：实测该字段返回 -1（无数据），只能自己推。
 */
export function deriveAcos({cpc, cvrPct, price}) {
  if (!cpc || !cvrPct || !price || cpc <= 0 || cvrPct <= 0 || price <= 0) return null;
  return Math.round((cpc / ((cvrPct / 100) * price)) * 10000) / 100;
}
/** keyword_detail → marketRecord(kind='keyword') */ export function fromKeywordDetail(
  raw,
  {platform = 'amazon', keyword} = {},
) {
  const d = raw?.data ?? raw;
  if (!d || !d.keyword) throw new Error('keyword_detail 响应缺少 data.keyword');
  const cpcRange = parseRange(d.cpc_range);
  const cpoRange = parseRange(d.cpo_range);
  const slots = parseSlotCompetition(d.pit_competition_of_fp);
  const serp = d.search_result_product_stats ?? {};
  const cvr = derivePurchaseCvr(d);
  const cpc = num(d.cpc);
  const acos = deriveAcos({cpc, cvrPct: cvr.pct, price: num(serp.avg_price)});

  const rec = marketRecord({
    platform,
    kind: 'keyword',
    id: keyword ?? d.keyword,
    name: d.keyword,
    currency: 'USD',
    locale: 'US',
    demand: {
      monthlySalesVolume: serp.sales_volume_of_month,
      monthlySalesAmount: serp.sales_of_month,
      avgPrice: serp.avg_price,
      productCount: serp.brand_count !== undefined ? null : null,
      avgListingDays: null,
      productAgeAvgDays: null,
    },
    competition: {
      top3ProductShare: serp.top3_listing_sales_volume_share,
      top3BrandShare: serp.top3_brand_sales_volume_share,
      top3SellerShare: serp.top3_seller_sales_volume_share,
      amazonOwnedShare: serp.amazon_sales_volume_share,
      brandCount: serp.brand_count,
      sellerCount: serp.seller_count,
      avgStar: serp.avg_rating,
      avgReviewCount: serp.avg_ratings,
      newProduct3mShare: serp.new_product_sales_volume_share,
    },
    quality: {},
    economics: {},
    keywords: {
      ...defaultKeywords(),
      monthlySearchVolume: num(d.monthly_search_volume),
      weeklySearchRank: num(d.weekly_search_rank),
      rankChangeWeekly: num(d.rank_change_of_weekly),
      cpc,
      cpcMin: cpcRange.min,
      cpcMax: cpcRange.max,
      // 保留原值但归一化：这个字段实测不等于购买转化率，只作旁证
      clickConversionRate90d: num(d.click_conversion_rate_90d),
      searchConversionRate90d: num(d.search_conversion_rate_90d),
      // 实测常为 -1（无数据）→ null
      theoreticalAcos90d: num(d.theoretical_acos_90d),
      cpo: num(d.cpo),
      cpoMin: cpoRange.min,
      cpoMax: cpoRange.max,
      adSlotCount: slots.adSlotCount,
      organicSlotCount: slots.organicSlotCount,
      totalSlotCount: slots.totalSlotCount,
      slotAsinCount: slots.slotAsinCount,
      slotRatio: slots.slotRatio,
      adRatio: slots.adRatio,
      organicRatio: slots.organicRatio,
      page1AdBudgetDaily: parsePageEstimate(d.page_estimate_ad_budget, 1),
      page1DailySalesNeeded: parsePageEstimate(d.page_estimate_daily_sales, 1),
      // 自己推的转化率与 ACOS（附推导依据，可审计）
      purchaseCvr: cvr.pct,
      purchaseCvrBasis: cvr.basis,
      purchaseCvrSource: cvr.source,
      acosDerived: acos,
      purchaseCvrIdentityOk: cvr.identityOk,
    },
    growth: {searchVolumeYearly: d.search_volume_yearly ?? null},
    raw: d,
    provenance: provenance('keyword_detail', {keyword: d.keyword}),
  });
  return rec;
}
// =====================================================================================
// 追加（2026-11-24 真实调用验证）：关键词趋势 / 扩展词 / 热词榜 / 反查
//
// ⚠️ 实测坑 1：`keyword_search_from_name` 会返回 conversion_rate = **-9999**（筛选默认哨兵），
//   以及 click_of_90d / search_conversion_rate_d90 = -1（Amazon 未公开）。schema.num() 只挡 -1，
//   **-9999 会原样漏进记录并被下游当成真值**。所以本模块所有指标先过 metric()/rateMetric()。
//
// ⚠️ 实测坑 2：`keyword_trend` 的 doc 说 cpc_trend 是 "4 元组 [yyyyMM, cpc, minCpc, maxCpc...] 单位 cent"，
//   实测返回的是 **二元组**（114 项 = 57 个月）且单位是**美元**：
//   同一关键词 storage organizer 的 cpc_trend 末点 "202611","0.45" 与 keyword_detail.cpc=0.45 完全一致，
//   若按 cent 理解就是 $0.011，差 100 倍。→ 按二元组解析、不做单位换算、在注释里写明 doc 有误。
//
// ⚠️ 实测坑 3：`keyword_list` 的 cpc_exact_bid_range 是**数字数组** [0.46,0.79]，
//   而 `product_traffic_terms` 的 recommended_bid_range 是**字符串** "1.08-1.57"；两种都要能吃。
// =====================================================================================

/** 关键词侧的哨兵：-1（无数据）与 -9999（筛选默认值）；0 对率字段同样视为未采到 */
export const KEYWORD_SENTINELS = new Set([-1, -9999]);
/** 数值指标：-1 / -9999 / "" / 非数 → null（不做单位换算，百分数走 rateMetric/pct） */
export function metric(v) {
  const n = num(v);
  return n === null || KEYWORD_SENTINELS.has(n) ? null : n;
}
/** 率指标（转化率/ACOS 类）：再叠加"0 = 没采到"规则（同 schema.rate 的实测依据） */
export function rateMetric(v) {
  // ⚠️ 这里**不能**用 pct()：这些接口的转化率字段已经是百分数点。
  // 交叉验证（category_keywords「storage bins」）：sales_volume_of_90d 23947 / click_volume_90d 371163 = 6.452%，
  // 与同一行的 click_conversion_rate_90d=6.45 完全一致；keyword_detail 的 search_conversion_rate_90d=3.56 同理。
  // 若按 pct() 处理，0.47 会被放大成 47（差 100 倍），1.17 不受影响——正是这种"部分行对部分行错"最难发现。
  const n = num(v);
  if (n === null || KEYWORD_SENTINELS.has(n) || n === 0) return null;
  return n;
}
/**
 * 扁平趋势数组 → [{period, value}]
 * 实测形态：["202103","99181","202104","108419", ...]（keyword_trend 里是**字符串**）
 *          category_keywords 的 search_volume_trend 是**数字**，两种都收。
 * 长度为奇数说明格式变了 → 抛错，不静默丢尾。
 */
export function parseFlatTrend(arr) {
  if (!Array.isArray(arr)) return null;
  if (arr.length === 0) return null;
  if (arr.length % 2 !== 0) throw new Error(`趋势数组长度应为偶数（period,value 交替），实际 ${arr.length}`);
  const out = [];
  for (let i = 0; i < arr.length; i += 2) {
    out.push({period: String(arr[i]), value: metric(arr[i + 1])});
  }
  return out;
}
/** 趋势末点（最新月份）；没有有效值返回 null */
export function latestPoint(pairs) {
  if (!Array.isArray(pairs)) return null;
  for (let i = pairs.length - 1; i >= 0; i--) {
    if (pairs[i]?.value !== null && pairs[i]?.value !== undefined) return pairs[i];
  }
  return null;
}
/** keyword_trend → {searchVolumeTrend, rankTrend, cpcTrend}（三条都是扁平数组） */
export function parseKeywordTrend(raw, {keyword, site = 'US'} = {}) {
  const d = raw?.data ?? raw;
  if (!d || !d.keyword) throw new Error('keyword_trend 响应缺少 data.keyword');
  const searchVolumeTrend = parseFlatTrend(d.search_volume_trend);
  const rankTrend = parseFlatTrend(d.rank_trend);
  const cpcTrend = parseFlatTrend(d.cpc_trend);
  return {
    keyword: d.keyword,
    searchVolumeTrend,
    rankTrend,
    // doc 说 unit=cent，实测是美元（见文件头坑 2）；原值保留，不换算
    cpcTrend,
    latest: {
      searchVolume: latestPoint(searchVolumeTrend),
      rank: latestPoint(rankTrend),
      cpc: latestPoint(cpcTrend),
    },
    provenance: provenance('keyword_trend', {keyword: keyword ?? d.keyword, site}),
    raw: d,
  };
}
/** top3_asin / top3asin 实测：["B0H3KSXC25,7.18%,3.51%", ...] = ASIN,点击份额,转化份额 */
export function parseTop3Asin(arr) {
  if (!Array.isArray(arr)) return null;
  return arr
    .map((line) => {
      const parts = String(line).split(',');
      if (parts.length < 3) return null;
      return {asin: parts[0].trim(), clickShare: pct(parts[1]), conversionShare: pct(parts[2])};
    })
    .filter(Boolean);
}
/**
 * 出价区间：两种实测形态
 *   数组 [1.08, 1.57]（keyword_list.cpc_exact_bid_range；[0,0] = 无数据）
 *   字符串 "1.08-1.57"（product_traffic_terms.recommended_bid_range）
 */
export function parseBidArray(v) {
  if (Array.isArray(v)) {
    const min = metric(v[0]);
    const max = metric(v[1]);
    if (min === null && max === null) return {min: null, max: null};
    if (min === 0 && max === 0) return {min: null, max: null};
    return {min, max};
  }
  if (typeof v === 'string') return parseRange(v);
  return {min: null, max: null};
}
/**
 * 关键词榜行（keyword_list / keyword_list_from_history / keyword_search_from_name / category_keywords）
 * 统一归一化。四个接口字段名有差异，所以用别名表读取，**不猜不填 0**：
 *   keyword_list: search_volume_30d, weekly_search_rank, cpc_exact_bid, cpc_exact_bid_range, top3_product_click_share
 *   from_name   : search_volume,    rank,              cpc,            cpc_range,             share_click_rate
 *   category_keywords: search_volume, rank, cpc_exact_bid, cpc_exact_bid_range, top3asin(小写)
 * 认不出的字段一律 null；绝不拿"字段不存在"当 0。
 */
export function normalizeKeywordRow(row, {platform = 'amazon', site = 'US', source = 'keyword_list'} = {}) {
  if (!row || !row.keyword) throw new Error(`${source} 行缺少 keyword`);
  const cpcBid = metric(row.cpc_exact_bid ?? row.cpc ?? row.recommended_cpc_bid);
  const bidRange = parseBidArray(row.cpc_exact_bid_range ?? row.cpc_range);
  const searchVolume = int(row.search_volume_30d ?? row.search_volume);
  return {
    platform,
    keyword: row.keyword,
    keywordCn: row.keyword_cn ?? row.keyword_cn_name ?? null,
    keywordCategory: row.keyword_category ?? null,
    updateDate: row.data_update_time ?? row.update ?? null,

    // 排名：越小越好；rank_change_of_weekly 实测为负数（如 -390750）表示排名上升
    rank: int(row.weekly_search_rank ?? row.rank),
    rankChangeWeekly: metric(row.rank_change_of_weekly),
    // 30 天搜索量（keyword_list 用 search_volume_30d，from_name 用 search_volume）
    searchVolume30d: searchVolume,
    weeklySearchVolume: int(row.weekly_search_volume),
    monthlySearchVolume: int(row.monthly_search_volume),

    // 90 天点击/购买/转化：from_name 的 click_of_90d 实测 -1（未公开）→ null
    clickVolume90d: int(row.click_volume_90d ?? row.click_of_90d),
    purchaseVolume90d: int(row.purchase_volume_after_search_90d ?? row.sales_volume_of_90d),
    searchConversionRate90d: rateMetric(
      row.search_conversion_rate_90d ?? row.search_conversion_rate_d90 ?? row.search_conversion_rate,
    ),
    clickConversionRate90d: rateMetric(row.click_conversion_rate_90d ?? row.click_conversion_rate_d90),
    // 实测该字段在 from_name 里回 -9999（哨兵），不是"零转化"
    conversionRate: rateMetric(row.conversion_rate),

    // 广告侧：from_name 实测 cpc=0 且 cpc_range=[0,0]，是同一条"没投广告/没采到"的证据 → null
    cpcExactBid: cpcBid === 0 ? null : cpcBid,
    cpcMin: bidRange.min,
    cpcMax: bidRange.max,
    // 实测 keyword_list 给出真实值（needoh 264.09）；from_name 给 -1 → null
    theoreticalAcos90d: rateMetric(row.theoretical_acos_90d),

    // 竞争：两个接口各给一份"Top3 点击/转化份额"（0-100 百分数，已是百分数 → 直接 metric）
    top3ClickShare: metric(row.top3_product_click_share ?? row.share_click_rate),
    top3ConversionShare: metric(row.top3_product_conversion_share ?? row.share_conversion_rate),
    top3Asins: parseTop3Asin(row.top3asin ?? row.top3_asin),
    top3Brands: Array.isArray(row.top3_brand) ? row.top3_brand : null,
    top3Categories: Array.isArray(row.top3_category) ? row.top3_category : null,
    top3ProductClickShare: metric(row.top3_product_click_share),
    top3ProductConversionShare: metric(row.top3_product_conversion_share),
    productCount: int(row.product_count),
    wordCount: int(row.word_count),

    // 季节：三种字段名都出现过；"均衡"表示全年无峰（原样保留，不当成月份）
    peakSeason: row.peak_season ?? row.search_volume_peak_season ?? row.season ?? null,
    seasonality: row.seasonality ?? null,

    // 关联类目：department 是 node_id 数组（string），不是名字
    departmentNodeIds: Array.isArray(row.department) ? row.department.map(String) : null,

    searchVolumeTrend: parseFlatTrend(row.search_volume_trend),
    searchRankTrend: parseFlatTrend(row.search_rank_trend),
    searchVolumeGrowthRateTrend: Array.isArray(row.search_volume_growth_rate_trend)
      ? row.search_volume_growth_rate_trend.map(metric)
      : null,
    images: Array.isArray(row.images) ? row.images : null,
    imagesFromAsin: Array.isArray(row.images_from_asin) ? row.images_from_asin.map(String) : null,

    raw: row,
    provenance: provenance(source, {site}),
  };
}
/** keyword_list / keyword_list_from_history 整页 → 关键词数组 */
export function fromKeywordList(raw, {platform = 'amazon', site = 'US', source = 'keyword_list'} = {}) {
  const items = raw?.data ?? [];
  if (!Array.isArray(items)) throw new Error(`${source} 响应的 data 不是数组`);
  return {
    keywords: items.map((r) => normalizeKeywordRow(r, {platform, site, source})),
    page: raw?.page ?? null,
    pageCount: raw?.page_count ?? null,
    provenance: provenance(source, {site}),
  };
}
/** keyword_list_from_history：行结构同 keyword_list，另带检索日期（yyyy-MM-dd） */
export function fromKeywordListHistory(raw, {platform = 'amazon', site = 'US', date} = {}) {
  const res = fromKeywordList(raw, {platform, site, source: 'keyword_list_from_history'});
  return {...res, date: date ?? null};
}

/** keyword_extends 行：只有扩展词与推荐出价，没有点击/转化 */
export function fromKeywordExtendsRow(row, {platform = 'amazon', site = 'US'} = {}) {
  if (!row || !row.keyword) throw new Error('keyword_extends 行缺少 keyword');
  return {
    platform,
    keyword: row.keyword,
    keywordCategory: row.keyword_category ?? null,
    weeklySearchVolume: int(row.weekly_search_volume),
    weeklySearchRank: int(row.weekly_search_rank),
    monthlySearchVolume: int(row.monthly_search_volume),
    // 实测是字符串 "0.80"（美元）→ money() 归一
    recommendedCpcBid: money(row.recommended_cpc_bid),
    // 实测是一句英文："Peak season of search volume: 8月" → 原样保留，不硬拆
    seasonality: row.seasonality ?? null,
    raw: row,
    provenance: provenance('keyword_extends', {site}),
  };
}
export function fromKeywordExtends(raw, {platform = 'amazon', site = 'US'} = {}) {
  const items = raw?.data ?? [];
  if (!Array.isArray(items)) throw new Error('keyword_extends 响应的 data 不是数组');
  return {
    keywords: items.map((r) => fromKeywordExtendsRow(r, {platform, site})),
    page: raw?.page ?? null,
    provenance: provenance('keyword_extends', {site}),
  };
}
/** keyword_search_from_name：把 20 个匹配词返回成一页关键词记录（行结构比 keyword_list 更杂，靠别名表） */
export function fromKeywordSearchFromName(raw, {platform = 'amazon', site = 'US', name} = {}) {
  const items = raw?.data ?? [];
  if (!Array.isArray(items)) throw new Error('keyword_search_from_name 响应的 data 不是数组');
  return {
    name: name ?? null,
    keywords: items.map((r) => normalizeKeywordRow(r, {platform, site, source: 'keyword_search_from_name'})),
    page: raw?.page ?? null,
    provenance: provenance('keyword_search_from_name', {site, name}),
  };
}
/**
 * keyword_search_results = 某关键词搜索结果自然位商品列表。
 * 注意：monthly_sales_volume_share_in_top100 实测是**百分数字符串** "24.32%"（pct 才能解析）。
 */
export function fromKeywordSearchResults(raw, {platform = 'amazon', site = 'US', keyword} = {}) {
  const items = raw?.data ?? [];
  if (!Array.isArray(items)) throw new Error('keyword_search_results 响应的 data 不是数组');
  const products = items.map((r) => ({
    platform,
    asin: String(r.asin ?? ''),
    title: r.title ?? null,
    subTitle: r.sub_title ?? null,
    brand: r.brand ?? null,
    seller: r.seller ?? null,
    price: nonZeroMoney(r.price),
    monthlySalesVolume: int(r.monthly_sales_volume),
    // 该商品在关键词 Top100 结果里的月销份额（百分数）
    monthlySalesShareInTop100: pct(r.monthly_sales_volume_share_in_top100),
    rating: num(r.rating),
    ratingCount: int(r.rating_count),
    raw: r,
  }));
  return {
    keyword: keyword ?? null,
    products,
    page: raw?.page ?? null,
    provenance: provenance('keyword_search_results', {site, keyword}),
  };
}
/** price=0 不是免费（历史归档/未采到时给 0）；0 → null，其余走 money */
export function nonZeroMoney(v) {
  const m = money(v);
  return m === null || m === 0 ? null : m;
}
// ---------- 真实调用 ----------

/** 关键词搜索量/排名/CPC 历史趋势（type 1=周 2=月） */
export async function fetchKeywordTrend(keyword, {site = 'US', type = 2} = {}) {
  const raw = await callTool('keyword_trend', {keyword, keyword_support_site: site, type});
  return parseKeywordTrend(raw, {keyword, site});
}
/** 扩展词（长尾） */
export async function fetchKeywordExtends(keyword, {site = 'US', page = 1} = {}) {
  const raw = await callTool('keyword_extends', {keyword, keyword_support_site: site, page});
  return fromKeywordExtends(raw, {site});
}
/** 实时热词榜，按周搜索量排序；keywordCategory 必传（实测 "核心词" 可用） */
export async function fetchKeywordList({
  keywordCategory = '核心词',
  site = 'US',
  page = 1,
  minSearchVolume,
  maxSearchVolume,
  minRank,
  maxRank,
} = {}) {
  const raw = await callTool('keyword_list', {
    keyword_category: keywordCategory,
    keyword_support_site: site,
    page,
    ...(minSearchVolume ? {search_volume_min: minSearchVolume} : {}),
    ...(maxSearchVolume ? {search_volume_max: maxSearchVolume} : {}),
    ...(minRank ? {rank_min: minRank} : {}),
    ...(maxRank ? {rank_max: maxRank} : {}),
  });
  return fromKeywordList(raw, {site, source: 'keyword_list'});
}
/** 历史日期的热词榜（date: yyyy-MM-dd，最早支持 2025-03-04） */
export async function fetchKeywordListHistory(date, {keywordCategory = '', site = 'US', page = 1} = {}) {
  const raw = await callTool('keyword_list_from_history', {
    date,
    keyword_support_site: site,
    page,
    ...(keywordCategory ? {keyword_category: keywordCategory} : {}),
  });
  return fromKeywordListHistory(raw, {site, date});
}
/** 按名字找热词（成本 2 额度；非 US 站点部分字段回 -1） */
export async function fetchKeywordSearchFromName(name, {site = 'US', page = 1, keywordCategory = ''} = {}) {
  const raw = await callTool('keyword_search_from_name', {
    name,
    keyword_support_site: site,
    page,
    ...(keywordCategory ? {keyword_category: keywordCategory} : {}),
  });
  return fromKeywordSearchFromName(raw, {site, name});
}
/** 关键词搜索结果自然位商品（positionType 0=全部 1=自然位 2=广告位） */
export async function fetchKeywordSearchResults(keyword, {site = 'US', page = 1, positionType = 1} = {}) {
  const raw = await callTool('keyword_search_results', {
    keyword,
    keyword_support_site: site,
    page,
    position_type: positionType,
  });
  return fromKeywordSearchResults(raw, {site, keyword});
}
