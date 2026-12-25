// demand-seeds.test.mjs — 社媒帖子 → 选品方向词候选。
//
// 验证两件事：
//   1. 纯函数（抽短语 / 压方向词）的规矩：高频进、低频丢、品牌/平台/停用词不进、大小写合并；
//   2. 取数封装（demandSeeds）的规矩：只打约定的工具与页数、失败各记各的 note、
//      一条都没抓到必须 ok:false（不许拿空数组冒充"没有需求"）。
//
// 全程离线：offlineEnv() 把留痕/台账指到临时目录，fakeMcp() 用假 fetch 顶 MCP 端点。
// 不发真实请求、不花额度、不污染 demo_raw.jsonl 与 call-ledger.jsonl。
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv, fakeMcp} from './_offline.mjs';

// 必须先指好离线落点，再动态 import：budget.mjs / mcp.mjs 在模块加载时读环境变量定台账位置
offlineEnv();
const {startRun, stats} = await import('../platforms/core/budget.mjs');
const {demandSeeds, extractPainPhrases, toDirectionWords, isOnTopic, keywordTokens} =
  await import('../programs/select/demand-seeds.mjs');

// 形状照 reddit_post_search / quora_question_search 的真实字段写（title/summary/product/like_count）
const REDDIT_POSTS = [
  {
    title: 'Shower caddy keeps falling',
    summary: 'The suction cups on this shower caddy do not hold. Amazon listing said rust proof.',
  },
  {title: 'Rusty Shower Caddy', summary: 'My shower caddy rusted after two months. The suction cups failed.'},
  {title: 'Rubbermaid laundry basket', summary: 'The Rubbermaid laundry basket handle cracked.'},
  {title: 'Laundry basket from Walmart', summary: 'Laundry basket cracked at the handle after a week.'},
  {title: 'Garlic press', summary: 'Garlic press broke after one use.'},
];

const byPhrase = (list, phrase) => list.find((item) => item.phrase === phrase);

test('高频短语进入方向词：2 条帖子都提到的短语才算候选', () => {
  const phrases = extractPainPhrases(REDDIT_POSTS, []);
  const shower = byPhrase(phrases, 'shower caddy');
  assert.ok(shower, 'shower caddy 应被抽出来');
  assert.equal(shower.count, 2, '两条帖子各算一次（同帖内重复不累加）');
  assert.deepEqual(shower.sources, ['reddit']);

  const directions = toDirectionWords(phrases);
  assert.ok(directions.includes('shower caddy'));
  assert.ok(directions.includes('suction cups'), '痛点配件词也是可搜的方向');
  assert.ok(directions.includes('laundry basket'));
});

test('品牌词、平台词、停用词都不进短语（按整词过滤，不误伤 child 里的 hi 之类）', () => {
  const phrases = extractPainPhrases(
    [
      {title: 'The best shower caddy for the bathroom on Amazon'},
      {title: 'Rubbermaid laundry basket'},
      {title: 'Walmart listing for a garlic press'},
    ],
    [],
  );
  const texts = phrases.map((p) => p.phrase);
  for (const bad of ['rubbermaid', 'amazon', 'walmart', 'best', 'the', 'for']) {
    assert.equal(
      texts.some((t) => t.split(' ').includes(bad)),
      false,
      `「${bad}」不该出现在短语里：${texts.join(' / ')}`,
    );
  }
  assert.deepEqual(texts.sort(), ['garlic press', 'laundry basket', 'shower caddy']);
});

test('只出现一次的被丢弃；出现 ≥2 次的留下', () => {
  const phrases = extractPainPhrases(REDDIT_POSTS, []);
  assert.equal(byPhrase(phrases, 'garlic press')?.count, 1, '单次提及仍保留在 phrases 里当线索');
  const directions = toDirectionWords(phrases);
  assert.equal(directions.includes('garlic press'), false, '只出现一次的不是方向词');
  assert.deepEqual(toDirectionWords([{phrase: 'garlic press', count: 1}]), []);
  assert.deepEqual(toDirectionWords([{phrase: 'garlic press', count: 2}]), ['garlic press']);
});

test('大小写与标点统一：Shower Caddy / shower caddy! 合并成一条', () => {
  const phrases = extractPainPhrases([{title: 'Shower Caddy!'}, {summary: 'my shower caddy rusted'}], []);
  const hits = phrases.filter((p) => p.phrase === 'shower caddy');
  assert.equal(hits.length, 1, `只该有一条小写的 shower caddy，实际：${phrases.map((h) => h.phrase).join(' / ')}`);
  assert.equal(hits[0].count, 2, 'Shower Caddy 与 shower caddy 必须合并计数');
  assert.equal(
    phrases.some((p) => /[A-Z]/.test(p.phrase)),
    false,
    '短语一律小写',
  );
});

test('同一短语出现在 Reddit 和 Quora：sources 两个都记，顺序固定', () => {
  const phrases = extractPainPhrases([{summary: 'shower caddy rusted'}], [{title: 'why is my shower caddy rusting'}]);
  const hit = byPhrase(phrases, 'shower caddy');
  assert.equal(hit.count, 2);
  assert.deepEqual(hit.sources, ['quora', 'reddit']);
});

