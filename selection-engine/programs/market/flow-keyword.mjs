// flow-keyword.mjs — 市场体检：关键词/卖家/监控/社媒/合规视角（从 flow.mjs 按职责拆出）

import * as walmart from '../../platforms/walmart/index.mjs';
import * as shopee from '../../platforms/shopee/index.mjs';
import * as temu from '../../platforms/temu/index.mjs';
import * as tiktok from '../../platforms/tiktok/index.mjs';
import * as amazon from '../../platforms/amazon/index.mjs';

import {analyzeRedditPosts} from '../../analyzers/demand-evidence.mjs';
import {guardedCall} from '../../platforms/core/budget.mjs';

import * as amazonCli from '../../platforms/amazon/cli.mjs';
import {fetchSellers} from '../../platforms/amazon/seller.mjs';
import {cliCall} from '../../platforms/core/cli.mjs';
import * as social from '../../platforms/social/index.mjs';
import {screenIpRisk} from '../../compliance/ip-check.mjs';
import {blacklistReasons} from '../select/category-rules.mjs';

export async function keywordReport(ctx, {keyword, asin = null, realtime = false, polls = 3, pollMs = 20000}) {
  const out = {
    view: 'keyword',
    keyword,
    asin,
    platform: ctx.platform,
    site: ctx.site,
    detail: null,
    trend: null,
    extends: [],
    results: [],
    ranking: null,
    competitorKeywords: null,
    realtime: null,
    notes: [],
  };
  const c = ctx.cache;
  if (ctx.platform === 'amazon') {
    out.detail = await c(`kw-detail-${keyword}`, () => amazon.fetchKeyword(keyword, {site: ctx.site}));
    try {
      out.trend = await c(`kw-trend-${keyword}`, () => amazon.fetchKeywordTrend(keyword, {site: ctx.site}));
    } catch (err) {
      ctx.errors.push({step: 'keyword_trend', error: String(err?.message ?? err)});
    }
    out.extends =
      (await c(`kw-extends-${keyword}`, () => amazon.fetchKeywordExtends(keyword, {site: ctx.site}))).keywords ?? [];
    out.results =
      (await c(`kw-results-${keyword}`, () => amazon.fetchKeywordSearchResults(keyword, {site: ctx.site}))).products ??
      [];
    if (asin) {
      out.ranking = await c(`kw-rank-${asin}-${keyword}`, () =>
        amazon.fetchRankingTrendByKeyword(asin, keyword, {site: ctx.site}),
      );
      out.competitorKeywords = await c(`kw-comp-${asin}`, () => amazon.fetchCompetitorKeywords(asin, {site: ctx.site}));
    }
    if (realtime) {
      // CLI 独有：MCP 只有关键词汇总指标，看不到"此刻搜索结果页上是谁"。任务按入参幂等，重跑同一命令不会重复扣费
      try {
        out.realtime = await (ctx.cli ?? amazonCli).fetchRealtimeSerp({
          keyword,
          site: ctx.site,
          maxPolls: polls,
          pollMs,
        });
      } catch (err) {
        ctx.errors.push({step: 'realtime-serp', error: String(err?.message ?? err)});
        out.notes.push(
          `实时 SERP 没取到：${String(err?.message ?? err).slice(0, 120)}（需要本机装 sorftime-cli 并配好 profile）`,
        );
      }
    }
  } else if (ctx.platform === 'walmart') {
    out.detail = await c(`kw-detail-${keyword}`, () => walmart.fetchKeywordEvidence(keyword));
    out.extends = (await c(`kw-extends-${keyword}`, () => walmart.fetchKeywordExtends(keyword))).keywords ?? [];
    out.results = (await c(`kw-results-${keyword}`, () => walmart.fetchKeywordSearchResults(keyword))).products ?? [];
    out.notes.push('Walmart 关键词族只有搜索量与首页统计，没有出价与转化率');
  } else if (ctx.platform === 'shopee') {
    // 关键词索引：搜索量 / CPC / 商品数 / 12 个月走势（没有点击与转化率，算不了 ACOS）
    try {
      const kw = await c(`kw-index-${keyword}`, () => shopee.fetchKeywordSearch(keyword, {site: ctx.site}));
      out.shopeeKeywords = kw.keywords ?? [];
    } catch (err) {
      ctx.errors.push({step: 'shopee_keyword_search', error: String(err?.message ?? err)});
    }
    const rel = await c(`kw-rel-${keyword}`, () => shopee.fetchKeywordRelationResults(keyword, {site: ctx.site}));
    out.results = rel.products ?? [];
    out.notes.push(
      'Shopee 关键词索引给搜索量/CPC/商品数，没有点击与转化率（算不了 ACOS）；"该词下卖得好的商品"来自 keyword_relation_results',
    );
  } else {
    out.notes.push(`${ctx.platform} 没有关键词工具`);
  }
  return out;
}
export async function sellerReport(ctx, {seller = null, shopId = null, node = null}) {
  const out = {
    view: 'seller',
    seller,
    node,
    platform: ctx.platform,
    site: ctx.site,
    matches: [],
    detail: null,
    byNode: [],
    notes: [],
  };
  const c = ctx.cache;
  if (ctx.platform === 'amazon') {
    if (node) {
      try {
        out.byNode =
          (await c(`sellers-node-${node}`, () => fetchSellers({site: ctx.site, nodeId: String(node), page: 1})))
            .sellers ?? [];
        if (!out.byNode.length) out.notes.push('这个节点下没有卖家记录（可能节点太深或没有第三方卖家）');
      } catch (err) {
        ctx.errors.push({step: 'seller_search', error: String(err?.message ?? err)});
      }
    }
    if (seller) {
      out.matches =
        (await c(`seller-search-${seller}`, () => amazon.fetchSellerByName(seller, {site: ctx.site}))).sellers ?? [];
      const first = out.matches[0];
      if (first)
        out.detail = await c(`seller-detail-${first.name ?? seller}`, () =>
          amazon.fetchSellerDetail(first.name ?? seller, {site: ctx.site}),
        );
    } else if (!node) {
      out.notes.push('给 --seller（按名字查画像）或 --node（扫这个类目下的卖家）');
    }
  } else if (ctx.platform === 'temu') {
    out.detail = await c(`shop-${seller}`, () => temu.fetchShopRequest(seller, {site: ctx.site}));
  } else if (ctx.platform === 'shopee') {
    if (!shopId) {
      out.notes.push(
        'Shopee 的店铺接口只认 shop_id（没有按店名搜的工具）：先从商品行的 shop_id 拿到编号，再用 --shop-id 传进来',
      );
      return out;
    }
    out.detail = await c(`shop-${shopId}`, () => shopee.fetchShopRequest(shopId, {site: ctx.site}));
  } else if (ctx.platform === 'tiktok') {
    // 店铺搜索的字段映射未经成功回包验证（platforms/tiktok/index.mjs 标 verified=false）：只报命中几条，不下结论
    const res = await c(`shop-search-${seller}`, () =>
      tiktok.shopSearchFromName({queryType: 1, name: seller, page: 1, site: ctx.site}),
    );
    out.notes.push('TikTok 店铺搜索的字段映射没有经过成功回包验证，这里只报命中条数');
    out.matches = Array.isArray(res?.data) ? res.data : res?.count ? [res.data] : [];
    // 点开第一家店的详情（tiktok_shop_request）：以前只搜不点开
    const first = out.matches?.[0];
    const shopRef = first?.shop_id ?? first?.seller_id ?? first?.id ?? null;
    if (shopRef) {
      try {
        out.detail = await c(`shop-detail-${shopRef}`, () => tiktok.shopRequest(String(shopRef), {site: ctx.site}));
      } catch (err) {
        ctx.errors.push({step: 'tiktok_shop_request', error: String(err?.message ?? err)});
      }
    } else {
      out.notes.push('店铺搜索结果里没有 shop_id，点不开详情');
    }
  } else {
    out.notes.push('Walmart 没有卖家画像工具（商品行里只有卖家名）');
  }
  return out;
}
/**
 * Amazon 监控（只读，0 请求数）：看关键词 / 跟卖 / 榜单监控的任务、批次和明细。
 * 订阅和删除会改账号状态、按次扣积分，不放在这个视角里——用 audit/monitor-probe.mjs 或 CLI 原命令。
 */
