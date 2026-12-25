// recompute.mjs — 从落盘证据重算专利状态（PR-A）
//
// 用途：人工复核/补充分级后，不重跑接口，直接用候选落盘数据 + 新的 patent-review 重算五态。
// 这是"续接"的最小内核；广告/算账的续跑由后续 PR 接上，这里不碰判定标准。
import {patentStateOf} from './screening.mjs';
import {decide} from './dual-track.mjs';

/** 候选落盘数据 → 五态（不调用任何接口） */
export function recomputePatentStatus({candidate, review = null, utilityPending = null} = {}) {
  const image = candidate?.patentImage ?? {};
  const hits = Array.isArray(image.allBlocking)
    ? image.allBlocking
    : Array.isArray(image.blockingHits)
      ? image.blockingHits
      : [];
  const levels = review ? hits.map((h) => review[h?.no]).filter((x) => x === 'A' || x === 'B' || x === 'C') : null;
  return patentStateOf({
    keywordBlocked: Boolean(candidate?.patentKeywordBlocked),
    strongPending: Number(candidate?.patentStrongPending) || 0,
    weakHits: Number(candidate?.patentWeakHits) || 0,
    noKeywordHits: Boolean(candidate?.patentNoHits),
    imageLevel: image.level ?? 'unknown',
    designLevels: levels,
    utilityPending: utilityPending ?? Boolean(candidate?.patentUtilityPending),
  });
}

/**
 * 批量重算：只返回状态发生变化的候选，供续接报告使用。
 * @param {Array<object>} candidates
 * @param {{review?:object|null}} [opts]
 */
export function recomputeSummary(candidates = [], {review = null} = {}) {
  const rows = [];
  for (const c of candidates) {
    const before = c?.patentStatus ?? null;
    const after = recomputePatentStatus({candidate: c, review});
    if (after !== before) rows.push({asin: c?.asin ?? null, before, after, title: String(c?.title ?? '').slice(0, 60)});
  }
  return rows;
}

/**
 * 续接判定（2026-12-11 PR-A）：候选落盘数据 + 复核文件 + confirmed 文件 → 三维结果。
 * 只对"全部外观命中都是 C 且都被独立复核确认"的情况降到 low；否则保持 manual/uncertain。
 * 商业状态取候选里已跑出的 account.level（ok=pass），没有就 unknown。
 */
export function resumeCandidate({candidate, review = null, confirmed = null} = {}) {
  const image = candidate?.patentImage ?? {};
  const hits = Array.isArray(image.allBlocking)
    ? image.allBlocking
    : Array.isArray(image.blockingHits)
      ? image.blockingHits
      : [];
  const levels = review ? hits.map((h) => review[h?.no]).filter((x) => x === 'A' || x === 'B' || x === 'C') : [];
  const confirmedHit = (no) => {
    if (!confirmed) return false;
    if (typeof confirmed.has === 'function') return confirmed.has(no);
    if (Array.isArray(confirmed)) return confirmed.includes(no);
    return Boolean(confirmed[no]);
  };
  const allC = levels.length > 0 && levels.every((l) => l === 'C') && hits.every((h) => confirmedHit(h?.no));
  // 独立复核确认的 C 本身就是完整视觉证据：不再沿用运行时因缺视觉模型打的 partial
  const evidence = allC
    ? 'complete'
    : image.level === 'unknown' && !image.hits
      ? 'partial'
      : (candidate?.evidenceStatus ?? 'complete');
  const ai = allC ? 'low_risk' : image.level === 'high' ? 'uncertain' : (candidate?.aiReviewStatus ?? 'uncertain');
  const supplyPending =
    candidate?.account?.level === 'watch' &&
    (candidate?.account?.reasons ?? []).some((r) => String(r).includes('库存'));
  const commercial =
    supplyPending || candidate?.account?.level === 'ok' ? 'pass' : (candidate?.commercialStatus ?? 'unknown');
  const workflow = decide({
    commercial,
    ip: {evidenceStatus: evidence, aiReviewStatus: ai},
    supply: supplyPending ? 'pending' : 'ok',
  }).workflow;
  const patentStatus = allC
    ? Number(candidate?.patentWeakHits) > 0
      ? 'cleared_with_notes'
      : 'cleared'
    : recomputePatentStatus({candidate, review});
  return {
    asin: candidate?.asin ?? null,
    patentStatus,
    evidenceStatus: evidence,
    aiReviewStatus: ai,
    workflowStatus: workflow,
    allC,
  };
}
