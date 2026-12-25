// knowledge-platform-models.test.mjs — 六平台"卖家在里面是什么角色"（全程离线：纯数据与纯函数）
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MODELED_PLATFORMS,
  PLATFORM_MODELS,
  compareModels,
  enteringImplications,
  platformModelAudit,
  renderModelNotes,
} from '../knowledge/platform-models.mjs';

test('平台模式自检：六个平台都写全维度，置信度合法，二手来源必须自带 caveats', () => {
  const a = platformModelAudit();
  assert.ok(a.ok, a.problems.join('；'));
  assert.deepEqual(MODELED_PLATFORMS, ['amazon', 'shopee', 'tiktok', 'temu', 'walmart', 'ali1688']);
});

test('没建模的平台如实说不知道，不猜它怎么运转', () => {
  const r = enteringImplications('lazada');
  assert.equal(r.ok, false);
  assert.match(r.note, /没有建模/);
  assert.ok(!r.role, '没建模就不该编一个角色出来');
});

// 这是这份文件存在的理由：同一个品在 Temu 和亚马逊是两门不同的生意。
test('Temu 全托管与半托管：卖家角色不同，定价权也不同', () => {
  const t = enteringImplications('temu');
  assert.equal(t.ok, true);
  assert.match(t.role, /全托管=供货商/);
  assert.match(t.pricing, /没有定价权/);
  // 二手数字要被标出来，不能混进平台口径
  assert.ok(
    t.caveats.some((c) => /6%–15%/.test(c)),
    '半托管佣金是二手估算，必须标出来',
  );
  assert.ok(t.caveats.some((c) => /third-party/.test(c)));
});

test('TikTok：流量来自联盟达人，不是搜索——这决定了它的选品数据长什么样', () => {
  const t = enteringImplications('tiktok');
  assert.match(t.traffic, /Affiliate|联盟达人/);
  assert.equal(t.confidence, 'official');
  assert.match(t.dataImplication, /没有关键词搜索量/);
});

test('1688 是采购端不是销售端：别拿它当"一个销售平台"来比', () => {
  const a = enteringImplications('ali1688');
  assert.match(a.role, /采购端/);
  assert.match(a.dataImplication, /相似品挂牌/);
});

test('跨平台对比：能比模式，不能比销量绝对值', () => {
  const c = compareModels('amazon', 'temu');
  assert.ok(c.comparable.includes('定价权归属'));
  assert.ok(c.notComparable.includes('销量绝对值'), '销量跨平台永不归一');
  assert.equal(c.modelDiffs.length, 6);
  assert.ok(c.modelDiffs.every((d) => d.topic && d.a !== undefined && d.b !== undefined));
  assert.match(c.note, /永不归一/);
});

test('没建模的平台做对比：给空结果 + 说明，不硬凑', () => {
  const c = compareModels('amazon', 'lazada');
  assert.deepEqual(c.modelDiffs, []);
  assert.match(c.note, /lazada/);
});

test('报告渲染：角色、定价权、翻车方式、数据含义都要出现', () => {
  const lines = renderModelNotes('shopee').join('\n');
  assert.match(lines, /角色：/);
  assert.match(lines, /定价权：/);
  assert.match(lines, /典型翻车：/);
  assert.match(lines, /这个模式决定了数据长什么样/);
  assert.match(lines, /二手口径/, 'Shopee 的免运分摊是二手估算，渲染时必须带出来');
});

test('平台之间不许互相抄打法：每条都写了 typicalFailure', () => {
  for (const [name, m] of Object.entries(PLATFORM_MODELS)) {
    assert.ok(m.typicalFailure.length > 8, `${name} 的典型翻车写得太潦草`);
  }
  // 亚马逊和 TikTok 的典型失败方式不该是同一句话
  assert.notEqual(PLATFORM_MODELS.amazon.typicalFailure, PLATFORM_MODELS.tiktok.typicalFailure);
});
