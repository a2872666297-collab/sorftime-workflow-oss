// fto-facts-gaps.mjs — FTO triage 缺口列表与保守结论档位（与 fto-facts-collect.mjs 同源，从 fto-triage-facts.mjs 拆出，行为不变）
import {s, validConfidence} from './fto-facts-collect.mjs';

export function keywordGapLines(candidate, kw, keywordUsed) {
  const {
    strongPending,
    weakPending,
    keywordLevel,
    judged,
    aiApplied,
    activeRelated,
    autoClaimReviews,
    unresolvedRelated,
  } = kw;
  const gaps = [];
  if (!keywordUsed) gaps.push('这一轮没有专利检索记录（没查 ≠ 没风险）');
  if (['manual', 'unchecked', 'paused'].includes(s(candidate.patentStatus))) {
    gaps.push(`专利状态为 ${s(candidate.patentStatus)}（专利核查未闭合）`);
  }
  if (candidate.patentNoHits === true) gaps.push('关键词专利 0 条命中：无命中不等于无风险，不能当安全');
  if (strongPending > 0) gaps.push(`关键词专利还有 ${strongPending} 条强相关命中未核`);
  if (weakPending > 0 || keywordLevel === 'unknown') {
    gaps.push(`关键词专利未核清（弱相关/未决 ${weakPending} 条，关键词风险级 ${keywordLevel ?? '未知'}）`);
  }
  if (judged > 0 && !aiApplied) gaps.push('关键词相关性没有 AI 逐条读标题复核，退回标题实词口径');
  if (activeRelated.length)
    gaps.push(`关键词有 ${activeRelated.length} 条相关且在权命中：${activeRelated.map((r) => r.no).join('、')}`);
  if (autoClaimReviews.length)
    gaps.push(
      `自动第二遍暂判 ${autoClaimReviews.length} 件在权发明权利要求无对应技术特征（${autoClaimReviews
        .map((r) => `${r.no}，置信度 ${r.confidence}：${r.reason}`)
        .join('；')}）；不是法律意见，待律师核`,
    );
  const truncatedClaims = (Array.isArray(candidate.patentUtilityClaims) ? candidate.patentUtilityClaims : []).filter(
    (r) => r?.claimsTruncated === true,
  );
  if (truncatedClaims.length)
    gaps.push(
      `独立权利要求文本超长被截断：${truncatedClaims.map((r) => `${r.no} 送审 ${r.claimsReviewed ?? '?'}/${(r.claimsReviewed ?? 0) + (r.claimsOmitted ?? 0)} 项`).join('；')}；漏掉的独立权利要求未送自动第二遍，需律师看`,
    );
  if (unresolvedRelated.length)
    gaps.push(
      `关键词有 ${unresolvedRelated.length} 条相关命中状态未核：${unresolvedRelated.map((r) => r.no || r.title).join('、')}`,
    );
  return gaps;
}

export function imageGapLines(candidate, design) {
  const {
    img,
    designUnsearchedReason,
    unverifiedDesign,
    designHits,
    designVerified,
    designBlocking,
    blockingReviewed,
    allFiguresReviewed,
    secondPass,
    designFailures,
    visionA,
    visionB,
    designLevel,
  } = design;
  const gaps = [];
  if (!img) {
    gaps.push(`没有外观图搜记录（没查 ≠ 没风险）${designUnsearchedReason ? `：${designUnsearchedReason}` : ''}`);
  } else {
    if (unverifiedDesign > 0) {
      gaps.push(`外观图搜命中 ${designHits} 条，只核了 ${designVerified} 条法律状态，${unverifiedDesign} 条未核`);
    }
    if (designBlocking !== null && designBlocking > 0) {
      if (blockingReviewed < designBlocking) {
        gaps.push(`外观在权命中 ${designBlocking} 件，已看图复核 ${blockingReviewed} 件`);
      }
      if (!allFiguresReviewed) gaps.push('外观视觉比对未标记已看全套附图（缺全套附图逐张核对记录）');
      if (!secondPass) gaps.push('外观在权命中视觉复核只有单遍，缺第二遍独立确认');
    } else if (designBlocking === null && designHits > 0) {
      gaps.push('外观在权件数没有记录（法律状态未核完）');
    }
    if (designFailures > 0) gaps.push(`外观法律状态核验失败 ${designFailures} 次`);
    if (visionA.length) gaps.push(`外观在权命中视觉判 A（高度相似）：${visionA.map((v) => v.no).join('、')}`);
    if (visionB.length) gaps.push(`外观在权命中视觉判 B（需律师）：${visionB.map((v) => v.no).join('、')}`);
    if (designLevel === 'high' && designBlocking === 0)
      gaps.push('外观图搜风险级为 high 但在权件数异常为 0，需核对原始结果');
  }
  return gaps;
}

export function structureBrandGapLines(candidate, ownBrandRows) {
  const gaps = [];
  if (candidate.ftoStructureConfirmed !== true) {
    gaps.push('未拆实物：商品真实结构/材料未确认（主图与标题只能作弱证据）');
  }
  if (!ownBrandRows.length) {
    gaps.push('未提供拟用自有品牌（--seller-brand），自有品牌商标排查未做');
  } else {
    for (const b of ownBrandRows) {
      if (!b.ok && b.conflict) gaps.push(`自有品牌 ${b.brand ?? '（未命名）'} 与竞品列表品牌同名/冲突：私标必须换名`);
      else if (!b.ok) gaps.push(`自有品牌 ${b.brand ?? '（未命名）'} 商标没查成：${b.note ?? '未知原因'}`);
      else if (b.exactLive.length)
        gaps.push(`自有品牌 ${b.brand} 有同名在册商标：${b.exactLive.join('、')}（换名或问律师）`);
      else if ((b.liveCount ?? 0) > 0)
        gaps.push(`自有品牌 ${b.brand} 有近似/相关在册商标 ${b.liveCount} 条，需人工/律师核`);
    }
  }
  return gaps;
}

