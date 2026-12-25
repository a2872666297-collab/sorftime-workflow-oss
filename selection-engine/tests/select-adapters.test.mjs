// select-adapters.test.mjs — 五个平台的选品适配器：用真实回包夹具 + 假的 MCP 端点离线验证。
// 钉的是各平台"接口到底给什么、不给什么"：拿不到的字段如实为 null，绝不拿 0 冒充；
// 以及"没数据的词/节点当空结果、缓存命中不再花调用、网络抖动自动重试"。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv, fakeMcp, fixture} from './_offline.mjs';

const tmp = offlineEnv();
const DAY = '2026-11-27';

/** 工具 → 夹具（可按参数挑）。没登记的工具直接抛错：测试里不许出现意外调用 */
const TOOLS = {
  // 亚马逊
  category_search_from_product_name: () => fixture('amazon.category_name_search.kitchen-storage'),
  category_report: () => fixture('amazon.category_report.3744031'),
  category_keywords: () => fixture('amazon.category_keywords.3744031'),
  potential_product: () => fixture('amazon.potential_product.p1'),
  product_search: () => fixture('amazon.product_search.storage-organizer'),
  product_detail: () => ({
    data: {
      asin: 'B0TEST00001',
      is_fba: true,
      fba_fee: 6.13,
      weight_g: 1850,
      package_size_cm: [30, 20, 12],
      seller_country: 'CN',
      seller_name: 'Shenzhen Test',
    },
  }),
  product_trend: () => ({data: ['202608', 374, '202609', 255, '202610', -1]}),
  keyword_detail: () => fixture('amazon.keyword_detail.storage-organizer'),
  product_sp_ad_structure: () => fixture('amazon.sp_ad_structure.B0F996DMN2'),
  product_traffic_terms: () => fixture('amazon.product_traffic_terms.B0BC8VSWC7'),
  product_ranking_trend_by_keyword: () => fixture('amazon.product_ranking_trend_by_keyword.B0BC8VSWC7'),
  seller_detail: () => fixture('amazon.seller_detail.by-id'),
  seller_search: () => fixture('amazon.seller_search.node3744031'),
  product_customers_say: () => fixture('amazon.product_customers_say.B0BC8VSWC7'),
  product_reviews: () => fixture('amazon.product_reviews.B0BC8VSWC7.negative'),
  patent_search_from_keyword: () => fixture('patent.search_from_keyword.historical'),
  common_usage_query: () => fixture('amazon.common_usage_query'),
  get_time: () => fixture('amazon.get_time'),
  // TikTok Shop
  tiktok_category_search_from_name: () => fixture('tiktok.category_search_from_name.nail-lamp.historical'),
  tiktok_category_search: () => fixture('tiktok.category_search.nail-art'),
  tiktok_product_search: () => fixture('tiktok.product_search.nail-art'),
  tiktok_product_request: () => fixture('tiktok.product_request.historical'),
  tiktok_product_trend: () => fixture('tiktok.product_trend.glitter-kit-monthly'),
  tiktok_category_trend: () => fixture('tiktok.category_trend.nail-art-0'),
  tiktok_category_report: () => fixture('tiktok.category_report.beauty-personal-care'),
  tiktok_author_search_from_name: () => fixture('tiktok.author_search.by-product.1732271343344914974'),
  tiktok_video_search_from_name: () => fixture('tiktok.video_search.by-product.1732271343344914974'),
  // Shopee
  shopee_category_search_from_name: (args) =>
    /s$/i.test(String(args.name)) ? 'No data available.' : fixture('shopee.category_search.tumbler'),
  shopee_category_tree: (args) =>
    args.node_id === '11012819' ? fixture('shopee.category_tree.node-11012819') : fixture('shopee.category_tree.top'),
  shopee_category_trend: (args) =>
    args.trend_index === 'MonthlySalesVolume'
      ? fixture('shopee.category_trend.water-bottles')
      : fixture('shopee.category_trend.water-bottles.top3'),
  shopee_product_search: () => fixture('shopee.product_search.water-bottles'),
  shopee_product_request: () => fixture('shopee.product_request.24279371580'),
  shopee_product_trend: () => fixture('shopee.product_trend.24279371580'),
  shopee_keyword_search: (args) =>
    args.keyword ? fixture('shopee.keyword_search.tumbler') : fixture('shopee.keyword_search.trending'),
  shopee_product_search_from_name: () => fixture('shopee.product_search_from_name.tumbler'),
  shopee_category_report: () => fixture('shopee.category_report.bottles-tumblers'),
  // Walmart
  walmart_category_search_from_name: () => fixture('walmart.category_search.storage-organizer'),
  walmart_category_report_by_node_id: () => fixture('walmart.category_report.file-organizers'),
  walmart_keyword_search_from_name: () => fixture('walmart.keyword_search_from_name.yoga-mat'),
  walmart_keyword_detail: () => fixture('walmart.keyword_detail.yoga-mat'),
  walmart_keyword_list: () => fixture('walmart.keyword_list.rank1-20'),
  walmart_product_detail_by_product_id: () => fixture('walmart.product_detail.5582671626'),
  walmart_product_trend_by_product_id: () => fixture('walmart.product_trend.19400063.sales-volume'),
  walmart_product_traffic_terms: () => fixture('walmart.product_traffic_terms.5582671626'),
  // 重量只在 listing 内容的属性里带单位（"Weight": "3.65 lb"），product_detail.weight 没单位
  walmart_product_content: () => fixture('walmart.product_content.5582671626'),
  walmart_category_report: () => fixture('walmart.category_report.school-supplies'),
  // Temu（类目名搜索大小写敏感：小写回"没数据"，首字母大写才命中）
  temu_category_search_from_name: (args) =>
    args.name === 'Kitchen Organizer' ? fixture('temu.category_search.kitchen-organizer') : 'No data available.',
  temu_category_search: () => fixture('temu.category_search.kitchen-storage'),
  temu_category_request: () => fixture('temu.category_request.1723'),
  temu_product_request: () => fixture('temu.product_request.606597539559600'),
  temu_product_trend: () => fixture('temu.product_trend.606597539559600'),
  temu_category_report: () => fixture('temu.category_report.kitchen-storage'),
};

