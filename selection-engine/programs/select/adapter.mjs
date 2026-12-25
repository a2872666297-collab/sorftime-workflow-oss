// adapter.mjs — 选品适配器契约：流程只认这一组方法，不认任何平台。
//
// 2026-11-26 之前选品脚本是亚马逊专用（2493 行里到处是 amz_site / potential_product / FBA）。现在流程（flow.mjs）
// 只通过适配器拿数据；每个平台一个适配器（adapters/*.mjs），拿不到的数据如实返回 null，流程按 caps 决定哪些判据能判。
//
// 必须有的方法：
//   findMarkets({word})                         一个方向词 → 候选细分类目 [{id, name, direction, demand?, competition?}]
//   getMarket(rec)                              类目大盘（marketRecord：demand / competition / quality）
//   getDetail(id)                               单品事实：{id, platformFulfilled, fulfillmentFee, weightKg, dimsCm, sellerCountry, sellerName}（拿不到的项给 null）
// 按 caps 必须有的方法：
//   caps.opportunityBoard → listBoard({nodeId, term, page})     机会榜：{products, pageCount} | null（每页 pageSize 条，名次 = (page-1)×pageSize + i + 1）
//   caps.bestSellers     → listBestSellers({nodeId, page, priceMin, priceMax, salesMin, salesMax})   畅销榜（按月销降序）；
//                            价格/月销带能服务端筛就筛，不能就原样返回、由流程本地判
// 可选（没有就不查，对应判据记"没采到"）：
//   listKeywords(nodeId)                        [{keyword, searchVolume, cpc?, purchaseCvr?}]
//   keywordDetail(keyword)                      主词详情（含 keywords.cpc / keywords.purchaseCvr）
//   getTrend(id)                                [{period:'YYYY-MM', sales}]（周/日点先按月求和）
//   checkPatent(keyword)                        {riskLevel, reason, counts, error, caveats}
//   signals({id, keyword, sellerName})          对手侧：{ads, traffic, rank, seller, error}（亚马逊另带 trafficRaw = product_traffic_terms 原始回包）
//   quoteSupply(opts)                           1688 报价 → 到岸成本 → 单件经济（joinSupply 的返回形状）
//   credits()                                   {creditLeft}
//   getProduct(id)                              商品记录（platforms/core/schema.mjs 的 productRecord 形状；深挖用）
//   searchProducts({nodeId, keyword, page})     盘同款用：按节点翻榜或按词搜，每页 pageSize 条
// 畅销榜一次回全部、没有第二页的平台把 salesPaging 设为 'single'（不设 = 'paged'），流程就不做起页轮换。
//   listHotKeywords()                           热词榜（Walmart 有）→ 当方向词用
// 商品行用 platforms/core/schema.mjs 的 productRecord；行上的 subCategories([{name, nodeId, rankInSub}]) 由适配器补，
// 流程靠它判"这个品在不在该细分类目下"。
//
// caps 声明这个平台有哪些数据；流程用它决定一条判据是"判"还是"没采到"：
//   opportunityBoard  listBoard 是"机会榜"（已被平台按机会口径筛过，名次有含义）
//   bestSellers keywords keywordCpc adData fulfillmentShare chinaSeller ownedShare launchDate seasonFlag subCategoryRank supplyQuote patent signals
//   seasonFlag = 类目大盘带旺季标记（季节性 / 全年款两个预设靠它）
export const REQUIRED_METHODS = Object.freeze(['findMarkets', 'getMarket', 'getDetail']);
export const OPTIONAL_METHODS = Object.freeze([
  'discoverMarkets',
  'listBoard',
  'listBestSellers',
  'listKeywords',
  'keywordDetail',
  'getTrend',
  'getVariationSalesTrend',
  'getFinancialInstructions',
  'getCategoryReport',
  'getSalesHistory',
  'getCategoryTrend',
  'checkPatent',
  'signals',
  'quoteSupply',
  'credits',
  'listHotKeywords',
  'getProduct',
  'searchProducts',
  'getSerpSlots',
  'getLowPriceBand',
  'getShopProfile',
]);
export const CAP_NAMES = Object.freeze([
  'opportunityBoard',
  'bestSellers',
  'keywords',
  'keywordCpc',
  'adData',
  'fulfillmentShare',
  // 单品事实（重量/尺寸）：2026-12-01 加。以前"要不要查单品详情"绑在 fulfillmentShare 上，
  // 结果沃尔玛明明能从 listing 内容拿到带单位的重量，却因为"没有履约费占比"这个判据就从不取数，
  // 到岸成本永远缺重量、毛利永远算不出。能不能取到事实，和用不用它做判据，是两件事。
  'productFacts',
  // 单品详情能带回月销（2026-12-08）：Temu 畅销榜从 12 月初起商品行月销全是哨兵 0（见 knowledge/data-caliber.mjs），
  // 详情（temu_product_request）这个字段另有数。开着它，流程才把"月销没采到"的行留进待核、
  // 查详情补月销后重判月销线；详情带不回月销的平台不开（查了也补不上，白花调用）。
  'detailSalesMonthly',
  'chinaSeller',
  'ownedShare',
  'launchDate',
  'seasonFlag',
  'subCategoryRank',
  'supplyQuote',
  'patent',
  'signals',
  // 时间轴（2026-11-30）：日销快照（CLI）与类目月走势（MCP）
  'salesHistory',
  'categoryTrend',
  // 入围复检（2026-11-30）：差评主题 / 变体族 / 外观专利图搜——贵，只查最后几个
  'reviews',
  'variations',
  'patentImage',
  // 侦察（2026-12-01）：搜索结果页位次分布 / 低价商城类目带——默认关闭，--recon=N 才跑
  'serpSlots',
  'lowPriceBand',
  // 店铺画像（2026-12-01）：Shopee/Temu/TikTok 没有对手信号，但有店铺侧信息
  'shopProfile',
]);

