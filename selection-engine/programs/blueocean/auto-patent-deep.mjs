// auto-patent-deep.mjs — 自动按需专利深审：纯判定、目标识别与四选一映射（2026-12-24 用户定调）
//
// 方法口径来自 skills/amazon-ip-review：在权/审中（法律状态桶 blocking）发明/实用新型不能只凭标题判"弱相关"就放行，
// 要读全部独立权利要求做技术特征对照；结果按 skill 0.6 映射成四选一卖家操作结论（程序判，模型不直接拍板）。
// 本文件只做纯计算；异步取 PDF/补详情/调本地模型在 auto-patent-deep-run.mjs，渲染落盘在 auto-patent-deep-render.mjs。
import {effectiveUtilityVerdict} from './utility-claim-review.mjs';
import {VISION_MIN_CONFIDENCE} from './vision-apply.mjs';
import {gradeCandidate} from './grade.mjs';

/** 每轮最多自动触发多少个候选的新权利要求深审（自定线，可用 --auto-patent-deep-max 改；0 = 不自动新查）。 */
export const AUTO_PATENT_DEEP_DEFAULT_MAX = 8;
/** 单个候选一次最多自动深审几件未闭合发明/实用新型（自定线，防单候选权利要求过多撑爆上下文）。 */
export const AUTO_PATENT_DEEP_MAX_TARGETS_PER_ASIN = 5;
/** 四选一结论固定声明：不是法律意见，也不替代执业律师。 */
export const PATENT_DEEP_DISCLAIMER =
  '卖家操作初筛结论，不是法律意见/不侵权保证；不构成律师—客户关系，高风险或争议事项须交执业专利律师。';

export const numOr = (v, dflt) => {
  if (typeof v === 'function') v = v();
  const n = Number(v);
  return v !== null && v !== undefined && v !== '' && Number.isFinite(n) ? n : dflt;
};

/** --auto-patent-deep 取值归一：auto/on/1/true → true；off/0/false → false；未识别 → null。 */
export function normalizeAutoPatentDeepMode(value = 'auto') {
  if (typeof value === 'boolean') return value;
  const s = String(value ?? '')
    .trim()
    .toLowerCase();
  if (['auto', 'on', '1', 'true'].includes(s)) return true;
  if (['off', '0', 'false'].includes(s)) return false;
  return null;
}

const hitNo = (x) => String(x?.no ?? x?.publicationNo ?? '').trim();
const isUtilityNo = (no, patentType = null) => {
  if (patentType) return patentType !== 'design';
  return !/^USD\d+S$/i.test(String(no ?? ''));
};

/** 置信度规则与 grade.mjs validVisionConfidence 完全一致（阈值常量复用 vision-apply）。 */
function validVisionConf(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v >= VISION_MIN_CONFIDENCE;
  if (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim())) return Number(v) >= VISION_MIN_CONFIDENCE;
  return false;
}

/** 生效 verdict：人工/覆盖文件优先，其次深审固化的 resolvedVerdict（落盘后离线重算同源），最后原始 autoReview。 */
export function resolvedVerdictOf(r, utilityReview = null) {
  if (!r) return null;
  if (utilityReview && utilityReview[r.no] !== undefined) return effectiveUtilityVerdict(utilityReview[r.no]);
  if (r.resolvedVerdict !== undefined) return r.resolvedVerdict;
  return effectiveUtilityVerdict(r.autoReview);
}

/** 是否已审完全部独立权利要求且未截断（只看过权利要求 1 的 claim_1 行一律不算全闭合）。 */
export function fullIndependentReviewed(r) {
  return Boolean(
    r &&
    r.claimsAnalyzed === true &&
    r.claimsMode === 'all_independent' &&
    r.claimsTruncated !== true &&
    Number(r.independentCount) > 0 &&
    Number(r.claimsReviewed) >= Number(r.independentCount) &&
    r.claimText,
  );
}

/** 一行权利要求是否已“排除性闭合”（全部独立项已审且确认无对应技术特征）；weak/低置信均算疑点未排除。 */
export function closedClaimRow(r, utilityReview = null) {
  return fullIndependentReviewed(r) && resolvedVerdictOf(r, utilityReview) === 'no_corresponding_features';
}