const calls = fakeMcp((tool, args) => {
  const fn = TOOLS[tool];
  return fn ? fn(args) : undefined;
});
const {createSelectAdapter, SELECT_PLATFORMS} = await import('../programs/select/adapters/index.mjs');
const {validateAdapter} = await import('../programs/select/adapter.mjs');
const {singularize} = await import('../programs/select/adapters/shopee.mjs');
const {startRun, guardedCall, stats} = await import('../platforms/core/budget.mjs');

const cacheRoot = () => mkdtempSync(join(tmp, 'cache-'));
const make = async (platform, site) => {
  startRun({label: `select-adapters-test:${platform}`, maxCalls: 60});
  const a = await createSelectAdapter(platform, {site, cacheRoot: cacheRoot(), day: DAY});
  const check = validateAdapter(a);
  assert.deepEqual(check.errors, [], `${platform} 适配器应过契约校验`);
  return a;
};
const sales = (products) => products.map((p) => p.salesMonthly);
const desc = (xs) => xs.every((v, i) => i === 0 || xs[i - 1] >= v);
const toolCount = (name) => calls.filter((c) => c.tool === name).length;

test('平台直报类目统计（2026-12-15）：completeMarket 只作补充，旧判据字段不动', async () => {
  const cases = [
    ['walmart', 'US', '1229749_1086045_3421561', 100],
    ['shopee', 'SG', '11011338', 500],
    ['temu', 'US', '1723', 320],
    ['tiktok', 'US', '601450', 300],
  ];
  for (const [platform, site, id, window] of cases) {
    const a = await make(platform, site);
    const base = {id, name: 'x', demand: {monthlySalesVolume: 123}, competition: {top3ProductShare: 10}};
    const full = await a.completeMarket({id, name: 'x'}, base);
    assert.equal(full.platformReport.platformExtras.reportWindow, window);
    assert.equal(full.demand.monthlySalesVolume, 123, '旧字段不能被平台报告覆盖');
    assert.equal(full.competition.top3ProductShare, 10, '旧判据字段不能被平台报告覆盖');
    assert.equal(full.platformReportError, undefined);
  }
});

