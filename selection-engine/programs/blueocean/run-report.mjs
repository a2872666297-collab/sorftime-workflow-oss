// run-report.mjs — 蓝海运行报告 Markdown 组装器（2026-12-18 从 blueocean.mjs 内联段拆出，行为不变）
// 为什么不让 blueocean.mjs 自己拼：渲染散在主流程里会让程序难读。这里逐字搬移原内联渲染，不改成 markdown.mjs 的回写渲染器——两者措辞/栏目不同，换掉会改变新跑一轮 blueocean.md 的口径。只做纯渲染：不读写文件、不改候选、不花积分；main 负责把 lines 落盘。
// 分节写法拆到 run-report-intro.mjs / run-report-sections.mjs（2026-12-25），顺序与逐字输出不变。
import {reportHeaderLines, reportRuleProfileLines} from './run-report-intro.mjs';
import {
  reportComplianceGateLines,
  reportDetailFooterLines,
  reportGateLines,
  reportQueueDropLines,
  reportStatusLines,
} from './run-report-sections.mjs';

/** @param {object} ctx @returns {string[]} */
export function buildRunReportLines(ctx) {
  return [
    ...reportHeaderLines(ctx),
    ...reportRuleProfileLines(ctx),
    ...reportGateLines(ctx),
    ...reportComplianceGateLines(ctx),
    ...reportQueueDropLines(ctx),
    ...reportStatusLines(ctx),
    ...reportDetailFooterLines(ctx),
  ];
}
