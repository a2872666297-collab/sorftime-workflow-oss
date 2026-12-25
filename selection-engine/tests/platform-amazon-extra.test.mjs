// Amazon 剩余接口回归测试 —— 期望值全部来自 2026-11-24 真实调用抓到的夹具，不是手写猜测。
//
// 覆盖：卖家 3 个 / 单品深度 6 个 / 关键词 6 个 / 类目与发现 9 个 / 工具类 2 个。
// 夹具变了或映射改坏了，这里必须红。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadFixture} from '../platforms/core/capture.mjs';
import {
  normalizeNationality,
  cleanAddress,
  fromSellerSearch,
  fromSellerDetail,
  sellerProfileSignals,
} from '../platforms/amazon/seller.mjs';
import {
  fromCustomersSay,
  fromCompetitorKeywords,
  fromTrafficTerms,
  fromRankingTrend,
  fromProductSearchHistory,
  parseRankPosition,
  normalizeRankType,
} from '../platforms/amazon/product.mjs';
import {
  parseKeywordTrend,
  parseFlatTrend,
  latestPoint,
  normalizeKeywordRow,
  parseTop3Asin,
  parseBidArray,
  metric,
  rateMetric,
  fromKeywordExtends,
  fromKeywordList,
  fromKeywordListHistory,
  fromKeywordSearchFromName,
  fromKeywordSearchResults,
} from '../platforms/amazon/keyword.mjs';
import {
  share,
  fromCategorySearch,
  fromCategoryNameSearch,
  fromCategoryTree,
  fromCategoryProducts,
  fromCategoryTrend,
  fromProductSearchFromName,
  fromLowPriceCategories,
  fromExtendedProducts,
  fromExtendedReport,
  fromSimilarFeatures,
  fromPotentialProducts,
} from '../platforms/amazon/catalog.mjs';
import {fromServerTime, fromCreditUsage} from '../platforms/amazon/index.mjs';
import {validateMarket, int, num} from '../platforms/core/schema.mjs';

// ---------------------------------------------------------------- 卖家族

test('seller_search → 卖家记录：*_ratio 是百分数点，不能乘 100', () => {
  const res = fromSellerSearch(loadFixture('amazon.seller_search.node3744031'));
  assert.equal(res.sellers.length, 20);
  const s = res.sellers[0];
  assert.equal(s.id, 'A1A3JQLHV3ZO05');
  assert.equal(s.name, 'bestbrandsupply');
  assert.equal(s.nationality, 'US');
  assert.equal(s.isChinaSeller, false);
  assert.equal(s.onlineDate, '2017-03-07');
  assert.equal(s.catalog.totalProductCount, 77560);
  assert.equal(s.catalog.top100ProductCount, 251);
  // 实测 251/77560 = 0.32% —— 若用 pct() 会变成 32（差 100 倍）
  assert.equal(s.catalog.top100ProductRatio, 0.32);
  assert.equal(s.competition.noBrandProductRatio, 0.4);
  assert.equal(s.competition.noBrandSalesRatio, 0.02);
  assert.equal(s.competition.top3ProductSalesShare, 43.14);
  assert.equal(s.demand.monthlySalesVolume, 30590);
  assert.equal(s.demand.monthlySalesAmount, 506914.02);
  assert.equal(s.demand.avgPrice, 24.06);
  assert.equal(s.feedbackCount, 16356);
  // 注意 assert.equal 比较引用；validateMarket 返回数组要用长度断言
  assert.equal(validateMarket({platform: 'amazon'}).length, 0);
});

test('seller_search_from_name：行结构与 seller_search 一致，能按卖家名精确命中', () => {
  const res = fromSellerSearch(loadFixture('amazon.seller_search_from_name.by-name'), {
    source: 'seller_search_from_name',
  });
  assert.equal(res.sellers.length, 1);
  assert.equal(res.sellers[0].id, 'A1A3JQLHV3ZO05');
  assert.equal(res.sellers[0].name, 'bestbrandsupply');
  assert.equal(res.sellers[0].provenance.tool, 'seller_search_from_name');
});