export async function monitoringReport(
  ctx,
  {family = 'keyword', taskId = null, nodeId = null, listType = 5, queryDate = null, cli = cliCall, domain = 1} = {},
) {
  const out = {
    view: 'monitoring',
    platform: 'amazon',
    family,
    taskId: taskId == null ? null : Number(taskId),
    nodeId,
    listType,
    tasks: [],
    batches: [],
    detail: {rows: 0, sample: []},
    notes: [],
  };
  const call = async (endpoint, params) => {
    try {
      const r = await cli(endpoint, params, {domain});
      const code = r?.Code ?? 0;
      // 真实 cliCall 在 Code!==0 时抛错；注入的假 cli 可能直接回对象，这里兜住非 0
      if (code !== 0) return {ok: false, code, message: String(r?.Message ?? `Code ${code}`).slice(0, 160), data: null};
      return {ok: true, code: 0, data: r?.Data ?? null};
    } catch (err) {
      const m = String(err?.message ?? err);
      const c = /code=(\d+)/i.exec(m);
      return {ok: false, code: c ? Number(c[1]) : null, message: m.slice(0, 160), data: null};
    }
  };
  if (family === 'keyword') {
    const tasks = await call('KeywordTasks', {pageIndex: 1, pageSize: 20});
    out.tasks = Array.isArray(tasks.data) ? tasks.data : [];
    if (!tasks.ok) out.notes.push(`KeywordTasks 取失败：${tasks.message}`);
    if (out.taskId) {
      const b = await call('KeywordBatchScheduleList', {TaskId: out.taskId});
      out.batches = Array.isArray(b.data) ? b.data : [];
      const batches = out.batches
        .map((x) => String(x).split(':'))
        .filter((p) => p[1] && p[2] === '1')
        .map((p) => p[1]);
      if (batches.length) {
        const d = await call('KeywordBatchScheduleDetail', {ScheudelId: batches.slice(-3).join(',')});
        const rows = Array.isArray(d.data) ? d.data : [];
        out.detail = {rows: rows.length, sample: rows.slice(0, 3)};
      } else out.notes.push('这个任务还没有跑完的批次（订阅后要等排期执行）');
    }
  } else if (family === 'seller') {
    const tasks = await call('ProductSellerTasks', {pageIndex: 1, pageSize: 20});
    out.tasks = Array.isArray(tasks.data) ? tasks.data : [];
    if (!tasks.ok) out.notes.push(`ProductSellerTasks 取失败：${tasks.message}`);
    if (out.taskId) {
      const b = await call('ProductSellerTaskScheduleList', {TaskId: out.taskId});
      out.batches = Array.isArray(b.data) ? b.data : [];
      const batch = out.batches[0] ? String(out.batches[0]).split(':')[1] : null;
      if (batch) {
        const d = await call('ProductSellerTaskScheduleDetail', {ScheudelId: batch});
        const rows = Array.isArray(d.data) ? d.data : [];
        out.detail = {rows: rows.length, sample: rows.slice(0, 3)};
      } else out.notes.push('这个任务还没有执行批次');
    }
  } else if (family === 'bestseller') {
    const tasks = await call('BestSellerListTask', {pageIndex: 1, pageSize: 20});
    out.tasks = Array.isArray(tasks.data) ? tasks.data : [];
    if (!tasks.ok) out.notes.push(`BestSellerListTask 取失败：${tasks.message}`);
    if (nodeId) {
      // 实测：不带 queryDate 会回 code 10（尽管文档说不传默认当日）——默认补今天 00 点
      const qd = queryDate ?? `${new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)} 00`;
      const d = await call('BestSellerListDataCollect', {
        nodeid: String(nodeId),
        BestSellerListType: Number(listType),
        queryDate: qd,
      });
      if (d.ok) {
        const rows = Array.isArray(d.data) ? d.data : [];
        out.detail = {rows: rows.length, sample: rows.slice(0, 3)};
      } else
        out.notes.push(`BestSellerListDataCollect：${d.code === 10 ? '缺参数或还没到采集时间（code 10）' : d.message}`);
    }
  } else {
    out.notes.push('family 只能是 keyword / seller / bestseller');
  }
  out.notes.push('这是只读视角：订阅、暂停、删除都不在这里做（会改账号状态和扣积分）');
  return out;
}
/** 社媒需求旁证：Reddit（+ Quora，有数据才出）；--deep 拉最热帖正文/评论、问题回答 */
export async function socialReport(ctx, {term, quora = true, deep = false}) {
  const out = {view: 'social', term, reddit: null, quora: null, redditDetails: [], quoraDetails: [], notes: []};
  let posts = null;
  try {
    posts = await social.redditSearch(term, {page: 1});
    out.reddit = analyzeRedditPosts(posts, {keyword: term});
  } catch (err) {
    out.reddit = {
      ok: false,
      keyword: term,
      missing: ['redditPosts'],
      note: `Reddit 取数失败：${String(err?.message ?? err)}`,
    };
  }
  // --deep：把排前的帖子/问题逐个拉正文和评论（额外调用，默认不跑）
  if (deep && out.reddit?.ok) {
    const top = [...(posts?.posts ?? [])]
      .filter((p) => p.id)
      .sort((a, b) => (b.likes ?? 0) + (b.replies ?? 0) - ((a.likes ?? 0) + (a.replies ?? 0)))
      .slice(0, 3);
    for (const p of top) {
      try {
        const detail = await ctx.cache(`reddit-post-${p.id}`, () => social.redditPost(p.id));
        const comments = await ctx.cache(`reddit-comments-${p.id}`, () => social.redditComments(p.id, {page: 1}));
        out.redditDetails.push({
          id: p.id,
          detail: detail.items?.[0] ?? null,
          comments: comments.items ?? [],
          commentsCount: comments.itemCount ?? 0,
        });
      } catch (err) {
        ctx.errors.push({step: `reddit-detail:${p.id}`, error: String(err?.message ?? err)});
      }
    }
  }
  if (quora) {
    try {
      out.quora = await social.quoraSearch(term, {page: 1});
      if (deep && out.quora?.items?.length) {
        const top = out.quora.items.filter((q) => q?.quora_id).slice(0, 3);
        for (const q of top) {
          try {
            const detail = await ctx.cache(`quora-q-${q.quora_id}`, () => social.quoraQuestion(q.quora_id));
            const answers = await ctx.cache(`quora-a-${q.quora_id}`, () => social.quoraAnswers(q.quora_id, {page: 1}));
            out.quoraDetails.push({
              id: q.quora_id,
              title: q.title ?? null,
              detail: detail.items?.[0] ?? null,
              answers: answers.items ?? [],
            });
          } catch (err) {
            ctx.errors.push({step: `quora-detail:${q.quora_id}`, error: String(err?.message ?? err)});
          }
        }
      }
    } catch (err) {
      ctx.errors.push({step: 'quora', error: String(err?.message ?? err)});
    }
  }
  return out;
}
export async function complianceReport(ctx, {term = null, imageUrl = null, maxStatusLookups = 0}) {
  const out = {view: 'compliance', term, imageUrl, patent: null, categoryBlacklist: [], regulated: [], notes: []};
  if (term || imageUrl) {
    // 专利检索可能有多次调用（检索 + 法律状态），不缓存：额度按次守卫
    out.patent = await screenIpRisk({
      keyword: term,
      imageUrl,
      country: ['US'],
      maxStatusLookups,
      query: (tool, args) => guardedCall(tool, args),
    });
  }
  if (term) out.categoryBlacklist = blacklistReasons(term);
  return out;
}
