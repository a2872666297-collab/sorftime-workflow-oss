// tests/ask.test.mjs — ask.json 的校验：该拒的必须拒，不许"猜一个差不多的"跑掉
//
// 这一层的意义：理解交给大模型之后，幻觉会以"编了个不存在的环节/参数"的形式出现。
// 程序这边唯一的职责就是把它们挡下来，所以每条拒绝规则都要有测试盯着。
import test from 'node:test';
import assert from 'node:assert/strict';
import {validateAsk, resolveStage, ASK_VERSION} from '../programs/ask.mjs';

const good = () => ({
  version: 1,
  utterance: '帮我选十个测品',
  platform: 'amazon',
  stages: [1],
  preset: 'selection-white-label',
  params: {'capital-cap': 500},
  wants: {count: 10},
  confidence: 0.9,
});

test('正常的 ask 通过，并归一化成环节编号', () => {
  const r = validateAsk(good());
  assert.equal(r.ok, true, r.errors.join('；'));
  assert.deepEqual(r.ask.stages, [1]);
  assert.equal(r.ask.wants.count, 10);
  assert.equal(r.ask.platform, 'amazon');
});

test('环节用 key 写也认', () => {
  const r = validateAsk({...good(), stages: ['selection']});
  assert.equal(r.ok, true, r.errors.join('；'));
  assert.deepEqual(r.ask.stages, [1]);
});

test('不认识的顶层字段要拒（静默忽略就是误路由的同类错）', () => {
  const r = validateAsk({...good(), 卖家说的话: '随便'});
  assert.equal(r.ok, false);
  assert.match(r.errors.join('；'), /不认识的字段：卖家说的话/);
});

test('不存在的环节要拒，并提示去看菜单', () => {
  const r = validateAsk({...good(), stages: [99]});
  assert.equal(r.ok, false);
  assert.match(r.errors.join('；'), /没有这个环节：99/);
});

test('不存在的参数要拒', () => {
  const r = validateAsk({...good(), params: {'capital-cap': 500, 猜的参数: 1}});
  assert.equal(r.ok, false);
  assert.match(r.errors.join('；'), /不认识参数：猜的参数/);
});

test('占位符当参数要拒（<品类词> 跑起来等于没给）', () => {
  const r = validateAsk({...good(), params: {term: '<品类词>'}});
  assert.equal(r.ok, false);
  assert.match(r.errors.join('；'), /占位符/);
});

test('不存在的预设要拒', () => {
  const r = validateAsk({...good(), preset: 'selection-没这个'});
  assert.equal(r.ok, false);
  assert.match(r.errors.join('；'), /没有这个选品预设/);
});

test('诊断类环节没有商品要拒（否则跑起来必空转）', () => {
  const r = validateAsk({version: 1, platform: 'amazon', stages: [2], params: {}});
  assert.equal(r.ok, false);
  assert.match(r.errors.join('；'), /需要一个商品/);
});

test('给了 targets 的诊断类环节通过', () => {
  const r = validateAsk({version: 1, platform: 'amazon', stages: [2], targets: [{kind: 'asin', id: 'B0GMFM5TYL'}]});
  assert.equal(r.ok, true, r.errors.join('；'));
});

test('wants.count 必须是正整数', () => {
  assert.equal(validateAsk({...good(), wants: {count: 0}}).ok, false);
  assert.equal(validateAsk({...good(), wants: {count: 2.5}}).ok, false);
  assert.equal(validateAsk({...good(), wants: {count: 3}}).ok, true);
});

test('confidence 越界要拒', () => {
  assert.equal(validateAsk({...good(), confidence: 1.5}).ok, false);
});

test('版本号只认当前版本', () => {
  assert.equal(ASK_VERSION, 1);
  assert.equal(validateAsk({...good(), version: 2}).ok, false);
});

test('resolveStage 编号与 key 都能对上，对不上返回 null', () => {
  assert.equal(resolveStage({stages: [{num: 1, key: 'selection'}]}, 1)?.key, 'selection');
  assert.equal(resolveStage({stages: [{num: 1, key: 'selection'}]}, 'selection')?.num, 1);
  assert.equal(resolveStage({stages: [{num: 1, key: 'selection'}]}, 'nope'), null);
});

// ── 三种"听不懂"：没说清楚 / 做不到 / 两种理解 ─────────────────

test('说"做不到"时不用给 stages，也要能通过（直说做不到，别硬套环节）', () => {
  const r = validateAsk({
    version: 1,
    platform: 'amazon',
    unsupported: {what: '帮我把供应商价格谈下来', why: '目录里没有谈判环节'},
  });
  assert.equal(r.ok, true, r.errors.join('；'));
  assert.equal(r.ask.unsupported.what, '帮我把供应商价格谈下来');
});

test('同时给 stages 和 unsupported 要拒（还没定跑什么，就不该有环节）', () => {
  const r = validateAsk({version: 1, platform: 'amazon', stages: [1], unsupported: {what: 'x'}});
  assert.equal(r.ok, false);
  assert.match(r.errors.join('；'), /互斥/);
});

test('两种理解至少给两个选项', () => {
  const bad = validateAsk({version: 1, platform: 'amazon', ambiguous: {options: [{label: '只有一个'}]}});
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join('；'), /至少要有两种理解/);
  const pass = validateAsk({
    version: 1,
    platform: 'amazon',
    ambiguous: {options: [{label: '判这个品能不能做'}, {label: '说这个品已经放弃了'}]},
  });
  assert.equal(pass.ok, true, pass.errors.join('；'));
});