test('seller_detail：中文国别归一、地址去 <br/>、不回 seller_id', () => {
  const d = fromSellerDetail(loadFixture('amazon.seller_detail.by-id'));
  assert.equal(d.name, 'bestbrandsupply');
  assert.equal(d.id, null, 'seller_detail 实测不回 seller_id，不许把名字冒当 id');
  assert.equal(d.nationality, 'US', 'seller_detail 回中文"美国"，要归一到 US');
  assert.equal(d.nationalityRaw, '美国');
  assert.equal(d.onlineDate, '2017-03-07');
  assert.equal(d.totalProductCount, 77560);
  assert.equal(d.feedbackCount, 16356);
  assert.equal(d.business.name, 'Prime sale inc');
  assert.equal(d.business.address, '1500 cardinal dr, LITTLE FALLS, NJ, 07424, US');
  assert.equal(d.business.province, null, '空串必须转 null');
  assert.equal(d.business.city, null);
  assert.match(d.notes, /seller_id/);
});

test('国别归一与地址清洗的边界', () => {
  assert.equal(normalizeNationality('美国'), 'US');
  assert.equal(normalizeNationality('中国'), 'CN');
  assert.equal(normalizeNationality('us'), 'US');
  assert.equal(normalizeNationality('火星'), '火星', '认不出的国别保留原值，不猜');
  assert.equal(normalizeNationality(''), null);
  assert.equal(cleanAddress('A<br/>B<br/>'), 'A, B');
  assert.equal(cleanAddress(''), null);
});

test('sellerProfileSignals：只直读字段，不主观打分', () => {
  const s = fromSellerSearch(loadFixture('amazon.seller_search.node3744031')).sellers[0];
  const sig = sellerProfileSignals(s);
  assert.equal(sig.isAmazon, false);
  assert.equal(sig.wideCatalog, true);
  assert.equal(sig.top100ProductRatio, 0.32);
});

// ---------------------------------------------------------------- 单品深度

test('product_customers_say → 主题 + 正负提及汇总', () => {
  const res = fromCustomersSay(loadFixture('amazon.product_customers_say.B0BC8VSWC7'), {asin: 'B0BC8VSWC7'});
  assert.equal(res.topics.length, 11);
  assert.equal(res.topics[0].topic, 'quality');
  assert.equal(res.topics[0].mention, 617);
  assert.equal(res.topics[0].positive, 562);
  assert.equal(res.topics[0].negative, 55);
  assert.equal(res.topics[0].updateTime, '2026-11-19');
  assert.ok(res.summary.startsWith('Customers find these storage bins'));
  assert.equal(res.totals.mention, 2549);
  assert.equal(res.totals.negative, 409);
  assert.ok(
    res.totals.negativeShare > 16 && res.totals.negativeShare < 16.1,
    `差评占比应≈16.05，实际 ${res.totals.negativeShare}`,
  );
});

test('competitor_product_keywords：曝光位文本要拆成页/位次', () => {
  const res = fromCompetitorKeywords(loadFixture('amazon.competitor_product_keywords.B0BC8VSWC7'), {
    asin: 'B0BC8VSWC7',
  });
  assert.equal(res.rows.length, 20);
  const first = res.rows[0];
  assert.equal(first.keyword, 'closet organizers and storage');
  assert.equal(first.keywordCategory, '场景词');
  assert.deepEqual(
    {p: first.position.page, pos: first.position.position, total: first.position.totalOnPage},
    {p: 2, pos: 32, total: 67},
  );
  assert.equal(first.monthlySearchVolume, 748170);
  assert.equal(res.summary.page1Count, 8);
  assert.equal(res.summary.total, 20);
});

test('product_traffic_terms：推荐出价是字符串、广告位与自然位分开', () => {
  const res = fromTrafficTerms(loadFixture('amazon.product_traffic_terms.B0BC8VSWC7'), {asin: 'B0BC8VSWC7'});
  assert.equal(res.rows.length, 20);
  const first = res.rows[0];
  assert.equal(first.keyword, 'storage bins');
  assert.equal(first.monthlySearchVolume, 566594);
  assert.equal(first.recommendedBid, 1.37, '实测 recommended_bid 是字符串 "1.37"');
  assert.equal(first.recommendedBidMin, 1.08);
  assert.equal(first.recommendedBidMax, 1.57);
  assert.equal(first.hasAd, true);
  assert.equal(first.hasOrganic, true);
  assert.equal(first.organic.position.page, 1);
  assert.equal(first.organic.position.position, 47);
  assert.equal(first.ad.position.position, 18);
  assert.equal(first.organic.exposureTime, '2026-11-23 00:05');
  assert.equal(res.summary.withAd, 16);
  assert.equal(res.summary.withOrganic, 20);
});

