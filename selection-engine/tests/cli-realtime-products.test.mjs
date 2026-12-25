// 命令行通道里 2026-12-09 新接的两样：图搜相似品、买家问答。离线：call 和 sleep 都注入假的，不发请求。
// 回包形状照 2026-11-27 留痕抄。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALEXA_BOILERPLATE,
  IMAGE_SIMILAR_SITES,
  fetchBuyerQuestions,
  fetchImageSimilar,
  parseBuyerQuestions,
  parseImageSimilar,
} from '../platforms/amazon/cli.mjs';
import {fakeCli, noSleep} from './_cli-realtime-products-helpers.mjs';

const SIMILAR_ROWS = [
  {
    Asin: 'B0H3C243XY',
    Brand: 'Vioranex',
    Star: 4,
    Ratings: 2,
    Price: 10999,
    ListPrice: 0,
    Title: '3-Tier Wire Shelving Unit with Wheels',
    Photo: 'https://img/a.jpg',
  },
  {Asin: 'B0GMXDZ2DH', Brand: '', Star: 0, Ratings: 0, Price: 0, ListPrice: 0, Title: '', Photo: ''},
  {
    Asin: 'B09GM54ZZX',
    Brand: 'Alpen',
    Star: 5,
    Ratings: 922,
    Price: 3597,
    ListPrice: 3999,
    Title: 'Alpen bin',
    Photo: 'https://img/c.jpg',
  },
  {Asin: '', Brand: 'x', Star: 5, Ratings: 9, Price: 100, ListPrice: 0, Title: 'no asin', Photo: ''},
];
const QA_ROWS = [
  {
    Asin: 'B0BC8VSWC7',
    VariationAsin: 'B0BC8VSWC7',
    AlexaQuestions: 'Compare with similar',
    Answer: 'The Vtopmart set is the best fit...',
    ItemIndex: 1,
    ItemTotal: 5,
  },
  {
    Asin: 'B0BC8VSWC7',
    VariationAsin: 'B0BC8VSWC7',
    AlexaQuestions: 'Why you might like this',
    Answer: 'The Vtopmart 6 Pack...',
    ItemIndex: 2,
    ItemTotal: 5,
  },
  {
    Asin: 'B0BC8VSWC7',
    VariationAsin: 'B0BC8VSWC7',
    AlexaQuestions: 'Do they come with labels?',
    Answer: 'No, ...',
    ItemIndex: 3,
    ItemTotal: 5,
  },
  {
    Asin: 'B0BC8VSWC7',
    VariationAsin: 'B0BC8VSWC7',
    AlexaQuestions: 'Are they easy to open?',
    Answer: 'Mostly, yes...',
    ItemIndex: 4,
    ItemTotal: 5,
  },
  {
    Asin: 'B0BC8VSWC7',
    VariationAsin: 'B0BC8VSWC7',
    AlexaQuestions: 'Can the bins be used in a refrigerator?',
    Answer: 'Yes...',
    ItemIndex: 5,
    ItemTotal: 5,
  },
];

test('图搜回包 → 行：分读成元，0 读成"没有"；没有 ASIN 的行丢掉；日本站不读价格', () => {
  const rows = parseImageSimilar(SIMILAR_ROWS);
  assert.deepEqual(
    rows.map((r) => [r.asin, r.brand, r.star, r.ratings, r.price, r.listPrice]),
    [
      ['B0H3C243XY', 'Vioranex', 4, 2, 109.99, null],
      ['B0GMXDZ2DH', null, null, null, null, null],
      ['B09GM54ZZX', 'Alpen', 5, 922, 35.97, 39.99],
    ],
  );
  assert.equal(rows[0].image, 'https://img/a.jpg');
  assert.equal(rows[0].title, '3-Tier Wire Shelving Unit with Wheels');
  const jp = parseImageSimilar(SIMILAR_ROWS, {site: 'JP'});
  assert.equal(jp[0].price, null, '日本站：回包单位没留痕可对，价格不读');
  assert.equal(jp[0].ratings, 2, '评论数照读');
  assert.deepEqual(parseImageSimilar(null), []);
  assert.deepEqual(parseImageSimilar({Data: []}), [], '不是数组就当空，不抛');
  assert.deepEqual([...IMAGE_SIMILAR_SITES], ['US', 'GB', 'DE', 'FR', 'IN', 'JP', 'ES', 'IT']);
});

