// patent-investigate.mjs — 专利调查的三维状态与调查计划（2026-12-11 第十五阶段 PR-B）
//
// 只做"证据/分析/流程"的纯函数，不调用接口；调用与预算由蓝海主流程编排。
// 原则：
//   1) 法律状态细分：granted_in_force / pending / expired / abandoned / unknown；
//   2) 外观与发明分流：外观看附图，发明看权利要求；
//   3) 没有真正视觉输入 → evidence partial、ai uncertain，绝不判 low；
//   4) 需要律师的 → legal_escalation，不混进 manual。
import {classifyLegalStatus} from '../../compliance/ip-check.mjs';

export const LEGAL_GROUPS = Object.freeze(['granted_in_force', 'pending', 'expired', 'abandoned', 'unknown']);
export const EVIDENCE_STATUSES = Object.freeze(['complete', 'partial', 'missing', 'conflict']);
export const AI_STATUSES = Object.freeze([
  'not_started',
  'screening',
  'low_risk',
  'uncertain',
  'high_risk',
  'legal_escalation',
]);
export const WORKFLOW_STATUSES = Object.freeze([
  'screening',
  'commercial_review',
  'ip_review',
  'ready',
  'ready_ip_open',
  'blocked',
  'insufficient_evidence',
  'legal_review',
]);

const ABANDON_WORDS = /abandon|withdraw|revok|ceased|lapse|失效|放弃|撤回/i;

/** 原始法律状态 → 细分五组（保留原始值，标准化只做决策依据） */
export function legalGroupOf(raw) {
  if (raw === null || raw === undefined || raw === '') return 'unknown';
  if (ABANDON_WORDS.test(String(raw))) return 'abandoned';
  const c = classifyLegalStatus(raw);
  if (c.normalized === 'active') return 'granted_in_force';
  if (c.normalized === 'pending' || c.normalized === 'pct-pending') return 'pending';
  if (c.normalized === 'expired' || c.normalized === 'pct-expired') return 'expired';
  return 'unknown';
}

/** 专利与商品的相关性（标题实词重合；只用于排序，不作为侵权结论） */
export function relevanceOf({productTitle, patentTitle, patentType = 'unknown'} = {}) {
  const toks = (s) =>
    new Set(
      String(s ?? '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4),
    );
  const a = toks(productTitle);
  const b = toks(patentTitle);
  const matched = [...a].filter((x) => b.has(x));
  return {score: matched.length, matched, patentType};
}

/**
 * 视觉比对结果 → 外观 A/B/C（只用于分型，不是法律结论）：
 *   similarity ≥ 75 且 confidence ≥ 0.6 → A
 *   similarity ≥ 55 → B
 *   其余 → C
 * 阈值是自定线；没有视觉结果时不调用（调用方保持 uncertain）。
 */
export function designLevelFromVision({similarity = null, confidence = 0} = {}) {
  if (similarity === null || similarity === undefined) return null;
  const s = Number(similarity);
  if (!Number.isFinite(s)) return null;
  if (s >= 75 && Number(confidence) >= 0.6) return 'A';
  if (s >= 55) return 'B';
  return 'C';
}

/**
 * 证据完整性。
 * @param {{keyword?:{attempted:boolean,available:boolean}, image?:{attempted:boolean,available:boolean,visionAvailable?:boolean},
 *          patents?:Array<{type:string,statusRaw:any,figures?:string[],claimsText?:string|null}>}} input
 */
export function evidenceStatusOf({keyword = {}, image = {}, patents = []} = {}) {
  if (!keyword.attempted) return 'missing';
  if (!keyword.available) return 'missing';
  if (!image.attempted || !image.available) return 'partial';
  const blocking = (patents ?? []).filter((p) => ['granted_in_force', 'pending'].includes(legalGroupOf(p?.statusRaw)));
  const design = blocking.filter((p) => p?.type === 'design');
  const utility = blocking.filter((p) => p?.type !== 'design');
  if (design.length && !image.visionAvailable) return 'partial';
  if (design.some((p) => !Array.isArray(p.figures) || !p.figures.length)) return 'partial';
  if (utility.some((p) => !p.claimsText)) return 'partial';
  return 'complete';
}

/**
 * AI 分析状态。
 * design: [{level:'A'|'B'|'C'|null, similarity?:number}]
 * utility: [{claimsAnalyzed:boolean, featureOverlap?:number, legalIssue?:boolean}]
 */
export function aiReviewStatusOf({design = [], utility = [], visionAvailable = false, independentReview = false} = {}) {
  if (!design.length && !utility.length) return 'low_risk';
  if (design.some((d) => d?.level === 'A')) return 'high_risk';
  if (utility.some((u) => u?.legalIssue)) return 'legal_escalation';
  if (design.length && !visionAvailable && !independentReview) return 'uncertain';
  if (design.some((d) => d?.level === 'B' || !d?.level)) return 'uncertain';
  // 2026-12-11：外观全部 C（错配）也不直接给 low——"C 只排除对应命中，
  // 不能直接给整个商品发放 cleared"（第十阶段定调）；等独立复核确认后才降级。
  if (design.length) return independentReview ? 'low_risk' : 'uncertain';
  if (utility.some((u) => !u?.claimsAnalyzed)) return 'uncertain';
  if (utility.some((u) => Number(u?.featureOverlap) > 0)) return 'uncertain';
  return 'low_risk';
}

/** 三维 → 流程状态（矩阵见架构文档） */
export function workflowStatusOf({commercial = 'unknown', evidence = 'missing', ai = 'not_started'} = {}) {
  if (commercial === 'fail') return 'blocked';
  if (ai === 'high_risk') return 'blocked';
  if (ai === 'legal_escalation') return 'legal_review';
  if (evidence === 'missing') return 'insufficient_evidence';
  if (evidence === 'partial' || evidence === 'conflict') return 'ip_review';
  if (commercial !== 'pass') return 'commercial_review';
  if (ai === 'low_risk') return 'ready';
  return 'ready_ip_open';
}

/**
 * 调查计划（按成本从低到高；商业不合格直接停，不花专利钱）。
 * @returns {{steps:Array<{step:string, cost:number, optional?:boolean}>, cap:number}}
 */
export function investigationPlan({commercial = 'unknown', budget = 1800} = {}) {
  if (commercial === 'fail') return {steps: [{step: 'stop', cost: 0}], cap: budget};
  const steps = [
    {step: 'keyword_search', cost: 60},
    {step: 'relevance_rank', cost: 0},
    {step: 'legal_status_lookup', cost: 300, optional: true},
    {step: 'image_search', cost: 450, optional: true},
    {step: 'image_status_lookup', cost: 300, optional: true},
    {step: 'detail_fetch', cost: 300, optional: true},
    {step: 'claims_parse', cost: 0, optional: true},
    {step: 'vision_compare', cost: 0, optional: true},
    {step: 'adversarial_review', cost: 0, optional: true},
  ];
  return {steps, cap: budget};
}
