// Walmart 适配器回归测试 —— 断言值全部来自 2026-11-24 真实调用抓到的夹具，
// 不是手写期望。夹具变了或映射改坏了，这里必须红。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {fromTop100, parseNodeTree, parseCategorySearch, concentrationBand} from '../platforms/walmart/market.mjs';
import {fromProductSearch, badgesOf, productSignals} from '../platforms/walmart/product.mjs';
import {parseFlatSeries, seriesSummary} from '../platforms/walmart/trend.mjs';
import {fromKeywordDetail, KEYWORD_EVIDENCE_LIMITS} from '../platforms/walmart/keyword.mjs';
import * as walmart from '../platforms/walmart/index.mjs';
import {CAPABILITIES, validateMarket, coverage} from '../platforms/core/schema.mjs';

const fx = (name) =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL(`../platforms/walmart/fixtures/${name}.json`, import.meta.url)), 'utf8'),
  );

test('能力声明：market/product/trend，且明确不声明 keyword（无 CPC/转化）', () => {
  const caps = walmart.capabilities();
  // 2026-11 补接的接口新增 keywordDiscovery/seller；仍不声明 keyword
  // 收藏夹接口是写操作（会改账号），2026-11-27 整体删除 → 不再声明 watchlist。
  for (const c of ['market', 'product', 'trend', 'keywordDiscovery', 'seller']) assert.ok(caps.includes(c), '缺 ' + c);
  assert.ok(!caps.includes('keyword'), 'walmart_keyword_detail 无 CPC/点击/转化，不能声明 keyword');
  assert.ok(!caps.includes('watchlist'), '收藏夹接口已删除，不许再声明 watchlist');
  for (const c of caps) assert.ok(CAPABILITIES.includes(c), '未定义的能力: ' + c);
  assert.match(walmart.notes, /keyword_detail/);
});

test('category_search_from_name 只给 node_id + category_name，没有任何市场统计', () => {
  const seeds = parseCategorySearch(fx('walmart.category_search.storage-organizer'));
  assert.equal(seeds.length, 3);
  assert.deepEqual(seeds[0], {nodeId: '1229749_1086045_3421561', name: 'Shop All School Supplies in School Supplies'});
  for (const s of seeds) assert.deepEqual(Object.keys(s).sort(), ['name', 'nodeId']);
});

test('category_report Top100 → marketRecord：真实聚合值 + 派生标注', () => {
  const rows = fx('walmart.category_report.file-organizers');
  assert.equal(rows.data.length, 100, '实测 category_report_by_node_id 返回 100 行商品');
  const rec = fromTop100(rows);
  assert.equal(rec.platform, 'walmart');
  assert.equal(rec.id, '1229749_7431192_3406177', 'node_id 由 node_tree 反推');
  assert.equal(rec.name, 'File Organizers in Desk Organization');
  // 需求侧（Top100 窗口聚合）
  assert.equal(rec.demand.monthlySalesVolume, 32110);
  assert.equal(rec.demand.monthlySalesAmount, 360656.83);
  assert.equal(rec.demand.avgPrice, 17.05);
  assert.equal(rec.demand.productCount, null, '平台不给类目商品总数，必须 null');
  assert.equal(rec.demand.avgListingDays, null);
  // 集中度（Top100 口径）
  assert.equal(rec.competition.top3ProductShare, 59.42);
  assert.equal(rec.competition.top3BrandShare, 84.48);
  assert.equal(rec.competition.top3SellerShare, 87.75);
  assert.equal(rec.competition.brandCount, 57);
  assert.equal(rec.competition.sellerCount, 56);
  assert.equal(rec.competition.avgStar, 4.45);
  assert.equal(rec.competition.avgReviewCount, 265);
  // 价格分布；利润分布不存在 → null
  assert.equal(rec.economics.priceMin, 1.64);
  assert.equal(rec.economics.priceMax, 46.9);
  assert.equal(rec.economics.profitAvg, null, '利润分布是 amazon 专属字段，walmart 不许编');
  // 质量面 walmart 完全没有来源
  assert.equal(rec.quality.returnRate, null);
  assert.equal(rec.quality.conversionRate, null);
  assert.equal(rec.provenance.aggregation, 'top100_window');
  assert.equal(rec.provenance.args.node_id, '1229749_7431192_3406177');
  // 契约校验
  assert.deepEqual(validateMarket(rec), []);
  const cov = coverage(rec);
  assert.deepEqual(cov.missing.sort(), ['ads', 'profit', 'quality']);
  assert.equal(cov.ratio, 3 / 6, '需求/价格/竞争三面有真值');
});

test('非法 node_id / 空数组必须报错，不能返回空记录', () => {
  assert.throws(() => fromTop100('no relevant data'), /非数组/);
  assert.throws(() => fromTop100({data: []}), /空数组/);
  assert.throws(() => fromTop100({data: 'oops'}), /非数组/);
});

test('node_tree 解析：扁平四元组重复；空数组 → taxonomy null', () => {
  const rows = fx('walmart.category_report.file-organizers').data;
  const tree = parseNodeTree(rows[0].node_tree);
  assert.equal(tree.levels.length, 1, '7 天重复同一类目，去重后 1 级');
  assert.equal(tree.subCategory.nodeId, '1229749_7431192_3406177');
  assert.equal(tree.subCategory.rank, 1);
  const empty = parseNodeTree([]);
  assert.equal(empty.subCategory, null);
  assert.deepEqual(empty.levels, []);
});

