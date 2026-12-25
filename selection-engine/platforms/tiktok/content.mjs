// tiktok/content.mjs — TikTok 内容侧：推广短视频 / 达人 / 标签
//
// 为什么 TikTok 能声明 content 能力：本轮真实抓到了 `tiktok_video_search_from_name` 的 20 条视频
// （fixtures/tiktok.video_search.glitter-kit.json），里面有**播放/点赞/评论/分享/达人粉丝数/发布时间**，
// 足以回答"这个品靠谁带、内容集中不集中、是不是单条爆款带动"。
// 注意口径：这是 **TikTok 推广短视频内容**，不是 Amazon 式 listing A+ / 买家评论；
// 下游用 content 阶段时必须知道这一点（见 index.mjs notes）。
//
// 实测坑（2026-11-24）：
//   1. 同一个视频 `views=5_500_000`、`likes=248_100`，但 `author_fans_count=0`、
//      `author_like_count=0`、`author_video_count=0` —— 达人侧 0 是"没采到"，不是"新号"。
//      这类计数不能直接当 0 参与"粉丝量/互动率"判断 → 0 一律 null（保留 raw）。
//   2. `like_interaction_rate` / `review_interaction_rate` 已是百分数（3.13 = 3.13%），
//      但 0.00 与"未采到"不可区分（有 189 条评论的视频 review_interaction_rate=0.00）。
//      → 用 schema.rate()，0 → null，并在此说明依据。
//   3. `review_count` 在视频接口里是**评论数**，不是商品评价数；字段名容易骗人。
//   4. `estimated_promo_sales` / `estimated_promo_sales_amount` 是平台估算，0 不代表没卖，
//      保留 0 并在输出里标 source=mcp（不要二次解释成销量结论）。
import {num, int, money, rate, provenance} from '../core/schema.mjs';
import {unwrapListResponse} from '../core/records.mjs';

/** 实测有 views=5.5M 但 fans=0 的达人 → 0 当"没采到" */
const positiveOrNull = (v) => {
  const n = int(v);
  return n !== null && n > 0 ? n : null;
};

/** 单条视频 → 规整记录（video_search_from_name / video_request 同构） */
export function fromVideoItem(v, {site = 'US', tool = 'tiktok_video_search_from_name', verified = true} = {}) {
  const likeRate = rate(v.like_interaction_rate);
  const commentRate = rate(v.review_interaction_rate);
  return {
    platform: 'tiktok',
    kind: 'video',
    id: String(v.video_id ?? ''),
    productId: v.product_id === null || v.product_id === undefined ? null : String(v.product_id),
    title: String(v.video_title ?? '').slice(0, 300),
    publishedAt: v.publish_time ? String(v.publish_time) : null,
    tags: Array.isArray(v.tags) ? v.tags.filter(Boolean).map(String) : null,
    author: {
      id: v.author_id === null || v.author_id === undefined ? null : String(v.author_id),
      name: v.author_name ? String(v.author_name) : null,
      category: v.author_category && v.author_category !== '未分类' ? String(v.author_category) : null,
      // 实测坑：0 与未采到不可区分 → null
      fansCount: positiveOrNull(v.author_fans_count),
      recent30dFansGrowth: int(v.author_recent_30day_fans_growth),
      likeCount: positiveOrNull(v.author_like_count),
      recent30dLikeCount: int(v.author_recent_30day_like_count),
      videoCount: positiveOrNull(v.author_video_count),
      recent30dVideoCount: int(v.author_recent_30day_video_count),
    },
    metrics: {
      views: int(v.views),
      likes: int(v.likes),
      // 视频接口的 review_count 是评论数（doc 原文 "Comment count"）
      comments: int(v.review_count),
      shares: int(v.shares),
      likeRate,
      commentRate,
      estimatedPromoSales: int(v.estimated_promo_sales),
      estimatedPromoSalesAmount: money(v.estimated_promo_sales_amount),
    },
    raw: v,
    provenance: provenance(tool, {site}, {verified}),
  };
}

/**
 * 视频列表响应（data 是数组；无数据时可能是裸字符串）。
 * 无数据 → 空列表 + error，不伪造视频（对齐 Mercado 纪律）。
 */