export function statusConflictGapLines(statusConflicts) {
  const gaps = [];
  if (statusConflicts.length) {
    gaps.push(
      `专利法律状态与预估到期日矛盾 ${statusConflicts.length} 件：${statusConflicts
        .map(
          (x) =>
            `${x.no}（Sorftime 状态过期，预估到期 ${x.expiryDate}；公开页复核：${
              x.crossCheck?.ok ? x.crossCheck.status : `失败 ${x.crossCheck?.error ?? '未说明'}`
            }）`,
        )
        .join('；')}，需律师按官方记录核`,
    );
  }
  return gaps;
}

export function keywordDesignGapLines(candidate, design) {
  const {visionRows} = design;
  const gaps = [];
  // deep/max 的 designExtra：关键词命中里出现过的 USD 外观（只列出来，未做图搜/视觉比对 → 记缺口）。
  const keywordDesigns = Array.isArray(candidate.patentKeywordDesigns) ? candidate.patentKeywordDesigns : [];
  const keywordDesignsTotal = Math.max(keywordDesigns.length, Number(candidate.patentKeywordDesignsTotal) || 0);
  const visualReviewedNos = new Set(
    visionRows.filter((v) => ['A', 'B', 'C'].includes(v.verdict) && validConfidence(v.confidence)).map((v) => v.no),
  );
  const uncheckedKeywordDesigns = keywordDesigns.filter((x) => x?.no && !visualReviewedNos.has(x.no));
  const unlistedKeywordDesigns = Math.max(0, keywordDesignsTotal - keywordDesigns.length);
  if (uncheckedKeywordDesigns.length || unlistedKeywordDesigns > 0) {
    gaps.push(
      `关键词检索另命中 ${keywordDesignsTotal} 件 USD 外观设计：已列出的 ${uncheckedKeywordDesigns.length} 件未做图搜与视觉复核${
        unlistedKeywordDesigns > 0
          ? `；另有 ${unlistedKeywordDesigns} 件未列出（只列了前 ${keywordDesigns.length} 件）`
          : ''
      }${uncheckedKeywordDesigns.length ? `：${uncheckedKeywordDesigns.map((x) => x.no).join('、')}` : ''}`,
    );
  }
  return gaps;
}

export function buildFtoConclusion(candidate, kw, design, brandFacts, gaps) {
  const {activeRelated, expiredRelated, relatedRows, judged, relatedCount, unrelatedCount, autoClaimReviews} = kw;
  const {visionA, visionB, visionC, designBlocking, secondPass, allFiguresReviewed, unverifiedDesign} = design;
  const {brandConflict} = brandFacts;
  // ── 结论档位（保守：证据不全只能 YELLOW；确认在权/高度相似 → RED）──
  const red = candidate.patentStatus === 'paused' || activeRelated.length > 0 || visionA.length > 0 || brandConflict;
  const level = red ? 'RED' : gaps.length ? 'YELLOW' : 'GREEN';
  const summaryBits = [];
  if (red) {
    if (activeRelated.length) summaryBits.push(`关键词有 ${activeRelated.length} 条相关在权命中`);
    if (autoClaimReviews.length)
      summaryBits.push(
        `自动第二遍暂判 ${autoClaimReviews.map((r) => `${r.no}（置信度 ${r.confidence}）`).join('、')} 无对应技术特征，待律师核（不是法律意见）`,
      );
    if (visionA.length) summaryBits.push(`外观视觉判 A ${visionA.length} 件`);
    if (brandConflict) summaryBits.push('拟用自有品牌有同名在册商标');
    if (candidate.patentStatus === 'paused') summaryBits.push('专利状态为 paused');
  } else {
    summaryBits.push(
      activeRelated.length || expiredRelated.length || relatedRows.length || judged
        ? `未发现相关在权实用专利（关键词判了 ${judged} 条：相关 ${relatedCount} / 无关 ${unrelatedCount}；相关件状态：${
            expiredRelated.length ? `${expiredRelated.length} 条已过期` : '未标'
          }）`
        : '关键词专利未查到命中记录',
    );
    if (designBlocking > 0) {
      summaryBits.push(
        `外观在权 ${designBlocking} 件${secondPass ? '已复核（含第二遍）' : '单遍视觉复核'}：C ${visionC.length} / A ${visionA.length} / B ${visionB.length}${allFiguresReviewed ? '' : '；未看全套附图'}；${unverifiedDesign === null ? '外观未核条数未记录' : `${unverifiedDesign} 条命中的法律状态未核`}`,
      );
    }
  }
  const reason =
    level === 'RED'
      ? summaryBits.join('；')
      : `${summaryBits.join('；')}${gaps.length ? `；缺口 ${gaps.length} 项，按待核/待律师处理` : '；triage 范围内未见缺口（仍不是 FTO 法律意见）'}`;
  return {red, level, summaryBits, reason};
}
