// Shopee 剩余 4 个接口的回归测试 —— 断言值全部来自 2026-11-24 真实调用抓到的夹具。
// 覆盖：category_tree / product_request / shop_request / keyword_relation_results
// （原第 5～9 个是收藏夹接口：写操作，会改用户账号，2026-11-27 整体删除，连带夹具与用例）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import * as shopee from '../platforms/shopee/index.mjs';
import {parseCategoryTree, fromProductRequest, fromKeywordRelationResults} from '../platforms/shopee/catalog.mjs';
import {fromShopRequest} from '../platforms/shopee/shop.mjs';

const fixtureFile = (name) => fileURLToPath(new URL(`../platforms/shopee/fixtures/${name}.json`, import.meta.url));
const fx = (name) => JSON.parse(readFileSync(fixtureFile(name), 'utf8'));

test('4 个新接口都有包装函数；能力声明不变（仍不声明 keyword）', () => {
  const fns = ['fetchCategoryTree', 'fetchProductRequest', 'fetchShopRequest', 'fetchKeywordRelationResults'];
  for (const f of fns) assert.equal(typeof shopee[f], 'function', `缺包装函数 ${f}`);
  const caps = shopee.capabilities();
  assert.ok(!caps.includes('keyword'), '无 CPC/转化 → 不声明 keyword');
  for (const c of ['market', 'product', 'trend']) assert.ok(caps.includes(c));
  for (const c of ['keywordDiscovery', 'seller']) assert.ok(caps.includes(c));
  // 收藏夹接口已删除 → 不许再声明 watchlist
  assert.ok(!caps.includes('watchlist'), '收藏夹接口已删除，不许再声明 watchlist');
  assert.match(shopee.notes, /keyword_relation_results/);
  assert.match(shopee.notes, /Top500/);
});

test('每个新接口都有真实调用抓到的夹具（审计用）', () => {
  const files = [
    'shopee.category_tree.top',
    'shopee.product_request.24279371580',
    'shopee.shop_request.1238597944',
    'shopee.keyword_relation_results.tumbler',
  ];
  for (const f of files) assert.ok(existsSync(fixtureFile(f)), `缺夹具 ${f}`);
});

test('category_tree：27 个一级类目，node_id 是纯数字（与 Walmart 的 NodePath 不同）', () => {
  const rec = parseCategoryTree(fx('shopee.category_tree.top'));
  assert.equal(rec.platform, 'shopee');
  assert.equal(rec.count, 27);
  const first = rec.levels[0];
  assert.equal(first.name, "Women's Apparel");
  assert.equal(first.nodeId, '11012819');
  assert.match(first.nodeId, /^\d+$/, 'Shopee node_id 是纯数字');
  assert.equal(first.children.length, 18);
  assert.deepEqual(first.children[0], {name: 'Tops', nodeId: '11027727'});
  assert.throws(() => parseCategoryTree('oops'), /非数组字符串/);
});

test('product_request：data 是单个商品对象；月销/累计销量口径分明', () => {
  const p = fromProductRequest(fx('shopee.product_request.24279371580'), {site: 'SG'});
  assert.equal(p.platform, 'shopee');
  assert.equal(p.id, '24279371580');
  assert.match(p.title, /Tyeso Tumbler/);
  assert.equal(p.price, 12.63);
  assert.equal(p.listPrice, 19.51);
  assert.equal(p.salesMonthly, 382, 'sales_count = 月销');
  assert.equal(p.salesMonthlyAmount, 4824.66);
  assert.equal(p.salesCumulative, 11297, 'his_sales_count = 累计销量，填 salesCumulative');
  assert.equal(p.salesYearly, null, '累计 ≠ 年度，不许混算');
  assert.equal(p.star, 4.91);
  assert.equal(p.reviewCount, 4124);
  assert.equal(p.brand, 'TYESO');
  assert.equal(p.brandId, '3853481');
  assert.equal(p.buyboxSeller, 'My Choice Official Store');
  assert.equal(p.onlineDate, '2024-05-09');
  assert.equal(p.rank, 11, 'bsr_category = [name, node_id, rank]');
  assert.equal(p.taxonomy.subCategory.nodeId, '11012052');
  assert.equal(p.provenance.tool, 'shopee_product_request');
  assert.throws(() => fromProductRequest('No relevant data.'), /空数据标记/);
  assert.throws(() => fromProductRequest({data: []}), /不是单个对象/);
});

test('shop_request：Top500 快照口径；空串/0 一律 null；商品 ID 是字符串数组', () => {
  const s = fromShopRequest(fx('shopee.shop_request.1238597944'), {site: 'SG'});
  assert.equal(s.kind, 'shop');
  assert.equal(s.id, '1238597944');
  assert.equal(s.name, 'My Choice Official Store');
  assert.equal(s.site, 'SG');
  assert.equal(s.currency, 'SGD');
  assert.equal(s.location, null, 'shop_location 是空串 → null');
  assert.equal(s.shopType, '普通店');
  assert.equal(s.shopStar, 4.89);
  assert.equal(s.top500ProductCount, 34);
  assert.equal(s.top500SalesCount, 1949);
  assert.equal(s.top500SalesAmount, 25275.14);
  assert.equal(s.top500ProductIds.length, 34);
  assert.equal(s.top500ProductIds[0], '24279371580');
  assert.equal(s.provenance.tool, 'shopee_shop_request');
  // shop_star=0 表示未评分（doc 原文），不是 0 星
  const unrated = fromShopRequest(
    {data: {shop_id: '1', shop_name: 'N/A', shop_location: '', shop_star: 0}},
    {site: 'SG'},
  );
  assert.equal(unrated.name, null, 'N/A → null');
  assert.equal(unrated.shopStar, null, '0 = 未评分 → null');
  assert.throws(() => fromShopRequest('No relevant data.'), /空数据标记/);
});

test('keyword_relation_results：关键词→畅销商品；saleshare 已是百分数，不许 ×100', () => {
  const rec = fromKeywordRelationResults(fx('shopee.keyword_relation_results.tumbler'), {
    site: 'SG',
    keyword: 'tumbler',
  });
  assert.equal(rec.count, 20);
  assert.equal(rec.keyword, 'tumbler');
  const p = rec.products[0];
  assert.equal(p.id, '24279371580');
  assert.equal(p.salesMonthly, 382);
  assert.equal(p.salesCumulative, 11297);
  assert.equal(p.salesYearly, null);
  assert.equal(p.variationCount, 0, 'variation_count 实测 0（该 listing 无变体）');
  const sig = p.keywordSignals;
  assert.ok(Math.abs(sig.salesSharePct - 6.786285308225262) < 1e-9, 'doc: 22.94 = 22.94%，已是百分数');
  assert.ok(sig.salesSharePct < 100, '绝不能被 pct() 放大成 678%');
  assert.equal(sig.likeCount, 0);
  assert.equal(sig.hasMainVideo, false);
  assert.equal(sig.isOfficialStore, false);
  assert.equal(sig.categoryName, 'Sports & Outdoors');
  assert.equal(sig.variationCount, 0);
  assert.equal(p.provenance.tool, 'shopee_keyword_relation_results');
  const empty = fromKeywordRelationResults({data: []}, {site: 'SG', keyword: 'x'});
  assert.deepEqual(empty.products, []);
  assert.equal(empty.noResults, true);
  assert.throws(() => fromKeywordRelationResults('No relevant data.'), /空数据标记/);
});
