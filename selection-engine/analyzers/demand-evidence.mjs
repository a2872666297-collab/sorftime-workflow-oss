// demand-evidence.mjs — 需求/痛点旁证：Reddit 帖子 + 亚马逊买家原声（product_customers_say）。
//
// 职责：销量回答"卖得动吗"，回答不了"用户到底在抱怨什么、买来干什么"。
// Reddit 是关键词级证据（2026-11-26 实测：laundry basket 搜出 20 条，字段有 subreddit/情绪/
// post_type/摘要/点赞/回复），但命中不等于购买需求——第一条是家庭吵架帖，只是提到 laundry。
// 评论主题（product_customers_say）是买家原声，可信度高于 Reddit，但只在 Amazon 有。
//
// 纪律：
//   - 相关度分"宽/严"两档，宽=命中任一词，严=命中全部词；两个都报，不拿宽口径当结论；
//   - 空数据 ≠ 没人讨论：没拿到就写"无数据"，热度/占比一律 null；
//   - 情绪与 post_type 是平台标注，不是我们的判断。
const round1 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const int = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
};

const tokensOf = (keyword) =>
  String(keyword ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4);

/**
 * Reddit 原始响应 → 帖子行（{posts} / {data} / 数组三种形状都认）。
 * 抽出来是为了让"本地模型判相关性"拿到的是同一批行，别再各写一份形状解析。
 */
export function toRedditRows(raw) {
  const rows = Array.isArray(raw?.posts)
    ? raw.posts
    : Array.isArray(raw?.data)
      ? raw.data
      : Array.isArray(raw)
        ? raw
        : [];
  return rows
    .map((r) => ({
      id: r?.reddit_id ?? r?.id ?? null,
      subreddit: r?.subreddit ?? null,
      author: r?.author ?? null,
      publishedAt: r?.published_time ?? r?.publishedAt ?? null,
      postType: r?.post_type ?? r?.postType ?? null,
      sentiment: r?.main_post_sentiment ?? r?.sentiment ?? null,
      product: r?.product ?? null,
      summary: r?.summary ?? null,
      likes: int(r?.like_count ?? r?.likes),
      replies: int(r?.reply_count ?? r?.replies),
      url: r?.url || null,
    }))
    .filter((p) => p.id || p.summary);
}

/**
 * @param {any} raw reddit_post_search 原始响应（{data:[...]} 或数组），或适配器映射后的 {posts:[...]}
 * @param {{keyword?:string, sampleLimit?:number}} opts
 */
export function analyzeRedditPosts(raw, {keyword = '', sampleLimit = 6} = {}) {
  const rows = Array.isArray(raw?.posts)
    ? raw.posts
    : Array.isArray(raw?.data)
      ? raw.data
      : Array.isArray(raw)
        ? raw
        : [];
  if (!rows.length) {
    return {
      ok: false,
      dataAvailable: false,
      keyword,
      total: 0,
      // 形状与有数据时保持一致：下游读字段不用先判有没有这个键
      negativeSharePct: null,
      engagement: null,
      samples: [],
      missing: ['redditPosts'],
      note: 'Reddit 没返回帖子：可能是该话题无结果，或接口未开通；不能当"没人讨论"',
    };
  }
  const posts = toRedditRows(raw);

  const tokens = tokensOf(keyword);
  const textOf = (p) => `${p.product ?? ''} ${p.summary ?? ''}`.toLowerCase();
  const loose = tokens.length ? posts.filter((p) => tokens.some((t) => textOf(p).includes(t))) : posts;
  const strict = tokens.length ? posts.filter((p) => tokens.every((t) => textOf(p).includes(t))) : posts;

  const countBy = (list, key) => {
    const m = new Map();
    for (const x of list) {
      const k = x[key] ?? '(未知)';
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({name, count}));
  };
  const sentimentCounts = countBy(loose, 'sentiment');
  const negative = loose.filter((p) => /negative/i.test(String(p.sentiment ?? ''))).length;
  const dates = loose
    .map((p) => p.publishedAt)
    .filter(Boolean)
    .sort();
  const samples = [...strict, ...loose.filter((p) => !strict.includes(p))]
    .sort((a, b) => (b.likes ?? 0) + (b.replies ?? 0) - ((a.likes ?? 0) + (a.replies ?? 0)))
    .slice(0, sampleLimit)
    .map((p) => ({
      subreddit: p.subreddit,
      sentiment: p.sentiment,
      postType: p.postType,
      likes: p.likes,
      replies: p.replies,
      summary: String(p.summary ?? '').slice(0, 220),
    }));

  const relevanceVerdict = !tokens.length
    ? '没给关键词，相关度未知'
    : strict.length > 0
      ? `严口径 ${strict.length} 条：需人工读样本确认是不是真实的购买/使用讨论`
      : loose.length > 0
        ? `严口径 0 条：命中的 ${loose.length} 条都只沾一个词，不能当这个品的需求证据`
        : '宽严口径都是 0：这批帖子和这个品无关';

  return {
    ok: true,
    dataAvailable: true,
    keyword,
    total: posts.length,
    // 平台自报的该词总帖数（实测 item_total=1000）；映射后的形状放在顶层 itemTotal
    itemTotal: int(raw?.itemTotal ?? rows[0]?.item_total) ?? null,
    relevant: {
      loose: loose.length,
      strict: strict.length,
      note: tokens.length
        ? `宽口径=标题/摘要/产品字段命中任一词（${tokens.join('、')}）；严口径=全部命中。宽口径会混进无关帖，结论以严口径+人工复核为准`
        : '没给关键词：全部计入，相关度为未知',
    },
    relevanceVerdict,
    postTypes: countBy(loose, 'postType'),
    sentiments: sentimentCounts,
    negativeSharePct: loose.length ? round1((negative / loose.length) * 100) : null,
    engagement: {
      likes: loose.reduce((s, p) => s + (p.likes ?? 0), 0),
      replies: loose.reduce((s, p) => s + (p.replies ?? 0), 0),
    },
    topSubreddits: countBy(loose, 'subreddit').slice(0, 5),
    dateRange: dates.length ? {from: dates[0], to: dates[dates.length - 1]} : null,
    samples,
    missing: [],
    note: 'Reddit 是需求/痛点旁证，不是销量；post_type/sentiment 是平台标注，相关帖仍需人工读一遍',
  };
}

