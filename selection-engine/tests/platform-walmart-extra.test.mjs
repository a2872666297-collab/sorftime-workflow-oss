// Walmart 剩余 7 个接口的回归测试 —— 断言值全部来自 2026-11-24 真实调用抓到的夹具。
// 覆盖：category_tree / keyword_list / keyword_search_from_name / keyword_search_results /
//       keyword_extends / product_traffic_terms / product_variation_sales_by_product_id
// （原第 8～12 个是收藏夹接口：写操作，会改用户账号，2026-11-27 整体删除，连带夹具与用例）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import * as walmart from '../platforms/walmart/index.mjs';
import {
  fromKeywordDetail,
  fromKeywordList,
  fromKeywordSearchResults,
  fromProductTrafficTerms,
  parsePosition,
  formatWalmartUpdate,
  KEYWORD_EVIDENCE_LIMITS,
} from '../platforms/walmart/keyword.mjs';
import {fromVariationSales, VARIATION_SALES_LIMITS} from '../platforms/walmart/seller.mjs';

const fixtureFile = (name) => fileURLToPath(new URL(`../platforms/walmart/fixtures/${name}.json`, import.meta.url));
const fx = (name) => JSON.parse(readFileSync(fixtureFile(name), 'utf8'));

test('7 个新接口都有包装函数；能力声明不变（仍不声明 keyword）', () => {
  const fns = [
    'fetchCategoryTree',
    'fetchKeywordList',
    'fetchKeywordSearchFromName',
    'fetchKeywordSearchResults',
    'fetchKeywordExtends',
    'fetchProductTrafficTerms',
    'fetchVariationSales',
  ];
  for (const f of fns) assert.equal(typeof walmart[f], 'function', `缺包装函数 ${f}`);
  // 核心纪律不变：新增的关键词工具没有 CPC/点击/转化，所以**仍然不声明 keyword**。
  // 2026-11 lead 追加的是不同语义的能力名（找词/竞品），与 keyword 不是一回事。
  const caps = walmart.capabilities();
  assert.ok(!caps.includes('keyword'), '无 CPC/转化 → 绝不声明 keyword');
  assert.ok(!caps.includes('ads'), '无广告结构数据');
  for (const c of ['market', 'product', 'trend']) assert.ok(caps.includes(c), '保留 ' + c);
  for (const c of ['keywordDiscovery', 'seller']) assert.ok(caps.includes(c), '新增 ' + c);
  // 收藏夹接口已删除 → 不许再声明 watchlist
  assert.ok(!caps.includes('watchlist'), '收藏夹接口已删除，不许再声明 watchlist');
  assert.match(walmart.notes, /NodePath/);
  assert.match(walmart.notes, /product_variation_sales/);
});

test('每个新接口都有真实调用抓到的夹具（审计用）', () => {
  const files = [
    'walmart.category_tree.top',
    'walmart.keyword_list.rank1-20',
    'walmart.keyword_search_from_name.yoga-mat',
    'walmart.keyword_search_results.yoga-mat',
    'walmart.keyword_extends.yoga-mat',
    'walmart.product_traffic_terms.5582671626',
    'walmart.product_variation_sales.19400063',
    'walmart.product_variation_sales.5582671626',
  ];
  for (const f of files) assert.ok(existsSync(fixtureFile(f)), `缺夹具 ${f}`);
});

test('category_tree：node_id 是 NodePath（父_子），一级 28 个类目', () => {
  const rec = walmart.parseCategoryTree(fx('walmart.category_tree.top'));
  assert.equal(rec.platform, 'walmart');
  assert.equal(rec.kind, 'category-tree');
  assert.equal(rec.count, 28);
  const first = rec.levels[0];
  assert.equal(first.name, 'Personal Care');
  assert.equal(first.nodeId, '1005862');
  assert.equal(first.children.length, 64);
  assert.equal(first.children[0].name, 'Deodorant & Antiperspirant |');
  assert.equal(first.children[0].nodeId, '1005862_1001487', 'Walmart node_id 是 NodePath');
  assert.ok(first.children[0].nodeId.startsWith(`${first.nodeId}_`), '子类目 NodePath 必须以父节点开头');
  assert.equal(rec.levels.at(-1).name, 'Shop with Purpose');
  assert.throws(() => walmart.parseCategoryTree('oops'), /非数组字符串/);
});