test('product_ranking_trend_by_keyword：页/位次拆分 + 最好自然位', () => {
  const res = fromRankingTrend(loadFixture('amazon.product_ranking_trend_by_keyword.B0BC8VSWC7'), {
    asin: 'B0BC8VSWC7',
    keyword: 'storage organizer',
  });
  assert.equal(res.rows.length, 20);
  const first = res.rows[0];
  assert.equal(first.page, 2);
  assert.equal(first.position, 11);
  assert.equal(first.totalOnPage, 56);
  assert.equal(first.type, 'organic');
  assert.equal(first.time, '2026-11-24 01:45');
  assert.equal(res.summary.organic, 17);
  assert.equal(res.summary.ad, 3);
  assert.deepEqual(res.summary.bestOrganic, {page: 1, position: 33, time: '2026-11-13 11:18'});
  assert.equal(res.summary.latestTime, '2026-11-24 01:45');
});

test('曝光位与坑位类型的解析边界', () => {
  assert.deepEqual(parseRankPosition('Page 2, Pos 32/67'), {
    page: 2,
    position: 32,
    totalOnPage: 67,
    text: 'Page 2, Pos 32/67',
  });
  assert.deepEqual(parseRankPosition('Page 1 Pos 3/48'), {
    page: 1,
    position: 3,
    totalOnPage: 48,
    text: 'Page 1 Pos 3/48',
  });
  assert.deepEqual(parseRankPosition(null), {page: null, position: null, totalOnPage: null, text: null});
  assert.equal(parseRankPosition('广告位第1页').page, null, '认不出来就 null，不猜');
  assert.equal(normalizeRankType('Organic'), 'organic');
  assert.equal(normalizeRankType('Ad'), 'ad');
  assert.equal(normalizeRankType('SP Ad'), 'ad');
  assert.equal(normalizeRankType(''), null);
});

test('product_search_from_history：price=0/yearly=0 是没采到，不是免费/零销量', () => {
  const res = fromProductSearchHistory(loadFixture('amazon.product_search_from_history.2026-10'), {
    searchTime: '2026-10',
  });
  assert.equal(res.products.length, 20);
  assert.equal(res.page, 1);
  assert.equal(res.pageCount, 158);
  assert.equal(res.searchTime, '2026-10');
  const p = res.products[0];
  assert.equal(p.id, 'B0F2MP6SFW');
  assert.equal(p.price, null, '实测 20/20 条 price=0 → 必须 null');
  assert.equal(p.salesYearly, null, '实测 20/20 条 yearly_sales_volume=0 → 必须 null');
  assert.equal(p.salesMonthly, 46542, '月销同期有真值，要保留');
  assert.equal(p.rank, 30);
  assert.equal(p.historicalSnapshot, true);
  assert.equal(p.provenance.tool, 'product_search_from_history');
  assert.ok(res.products.every((x) => x.price === null));
});

// ---------------------------------------------------------------- 关键词族

test('keyword_trend：三条趋势都是扁平二元组，cpc 单位是美元不是 doc 写的 cent', () => {
  const t = parseKeywordTrend(loadFixture('amazon.keyword_trend.storage-organizer'), {keyword: 'storage organizer'});
  assert.equal(t.keyword, 'storage organizer');
  assert.equal(t.searchVolumeTrend.length, 68);
  assert.equal(t.rankTrend.length, 68);
  assert.equal(t.cpcTrend.length, 57, 'doc 写 4 元组，实测是二元组');
  assert.deepEqual(t.latest.searchVolume, {period: '202610', value: 50960});
  assert.deepEqual(t.latest.cpc, {period: '202611', value: 0.45});
  // 交叉证据：同一关键词 keyword_detail.cpc = 0.45，与趋势末点一致 → 单位是美元
  const detail = loadFixture('amazon.keyword_detail.storage-organizer');
  assert.equal(t.latest.cpc.value, detail.data.cpc, 'cpc_trend 末点应等于 keyword_detail.cpc，证明单位是美元而非 cent');
});

test('扁平趋势解析：空 → null，奇数长度必须报错', () => {
  assert.equal(parseFlatTrend(null), null);
  assert.equal(parseFlatTrend([]), null);
  assert.throws(() => parseFlatTrend(['202601', '1', '202602']), /偶数/);
  assert.deepEqual(parseFlatTrend(['202601', '-1']), [{period: '202601', value: null}]);
  assert.equal(
    latestPoint([
      {period: '202601', value: null},
      {period: '202602', value: 7},
    ]).period,
    '202602',
  );
  assert.equal(latestPoint([{period: '202601', value: null}]), null);
});