/**
 * product_customers_say（fromCustomersSay 输出）→ 买家原声里的痛点/卖点。
 * @param {{summary?:string, topics?:Array, totals?:object}} rec
 */
export function analyzeCustomersSay(rec, {thinSampleThreshold = 30} = {}) {
  if (!rec || !Array.isArray(rec.topics) || !rec.topics.length) {
    return {ok: false, missing: ['customersSay'], note: '没有评论主题数据（product_customers_say 无返回）'};
  }
  const topics = rec.topics.map((t) => ({
    topic: t.topic,
    group: t.group,
    mention: t.mention,
    positive: t.positive,
    negative: t.negative,
  }));
  const byNegative = [...topics]
    .filter((t) => (t.negative ?? 0) > 0)
    .sort((a, b) => (b.negative ?? 0) - (a.negative ?? 0));
  const byPositive = [...topics]
    .filter((t) => (t.positive ?? 0) > 0)
    .sort((a, b) => (b.positive ?? 0) - (a.positive ?? 0));
  const totalMentions = rec.totals?.mention ?? null;
  // 评论少的品主题样本很薄（洗衣篮 57 条评论只聚出 13 条提及），排名说明不了什么，要标出来
  const thinSample = totalMentions !== null && totalMentions < thinSampleThreshold;
  return {
    ok: true,
    summary: rec.summary ?? null,
    totalMentions,
    thinSample,
    positive: rec.totals?.positive ?? null,
    negative: rec.totals?.negative ?? null,
    negativeSharePct: rec.totals?.negativeShare ?? null,
    topNegative: byNegative.slice(0, 5),
    topPositive: byPositive.slice(0, 5),
    missing: [],
    note: `主题与正负向来自平台对评论的聚合，不是我们逐条打标${thinSample ? `；样本只有 ${totalMentions} 条提及（少于 ${thinSampleThreshold}），痛点/卖点排名不稳，只能当线索` : ''}`,
  };
}

/**
 * 把本地模型的语义判定挂到 Reddit 分析结果上，并把"需人工读样本确认"换成程序算出来的结论。
 * 本地不可用 / 判定过不了校验时原样返回——不许因为本地挂了就把词口径的谨慎话术丢掉。
 */
export function applyLocalRelevance(analysis, summary) {
  if (!analysis?.ok || !summary?.ok) return analysis;
  return {
    ...analysis,
    localRelevance: summary,
    // 词命中给的是"沾不沾字面"，本地给的是"在不在说这个品"：两个都留着，结论以后者为准
    relevanceVerdict:
      summary.evidence > 0
        ? `本地模型判 ${summary.judged} 条：真实购买/使用 ${summary.evidence} 条（求购 ${summary.demand} / 在用 ${summary.usage}），可当需求旁证；规模仍要看样本`
        : `本地模型判 ${summary.judged} 条：没有一条在说这个品的购买或使用——词命中的 ${analysis.total} 条都只沾字面，不能当需求证据`,
  };
}

/** 合并成档案里的一块 */
export function buildDemandEvidence({reddit = null, quora = null, reviews = null} = {}) {
  const parts = [reddit, reviews, quora].filter(Boolean);
  return {
    ok: parts.some((p) => p.ok),
    reddit: reddit ?? null,
    quora: quora ?? null,
    reviews: reviews ?? null,
    caveats: [
      reddit ? 'Reddit 按关键词搜，命中不等于购买需求，宽口径数字只作线索' : null,
      reviews ? '评论主题只覆盖 Amazon 买家，且是平台聚合口径' : '没有评论原声：仅凭 Reddit 不足以判断痛点',
    ].filter(Boolean),
  };
}