test('近似短语只留一个：shower caddy 与 shower caddy rust 不重复占位', () => {
  const directions = toDirectionWords([
    {phrase: 'shower caddy rust', count: 5},
    {phrase: 'shower caddy', count: 4},
    {phrase: 'garlic press', count: 2},
  ]);
  assert.deepEqual(directions, ['shower caddy rust', 'garlic press'], '高频的长短语优先，重叠 ≥2 词的短短语让位');
});

test('minCount 门槛与 max 上限可调，且短语最多压成 3 词', () => {
  const phrases = [
    {phrase: 'a b', count: 3},
    {phrase: 'c d', count: 2},
    {phrase: 'e f', count: 1},
    {phrase: 'one two three four five', count: 3},
  ];
  assert.deepEqual(toDirectionWords(phrases, {minCount: 3}).slice(0, 2), ['a b', 'one two three']);
  assert.equal(toDirectionWords(phrases, {minCount: 1, max: 2}).length, 2);
});

test('空输入：纯函数返回空，demandSeeds 直接 ok:false 且不发请求', async () => {
  assert.deepEqual(extractPainPhrases([], []), []);
  assert.deepEqual(toDirectionWords([]), []);

  startRun({label: 'demand-seeds-test-empty-keyword', maxCalls: 10});
  const res = await demandSeeds({keyword: '   '});
  assert.equal(res.ok, false);
  assert.deepEqual(res.directions, []);
  assert.equal(res.calls, 0, 'keyword 为空不该发任何请求');
  assert.match(res.note, /keyword 为空/);
});

test('两个来源都无数据：ok:false + note 明说"不能当没有需求"，不返回空数组冒充', async () => {
  startRun({label: 'demand-seeds-test-no-data', maxCalls: 10});
  const calls = fakeMcp(() => 'No data available.');
  const res = await demandSeeds({keyword: 'garlic press'});
  assert.equal(res.ok, false);
  assert.deepEqual(res.directions, []);
  assert.deepEqual(res.phrases, []);
  assert.deepEqual(res.counts, {posts: 0, questions: 0, comments: 0});
  assert.equal(res.calls, 2, 'Reddit 第 1 页无数据就停，不再翻第 2 页；Quora 1 次');
  assert.deepEqual(
    calls.map((c) => c.tool),
    ['reddit_post_search', 'quora_question_search'],
  );
  assert.match(res.note, /不能当"没有需求"/);
  assert.match(res.note, /reddit 第 1 页无数据/);
  assert.match(res.note, /quora 无数据/);
});

test('取数封装：只打约定的工具/页数，评论只取互动最高的前 N 帖', async () => {
  startRun({label: 'demand-seeds-test-e2e', maxCalls: 20});
  const calls = fakeMcp((tool, args) => {
    if (tool === 'reddit_post_search' && args.page === 1) {
      return {
        data: [
          {
            reddit_id: 't3_p1',
            subreddit: 'r/test',
            product: '',
            summary: 'Shower caddy keeps falling, the suction cups will not hold.',
            like_count: 10,
            reply_count: 2,
            item_total: 40,
          },
          {
            reddit_id: 't3_p2',
            subreddit: 'r/test',
            product: '',
            summary: 'My shower caddy rusted. Suction cups failed after two months.',
            like_count: 50,
            reply_count: 9,
            item_total: 40,
          },
        ],
      };
    }
    if (tool === 'reddit_post_search' && args.page === 2) return {data: []};
    if (tool === 'reddit_comment_request') {
      return {data: [{comment_id: 't1_x', content: 'The suction cups on my shower caddy failed too.'}]};
    }
    if (tool === 'quora_question_search') {
      return {
        data: [
          {
            quora_id: 'q1',
            title: 'How do I keep a shower caddy from rusting?',
            summary: 'shower caddy rust',
            product: 'shower caddy',
          },
        ],
      };
    }
    return undefined;
  });

  const res = await demandSeeds({keyword: 'shower caddy rust', comments: 1});
  assert.equal(res.ok, true);
  assert.deepEqual(res.counts, {posts: 2, questions: 1, comments: 1});
  assert.deepEqual(res.relevant, {posts: 2, questions: 1, comments: 1});
  assert.deepEqual(res.directions.slice(0, 2), ['shower caddy', 'suction cups']);
  assert.equal(res.calls, 4);

  assert.deepEqual(
    calls.map((c) => c.tool),
    ['reddit_post_search', 'reddit_post_search', 'reddit_comment_request', 'quora_question_search'],
  );
  assert.deepEqual(calls[0].args, {search_name: 'shower caddy rust', page: 1});
  assert.deepEqual(calls[1].args, {search_name: 'shower caddy rust', page: 2});
  assert.equal(calls[2].args.reddit_id, 't3_p2', '评论只取点赞+回复最高的那帖（comments:1）');
  assert.equal(calls[2].args.page, 1);
  assert.match(res.note, /reddit 2 帖（相关 2） \+ 1 条评论（相关 1）/);
  assert.match(res.note, /quora 1 问（相关 1）/);
  assert.match(res.note, /不等于购买需求/);
  assert.ok(res.elapsedMs >= 0);
  assert.equal(res.keyword, 'shower caddy rust');
  assert.deepEqual(res.sources, ['reddit', 'quora']);
  assert.equal(stats().failed, 0);
});

