// grade-gap-collect.mjs — 蓝海候选等级的证据缺口收集（从 grade.mjs 拆出，行为不变）
import {PATENT_UTILITY_AUTO_MIN_CONFIDENCE} from '../../local/tasks.patent-utility.mjs';
import {canonicalStage} from './stage-review.mjs';

function keywordNoRelevantText(c) {
  if (c?.patentKeywordNote) return String(c.patentKeywordNote);
  const risk = c?.patentRisk ?? {};
  const hits = Number(risk.hits ?? c?.patentHits ?? 0);
  const legacy = Number(risk.unrelatedLookups ?? 0);
  const active = Number(risk.unrelatedBlocking ?? 0);
  return `关键词命中 ${hits} 条，AI 读标题复核后无相关命中；本轮数据未发现相关专利${legacy ? `（旧规则曾抽核无关命中 ${legacy} 件${active ? `，其中法律在权 ${active} 件` : ''}，不采信、不扣级，费用已发生）` : ''}。不保证没有漏检（检索或标题复核仍可能漏），不是法律意见`;
}

/** 视觉复核置信度：只认数值/纯数字字符串且 ≥ 0.6；布尔、数组、null 都不算 */
const validVisionConfidence = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0.6;
  if (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim())) {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0.6;
  }
  return false;
};

export function collectQuoteAccountGaps(c, add, gaps, adEstimateUnavailable) {
  const accountNotRun = gaps.some((g) => g.code === 'ACCOUNT_NOT_RUN');
  const quote = c.account?.quote ?? null;
  if (!quote && !accountNotRun) {
    add('QUOTE_MISSING', '缺采购报价');
  } else if (
    quote &&
    (quote.grade === 'B' ||
      quote.priceBasis === 'similar-listing' ||
      String(quote.matchReason ?? '').startsWith('B 级'))
  ) {
    add('QUOTE_B_GRADE', '采购报价是 B 级参考价（未验证同款或库存/规格未全核实）');
  } else if (quote && (quote.grade === 'C' || quote.grade === 'D')) {
    add('QUOTE_C_D', `采购报价等级 ${quote.grade}（匹配不确定/无价格，不作采购报价）`);
  }
  if (quote && !accountNotRun) {
    for (const code of Array.isArray(c.account?.missingCodes) ? c.account.missingCodes : []) {
      const key = String(code ?? '');
      if (!key || key === 'QUOTE_MISSING' || key === 'QUOTE_PLACEHOLDER') continue;
      if (key === 'NET_AFTER_AD_UNKNOWN' && adEstimateUnavailable) continue;
      add(
        key,
        key === 'COST_INCOMPLETE'
          ? '成本算不全（缺关税/头程等一项或多项）'
          : key === 'MARGIN_UNKNOWN'
            ? '毛利算不出（成本或售价缺项）'
            : key === 'STOCK_UNCONFIRMED'
              ? '1688 库存未确认（不是已证明没货）'
              : key === 'NET_AFTER_AD_UNKNOWN'
                ? '扣广告后利润算不出'
                : `算账证据缺口：${key}`,
      );
    }
  }
}

export function collectAdBudgetGaps(c, add, gaps, state) {
  const {adEstimateOk, adEstimateUnavailable, adLevel} = state;
  const adGapPresent = gaps.some((g) => g.code.startsWith('AD_') || g.code === 'AD_VALIDATION_PENDING');
  if (adEstimateOk) {
    add('AD_ESTIMATED', '完整广告账缺数据，按主词广告估算');
  } else if (adEstimateUnavailable) {
    add('AD_NOT_ESTIMABLE', '完整广告账缺数据，主词也估不出');
  } else if (adLevel === 'unknown' && !adGapPresent) {
    add('AD_UNKNOWN', '完整广告账缺失或没有可用结论');
  } else if (adLevel === 'watch') {
    add('AD_WATCH', '广告账有要注意项');
  } else if (adLevel !== 'ok') {
    add('AD_UNKNOWN', '广告账没有可用结论');
  }
  if (c.adValidation?.status === 'pending' && !adGapPresent) {
    add('AD_VALIDATION_PENDING', String(c.adValidation.reason ?? '广告验证不完整'));
  }
  if (
    c.commercialBudget?.status === 'pending' &&
    !gaps.some((g) =>
      ['COMMERCIAL_BUDGET_UNKNOWN', 'FIRST_ORDER_CASH_UNKNOWN', 'AD_TEST_BUDGET_UNKNOWN'].includes(g.code),
    )
  ) {
    add('COMMERCIAL_BUDGET_PENDING', '商业预算还核不了（首单到岸成本或广告测试预算缺项）');
  }
}

