// rival-words.test.mjs — 搜词对口判定：本地模型答了就用它的；一个词一次问；漏答的单独再问一次；本地模型没开就明说"判不了"。全程离线，问模型的函数换成假的
import './_offline.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {judgeRivalWords} from '../audit/rival-words.mjs';

const lead = 'Decorative Book for Home Decor, Set of 4 Stylish Fake Books';
const words = [
  {
    word: 'decorative books for home decor',
    results: ['ZICOTO Beautiful Decorative Books Set of 2', 'Vintage Faux Book Box Set of 3'],
  },
  {
    word: 'stockholm room decor',
    results: ['Bedsure Soft Throw Blanket for Couch Decor', 'upsimples 12x12 Picture Frame'],
  },
];
/** 假的"问模型"：answers 里按词放它每次的回答（数组里的第几项就是第几次问它的回答）；没准备的一律答空 */
const fakeRun = (answers) => {
  const asked = [];
  const seen = new Map();
  const run = async (task, input) => {
    assert.equal(task, 'rival-word');
    assert.equal(input.lead, lead);
    asked.push(input.words);
    const word = input.words[0].word;
    const n = seen.get(word) ?? 0;
    seen.set(word, n + 1);
    return {ok: true, value: {words: answers[word]?.[n] ?? []}, ms: 5};
  };
  run.asked = asked;
  return run;
};

test('一个词一次问；每个词拿到对口 / 不对口和理由；空标题、没词的不进输入', async () => {
  const run = fakeRun({
    'decorative books for home decor': [[{id: '1', onTarget: true, reason: '都是装饰书'}]],
    'stockholm room decor': [[{id: '2', onTarget: false, reason: '是毯子和相框'}]],
    y: [[], []],
  });
  const {verdicts, stats} = await judgeRivalWords(
    lead,
    [...words, {word: '', results: ['x']}, {word: 'y', results: ['', null]}],
    {run},
  );
  // 每次只问一个词，带着原来的编号；y 没答上，再问一次还是没答，不纠缠
  assert.deepEqual(
    run.asked.map((ws) => [ws.length, ws[0].id, ws[0].word, ws[0].results.length]),
    [
      [1, 1, 'decorative books for home decor', 2],
      [1, 2, 'stockholm room decor', 2],
      [1, 3, 'y', 0],
      [1, 3, 'y', 0],
    ],
    '没有词的不进输入；空标题去掉',
  );
  assert.deepEqual(verdicts.get('decorative books for home decor'), {onTarget: true, reason: '都是装饰书'});
  assert.deepEqual(verdicts.get('stockholm room decor'), {onTarget: false, reason: '是毯子和相框'});
  assert.equal(verdicts.has('y'), false);
  assert.deepEqual(stats, {words: 3, calls: 4, ms: 20, available: true, off: 1, unanswered: 1});
});

test('漏答的单独再问一次；答的编号对不上不算答；本地模型没开就明说，不编结论', async () => {
  // b 第一次没答、第二次按原编号答了
  const retried = fakeRun({a: [[{id: '1', onTarget: true}]], b: [[], [{id: '2', onTarget: false, reason: '礼品篮'}]]});
  const r1 = await judgeRivalWords(
    lead,
    [
      {word: 'a', results: ['t']},
      {word: 'b', results: ['Chocolate Gift Basket']},
    ],
    {run: retried},
  );
  assert.deepEqual(r1.verdicts.get('a'), {onTarget: true, reason: ''});
  assert.deepEqual(r1.verdicts.get('b'), {onTarget: false, reason: '礼品篮'});
  assert.equal(r1.stats.calls, 3);
  assert.equal(r1.stats.unanswered, 0);
  assert.equal(r1.stats.off, 1);
  // 两次都没答
  const twice = await judgeRivalWords(lead, [{word: 'a', results: ['t']}], {run: fakeRun({a: [[], []]})});
  assert.equal(twice.verdicts.size, 0);
  assert.equal(twice.stats.calls, 2);
  assert.equal(twice.stats.unanswered, 1);
  assert.equal(twice.stats.available, true, '模型开着，只是没答');
  // 本地模型没开（askLocal 回 available=false）：问一次就停，后面的词不问
  const calls = [];
  const off = await judgeRivalWords(lead, words, {
    run: async (task, input) => {
      calls.push(input.words[0].word);
      return {ok: false, errors: ['connect ECONNREFUSED'], available: false};
    },
  });
  assert.equal(off.verdicts.size, 0);
  assert.equal(off.stats.available, false);
  assert.equal(off.stats.calls, 1);
  assert.equal(off.stats.unanswered, 2);
  assert.deepEqual(calls, ['decorative books for home decor']);
  // 答的编号对不上 = 没答：再问一次，还是对不上就算没结论
  const thrown = await judgeRivalWords(lead, [{word: 'a', results: ['t']}], {
    run: async () => ({ok: true, value: {words: [{id: '9', onTarget: true}]}, ms: 1}),
  });
  assert.equal(thrown.stats.calls, 2);
  assert.equal(thrown.verdicts.size, 0);
  // 问模型时抛错了：记一次调用，不把整次拖垮
  const boom = await judgeRivalWords(lead, [{word: 'a', results: ['t']}], {
    run: async () => {
      throw new Error('boom');
    },
  });
  assert.equal(boom.stats.calls, 1);
  assert.equal(boom.stats.available, true, '不知道开没开，不冒充"没开"');
  assert.equal(boom.verdicts.size, 0);
  // 没有词可问：不调模型
  const none = await judgeRivalWords(lead, [], {run: fakeRun({})});
  assert.equal(none.stats.calls, 0);
  assert.equal(none.stats.available, true);
});
