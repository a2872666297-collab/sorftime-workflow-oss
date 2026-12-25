// stage-review-found.mjs — foundOf 的分关证据提取 helper（从 stage-review.mjs 拆出，行为逐字不变）

export function foundAccount(c, out) {
  const finite = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  const a = c.account ?? {};
  const q = a.quote;
  if (q) {
    const grade = q.grade ? `${q.grade} 级` : '未分级';
    if (q.placeholder) out.push('1688 详情全零占位（不是 0 元）');
    else if (q.cny !== null && q.cny !== undefined) out.push(`1688 ${grade}报价 ¥${q.cny}/件`);
    else out.push(`1688 ${grade}（没有可用价格）`);
  } else if (a.missingCodes?.includes('ACCOUNT_NOT_RUN')) out.push('这一轮没开算账');
  else if (a.reasons?.length) out.push(...a.reasons.slice(0, 2));
  if (finite(a.grossMarginPct)) out.push(`毛利率 ${Number(a.grossMarginPct).toFixed(1)}%`);
  else out.push('毛利算不出');
  if (finite(a.netAfterAd)) out.push(`扣广告后每单 $${a.netAfterAd}`);
  else out.push('扣广告后利润算不出');
  if (c.commercialBudget?.status) {
    out.push(
      `商业预算${c.commercialBudget.status === 'passed' ? '通过' : c.commercialBudget.status === 'rejected' ? '超支' : '待核'}`,
    );
  }
}

export function foundAds(c, out) {
  const bill = c.adBill;
  if (bill) {
    const bits = [];
    if (bill.adWordSharePct !== null && bill.adWordSharePct !== undefined)
      bits.push(`广告点击占比 ${bill.adWordSharePct}%`);
    if (bill.blendedCostPerAdOrder !== null && bill.blendedCostPerAdOrder !== undefined)
      bits.push(`每单广告费 $${bill.blendedCostPerAdOrder}`);
    if (bill.tacosPct !== null && bill.tacosPct !== undefined) bits.push(`TACOS ${bill.tacosPct}%`);
    if (bits.length) out.push(...bits);
    else if (bill.reasons?.length) out.push(...bill.reasons.slice(0, 2));
    else out.push(`广告账${bill.level ?? '无结论'}`);
  } else if (c.adValidation?.reason) out.push(c.adValidation.reason);
  else out.push('没有拿到完整广告账');
}

export function foundKeyword(c, out) {
  const risk = c.patentRisk;
  if (c.patentHits !== null && c.patentHits !== undefined) out.push(`检索命中 ${c.patentHits} 条`);
  if (risk) {
    out.push(`已核法律状态 ${risk.verified ?? 0} 件`);
    if (Number(risk.failures ?? 0) > 0) out.push(`查询失败 ${risk.failures} 次`);
    if (Number(risk.unrelatedLookups ?? 0) > 0)
      out.push(`旧规则曾抽核 AI 判无关的命中 ${risk.unrelatedLookups} 件（审计记录，不扣等级）`);
    if (Number(risk.unrelatedBlocking ?? 0) > 0)
      out.push(`其中法律状态在权 ${risk.unrelatedBlocking} 件，但标题判无关，不等于本品风险`);
    if (risk.reason) out.push(risk.reason);
  } else if (c.patentKeywordCheckedAt) out.push('检索已跑，没有拿到可用法律状态结论');
  else if (c.patentRelevanceReview?.error) out.push(c.patentRelevanceReview.error);
  for (const r of Array.isArray(c.patentUtilityClaims) ? c.patentUtilityClaims : []) {
    const a = r?.autoReview;
    if (a)
      out.push(`权利要求自动第二遍 ${r.no}：${a.verdict}（置信度 ${a.confidence}）${a.reason ? `，${a.reason}` : ''}`);
  }
}

export function foundImage(c, out) {
  const x = c.patentImage;
  if (x) {
    out.push(`图搜命中 ${x.hits ?? '缺'} 件，在权 ${x.blocking ?? '缺'} 件，已核状态 ${x.verified ?? 0} 件`);
    const levels = [
      ...(Array.isArray(x.visionReview) ? x.visionReview.map((r) => String(r?.verdict ?? '')) : []),
      ...(Array.isArray(c.patentDesignLevels) ? c.patentDesignLevels : []),
    ].filter((v) => ['A', 'B', 'C'].includes(v));
    if (levels.length) out.push(`看图复核 ${[...new Set(levels)].sort().join('/')}`);
    else if (x.reason) out.push(String(x.reason));
  }
}
