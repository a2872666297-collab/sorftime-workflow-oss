// design-decision.mjs — 外观专利"高风险命中"的判定（2026-12-13 从 blueocean.mjs 搬出来）
//
// 为什么单独拆：这段原来是 imagePatentScreen 里的一整块 if/else + 状态赋值，
// 改一条判定要动主流程。搬成纯函数后，输入是证据、输出是状态和理由，能单独测。
// 行为必须和搬家前完全一致：paused / pass / manual 三种出口和理由文案都不变。
import {patentStateOf} from './screening.mjs';
import {aiReviewStatusOf, workflowStatusOf} from './patent-investigate.mjs';

/**
 * @param {object} input
 * @param {Array} input.blocking 在权命中（含 publicationNo）
 * @param {object|null} input.review 公告号 → A/B/C（人工/复盘文件）
 * @param {Set|null} input.confirmed 已确认的公告号
 * @param {string[]} input.visionLevels 真视觉给出的分级
 * @param {string} input.baseEvidence evidenceStatusOf 的原始结论
 * @param {boolean} input.visionOk 是否有可用视觉
 * @param {boolean} input.utilityPending 是否有发明专利待处理
 * @param {string} input.commercialStatus 商业线状态（pass / unknown / ...）
 * @param {number} input.strongPending 强相关未核数
 * @param {number} input.weakHits 弱相关数
 * @param {boolean} input.noKeywordHits 关键词 0 命中
 * @param {string} input.imageLevel 固定 'high'
 * @param {string|null} input.riskReason 图搜给出的理由（paused 时沿用）
 * @returns {{levels:string[]|null, independentReview:boolean, evidenceFinal:string, aiHigh:string, workflow:string, patentState:string, status:'paused'|'pass'|'manual', reason:string|null}}
 */
export function judgeHighRiskDesign({
  blocking = [],
  review = null,
  confirmed = null,
  visionLevels = [],
  baseEvidence = 'partial',
  visionOk = false,
  utilityPending = false,
  commercialStatus = 'unknown',
  strongPending = 0,
  weakHits = 0,
  noKeywordHits = false,
  imageLevel = 'high',
  riskReason = null,
} = {}) {
  const reviewed = review
    ? blocking.map((h) => review[h.publicationNo]).filter((x) => x === 'A' || x === 'B' || x === 'C')
    : [];
  const levels = visionLevels.length ? visionLevels : reviewed.length ? reviewed : null;
  // 独立复核：全部 C 且每件都被 confirmed 文件确认过，才允许降级
  const independentReview =
    Boolean(levels?.length) &&
    levels.every((l) => l === 'C') &&
    blocking.every((h) => Boolean(confirmed?.has?.(h.publicationNo)));
  // 独立复核确认的 C 本身就是完整视觉证据：不再沿用"没视觉模型"的 partial
  const evidenceFinal = independentReview ? 'complete' : baseEvidence;
  const aiHigh = independentReview
    ? 'low_risk'
    : aiReviewStatusOf({
        design: (levels ?? []).map((level) => ({level})),
        utility: utilityPending ? [{claimsAnalyzed: false}] : [],
        visionAvailable: visionOk,
        independentReview,
      });
  const workflow = workflowStatusOf({commercial: commercialStatus ?? 'unknown', evidence: evidenceFinal, ai: aiHigh});
  const patentState = patentStateOf({
    strongPending: strongPending ?? 0,
    weakHits: weakHits ?? 0,
    noKeywordHits: Boolean(noKeywordHits),
    imageLevel,
    designLevels: levels,
  });

  if (patentState === 'paused') {
    return {
      levels,
      independentReview,
      evidenceFinal,
      aiHigh,
      workflow,
      patentState,
      status: 'paused',
      reason: riskReason ?? '图搜在权，判定为高风险',
    };
  }
  if (aiHigh === 'low_risk' && evidenceFinal === 'complete' && commercialStatus === 'pass') {
    return {levels, independentReview, evidenceFinal, aiHigh, workflow, patentState, status: 'pass', reason: null};
  }
  return {
    levels,
    independentReview,
    evidenceFinal,
    aiHigh,
    workflow,
    patentState,
    status: 'manual',
    reason: levels
      ? `图搜在权，复核为 ${levels.join('/')}${independentReview ? '（已独立复核）' : '（存疑/错配）'}；这是外观风险结论，不直接淘汰`
      : '图搜在权命中，但还没做内部看图复核（不是接口返回的分级）；按证据缺口继续，不直接暂停',
  };
}
