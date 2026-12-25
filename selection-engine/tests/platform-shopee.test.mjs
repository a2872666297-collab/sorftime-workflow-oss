// Shopee 适配器回归测试 —— 断言值全部来自 2026-11-24 真实调用抓到的夹具。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {fromCategoryTrend, SHOPEE_CURRENCY, TREND_METRIC_MAP} from '../platforms/shopee/market.mjs';
import {fromProductSearch, shopSignals, parseBsrCategory} from '../platforms/shopee/product.mjs';
import {parseShopeeSeries, seriesSummary, formatShopeeDate} from '../platforms/shopee/trend.mjs';
import * as shopee from '../platforms/shopee/index.mjs';
import {CAPABILITIES, validateMarket, coverage} from '../platforms/core/schema.mjs';

const fx = (name) =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL(`../platforms/shopee/fixtures/${name}.json`, import.meta.url)), 'utf8'),
  );

test('能力声明：market/product/trend，无 keyword（无 CPC/转化）', () => {
  const caps = shopee.capabilities();
  // 2026-11 补接的接口新增 keywordDiscovery/seller（不同语义的能力名），
  // 但**仍然不声明 keyword**——因为没有 CPC/点击/转化。
  // 收藏夹接口是写操作（会改账号），2026-11-27 整体删除 → 不再声明 watchlist。
  for (const c of ['market', 'product', 'trend', 'keywordDiscovery', 'seller']) assert.ok(caps.includes(c), '缺 ' + c);
  assert.ok(!caps.includes('keyword'), '无 CPC/转化 → 不声明 keyword');
  assert.ok(!caps.includes('watchlist'), '收藏夹接口已删除，不许再声明 watchlist');
  for (const c of caps) assert.ok(CAPABILITIES.includes(c), '未定义的能力: ' + c);
  // 2026-12-15：新接了 shopee_category_report（平台直报 Top500 统计），只给 market 类目体检单列，
  // 选品适配器的大盘仍走 shopee_category_trend；notes 要说清这条，别再写"没有市场快照"
  assert.match(shopee.notes, /shopee_category_report/);
  assert.match(shopee.notes, /选品适配器的大盘仍从 `shopee_category_trend` 取/);
});

test('category_search_from_name 只给 node_id + category_name', () => {
  const rows = fx('shopee.category_search.tumbler').data;
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], {node_id: '11011338', category_name: 'Bottles & Tumblers'});
  assert.deepEqual(Object.keys(rows[0]).sort(), ['category_name', 'node_id']);
});

test('category_trend 是扁平交错数组：日期整数 YYYYMMDD、值是数字', () => {
  const raw = fx('shopee.category_trend.water-bottles');
  assert.equal(typeof raw.doc._note, 'string', 'doc 只有一句 _note，没有逐字段说明');
  assert.equal(raw.data.length, 208, '104 个月点 × 2');
  const points = parseShopeeSeries(raw);
  assert.equal(points.length, 104);
  assert.deepEqual(points[0], {date: '2024-12-01', value: 26077});
  assert.deepEqual(points[points.length - 1], {date: '2026-11-22', value: 20691});
  assert.equal(formatShopeeDate(20241201), '2024-12-01');
  assert.equal(formatShopeeDate('2024-12-01'), null, '认证不出的格式，不猜');
  assert.throws(() => parseShopeeSeries([1, 2, 3]), /奇数/);
  const s = seriesSummary(points);
  assert.equal(s.latest, 20691);
  assert.equal(s.latestDate, '2026-11-22');
  assert.ok(s.changePct < 0, '这条真实序列是下滑的');
});

