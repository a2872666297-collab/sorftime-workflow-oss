// compliance/patent-relevance.mjs — 关键词专利命中的标题相关性复核工具（2026-12-18）
// 从 programs/blueocean/screening.mjs 抽出：蓝海关键词专利闸与深挖的专利检查共用同一套口径。
// 口径：same=同品（可能覆盖本品）；related=相邻但不同产品（也要核状态，但不硬拦）；unrelated=排除。
export const PATENT_AI_VERDICTS = Object.freeze(['same', 'related', 'unrelated']);

/** 专利命中 → 相关性复核任务输入（只送带标题的命中；编号用位置，空标题不送） */
export function buildPatentRelevanceInput(productTitle, hits = []) {
  const picked = (Array.isArray(hits) ? hits : [])
    .map((h) => ({
      no: String(h?.publicationNo ?? '').trim(),
      title: String(h?.title ?? '')
        .replace(/\s+/g, ' ')
        .trim(),
    }))
    .filter((h) => h.no && h.title)
    .map((h, i) => ({id: i + 1, ...h}));
  return {
    input: {
      product: String(productTitle ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200),
      hits: picked.map(({id, title}) => ({id, title: title.slice(0, 200)})),
    },
    byId: new Map(picked.map((p) => [String(p.id), p.no])),
  };
}
/** 任务回包 → 公开号 → {verdict, reason}；没判到的公开号不在表里（后面退回词面口径） */
export function patentRelevanceMap(res, byId) {
  const map = {};
  if (!res?.ok) return map;
  for (const item of res?.value?.items ?? []) {
    const verdict = String(item?.verdict ?? '').toLowerCase();
    const no = byId?.get?.(String(item?.id));
    if (!no || !PATENT_AI_VERDICTS.includes(verdict)) continue;
    map[no] = {verdict, reason: String(item?.reason ?? '').slice(0, 80)};
  }
  return map;
}
/** 复核结果摘要（进候选快照/报告）：只留非无关命中的明细，无关的只计数 */
export function summarizePatentRelevance({byId = new Map(), map = {}, res = null, hits = []} = {}) {
  const rows = [];
  let same = 0;
  let related = 0;
  let unrelated = 0;
  const byNo = new Map((Array.isArray(hits) ? hits : []).map((h) => [String(h?.publicationNo ?? ''), h]));
  for (const no of byId.values()) {
    const v = map[no];
    if (!v) continue;
    if (v.verdict === 'same') same += 1;
    else if (v.verdict === 'related') related += 1;
    else unrelated += 1;
    if (v.verdict !== 'unrelated') {
      rows.push({
        no,
        title: String(byNo.get(no)?.title ?? '').slice(0, 120),
        verdict: v.verdict,
        reason: v.reason,
      });
    }
  }
  const judged = same + related + unrelated;
  return {
    applied: judged > 0,
    judged,
    same,
    related,
    unrelated,
    rows,
    model: res?.model ?? null,
    at: new Date().toISOString(),
  };
}
