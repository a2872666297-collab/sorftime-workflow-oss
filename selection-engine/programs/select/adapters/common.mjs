// common.mjs — 五个平台选品适配器共用的小件：取数缓存、节点归属标注、按月汇总、币种符号。
// 平台特有的工具名、字段、口径不写在这里，各写各的 adapters/<platform>.mjs。
import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {readFresh, slug, writeCache} from '../../../platforms/core/response-cache.mjs';
import {BudgetExceeded, guardedCall} from '../../../platforms/core/budget.mjs';
import {screenIpRisk} from '../../../compliance/ip-check.mjs';

import {CURRENCY_SYMBOL} from '../../../platforms/core/schema.mjs';
export {CURRENCY_SYMBOL};

/** 文件名安全化：商品编号 / 节点路径里只留字母、数字、下划线与连字符 */
export const fileSafe = (v) => String(v).replace(/[^0-9A-Za-z_-]/g, '-');

/** 实时刷新采完以后作废当天缓存的详情（2026-12-09）：删掉 detail/<天>/<编号>.json；删没删成都照实回，调用方据此在档案里写明 */
export function dropCachedDetail(dir, id) {
  try {
    rmSync(join(dir, slug(String(id), 24) + '.json'), {force: true});
    return true;
  } catch {
    return false;
  }
}

/** 大于 0 才算采到；0 / 负数 / 非数一律 null（价格、费用、重量这类"不可能是 0"的量） */
export const positive = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

/**
 * 缓存命中统计（2026-12-01）：同一天重复跑会大量复用缓存，5 次调用就"跑完"的情况是真事。
 * 报告必须说清"这次是复用缓存还是重新取数"，否则读者以为是新数据。
 */
export const CACHE_STATS = {hits: 0, misses: 0};
export function resetCacheStats() {
  CACHE_STATS.hits = 0;
  CACHE_STATS.misses = 0;
}

/**
 * 取数缓存器（文件格式 {savedAt, payload}，见 platforms/core/response-cache.mjs）。
 *   cache(file, fn, {maxAgeDays})   命中直接回，否则真调一次再落盘；maxAgeDays 为 null = 文件路径里已按天分桶
 *   deep(day, kind, key, fn)        单品/关键词级的取数，按天分桶（同一品当天只查一次）
 *   cachedTask(day, kind, key, submit, wait)   异步任务分两步落盘（见下）
 */
export function makeCache(root) {
  const cache = async (file, fn, {maxAgeDays = null} = {}) => {
    const hit = readFresh(file, {maxAgeDays});
    if (hit !== null) {
      CACHE_STATS.hits += 1;
      return hit;
    }
    CACHE_STATS.misses += 1;
    return writeCache(file, await fn());
  };
  const deep = (day, kind, key, fn) => {
    const s = String(key);
    // 关键词可能全是非拉丁字符，slug 会变成空串 → 补一段哈希，避免不同的词落到同一个文件
    const name = `${kind}-${slug(s, 40) || 'k'}-${createHash('sha1').update(s).digest('hex').slice(0, 8)}`;
    return cache(join(root, 'deep', day, `${name}.json`), fn);
  };
  /**
   * 提交一步计费的异步任务（2026-12-09，平台 AI 解读）：任务号按天落盘，结果另存。结果这一步等不到会抛错、不落缓存；
   * 下一轮拿着同一个任务号接着等，不重新提交（2026-12-09 真跑：生成十来分钟还没好，每重跑一次就再扣一次的话白扔钱）。
   * 没提交成（月销不到线、站点不支持）原样回，也落盘：一天内同一个品不再反复判。
   */
  const cachedTask = async (day, kind, key, submit, wait) => {
    const task = await deep(day, `${kind}-task`, key, submit);
    if (!task?.ok) return task ?? null;
    return deep(day, kind, key, () => wait(task));
  };
  return {cache, deep, cachedTask};
}

/** 区分大小写的缓存键：slug 会把大小写抹平（Temu 的类目名搜索大小写敏感，两种写法必须各存一份），补一段原名哈希 */
export function caseKey(name) {
  const s = String(name);
  return `${slug(s, 40) || 'w'}-${createHash('sha1').update(s).digest('hex').slice(0, 6)}`;
}

/** 平台回"没数据"的几种说法。命中 = 这个词/节点确实没有，当空结果，不当故障 */
export const isNoData = (err) =>
  /no data available|no relevant data|未返回类目数组|的 data 不是数组|返回非数组字符串|返回非对象字符串/i.test(
    String(err?.message ?? err),
  );

/**
 * 给"按节点拉回来的商品行"标上所属细分类目。流程靠行上的 subCategories 判"这个品在不在该细类下"
 * （rules.mjs 的 inCategory）；平台商品行里没带类目节点时，这里补上——榜单本来就是按这个节点拉的。
 */
export function withNode(products, {nodeId, name = null}) {
  return (products ?? []).map((p) => ({
    ...p,
    subCategories: [{name, nodeId: String(nodeId)}],
    categoryName: name ?? undefined,
  }));
}

