// quote-summary.mjs — 报告头的 1688 采购报价等级摘要（2026-12-26）
// 由来：本轮 3 个合格候选的 1688 报价全是 B 级参考价（相似品挂牌价中位，无同款实价/库存），
// 用户看完报告后才发现。把等级分布 + "B 级需人工核价"提到报告头，一眼看清哪几款要先去 1688 问实价。

/** 从 picks 的 account.quote.grade 统计 A/B/C/D（没有等级的算 unknown）。 */
export function quoteGradeCounts(picks = []) {
  const counts = {A: 0, B: 0, C: 0, D: 0, unknown: 0};
  for (const p of Array.isArray(picks) ? picks : []) {
    const g = String(p?.account?.quote?.grade ?? '').toUpperCase();
    if (g === 'A' || g === 'B' || g === 'C' || g === 'D') counts[g] += 1;
    else counts.unknown += 1;
  }
  return counts;
}

/**
 * 报告头的报价等级摘要行；没有候选（或所有候选都没进过算账）时返回 null，不占版面。
 * A=同款实价报价；B=相似品参考价（未验证同款/库存/规格）；C=匹配不确定，不作采购报价；D=无可用价格。
 */
export function quoteGradeSummaryLine(picks = []) {
  const list = Array.isArray(picks) ? picks : [];
  if (!list.length) return null;
  const counts = quoteGradeCounts(list);
  const parts = ['A', 'B', 'C', 'D'].filter((k) => counts[k] > 0).map((k) => `${k} 级 ${counts[k]}`);
  if (counts.unknown) parts.push(`未拿到报价等级 ${counts.unknown}`);
  if (!parts.length) return null;
  let line = `**1688 采购报价等级**：${parts.join('｜')}（共 ${list.length} 个候选；A=同款实价，B=相似品参考价、未验证同款/库存）`;
  if (counts.B) line += '；B 级候选下单前须按报告末尾「1688 人工核价线索」逐款核实同款实价与库存';
  return line;
}
