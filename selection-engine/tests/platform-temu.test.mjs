// Temu 适配器回归测试 —— 断言值全部来自 2026-11-24 真实调用抓到的夹具。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {fromCategorySearch, parseCategorySeeds, TEMU_CURRENCY} from '../platforms/temu/market.mjs';
import {fromProductSearch, productSignals, parseTemuTaxonomy} from '../platforms/temu/product.mjs';
import * as temu from '../platforms/temu/index.mjs';
import {CAPABILITIES, validateMarket, coverage} from '../platforms/core/schema.mjs';

const fx = (name) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../platforms/temu/fixtures/${name}.json`, import.meta.url)), 'utf8'));

test('能力声明：market/product/trend/seller；无 keyword；没有收藏夹接口（旧声明 watchlist 是错的，2026-11-27 删）', () => {
  const caps = temu.capabilities();
  assert.deepEqual([...caps].sort(), ['market', 'product', 'seller', 'trend']);
  for (const c of caps) assert.ok(CAPABILITIES.includes(c), '未定义的能力: ' + c);
  assert.ok(!caps.includes('keyword'), 'Temu 9 个工具没有关键词工具');
  assert.ok(!caps.includes('watchlist'), 'Temu 工具集里没有收藏夹接口');
});

test('category_search_from_name 只给 node_id + category_name（且大小写敏感已写进 notes）', () => {
  const seeds = parseCategorySeeds(fx('temu.category_search.kitchen-organizer'));
  assert.equal(seeds.length, 3);
  assert.deepEqual(seeds[0], {nodeId: '1723', name: 'Kitchen Storage & Organization'});
  assert.deepEqual(Object.keys(seeds[0]).sort(), ['name', 'nodeId']);
  assert.match(temu.notes, /大小写敏感/);
});

test('category_search → marketRecord：Top100 口径、top10 集中度、百分数字段不放大 100 倍', () => {
  const rec = fromCategorySearch(fx('temu.category_search.kitchen-storage'), {nodeId: '1723', site: 'US'});
  assert.equal(rec.platform, 'temu');
  assert.equal(rec.id, '1723');
  assert.equal(rec.name, 'Kitchen Storage & Organization');
  assert.equal(rec.currency, 'USD');
  // 需求侧
  assert.equal(rec.demand.monthlySalesVolume, 688717);
  assert.equal(rec.demand.monthlySalesAmount, 3920530.27);
  assert.equal(rec.demand.avgPrice, 1.33);
  assert.equal(rec.demand.productCount, null, 'Temu 不给类目商品总数');
  // 竞争
  assert.equal(rec.competition.avgStar, 4.68);
  assert.equal(rec.competition.avgReviewCount, 3228);
  assert.equal(rec.competition.brandCount, 48);
  assert.equal(rec.competition.sellerCount, 90);
  assert.equal(rec.competition.top3ProductShare, null, '只有 top10，不许冒充 top3');
  assert.equal(rec.competition.newProduct3mShare, null, '实测是 30 天新品口径，不混算成 3 个月');
  // 归一化陷阱：0.43 表示 0.43%，不是 43%
  assert.equal(rec.growth.momPct, 0.43);
  assert.notEqual(rec.growth.momPct, 43);
  // 质量/利润：Temu 无来源
  assert.equal(rec.quality.returnRate, null);
  assert.equal(rec.economics.profitAvg, null);
  // 旁挂的 Temu 独有口径
  assert.equal(rec.competition.top10ProductShare, 34.26);
  assert.equal(rec.competition.top10SellerShare, 38.29);
  assert.equal(rec.competition.newProduct30dSalesShare, 0.11);
  assert.equal(rec.competition.top100ShareOfTop600, 81);
  assert.equal(rec.platformExtras.semiManagedShopCount, 23);
  assert.equal(rec.provenance.aggregation, 'top100_window');
  // 契约
  assert.deepEqual(validateMarket(rec), []);
  assert.deepEqual(coverage(rec).got, ['demand', 'price']);
});

test('category_search 的字符串错误回包必须抛错，不能静默返回空', () => {
  assert.throws(() => fromCategorySearch('No data available.'), /非数组/);
  assert.throws(() => fromCategorySearch({data: []}), /空数组/);
  assert.deepEqual(parseCategorySeeds('No data available.'), [], '种子发现无结果 → 空数组 + notes 提示换大小写');
});

test('product_search_from_name → productRecord（product_name / cumulative 不混算 / 空串转 null）', () => {
  const res = fromProductSearch(fx('temu.product_search.kitchen-organizer'), {site: 'US'});
  assert.equal(res.count, 20);
  const p = res.products[0];
  assert.equal(p.platform, 'temu');
  assert.equal(p.id, '606597539559600');
  assert.match(p.title, /^2个装/, '标题字段是 product_name');
  assert.equal(p.price, 2.24);
  assert.equal(p.salesMonthly, 34700);
  assert.equal(p.salesMonthlyAmount, 77728);
  assert.equal(p.salesYearly, null, 'cumulative_sale_count 是累计不是年度');
  assert.equal(p.star, 4.8);
  assert.equal(p.reviewCount, 95);
  assert.equal(p.onlineDate, '2026-10-23');
  assert.equal(p.brand, null, 'brand_name 是空串 → null，不是 ""');
  assert.equal(p.buyboxSeller, null, 'store_name 是空串 → null');
  assert.equal(p.rank, null, 'bsr_category 没有排名');
  assert.equal(p.taxonomy.category.nodeId, '36');
  assert.equal(p.taxonomy.subCategory.nodeId, '1723');
  assert.deepEqual(
    parseTemuTaxonomy({name: 'Home & Kitchen', node_id: '36'}, [
      {name: 'Kitchen Storage & Organization', node_id: '1723'},
    ]).subCategory.nodeId,
    '1723',
  );
});

test('productSignals：托管模式与累计销量（Temu 结构性差异）', () => {
  const p = fx('temu.product_search.kitchen-organizer').data[0];
  const s = productSignals(p);
  assert.equal(s.managedType, '全托管');
  assert.equal(s.isSemiManaged, false);
  assert.equal(s.monthlyGrowthPct, 0);
  assert.equal(s.cumulativeSales, 48000);
});

test('币种映射：仅 US/EU 两站', () => {
  assert.deepEqual(TEMU_CURRENCY, {US: 'USD', EU: 'EUR'});
});