const periodOf = (p) => {
  if (p?.period) return String(p.period).slice(0, 7);
  for (const k of ['date', 'label']) {
    const s = String(p?.[k] ?? '');
    if (/^\d{4}-\d{2}/.test(s)) return s.slice(0, 7);
    if (/^\d{6}/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}`;
  }
  return null;
};

/**
 * 任意粒度的点 → 按月汇总 [{period:'YYYY-MM', sales}]。日点、周点求和（契约要求月度口径）；值为 null 的点跳过。
 * 认不出周期的点丢弃，不猜。
 */
export function monthly(points) {
  const byMonth = new Map();
  for (const p of points ?? []) {
    const period = periodOf(p);
    const value = p?.sales !== undefined ? p.sales : p?.value;
    if (!period || typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue;
    byMonth.set(period, (byMonth.get(period) ?? 0) + value);
  }
  return [...byMonth.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([period, sales]) => ({period, sales}));
}

const firstUrl = (v) => {
  const one = Array.isArray(v) ? v[0] : v;
  return typeof one === 'string' && /^https?:\/\//.test(one) ? one : null;
};

/**
 * 商品主图（1688 以图搜货用）。各平台 photo 字段形态不同：TikTok/Temu 是单个字符串，Shopee/Walmart 是数组。
 * 亚马逊的行不叫 photo：隐赚榜 / 搜品的回包里叫 main_image（字符串；类目扩展接口是数组），详情事实里叫 imageUrl
 * （2026-12-07 补：以前只认 photo，亚马逊的行永远取不到图——图明明在回包里，清单和报告却一张都带不出来）。
 */
export function mainImageOf(product) {
  const p = product ?? {};
  const raw = p.raw ?? {};
  return (
    firstUrl(p.raw?.photo ?? p.photo) ?? firstUrl(p.mainImage ?? p.main_image ?? raw.main_image) ?? firstUrl(p.imageUrl)
  );
}

/** 选品适配器统一头部：平台/站点/币种/缓存/标签/榜单说明/caps */
export function adapterHeader({
  platform,
  site,
  currency,
  cacheRoot,
  day,
  pageSize,
  labels,
  boardNote,
  rankNote,
  caps,
  extra,
}) {
  return {
    platform,
    site,
    currency,
    cacheRoot,
    day,
    pageSize,
    ...(extra ?? {}),
    labels: labels ?? {
      id: '商品 ID',
      product: '商品',
      fulfillment: '平台履约',
      currency: CURRENCY_SYMBOL[currency] ?? currency,
    },
    boardNote,
    rankNote,
    caps,
  };
}

/** 适配器通用能力位：平台公共默认值 + 各平台差异覆盖 */
export function adapterCaps(overrides = {}) {
  return {
    opportunityBoard: false,
    bestSellers: true,
    keywords: false,
    keywordCpc: false,
    adData: false,
    fulfillmentShare: false,
    productFacts: false,
    chinaSeller: false,
    ownedShare: false,
    launchDate: true,
    seasonFlag: false,
    subCategoryRank: false,
    supplyQuote: true,
    patent: false,
    signals: false,
    ...overrides,
  };
}

/** 选品流程补充平台直报：失败不让整轮崩，额度异常继续抛 */
export async function completeMarketWithReport(adapter, rec, full) {
  if (!rec?.id || !full) return full;
  try {
    const platformReport = await adapter.getCategoryReport(String(rec.id));
    return {...full, platformReport};
  } catch (err) {
    if (err instanceof BudgetExceeded) throw err;
    return {...full, platformReportError: String(err?.message ?? err).slice(0, 120)};
  }
}

/** 专利风险回包裁剪成适配器统一字段 */
export function patentSummary(p) {
  return {
    riskLevel: p.riskLevel ?? null,
    reason: p.reason ?? null,
    counts: p.counts ?? null,
    error: p.error ?? null,
    caveats: p.caveats ?? [],
  };
}

/** 关键词专利查一次（美国站；缓存键沿用 keyword） */
export async function checkKeywordPatent(deep, day, keyword) {
  const p = await deep(day, 'patent', keyword, async () =>
    JSON.parse(
      JSON.stringify(
        await screenIpRisk({
          keyword,
          country: ['US'],
          maxStatusLookups: 0,
          query: (tool, args) => guardedCall(tool, args),
        }),
      ),
    ),
  );
  return patentSummary(p);
}

/** Shopee / Temu 共用的单品按天缓存与基础详情字段 */
export function simpleProductDetailMethods(deep, day, site, fetchProductRequest, isNoDataError, detailOf) {
  return {
    // 单品详情的原始回包按天缓存一次：getProduct（商品记录）与 getDetail（单品事实）共用
    async getProduct(id) {
      try {
        return await deep(day, 'detail', String(id), () => fetchProductRequest(id, {site}));
      } catch (err) {
        if (isNoDataError(err)) return null;
        throw err;
      }
    },
    async getDetail(id) {
      const p = await this.getProduct(id);
      if (!p) return {id: String(id), fulfillmentFee: null, missing: true};
      return {
        id: String(id),
        platformFulfilled: null,
        fulfillmentFee: null,
        weightKg: null,
        dimsCm: null,
        sellerCountry: null,
        sellerName: p.buyboxSeller ?? null,
        ...detailOf(p),
      };
    },
  };
}