test('关键词哨兵：-1 与 -9999 都是"无数据"，0 对率字段也是', () => {
  assert.equal(metric(-1), null);
  assert.equal(metric(-9999), null, 'from_name 的 conversion_rate 实测 -9999，num() 挡不住');
  assert.equal(metric(0), 0, '普通数值字段的 0 保留（如份额 0）');
  assert.equal(rateMetric(0), null, '率字段的 0 = 没采到');
  assert.equal(rateMetric(-9999), null);
  assert.equal(rateMetric(0.47), 0.47, '率字段已是百分数点，不能再 ×100');
  assert.equal(rateMetric(6.45), 6.45);
});

test('keyword_extends → 扩展词 + 推荐出价（字符串转钱）', () => {
  const res = fromKeywordExtends(loadFixture('amazon.keyword_extends.storage-organizer'));
  assert.equal(res.keywords.length, 20);
  const first = res.keywords[0];
  assert.equal(first.keyword, 'storage drawers');
  assert.equal(first.monthlySearchVolume, 138717);
  assert.equal(first.weeklySearchVolume, 32019);
  assert.equal(first.weeklySearchRank, 8900);
  assert.equal(first.recommendedCpcBid, 0.8);
  assert.equal(first.keywordCategory, '核心词');
  assert.match(first.seasonality, /8月/);
});

test('keyword_list（热词榜）→ 出价/转化/ACOS/份额全部归一化', () => {
  const res = fromKeywordList(loadFixture('amazon.keyword_list.core-term'));
  assert.equal(res.keywords.length, 20);
  const k = res.keywords[0];
  assert.equal(k.keyword, 'needoh');
  assert.equal(k.keywordCn, '尼多');
  assert.equal(k.keywordCategory, '品牌词');
  assert.equal(k.rank, 1);
  assert.equal(k.searchVolume30d, 2997099);
  assert.equal(k.clickVolume90d, 93756);
  assert.equal(k.cpcExactBid, 0.66);
  assert.equal(k.cpcMin, 0.46);
  assert.equal(k.cpcMax, 0.79);
  // 关键：0.47 是 0.47%，不是 47%
  assert.equal(k.searchConversionRate90d, 0.47, '率字段是百分数点，pct() 会错成 47');
  assert.equal(k.theoreticalAcos90d, 264.09, '实测 keyword_list 给真实 ACOS，不是 -1');
  assert.equal(k.top3ClickShare, 53.94);
  assert.equal(k.top3ConversionShare, 7.52);
  assert.equal(k.peakSeason, '3月, 4月, 5月, 6月');
  // 该接口行内没有 top3asin 字段（category_keywords 才有）→ 必须 null，不能凭空造
  assert.equal(k.top3Asins, null);
});

test('keyword_list_from_history：同样行结构 + 检索日期', () => {
  const res = fromKeywordListHistory(loadFixture('amazon.keyword_list_from_history.2026-11-18'), {date: '2026-11-18'});
  assert.equal(res.keywords.length, 20);
  assert.equal(res.date, '2026-11-18');
  assert.equal(res.keywords[0].keyword, 'needoh');
  assert.equal(res.keywords[0].provenance.tool, 'keyword_list_from_history');
});

test('keyword_search_from_name：-1/-9999/0 三种哨兵都不能泄漏进记录', () => {
  const res = fromKeywordSearchFromName(loadFixture('amazon.keyword_search_from_name.storage-organizer'), {
    name: 'storage organizer',
  });
  assert.equal(res.keywords.length, 20);
  const k = res.keywords[0];
  assert.equal(k.keyword, 'portable filing cabinet');
  assert.equal(k.rank, 1996704);
  assert.equal(k.rankChangeWeekly, -390750);
  assert.equal(k.searchVolume30d, 100);
  // 这一行实测：click_of_90d=-1、search_conversion_rate_d90=-1、conversion_rate=-9999、cpc=0、cpc_range=[0,0]
  assert.equal(k.clickVolume90d, null, 'click_of_90d=-1 → null');
  assert.equal(k.searchConversionRate90d, null, '-1 → null');
  assert.equal(k.conversionRate, null, '-9999 必须被挡住');
  assert.equal(k.cpcExactBid, null, 'cpc=0 且 range=[0,0] → 未采到');
  assert.equal(k.cpcMin, null);
  assert.equal(k.theoreticalAcos90d, null, '-1 → null');
  assert.equal(k.top3Brands, null);
  assert.deepEqual(k.departmentNodeIds, ['490632011', '490881011', '490883011']);
  // 同批另一行有真实值，证明不是"全部置空"蒙对
  const withData = res.keywords.find((x) => x.cpcExactBid !== null && x.cpcExactBid !== 0);
  assert.ok(withData, '应有部分行带真实 CPC');
});

