// report-format.mjs — 蓝海报告共用的金额/百分比展示小件（从 report.mjs 拆出）

export const money = (v) =>
  v === null || v === undefined || !Number.isFinite(Number(v)) ? '缺' : `$${Math.round(Number(v) * 100) / 100}`;
export const pct = (v) =>
  v === null || v === undefined || !Number.isFinite(Number(v)) ? '缺' : `${Math.round(Number(v) * 100) / 100}%`;