test('product_search_from_name → productRecord 数组', () => {
  const res = fromProductSearch(fx('walmart.product_search.storage-organizer'));
  assert.equal(res.count, 20);
  assert.equal(res.products.length, 20);
  const p = res.products[0];
  assert.equal(p.platform, 'walmart');
  assert.equal(p.id, '5582671626');
  assert.equal(p.parentId, '2EJKHCE8R0DD', '父体与自身不同 → 保留父体');
  assert.equal(p.price, 23.69, '"$23.69" 必须去掉美元符号');
  assert.equal(p.salesMonthly, 386);
  assert.equal(p.salesMonthlyAmount, 9144.34);
  assert.equal(p.brand, 'livhil');
  assert.equal(p.buyboxSeller, 'YRS Your Ready Shop', 'walmart 单 listing 单一卖家');
  assert.equal(p.star, 4.5);
  assert.equal(p.reviewCount, 775);
  assert.equal(p.listPrice, null, '无 list_price 字段');
  assert.equal(p.onlineDate, null, 'first_reviews_date 是首评日不是上架日');
  assert.equal(p.taxonomy, null, '该商品 node_tree 为空数组 → 不许造类目');
  assert.deepEqual(productSignals({shipedby: 'WFS', wfs_fee: 0, weight: 0}), {wfs: 'WFS', wfsFee: 0, weight: 0});
});

test('badgesOf：只有实测布尔位 + label 数组，没有就 null', () => {
  assert.equal(badgesOf({popular_pick: false, label: [], clearance: false}), null);
  assert.deepEqual(badgesOf({popular_pick: true, clearance: true, label: []}), ['Popular pick', 'Clearance']);
});

test('趋势：裸扁平数组 [date,value,...]，日期 "YYYY-MM-DD"、数值是字符串', () => {
  const raw = fx('walmart.product_trend.19400063.sales-volume');
  assert.ok(Array.isArray(raw), 'trend 回包没有 {doc,data} 包裹，是裸数组');
  const points = parseFlatSeries(raw);
  assert.equal(points.length, 365, '730 项 = 365 个日度点');
  assert.deepEqual(points[0], {date: '2025-11-24', value: 3570});
  assert.deepEqual(points[points.length - 1], {date: '2026-11-23', value: 12320});
  const s = seriesSummary(points);
  assert.equal(s.latest, 12320);
  assert.equal(s.latestDate, '2026-11-23');
  assert.equal(s.min, 3210);
  assert.equal(s.max, 18600);
  assert.equal(s.avg, 14034.75);
  assert.ok(Math.abs(s.changePct - 245.1) < 0.01, `区间变化应 245.1%，实际 ${s.changePct}`);
  assert.throws(() => parseFlatSeries([1, 2, 3]), /奇数/);
  // 2026-12-07 起的真跑回包多套了一层 {doc, data: {code: 0, data: [...]}}（夹具是 2026-12-08 的原始回包）。
  // 只认裸数组的那一版解析器把之后的走势全读成了"取数失败"——回包形状变了，解析器不认，就等于数据凭空丢了
  const enveloped = fx('walmart.product_trend.20791063978.sales-volume');
  const pts = parseFlatSeries(enveloped);
  assert.equal(pts.length, 79);
  assert.equal(pts[0].date, '2026-09-21');
  assert.equal(pts[0].value, 8);
  // {doc, data: [...]} 的形状也照认
  assert.deepEqual(parseFlatSeries({doc: {}, data: ['2026-01-01', '5']})[0], {date: '2026-01-01', value: 5});
  // 认不出的形状照旧抛错（不静默错读），报错里说清见过哪几种形状
  assert.throws(() => parseFlatSeries({doc: {}, data: {code: 0, values: {a: 1}}}), /没认出回包形状/);
});

test('keyword_detail 只有需求侧，没有 CPC/转化 → 证据对象显式 null', () => {
  const ev = fromKeywordDetail(fx('walmart.keyword_detail.yoga-mat'));
  assert.equal(ev.monthlySearchVolume, 217763);
  assert.equal(ev.weeklyRank, 345);
  assert.equal(ev.productCount, 823);
  assert.equal(ev.firstPageAvgPrice, 16.47);
  assert.equal(ev.firstPageAvgReviews, 302.3);
  assert.equal(ev.firstPageAvgStar, 4.57);
  assert.equal(ev.cpc, null);
  assert.equal(ev.clickConversionRate, null);
  assert.equal(ev.purchaseCvr, null);
  assert.equal(ev.acosDerived, null);
  assert.equal(ev.limitation, KEYWORD_EVIDENCE_LIMITS);
  assert.ok(!('search_volume' in ev), '原始 snake_case 只留在 raw 里');
  const caps = walmart.capabilities();
  assert.ok(!caps.includes('keyword') && !caps.includes('ads'), '没有广告侧数据就不能声明 keyword/ads');
});

test('梯度档位：null 不参与', () => {
  assert.equal(concentrationBand(59.42), 'high');
  assert.equal(concentrationBand(60), 'very-high');
  assert.equal(concentrationBand(null), null);
});