test('五个平台都有选品适配器，都过契约校验；没有适配器的平台报清楚的错', async () => {
  assert.deepEqual([...SELECT_PLATFORMS], ['amazon', 'tiktok', 'shopee', 'walmart', 'temu']);
  for (const [p, site] of [
    ['amazon', 'US'],
    ['tiktok', 'US'],
    ['shopee', 'SG'],
    ['walmart', 'US'],
    ['temu', 'US'],
  ]) {
    assert.equal((await make(p, site)).platform, p);
  }
  await assert.rejects(
    () => createSelectAdapter('mercado', {site: 'MX', cacheRoot: cacheRoot(), day: DAY}),
    /还没有选品适配器/,
  );
  await assert.rejects(
    () => createSelectAdapter('tiktok', {site: 'SG', cacheRoot: cacheRoot(), day: DAY}),
    /TikTok site 必须/,
  );
  await assert.rejects(
    () => createSelectAdapter('shopee', {site: 'US', cacheRoot: cacheRoot(), day: DAY}),
    /Shopee site 必须/,
  );
  await assert.rejects(
    () => createSelectAdapter('walmart', {site: 'CA', cacheRoot: cacheRoot(), day: DAY}),
    /只有美国站/,
  );
});

test('亚马逊：找类目带大盘数据、机会榜与畅销榜各 20 条、单品事实、对手侧四类信号、专利、额度', async () => {
  const a = await make('amazon');
  const seeds = await a.findMarkets({word: 'kitchen storage'});
  assert.equal(seeds.length, 5);
  assert.ok(seeds.every((s) => s.direction === 'kitchen storage' && s.id && s.name));
  const m = await a.getMarket({id: '3744031', name: 'Storage & Organization'});
  assert.equal(m.platform, 'amazon');
  assert.ok(m.demand.monthlySalesVolume > 0 && m.demand.avgPrice > 0);
  const board = await a.listBoard({nodeId: '3744031', term: 'storage organizer', page: 1});
  assert.equal(board.products.length, 20);
  assert.ok(board.pageCount >= 1);
  const best = await a.listBestSellers({
    nodeId: '3744031',
    page: 1,
    priceMin: 15,
    priceMax: 40,
    salesMin: 100,
    salesMax: 3000,
  });
  assert.equal(best.products.length, 20);
  assert.ok(desc(sales(best.products)), '月销榜按月销降序');
  assert.ok(
    calls.some(
      (c) => c.tool === 'product_search' && c.args.month_sale_volume_range_min === 100 && c.args.price_range_min === 15,
    ),
    '月销带与价格带进取数参数',
  );
  const d = await a.getDetail('B0TEST00001');
  assert.equal(d.fulfillmentFee, 6.13);
  assert.equal(d.weightKg, 1.85);
  assert.deepEqual(d.dimsCm, [30, 20, 12]);
  assert.equal(d.sellerName, 'Shenzhen Test');
  assert.deepEqual(
    await a.getTrend('B0TEST00001'),
    [
      {period: '2026-08', sales: 374},
      {period: '2026-09', sales: 255},
    ],
    '-1 哨兵不进走势',
  );
  const kw = await a.keywordDetail('storage organizer');
  assert.equal(typeof kw.keywords.cpc, 'number');
  const sg = await a.signals({id: 'B0F996DMN2', keyword: 'storage organizer', sellerName: 'X'});
  assert.ok(sg.ads.keywordCount >= 0 && sg.traffic.count >= 0);
  assert.ok((await a.checkPatent('storage organizer')).riskLevel !== undefined);
  assert.ok((await a.credits()).creditLeft !== undefined);
  assert.equal(a.labels.id, 'ASIN');
  assert.equal(a.caps.opportunityBoard, true);
});

