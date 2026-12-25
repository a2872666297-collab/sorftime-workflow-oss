// demand-evidence.test.mjs — Reddit/买家原声是"旁证"：相关度分档、空数据不当"没人讨论"。
import test from 'node:test';
import assert from 'node:assert/strict';

import {analyzeCustomersSay, analyzeRedditPosts, buildDemandEvidence} from '../analyzers/demand-evidence.mjs';

// 形状照 2026-11-26 reddit_post_search("laundry basket") 的真实返回写；首条就是那篇家庭吵架帖
const laundryRaw = {
  data: [
    {
      item_index: 1,
      item_total: 1000,
      reddit_id: 't3_a',
      subreddit: 'r/AmIOverreacting',
      published_time: '2026-06-23',
      post_type: 'problem',
      main_post_sentiment: 'negative',
      product: 'laundry',
      summary: 'User feels overreacted to after being rudely criticized by their brother for not doing laundry.',
      like_count: 8,
      reply_count: 15,
      url: '',
    },
    {
      item_index: 2,
      item_total: 1000,
      reddit_id: 't3_b',
      subreddit: 'r/CleaningTips',
      published_time: '2026-08-02',
      post_type: 'problem',
      main_post_sentiment: 'negative',
      product: 'laundry basket',
      summary: 'My laundry basket fell apart at the handles after two weeks.',
      like_count: 120,
      reply_count: 40,
      url: '',
    },
    {
      item_index: 3,
      item_total: 1000,
      reddit_id: 't3_c',
      subreddit: 'r/BuyItForLife',
      published_time: '2026-09-11',
      post_type: 'innovation',
      main_post_sentiment: 'neutral',
      product: 'laundry basket',
      summary: 'Looking for a sturdy laundry basket that does not tip over when full.',
      like_count: 300,
      reply_count: 90,
      url: '',
    },
    {
      item_index: 4,
      item_total: 1000,
      reddit_id: 't3_d',
      subreddit: 'r/MachineLearning',
      published_time: '2026-07-01',
      post_type: 'discussion',
      main_post_sentiment: 'neutral',
      product: 'basket',
      summary: 'Gradient boosting is a whole basket of tricks.',
      like_count: 5,
      reply_count: 1,
      url: '',
    },
  ],
};

test('Reddit 相关度分宽/严：只提到 laundry 的吵架帖不算严口径', () => {
  const r = analyzeRedditPosts(laundryRaw, {keyword: 'laundry basket'});
  assert.equal(r.ok, true);
  assert.equal(r.total, 4);
  assert.equal(r.itemTotal, 1000);
  assert.equal(r.relevant.loose, 4, '宽口径：命中 laundry 或 basket 任一个');
  assert.equal(r.relevant.strict, 2, '严口径：laundry 和 basket 都要出现');
  assert.match(r.relevanceVerdict, /严口径 2 条：需人工读样本确认/);
  assert.match(r.relevant.note, /宽口径会混进无关帖/);
});

test('严口径为 0 时必须直说"不能当需求证据"（2026-11-26 实测 quilted basket：宽 10、严 0，全是缝纫帖）', () => {
  const raw = {
    data: [
      {
        reddit_id: 't3_1',
        subreddit: 'r/sewing',
        post_type: 'experience_share',
        main_post_sentiment: 'positive',
        product: 'quilted bag',
        summary: 'A craft project involving a quilted bag made from scraps.',
        like_count: 1569,
        reply_count: 31,
      },
      {
        reddit_id: 't3_2',
        subreddit: 'r/Pareidolia',
        post_type: 'discussion',
        main_post_sentiment: 'neutral',
        product: 'basket',
        summary: 'A basket of craft supplies.',
        like_count: 394,
        reply_count: 2,
      },
    ],
  };
  const r = analyzeRedditPosts(raw, {keyword: 'quilted basket'});
  assert.equal(r.relevant.loose, 2);
  assert.equal(r.relevant.strict, 0);
  assert.match(r.relevanceVerdict, /严口径 0 条：命中的 2 条都只沾一个词，不能当这个品的需求证据/);
});

