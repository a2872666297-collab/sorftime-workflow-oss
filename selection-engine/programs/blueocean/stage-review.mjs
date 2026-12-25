// stage-review.mjs — 每关只报“查到 / 还缺 / 硬伤”，不按环节定 ABCD；最终由 grade 汇总。
import {foundAccount, foundAds, foundKeyword, foundImage} from './stage-review-found.mjs';
export const STAGE_ORDER = Object.freeze(['account', 'ads', 'keyword', 'image']);
export const STAGE_NAMES = Object.freeze({
  account: '算账与货源',
  ads: '广告账',
  keyword: '关键词专利',
  image: '外观专利',
});
export const STAGE_RESULT_LABELS = Object.freeze({
  passed: '通过',
  gap: '有缺口，继续',
  rejected: '确认硬伤，淘汰',
  unchecked: '没查完（积分/调用到线）',
  not_run: '没走到（前面已停）',
});

export const canonicalStage = (stage) => (stage === 'patent' ? 'image' : stage);

export const stageOfGapCode = (code = '') => {
  if (code.startsWith('PATENT_IMAGE_')) return 'image';
  if (code.startsWith('PATENT_')) return 'keyword';
  if (code === 'AD_TEST_BUDGET_UNKNOWN') return 'account';
  if (code.startsWith('AD_')) return 'ads';
  if (
    /^(QUOTE_|COST_|MARGIN_|NET_AFTER_AD|STOCK_|SUPPLY_|COMMERCIAL_BUDGET|FIRST_ORDER|AD_TEST_BUDGET|ACCOUNT_|SALE_PRICE_)/.test(
      code,
    )
  )
    return 'account';
  return null;
};

function gapsOf(candidate) {
  const raw = candidate?.grade?.gaps ?? candidate?.gradingGaps ?? [];
  return (Array.isArray(raw) ? raw : [])
    .map((g) => ({
      code: String(g?.code ?? ''),
      text: String(g?.text ?? g?.reason ?? g?.code ?? ''),
      stage: canonicalStage(g?.stage),
    }))
    .filter((g) => g.code);
}

function foundOf(stage, c) {
  const out = [];
  if (stage === 'account') foundAccount(c, out);
  else if (stage === 'ads') foundAds(c, out);
  else if (stage === 'keyword') foundKeyword(c, out);
  else if (stage === 'image') foundImage(c, out);
  return [...new Set(out.filter(Boolean))];
}

function rejectedAt(stage, c) {
  if (c.queueStatus === 'rejected') return c.queueStage === stage;
  if (c.queueStatus) return false;
  if (stage === 'account' && (c.economicsStatus === 'rejected' || c.account?.level === 'bad')) return true;
  if (stage === 'ads' && c.adBill?.level === 'bad') return true;
  if (stage === 'keyword' && (c.patentConfirmedBlocking === true || c.patentStatus === 'paused')) return true;
  return false;
}

function ranStage(stage, c) {
  if (stage === 'account') return Boolean(c.account);
  if (stage === 'ads') return Boolean(c.adBill || c.adValidation);
  if (stage === 'keyword')
    return Boolean(c.patentKeywordCheckedAt || c.patentRisk || c.patentKeywordFallback || c.patentRelevanceReview);
  return Boolean(c.patentImage);
}

function implicitGapOf(stage, c) {
  if (stage === 'account') {
    if (!c.account) return null;
    if (
      c.account.level !== 'ok' ||
      (Array.isArray(c.account.missingCodes) && c.account.missingCodes.length > 0) ||
      c.economicsStatus === 'pending' ||
      c.commercialBudget?.status === 'pending'
    ) {
      return (c.account.reasons ?? []).join('；') || '算账证据还没闭合';
    }
  } else if (stage === 'ads') {
    if (c.adValidation?.status === 'pending') return c.adValidation.reason || '广告验证不完整';
    if (c.adBill && c.adBill.level !== 'ok') {
      return (c.adBill.reasons ?? []).join('；') || `广告账没有通过结论（${c.adBill.level ?? 'unknown'}）`;
    }
  } else if (stage === 'keyword') {
    if (
      Number(c.patentWeakHits ?? 0) > 0 ||
      Number(c.patentStrongPending ?? 0) > 0 ||
      ['medium', 'unknown', 'high'].includes(c.patentKeywordLevel)
    ) {
      return c.patentRisk?.reason || '关键词专利有弱相关或未核命中';
    }
  }
  return null;
}

