// flow-discovery.mjs — 市场体检：发现/关键词池/收藏夹/走势视角（从 flow.mjs 按职责拆出）

import {
  fetchCategoriesBroadly,
  fetchCategoryNameSearch,
  fetchCategoryTrend,
  fetchTopNodeCategories,
} from '../../platforms/amazon/catalog.mjs';

import {
  fetchKeywordList,
  fetchKeywordListHistory,
  fetchKeywordSearchFromName,
} from '../../platforms/amazon/keyword.mjs';
import * as amazonFavorites from '../../platforms/amazon/favorites.mjs';
import * as shopeeFavorites from '../../platforms/shopee/favorites.mjs';
import * as walmartFavorites from '../../platforms/walmart/favorites.mjs';
import {styleTrend, volatility} from '../../economics/sales-caliber.mjs';
import {headTable, resolveCategory} from './flow-core.mjs';
export async function discoverReport(ctx, {term = null, topNode = null} = {}) {
  const out = {
    view: 'discover',
    platform: ctx.platform,
    site: ctx.site,
    term,
    topNode,
    name: null,
    top: [],
    broad: [],
    notes: [],
  };
  if (ctx.platform !== 'amazon') {
    out.notes.push(
      '类目发现只有亚马逊有（category_name_search / category_search_from_top_node / search_categories_broadly）',
    );
    return out;
  }
  if (term) {
    try {
      out.name = await ctx.cache(`discover-name-${term}`, () => fetchCategoryNameSearch(term, {site: ctx.site}));
    } catch (err) {
      ctx.errors.push({step: 'category_name_search', error: String(err?.message ?? err)});
    }
  }
  if (topNode) {
    try {
      out.top = await ctx.cache(`discover-top-${topNode}`, () =>
        fetchTopNodeCategories(topNode, {site: ctx.site, page: 1}),
      );
    } catch (err) {
      ctx.errors.push({step: 'category_search_from_top_node', error: String(err?.message ?? err)});
    }
  }
  try {
    out.broad = await ctx.cache('discover-broad', () => fetchCategoriesBroadly({site: ctx.site, page: 1}));
  } catch (err) {
    ctx.errors.push({step: 'search_categories_broadly', error: String(err?.message ?? err)});
  }
  if (!term && !topNode) out.notes.push('没给 --term 和 --top-node：只跑了宽类目扫描');
  return out;
}
/** 词库（只有亚马逊有）：当前热词榜 + 历史某天榜 + 自然语言搜词 */
export async function keywordPoolReport(ctx, {seed = null, date = null, category = null} = {}) {
  const out = {
    view: 'keywords',
    platform: ctx.platform,
    site: ctx.site,
    seed,
    date,
    category,
    list: null,
    history: null,
    discovered: null,
    notes: [],
  };
  if (ctx.platform !== 'amazon') {
    out.notes.push('词库只有亚马逊有（keyword_list / keyword_list_from_history / keyword_search_from_name）');
    return out;
  }
  try {
    out.list = await ctx.cache(`kwlist-${category ?? 'all'}`, () =>
      fetchKeywordList({site: ctx.site, page: 1, keywordCategory: category ?? '核心词'}),
    );
  } catch (err) {
    ctx.errors.push({step: 'keyword_list', error: String(err?.message ?? err)});
  }
  if (date) {
    try {
      out.history = await ctx.cache(`kwlist-hist-${date}`, () =>
        fetchKeywordListHistory(date, {site: ctx.site, page: 1}),
      );
    } catch (err) {
      ctx.errors.push({step: 'keyword_list_from_history', error: String(err?.message ?? err)});
    }
  }
  if (seed) {
    try {
      out.discovered = await ctx.cache(`kwsearch-${seed}`, () =>
        fetchKeywordSearchFromName(seed, {site: ctx.site, page: 1}),
      );
    } catch (err) {
      ctx.errors.push({step: 'keyword_search_from_name', error: String(err?.message ?? err)});
    }
  }
  return out;
}
/**
 * 关键词收藏夹（会改账号）：list / add / move / del。
 * 只有 Amazon / Shopee / Walmart 有收藏夹接口；写操作只在显式 action 下发生。
 */
