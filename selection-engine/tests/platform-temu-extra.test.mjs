// Temu 剩余 4 个接口的回归测试 —— 断言值全部来自 2026-11-24 真实调用抓到的夹具。
// 覆盖：category_tree / category_request / product_request / shop_request
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import * as temu from '../platforms/temu/index.mjs';
import {
  parseCategoryTree,
  fromCategoryRequest,
  fromProductRequest,
  fromShopRequest,
} from '../platforms/temu/catalog.mjs';

const fixtureFile = (name) => fileURLToPath(new URL(`../platforms/temu/fixtures/${name}.json`, import.meta.url));
const fx = (name) => JSON.parse(readFileSync(fixtureFile(name), 'utf8'));

test('类目树 / 畅销榜 / 详情 / 店铺 / 趋势都有包装函数；能力声明 market/product/trend/seller', () => {
  for (const f of [
    'fetchCategoryTree',
    'fetchCategoryRequest',
    'fetchProductRequest',
    'fetchShopRequest',
    'fetchProductTrend',
    'fetchProductsFiltered',
  ]) {
    assert.equal(typeof temu[f], 'function', `缺包装函数 ${f}`);
  }
  const caps = temu.capabilities();
  assert.ok(!caps.includes('keyword'), '无关键词工具 → 不声明 keyword');
  for (const c of ['market', 'product', 'seller', 'trend']) assert.ok(caps.includes(c), '需要 ' + c);
  assert.match(temu.notes, /店铺展示名/);
  assert.match(temu.notes, /shop_fans_count/);
  assert.match(temu.notes, /占位/);
});

test('每个新接口都有真实调用抓到的夹具（审计用）', () => {
  const files = [
    'temu.category_tree.top',
    'temu.category_request.1723',
    'temu.product_request.606597539559600',
    'temu.shop_request.ZHNC',
  ];
  for (const f of files) assert.ok(existsSync(fixtureFile(f)), `缺夹具 ${f}`);
});

test('category_tree：34 个一级类目，node_id 是纯数字；Home & Kitchen 下能找到 1723', () => {
  const rec = parseCategoryTree(fx('temu.category_tree.top'));
  assert.equal(rec.count, 34);
  const first = rec.levels[0];
  assert.equal(first.name, 'Home & Kitchen');
  assert.equal(first.nodeId, '36');
  assert.match(first.nodeId, /^\d+$/);
  assert.equal(first.children.length, 33);
  assert.deepEqual(
    first.children.find((c) => c.nodeId === '1723'),
    {name: 'Kitchen Storage & Organization', nodeId: '1723'},
  );
  assert.throws(() => parseCategoryTree('No data available.'), /非数组字符串/);
});

test('category_request：data={is_sub_category,products[]}，是类目畅销榜不是市场统计', () => {
  const rec = fromCategoryRequest(fx('temu.category_request.1723'), {nodeId: '1723', site: 'US'});
  assert.equal(rec.kind, 'category-products');
  assert.equal(rec.id, '1723');
  assert.equal(rec.site, 'US');
  assert.equal(rec.isLeafCategory, true, 'is_sub_category=true 是叶子类目');
  assert.equal(rec.count, 20);
  const p = rec.products[0];
  assert.equal(p.id, '605610334596885');
  assert.match(p.title, /^Amoichic/);
  assert.equal(p.price, 3.04);
  assert.equal(p.salesMonthly, 52883);
  assert.equal(p.salesMonthlyAmount, 160764.32);
  assert.equal(p.salesCumulative, 751000, 'cumulative_sale_count 是累计，不是年销');
  assert.equal(p.salesYearly, null);
  assert.equal(p.star, 4.2);
  assert.equal(p.reviewCount, 4408);
  assert.equal(p.brand, 'AMOICHIC');
  assert.equal(p.onlineDate, '2026-01-09');
  assert.equal(p.rank, null, 'bsr_category 无排名');
  assert.equal(p.taxonomy.category.nodeId, '36');
  assert.equal(p.taxonomy.subCategory.nodeId, '1723');
  assert.equal(p.provenance.tool, 'temu_category_request');
  assert.throws(() => fromCategoryRequest(fx('temu.category_request.1723')), /必须显式给 node_id/);
  assert.throws(() => fromCategoryRequest('No data available.', {nodeId: '1723'}), /空数据标记/);
  const empty = fromCategoryRequest({data: {is_sub_category: false, products: []}}, {nodeId: '36', site: 'US'});
  assert.deepEqual(empty.products, []);
  assert.equal(empty.noResults, true);
  assert.equal(empty.isLeafCategory, false);
});