test('图搜端到端：提交 → 每轮查状态顺手取结果 → 取到行就算完；链接按 ImageUrl 传', async () => {
  const {calls, call} = fakeCli({
    SimilarProductRealtimeRequest: [{Code: 0, Data: 137373}],
    SimilarProductRealtimeRequestStatusQuery: [
      {Code: 0, Data: [{TaskId: 137373, Status: 99}]},
      {Code: 0, Data: [{TaskId: 137373, Status: 99}]},
    ],
    SimilarProductRealtimeRequestCollection: [
      {Code: 0, Data: null},
      {Code: 0, Data: SIMILAR_ROWS},
    ],
  });
  const out = await fetchImageSimilar({
    image: ' https://img/a.jpg ',
    site: 'US',
    maxPolls: 5,
    pollMs: 1,
    sleep: noSleep,
    call,
  });
  assert.equal(out.ok, true);
  assert.equal(out.taskId, 137373);
  assert.equal(out.rows.length, 3);
  assert.equal(out.polls, 2);
  assert.equal(out.reason, null);
  assert.deepEqual(
    calls.map((c) => c.endpoint),
    [
      'SimilarProductRealtimeRequest',
      'SimilarProductRealtimeRequestStatusQuery',
      'SimilarProductRealtimeRequestCollection',
      'SimilarProductRealtimeRequestStatusQuery',
      'SimilarProductRealtimeRequestCollection',
    ],
  );
  assert.deepEqual(calls[0].params, {ImageUrl: 'https://img/a.jpg'}, '链接按留痕跑通过的 ImageUrl 键传');
  assert.equal(calls[0].opts.platform, 'amazon');
  assert.deepEqual(calls[1].params, {update: 2});
  assert.deepEqual(calls[2].params, {taskId: '137373'});
});

test('图搜：状态翻了（不是 99）但一条都没有 → 不 ok，按字典说原因；积分不够 / 采集失败各说各的', async () => {
  const run = async (status) => {
    const {call} = fakeCli({
      SimilarProductRealtimeRequest: [{Code: 0, Data: 7}],
      SimilarProductRealtimeRequestStatusQuery: [{Code: 0, Data: [{TaskId: 7, Status: status}]}],
      SimilarProductRealtimeRequestCollection: [{Code: 0, Data: []}],
    });
    return fetchImageSimilar({image: 'https://img/a.jpg', sleep: noSleep, call});
  };
  const done = await run(0);
  assert.equal(done.ok, false);
  assert.equal(done.statusLabel, '完成');
  assert.equal(done.reason, '搜完了，没有相似品');
  const noCredit = await run(4);
  assert.equal(noCredit.reason, '任务根本没执行，需要充值');
  const unknown = await run(77);
  assert.equal(unknown.reason, '任务结束（状态码 77）但结果是空的', '不认识的码不许编');
});

test('图搜：等超时抛错（不落缓存）；提交没回任务号、站点不支持、没给图各报各的', async () => {
  const {call} = fakeCli({
    SimilarProductRealtimeRequest: [{Code: 0, Data: 5}],
    SimilarProductRealtimeRequestStatusQuery: [
      {Code: 0, Data: [{TaskId: 5, Status: 99}]},
      {Code: 0, Data: [{TaskId: 5, Status: 99}]},
    ],
    SimilarProductRealtimeRequestCollection: [
      {Code: 0, Data: null},
      {Code: 0, Data: null},
    ],
  });
  await assert.rejects(
    fetchImageSimilar({image: 'BASE64', site: 'US', maxPolls: 2, pollMs: 30000, sleep: noSleep, call}),
    /图搜任务 5 等了 1 分钟还在采：稍后重跑会重新提交、重新计费/,
  );

  const noTask = fakeCli({SimilarProductRealtimeRequest: [{Code: 0, Data: null}]});
  const a = await fetchImageSimilar({image: 'https://img/a.jpg', sleep: noSleep, call: noTask.call});
  assert.equal(a.ok, false);
  assert.equal(a.reason, '提交没返回任务号');
  assert.equal(noTask.calls.length, 1, '提交没回任务号就不再往下查');

  const b = await fetchImageSimilar({image: 'https://img/a.jpg', site: 'CA', sleep: noSleep, call: fakeCli({}).call});
  assert.equal(b.ok, false);
  assert.match(b.reason, /图搜只支持 US \/ GB \/ DE \/ FR \/ IN \/ JP \/ ES \/ IT 站，CA 站没查/);

  await assert.rejects(fetchImageSimilar({image: '   ', sleep: noSleep, call: fakeCli({}).call}), /需要图片/);
  await assert.rejects(
    fetchImageSimilar({
      image: 'https://img/a.jpg',
      sleep: noSleep,
      call: () => {
        throw new Error('调用上限');
      },
    }),
    /调用上限/,
  );
});