export async function favoritesReport(
  ctx,
  {action = 'list', keywords = [], dict = null, fromDict = null, toDict = null} = {},
) {
  const out = {
    view: 'favorites',
    platform: ctx.platform,
    site: ctx.site,
    action,
    keywords,
    dict,
    fromDict,
    toDict,
    dicts: null,
    items: null,
    results: [],
    notes: [],
  };
  const api = {amazon: amazonFavorites, shopee: shopeeFavorites, walmart: walmartFavorites}[ctx.platform];
  if (!api) {
    out.notes.push('收藏夹只有 Amazon / Shopee / Walmart 有；TikTok / Temu / 1688 没有这个接口');
    return out;
  }
  const siteOpt = ctx.platform === 'walmart' ? {} : {site: ctx.site};
  if (action === 'list') {
    try {
      out.dicts = await api.listFavoriteDicts(siteOpt);
      out.items = await api.listFavorites({...(dict ? {dict} : {}), ...siteOpt});
    } catch (err) {
      ctx.errors.push({step: 'favorites:list', error: String(err?.message ?? err)});
    }
    return out;
  }
  if (!['add', 'move', 'del'].includes(action)) {
    out.notes.push(`action 只能是 list / add / move / del，收到 ${action}`);
    return out;
  }
  if (!keywords.length) {
    out.notes.push(`${action} 需要 --keywords="词1,词2"`);
    return out;
  }
  for (const kw of keywords) {
    try {
      const response =
        action === 'add'
          ? await api.addFavorite(kw, {dict: dict ?? 'core-words', ...siteOpt})
          : action === 'move'
            ? await api.moveFavorite(kw, {
                fromDict: fromDict ?? dict ?? 'core-words',
                toDict: toDict ?? 'long-tail-words',
                ...siteOpt,
              })
            : await api.delFavorite(kw, {dict: dict ?? 'core-words', ...siteOpt});
      out.results.push({keyword: kw, ok: true, response});
    } catch (err) {
      out.results.push({keyword: kw, ok: false, error: String(err?.message ?? err)});
      ctx.errors.push({step: `favorites:${action}:${kw}`, error: String(err?.message ?? err)});
    }
  }
  return out;
}
export async function trendReport(ctx, {term, top = 5}) {
  const resolved = await resolveCategory(ctx, term);
  const out = {
    view: 'trend',
    term,
    platform: ctx.platform,
    site: ctx.site,
    category: resolved.category,
    excluded: resolved.excluded,
    items: [],
    categoryTrend: null,
    notes: [],
  };
  if (!resolved.category) return out;
  // 亚马逊类目级月销走势（category_trend）：先看大盘在涨还是在跌，再看头部商品
  if (ctx.platform === 'amazon') {
    try {
      out.categoryTrend = await ctx.cache(`cat-trend-${resolved.category.id}`, () =>
        fetchCategoryTrend(String(resolved.category.id), {site: ctx.site}),
      );
    } catch (err) {
      ctx.errors.push({step: 'category_trend', error: String(err?.message ?? err)});
    }
  }
  const {rows} = await headTable(ctx, resolved.category.id);
  if (typeof ctx.adapter.getTrend !== 'function') {
    out.notes.push('这个平台没有商品走势接口');
    return out;
  }
  for (const row of rows.slice(0, top)) {
    try {
      const points = await ctx.adapter.getTrend(row.id);
      const s = styleTrend([{id: row.id, points}], {asOf: ctx.asOf});
      out.items.push({
        id: row.id,
        title: String(row.title ?? '').slice(0, 60),
        price: row.price,
        salesMonthly: row.salesMonthly,
        ageMonths: row.ageMonths,
        points: points.length,
        growthPct: s.ok ? s.growthPct : null,
        takeoffPeriod: s.ok ? s.takeoffPeriod : null,
        volatilityPct: s.ok ? volatility(s.months) : null,
        latestFull: s.ok ? s.latestFull : null,
        note: s.ok ? null : '走势点不足，判断不了',
      });
    } catch (err) {
      ctx.errors.push({step: `trend:${row.id}`, error: String(err?.message ?? err)});
      out.items.push({
        id: row.id,
        title: row.title,
        growthPct: null,
        note: `走势没取到：${String(err?.message ?? err).slice(0, 80)}`,
      });
    }
  }
  return out;
}
