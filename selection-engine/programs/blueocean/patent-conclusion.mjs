// patent-conclusion.mjs — 关键词专利结论的中文表格式（2026-12-21：按已核实结论写，不按旧风险级别写）。
// 只读候选字段，不调用接口，不改判定。
export function patentKeywordConclusionText(p = {}) {
  const r = p?.patentRisk;
  const hits = p?.patentHits;
  const noRelevant = p?.patentNoRelevant === true || (r && Number(r.hits) > 0 && Number(r.relevantHits) === 0);
  if (noRelevant) return '本轮未发现相关专利（可能有漏检，不是法律意见）';
  const autoCleared = (Array.isArray(p?.patentUtilityClaims) ? p.patentUtilityClaims : []).filter(
    (x) =>
      x?.autoReview?.verdict === 'no_corresponding_features' &&
      Number(x.autoReview.confidence) >= 0.75 &&
      Array.isArray(x.autoReview.missingFeatures) &&
      x.autoReview.missingFeatures.length > 0,
  );
  if (autoCleared.length) return `自动第二遍：${autoCleared.length} 件在权发明无对应技术特征（不是法律意见）`;
  if (!r) return hits === null || hits === undefined ? '判不了' : `${hits} 条·未核状态`;
  if (Number(r.failures ?? 0) > 0 || Number(p.patentStrongPending ?? 0) > 0 || Number(p.patentWeakPending ?? 0) > 0)
    return '有未核完的相关命中（证据缺口）';
  if (r.level === 'high') return '有强相关在权命中（已核实，未过复核）';
  if (r.level === 'medium' || Number(p.patentWeakHits ?? 0) > 0)
    return `弱相关在权 ${Number(p.patentWeakHits ?? 0)} 件（已核实结论）`;
  if (r.level === 'low') return '相关命中均已核（无在权）';
  return '未拿到可用结论';
}