test('买家问答回包 → 行：页面固定栏目单独标出来，问题和答案分开', () => {
  const rows = parseBuyerQuestions(QA_ROWS);
  assert.equal(rows.length, 5);
  assert.deepEqual(
    rows.map((r) => r.question),
    [
      'Compare with similar',
      'Why you might like this',
      'Do they come with labels?',
      'Are they easy to open?',
      'Can the bins be used in a refrigerator?',
    ],
  );
  assert.deepEqual(
    rows.map((r) => r.boilerplate),
    [true, true, false, false, false],
  );
  assert.equal(rows[2].answer, 'No, ...');
  assert.equal(rows[2].total, 5);
  assert.deepEqual([...ALEXA_BOILERPLATE], ['compare with similar', 'why you might like this']);
  assert.deepEqual(parseBuyerQuestions(null), []);
  assert.deepEqual(parseBuyerQuestions([{Asin: 'x'}]), [], '没有问题字段的行丢掉');
});

test('买家问答端到端：提交拿到任务号 → 查状态 + 取结果；固定栏目不算买家的提问', async () => {
  const {calls, call} = fakeCli({
    AlexaQuestionsCollection: [{Code: 0, Data: 220911}],
    AlexaQuestionsCollectionStatusQuery: [{Code: 0, Data: [{TaskId: 220911, Status: 99}]}],
    AlexaQuestionsCollectionResultQuery: [{Code: 0, Data: QA_ROWS}],
  });
  const out = await fetchBuyerQuestions({asin: 'B0BC8VSWC7', sleep: noSleep, call});
  assert.equal(out.ok, true);
  assert.equal(out.taskId, 220911);
  assert.equal(out.questions.length, 3, '五条里两条是页面固定栏目');
  assert.equal(out.boilerplate.length, 2);
  assert.equal(out.total, 5);
  assert.equal(out.reason, null);
  assert.equal(out.polls, 0, '第一轮就取到，没等');
  assert.deepEqual(
    calls.map((c) => c.endpoint),
    ['AlexaQuestionsCollection', 'AlexaQuestionsCollectionStatusQuery', 'AlexaQuestionsCollectionResultQuery'],
  );
  assert.deepEqual(calls[0].params, {asin: 'B0BC8VSWC7'});
  assert.deepEqual(calls[1].params, {asin: 'B0BC8VSWC7', update: 48});
  assert.deepEqual(calls[2].params, {taskId: '220911'});
});

test('买家问答：提交时回"采集中"（code=99）→ 不重复提交，按 ASIN 找到在途任务接着等', async () => {
  const {calls, call} = fakeCli({
    AlexaQuestionsCollection: [new Error('CLI 业务错误 AlexaQuestionsCollection: code=99 message=正在采集')],
    // 三次查状态：先按 ASIN 找到在途任务一次，之后每轮一次
    AlexaQuestionsCollectionStatusQuery: [
      {Code: 0, Data: [{TaskId: 220484, Status: 99}]},
      {Code: 0, Data: [{TaskId: 220484, Status: 99}]},
      {Code: 0, Data: [{TaskId: 220484, Status: 99}]},
    ],
    AlexaQuestionsCollectionResultQuery: [
      {Code: 0, Data: null},
      {Code: 0, Data: QA_ROWS.slice(2)},
    ],
  });
  const out = await fetchBuyerQuestions({asin: 'B0CVM8TXHP', sleep: noSleep, call});
  assert.equal(out.ok, true);
  assert.equal(out.taskId, 220484);
  assert.equal(out.questions.length, 3);
  assert.equal(out.polls, 1);
  assert.match(out.note, /没重复提交/);
  assert.equal(calls.filter((c) => c.endpoint === 'AlexaQuestionsCollection').length, 1, '只提交了一次');
  // 别的业务错误照旧抛，不当成"采集中"
  const {call: call2} = fakeCli({
    AlexaQuestionsCollection: [new Error('CLI 业务错误 AlexaQuestionsCollection: code=4 message=积分不足')],
  });
  await assert.rejects(fetchBuyerQuestions({asin: 'B0CVM8TXHP', sleep: noSleep, call: call2}), /code=4/);
});