/** 弱相关在权（blocking）完整公告号集合：优先源数据未截断的 weakBlockingNos，旧快照退回 weakSamples 中 blocking 项。 */
export function weakBlockingNoSet(p) {
  const arr = p?.patentRisk?.weakBlockingNos;
  if (Array.isArray(arr)) return new Set(arr.map(String).filter(Boolean));
  // 旧快照无 weakBlockingNos：用 lookedUp 在权非外观里非「同品/强相关」的件，并上展示样本里的 blocking 项（不只看截断前 5 条）。
  const s = new Set(
    (Array.isArray(p?.patentWeakSamples) ? p.patentWeakSamples : [])
      .filter((w) => w?.status === 'blocking' && w?.no)
      .map((w) => String(w.no)),
  );
  for (const x of Array.isArray(p?.patentRisk?.lookedUp) ? p.patentRisk.lookedUp : []) {
    const no = hitNo(x);
    if (no && x?.status === 'blocking' && isUtilityNo(no, x?.patentType ?? null) && x?.aiVerdict !== 'same') s.add(no);
  }
  return s;
}

/** 找出还需要做权利要求全文对照的在权/审中（blocking）发明/实用新型（已全独立项有效闭合的跳过）。 */
export function unresolvedUtilityTargets(p, utilityReview = null) {
  const looked = Array.isArray(p?.patentRisk?.lookedUp) ? p.patentRisk.lookedUp : [];
  const closedNos = new Set(
    (Array.isArray(p?.patentUtilityClaims) ? p.patentUtilityClaims : [])
      .filter((r) => closedClaimRow(r, utilityReview))
      .map((r) => String(r.no)),
  );
  const seen = new Set();
  const out = [];
  for (const x of looked) {
    const no = hitNo(x);
    if (!no || seen.has(no) || closedNos.has(no)) continue;
    if (x?.status !== 'blocking' || !isUtilityNo(no, x?.patentType ?? null)) continue;
    seen.add(no);
    out.push({
      no,
      title: String(x.title ?? '').slice(0, 120),
      pdfUrl: x.pdfUrl ?? x.pdf_url ?? null,
      patentType: x.patentType ?? 'utility',
      status: x.status,
    });
  }
  return out;
}

/** 兜底预算检查（调用方优先用 runtime.canSpend('patent', ...) 与外观预留同源）。 */
export function canAffordExact(state = {}, {credits = 0, calls = 0} = {}, reserve = {credits: 1200, calls: 6}) {
  const used = numOr(state.credits, 0);
  const budget = numOr(state.budget, Infinity);
  if (Number.isFinite(budget) && used + credits + reserve.credits > budget) {
    return {
      ok: false,
      reason: `积分预算不够（需给后续外观核查预留 ${reserve.credits}）：已用约 ${Math.round(used)}，本次补详情还要 ${credits}，预算 ${budget}`,
    };
  }
  const left = state.callsLeft === undefined ? null : numOr(state.callsLeft, null);
  if (left !== null && Number.isFinite(left) && left < calls + reserve.calls) {
    return {
      ok: false,
      reason: `调用上限不够（含后续外观预留 ${reserve.calls} 次）：剩 ${left} 次，本次含缓冲 ${calls} 次`,
    };
  }
  return {ok: true};
}

