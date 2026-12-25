// patent-lookup-limit.mjs — 关键词专利法律状态的核验上限。
// 2026-12-21 用户定调：不再默认只核 3 条；相关命中一只要没有明确结论就继续核，直到全部核完（或预算到线）。
// 0 = 只初筛不核状态；all / 不传 = 全部相关命中；显式数字仍可按需限件。
export const DEFAULT_PATENT_LEGAL_LOOKUPS = Number.POSITIVE_INFINITY;

export function parsePatentLegalLookups(raw, fallback = DEFAULT_PATENT_LEGAL_LOOKUPS) {
  if (raw === null || raw === undefined || raw === '' || String(raw).toLowerCase() === 'all') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

export function patentLookupLimitLabel(limit) {
  if (limit === 'all' || limit === null || limit === undefined) return '全部相关命中';
  if (!Number.isFinite(Number(limit))) return '全部相关命中';
  return `${Math.max(0, Math.floor(Number(limit)))} 件`;
}