test('缓存：同一个取数第二次不再发请求；榜单按天分桶，换一天才算新数据', async () => {
  const a = await make('amazon');
  const before = toolCount('product_search');
  await a.listBestSellers({nodeId: '3744031', page: 2});
  const after = toolCount('product_search');
  await a.listBestSellers({nodeId: '3744031', page: 2});
  assert.equal(toolCount('product_search'), after, '同一天同一页：命中缓存');
  assert.equal(after, before + 1);
});

test('TikTok Shop：没有机会榜；畅销榜按月销降序、行上带所属节点；单品没有重量/履约费就给 null；月度走势', async () => {
  const a = await make('tiktok');
  assert.equal(a.caps.opportunityBoard, false);
  assert.equal(a.caps.adData, false);
  assert.equal(a.caps.subCategoryRank, false);
  const seeds = await a.findMarkets({word: 'nail lamp'});
  assert.deepEqual(
    seeds.slice(0, 3).map((s) => s.id),
    ['852112', '824336', '601591'],
  );
  const m = await a.getMarket({id: '852112', name: 'Nail Art Decoration & Accessories'});
  assert.equal(m.platform, 'tiktok');
  assert.equal(typeof m.competition.top10ProductShare, 'number');
  assert.equal(m.competition.top3ProductShare, null, 'TikTok 只有 Top10，没有 Top3');
  const best = await a.listBestSellers({nodeId: '852112', page: 1});
  assert.equal(best.products.length, 20);
  assert.ok(desc(sales(best.products)), '畅销榜首页月销单调下降');
  assert.ok(
    best.products.every((p) => p.subCategories[0].nodeId === '852112'),
    '按节点拉的行都标上所属节点',
  );
  const d = await a.getDetail('1732432650496873246');
  assert.equal(d.sellerName, 'Yechi hot orders');
  assert.equal(d.shippingOrigin, '本土');
  assert.equal(d.weightKg, null);
  assert.equal(d.fulfillmentFee, null);
  const trend = await a.getTrend('1732271343344914974');
  assert.equal(trend.length, 8);
  assert.deepEqual(trend[0], {period: '2026-04', sales: 1648});
  assert.ok(a.boardNote.includes('没有机会榜'));
});

test('Shopee：类目大盘逐维度取最新点（Top3 占比是百分数点，不被放大 100 倍）；畅销榜带回总页数；月销量取累计销量的月末差', async () => {
  const a = await make('shopee');
  assert.equal(a.currency, 'SGD');
  assert.equal(a.labels.currency, 'S$');
  const seeds = await a.findMarkets({word: 'tumbler'});
  assert.deepEqual(
    seeds.map((s) => s.id),
    ['11011338', '11012052', '11011337'],
  );
  const m = await a.getMarket({id: '11012052', name: 'Water Bottles'});
  assert.equal(m.platform, 'shopee');
  assert.equal(m.competition.top3ProductShare, 8.2);
  const idx = calls.filter((c) => c.tool === 'shopee_category_trend').map((c) => c.args.trend_index);
  assert.deepEqual(idx, ['MonthlySalesVolume', 'AveragePrice', 'Top3ProductSalesVolumeRatio'], '三个维度 = 三次调用');
  const best = await a.listBestSellers({nodeId: '11012052', page: 1});
  assert.equal(best.products.length, 20);
  assert.equal(best.pageCount, 25);
  assert.ok(desc(sales(best.products)));
  const d = await a.getDetail('24279371580');
  assert.equal(d.shopLocType, '跨境店');
  assert.equal(d.fulfillmentFee, null);
  const trend = await a.getTrend('24279371580');
  assert.ok(trend.length >= 2 && trend.every((p) => /^\d{4}-\d{2}$/.test(p.period)), '按月');
  assert.ok(
    trend.every((p) => p.sales > 0),
    '月销量 = 累计销量的月末差，是正数（滚动 30 天值按月求和会大出几十倍）',
  );
  assert.ok(trend.at(-1).sales < 5000);
});

