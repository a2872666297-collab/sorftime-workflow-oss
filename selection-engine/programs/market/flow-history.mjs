// flow-history.mjs — 市场体检：历史对比/达人/类目树/竞品视角（从 flow.mjs 按职责拆出）

import {toRow} from '../select/rules.mjs';

import * as shopee from '../../platforms/shopee/index.mjs';
import * as tiktok from '../../platforms/tiktok/index.mjs';
import * as amazon from '../../platforms/amazon/index.mjs';
import {fetchCategoryTree} from '../../platforms/amazon/catalog.mjs';

import {guardedCall} from '../../platforms/core/budget.mjs';

import {summarizeVideos} from '../../platforms/tiktok/content.mjs';
import {getAdapter} from '../../platforms/index.mjs';
import {resolveCategory} from './flow-core.mjs';

export async function historyReport(ctx, {term, month, pages = 2}) {
  const out = {
    view: 'history',
    term,
    month,
    platform: ctx.platform,
    category: null,
    then: [],
    now: [],
    kept: [],
    entered: [],
    left: [],
    notes: [],
  };
  if (ctx.platform !== 'amazon') {
    out.notes.push('只有亚马逊有"历史商品快照"接口（product_search_from_history）');
    return out;
  }
  const resolved = await resolveCategory(ctx, term);
  out.category = resolved.category;
  out.excluded = resolved.excluded;
  if (!resolved.category) return out;
  const nodeId = String(resolved.category.id);
  const byId = new Map();
  for (let page = 1; page <= pages; page += 1) {
    const past = await ctx.cache(`history-${month}-${nodeId}-p${page}`, () =>
      amazon.fetchProductHistory({searchTime: month, nodeId, page, site: ctx.site}),
    );
    for (const p of past.products ?? []) {
      if (p?.id && !byId.has(String(p.id)))
        byId.set(String(p.id), {
          id: String(p.id),
          title: p.title,
          priceThen: p.price,
          salesThen: p.salesMonthly,
          rankThen: byId.size + 1,
        });
    }
  }
  for (let page = 1; page <= pages; page += 1) {
    const res = await ctx.adapter.listBestSellers({nodeId, page});
    for (const r of (res?.products ?? []).map((p, i) => toRow(p, i + 1, ctx.asOf))) {
      const hit = byId.get(r.id);
      if (hit) {
        hit.priceNow = r.price;
        hit.salesNow = r.salesMonthly;
        hit.reviewNow = r.reviewCount;
      } else
        byId.set(r.id, {
          id: r.id,
          title: r.title,
          priceNow: r.price,
          salesNow: r.salesMonthly,
          reviewNow: r.reviewCount,
          rankNow: r.rank,
        });
    }
    if ((res?.products ?? []).length < ctx.adapter.pageSize) break;
  }
  const all = [...byId.values()];
  out.then = all.filter((x) => x.salesThen !== undefined).length;
  out.now = all.filter((x) => x.salesNow !== undefined).length;
  out.kept = all
    .filter((x) => x.salesThen !== undefined && x.salesNow !== undefined)
    .map((x) => ({
      ...x,
      salesChangePct: x.salesThen ? Math.round(((x.salesNow - x.salesThen) / x.salesThen) * 1000) / 10 : null,
    }));
  out.entered = all.filter((x) => x.salesThen === undefined);
  out.left = all.filter((x) => x.salesNow === undefined);
  return out;
}
/** 达人视角（只有 TikTok 有达人接口）：按达人名搜 → 排最前的那个达人 → 他的详情、推广视频、视频详情、话题标签 */
export async function creatorReport(ctx, {name}) {
  const out = {
    view: 'creator',
    name,
    platform: ctx.platform,
    site: ctx.site,
    creators: [],
    creatorDetail: null,
    videos: null,
    videoDetails: [],
    tag: null,
    notes: [],
  };
  if (ctx.platform !== 'tiktok') {
    out.notes.push('只有 TikTok 有达人接口');
    return out;
  }
  const res = await ctx.cache(`creator-${name}`, () =>
    tiktok.authorSearchFromName({queryType: 1, name, page: 1, site: ctx.site}),
  );
  out.creators = res.authors ?? [];
  const top = out.creators[0];
  if (top) {
    // 达人详情（tiktok_author_request）：粉丝/带货数据，之前只搜不点开
    try {
      out.creatorDetail = await ctx.cache(`creator-detail-${top.id}`, () =>
        tiktok.authorRequest(String(top.id), {site: ctx.site}),
      );
    } catch (err) {
      ctx.errors.push({step: 'author_request', error: String(err?.message ?? err)});
    }
    // query_type=5 按达人查视频（工具文档：name 传 creator ID，例 diegolinkk）
    const vids = await ctx.cache(`creator-videos-${top.id}`, () =>
      tiktok.videoSearchFromName({queryType: 5, name: String(top.id), page: 1, site: ctx.site}),
    );
    out.videos = {
      ...summarizeVideos(vids.videos ?? []),
      count: vids.videos?.length ?? 0,
      error: vids.error?.detail ?? null,
    };
    // 视频详情（tiktok_video_request）：取互动最高的 3 条点开，播放/点赞/挂车商品
    const pick = [...(vids.videos ?? [])]
      .filter((v) => v?.id)
      .sort((a, b) => (b.plays ?? 0) + (b.likes ?? 0) - ((a.plays ?? 0) + (a.likes ?? 0)))
      .slice(0, 3);
    for (const v of pick) {
      try {
        const d = await ctx.cache(`video-detail-${v.id}`, () => tiktok.videoRequest(String(v.id), {site: ctx.site}));
        out.videoDetails.push({id: String(v.id), video: d?.video ?? null, error: d?.error?.detail ?? null});
      } catch (err) {
        ctx.errors.push({step: `video_request:${v.id}`, error: String(err?.message ?? err)});
      }
    }
    // 话题标签（tiktok_video_tag_search）：拿视频里出现最多的话题查统计
    const counts = new Map();
    for (const v of vids.videos ?? []) for (const t of v.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
    const topTag = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    if (topTag) {
      try {
        out.tag = {
          tag: topTag,
          ...(await ctx.cache(`tag-${topTag}`, () =>
            tiktok.videoTagSearch({tagName: topTag, page: 1, site: ctx.site}),
          )),
        };
      } catch (err) {
        ctx.errors.push({step: 'video_tag_search', error: String(err?.message ?? err)});
      }
    } else {
      out.notes.push('视频行里没有话题标签，没查话题统计');
    }
  } else {
    out.notes.push('没搜到这个达人（名字大小写不敏感，模糊匹配）');
  }
  return out;
}
/**
 * 类目树（亚马逊 / 1688 / Shopee）：把"平台怎么分类"摊开，用来找还没看过的方向。
 * 亚马逊的 category_tree 只回一级+二级（node_id 可能是数字串或 amazon-devices 这类标识）；
 * 1688 的 ali1688_category_tree 需要 node_id（一级节点，如 18=运动户外）；
 * Shopee 的 shopee_category_tree 不给 node 时回一级+二级，给 node 时回该节点的子类。
 */
export async function treeReport(ctx, {node = null} = {}) {
  const out = {view: 'tree', platform: ctx.platform, site: ctx.site, node, source: null, categories: [], notes: []};
  if (ctx.platform === 'amazon') {
    try {
      const res = await ctx.cache('tree-top', () => fetchCategoryTree({site: ctx.site}));
      out.source = 'category_tree';
      out.categories = res.categories;
      out.notes.push(
        '亚马逊 category_tree 只回一级+二级；一级 node_id 可能是纯数字，也可能是 amazon-devices 这类标识，往下取数前要确认节点类型',
      );
    } catch (err) {
      ctx.errors.push({step: 'category_tree', error: String(err?.message ?? err)});
    }
  } else if (ctx.platform === 'ali1688') {
    if (!node) {
      out.notes.push('1688 的类目树要 --node：一级节点 id（实测 18=运动户外），不给就不猜');
      return out;
    }
    try {
      const raw = await ctx.cache(`tree-${node}`, () => guardedCall('ali1688_category_tree', {node_id: String(node)}));
      // 解析器不是取数能力，词表里没有它的名字：走注册表拿模块对象，上层照样不写平台路径
      const {fromCategoryTree} = (await getAdapter('amazon')).modules.catalog;
      const res = fromCategoryTree(raw, {site: ctx.site, platform: 'ali1688'});
      out.source = 'ali1688_category_tree';
      out.categories = res.categories;
      out.notes.push('1688 的 node_id 是纯数字串；这是采购侧分类，不等于亚马逊类目，不能直接对齐');
    } catch (err) {
      ctx.errors.push({step: 'ali1688_category_tree', error: String(err?.message ?? err)});
    }
  } else if (ctx.platform === 'shopee') {
    try {
      const res = await ctx.cache(`tree-${node ?? 'top'}`, () =>
        shopee.fetchCategoryTree({nodeId: node, site: ctx.site}),
      );
      out.source = 'shopee_category_tree';
      out.categories = (res.levels ?? []).map((x) => ({id: x.nodeId, name: x.name, children: x.children ?? []}));
    } catch (err) {
      ctx.errors.push({step: 'shopee_category_tree', error: String(err?.message ?? err)});
    }
  } else {
    out.notes.push(
      `${ctx.platform} 没有接类目树接口（有：亚马逊 category_tree / 1688 ali1688_category_tree / Shopee shopee_category_tree）`,
    );
  }
  return out;
}
/**
 * Mercado Libre（巴西）商品搜索：账号里只有这一个 Mercado 工具，没有类目/趋势接口。
 * 返回的是**挂牌累计销量**（totalSalesAmount 文档写的是 Cumulative sales volume since listing），
 * 不是月销，不能和亚马逊/Shopee 的月销放同一张表比。
 */
export async function mercadoReport(ctx, {keyword, page = 1} = {}) {
  const out = {
    view: 'mercado',
    platform: 'mercado',
    site: ctx.site,
    keyword,
    page,
    rows: [],
    pageCount: null,
    notes: [
      'Mercado 的 totalSalesAmount 是"上架以来累计销量"，不是月销；只能看谁卖得久、卖得多，不能当需求体量',
      '这个平台只有商品搜索一个接口：没有类目大盘、没有趋势、没有广告/费用字段',
    ],
  };
  const raw = await guardedCall('mercado_product_search_from_keyword', {keyword, site: ctx.site, page});
  const data = raw?.data ?? raw;
  const products = Array.isArray(data?.products) ? data.products : [];
  out.pageCount = data?.pageCount ?? null;
  out.rows = products.map((p, i) => ({
    rank: i + 1,
    id: p.productId != null ? String(p.productId) : null,
    title: p.title ?? null,
    brand: p.brand ?? null,
    price: p.price ?? null,
    cumulativeSales: p.totalSalesAmount ?? null,
    ratings: p.ratings ?? null,
    score: p.score ?? null,
    seller: p.seller ?? null,
    topNode: p.topNode?.Name ?? null,
    url: p.productId ? `https://produto.mercadolivre.com.br/${p.productId}` : null,
  }));
  return out;
}