test('keyword_list：真实周榜 20 条，字段齐全但无 CPC', () => {
  const rec = fromKeywordList(fx('walmart.keyword_list.rank1-20'), {tool: 'walmart_keyword_list'});
  assert.equal(rec.count, 20);
  assert.equal(rec.noResults, false);
  const k = rec.keywords[0];
  assert.equal(k.keyword, 'xxx-videos');
  assert.equal(k.keywordCnName, null, 'keyword_cn_name 是空串 → null');
  assert.equal(k.updateDate, '2026-11-17', 'yyyyMMdd 归一成 ISO');
  assert.equal(k.weeklyRank, 2);
  assert.equal(k.monthlySearchVolume, 772976);
  assert.equal(k.productCount, 13);
  assert.equal(k.firstPageAvgPrice, 12.97);
  assert.equal(k.firstPageAvgReviews, 10);
  assert.equal(k.firstPageAvgStar, 4.07);
  assert.equal(k.imageCount, 10);
  assert.equal(k.cpc, null, '没有 CPC 字段，必须 null');
  assert.equal(k.purchaseCvr, null);
  assert.equal(rec.limitation, KEYWORD_EVIDENCE_LIMITS);
  assert.equal(formatWalmartUpdate(20261117), '2026-11-17');
  assert.equal(formatWalmartUpdate('junk'), null);
});

test('keyword_search_from_name / keyword_extends：同一映射；空数据字符串必须抛错', () => {
  const byName = fromKeywordList(fx('walmart.keyword_search_from_name.yoga-mat'), {
    tool: 'walmart_keyword_search_from_name',
    keyword: 'yoga mat',
  });
  assert.equal(byName.count, 20);
  assert.equal(byName.query, 'yoga mat');
  assert.equal(byName.keywords[0].keyword, 'yoga');

  const ext = fromKeywordList(fx('walmart.keyword_extends.yoga-mat'), {
    tool: 'walmart_keyword_extends',
    keyword: 'yoga mat',
  });
  const mat = ext.keywords.find((k) => k.keyword === 'yoga mat');
  assert.ok(mat, '扩展词里有 yoga mat');
  assert.equal(mat.monthlySearchVolume, 217763);
  assert.equal(mat.productCount, 823);
  assert.equal(mat.firstPageAvgPrice, 16.47);
  assert.equal(mat.firstPageAvgReviews, 302.3);
  // 空数据不是"0 条关键词"
  assert.throws(() => fromKeywordList('No data available.', {tool: 'walmart_keyword_search_from_name'}), /空数据标记/);
  // 真空数组才是"无结果"
  const empty = fromKeywordList({data: []}, {tool: 'walmart_keyword_list'});
  assert.deepEqual(empty.keywords, []);
  assert.equal(empty.noResults, true);
});

test('keyword_search_results：data 是商品行（不是关键词行），node_tree 空 → taxonomy null', () => {
  const rec = fromKeywordSearchResults(fx('walmart.keyword_search_results.yoga-mat'), {keyword: 'yoga mat'});
  assert.equal(rec.count, 20);
  assert.equal(rec.keyword, 'yoga mat');
  const p = rec.products[0];
  assert.equal(p.id, '19638853067');
  assert.equal(p.price, 11.97);
  assert.equal(p.salesMonthly, 3268);
  assert.equal(p.salesMonthlyAmount, 39117.96);
  assert.equal(p.brand, 'Athletic Works');
  assert.equal(p.star, 4.4);
  assert.equal(p.reviewCount, 62);
  assert.deepEqual(p.badges, ['Popular pick']);
  assert.equal(p.taxonomy, null, '搜索结果的 node_tree 是空数组 → 不许造类目');
  assert.equal(p.provenance.tool, 'walmart_keyword_search_results', '来源覆盖成真实接口');
  assert.throws(() => fromKeywordSearchResults('No data available.'), /空数据标记/);
  assert.throws(() => fromKeywordSearchResults('oops'), /非数组字符串/);
});