test('Reddit 热度与情绪按宽口径统计，样本按点赞+回复排序', () => {
  const r = analyzeRedditPosts(laundryRaw, {keyword: 'laundry basket'});
  assert.equal(r.engagement.likes, 8 + 120 + 300 + 5);
  assert.equal(r.engagement.replies, 15 + 40 + 90 + 1);
  assert.equal(r.negativeSharePct, 50);
  assert.equal(r.samples[0].subreddit, 'r/BuyItForLife', '300 赞 + 90 回排第一');
  assert.equal(r.dateRange.from, '2026-06-23');
  assert.equal(r.topSubreddits.length, 4);
});

test('Reddit 空数据：ok:false + 写明"不能当没人讨论"，热度一律 null', () => {
  const r = analyzeRedditPosts({data: []}, {keyword: 'quilted basket'});
  assert.equal(r.ok, false);
  assert.equal(r.dataAvailable, false);
  assert.equal(r.negativeSharePct, null);
  assert.ok(r.missing.includes('redditPosts'));
  assert.match(r.note, /不能当/);
});

test('Reddit 也吃适配器映射后的 {posts} 形状', () => {
  const mapped = {
    itemTotal: 1000,
    posts: laundryRaw.data.map((p) => ({
      id: p.reddit_id,
      subreddit: p.subreddit,
      publishedAt: p.published_time,
      postType: p.post_type,
      sentiment: p.main_post_sentiment,
      product: p.product,
      summary: p.summary,
      likes: p.like_count,
      replies: p.reply_count,
    })),
  };
  const r = analyzeRedditPosts(mapped, {keyword: 'laundry basket'});
  assert.equal(r.relevant.strict, 2);
  assert.equal(r.itemTotal, 1000);
  assert.equal(r.samples[0].postType, 'innovation');
});

test('买家原声：痛点/卖点按正负向提及排序', () => {
  const r = analyzeCustomersSay({
    summary: 'Customers like the look but say the handles tear.',
    topics: [
      {topic: 'handle', group: 'quality', mention: 50, positive: 5, negative: 40},
      {topic: 'size', group: 'fit', mention: 30, positive: 25, negative: 3},
    ],
    totals: {mention: 80, positive: 30, negative: 43, negativeShare: 53.75},
  });
  assert.equal(r.ok, true);
  assert.equal(r.thinSample, false, '80 条提及不算薄');
  assert.equal(r.topNegative[0].topic, 'handle');
  assert.equal(r.topPositive[0].topic, 'size');
  assert.equal(r.negativeSharePct, 53.75);
  assert.equal(analyzeCustomersSay(null).ok, false);
});

test('评论少的品：样本太薄要标出来，痛点排名只能当线索', () => {
  // 洗衣篮 2026-11-26 实测：57 条评论只聚出 13 条提及
  const r = analyzeCustomersSay({
    topics: [
      {topic: 'size', mention: 7, positive: 7, negative: 0},
      {topic: 'appearance', mention: 6, positive: 5, negative: 1},
    ],
    totals: {mention: 13, positive: 12, negative: 1, negativeShare: 7.69},
  });
  assert.equal(r.thinSample, true);
  assert.match(r.note, /样本只有 13 条提及/);
});

test('合并：任一来源有数据即 ok；全失败如实报，不编内容', () => {
  const ok = analyzeRedditPosts(laundryRaw, {keyword: 'laundry basket'});
  assert.equal(buildDemandEvidence({reddit: ok}).ok, true);
  const none = buildDemandEvidence({reddit: {ok: false, note: '无数据'}});
  assert.equal(none.ok, false);
  assert.ok(none.caveats.some((c) => /仅凭 Reddit 不足以判断痛点|没有评论原声/.test(c)));
});