export function fromVideoSearch(raw, {site = 'US', tool = 'tiktok_video_search_from_name', verified = true} = {}) {
  const prov = provenance(tool, {site}, {verified});
  const shape = unwrapListResponse(raw);
  if (!shape.ok) return {videos: [], count: 0, error: shape.error, provenance: prov};
  return {
    videos: shape.items.map((v) => fromVideoItem(v, {site, tool, verified})),
    count: shape.items.length,
    error: null,
    provenance: prov,
  };
}

/** video_request 单条视频：data 是对象（字段与 video_search 同构，但未单独抓夹具 → verified=false） */
export function fromVideoDetail(raw, {site = 'US'} = {}) {
  const d = raw?.data ?? raw;
  if (typeof raw === 'string' || !d || typeof d !== 'object' || Array.isArray(d)) {
    return {
      video: null,
      error: {
        reason: typeof raw === 'string' ? 'no-data-or-not-enabled' : 'unexpected-shape',
        detail: String(typeof raw === 'string' ? raw : JSON.stringify(raw ?? null)).slice(0, 80),
      },
      provenance: provenance('tiktok_video_request', {site}, {verified: false}),
    };
  }
  return {
    video: fromVideoItem(d, {site, tool: 'tiktok_video_request', verified: false}),
    error: null,
    provenance: provenance('tiktok_video_request', {site}, {verified: false}),
  };
}

const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const round2 = (x) => (x === null ? null : Math.round(x * 100) / 100);

/**
 * 视频样本聚合（全部是本地派生，source=derived）：
 *   - totalViews / medianViews / maxViews
 *   - distinctAuthors / distinctProducts
 *   - top1ViewShare / top3ViewShare（百分数，与类目 share 同一口径）
 *   - topAuthorViewShare
 *   - sampleSufficient 用的是本项目沿用的**内部门槛**（有效视频 ≥10 且总播放 ≥10 万），
 *     不是平台标准；阈值写在输出里，避免被当成官方判定。
 */
export function summarizeVideos(videos = []) {
  const valid = videos.filter((v) => v?.metrics?.views !== null && v?.metrics?.views !== undefined);
  if (!valid.length) {
    return {
      videos: videos.length,
      effectiveCount: 0,
      totalViews: null,
      medianViews: null,
      maxViews: null,
      distinctAuthors: 0,
      distinctProducts: 0,
      top1ViewShare: null,
      top3ViewShare: null,
      topAuthorViewShare: null,
      sampleSufficient: false,
      threshold: 'internal: >=10 effective videos and >=100000 total views',
      note: '没有可用的播放量数据，不能判定内容集中度',
    };
  }
  const views = valid.map((v) => v.metrics.views).sort((a, b) => a - b);
  const total = sum(views);
  const top3 = sum(views.slice(-3));
  const byAuthor = new Map();
  for (const v of valid) {
    const key = v.author?.id ?? v.author?.name ?? '(unknown)';
    byAuthor.set(key, (byAuthor.get(key) ?? 0) + v.metrics.views);
  }
  const topAuthorViews = Math.max(...byAuthor.values());
  const median =
    views.length % 2 ? views[(views.length - 1) / 2] : (views[views.length / 2 - 1] + views[views.length / 2]) / 2;
  const products = new Set(valid.map((v) => v.productId).filter(Boolean));
  return {
    videos: videos.length,
    effectiveCount: valid.length,
    totalViews: total,
    medianViews: median,
    maxViews: views[views.length - 1],
    distinctAuthors: byAuthor.size,
    distinctProducts: products.size,
    top1ViewShare: total > 0 ? round2((views[views.length - 1] / total) * 100) : null,
    top3ViewShare: total > 0 ? round2((top3 / total) * 100) : null,
    topAuthorViewShare: total > 0 ? round2((topAuthorViews / total) * 100) : null,
    sampleSufficient: valid.length >= 10 && total >= 100000,
    threshold: 'internal: >=10 effective videos and >=100000 total views; not a platform standard',
    note: 'top*Share 是本地派生（百分数）；有效视频指播放量非空的样本',
  };
}

/**
 * `tiktok_video_tag_search`：标签统计。
 * 该工具本轮未抓到成功回包 → 字段别名映射未经真实响应验证（provenance.verified=false）。
 * 只做最常见的字段别名，认不出的字段留在 raw 里，不猜。
 */