test('买家问答：状态翻了却一条没有 → 采完了没问答；全是固定栏目 → 没有买家的提问；等超时抛错；没任务号照实说', async () => {
  const empty = fakeCli({
    AlexaQuestionsCollection: [{Code: 0, Data: 9}],
    AlexaQuestionsCollectionStatusQuery: [{Code: 0, Data: [{TaskId: 9, Status: 0}]}],
    AlexaQuestionsCollectionResultQuery: [{Code: 0, Data: []}],
  });
  const a = await fetchBuyerQuestions({asin: 'B0X', sleep: noSleep, call: empty.call});
  assert.equal(a.ok, false);
  assert.equal(a.reason, '采完了，这个品没有问答');

  const onlyBoiler = fakeCli({
    AlexaQuestionsCollection: [{Code: 0, Data: 9}],
    AlexaQuestionsCollectionStatusQuery: [{Code: 0, Data: [{TaskId: 9, Status: 0}]}],
    AlexaQuestionsCollectionResultQuery: [{Code: 0, Data: QA_ROWS.slice(0, 2)}],
  });
  const b = await fetchBuyerQuestions({asin: 'B0X', sleep: noSleep, call: onlyBoiler.call});
  assert.equal(b.ok, false);
  assert.equal(b.boilerplate.length, 2);
  assert.equal(b.reason, '采到的都是页面固定栏目，没有买家的提问');

  const slow = fakeCli({
    AlexaQuestionsCollection: [{Code: 0, Data: 9}],
    AlexaQuestionsCollectionStatusQuery: [
      {Code: 0, Data: [{TaskId: 9, Status: 99}]},
      {Code: 0, Data: [{TaskId: 9, Status: 99}]},
    ],
    AlexaQuestionsCollectionResultQuery: [
      {Code: 0, Data: null},
      {Code: 0, Data: null},
    ],
  });
  await assert.rejects(
    fetchBuyerQuestions({asin: 'B0X', maxPolls: 1, pollMs: 30000, sleep: noSleep, call: slow.call}),
    /买家问答任务 9 等了 1 分钟还在采：稍后重跑会接着等这个任务，不重复提交/,
  );

  const none = fakeCli({
    AlexaQuestionsCollection: [new Error('CLI 业务错误 AlexaQuestionsCollection: code=99 message=正在采集')],
    AlexaQuestionsCollectionStatusQuery: [{Code: 0, Data: []}],
  });
  const c = await fetchBuyerQuestions({asin: 'B0X', sleep: noSleep, call: none.call});
  assert.equal(c.ok, false);
  assert.match(c.reason, /没拿到任务号/);

  await assert.rejects(fetchBuyerQuestions({asin: '', sleep: noSleep, call: fakeCli({}).call}), /需要 asin/);
});

test('买家问答（2026-12-09 真跑后的修正）：任务没跑完时取结果也回 code=99——接着等，不当失败；提交回 code=99 时任务号就在回包里，不必再查状态', async () => {
  const {calls, call} = fakeCli({
    AlexaQuestionsCollection: [
      Object.assign(
        new Error('CLI 业务错误 AlexaQuestionsCollection: code=99 message=正在实时抓取该产品信息，预计耗时5分钟'),
        {code: 99, body: {Code: 99, Data: 266126}},
      ),
    ],
    AlexaQuestionsCollectionStatusQuery: [
      {Code: 0, Data: [{TaskId: 266126, Status: 99}]},
      {Code: 0, Data: [{TaskId: 266126, Status: 99}]},
      {Code: 0, Data: [{TaskId: 266126, Status: 99}]},
    ],
    AlexaQuestionsCollectionResultQuery: [
      new Error('CLI 业务错误 AlexaQuestionsCollectionResultQuery: code=99 message=正在实时抓取该产品信息'),
      new Error('CLI 业务错误 AlexaQuestionsCollectionResultQuery: code=99 message=正在实时抓取该产品信息'),
      {Code: 0, Data: QA_ROWS},
    ],
  });
  const out = await fetchBuyerQuestions({asin: 'B0BC8VSWC7', sleep: noSleep, call});
  assert.equal(out.ok, true);
  assert.equal(out.taskId, 266126, '任务号取自提交那步的 code=99 回包');
  assert.equal(out.questions.length, 3);
  assert.equal(out.polls, 2, '取结果两次回"采集中"，第三轮才拿到');
  assert.match(out.note, /没重复提交/);
  assert.deepEqual(
    calls.map((c) => c.endpoint),
    [
      'AlexaQuestionsCollection',
      'AlexaQuestionsCollectionStatusQuery',
      'AlexaQuestionsCollectionResultQuery',
      'AlexaQuestionsCollectionStatusQuery',
      'AlexaQuestionsCollectionResultQuery',
      'AlexaQuestionsCollectionStatusQuery',
      'AlexaQuestionsCollectionResultQuery',
    ],
    '有了任务号就不再为"找任务"多查一次状态',
  );
  // 取结果回别的业务错误：照旧抛，不当成在途
  const {call: call2} = fakeCli({
    AlexaQuestionsCollection: [{Code: 0, Data: 9}],
    AlexaQuestionsCollectionStatusQuery: [{Code: 0, Data: [{TaskId: 9, Status: 99}]}],
    AlexaQuestionsCollectionResultQuery: [
      new Error('CLI 业务错误 AlexaQuestionsCollectionResultQuery: code=4 message=积分不足'),
    ],
  });
  await assert.rejects(fetchBuyerQuestions({asin: 'B0X', sleep: noSleep, call: call2}), /code=4/);
});
