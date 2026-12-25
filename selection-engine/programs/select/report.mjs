// report.mjs — 选品报告的 Markdown 渲染与报告精简（纯函数）。
// 从 analyzers/hidden-profit-screen.mjs 拆出；文案里不再写死"ASIN / FBA / 隐赚榜"，改读 report.meta.labels。
// 2026-11-30 接生命周期层：报告头写数据有效期，新增"本轮结论 / 分层清单 / 本周动作"。
// 这些字段由别的程序写进候选行（layer / action / exitRules / capital / validUntil / stage），
// 本文件只渲染：缺项一律"待核"，不补 0、不按惯例天数回填、不在这里重算阈值。
export {cell, CAP_LABELS, missingCaps, exitRulesLine, localeLine} from './report-common.mjs';
export {briefProduct, briefMarket, briefVerify, toCandidate} from './report-brief.mjs';
// 回答契约（2026-12-02）：问什么 / 给什么 / 哪些没跑 / 满足没——摆在最上面，不许埋进正文
export {renderAnswer} from './report-intro.mjs';
export {renderMd} from './report-render.mjs';