export function fromVideoTagSearch(raw, {args = {}} = {}) {
  const prov = provenance('tiktok_video_tag_search', args, {verified: false, note: '字段别名未经成功回包验证'});
  if (typeof raw === 'string') {
    return {tags: [], count: 0, error: {reason: 'no-data-or-not-enabled', detail: raw.slice(0, 80)}, provenance: prov};
  }
  const d = raw?.data;
  const rows = Array.isArray(raw) ? raw : Array.isArray(d) ? d : d && typeof d === 'object' ? [d] : null;
  if (!rows)
    return {
      tags: [],
      count: 0,
      error: {reason: 'unexpected-shape', detail: JSON.stringify(raw ?? null).slice(0, 80)},
      provenance: prov,
    };
  const pick = (r, keys) => {
    for (const k of keys) if (r?.[k] !== undefined && r[k] !== null && r[k] !== '') return r[k];
    return null;
  };
  return {
    tags: rows.map((r) => ({
      platform: 'tiktok',
      kind: 'video-tag',
      tag: pick(r, ['tag_name', 'tag', 'name']) ? String(pick(r, ['tag_name', 'tag', 'name'])) : null,
      videoCount: int(pick(r, ['video_count', 'videos', 'video_num'])),
      views: int(pick(r, ['views', 'view_count', 'total_views'])),
      promotedProductCount: int(pick(r, ['product_count', 'promoted_product_count', 'products'])),
      raw: r,
      provenance: prov,
    })),
    count: rows.length,
    error: null,
    provenance: prov,
  };
}

/**
 * 带货达人（2026-11-27 实调验证：tiktok_author_search_from_name query_type=2 按商品 ID 查，回 4 条）。字段：
 *   author_id / author_name / author_category / fans_count / recent_30_day_fans_growth / like_count /
 *   recent_30_day_like_count / video_count / promo_video_count / recent_30_day_video_count / promo_product_count /
 *   recent_30_day_new_promo_count / recent_15_video_avg_views / recent_15_video_avg_likes /
 *   recent_15_like_interaction_rate / recent_15_avg_review_count / recent_15_review_interaction_rate /
 *   is_blue_verified / is_mcn / is_relation_shop
 * 口径：粉丝/点赞/视频总数的 0 与"没采到"不可区分（与视频接口同一类坑）→ 0 归 null；
 *       "近 30 天"的增减可以是负数，原样保留（num，不走会把负数截成 0 的 int）。
 */
export function fromAuthorItem(a, {site = 'US', tool = 'tiktok_author_search_from_name'} = {}) {
  return {
    platform: 'tiktok',
    kind: 'author',
    id: String(a.author_id ?? ''),
    name: a.author_name ? String(a.author_name) : null,
    category: a.author_category && a.author_category !== '未分类' ? String(a.author_category) : null,
    fansCount: positiveOrNull(a.fans_count),
    likeCount: positiveOrNull(a.like_count),
    videoCount: positiveOrNull(a.video_count),
    promoVideoCount: int(a.promo_video_count),
    promoProductCount: int(a.promo_product_count),
    recent30d: {
      fansGrowth: num(a.recent_30_day_fans_growth),
      likeCount: num(a.recent_30_day_like_count),
      videoCount: num(a.recent_30_day_video_count),
      newPromoCount: num(a.recent_30_day_new_promo_count),
    },
    recent15: {
      avgViews: int(a.recent_15_video_avg_views),
      avgLikes: int(a.recent_15_video_avg_likes),
      likeRate: rate(a.recent_15_like_interaction_rate),
      avgComments: int(a.recent_15_avg_review_count),
      commentRate: rate(a.recent_15_review_interaction_rate),
    },
    flags: {
      blueVerified: typeof a.is_blue_verified === 'boolean' ? a.is_blue_verified : null,
      mcn: typeof a.is_mcn === 'boolean' ? a.is_mcn : null,
      relationShop: typeof a.is_relation_shop === 'boolean' ? a.is_relation_shop : null,
    },
    raw: a,
    provenance: provenance(tool, {site}),
  };
}

/** 达人列表响应（data 是数组；无数据时可能是裸字符串）→ 无数据给空列表 + error，不伪造达人 */
export function fromAuthorSearch(raw, {site = 'US', tool = 'tiktok_author_search_from_name', query = {}} = {}) {
  const prov = provenance(tool, {site, ...query});
  const shape = unwrapListResponse(raw);
  if (!shape.ok) return {authors: [], count: 0, error: shape.error, provenance: prov};
  return {
    authors: shape.items.map((a) => fromAuthorItem(a, {site, tool})),
    count: shape.items.length,
    error: null,
    provenance: prov,
  };
}