/** 从候选当前证据生成逐关记录；不改变任何判定字段。 */
export function buildStageReviews(candidate) {
  const c = candidate ?? {};
  // 入口阶段（禁忌/画像/品级等）就淘汰的品没进逐关复核，不能拿旧的四关“通过”快照冒充结果。
  const reviewedStage = canonicalStage(c.queueStage);
  if (c.queueStatus === 'rejected' && c.queueStage && !STAGE_ORDER.includes(reviewedStage)) return [];
  const gaps = gapsOf(c);
  return STAGE_ORDER.map((stage) => {
    const gradedGaps = gaps.filter((g) => (g.stage ?? stageOfGapCode(g.code)) === stage).map((g) => g.text);
    // 广告缺口去重后只记在 ads 关，但 account.level=unknown / missingCodes 仍是真的。
    // account 关不能因为总 grade 已有缺口（别的关）就把自己显示成“通过、还缺—”。
    const implicitGap = Array.isArray(c.grade?.gaps) && stage !== 'account' ? null : implicitGapOf(stage, c);
    const missing = gradedGaps.length ? gradedGaps : implicitGap ? [implicitGap] : [];
    const rejected = rejectedAt(stage, c);
    const uncheckedHere = c.queueStatus === 'unchecked' && canonicalStage(c.queueStage) === stage;
    const result = uncheckedHere
      ? 'unchecked'
      : rejected
        ? 'rejected'
        : missing.length
          ? 'gap'
          : ranStage(stage, c)
            ? 'passed'
            : 'not_run';
    const hardFailure = rejected
      ? [
          ...(c.queueStage === stage && c.queueReason ? [String(c.queueReason)] : []),
          ...(Array.isArray(c.account?.failureCodes) && stage === 'account' ? c.account.failureCodes : []),
        ]
      : [];
    return {
      stage,
      name: STAGE_NAMES[stage],
      result,
      found: foundOf(stage, c),
      missing: [...new Set(missing)],
      hardFailure: [...new Set(hardFailure)],
    };
  });
}

/** Markdown 逐关卡片（初始报告与回写报告共用）。 */
export function stageReviewLines(picks = []) {
  const list = Array.isArray(picks) ? picks : [];
  if (!list.length) return [];
  const L = [
    '### 每个候选逐关记录（环节不单独发 ABCD，最后才汇总总等级）',
    '',
    '每关只报：有没有硬伤、查到了什么、还缺什么。没有硬伤就继续，不因缺口停住；最终等级看全部未解决缺口。',
    '',
  ];
  for (const p of list) {
    // 始终从当前证据重算：writeback 可能补改了 grade/queueStatus，旧快照不能盖过新数据。
    const reviews = buildStageReviews(p);
    L.push(`- **${p.asin}｜最终 ${p.grade?.letter ?? '—'} 级**`);
    for (const r of reviews) {
      const bits = [`${r.name}：${STAGE_RESULT_LABELS[r.result] ?? r.result}`];
      if (r.hardFailure?.length) bits.push(`硬伤：${r.hardFailure.join('；')}`);
      bits.push(`查到：${r.found?.join('；') || '—'}`);
      bits.push(`还缺：${r.missing?.join('；') || '—'}`);
      L.push(`  - ${bits.join('｜')}`);
    }
  }
  L.push('');
  return L;
}

export function stageReviewRows(picks = []) {
  return (Array.isArray(picks) ? picks : []).flatMap((p) => {
    const reviews = buildStageReviews(p);
    return reviews.map((r) => [
      String(p.asin ?? '缺'),
      `${p.grade?.letter ?? '—'} 级`,
      r.name,
      STAGE_RESULT_LABELS[r.result] ?? r.result,
      r.found?.join('；') || '—',
      r.hardFailure?.length ? r.hardFailure.join('；') : '—',
      r.missing?.join('；') || '—',
    ]);
  });
}
