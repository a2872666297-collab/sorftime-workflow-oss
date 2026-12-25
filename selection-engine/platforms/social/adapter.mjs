// social/adapter.mjs — Reddit / Quora 社媒需求证据适配器（2026-12-14；只引用，不实现）
//
// 映射理由：
//   · 六个工具一一对应六个 social.* 能力名（reddit 搜索 / 帖子 / 评论，quora 搜索 / 问题 / 回答）；
//   · 它是**需求与痛点证据源**，不是市场统计源：没有销量 / 价格 / 广告，不登记 market.* / product.*；
//   · 帖子详情、评论与 quora 三个工具实测只见过 "No data available."，字段形状未验证——
//     登记的是"能调"这件事，不是"数据可用"，上层要按 verified 标记决定信不信。
import * as index from './index.mjs';
import {definePlatformAdapter} from '../core/protocol.mjs';

export const adapter = definePlatformAdapter({
  platform: 'social',
  dir: 'social',
  notes: index.notes ?? '',
  modules: {index},
  capabilities: {
    'social.redditSearch': {
      fn: index.redditSearch,
      module: 'index',
      export: 'redditSearch',
      native: 'reddit_post_search',
      about: 'Reddit 帖子搜索（需求 / 抱怨）；字段已按 2026-11-26 一条真实响应映射',
    },
    'social.redditPost': {
      fn: index.redditPost,
      module: 'index',
      export: 'redditPost',
      native: 'reddit_post_request',
      about: 'Reddit 帖子详情（形状未验证，原样透传）',
    },
    'social.redditComments': {
      fn: index.redditComments,
      module: 'index',
      export: 'redditComments',
      native: 'reddit_comment_request',
      about: 'Reddit 评论（形状未验证，原样透传）',
    },
    'social.quoraSearch': {
      fn: index.quoraSearch,
      module: 'index',
      export: 'quoraSearch',
      native: 'quora_question_search',
      about: 'Quora 问题搜索（购买咨询 / 抱怨）',
    },
    'social.quoraQuestion': {
      fn: index.quoraQuestion,
      module: 'index',
      export: 'quoraQuestion',
      native: 'quora_question_request',
      about: 'Quora 问题详情（形状未验证，原样透传）',
    },
    'social.quoraAnswers': {
      fn: index.quoraAnswers,
      module: 'index',
      export: 'quoraAnswers',
      native: 'quora_answer_request',
      about: 'Quora 回答（形状未验证，原样透传）',
    },
  },
  nativeCapabilities: () => (typeof index.capabilities === 'function' ? index.capabilities() : null),
});

export default adapter;