test('Walmart：畅销榜与类目大盘共用同一份 Top100；只有一页；关键词有搜索量没有 CPC；WFS 费用回 0 当没采到', async () => {
  const a = await make('walmart');
  assert.equal(a.salesPaging, 'single');
  assert.equal(a.pageSize, 100);
  const seeds = await a.findMarkets({word: 'storage organizer'});
  assert.equal(seeds.length, 3);
  const id = '1229749_7431192_3406177';
  const m = await a.getMarket({id, name: 'File Organizers in Desk & Workspace Organizers'});
  assert.equal(m.platform, 'walmart');
  assert.equal(typeof m.demand.monthlySalesVolume, 'number');
  assert.equal(typeof m.competition.top3ProductShare, 'number');
  const best = await a.listBestSellers({nodeId: id, page: 1});
  assert.equal(best.products.length, 100);
  assert.deepEqual(
    await a.listBestSellers({nodeId: id, page: 2}),
    {products: [], pageCount: 1},
    'Top100 一次回全部，没有第二页',
  );
  assert.equal(toolCount('walmart_category_report_by_node_id'), 1, '大盘与畅销榜共用同一份回包，只调一次');
  const kws = await a.listKeywords(id);
  assert.ok(kws.length > 0 && kws.every((k) => k.searchVolume !== undefined && k.cpc === null));
  const kw = await a.keywordDetail('yoga mat');
  assert.equal(kw.keywords.cpc, null);
  assert.equal(typeof kw.keywords.monthlySearchVolume, 'number');
  const hot = await a.listHotKeywords();
  assert.equal(hot.length, 20);
  const d = await a.getDetail('5582671626');
  assert.equal(d.platformFulfilled, true, 'shipedby = WFS');
  assert.equal(d.fulfillmentFee, null, 'wfs_fee 回 0 = 没给，不当免费履约');
  // 2026-12-01：product_detail.weight 没单位（实测全 0）→ 不当 kg；带单位的重量在 listing 内容属性里
  assert.ok(Math.abs(d.weightKg - 1.6556) < 0.001, `3.65 lb → ${d.weightKg} kg`);
  assert.equal(d.weightRaw, 0, 'detail 那一列原值留着备查，但不参与换算');
  assert.equal(d.weightSource.startsWith('listing 内容属性'), true);
  assert.ok(
    (await a.getTrend('19400063')).every((p) => /^\d{4}-\d{2}$/.test(p.period)),
    '日点按月汇总',
  );
  const sg = await a.signals({id: '5582671626'});
  assert.equal(typeof sg.traffic.count, 'number');
  assert.equal(sg.ads, null, 'Walmart 没有广告结构接口');
});

test('Temu：类目名搜索大小写敏感，小写没命中自动按首字母大写再试一次，两种写法都缓存；窗口口径只有 Top10', async () => {
  const a = await make('temu');
  const seeds = await a.findMarkets({word: 'kitchen organizer'});
  assert.deepEqual(
    seeds.map((s) => s.id),
    ['1723', '7219', '1769'],
  );
  const names = calls.filter((c) => c.tool === 'temu_category_search_from_name').map((c) => c.args.name);
  assert.deepEqual(names, ['kitchen organizer', 'Kitchen Organizer']);
  await a.findMarkets({word: 'kitchen organizer'});
  assert.equal(toolCount('temu_category_search_from_name'), 2, '没命中的写法也缓存，不重复花调用');
  const m = await a.getMarket({id: '1723', name: 'Kitchen Storage & Organization'});
  assert.equal(m.competition.top10ProductShare, 34.26);
  assert.equal(m.competition.top3ProductShare, null);
  const best = await a.listBestSellers({nodeId: '1723', page: 1});
  assert.equal(best.products.length, 20);
  assert.ok(desc(sales(best.products)));
  const d = await a.getDetail('606597539559600');
  assert.equal(d.managedType, '全托管');
  assert.equal(d.weightKg, null);
  assert.deepEqual(
    await a.getTrend('606597539559600'),
    [
      {period: '2026-10', sales: 9000},
      {period: '2026-11', sales: 34100},
    ],
    'null 的月份跳过，不补 0',
  );
});