/** 外观复核汇总（与 grade.mjs 置信度口径同源）：逐件核对在权公告号是否为有效 C，不把缺图/未查当 0 在权。 */
export function designReviewSummaryOf(p = {}) {
  const image = p?.patentImage ?? null;
  const hasImage = Boolean(image && typeof image === 'object');
  const hasBlockingField =
    hasImage && image.blocking !== null && image.blocking !== undefined && Number.isFinite(Number(image.blocking));
  const blockingCount = hasBlockingField ? Number(image.blocking) : null;
  const list =
    hasImage && Array.isArray(image.allBlocking) && image.allBlocking.length
      ? image.allBlocking
      : hasImage && Array.isArray(image.blockingHits)
        ? image.blockingHits
        : [];
  const blockingNos = [...new Set(list.map((h) => hitNo(h)).filter(Boolean))];
  const reviewRows = hasImage && Array.isArray(image.visionReview) ? image.visionReview : [];
  const verdictByNo = new Map();
  for (const r of reviewRows) {
    const no = String(r?.no ?? '').trim();
    const v = String(r?.verdict ?? '').toUpperCase();
    if (no && ['A', 'B', 'C'].includes(v) && validVisionConf(r?.confidence)) verdictByNo.set(no, v);
  }
  const levels = [
    ...verdictByNo.values(),
    ...(Array.isArray(p?.patentDesignLevels) ? p.patentDesignLevels.map((v) => String(v ?? '').toUpperCase()) : []),
  ].filter((v) => ['A', 'B', 'C'].includes(v));

  let allCConfirmed = false;
  if (hasBlockingField && blockingCount === 0) {
    allCConfirmed = true;
  } else if (hasBlockingField && blockingCount > 0) {
    if (blockingNos.length) {
      allCConfirmed = blockingNos.length >= blockingCount && blockingNos.every((no) => verdictByNo.get(no) === 'C');
    } else {
      const cNos = [...verdictByNo.entries()].filter(([, v]) => v === 'C').length;
      allCConfirmed = cNos >= blockingCount && [...verdictByNo.values()].every((v) => v === 'C');
    }
  }
  return {
    hasBlockingField,
    blockingCount,
    allCConfirmed,
    levels,
    hasA: levels.includes('A'),
    hasB: levels.includes('B'),
  };
}

const rowInScope = (r, lookedArr) => {
  if (!lookedArr.length) return true;
  return lookedArr.some((x) => hitNo(x) === String(r?.no ?? '') && x?.status === 'blocking');
};