test('product_request：data 是单个商品对象；空串品牌/店铺 → null；托管与环比旁挂 signals', () => {
  const p = fromProductRequest(fx('temu.product_request.606597539559600'), {site: 'US'});
  assert.equal(p.id, '606597539559600');
  assert.match(p.title, /^2个装/);
  assert.equal(p.price, 2.24);
  assert.equal(p.salesMonthly, 34700);
  assert.equal(p.salesMonthlyAmount, 77728);
  assert.equal(p.salesCumulative, 48000);
  assert.equal(p.salesYearly, null);
  assert.equal(p.star, 4.8);
  assert.equal(p.reviewCount, 95);
  assert.equal(p.brand, null, 'brand_name 是空串 → null');
  assert.equal(p.buyboxSeller, null, 'store_name 是空串 → null');
  assert.equal(p.onlineDate, '2026-10-23');
  assert.equal(p.rank, null);
  assert.equal(p.taxonomy.subCategory.nodeId, '1723');
  assert.equal(p.signals.managedType, '全托管');
  assert.equal(p.signals.monthlyGrowthPct, 0, '增长率已是百分数 0 = 0%，不放大');
  assert.equal(p.signals.cumulativeSales, 48000);
  assert.equal(p.provenance.tool, 'temu_product_request');
  assert.throws(() => fromProductRequest('No data available.'), /空数据标记/);
});

test('shop_request：shop_id 实测可传店铺名；粉丝数取 shop_fans_count；空分类占位丢成 null', () => {
  const s = fromShopRequest(fx('temu.shop_request.ZHNC'), {site: 'US', shopId: 'ZHNC'});
  assert.equal(s.kind, 'shop');
  assert.equal(s.id, '634418215521756', '传店铺名 ZHNC，服务端解析成数字 shop_id');
  assert.equal(s.name, 'ZHNC');
  assert.equal(s.site, 'US');
  assert.equal(s.shopType, '明星卖家');
  assert.equal(s.shopStar, 4.7);
  assert.equal(s.fansCount, 68, '用 shop_fans_count；重复字段 fans_count 实测 0 不许覆盖');
  assert.equal(s.productCount, 1);
  assert.equal(s.saleCount, 90488);
  assert.equal(s.saleAmount, 217171.2);
  assert.equal(s.managedType, '全托管');
  assert.equal(s.categoryShares.length, 1, 'second/third 是空占位（Name=""）→ 整块丢掉');
  assert.deepEqual(s.categoryShares[0], {name: 'Cookware', nodeId: '2063', saleCount: 90488});
  assert.ok(!s.categoryShares.some((c) => c.saleCount === 0), '占位的 SaleCount=0 不是"卖了 0 件"');
  assert.deepEqual(s.top500ProductIds, []);
  assert.equal(s.provenance.args.shop_id, 'ZHNC', 'provenance 记调用时传的值（店铺名）');
  assert.equal(s.provenance.tool, 'temu_shop_request');
  assert.throws(() => fromShopRequest('No data available.'), /空数据标记/);
  // seller_star=0.0 在样例里是未提供 → 不落任何 0 星结论（本映射不暴露该字段）
  assert.ok(!('sellerStar' in s));
});
