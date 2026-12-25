// qualification.mjs — 蓝海候选的单一资格出口。
//
// 最终合格不再由 verify 返回的字符串、队列状态或某个计数决定，只由这里的证据规则算出。
// 入口另有准入凭证：过完当时的入口硬门、准备花第一笔单品钱之前发一次；没有凭证的候选不能进入付费核查，
// 也不能凭“passed”字符串进最终名单。凭证只在当前进程内有效（WeakSet）：普通字段拷贝或 JSON 不会带走它，
// 但同进程里能 import 到 grantEntryGate 的代码仍可发——它是流程不变量，不是安全隔离边界。
import {GRADE_LETTERS, gradeCandidate} from './grade.mjs';

const entryGrants = new WeakSet();

export const QUALIFICATION_EVIDENCE_INCOMPLETE = 'QUALIFICATION_EVIDENCE_INCOMPLETE';

/** 过完当时已能判的入口硬门、即将开始单品付费核查时调用。只能在主流程这一处调用。 */
export function grantEntryGate(candidate) {
  if (!candidate || typeof candidate !== 'object') throw new Error('发入口凭证需要候选对象');
  entryGrants.add(candidate);
  return candidate;
}

export function hasEntryGate(candidate) {
  return Boolean(candidate && typeof candidate === 'object' && entryGrants.has(candidate));
}

/**
 * 把刚过入口门的榜上行换成真正进入后续流程的 pick 对象时，显式把凭证交过去。
 * WeakSet 认对象身份，不会因为 {...row} 自动跟着拷贝；必须先验证源对象有凭证再发。
 */
export function transferEntryGate(source, target) {
  if (!hasEntryGate(source)) {
    const err = new Error(`入口准入凭证不变量破坏：${String(source?.asin ?? '未知')} 没有凭证，不能移交`);
    err.code = 'ENTRY_GATE_MISSING';
    throw err;
  }
  if (!target || typeof target !== 'object') throw new Error('入口凭证只能移交给候选对象');
  entryGrants.add(target);
  return target;
}

/**
 * 唯一最终资格判定。只读已落地的证据字段，不读传入的 status 或队列标签。
 * @returns {{qualified:boolean, reasons:string[]}}
 */
export function qualificationOf(candidate) {
  if (!candidate || typeof candidate !== 'object') return {qualified: false, reasons: ['候选不是对象']};
  const reasons = [];
  if (!hasEntryGate(candidate)) reasons.push('没有入口准入凭证：未证明过便宜硬门');
  // 2026-12-21 用户定调：缺证据不是淘汰理由，也不是人工待办，而是带证据缺口进入 A/B/C/D 级候选。
  // 新流程由 verify 落 grade；grade 必须与当前证据重算一致，不能只手写一个 A。
  if (candidate.grade && typeof candidate.grade === 'object' && GRADE_LETTERS.includes(candidate.grade.letter)) {
    reasons.push(...hardRejectionReasons(candidate));
    const recomputed = gradeCandidate(candidate);
    const recorded = candidate.grade;
    const recordedCodes = (Array.isArray(recorded.gaps) ? recorded.gaps : []).map((g) => String(g?.code ?? '')).sort();
    const actualCodes = recomputed.gaps.map((g) => g.code).sort();
    if (
      recorded.letter !== recomputed.letter ||
      Number(recorded.gapCount) !== recomputed.gapCount ||
      recordedCodes.join('|') !== actualCodes.join('|')
    ) {
      reasons.push(`候选等级与当前证据不一致：记录 ${recorded.letter} 级，重算 ${recomputed.letter} 级`);
    }
    return {qualified: reasons.length === 0, reasons, grade: recomputed.letter};
  }
  if (candidate.commercialStatus !== 'pass') reasons.push('商业线没有 pass');
  if (candidate.economicsStatus !== 'passed') reasons.push('经营账没有 passed');
  if (candidate.account?.level !== 'ok') reasons.push('算账 level 不是 ok');
  if (candidate.patentStatus !== 'cleared' && candidate.patentStatus !== 'cleared_with_notes') {
    reasons.push('专利状态不是 cleared / cleared_with_notes');
  }
  if (candidate.workflowStatus !== 'ready') reasons.push('workflowStatus 不是 ready');
  const grade = candidate.grade?.letter ?? null;
  const adLevel = candidate.adBill?.level;
  const adEstimateValue = Number(candidate.adEstimate?.adCostPerOrderUsd);
  const estimatedAdOk =
    adLevel === 'unknown' &&
    candidate.adEstimate?.estimated === true &&
    Number.isFinite(adEstimateValue) &&
    adEstimateValue > 0 &&
    (grade === 'B' || grade === 'C' || grade === 'D') &&
    Number(candidate.account?.netAfterAd) > 0;
  if (adLevel !== 'ok' && adLevel !== 'watch' && !estimatedAdOk) {
    reasons.push('广告账没有可接受的结论');
  }
  if (grade === 'A' && adLevel !== 'ok') {
    reasons.push('A级必须广告账为 ok（完整核算），不能是估算/注意');
  }
  if (candidate.commercialBudget?.status !== 'passed') reasons.push('商业预算没有 passed');
  return {qualified: reasons.length === 0, reasons, grade};
}