export function collectKeywordPatentGaps(c, add, gaps) {
  const weakHits = Number(c.patentWeakHits ?? 0);
  const strongPending = Number(c.patentStrongPending ?? 0);
  const weakPending = Number(c.patentWeakPending ?? 0);
  const pendingLegal = strongPending + weakPending;
  const failures = Math.max(0, Number(c.patentRisk?.failures ?? 0) || 0);
  const noRelevantConclusion =
    c.patentNoRelevant === true ||
    (Number(c.patentRisk?.relevantHits) === 0 && Number(c.patentRisk?.hits) > 0) ||
    gaps.some((g) => g.code === 'PATENT_NO_RELEVANT_FOUND');
  if (noRelevantConclusion) add('PATENT_NO_RELEVANT_FOUND', keywordNoRelevantText(c), 'keyword');
  const keywordAlreadyGapped = gaps.some((g) => canonicalStage(g.stage) === 'keyword' && g.code.startsWith('PATENT_'));
  if (weakHits > 0 || pendingLegal > 0 || failures > 0) {
    const verified = Math.max(0, Number(c.patentRisk?.verified ?? 0) || 0);
    if (pendingLegal > 0) {
      const total = verified + pendingLegal;
      const weakBlocking = Math.max(0, weakHits - weakPending);
      const why = failures
        ? `查询失败 ${failures} 次，还留下 ${pendingLegal} 件没核完（接口失败，不是自定上限）`
        : `还有 ${pendingLegal} 件是自定核验上限没轮到（不是接口失败）`;
      add(
        'PATENT_WEAK',
        `关键词专利：${total} 条相关命中只核了 ${verified} 件法律状态${weakBlocking > 0 ? `（其中 ${weakBlocking} 条弱相关在权，不按强相关硬拦）` : ''}，${why}`,
        'keyword',
        failures ? {lookupFailed: true} : {coverageLimited: true},
      );
    } else if (failures > 0) {
      add(
        'PATENT_WEAK',
        `关键词专利：法律状态查询失败 ${failures} 次，按未核披露（接口失败，不是自定上限）`,
        'keyword',
        {lookupFailed: true},
      );
    } else {
      add('PATENT_WEAK', `关键词专利有 ${weakHits} 条弱相关命中（已核实的状态见逐关证据；在权也不按强相关硬拦）`);
    }
  } else if (c.patentKeywordLevel === 'unknown' && !keywordAlreadyGapped) {
    add('PATENT_WEAK', '关键词专利没有可用结论，按未核披露', 'keyword', {keywordUnknown: true});
  }
  return weakHits;
}

export function collectImageCoverageGaps(c, add) {
  // 2026-12-21 复核更正：AI 判无关的命中查出来的只是“法律在权”，不等于和本品相关。
  // 那些记录留在 patentRisk.unrelatedRows 里备查，不再写进风险等级或扣级缺口。
  // 2026-12-18 口径：外观只对最相关的在权命中（默认最多 5 件）做视觉复核；
  // 在权命中全部看过图就不算缺口（搜索总命中数不等于要逐件看的件数）。
  const image = c.patentImage ?? {};
  const hasBlockingField =
    image.blocking !== null && image.blocking !== undefined && Number.isFinite(Number(image.blocking));
  const blockingCount = Number(image.blocking);
  if (hasBlockingField) {
    if (blockingCount <= 0) {
      // 没有在权命中：按新口径不需要逐件看图复核，不算缺口
    } else {
      const reviewRows = Array.isArray(image.visionReview) ? image.visionReview : [];
      const reviewed = new Set(
        reviewRows
          .filter((r) => ['A', 'B', 'C'].includes(String(r?.verdict ?? '')) && validVisionConfidence(r?.confidence))
          .map((r) => String(r?.no ?? ''))
          .filter(Boolean),
      );
      const blockingNos = (
        Array.isArray(image.allBlocking)
          ? image.allBlocking
          : Array.isArray(image.blockingHits)
            ? image.blockingHits
            : []
      )
        .map((h) => String(h?.no ?? h?.publicationNo ?? ''))
        .filter(Boolean);
      // 独立复核标记（judgeHighRiskDesign 已要求每件在权命中都被 confirmed 判 C）也算全部看过；
      // 否则按 visionReview 里置信度够的公告号逐件数。
      const blockingNoSet = new Set(blockingNos);
      const invalidReviewRows = reviewRows.filter((r) => {
        const no = String(r?.no ?? '');
        // 有在权名单时只看名单里的；名单缺失（旧格式/手改数据）时任何置信度不合规的复核行都阻止独立复核绕过
        if (blockingNoSet.size && !blockingNoSet.has(no)) return false;
        if (!['A', 'B', 'C'].includes(String(r?.verdict ?? ''))) return false;
        return !validVisionConfidence(r?.confidence);
      });
      const independentOk =
        image.independentReview === true &&
        (blockingNos.length === 0 || blockingNos.length >= blockingCount) &&
        invalidReviewRows.length === 0;
      const reviewedBlocking = independentOk
        ? blockingCount
        : blockingNos.length
          ? blockingNos.filter((no) => reviewed.has(no)).length
          : Math.min(reviewed.size, blockingCount);
      if (reviewedBlocking < blockingCount) {
        const invalidNo = new Set(
          reviewRows
            .filter((r) => {
              const no = String(r?.no ?? '');
              if (!no || (blockingNoSet.size && !blockingNoSet.has(no))) return false;
              return !(['A', 'B', 'C'].includes(String(r?.verdict ?? '')) && validVisionConfidence(r?.confidence));
            })
            .map((r) => String(r?.no ?? '')),
        );
        const invalidCount = blockingNoSet.size
          ? invalidNo.size
          : Math.min(invalidNo.size, blockingCount - reviewedBlocking);
        const why = invalidCount
          ? `；${invalidCount} 件视觉复核为 unknown 或缺有效置信度，不算已核（不是接口缺数据）`
          : `；${blockingCount - reviewedBlocking} 件还没轮到看图（本轮自定复核对数上限）`;
        add(
          'PATENT_IMAGE_PARTIAL',
          `外观在权命中 ${blockingCount} 件，有效看图复核 ${reviewedBlocking} 件${why}`,
          'image',
          invalidCount ? {visionInconclusive: invalidCount} : {coverageLimited: true},
        );
      }
    }
  } else {
    const hits = Number(image.hits);
    const verified = Number(image.verified);
    if (Number.isFinite(hits) && hits > 0 && (!Number.isFinite(verified) || verified < hits)) {
      add('PATENT_IMAGE_PARTIAL', `外观图搜命中 ${hits} 件，已核 ${Number.isFinite(verified) ? verified : 0} 件`);
    }
  }
  return image;
}