/** 校验一个适配器像不像样：缺必需方法、caps 里有不认识的键、labels 缺项都报错 */
export function validateAdapter(a) {
  const errors = [];
  if (!a || typeof a !== 'object') return {ok: false, errors: ['适配器不是对象']};
  for (const m of REQUIRED_METHODS) if (typeof a[m] !== 'function') errors.push(`缺必需方法 ${m}`);
  for (const m of OPTIONAL_METHODS)
    if (a[m] !== undefined && typeof a[m] !== 'function') errors.push(`可选方法 ${m} 不是函数`);
  if (a.caps?.opportunityBoard === true && typeof a.listBoard !== 'function')
    errors.push('caps.opportunityBoard=true 就必须有 listBoard');
  if (a.caps?.bestSellers === true && typeof a.listBestSellers !== 'function')
    errors.push('caps.bestSellers=true 就必须有 listBestSellers');
  if (typeof a.platform !== 'string' || !a.platform) errors.push('缺 platform');
  if (typeof a.site !== 'string' || !a.site) errors.push('缺 site');
  // 2026-12-01：币种必须显式声明。利润/首单占用全按美元口径出数，少一个 currency 就会把 VND/THB 当美元算。
  if (typeof a.currency !== 'string' || !a.currency)
    errors.push('缺 currency（利润只按美元算，非美元站必须有币种才能判"不计算"）');
  if (!Number.isInteger(a.pageSize) || a.pageSize <= 0) errors.push('pageSize 必须是正整数');
  if (!a.caps || typeof a.caps !== 'object') errors.push('缺 caps');
  else for (const k of Object.keys(a.caps)) if (!CAP_NAMES.includes(k)) errors.push(`caps 里有不认识的键 ${k}`);
  for (const k of ['id', 'fulfillment', 'currency']) if (!a.labels?.[k]) errors.push(`labels 缺 ${k}`);
  if (!a.cacheRoot || !a.day) errors.push('缺 cacheRoot / day（程序级缓存落点与分桶日）');
  if (typeof a.boardNote !== 'string' || !a.boardNote) errors.push('缺 boardNote（名次口径说明）');
  return {ok: errors.length === 0, errors};
}

/** 从适配器与货源设置推出报告里那句"货源是什么" */
export function sourceLabelOf(adapter, source) {
  const opportunity = adapter.caps?.opportunityBoard === true;
  const best = adapter.caps?.bestSellers === true;
  if (!opportunity && best) return '畅销榜（按月销降序）';
  if (opportunity && !best) return '机会榜';
  if (source === 'sales') return '只看畅销榜';
  if (source === 'both') return '机会榜 + 畅销榜（交叉验证）';
  return '只从机会榜（默认）';
}