test('单维趋势 → marketRecord：只填拿到的维度，其余 null', () => {
  const rec = fromCategoryTrend({
    nodeId: '11012052',
    name: 'Water Bottles',
    site: 'SG',
    entries: [{index: 'MonthlySalesVolume', raw: fx('shopee.category_trend.water-bottles')}],
  });
  assert.equal(rec.platform, 'shopee');
  assert.equal(rec.id, '11012052');
  assert.equal(rec.name, 'Water Bottles');
  assert.equal(rec.currency, 'SGD');
  assert.equal(rec.locale, 'SG');
  assert.equal(rec.demand.monthlySalesVolume, 20691, '取最新点');
  assert.equal(rec.demand.avgPrice, null, '没拉 AveragePrice 维度就 null');
  assert.equal(rec.demand.monthlySalesAmount, null);
  assert.equal(rec.competition.top3ProductShare, null, '没拉 Top3 维度就 null');
  assert.equal(rec.quality.returnRate, null);
  assert.equal(rec.economics.profitAvg, null);
  assert.equal(rec.trendSeries.MonthlySalesVolume.length, 104, '原始序列旁挂保留');
  assert.equal(rec.provenance.args.trend_index.length, 1);
  assert.deepEqual(validateMarket(rec), []);
  assert.deepEqual(coverage(rec).got, ['demand']);
});

test('维度映射：文档枚举 Top3/AveragePrice 能落到右字段（构造序列，仅验证映射，不是真实回包）', () => {
  const rec = fromCategoryTrend({
    nodeId: '11012052',
    site: 'SG',
    entries: [
      {index: 'Top3ProductSalesVolumeRatio', raw: {data: [202601, 30, 202602, 31.5]}},
      {index: 'AveragePrice', raw: {data: [202601, 12.5, 202602, 13.25]}},
      {index: 'SellerCount', raw: {data: [202601, 40, 202602, 41]}},
      {index: 'AverageStarRating', raw: {data: [202601, 4.6, 202602, 4.68]}},
    ],
  });
  assert.equal(rec.competition.top3ProductShare, 31.5);
  assert.equal(rec.demand.avgPrice, 13.25);
  assert.equal(rec.economics.priceAvg, 13.25);
  assert.equal(rec.competition.sellerCount, 41);
  assert.equal(rec.competition.avgStar, 4.68);
  assert.equal(rec.competition.top3SellerShare, null);
  assert.deepEqual(TREND_METRIC_MAP.Top3ProductSalesVolumeRatio.path, ['competition', 'top3ProductShare']);
  assert.equal(Object.keys(SHOPEE_CURRENCY).length, 8, 'Shopee 8 站');
});

test('category_trend 缺 node_id 必须报错（回包本身没有类目 id）', () => {
  assert.throws(() => fromCategoryTrend({entries: []}), /必须显式给 node_id/);
});

test('product_search_from_name → productRecord；sales_count 是月销、his_sales_count 是累计', () => {
  const res = fromProductSearch(fx('shopee.product_search.tumbler'), {site: 'SG'});
  assert.equal(res.count, 20);
  const p = res.products[0];
  assert.equal(p.platform, 'shopee');
  assert.equal(p.id, '24279371580');
  assert.equal(p.price, 12.63);
  assert.equal(p.listPrice, 19.51);
  assert.equal(p.salesMonthly, 382);
  assert.equal(p.salesMonthlyAmount, 4824.66);
  assert.equal(p.salesYearly, null, 'his_sales_count 是累计不是年度，不许混算');
  assert.equal(p.star, 4.91);
  assert.equal(p.reviewCount, 4124);
  assert.equal(p.onlineDate, '2024-05-09');
  assert.equal(p.rank, 11, 'bsr_category = [name, node_id, rank]');
  assert.equal(p.taxonomy.subCategory.nodeId, '11012052');
  assert.equal(p.brand, 'TYESO');
  assert.equal(p.buyboxSeller, 'My Choice Official Store');
  assert.deepEqual(parseBsrCategory([['Water Bottles', '11012052', '11']]).subCategory, {
    name: 'Water Bottles',
    nodeId: '11012052',
    rank: 11,
  });
});

test('shopSignals：跨境店识别与累计销量', () => {
  const p = fx('shopee.product_search.tumbler').data[0];
  const s = shopSignals(p);
  assert.equal(s.isCrossBorder, true, 'shop_loc_type="跨境店"');
  assert.equal(s.shopType, '普通店');
  assert.equal(s.discount, 0.35);
  assert.equal(s.cumulativeSales, 11297);
});

test('兼容多维筛选版的 data.products[] 嵌套（端点文档记录的真实形态）', () => {
  const raw = {data: {products: fx('shopee.product_search.tumbler').data}};
  const res = fromProductSearch(raw, {site: 'SG'});
  assert.equal(res.count, 20);
  assert.equal(res.products[0].id, '24279371580');
});