export function collectImageRiskStatusGaps(c, add, gaps, image) {
  const visionLevels = [
    ...(Array.isArray(image.visionReview) ? image.visionReview.map((r) => String(r?.verdict ?? '')) : []),
    ...(Array.isArray(c.patentDesignLevels) ? c.patentDesignLevels.map((v) => String(v ?? '')) : []),
  ].filter((v) => v === 'A' || v === 'B' || v === 'C');
  if (visionLevels.length) {
    const uniqueLevels = [...new Set(visionLevels)].sort();
    const levels = uniqueLevels.join('/');
    // 2026-12-21 用户追问：A 是高度相似，属于极高外观风险，不能因为“证据齐全”仍写 A 级。
    const imageRiskLevel = uniqueLevels.includes('A') ? 'high' : uniqueLevels.includes('B') ? 'medium' : 'low';
    add('PATENT_IMAGE_RISK', `外观在权命中经看图复核为 ${levels} 级风险（复核不是法律结论）`, 'image', {
      riskLevel: imageRiskLevel,
    });
  }
  if (c.patentStatus === 'graded' && (!image.level || image.level === 'unknown')) {
    add('PATENT_IMAGE_NOT_CHECKED', String(image.reason ?? '外观图搜未给出可用结论'));
  }
  if (c.patentStatus && c.patentStatus !== 'cleared' && c.patentStatus !== 'cleared_with_notes') {
    if (!gaps.some((g) => g.code.startsWith('PATENT_'))) {
      add('PATENT_UNRESOLVED', `专利证据未闭合（状态 ${c.patentStatus}）`);
    }
  }
  if (c.supplyStatus === 'pending') {
    add('SUPPLY_PENDING', '货源/库存未确认');
  }
}

export function collectUtilityClaimGaps(c, add) {
  const autoCleared = (Array.isArray(c.patentUtilityClaims) ? c.patentUtilityClaims : []).filter(
    (r) =>
      r?.claimsTruncated !== true &&
      r?.autoReview?.verdict === 'no_corresponding_features' &&
      Number(r.autoReview.confidence) >= PATENT_UTILITY_AUTO_MIN_CONFIDENCE &&
      Array.isArray(r.autoReview.missingFeatures) &&
      r.autoReview.missingFeatures.length > 0,
  );
  // 2026-12-22 二次复评：权利要求原文超长被截断、只送审了部分独立权利要求 -> 不能当已清，记未解决缺口。
  const truncatedClaims = (Array.isArray(c.patentUtilityClaims) ? c.patentUtilityClaims : []).filter(
    (r) => r?.claimsTruncated === true,
  );
  if (truncatedClaims.length) {
    add(
      'PATENT_UTILITY_CLAIMS_TRUNCATED',
      `在权发明/实用新型权利要求原文太长，只送审了部分独立权利要求（${truncatedClaims
        .map((r) => `${r.no} 送审 ${r.claimsReviewed ?? '?'} 项、漏 ${r.claimsOmitted ?? '?'} 项`)
        .join('；')}）；未送审部分没核过，不能清掉`,
      'keyword',
    );
  }
  if (autoCleared.length) {
    add(
      'PATENT_UTILITY_AUTO_CLEARED',
      `在权发明/实用新型 ${autoCleared.map((r) => r.no).join('、')}：自动第二遍认为权利要求没有对应技术特征（${autoCleared
        .map((r) => `置信度 ${r.autoReview.confidence}，${r.autoReview.reason}`)
        .join('；')}；自动核对不是法律意见）`,
      'keyword',
    );
  }
}
