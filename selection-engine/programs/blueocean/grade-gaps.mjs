// grade-gaps.mjs — 把某阶段的软缺口写进候选等级；缺证据继续流程，不再转人工。
import {canonicalStage, stageOfGapCode} from './stage-review.mjs';

const FALLBACK_CODE = {account: 'ACCOUNT_EVIDENCE_PENDING', ads: 'AD_EVIDENCE_PENDING'};
const SHORT_TEXT = {
  NET_AFTER_AD_UNKNOWN: '扣广告后利润算不出',
  STOCK_UNCONFIRMED: '1688 库存未确认（缺证据，不等于没货）',
  FIRST_ORDER_CASH_UNKNOWN: '首单到岸成本或商业预算暂时算不出',
  AD_TEST_BUDGET_UNKNOWN: '测试广告预算没给，商业预算暂时核不了',
  PATENT_REVIEW_REQUIRED: '关键词专利证据未闭合',
  PATENT_UTILITY_REVIEW_REQUIRED: '强相关在权的发明/实用新型自动复核未给出确定结论，按证据缺口继续',
  PATENT_IMAGE_PARTIAL: '外观在权命中还没全部完成看图复核',
  PATENT_IMAGE_RISK: '外观看图复核有风险等级',
  ACCOUNT_NOT_RUN: '这一轮没开算账',
  AD_AUDIT_DISABLED: '完整广告账没查',
  AD_VALIDATION_PENDING: '广告验证不完整',
};

export function addSoftGap(candidate, result) {
  const rawStage = String(result?.stage ?? 'unknown');
  const stage = rawStage === 'patent' ? 'image' : rawStage;
  const fallbackCode =
    FALLBACK_CODE[stage] ??
    (rawStage === 'keyword' || rawStage === 'patent' ? 'PATENT_REVIEW_REQUIRED' : 'REVIEW_REQUIRED');
  const codes =
    Array.isArray(result?.reasonCodes) && result.reasonCodes.length
      ? [...new Set(result.reasonCodes.map(String))]
      : [fallbackCode];
  for (const code of codes) {
    if (
      candidate.gradingGaps.some(
        (g) => g.code === code && (canonicalStage(g.stage) ?? stageOfGapCode(g.code)) === stage,
      )
    )
      continue;
    const text =
      codes.length === 1
        ? String(result?.reason ?? SHORT_TEXT[code] ?? code)
        : (SHORT_TEXT[code] ?? String(result?.reason ?? code));
    candidate.gradingGaps.push({code, text, stage});
  }
}