/** 按 skills/amazon-ip-review 0.6 的四选一优先级出操作结论（纯函数）：未查/缺数据绝不写"可推进"。 */
export function patentDeepConclusionOf(p = {}, {utilityReview = null} = {}) {
  const design = designReviewSummaryOf(p);
  const claimRows = Array.isArray(p.patentUtilityClaims) ? p.patentUtilityClaims : [];
  const lookedArr = Array.isArray(p?.patentRisk?.lookedUp) ? p.patentRisk.lookedUp : [];
  const inScopeRows = claimRows.filter((r) => rowInScope(r, lookedArr));

  // 优先级 1：在权发明全覆盖（全部独立项已审且未截断）/ 已确认专利阻断 → 放弃（避开）
  const strongRows = inScopeRows.filter(
    (r) => resolvedVerdictOf(r, utilityReview) === 'strong' && fullIndependentReviewed(r),
  );
  if (p.patentConfirmedBlocking === true || p.patentStatus === 'paused' || strongRows.length) {
    const nos = [...new Set(strongRows.map((r) => String(r.no)))];
    const matched = strongRows.flatMap((r) => r.autoReview?.matchingFeatures ?? []).slice(0, 5);
    return {
      code: 'abandon',
      label: '放弃（避开）',
      rule: 1,
      riskLevel: '高',
      reason: nos.length
        ? `在权专利 ${nos.join('、')} 的独立权利要求特征与商品结构对应${matched.length ? `（对应特征：${matched.join('；')}）` : ''}，不建议上架`
        : '已有确认的在权专利阻断（强相关在权专利或权利要求全覆盖结论），不建议上架',
      flipAction: '不要上架/开模；如认为对照有误，拿权利要求原文与实物拆解照片请执业专利律师复核。',
    };
  }

  // 优先级 2：在权专利部分对应（weak 且列出对应特征）或外观 A → 改款后再审
  const partialRows = inScopeRows.filter(
    (r) =>
      r.claimsTruncated !== true &&
      resolvedVerdictOf(r, utilityReview) === 'weak' &&
      (r.autoReview?.matchingFeatures ?? []).length > 0,
  );
  if (design.hasA || partialRows.length) {
    const parts = [];
    if (design.hasA) parts.push('外观专利看图判为 A（整体外观高度相似）');
    if (partialRows.length)
      parts.push(
        `在权专利 ${partialRows.map((r) => r.no).join('、')} 与商品有部分特征对应（${partialRows
          .flatMap((r) => r.autoReview?.matchingFeatures ?? [])
          .slice(0, 4)
          .join('；')}）`,
      );
    return {
      code: 'redesign',
      label: '改款后再审',
      rule: 2,
      riskLevel: '中高',
      reason: parts.join('；'),
      flipAction: design.hasA
        ? '改掉外观要部（整体轮廓/比例/关键设计部位）后重新做图搜与看图复核；若同时涉发明特征，一并改掉对应结构。'
        : '改掉或移除上述对应的技术特征（或换成不含该结构的实现方式），拿改后结构重新做权利要求对照。',
    };
  }

  // 优先级 3：关键证据缺口未闭合 → 暂缓待补证（同类只写一句；未查绝不写成 0 在权）
  const gaps = [];
  const coveredCodes = new Set();
  const weakPending = Number(p.patentWeakPending) || 0;
  const strongPending = Number(p.patentStrongPending) || 0;
  const closedPatentStatuses = new Set(['cleared', 'cleared_with_notes', 'graded']);

  const kwUnverified =
    (!p.patentRisk && !closedPatentStatuses.has(p.patentStatus)) ||
    p.patentStatus === 'manual' ||
    p.patentStatus === 'unchecked' ||
    p.patentKeywordLevel === 'unknown';
  if (kwUnverified) {
    gaps.push(
      !p.patentRisk && !closedPatentStatuses.has(p.patentStatus)
        ? `关键词专利未检索或未给出可用结果（当前状态 ${p.patentStatus ?? '未记录'}，未查不等于无风险）`
        : `关键词专利检索/复核未给出闭合结论（状态 ${p.patentStatus ?? '—'}）`,
    );
    coveredCodes.add('PATENT_REVIEW_REQUIRED').add('PATENT_UNRESOLVED');
  }
  const remainingWeakBlocking = Math.max(0, (Number(p.patentWeakHits) || 0) - weakPending);
  if (remainingWeakBlocking > 0) {
    gaps.push(`有 ${remainingWeakBlocking} 条弱相关专利经核实为在权/审中且尚未被权利要求对照排除`);
    coveredCodes.add('PATENT_WEAK');
  }
  if (strongPending + weakPending > 0) {
    gaps.push(`另有 ${strongPending + weakPending} 条相关专利法律状态未核完（未确认在权，不能按 0 算）`);
    coveredCodes.add('PATENT_WEAK');
  }
  const stillUnresolved = unresolvedUtilityTargets(p, utilityReview);
  const weakSet = weakBlockingNoSet(p);
  if (
    stillUnresolved.some((t) => !weakSet.has(t.no)) ||
    (p.patentUtilityPending === true && remainingWeakBlocking === 0)
  ) {
    gaps.push('部分在权发明/实用新型权利要求未按全部独立项核完或自动对照结论不确定');
    coveredCodes.add('PATENT_UTILITY_REVIEW_REQUIRED');
  }
  if (!design.hasBlockingField) {
    gaps.push('外观图搜未查询或未给出在权命中数结论（不是已确认 0 在权）');
    coveredCodes.add('PATENT_IMAGE_PARTIAL').add('PATENT_IMAGE_NOT_CHECKED');
  } else if (!design.allCConfirmed) {
    gaps.push(
      `图搜在权外观 ${design.blockingCount} 件未全部确认为错配 C（有效分级：${[...new Set(design.levels)].join('/') || '未有效看图'}，含 B 级相近、低置信或未完成看图）`,
    );
    coveredCodes.add('PATENT_IMAGE_PARTIAL').add('PATENT_IMAGE_RISK').add('PATENT_UNRESOLVED');
  }

  // 直接用 gradeCandidate 按当前证据实时算缺口，绝不读可能过期的 p.grade 缓存（writeback 后同样准确）。
  const gradePatentGaps = (gradeCandidate(p)?.gaps ?? []).filter(
    (g) => String(g?.code ?? '').startsWith('PATENT_') && !coveredCodes.has(String(g.code)),
  );
  if (gradePatentGaps.length) {
    gaps.push(
      `等级还记有专利未闭合项：${gradePatentGaps
        .slice(0, 2)
        .map((g) => String(g.text ?? g.code))
        .join('；')}`,
    );
  }

  if (gaps.length) {
    return {
      code: 'hold',
      label: '暂缓待补证',
      rule: 3,
      riskLevel: '待补证',
      reason: gaps.join('；'),
      flipAction:
        '先补齐上述未核项：未查的专利/外观先按预算补查；外观未闭合件补看主图与全套附图（本地看图 0 积分；需补 patent_request 详情时约 150 积分/件，以实扣为准）；在权专利权利要求未核完的补全独立权利要求对照（本地模型对照 0 Sorftime 积分，缺详情补拉另计）。补齐后再落到其余三档。',
    };
  }

  // 优先级 4：本次范围内无阻断信号且证据闭合
  return {
    code: 'proceed',
    label: '可推进（未发现阻断信号）',
    rule: 4,
    riskLevel: '低（限本次检索范围）',
    reason: `本次检索与深审范围内：关键词专利已核查，无在权未排除的发明阻断；外观图搜在权 ${design.blockingCount} 件${
      design.blockingCount > 0 ? '，经逐件看图复核全部确认为错配（C）' : '（已核查为 0）'
    }。未发现阻断信号、不是法律保证/不侵权结论`,
    flipAction: '可进入打样/核价与自有品牌商标、版权人工核查；上架前如仍不放心或收到投诉，交执业专利律师出正式 FTO。',
  };
}