test('product_traffic_terms：反向查词，show_share 是百分数，位次字符串解析，"0,0/0"→null', () => {
  const rec = fromProductTrafficTerms(fx('walmart.product_traffic_terms.5582671626'));
  assert.equal(rec.count, 20);
  const t = rec.terms[0];
  assert.equal(t.keyword, 'desk organizer');
  assert.equal(t.keywordCnName, '桌面组织者');
  assert.equal(t.showSharePct, 25.77, 'doc 原文 "in %"，用 pctPoints 不放大');
  assert.deepEqual(t.recentlyPosition, {page: 1, row: 17, totalRows: 19, text: '1,17/19'});
  assert.deepEqual(t.organicPosition, {page: 1, row: 9, totalRows: 11, text: '1,9/11'});
  assert.equal(t.adPosition, null, '"0,0/0" = 该词下没有广告曝光 → null，不是第 0 位');
  assert.equal(t.monthlySearchVolume, 93065);
  const withAd = rec.terms.find((x) => x.keyword === 'home office essentials');
  assert.deepEqual(withAd.adPosition, {page: 1, row: 7, totalRows: 52, text: '1,7/52'});
  assert.equal(parsePosition('0,0/0'), null);
  assert.equal(parsePosition(''), null);
  assert.equal(parsePosition('garbage'), null);
});

test('product_variation_sales：裸扁平日度数组、服务端倒序 → 归一成升序，不当逐变体明细', () => {
  const raw = fx('walmart.product_variation_sales.19400063');
  assert.ok(Array.isArray(raw), '实测回包是裸数组，不是 {doc,data}');
  const rec = fromVariationSales(raw, {productId: '19400063'});
  assert.equal(rec.kind, 'variation-sales');
  assert.equal(rec.points.length, 31, '默认近 30 天 + 当天 = 31 个日点');
  assert.equal(raw[0], '2026-11-24', '服务端原始顺序是新日期在前');
  assert.deepEqual(rec.points[0], {date: '2026-10-25', value: 100}, '归一化后按日期升序');
  assert.deepEqual(rec.points.at(-1), {date: '2026-11-24', value: 500});
  assert.deepEqual(Object.keys(rec.points[0]).sort(), ['date', 'value'], '没有变体 ID/子体行，不许虚构');
  assert.equal(rec.summary.latest, 500);
  assert.equal(rec.summary.latestDate, '2026-11-24');
  assert.equal(rec.summary.min, 100);
  assert.equal(rec.summary.max, 500);
  assert.equal(rec.summary.avg, 370.97);
  assert.equal(rec.summary.changePct, 400);
  assert.equal(rec.noData, false);
  assert.equal(rec.limitation, VARIATION_SALES_LIMITS);
  // 子体商品实测 "No data available." → noData，不当 0 序列
  const none = fromVariationSales(fx('walmart.product_variation_sales.5582671626'), {productId: '5582671626'});
  assert.equal(none.noData, true);
  assert.equal(none.reason, 'No data available.');
  assert.deepEqual(none.points, []);
  assert.equal(none.summary, null);
  // 2026-12-07 实测的另一种"没数据"形态：{doc, data:{code:-1, message:"No data available."}}，不能当解析失败
  const wrapped = fromVariationSales(
    {doc: {code: 'x'}, data: {code: -1, message: 'No data available.'}},
    {productId: '864680004'},
  );
  assert.equal(wrapped.noData, true);
  assert.deepEqual(wrapped.points, []);
  assert.equal(wrapped.reason, 'No data available.');
  // 2026-12-08 真跑留痕里的第三种形态：有数据时多套一层 {code: 0, data: [...]}（夹具就是那次原始回包）。
  // 不认它 = 按"非数组"抛错，整个类目的走势补查跟着中断（当天两个类目就这么报的错）
  const enveloped = fromVariationSales(fx('walmart.product_variation_sales.10910697'), {productId: '10910697'});
  assert.equal(enveloped.noData, false);
  assert.equal(enveloped.points.length, 31, '扁平整数组每两个值一个点');
  assert.equal(enveloped.points[0].date, '2026-11-08', '按日期升序重排');
  assert.equal(enveloped.points.at(-1).date, '2026-12-08');
  assert.equal(enveloped.points.at(-1).value, 50);
  assert.equal(enveloped.summary.changePct, -50);
  // 还认不出形状的，照旧抛错（不静默错读），报错里带出回包长什么样
  assert.throws(() => fromVariationSales({doc: {}, data: {code: 0, values: {a: 1}}}), /没认出回包形状/);
  assert.throws(() => fromVariationSales('oops'), /非预期字符串/);
});

test('旧 keyword_detail 契约保持；updateDate 一并归一成 ISO', () => {
  const ev = fromKeywordDetail(fx('walmart.keyword_detail.yoga-mat'));
  assert.equal(ev.monthlySearchVolume, 217763);
  assert.equal(ev.updateDate, '2026-11-17');
  assert.equal(ev.limitation, KEYWORD_EVIDENCE_LIMITS);
  assert.equal(ev.cpc, null);
});