test('额度守卫：网络抖动自动重试且只记一次调用；每次重试都进台账', async () => {
  let attempts = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    attempts += 1;
    if (attempts === 1) throw new TypeError('fetch failed', {cause: {code: 'ECONNRESET'}});
    return original(url, init);
  };
  startRun({label: 'retry-test', maxCalls: 3});
  const res = await guardedCall('get_time', {});
  globalThis.fetch = original;
  assert.ok(res?.data?.current_time, '重试后拿到回包');
  assert.equal(attempts, 2);
  assert.equal(stats().calls, 1, '重试不占调用上限');
  assert.equal(stats().failed, 0);
  const ledger = readFileSync(join(tmp, 'call-ledger.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l.includes('"tool":"get_time"'));
  assert.equal(ledger.length, 2, '第一次失败（带 retry 标记）与第二次成功都进台账');
  assert.ok(ledger.some((l) => JSON.parse(l).retry === 1 && JSON.parse(l).ok === false));
  assert.ok(ledger.some((l) => JSON.parse(l).ok === true && JSON.parse(l).retries === 1));
  assert.ok(existsSync(join(tmp, 'demo_raw.jsonl')), '成功的那次照常留痕（指到临时目录，没碰正式 demo_raw.jsonl）');
});

test('Shopee：类目走势是周点，必须折成月点；有类目名才搜词，没名字不许编词', async () => {
  const a = await make('shopee', 'SG');
  assert.equal(a.caps.categoryTrend, true);
  assert.equal(a.caps.keywords, true);
  assert.equal(a.caps.keywordCpc, false, '没有转化率就声明 keywordCpc 会去算算不了的每单广告费');
  const t = await a.getCategoryTrend('11011338');
  assert.equal(t.basis, 'weekly-last-of-month');
  assert.ok(t.points.length >= 8, `折出来的月点太少：${t.points.length}`);
  assert.ok(
    t.points.every((p) => /^\d{4}-\d{2}$/.test(p.period) && Number.isFinite(p.value)),
    '每个点都要有 YYYY-MM 的期和数值',
  );
  const periods = t.points.map((p) => p.period);
  assert.equal(new Set(periods).size, periods.length, '同一个月只能出现一次');
  assert.deepEqual([...periods].sort(), periods, '月份升序');
  const rows = await a.listKeywords('11011338', 'tumbler');
  assert.ok(rows.length > 0, '给了类目名就能拿到词');
  assert.ok(
    rows.every((r) => typeof r.keyword === 'string' && r.keyword && Number.isFinite(r.searchVolume)),
    '词行必须带 searchVolume，否则流程的 volumeOf 会把它当没采到',
  );
  assert.deepEqual(await a.listKeywords('11011338', null), [], '没有类目名就返回空，不编词');
});

test('Shopee：方向词改用平台自己的热搜榜（拿亚马逊方向词搜 Shopee 类目会全不命中）', async () => {
  const a = await make('shopee', 'SG');
  const hot = await a.listHotKeywords();
  assert.ok(hot.length >= 10, `热搜榜词太少：${hot.length}`);
  assert.equal(hot[0], 'Air purifier', '按月搜索量降序，第一条就是最大的词');
  assert.ok(
    hot.every((k) => typeof k === 'string' && k.trim().length > 0),
    '词必须是非空字符串',
  );
});

test('Amazon：评论原文与摘要各走一条路；卖家画像回答"大卖瓜分还是散户混战"', async () => {
  const a = await make('amazon', 'US');
  const rv = await a.getReviews('B0BC8VSWC7');
  assert.ok(rv.analysis, '摘要照旧保留');
  assert.ok(rv.raw, '原文也要拿到');
  assert.equal(rv.raw.count, 94, '负面评论原文一次回 94 条（真实回包）');
  assert.ok(rv.raw.lowStarCount > 0, '要有 ≤3 星的条目');
  assert.ok(
    rv.raw.reviews.every((r) => r.title || r.body),
    '每条至少有标题或正文',
  );
  const sp = await a.sellerProfile('3744031');
  assert.ok(sp.total > 0, `卖家数应大于 0：${sp.total}`);
  assert.equal(typeof sp.chinaShareOfSellers, 'number', '中国卖家占比要能算出来（按家数）');
  assert.ok(sp.top.length > 0 && sp.top[0].name, '头部卖家要有名字');
  assert.ok(sp.source.includes('seller_search'), '口径要写清楚数据来源');
});

test('TikTok：对手侧信号走内容侧（达人/视频/播放样本），没有广告与自然排名就如实为 null', async () => {
  const a = await make('tiktok', 'US');
  assert.equal(a.caps.signals, true);
  const sg = await a.signals({id: '1732271343344914974', keyword: 'glitter'});
  assert.equal(sg.platform, 'tiktok');
  assert.equal(sg.ads, null, 'TikTok 没有广告结构数据');
  assert.equal(sg.rank, null, 'TikTok 没有自然排名数据');
  assert.ok(sg.content, '必须有内容侧信号');
  assert.equal(sg.content.creators, 20, '按商品查到 20 个带货达人（真实回包）');
  assert.equal(sg.content.videos, 20, '按商品查到 20 条相关视频（真实回包）');
  assert.equal(typeof sg.content.sampleSufficient, 'boolean', '样本够不够要明说');
});

test('Shopee：按名字搜已经恢复，盘同款（无节点）走 searchProducts 能拿到价格/月销', async () => {
  const a = await make('shopee', 'SG');
  const rows = await a.searchProducts({keyword: 'tumbler', page: 1});
  assert.ok(rows.length >= 10, `按名搜应该返回一页商品：${rows.length}`);
  const first = rows[0];
  assert.ok(first.id, '要有商品 ID');
  assert.ok(Number.isFinite(Number(first.price)) && Number(first.price) > 0, '要有售价');
  assert.ok(Number.isFinite(Number(first.salesMonthly)) && Number(first.salesMonthly) > 0, '要有月销（salesMonthly）');
});

test('Shopee：类目树展开——一级带二级、单点取子类；垂类展开不再逐词猜类目名', async () => {
  const a = await make('shopee', 'SG');
  const tops = await a.topCategories();
  assert.ok(tops.length >= 20, `一级类目太少：${tops.length}`);
  assert.ok(
    tops.every((t) => t.id && t.name && t.children.length > 0),
    '每个一级类目都要带二级',
  );
  const women = tops.find((t) => t.id === '11012819');
  assert.ok(women, '女装一级类目要在树里');
  assert.equal(women.children[0].name, 'Tops');
  const kids = await a.categoryChildren('11012819');
  assert.equal(kids.length, 18);
  assert.deepEqual(kids[1], {id: '11027710', name: 'Dresses'});
});

test('Shopee：类目搜索挑词形，复数没命中就用单数重试一次，方向词仍保留原样', async () => {
  const a = await make('shopee', 'SG');
  const seeds = await a.findMarkets({word: 'tumblers'});
  assert.ok(seeds.length > 0, '复数没命中后应该用单数重试并命中');
  assert.equal(seeds[0].direction, 'tumblers', '方向词保留热词原样，不拿单数冒充');
});

test('Shopee 去复数规则：只做词形退化，不动语义', () => {
  assert.equal(singularize('water bottles'), 'water bottle');
  assert.equal(singularize('phone cases'), 'phone case');
  assert.equal(singularize('storage boxes'), 'storage box');
  assert.equal(singularize('accessories'), 'accessory');
  assert.equal(singularize('glass'), 'glass', '本身不是复数就不动');
  assert.equal(singularize(''), '');
});

test('TikTok：类目走势取 trend_index=0 的周点，折成月点后足够 flow 判涨跌', async () => {
  const a = await make('tiktok', 'US');
  assert.equal(a.caps.categoryTrend, true);
  const t = await a.getCategoryTrend('852112');
  assert.equal(t.metric, 'MonthlySalesCount', '取的是 trend_index=0（月销量）');
  assert.equal(t.basis, 'weekly-last-of-month');
  assert.ok(t.points.length >= 6, `月点不足 6 个，flow 会判「判断不了」：${t.points.length}`);
  assert.ok(t.points.every((p) => /^\d{4}-\d{2}$/.test(p.period) && Number.isFinite(p.value)));
  const periods = t.points.map((p) => p.period);
  assert.deepEqual([...periods].sort(), periods, '月份升序');
});

test('summarizeAds：嵌套回包 / 扁平行 / 已汇总对象三种输入都读得出数（2026-12-07 修：嵌套被读成 0 词）', async () => {
  const {summarizeAds} = await import('../programs/select/adapters/amazon.mjs');
  const nested = {
    doc: {},
    data: [
      {
        asin: 'B0H6FGRGKW',
        campaigns: [
          {
            campaignId: 'C1',
            ad_groups: [
              {
                adid: 'G1',
                first_record_time: '2026-11-09',
                last_record_time: '2026-12-07',
                keywords: ['portafilter', 'espresso station'],
              },
            ],
          },
          {campaignId: 'C2', ad_groups: [{adid: 'G2', keywords: ['tamper station']}]},
        ],
      },
    ],
  };
  const a = summarizeAds(nested);
  assert.equal(a.records, 3);
  assert.equal(a.keywordCount, 3);
  assert.equal(a.campaignCount, 2);
  assert.deepEqual(a.sample.sort(), ['espresso station', 'portafilter', 'tamper station']);
  const flat = summarizeAds({
    data: [
      {asin: 'B0X', keyword: 'a', campaign_id: 'C1', ad_group_id: 'G1'},
      {asin: 'B0X', keyword: 'a', campaign_id: 'C1', ad_group_id: 'G2'},
    ],
  });
  assert.equal(flat.keywordCount, 1, '同一个词在两个组里只算一个词');
  assert.equal(flat.records, 2);
  assert.equal(
    summarizeAds({records: 9, keywordCount: 4, campaignCount: 2}).keywordCount,
    4,
    '汇总对象原样透传，不重读成 0',
  );
  assert.deepEqual(summarizeAds('No relevant data.'), {records: 0, keywordCount: 0, campaignCount: 0, sample: []});
});

test('Shopee 主词明细（2026-12-09）：深挖认的 keywordDetail 接上了，形状和别的平台一致；点击价回 0 读成"没采到"', async () => {
  // 以前这个方法叫 getKeywordDetail，深挖流程只认 keywordDetail，名字对不上，Shopee 的主词在深挖里一直取不到
  const a = await make('shopee', 'SG');
  const rec = await a.keywordDetail('tyeso tumbler');
  assert.equal(rec.keyword, 'tyeso tumbler');
  assert.equal(rec.searchVolume, 7694);
  assert.equal(rec.keywords.monthlySearchVolume, 7694);
  assert.equal(rec.keywords.cpc, null, '夹具里点击价是 0：读成没采到，不拿 0 去算广告费');
  assert.equal(rec.keywords.purchaseCvr, null, 'Shopee 不给转化率：留空，不编');
  assert.equal(rec.productCount, 190);
  assert.match(rec.note, /算不出/);
  assert.equal(await a.keywordDetail(''), null);
  // 老名字还认，指向同一个实现
  assert.equal((await a.getKeywordDetail('tyeso tumbler')).keyword, 'tyeso tumbler');
});
