// flow-core.mjs — 市场体检共用上下文、类目解析与类目体检（context/resolveCategory/headTable/categoryReport/偏好平台常量）（从 flow.mjs 按职责拆出）

import {makeCache, fileSafe} from '../select/adapters/common.mjs';
import {join} from 'node:path';
import {excludeCategory, nameRelevance, toRow} from '../select/rules.mjs';
import {scanCompetitors} from '../../analyzers/competitor-scan.mjs';
import * as walmart from '../../platforms/walmart/index.mjs';
import * as shopee from '../../platforms/shopee/index.mjs';
import * as temu from '../../platforms/temu/index.mjs';
import * as tiktok from '../../platforms/tiktok/index.mjs';
import * as amazon from '../../platforms/amazon/index.mjs';
import {fetchLowPriceProducts, fetchSimilarFeatures} from '../../platforms/amazon/catalog.mjs';
import {analyzeCustomersSay} from '../../analyzers/demand-evidence.mjs';

export function context({adapter, cacheRoot, day, asOf = new Date(), log = () => {}, cli = null}) {
  const {cache} = makeCache(join(cacheRoot, 'market', adapter.platform, adapter.site));
  const errors = [];
  const c = (key, fn) =>
    cache(join(cacheRoot, 'market', adapter.platform, adapter.site, day, `${fileSafe(key)}.json`), fn);
  return {
    adapter,
    platform: adapter.platform,
    site: adapter.site,
    asOf,
    cacheRoot,
    day,
    cache: c,
    errors,
    log,
    cli,
  };
}
/** 方向词 → 最沾边的可用细分类目；被共识黑名单剔掉的另行列出 */
export async function resolveCategory(ctx, term) {
  const seeds = (await ctx.adapter.findMarkets({word: term})).map((s) => ({
    ...s,
    relevance: nameRelevance(term, s.name),
  }));
  const excluded = seeds
    .filter((s) => excludeCategory(s).reasons.length)
    .map((s) => ({id: s.id, name: s.name, reasons: excludeCategory(s).reasons}));
  const usable = seeds.filter((s) => !excludeCategory(s).reasons.length);
  usable.sort((a, b) => b.relevance.shared + b.relevance.phrase - (a.relevance.shared + a.relevance.phrase));
  return {category: usable[0] ?? null, excluded, candidates: usable.map((s) => s.name)};
}
/** 类目商品榜第一页 → 统一行 + 同款盘点（这里"同款"= 该细类下的全部商品，因为没有给样式词） */
export async function headTable(ctx, nodeId) {
  // 亚马逊优先用 platform 直供的 category_products（类目 Top100，无销量/价格带）；其他平台/不支持就退回选品榜
  const res =
    typeof ctx.adapter?.listCategoryTop === 'function'
      ? await ctx.adapter.listCategoryTop({nodeId, page: 1})
      : await ctx.adapter.listBestSellers({nodeId, page: 1});
  const products = res?.products ?? [];
  const rows = products.map((p, i) => toRow(p, i + 1, ctx.asOf));
  const competition = scanCompetitors(
    products.map((p) => p.raw ?? p),
    {style: null, asOf: ctx.asOf, platform: ctx.platform},
  );
  return {rows, competition};
}
export async function categoryReport(
  ctx,
  {term, voice = false, voc = false, globalPreference = false, definition = null},
) {
  const resolved = await resolveCategory(ctx, term);
  const out = {
    view: 'category',
    term,
    platform: ctx.platform,
    site: ctx.site,
    ...resolved,
    market: null,
    keywords: [],
    products: [],
    competition: null,
    voice: null,
    platformReport: null,
    lowPriceProducts: null,
    voc: null,
    globalPreference: null,
    notes: [],
  };
  if (!resolved.category) {
    out.notes.push(
      resolved.excluded.length ? '命中的类目全部在共识黑名单里，没剩下可看的' : '这个方向词没有找到细分类目',
    );
    return out;
  }
  out.market = await ctx.adapter.getMarket(resolved.category);
  // 平台直报的类目统计报告（2026-12-15 接入）：Walmart/Shopee/Temu/TikTok 各一个 *_category_report。
  // 它是 TopN 窗口口径、不含商品排名；单独挂在 platformReport 上，不覆盖 out.market 的适配器口径。
  const categoryId = String(resolved.category.id);
  const platformReportFetcher =
    ctx.platform === 'walmart'
      ? () =>
          walmart.fetchCategoryReport({
            nodeId: categoryId,
            name: resolved.category.name ?? null,
          })
      : ctx.platform === 'shopee'
        ? () =>
            shopee.fetchCategoryReport({
              nodeId: categoryId,
              name: resolved.category.name ?? null,
              site: ctx.site,
            })
        : ctx.platform === 'temu'
          ? () =>
              temu.fetchCategoryReport({
                nodeId: categoryId,
                name: resolved.category.name ?? null,
                site: ctx.site,
              })
          : ctx.platform === 'tiktok'
            ? () =>
                tiktok.fetchCategoryReport(categoryId, {
                  name: resolved.category.name ?? null,
                  site: ctx.site,
                })
            : null;
  if (platformReportFetcher) {
    try {
      out.platformReport = await ctx.cache(`platform-report-${categoryId}`, platformReportFetcher);
    } catch (err) {
      ctx.errors.push({step: `${ctx.platform}_category_report`, error: String(err?.message ?? err)});
    }
  }
  if (ctx.adapter.caps.keywords) out.keywords = await ctx.adapter.listKeywords(String(resolved.category.id));
  Object.assign(out, await headTable(ctx, resolved.category.id));
  // TikTok 专有：类目畅销榜（tiktok_category_request）+ 这个类目里的店铺（tiktok_shop_search）
  if (ctx.platform === 'tiktok') {
    try {
      out.bestSellers = await ctx.cache(`bestsellers-${resolved.category.id}`, () =>
        tiktok.categoryRequest({nodeId: String(resolved.category.id), page: 1, site: ctx.site}),
      );
    } catch (err) {
      ctx.errors.push({step: 'tiktok_category_request', error: String(err?.message ?? err)});
    }
    try {
      out.shops = await ctx.cache(`shops-${resolved.category.id}`, () =>
        tiktok.shopSearch({node_id: String(resolved.category.id), page: 1, site: ctx.site}),
      );
    } catch (err) {
      ctx.errors.push({step: 'tiktok_shop_search', error: String(err?.message ?? err)});
    }
  }
  // 口径说明：亚马逊的大盘是平台直供的类目统计；别的平台是窗口口径（Top100 / Top300），由适配器写明
  out.notes.push(
    ctx.platform === 'amazon'
      ? '类目大盘来自 category_report（平台直供的类目统计）；头部商品来自类目商品榜第一页（按月销降序，不带筛选）'
      : (ctx.adapter.rankNote ?? ''),
  );
  // 低价带（只有亚马逊有低价商城口径的类目统计）：这个类目下低价商品占多少
  if (ctx.platform === 'amazon') {
    try {
      out.lowPrice = await ctx.cache(`lowprice-${resolved.category.id}`, () =>
        amazon.fetchLowPriceCategories({site: ctx.site, page: 1, nodeId: String(resolved.category.id)}),
      );
    } catch (err) {
      ctx.errors.push({step: 'lowPrice', error: String(err?.message ?? err)});
    }
    // 低价商城产品榜（category_low_price_products，2026-12-15 接入）：只支持 US，按当前细分类目节点取第一页
    if (ctx.site === 'US') {
      try {
        out.lowPriceProducts = await ctx.cache(`lowprice-products-${resolved.category.id}`, () =>
          fetchLowPriceProducts(categoryId, {site: ctx.site, page: 1}),
        );
      } catch (err) {
        ctx.errors.push({step: 'category_low_price_products', error: String(err?.message ?? err)});
      }
    }
  }
  // 买家原声（只有亚马逊有）：看头部 3 个品的差评痛点，找"差异化缝隙"
  if (voice && ctx.platform === 'amazon' && out.rows.length) {
    out.voice = [];
    for (const row of [...out.rows].sort((a, b) => (b.salesMonthly ?? 0) - (a.salesMonthly ?? 0)).slice(0, 3)) {
      try {
        const rec = await ctx.cache(`voice-${row.id}`, () => amazon.fetchCustomersSay(row.id, {site: ctx.site}));
        out.voice.push({id: row.id, title: String(row.title ?? '').slice(0, 60), ...analyzeCustomersSay(rec)});
      } catch (err) {
        ctx.errors.push({step: `voice:${row.id}`, error: String(err?.message ?? err)});
      }
    }
  }
  // 相似品特征（只有亚马逊有）：这个类目的头部商品靠什么特征卖
  if (ctx.platform === 'amazon') {
    try {
      out.similar = await ctx.cache(`similar-${term}`, () => fetchSimilarFeatures(term, {site: ctx.site}));
    } catch (err) {
      ctx.errors.push({step: 'similar_product_feature', error: String(err?.message ?? err)});
    }
  }
  // 类目 VOC（2026-12-15 接入，仅显式 --voc）：category_voc 只给分析指令，category_voc_basedata 给类目月销 Top200 底数。
  // category_voc_basedata 实测一次 200 积分，所以只做显式选项；默认调用会让每轮类目体检多花 200 分。
  if (voc) {
    if (ctx.platform !== 'amazon') {
      out.notes.push('--voc 只有亚马逊有（category_voc / category_voc_basedata）');
    } else {
      out.voc = {instruction: null, basedata: null};
      try {
        out.voc.instruction = await ctx.cache(`voc-instructions-${ctx.site}`, () =>
          amazon.fetchCategoryVoc({site: ctx.site}),
        );
      } catch (err) {
        ctx.errors.push({step: 'category_voc', error: String(err?.message ?? err)});
      }
      try {
        out.voc.basedata = await ctx.cache(`voc-basedata-${categoryId}`, () =>
          amazon.fetchCategoryVocBasedata(categoryId, {site: ctx.site}),
        );
      } catch (err) {
        ctx.errors.push({step: 'category_voc_basedata', error: String(err?.message ?? err)});
      }
    }
  }
  // 全球消费偏好指令（2026-12-15 接入，仅显式 --global-preference --definition）：
  // 工具只回跨站分析指令模板（约 58KB），把调用方给的 product_name / product_definition 填进去后落盘给 AI 用。
  if (globalPreference) {
    if (!definition) throw new Error('--global-preference 需要 --definition（产品/场景定义）');
    try {
      out.globalPreference = await ctx.cache(`global-preference-${term}-${definition}`, () =>
        amazon.fetchGlobalPreferenceInstructions(term, definition),
      );
    } catch (err) {
      ctx.errors.push({step: 'global_consumer_preference_analysis', error: String(err?.message ?? err)});
    }
  }
  return out;
}
export const PREFERENCE_PLATFORMS = Object.freeze(['amazon', 'shopee']);
export const PREFERENCE_DEFAULT_SITES = Object.freeze({
  amazon: ['US', 'GB', 'DE', 'JP', 'FR'],
  shopee: ['MY', 'ID', 'TH'],
});