test('相关度闸：搜索是模糊的，garlic bread / press on nails 这类离题帖不能污染方向词', async () => {
  // 2026-12-01 实测：搜 "garlic press" 的 40 条 Reddit 帖里大半是 garlic bread、press on nails、橱柜按压门
  assert.equal(isOnTopic('garlic press rusted after two weeks', keywordTokens('garlic press')), true);
  assert.equal(isOnTopic('garlic bread recipe', keywordTokens('garlic press')), false);
  assert.equal(
    isOnTopic('rustproof shower caddy', keywordTokens('shower caddy rust')),
    true,
    'rustproof 按词形前缀算 rust',
  );

  startRun({label: 'demand-seeds-test-relevance', maxCalls: 20});
  const calls = fakeMcp((tool, args) => {
    if (tool === 'reddit_post_search' && args.page === 1) {
      return {
        data: [
          {
            reddit_id: 't3_off1',
            product: 'garlic bread',
            summary: 'Community event featuring garlic bread and good vibes. Features include music.',
            like_count: 1,
            reply_count: 2,
          },
          {
            reddit_id: 't3_off2',
            product: 'press on nails',
            summary: 'Purchasing press on nails during Amazon Haul sales.',
            like_count: 2,
            reply_count: 3,
          },
          {
            reddit_id: 't3_on1',
            product: 'garlic press',
            summary: 'Mine is a garlic press; it rusted after two weeks. Solutions include drying it well.',
            like_count: 30,
            reply_count: 8,
          },
          {
            reddit_id: 't3_on2',
            product: 'garlic press',
            summary: 'The garlic press handle cracked; a garlic press is hard to clean.',
            like_count: 20,
            reply_count: 4,
          },
        ],
      };
    }
    if (tool === 'reddit_post_search' && args.page === 2) return {data: []};
    if (tool === 'reddit_comment_request') return 'No data available.';
    if (tool === 'quora_question_search') {
      return {
        data: [
          {quora_id: 'q_off', title: 'Why does my garage always need cleaning?'},
          {quora_id: 'q_on', title: 'Best garlic press for arthritis hands?'},
        ],
      };
    }
    return undefined;
  });

  const res = await demandSeeds({keyword: 'garlic press'});
  assert.equal(res.counts.posts, 4, '抓回来的都计数');
  assert.equal(res.relevant.posts, 2, '只有两个真在讲 garlic press 的帖子进入提炼');
  assert.equal(res.counts.questions, 2);
  assert.equal(res.relevant.questions, 1);
  assert.equal(res.counts.comments, 0, '评论默认不取（噪音大），要开就显式传 comments');
  assert.deepEqual(res.directions, ['garlic press'], '摘要腔与离题词都不能变成方向词');
  assert.match(res.note, /reddit 4 帖里 2 帖离题（搜索是模糊匹配），已剔除/);
  assert.match(res.note, /quora 2 问里 1 问离题/);
  assert.deepEqual(
    calls.map((c) => c.tool),
    ['reddit_post_search', 'reddit_post_search', 'quora_question_search'],
  );
});

test('来源失败独立记 note：Reddit 挂掉，Quora 照常出方向词', async () => {
  startRun({label: 'demand-seeds-test-reddit-fail', maxCalls: 10});
  fakeMcp((tool) => {
    if (tool === 'reddit_post_search') throw new Error('假故障：接口 400');
    if (tool === 'quora_question_search') {
      return {
        data: [
          {quora_id: 'q1', title: 'Best cable organizer for a standing desk?'},
          {quora_id: 'q2', title: 'Cable organizer that actually sticks?'},
        ],
      };
    }
    return undefined;
  });

  const res = await demandSeeds({keyword: 'cable organizer'});
  assert.equal(res.ok, true);
  assert.deepEqual(res.directions, ['cable organizer']);
  assert.deepEqual(res.counts, {posts: 0, questions: 2, comments: 0});
  assert.match(res.note, /reddit 第 1 页失败：假故障/);
  assert.equal(res.calls, 2);
});

test('一个来源失败 + 另一个无数据：ok:false，note 把两种原因都写清', async () => {
  startRun({label: 'demand-seeds-test-mixed-fail', maxCalls: 10});
  fakeMcp((tool) => {
    if (tool === 'reddit_post_search') throw new Error('假故障：接口拒绝');
    return 'No data available.';
  });

  const res = await demandSeeds({keyword: 'garlic press'});
  assert.equal(res.ok, false);
  assert.deepEqual(res.directions, []);
  assert.match(res.note, /reddit 第 1 页失败/);
  assert.match(res.note, /quora 无数据/);
  assert.match(res.note, /不能当"没有需求"/);
});