/** 给候选挂上精简的 patentDeepReview 摘要（全量权利要求/看图明细仍在原字段里，报告直接读同源）。 */
export function buildPatentDeepReview(p = {}, {autoEnabled = true, run = null, utilityReview = null} = {}) {
  const conclusion = patentDeepConclusionOf(p, {utilityReview});
  const weakPending = Number(p.patentWeakPending) || 0;
  const prev = p.patentDeepReview ?? {};
  const prevU = prev.utility ?? {};
  // run 非空 = 刚执行完本轮深审，采用 run 的执行记录；run 为空 = writeback/续跑纯重算，保留原执行记录不被抹成“未触发”。
  const isFreshRun = run !== null && run !== undefined;
  const triggeredUtility = isFreshRun ? Boolean(run.triggered) : Boolean(prev.triggeredUtility);
  return {
    autoEnabled: Boolean(autoEnabled),
    triggeredUtility,
    needed:
      triggeredUtility ||
      Boolean(p.patentImage && Number(p.patentImage.blocking) > 0) ||
      (Array.isArray(p.patentRisk?.lookedUp) &&
        p.patentRisk.lookedUp.some((x) => x?.status === 'blocking' && isUtilityNo(hitNo(x), x?.patentType ?? null))) ||
      conclusion.code !== 'proceed',
    utility: {
      targetNos: isFreshRun ? (run.targetNos ?? []) : (prevU.targetNos ?? []),
      clearedNos: isFreshRun ? (run.clearedNos ?? []) : (prevU.clearedNos ?? []),
      openNos: isFreshRun ? (run.openNos ?? []) : (prevU.openNos ?? []),
      initialWeakHits: isFreshRun
        ? (run.initialWeakHits ?? (Number(p.patentWeakHits) || 0))
        : (prevU.initialWeakHits ?? (Number(p.patentWeakHits) || 0)),
      remainingWeakHits: Number(p.patentWeakHits) || 0,
      remainingWeakBlocking: Math.max(0, (Number(p.patentWeakHits) || 0) - weakPending),
      detailCalls: isFreshRun ? (run.detailCalls ?? 0) : (prevU.detailCalls ?? 0),
      capped: isFreshRun ? Boolean(run.capped) : Boolean(prevU.capped),
      note:
        isFreshRun && run.note !== undefined
          ? run.note
          : (prevU.note ??
            (autoEnabled ? '本轮未触发新的权利要求深审' : '本轮已关闭自动专利深审（--auto-patent-deep=off）')),
    },
    conclusion,
    disclaimer: PATENT_DEEP_DISCLAIMER,
  };
}
