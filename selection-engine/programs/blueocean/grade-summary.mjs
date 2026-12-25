// grade-summary.mjs — Markdown 候选表的一行等级摘要（2026-12-25 从 grade.mjs 拆出，行为不变）
/** Markdown 候选表用的一行摘要：已核实结论 + 未解决证据缺口 + 提醒分开写。 */
export function gradeGapSummary(candidate, {max = 8} = {}) {
  const gaps = Array.isArray(candidate?.grade?.gaps) ? candidate.grade.gaps : [];
  const conclusions = Array.isArray(candidate?.grade?.conclusions) ? candidate.grade.conclusions : [];
  const reminders = Array.isArray(candidate?.grade?.reminders) ? candidate.grade.reminders : [];
  if (!gaps.length && !conclusions.length && !reminders.length) return '—';
  const clean = (g) => String(g?.text ?? g?.code ?? '').replace(/\|/g, '／');
  const bits = [];
  if (conclusions.length) bits.push(`已核实：${conclusions.slice(0, max).map(clean).join('；')}`);
  if (gaps.length) bits.push(`还缺：${gaps.slice(0, max).map(clean).join('；')}`);
  if (reminders.length) bits.push(`提醒：${reminders.slice(0, max).map(clean).join('；')}`);
  if (gaps.length > max || conclusions.length > max || reminders.length > max) bits.push(`（每类最多列 ${max} 项）`);
  return bits.join('；');
}
