// utility-claim-review.mjs — 把强相关在权发明的权利要求自动第二遍接进主流程（2026-12-21 用户定调）。
// 只准备输入/收集结构化结论；判定阈值、淘汰与否仍在调用方与 grade。
import {PATENT_UTILITY_AUTO_MIN_CONFIDENCE} from '../../local/tasks.patent-utility.mjs';

export {PATENT_UTILITY_AUTO_MIN_CONFIDENCE};

/** 自动复核要够确定且能列出缺失/对应特征才算数；人工覆盖（非 auto）维持原约定。 */
export function effectiveUtilityVerdict(review) {
  if (!review) return null;
  if (review.source === 'auto') {
    if (!(Number(review.confidence) >= PATENT_UTILITY_AUTO_MIN_CONFIDENCE)) return null;
    if (review.verdict === 'no_corresponding_features' && !(review.missingFeatures?.length > 0)) return null;
    if (review.verdict === 'strong' && !(review.matchingFeatures?.length > 0)) return null;
  }
  return review.verdict ?? null;
}

export async function attachUtilityAutoReviews({candidate, claimRows, runUtilityReview, isBudgetStop = () => false}) {
  const p = candidate;
  if (typeof runUtilityReview !== 'function') return {attempted: false, reason: '未注入自动复核'};
  const reviewable = claimRows.filter((r) => r.claimsAnalyzed && r.claimText && r.no);
  if (!reviewable.length) return {attempted: false, reason: '没有可读的权利要求 1'};
  try {
    const facts = p.productFacts ?? {};
    const attributes = (Array.isArray(facts.attributes) ? facts.attributes : [])
      .slice(0, 24)
      .map((x) => `${x.name}: ${x.value}`);
    const description = String(facts.description ?? '').slice(0, 1800);
    if (!attributes.length && !description.trim()) {
      p.patentUtilityAutoReviewError = '没有商品属性或描述证据，未做自动复核（只有标题不猜没有的技术特征）';
      return {attempted: false, reason: 'no_product_facts'};
    }
    const res = await runUtilityReview({
      product: {
        title: String(p.title ?? ''),
        market: String(p.market ?? ''),
        attributes,
        description,
      },
      patents: reviewable.map((r) => ({id: r.no, no: r.no, claimText: r.claimText})),
    });
    if (res?.ok && Array.isArray(res.value?.items)) {
      const byNo = new Map(res.value.items.map((x) => [String(x.id), x]));
      for (const r of reviewable) {
        const a = byNo.get(String(r.no));
        if (a) r.autoReview = {...a, model: res.model ?? null};
      }
      return {attempted: true, ok: true};
    }
    p.patentUtilityAutoReviewError =
      (Array.isArray(res?.errors) ? res.errors : []).join('；').slice(0, 180) ||
      String(res?.reason ?? '自动复核没有返回可用结论').slice(0, 180);
    return {attempted: true, ok: false};
  } catch (e) {
    if (isBudgetStop(e)) throw e;
    p.patentUtilityAutoReviewError = `自动复核出错：${String(e?.message ?? e).slice(0, 120)}`;
    return {attempted: true, ok: false};
  }
}
