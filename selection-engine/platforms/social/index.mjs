// social/index.mjs — Reddit / Quora 社媒需求证据适配器
//
// 重要限制（实测）：
//   2026-11-24 对该平台 6 个工具做了 3 次探测，reddit_post_search 与 quora_question_search
//   全部原样返回字符串 "No data available."。
//   2026-11-26 再探 reddit_post_search("laundry basket") 回了 20 条真实数据（字段见 fromRedditPosts），
//   说明之前是"那个词没数据"，不是接口不可用。帖子搜索因此补了字段映射；
//   **reddit 帖子详情/评论、quora 三个工具仍未见过真实响应**，继续透传并标 verified:false：
//   - 有数据时按原样透传，交给下游人工确认字段
//   - 无数据/错误时返回 dataAvailable:false 与明确 reason，绝不伪造空数组冒充"该话题没人讨论"
//
// 能力只声明 social：它是需求与痛点证据源，不是市场统计源，不能喂 profit/ads 阶段。
// Reddit 是关键词命中，不等于购买需求：相关度分档与人工复核在 analyzers/demand-evidence.mjs。
import {guardedCall as callTool} from '../core/budget.mjs';
import {provenance} from '../core/schema.mjs';

export const notes =
  'Reddit/Quora 只提供需求与痛点证据（用户在抱怨什么），不含销量/价格/广告数据。' +
  'reddit_post_search 字段已按 2026-11-26 一条真实响应映射（reddit_id/subreddit/post_type/情绪/摘要/点赞/回复）；' +
  'reddit 帖子详情/评论与 quora 仍只探测到 "No data available."，形状未验证，透传并标 verified:false；' +
  'Reddit 按关键词命中，不等于购买需求（同一词搜出的首条是家庭吵架帖）；绝不把空响应当成"该话题没有讨论"。';

export function capabilities() {
  return ['social'];
}

export const TOOLS = [
  'reddit_post_search',
  'reddit_post_request',
  'reddit_comment_request',
  'quora_question_search',
  'quora_question_request',
  'quora_answer_request',
];

/** 平台"无数据"的统一识别：实测原样返回字符串，不是 {doc,data} 结构 */
export function isNoData(raw) {
  if (raw === null || raw === undefined) return true;
  if (typeof raw === 'string') return /no data available/i.test(raw.trim()) || raw.trim() === '';
  if (Array.isArray(raw)) return raw.length === 0;
  if (typeof raw === 'object') {
    const d = raw.data;
    if (Array.isArray(d)) return d.length === 0;
    if (typeof d === 'string') return /no data available/i.test(d.trim());
  }
  return false;
}

/**
 * 把任意社媒响应归一成统一证据结构。
 * @param {any} raw
 * @param {{tool:string, args:object, kind?:string}} ctx
 */
export function fromSocialResponse(raw, {tool, args = {}, kind = 'post'} = {}) {
  const base = {
    kind,
    platform: 'social',
    tool,
    dataAvailable: !isNoData(raw),
    verified: false, // 字段形状未验证，永远 false 直到有人核对过真实响应
    items: [],
    // 热度分：只有确认字段后才计算，现在一律 null（不拿 0 冒充"没热度"）
    heat: null,
    provenance: provenance(tool, args, {source: 'mcp'}),
  };

  if (!base.dataAvailable) {
    return {
      ...base,
      reason:
        typeof raw === 'string'
          ? `平台原样返回 "${raw.trim()}"：该话题无结果，或本账号/地区未开通该数据`
          : '响应为空，无法区分"无讨论"与"未开通"',
    };
  }

  // 有数据但形状未知：透传，标 verified:false
  const items = Array.isArray(raw?.data) ? raw.data : Array.isArray(raw) ? raw : [];
  return {
    ...base,
    items,
    itemCount: items.length,
    reason: '已拿到数据，但字段形状未经验证，heat 未计算；使用前需人工核对',
    passthrough: true,
  };
}

