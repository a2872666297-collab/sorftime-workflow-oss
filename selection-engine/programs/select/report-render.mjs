// report-render.mjs — 报告 Markdown 渲染编排
import {isMissing, round} from './rules.mjs';
import {renderReportHead} from './report-render-head.mjs';
import {renderReportLifecycle} from './report-lifecycle.mjs';
import {renderReportTrial} from './report-trial.mjs';
import {renderReportEvidence} from './report-evidence.mjs';
import {renderReportAppendix} from './report-appendix.mjs';
import {renderReportFinal} from './report-final.mjs';

/** 报告 → Markdown。平台相关的词（ASIN/FBA/隐赚榜…）全部从 report.meta 里读，不写死 */
export function renderMd(report) {
  const m = report.meta;
  const L = [];
  const push = (...xs) => L.push(...xs);

  const labels = m.labels ?? {id: '编号', fulfillment: '履约费', currency: '$'};
  const usd = (v) => (isMissing(v) ? '缺' : `${labels.currency}${round(v, 2)}`);
  const ctx = {report, m, L, push, labels, usd};
  renderReportHead(ctx);
  renderReportLifecycle(ctx);
  renderReportTrial(ctx);
  renderReportEvidence(ctx);
  renderReportAppendix(ctx);
  renderReportFinal(ctx);
  return L.join('\n');
}
