// market/report.mjs — 市场体检报告 → Markdown。只整理取到的数：缺的写"缺"，不补 0，不下"能不能做"的结论。

// 2026-12-25 按职责拆成核心工具/视角渲染/类目渲染/入口，稳定出口留在本文件。
export * from './report-core.mjs';
export * from './report-views-a.mjs';
export * from './report-views-b.mjs';
export * from './report-category.mjs';
export * from './report-entry.mjs';