test('category_keywords 的转化率能自校验：sales/click ≡ click_conversion_rate_90d', () => {
  const raw = loadFixture('amazon.category_keywords.3744031');
  const rows = raw.data.map((r) => normalizeKeywordRow(r, {source: 'category_keywords'}));
  const bins = rows[0];
  assert.equal(bins.keyword, 'storage bins');
  assert.equal(bins.searchVolume30d, 566594);
  assert.equal(bins.clickVolume90d, 371163);
  assert.equal(bins.purchaseVolume90d, 23947);
  assert.equal(bins.cpcExactBid, 1.37);
  assert.equal(bins.theoreticalAcos90d, 103.86);
  const derived = Math.round((bins.purchaseVolume90d / bins.clickVolume90d) * 10000) / 100;
  assert.ok(
    Math.abs(derived - bins.clickConversionRate90d) < 0.01,
    `sales/clicks=${derived} 应等于 click_conversion_rate_90d=${bins.clickConversionRate90d}`,
  );
  assert.deepEqual(bins.imagesFromAsin.slice(0, 2), ['B0H3KSXC25', 'B0GH9325VG']);
  assert.equal(bins.departmentNodeIds.length, 8);
  // category_keywords 才有 top3asin 紧凑串；ASIN,点击份额,转化份额
  assert.deepEqual(bins.top3Asins, [
    {asin: 'B0H3KSXC25', clickShare: 7.18, conversionShare: 3.51},
    {asin: 'B0GPS742LV', clickShare: 3.06, conversionShare: 2.07},
    {asin: 'B0FBG5W85J', clickShare: 3.06, conversionShare: 0.83},
  ]);
});

test('keyword_search_results：价格/份额/卖家', () => {
  const res = fromKeywordSearchResults(loadFixture('amazon.keyword_search_results.storage-organizer'), {
    keyword: 'storage organizer',
  });
  assert.equal(res.products.length, 20);
  const p = res.products[0];
  assert.equal(p.asin, 'B08KXKVT4K');
  assert.equal(p.price, 16.49);
  assert.equal(p.monthlySalesVolume, 189737);
  assert.equal(p.monthlySalesShareInTop100, 24.32, '"24.32%" 要解析成 24.32');
  assert.equal(p.brand, 'Vtopmart');
  assert.equal(p.seller, 'Vtopmart Direct');
  assert.equal(p.rating, 4.7);
  assert.equal(p.ratingCount, 49745);
});

test('parseTop3Asin / parseBidArray 两种入参形态', () => {
  assert.deepEqual(parseTop3Asin(['B0H3KSXC25,7.18%,3.51%']), [
    {asin: 'B0H3KSXC25', clickShare: 7.18, conversionShare: 3.51},
  ]);
  assert.deepEqual(parseTop3Asin(null), null);
  assert.deepEqual(parseBidArray([1.08, 1.57]), {min: 1.08, max: 1.57});
  assert.deepEqual(parseBidArray([0, 0]), {min: null, max: null});
  assert.deepEqual(parseBidArray('1.08-1.57'), {min: 1.08, max: 1.57});
  assert.deepEqual(parseBidArray(null), {min: null, max: null});
});

// ---------------------------------------------------------------- 类目族与发现族

test('宽类目搜索：数值是字符串、份额带 %，两种都要正确归一', () => {
  const res = fromCategorySearch(loadFixture('amazon.category_search_from_top_node.1055398'), {
    source: 'category_search_from_top_node',
  });
  assert.equal(res.categories.length, 20);
  const c = res.categories[0];
  assert.equal(c.kind, 'category');
  assert.equal(c.id, '15342981');
  assert.equal(c.name, 'Toilet Paper');
  assert.equal(c.demand.monthlySalesVolume, 4010006);
  assert.equal(c.demand.monthlySalesAmount, 76886529.3);
  assert.equal(c.demand.avgPrice, 33.42, '"33.420000" 字符串 → 33.42');
  assert.equal(c.competition.top3ProductShare, 29.5, '"29.50%" → 29.5');
  assert.equal(c.competition.top3BrandShare, 55);
  assert.equal(c.competition.chinaSellerShare, 21.428571);
  assert.equal(c.competition.amazonOwnedShare, 96.49);
  assert.equal(c.competition.newProduct3mShare, 0.54);
  assert.equal(c.competition.avgStar, 4.53);
  assert.equal(c.competition.avgReviewCount, 19356, '"19355.98" 四舍五入');
  assert.equal(c.provenance.aggregation, 'top100_window');
  assert.deepEqual(validateMarket(c), [], '新类目记录不能有 -1/NaN 泄漏');
});

