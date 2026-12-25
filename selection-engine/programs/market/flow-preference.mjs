// flow-preference.mjs — 市场体检：消费者偏好视角（parsePreferenceSites/aggregatePreferenceTopics/preferenceReport）（从 flow.mjs 按职责拆出）

import * as amazon from '../../platforms/amazon/index.mjs';

import {BudgetExceeded} from '../../platforms/core/budget.mjs';
import {createSelectAdapter} from '../select/adapters/index.mjs';
import {PREFERENCE_DEFAULT_SITES, PREFERENCE_PLATFORMS, categoryReport, context} from './flow-core.mjs';

export function parsePreferenceSites(input, defaultPlatform = 'amazon') {
  const platformDefault = String(defaultPlatform ?? 'amazon').toLowerCase();
  const raw = String(input ?? '').trim();
  const defaults = PREFERENCE_DEFAULT_SITES[platformDefault];
  const tokens = raw
    ? raw
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    : (defaults ?? []).map((s) => `${platformDefault}:${s}`);
  if (!tokens.length) throw new Error('--sites 没给可用站点；可用 amazon:US / shopee:MY 这种写法');
  const out = [];
  const seen = new Set();
  for (const token of tokens) {
    const m = /^([a-z]+):([a-z]{2})$/i.exec(token);
    const platform = (m?.[1] ?? platformDefault).toLowerCase();
    const site = (m?.[2] ?? token).toUpperCase();
    if (!PREFERENCE_PLATFORMS.includes(platform))
      throw new Error(`全球消费者偏好目前只支持 ${PREFERENCE_PLATFORMS.join(' / ')}；收到 "${token}"`);
    if (!/^[A-Z]{2}$/.test(site)) throw new Error(`--sites 的站点 "${token}" 要写成两位站点码（如 US、GB、shopee:MY）`);
    const key = `${platform}:${site}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({platform, site});
  }
  return out;
}
/** 把各头部商品的买家主题按提及数汇总；不同商品的主题不是互斥的，只作同一站的证据线索 */
export function aggregatePreferenceTopics(voice, side = 'positive', limit = 5) {
  const listKey = side === 'positive' ? 'topPositive' : 'topNegative';
  const countKey = side === 'positive' ? 'positive' : 'negative';
  const map = new Map();
  for (const item of voice ?? []) {
    for (const t of item?.[listKey] ?? []) {
      const topic = String(t?.topic ?? '').trim();
      if (!topic) continue;
      const cur = map.get(topic) ?? {topic, mention: 0, positive: 0, negative: 0, products: 0};
      cur.mention += Number(t.mention) || 0;
      cur.positive += Number(t.positive) || 0;
      cur.negative += Number(t.negative) || 0;
      cur.products += 1;
      map.set(topic, cur);
    }
  }
  return [...map.values()]
    .sort((a, b) => (b[countKey] || 0) - (a[countKey] || 0) || b.mention - a.mention)
    .slice(0, limit);
}

/**
 * 全球消费者偏好分析（2026-12-15）：官方工具只给分析指令，本入口自动把各站的类目、头部商品、
 * 买家原声和关键词取成证据包。文化/审美/生活方式的最终文字仍按官方指令交给 AI，不把推断写成数据。
 */
export async function preferenceReport(ctx, {term, definition, sites = null}) {
  if (!definition) throw new Error('全球消费者偏好分析需要 --definition（产品/场景定义）');
  if (!ctx.cacheRoot || !ctx.day) throw new Error('全球消费者偏好分析需要上下文带 cacheRoot / day');
  const specs = parsePreferenceSites(sites, ctx.platform);
  const out = {
    view: 'preference',
    term,
    definition,
    platform: ctx.platform,
    site: ctx.site,
    sites: [],
    summary: [],
    globalPreference: null,
    sellerPrompts: [
      `${term}更适合先做哪些市场？`,
      `这些市场的买家最在意什么、最常抱怨什么？`,
      `按全球消费者偏好指令，给每个市场列出要改的规格、功能、材质或合规点；证据不够的标"待核"。`,
    ],
    notes: [
      '这是跨站证据包：每站定位类目、取类目大盘/头部商品/平台汇总买家原声（亚马逊按头部 3 个商品）和类目关键词；官方分析指令另存。',
      '程序只把取到的数字和原话摆出来；文化、审美、生活方式等完整结论按官方 global-preference 指令由 AI 继续写，证据不够的地方要写"待核"。',
      '官方指令覆盖 Amazon 8 站 + Shopee 3 国；本入口默认跑 Amazon 的 US/GB/DE/JP/FR，其余站点用 --sites=... 加。',
    ],
  };
  try {
    out.globalPreference = await ctx.cache(`global-preference-${term}-${definition}`, () =>
      amazon.fetchGlobalPreferenceInstructions(term, definition),
    );
  } catch (err) {
    if (err instanceof BudgetExceeded) throw err;
    ctx.errors.push({step: 'global_consumer_preference_analysis', error: String(err?.message ?? err).slice(0, 200)});
  }
  for (const spec of specs) {
    const siteOut = {
      platform: spec.platform,
      site: spec.site,
      category: null,
      candidates: [],
      market: null,
      rows: [],
      keywords: [],
      voice: null,
      voiceSummary: {positive: [], negative: []},
      similar: null,
      platformReport: null,
      notes: [],
      error: null,
    };
    try {
      const adapter = await createSelectAdapter(spec.platform, {
        site: spec.site,
        cacheRoot: ctx.cacheRoot,
        day: ctx.day,
      });
      const subCtx = context({
        adapter,
        cacheRoot: ctx.cacheRoot,
        day: ctx.day,
        asOf: ctx.asOf,
        log: ctx.log,
        cli: ctx.cli,
      });
      const r = await categoryReport(subCtx, {term, voice: true});
      for (const e of subCtx.errors) {
        ctx.errors.push({step: `${spec.platform}:${spec.site}:${e.step}`, error: String(e.error).slice(0, 200)});
      }
      siteOut.category = r.category ?? null;
      siteOut.candidates = r.candidates ?? [];
      siteOut.market = r.market ?? null;
      siteOut.rows = [...(r.rows ?? [])]
        .sort((a, b) => (Number(b.salesMonthly) || 0) - (Number(a.salesMonthly) || 0))
        .slice(0, 20);
      siteOut.keywords = [...(r.keywords ?? [])]
        .sort((a, b) => (Number(b.searchVolume) || 0) - (Number(a.searchVolume) || 0))
        .slice(0, 20);
      siteOut.voice = r.voice ?? null;
      siteOut.voiceSummary = {
        positive: aggregatePreferenceTopics(r.voice, 'positive', 5),
        negative: aggregatePreferenceTopics(r.voice, 'negative', 5),
      };
      siteOut.similar = r.similar ?? null;
      siteOut.platformReport = r.platformReport ?? null;
      siteOut.notes = r.notes ?? [];
    } catch (err) {
      if (err instanceof BudgetExceeded) throw err;
      siteOut.error = String(err?.message ?? err).slice(0, 200);
    }
    out.sites.push(siteOut);
  }
  out.summary = out.sites.map((s) => ({
    platform: s.platform,
    site: s.site,
    category: s.category?.name ?? null,
    categoryId: s.category?.id ?? null,
    currency: s.market?.currency ?? null,
    monthlySalesVolume: s.market?.demand?.monthlySalesVolume ?? null,
    avgPrice: s.market?.demand?.avgPrice ?? null,
    top3ProductShare: s.market?.competition?.top3ProductShare ?? null,
    avgReviewCount: s.market?.competition?.avgReviewCount ?? null,
    reviewHeadroomPct: s.market?.competition?.reviewHeadroomPct ?? null,
    newProduct3mShare: s.market?.competition?.newProduct3mShare ?? null,
    positiveTopics: s.voiceSummary?.positive ?? [],
    negativeTopics: s.voiceSummary?.negative ?? [],
    error: s.error ?? null,
  }));
  return out;
}