/**
 * reddit_post_search 的字段映射（2026-11-26 实测一条真实响应后补，不再纯透传）：
 *   reddit_id / subreddit / author / published_time / post_type / main_post_sentiment /
 *   product / summary / like_count / reply_count / item_total / url
 * 只映射这一层；评论数比例 reply_sentiment_ratio 实测为 null，留 null。
 */
export function fromRedditPosts(raw, {keyword = '', args = {}} = {}) {
  const rows = Array.isArray(raw?.data) ? raw.data : Array.isArray(raw) ? raw : [];
  const base = {
    kind: 'reddit-post',
    platform: 'social',
    tool: 'reddit_post_search',
    keyword,
    dataAvailable: rows.length > 0,
    verified: rows.length ? 'observed-2026-11-26' : false,
    provenance: provenance('reddit_post_search', {search_name: keyword, ...args}, {source: 'mcp'}),
  };
  if (!rows.length) {
    return {...base, posts: [], itemTotal: null, reason: 'Reddit 没返回帖子：无结果或接口未开通，不能当"没人讨论"'};
  }
  return {
    ...base,
    itemTotal: Number.isFinite(Number(rows[0]?.item_total)) ? Number(rows[0].item_total) : null,
    posts: rows.map((r) => ({
      id: r?.reddit_id ?? null,
      subreddit: r?.subreddit ?? null,
      author: r?.author ?? null,
      publishedAt: r?.published_time ?? null,
      postType: r?.post_type ?? null,
      sentiment: r?.main_post_sentiment ?? null,
      product: r?.product ?? null,
      summary: r?.summary ?? null,
      likes: Number.isFinite(Number(r?.like_count)) ? Number(r.like_count) : null,
      replies: Number.isFinite(Number(r?.reply_count)) ? Number(r.reply_count) : null,
      url: r?.url || null,
    })),
    note: '字段形状已按 2026-11-26 一条真实响应映射；post_type/sentiment 为平台标注',
  };
}

/** Reddit 帖子搜索（需求/抱怨） */
export async function redditSearch(searchName, {page = 1, postType = '', sentiment = 0, kind = 'reddit-post'} = {}) {
  const args = {search_name: searchName, page};
  if (postType) args.post_type = postType;
  if (sentiment) args.main_sentiment = sentiment;
  const raw = await callTool('reddit_post_search', args);
  return fromRedditPosts(raw, {keyword: searchName, args, kind});
}

export async function redditPost(redditId) {
  const raw = await callTool('reddit_post_request', {reddit_id: redditId});
  return fromSocialResponse(raw, {
    tool: 'reddit_post_request',
    args: {reddit_id: redditId},
    kind: 'reddit-post-detail',
  });
}

export async function redditComments(redditId, {page = 1} = {}) {
  const raw = await callTool('reddit_comment_request', {reddit_id: redditId, page});
  return fromSocialResponse(raw, {
    tool: 'reddit_comment_request',
    args: {reddit_id: redditId, page},
    kind: 'reddit-comments',
  });
}

/** Quora 问题搜索（购买咨询/抱怨） */
export async function quoraSearch(searchName, {page = 1, postType = '', sentiment = 0} = {}) {
  const args = {search_name: searchName, page};
  if (postType) args.post_type = postType;
  if (sentiment) args.main_sentiment = sentiment;
  const raw = await callTool('quora_question_search', args);
  return fromSocialResponse(raw, {tool: 'quora_question_search', args, kind: 'quora-question'});
}

export async function quoraQuestion(quoraId) {
  const raw = await callTool('quora_question_request', {quora_id: quoraId});
  return fromSocialResponse(raw, {
    tool: 'quora_question_request',
    args: {quora_id: quoraId},
    kind: 'quora-question-detail',
  });
}

export async function quoraAnswers(quoraId, {page = 1} = {}) {
  const raw = await callTool('quora_answer_request', {quora_id: quoraId, page});
  return fromSocialResponse(raw, {
    tool: 'quora_answer_request',
    args: {quora_id: quoraId, page},
    kind: 'quora-answers',
  });
}
