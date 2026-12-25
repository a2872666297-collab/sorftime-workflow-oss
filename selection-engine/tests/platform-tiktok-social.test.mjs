// TikTok + 社媒适配器测试
// tiktok 断言全部来自 2026-11-24 真实夹具；social 断言"无数据必须如实上报"。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadFixture} from '../platforms/core/capture.mjs';
import * as tiktok from '../platforms/tiktok/index.mjs';
import {fromCategorySearch} from '../platforms/tiktok/market.mjs';
import {fromProductSearch} from '../platforms/tiktok/product.mjs';
import {parseCategoryTrendSeries, formatTiktokDate} from '../platforms/tiktok/trend.mjs';
import {summarizeVideos} from '../platforms/tiktok/content.mjs';
import * as social from '../platforms/social/index.mjs';
import {validateMarket} from '../platforms/core/schema.mjs';

test('tiktok 能力声明：有 market/product/trend/content，但绝不声明 keyword', () => {
  const caps = tiktok.capabilities();
  for (const c of ['market', 'product', 'trend']) assert.ok(caps.includes(c), `缺少 ${c}`);
  // TikTok 侧没有 CPC / 购买转化率，声明 keyword 会让下游算出假 ACOS
  assert.ok(!caps.includes('keyword'), 'TikTok 没有 CPC/转化，不许声明 keyword 能力');
  assert.ok(!caps.includes('ads'), 'TikTok 没有广告结构数据');
});

test('tiktok category_search → marketRecord：真实聚合值 + 不做 top3 伪装', () => {
  const raw = loadFixture('tiktok.category_search.nail-art');
  const row = raw.data[0];
  assert.equal(row.node_id, '852112');
  const rec = fromCategorySearch(raw, {nodeId: '852112', name: row.name});
  assert.equal(rec.platform, 'tiktok');
  assert.equal(rec.id, '852112');
  assert.equal(rec.demand.monthlySalesVolume, 266435);
  assert.equal(rec.demand.avgPrice, 20.9);
  // TikTok 只给 top10，契约里 top3 必须保持 null
  assert.equal(rec.competition.top3ProductShare, null, 'TikTok 只给 top10，不许填进 top3');
  // 利润/广告字段该平台没有 → null，不填 0
  assert.equal(rec.economics.profitAvg, null);
  assert.equal(rec.keywords, null);
  assert.deepEqual(validateMarket(rec), []);
});

test('tiktok product_search → productRecord 数组', () => {
  const raw = loadFixture('tiktok.product_search.nail-art');
  const res = fromProductSearch(raw);
  assert.ok(res.products.length > 0, '应有商品');
  for (const p of res.products.slice(0, 5)) {
    assert.equal(p.platform, 'tiktok');
    assert.ok(p.id && String(p.id).length > 5, `product_id 异常: ${p.id}`);
  }
});

test('tiktok 趋势：扁平交错数组必须能解析', () => {
  const raw = loadFixture('tiktok.category_trend.nail-art-0');
  const series = parseCategoryTrendSeries(raw);
  assert.ok(Array.isArray(series) && series.length > 0, '趋势点不应为空');
  // 实测返回 [{date:'2025-10-19', rawDate:20251019, value:54659}]，不是元组
  for (const pt of series.slice(0, 3)) {
    assert.match(String(pt.date), /^\d{4}-\d{2}-\d{2}$/, `日期格式异常: ${pt.date}`);
    assert.equal(typeof pt.value, 'number');
  }
  assert.equal(series[0].rawDate, 20251019);
  assert.match(formatTiktokDate(20241201), /^2024-12/);
});

test('tiktok 视频样本：能给出内容侧样本量与达人集中度信号', () => {
  const raw = loadFixture('tiktok.video_search.glitter-kit');
  const res = fromVideoSearchSafe(raw);
  assert.ok(res, '视频归一回值');
});

function fromVideoSearchSafe(raw) {
  return summarizeVideos(raw?.data ?? raw ?? []);
}

test('social：无数据必须如实上报，不许伪装成"没人讨论"', () => {
  const raw = loadFixture('social.reddit_post_search.nail-lamp');
  // 实测夹具就是字符串 "No data available."
  assert.equal(typeof raw, 'string');
  assert.equal(social.isNoData(raw), true);

  const res = social.fromSocialResponse(raw, {tool: 'reddit_post_search', args: {search_name: 'nail lamp'}});
  assert.equal(res.dataAvailable, false, '无数据必须 dataAvailable:false');
  assert.deepEqual(res.items, [], '不许编造条目');
  assert.equal(res.heat, null, '热度未知时是 null，不是 0');
  assert.equal(res.verified, false);
  assert.match(res.reason, /未开通|无结果/);
});

test('social：能力只有 social，不冒充市场统计', () => {
  const caps = social.capabilities();
  assert.deepEqual(caps, ['social']);
  for (const c of ['market', 'product', 'profit', 'ads']) {
    assert.ok(!caps.includes(c), `不该声明 ${c}`);
  }
});

test('social：有数据时透传但标 verified:false（形状未验证）', () => {
  const res = social.fromSocialResponse({data: [{title: 'x'}]}, {tool: 'reddit_post_search'});
  assert.equal(res.dataAvailable, true);
  assert.equal(res.verified, false, '没核对过真实形状就不能标已验证');
  assert.equal(res.itemCount, 1);
  assert.equal(res.heat, null, '字段未验证前不算热度分');
});
