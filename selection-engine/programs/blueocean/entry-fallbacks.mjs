// entry-fallbacks.mjs — 入口「单点字段」缺数据兜底（2026-12-20）
// 背景：入口判定原先依赖单一字段，一缺就停，把可能的好线索全挂待核/判不了：
//   ① 重量：product_detail.weight_g 回 -1（平台没采到）→ 用 listing 属性 Item Weight（product_content）补（÷ 件数）
//   ② 广告占比：反查词没有可信转化率（derivedCvr 不可信/为 0）→ 换 keyword_detail（关键词大盘）的 cpc + 购买转化率再算
// 两条都把来源写回候选；补不到就按原口径（缺重量待核 / 广告占比判不了），不按 0 或未知放行。额度/熔断错误往上抛。
import {extractWeightKg, parseAttrPairs} from '../../economics/supply-join/attrs.mjs';
import {adShareOf} from './rules.mjs';

export const AD_SHARE_FALLBACK_WORDS = 2;

/** 从已经免费拿到的 product_content 里保留商品描述/属性，供后续自动权利要求对照；不额外调接口。 */
export function extractListingFacts(rawContent) {
  const d = rawContent?.data ?? rawContent ?? {};
  const description = String(d.description ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1800);
  const attributes = [...parseAttrPairs(d.product_info), ...parseAttrPairs(d.property)]
    .filter((x) => x.name && x.value)
    .slice(0, 30);
  return {description: description || null, attributes};
}

const numOrNull = (v) =>
  v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null;

// 本地兜底判定（默认实现；调用方传入平台的 isBudgetStopError 时以调用方为准，覆盖 name/err.quota/文案）
function defaultBudgetStop(e) {
  if (!e) return false;
  const name = String(e.name ?? '');
  if (['BudgetExceeded', 'CircuitOpenError', 'QuotaExceeded'].includes(name)) return true;
  if (e.quota === true) return true;
  return /积分硬线|调用上限/.test(String(e.message ?? ''));
}

/**
 * 重量兜底：读 listing 属性 Item Weight。
 * @returns {Promise<{weightKgPerUnit:number, rawText:string|null, itemCount:number|null, basis:string}|null>}
 */
export async function resolveWeightFallback({guardedCall, site = 'US', asin}) {
  if (!asin) return null;
  const rawContent = await guardedCall('product_content', {asin, amz_site: site});
  const ex = extractWeightKg(rawContent);
  if (ex.weightKgPerUnit === null || !(ex.weightKgPerUnit > 0)) return null;
  return {
    weightKgPerUnit: ex.weightKgPerUnit,
    rawText: ex.rawText,
    itemCount: ex.itemCount,
    basis: ex.basis,
    productFacts: extractListingFacts(rawContent),
  };
}

/**
 * 广告占比换源：从反查词挑非品牌词（有推荐出价优先、点击占比高优先），最多试 maxWords 个，
 * 用 keyword_detail（关键词大盘）的 cpc + 购买转化率按 adShareOf 现算。
 * keyword_detail 的 purchaseCvr 是百分数（sales/click×100）；adShareOf 对 ≤1 的值按小数处理，
 * 所以这里显式除以 100 换成小数再传（0–1% 的转化率不会被当小数算小 100 倍）。
 * @returns {Promise<{pct:number, keyword:string, cpc:number, purchaseCvr:number, source:'keyword_detail'}|null>}
 */
export async function resolveAdShareFallback({
  callCapability,
  amazonAdapter,
  site = 'US',
  terms = [],
  price,
  maxWords = AD_SHARE_FALLBACK_WORDS,
  num = numOrNull,
  isBudgetStop = defaultBudgetStop,
}) {
  const pool = (Array.isArray(terms) ? terms : [])
    .filter((t) => t && String(t.keyword ?? '').trim() && !/品牌词/.test(String(t.keywordCategory ?? '')))
    .sort(
      (a, b) =>
        (Number(b.recommendedBid) > 0) - (Number(a.recommendedBid) > 0) ||
        (num(b.shareClickRate) ?? -1) - (num(a.shareClickRate) ?? -1) ||
        (num(b.monthlySearchVolume) ?? -1) - (num(a.monthlySearchVolume) ?? -1),
    );
  let tried = 0;
  for (const term of pool) {
    if (tried >= maxWords) break;
    tried += 1;
    try {
      const rec = await callCapability(amazonAdapter, 'keyword.detail', String(term.keyword), {site});
      const cpc = rec?.keywords?.cpc;
      const purchaseCvr = rec?.keywords?.purchaseCvr;
      const cvrFraction =
        purchaseCvr === null || purchaseCvr === undefined || !Number.isFinite(Number(purchaseCvr))
          ? null
          : Number(purchaseCvr) / 100;
      const pct = adShareOf({keywords: {cpc, purchaseCvr: cvrFraction}}, price);
      if (pct !== null) return {pct, keyword: String(term.keyword), cpc, purchaseCvr, source: 'keyword_detail'};
    } catch (e) {
      if (isBudgetStop(e)) throw e;
      /* 单个词查不到/解析失败就试下一个 */
    }
  }
  return null;
}

/** 兜底查询失败时：预算/额度类异常记下停因并返回 true，其它异常不拦 */
export function recordBudgetStop(e, isBudgetStop, es) {
  if (!isBudgetStop(e)) return false;
  es.budgetStop = String(e.message ?? '').split('\n')[0];
  return true;
}
