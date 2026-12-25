// resume-note.mjs — 接续报告头的统一说明（初始报告与回写 Markdown 共用）
export function resumedFromNote(resumedFrom, currentCredits, {rewrite = false} = {}) {
  if (!resumedFrom) return null;
  const prev = Number(resumedFrom.credits);
  const cur = Number(currentCredits);
  const earlier = Number(resumedFrom.priorRoundsCredits ?? 0);
  const spentBefore = prev + (Number.isFinite(earlier) && earlier > 0 ? earlier : 0);
  const total =
    Number.isFinite(prev) && Number.isFinite(cur)
      ? earlier > 0
        ? `；前期各轮累计已花 ${spentBefore}，加本轮累计 ${spentBefore + cur}`
        : `；两轮累计 ${prev + cur}`
      : '';
  const where = resolvedFromWhere(resumedFrom);
  return rewrite
    ? `> ⏯️ **接续上一轮**：发现/类目/入口/已落盘证据沿用上一轮（${where}）；类目/方向/市场数是旧轮扫描口径，不是这次重新扫的；本轮只补没走完的关卡。\`--credit-budget\` 是这次接续的新上限，不扣上一轮${Number.isFinite(prev) ? `（上一轮已花 ${prev}）` : ''}${total}。`
    : `> ⏯️ **接续上一轮**：发现/类目/入口/已落盘证据沿用上一轮（${where}）；上面的方向词/类目/通过市场数是旧轮扫描口径，不是这一轮重新扫的。本轮只补没走完的关卡。\`--credit-budget\` 是这次接续的新上限，不扣上一轮${Number.isFinite(prev) ? `（上一轮已花 ${prev}）` : ''}${total}。`;
}

function resolvedFromWhere(resumedFrom) {
  return `${resumedFrom.runId ?? '旧轮'}，${String(resumedFrom.generatedAt ?? '').slice(0, 10) || '日期缺'}`;
}