test('share()：字符串带 % 与纯数字百分数是两套口径，不能混', () => {
  assert.equal(share('29.50%'), 29.5);
  assert.equal(share(29.5), 29.5);
  // 若类目搜索改回数字形态的比例 0.295，pct() 会放大 100 倍；这里按百分数点处理，故意不乘
  assert.equal(share(0.295), 0.295);
  assert.equal(share(null), null);
});

test('search_categories_broadly 与 top_node 同构，可共用归一化', () => {
  const res = fromCategorySearch(loadFixture('amazon.search_categories_broadly.p1'), {
    source: 'search_categories_broadly',
  });
  assert.equal(res.categories.length, 20);
  assert.equal(res.categories[0].id, '15342981');
  assert.equal(res.categories[0].provenance.tool, 'search_categories_broadly');
});

test('category_name_search 只有 node_id + name，没有市场统计', () => {
  const res = fromCategoryNameSearch(loadFixture('amazon.category_name_search.kitchen-storage'));
  assert.equal(res.matches.length, 5);
  assert.deepEqual(res.matches[0], {
    platform: 'amazon',
    nodeId: '9833720011',
    name: 'Food Jars & Canisters',
    raw: res.matches[0].raw,
  });
  assert.match(res.notes, /无市场统计/);
  assert.equal(res.matches[0].monthlySalesVolume, undefined, '不许伪造市场字段');
});

test('低价商城类目：无 node_id、份额字面 0 保留、含物流物理量', () => {
  const res = fromLowPriceCategories(loadFixture('amazon.category_low_price_search.us'));
  assert.equal(res.categories.length, 20);
  const c = res.categories[0];
  assert.equal(c.kind, 'category-low-price');
  assert.equal(c.id, null, '实测行内无 node_id，不许拿名字冒充');
  assert.equal(c.name, 'Rings');
  assert.equal(c.lowPrice.productCount, 42);
  assert.equal(c.lowPrice.monthlySalesVolume, 18913);
  assert.equal(c.category.monthlySalesVolume, 70901);
  assert.equal(c.lowPriceSalesShare, 26.68);
  assert.equal(c.structure.amazonOwnedProductRatio, 0, '商品数量占比的 0 是真实的"没有自营"，保留');
  assert.equal(c.structure.thirdPartySellerProductRatio, 97.22);
  assert.equal(c.structure.newProduct3mRatio, 7.5);
  assert.equal(c.quality.avgPrice, 5.09);
  assert.equal(c.physical.avgWeightLb, 0.09);
  assert.equal(c.physical.avgVolumeCuIn, 13.26);
  assert.match(c.notes, /无 node_id/);
});

test('category_products_extended：多图数组 + 真实 FBA 费', () => {
  const res = fromExtendedProducts(loadFixture('amazon.category_products_extended.3744031'));
  assert.equal(res.products.length, 20);
  const p = res.products[0];
  assert.equal(p.id, 'B0C3QZ7SNF');
  assert.equal(p.price, 11.89);
  assert.equal(p.isFba, true);
  assert.equal(p.fbaFee, 6.09, '该接口给真实 FBA 配送费，可进成本');
  assert.equal(p.fbmDeliveryFee, null, '不走 FBM 时 0 不是"免运费"→ null');
  assert.equal(p.salesPrice, 11.89);
  assert.equal(p.images.length, 7, 'main_image 实测是数组');
  assert.equal(p.mainImage, p.images[0]);
  assert.equal(p.rank, 69);
  assert.equal(p.salesYearly, 489692);
  assert.equal(p.provenance.tool, 'category_products_extended');
});

