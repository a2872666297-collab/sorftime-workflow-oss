// market-record-merge.test.mjs — 2026-11-30 修：类目名/占比只能从"同一个 node"的搜索结果补，
// 不能拿别的类目顶替（实测 Soft-Sided Carriers 被写成 Space Saver Bags，中国卖家占比也被换掉）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './_offline.mjs';
import {fromCategoryReport, mergeCategorySearch} from '../platforms/amazon/market.mjs';

const report = () => fixture('amazon.category_report.3744031');

const row = (nodeId, name, chinaSellerShare, newShare) => ({
  node_id: nodeId,
  category_name: name,
  china_seller_share: chinaSellerShare,
  new_product_3m_sales_share: newShare,
});

test('搜索结果只合并同一个 node：不同 node 的名字与占比一律不认', () => {
  const rec = fromCategoryReport(report(), {platform: 'amazon'});
  const before = {name: rec.name, china: rec.competition.chinaSellerShare, newShare: rec.competition.newProduct3mShare};
  const out = mergeCategorySearch(rec, row('9999999', 'Space Saver Bags', '99.00%', '88.00%'));
  assert.equal(out.name, before.name, '名字不能被别的类目顶替');
  assert.equal(out.competition.chinaSellerShare, before.china, '中国卖家占比不能被别的类目顶替');
  assert.equal(out.competition.newProduct3mShare, before.newShare, '新品占比不能被别的类目顶替');
});

test('同一个 node 才合并：名字与占比补齐', () => {
  const rec = fromCategoryReport(report(), {platform: 'amazon'});
  const id = String(rec.id);
  const merged = mergeCategorySearch(rec, row(id, 'Kitchen Storage', '81.90%', '12.00%'));
  assert.equal(merged.name, 'Kitchen Storage');
  assert.equal(merged.competition.chinaSellerShare, 81.9);
  assert.equal(merged.competition.newProduct3mShare, 12);
});

test('搜索行缺 node_id 时也不合并（宁可缺，不张冠李戴）', () => {
  const rec = fromCategoryReport(report(), {platform: 'amazon'});
  const before = rec.name;
  mergeCategorySearch(rec, row(undefined, '随便什么类目', '50%', '5%'));
  assert.equal(rec.name, before);
});
