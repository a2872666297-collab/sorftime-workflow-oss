// tests/content-evidence.test.mjs — 预设 62/84 的"带货视频/达人"由流程自己采（2026-12-01）
//
// 起因：两个预设名字写着"再对入选品查带货视频/达人"，实际只打一行"请用 dive 命令查"，
// 名字许诺了、程序没做。现在流程对前 N 个入选品调 adapter.signals（2 次调用/品），
// 结果进卡片情报段；样本不足必须写"只作参考"，不拿三五条视频下结论。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {factsOf} from '../programs/select/card.mjs';
import {briefProduct} from '../programs/select/report.mjs';

const contentFact = (signals) => factsOf({id: 'T1', signals}).find((f) => f.label === '带货内容');

test('带货内容进卡片情报段：达人数 / 视频数 / 播放数据都要在', () => {
  const fact = contentFact({
    content: {
      creators: 12,
      videos: 20,
      effectiveVideos: 8,
      totalViews: 120000,
      topAuthorViewShare: 46,
      sampleSufficient: true,
      topCreators: ['alice', 'bob'],
    },
  });
  assert.ok(fact, '没有渲染出"带货内容"这一条');
  assert.match(fact.value, /带货达人 12/);
  assert.match(fact.value, /相关视频 20/);
  assert.match(fact.note, /最高达人占播放 46%/);
});

test('样本不足必须写"只作参考"，不许拿几条视频当结论', () => {
  const fact = contentFact({content: {creators: 1, videos: 2, effectiveVideos: 1, sampleSufficient: false}});
  assert.match(fact.note, /样本不足，只作参考/);
});

test('没有内容信号时不出这一条（别印一行空的）', () => {
  assert.equal(contentFact({ads: null, content: null}), undefined);
  assert.equal(contentFact(null), undefined);
});

test('briefProduct 透传对手侧信号给卡片（不透传则情报段永远是空的）', () => {
  const row = {id: 'T1', title: 'x', signals: {content: {creators: 3}}};
  const brief = briefProduct({
    row,
    index: 0,
    verdict: '可做',
    score: 1,
    flags: {meet: [], miss: [], unknown: [], notes: []},
    hard: [],
    pending: [],
    notes: [],
  });
  assert.deepEqual(brief.signals, {content: {creators: 3}});
});