/** 只认已经核实会亏钱/无法作为采购报价/已确认在权的硬失败；缺证据不在里面。 */
export function hardRejectionReasons(candidate) {
  if (!candidate || typeof candidate !== 'object') return ['候选不是对象'];
  const reasons = [];
  const account = candidate.account ?? {};
  const hardQuoteCodes = new Set([
    'QUOTE_MISSING',
    'QUOTE_PLACEHOLDER',
    'QUOTE_IMPLAUSIBLE',
    'QUOTE_MISMATCH',
    'QUOTE_GRADE_C',
    'QUOTE_GRADE_D',
  ]);
  const failureCodes = (Array.isArray(account.failureCodes) ? account.failureCodes : []).map(String);
  const codes = [...failureCodes, ...(Array.isArray(account.missingCodes) ? account.missingCodes : [])].map(String);
  if (candidate.economicsStatus === 'rejected' || account.level === 'bad') {
    reasons.push('经营账已判失败');
  }
  if (codes.some((code) => hardQuoteCodes.has(code))) reasons.push('1688 没有可用报价或报价明显不可信');
  if (failureCodes.some((code) => code.startsWith('MARGIN_') || code === 'NET_AFTER_AD_NONPOSITIVE')) {
    reasons.push('毛利或扣广告后利润已核实不达标');
  }
  const grossMargin = account.grossMarginPct;
  if (
    grossMargin !== null &&
    grossMargin !== undefined &&
    grossMargin !== '' &&
    Number.isFinite(Number(grossMargin)) &&
    Number(grossMargin) <= 0
  ) {
    reasons.push('毛利率已核实不为正');
  }
  if (account.netAfterAd !== null && account.netAfterAd !== undefined && Number(account.netAfterAd) <= 0) {
    reasons.push('扣广告后每单利润已核实不为正');
  }
  if (candidate.adBill?.level === 'bad') reasons.push('广告账已判失败');
  if (candidate.commercialBudget?.status === 'rejected') reasons.push('商业预算已核实超支');
  if (candidate.patentStatus === 'paused' || candidate.patentConfirmedBlocking === true) {
    reasons.push('已确认强相关在权专利风险');
  }
  return [...new Set(reasons)];
}

/** 最终名单和排序入口的硬断言。失败就抛错，不静默放行。 */
export function assertQualifiedCandidate(candidate) {
  const q = qualificationOf(candidate);
  if (!q.qualified) {
    const err = new Error(`候选资格证据不完整（${String(candidate?.asin ?? '未知')}）：${q.reasons.join('；')}`);
    err.code = QUALIFICATION_EVIDENCE_INCOMPLETE;
    err.reasons = q.reasons;
    throw err;
  }
  return candidate;
}

/**
 * 排序前后必须是同一批对象，只许改先后。用对象身份比对，不能靠 ASIN 字符串或数量——
 * 同 ASIN 重复、另一个对象顶替、少一个人、多一个人都要拒绝。
 */
export function assertOnlyReordered(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after)) throw new Error('排序前后候选集合不一致：不是数组');
  if (before.length !== after.length) {
    throw new Error(`排序前后候选集合不一致：原来 ${before.length} 个，排完 ${after.length} 个`);
  }
  const remaining = new Set(before);
  for (const c of after) {
    if (!remaining.delete(c)) {
      throw new Error(`排序前后候选集合不一致：出现重复或额外候选 ${String(c?.asin ?? c)}`);
    }
  }
  if (remaining.size) throw new Error(`排序前后候选集合不一致：少了 ${remaining.size} 个候选`);
  return after;
}