test('category_products_extended_report：分层快照（m3 全 0 是真实值）', () => {
  const r = fromExtendedReport(loadFixture('amazon.category_products_extended_report.3744031'), {
    nodeId: '3744031',
    rankRange: 1,
  });
  assert.equal(r.rankRange, 1);
  assert.equal(r.productCount, 100);
  assert.equal(r.variationCount, 2006);
  assert.equal(r.monthlySalesVolume, 2678833);
  assert.equal(r.monthlySalesAmount, 61399174.69);
  assert.equal(r.avgPrice, 24.75);
  assert.equal(r.newListings.m3.productCount, 0, '实测近 3 个月无新品进入 Top100，0 是真实的');
  assert.equal(r.newListings.m6.productCount, 5);
  assert.equal(r.ageStructure.over12m.productCount, 89);
  assert.equal(r.delivery.fba.productCount, 88);
  assert.equal(r.delivery.fbm.monthlySalesAmount, 7975926.72);
  assert.equal(r.amazonOwned.productCount, 0);
  assert.equal(r.topBrands[0].brand, 'Cisily');
  assert.equal(r.topBrands[0].monthlySalesVolume, 1687258);
});

test('similar_product_feature：特征份额是百分数字符串', () => {
  const r = fromSimilarFeatures(loadFixture('amazon.similar_product_feature.storage-organizer'), {
    productName: 'storage organizer',
  });
  assert.match(r.sample, /top 20 products/);
  assert.equal(r.features.length, 19);
  assert.equal(r.features[0].feature, 'Stackable Design');
  assert.equal(r.features[0].productCountShare, 20);
  assert.equal(r.features[0].monthlySalesShare, 16.85);
  assert.ok(r.features[0].description.length > 10);
});

test('potential_product：与 product_search 同构，但 provenance 必须记真实工具名', () => {
  const res = fromPotentialProducts(loadFixture('amazon.potential_product.p1'), {name: 'storage organizer'});
  assert.equal(res.products.length, 20);
  assert.equal(res.page, 1);
  assert.equal(res.pageCount, 178);
  const p = res.products[0];
  assert.equal(p.id, 'B0B5DH8499');
  assert.equal(p.price, 24.99);
  assert.equal(p.salesMonthly, 61);
  assert.equal(p.rank, 89229);
  assert.equal(p.provenance.tool, 'potential_product', '否则审计会把它算成 product_search');
  assert.equal(res.provenance.tool, 'potential_product');
});

// ---------------------------------------------------------------- 工具类

test('get_time / common_usage_query：直接包装，不做多余加工', () => {
  const t = fromServerTime(loadFixture('amazon.get_time'));
  assert.equal(t.currentTime, '2026-11-24 18:17:07');
  const u = fromCreditUsage(loadFixture('amazon.common_usage_query'));
  assert.equal(u.creditLeft, 27753);
  assert.equal(fromCreditUsage({data: {credit_left: -1}}).creditLeft, null, '-1 是哨兵');
});

// ---------------------------------------------------------------- 覆盖率闸

// 收藏夹那 5 个接口是写操作，会直接改用户账号，2026-11-27 整体删除，不再计入这张覆盖闸。
test('这些接口名都真实出现在 amazon 适配器源码里（审计脚本按名字统计）', () => {
  const here = fileURLToPath(new URL('.', import.meta.url));
  const dir = join(here, '..', 'platforms', 'amazon');
  // 含 F-008 拆分出的子目录/part 模块：接口名跟着实现走，不能因为拆文件就漏审
  const walkMjs = (d) =>
    readdirSync(d, {withFileTypes: true}).flatMap((e) =>
      e.isDirectory() ? walkMjs(join(d, e.name)) : e.name.endsWith('.mjs') ? [join(d, e.name)] : [],
    );
  const text = walkMjs(dir)
    .sort()
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');
  const tools = [
    'seller_detail',
    'seller_search',
    'seller_search_from_name',
    'product_customers_say',
    'competitor_product_keywords',
    'product_traffic_terms',
    'product_ranking_trend_by_keyword',
    'category_low_price_products',
    'variation_sales_trend',
    'category_voc',
    'category_voc_basedata',
    'product_financial_analysis',
    'global_consumer_preference_analysis',
    'keyword_trend',
    'keyword_extends',
    'keyword_list',
    'keyword_list_from_history',
    'keyword_search_from_name',
    'keyword_search_results',
    'category_keywords',
    'category_name_search',
    'category_search_from_top_node',
    'category_products_extended',
    'category_products_extended_report',
    'category_low_price_search',
    'similar_product_feature',
    'search_categories_broadly',
    'potential_product',
    'product_search_from_history',
    'get_time',
  ];
  // common_usage_query（账户额度）与平台无关，2026-11-27 挪到 platforms/core/usage.mjs
  assert.equal(tools.length, 30);
  assert.ok(
    readFileSync(join(here, '..', 'platforms', 'core', 'usage.mjs'), 'utf8').includes("'common_usage_query'"),
    '额度查询应在 core/usage.mjs',
  );
  for (const t of tools) assert.ok(text.includes(`'${t}'`), `源码里找不到工具名 ${t}`);
});

test('归一化口径回归：int/num 的哨兵行为没被改坏', () => {
  assert.equal(int(-1), null);
  assert.equal(num('-1'), null);
  assert.equal(int('4010006'), 4010006);
});

test('2026-11-27 新接的四个亚马逊工具：类目树 / Top100 / 类目月销走势 / 按名搜品', () => {
  const tree = fromCategoryTree(loadFixture('amazon.category_tree.us'), {site: 'US'});
  assert.ok(tree.categories.length > 10);
  assert.ok(tree.categories.every((c) => c.id && Array.isArray(c.children)));
  assert.ok(tree.categories.some((c) => c.children.length > 0));

  const top = fromCategoryProducts(loadFixture('amazon.category_products.3744031'), {site: 'US'});
  assert.equal(top.products.length, 100);
  assert.equal(top.provenance.tool, 'category_products');
  assert.ok(top.products[0].id && top.products[0].salesMonthly !== null);

  const trend = fromCategoryTrend(loadFixture('amazon.category_trend.3744031'), {nodeId: '3744031', site: 'US'});
  assert.ok(trend.points.length >= 12);
  assert.equal(trend.points[0].period, '2024-11');
  assert.ok(trend.points.every((p) => p.value >= 0));

  const named = fromProductSearchFromName(loadFixture('amazon.product_search_from_name.quilted-laundry-basket'), {
    site: 'US',
  });
  assert.equal(named.products.length, 20);
  assert.equal(named.provenance.tool, 'product_search_from_name');
  // 字段改名：monthly_sale_volume → monthly_sales_volume；star_rating → ratings；review_count → rating_count
  assert.ok(named.products[0].salesMonthly > 0);
  assert.ok(named.products[0].reviewCount > 0);
  assert.ok(named.products[0].star > 0);
});

test('类目走势：接口 2026-12-04 换了返回形状（数字对），文本 / 紧凑文本 / 数字对三种都要读出来，否则 25 额度一次的调用全白花', () => {
  // 当天真跑的原样返回（doc 还写着 "yyyyMM=N" 文本，实际是数字对）
  const pairs = {
    doc: {docKey: 'Array of monthly category trend points; each element is a text of "yyyyMM=N".'},
    data: [202412, 65790, 202501, 63128, 202502, 49954, 202610, 36980, 202611, 40172],
  };
  const a = fromCategoryTrend(pairs, {nodeId: '3735111', site: 'US'});
  assert.deepEqual(a.points.slice(0, 2), [
    {period: '2024-12', value: 65790},
    {period: '2025-01', value: 63128},
  ]);
  assert.equal(a.points.length, 5);
  assert.equal(a.points.at(-1).period, '2026-11');
  // 老形状（文本 "yyyy-MM=N"）与 doc 里写的紧凑文本（"yyyyMM=N"）读出来一样
  const text = {data: ['2024-12=65790', '2025-01=63128', '2025-02=49954', '2026-10=36980', '2026-11=40172']};
  const compact = {data: ['202412=65790', '202501=63128', '202502=49954', '202610=36980', '202611=40172']};
  assert.deepEqual(fromCategoryTrend(text).points, a.points);
  assert.deepEqual(fromCategoryTrend(compact).points, a.points);
  // 数字对也肯认数字字符串；奇数个元素时最后一个落单的不算点；-1 哨兵不算点
  const asStrings = {data: ['202412', '65790', '202501', '63128', '202502']};
  assert.deepEqual(fromCategoryTrend(asStrings).points, a.points.slice(0, 2));
  assert.deepEqual(fromCategoryTrend({data: [202412, 65790, 202501, -1]}).points, [{period: '2024-12', value: 65790}]);
  // 没数据 / 形状不对：0 个点，不崩；data 不是数组才报错
  assert.deepEqual(fromCategoryTrend({data: []}).points, []);
  assert.deepEqual(fromCategoryTrend('No data available.').points, []);
  assert.throws(() => fromCategoryTrend({data: 'No data available.'}), /不是数组/);
});
