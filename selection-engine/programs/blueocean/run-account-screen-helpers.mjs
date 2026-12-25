// run-account-screen-helpers.mjs — 蓝海算账阶段的独立子步骤（从 run-account-screen.mjs 拆出，行为不变）
import {capitalCycle, settlementDaysFromPolicy} from '../../economics/capital-cycle.mjs';

function numericOrNull(v) {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// 完整广告账没给出每单广告费时，才保留深挖主词那条估算。
// 用 num() 读：null 不是 0；缺失的 null 若被 Number(null) 变成 0，会把“算不出”写成
// “每单广告 $0、扣广告后=毛利”（2026-12-21 B0HP1 用户指出）。主词也估不出（没有正数估算）时清空净利。
function useKeywordAdFallback(acc) {
  acc.adSource = 'keyword';
  const estimate = numericOrNull(acc.adCostPerOrder);
  if (estimate === null || estimate <= 0) {
    acc.adCostPerOrder = null;
    acc.netAfterAd = null;
  }
}

export function applyQuoteGradeGates(v, q, P_MOQ_MAX) {
  // 2026-12-21 用户定调：1688 拿到 A 同款实价 / B 相似参考价都可入账；
  // 只有完全没报价（含全零占位）或价格明显不可信（C/D、低于售价 2%、规格件数不符）才硬拒。
  // 这些原来只在 missingCodes 里，会被当作“证据待核”；这里明确提升为硬失败。
  const hardQuoteCodes = ['QUOTE_MISSING', 'QUOTE_PLACEHOLDER', 'QUOTE_IMPLAUSIBLE', 'QUOTE_MISMATCH'];
  for (const code of hardQuoteCodes) {
    if ((v.missingCodes ?? []).includes(code) && !(v.failureCodes ?? []).includes(code)) {
      v.failureCodes = [...new Set([...(v.failureCodes ?? []), code])];
    }
  }
  if (q && (q.grade === 'C' || q.grade === 'D')) {
    const code = `QUOTE_GRADE_${q.grade}`;
    v.failureCodes = [...new Set([...(v.failureCodes ?? []), code])];
    v.reasons = [
      ...new Set([
        ...(v.reasons ?? []),
        `1688 报价等级 ${q.grade}${Array.isArray(q.gradeReasons) && q.gradeReasons.length ? `：${q.gradeReasons.join('；')}` : '，不能作为采购报价'}`,
      ]),
    ];
    v.level = 'bad';
  }
  if (q && P_MOQ_MAX && Number(q.moq) > Number(P_MOQ_MAX)) {
    v.level = 'bad';
    v.reasons.push(`起订量 ${q.moq} 件 > 画像上限 ${P_MOQ_MAX} 件`);
    v.failureCodes = [...new Set([...(v.failureCodes ?? []), 'MOQ_EXCEEDS_PROFILE'])];
  }
}

export function buildCapitalSnapshot(p, {POLICY, PROFILE, num, landedUnitCost}) {
  if (!p?.account || p.account.level !== 'ok') return null;
  const fxRate = num(p.firstOrder?.fx?.rate);
  const adCny = num(PROFILE?.budget?.adCny);
  const adTestBudget = fxRate && adCny !== null ? Math.round((adCny / fxRate) * 100) / 100 : null;
  const planMonthlyUnits =
    Number(POLICY.testUnits) > 0 && Number(POLICY.testDays) > 0
      ? Math.round(((Number(POLICY.testUnits) * 30) / Number(POLICY.testDays)) * 10) / 10
      : null;
  const landedCost = landedUnitCost(p.account);
  const out = capitalCycle({
    unitCost: landedCost,
    firstOrderQty: POLICY.testUnits,
    adTestBudget,
    price: p.price,
    netProfitPerUnit: p.account.netAfterAd,
    monthlyUnits: planMonthlyUnits,
    settlementDays: settlementDaysFromPolicy().value,
  });
  out.planMonthlyUnits = planMonthlyUnits;
  out.planMonthlyUnitsBasis =
    '自定测试计划：首批测试件数在测试天数内卖完折算的月销；不是市场预测，也不替代卖家自己的销量假设';
  out.restockSameScaleLocal =
    landedCost !== null ? Math.round(landedCost * Number(POLICY.testUnits) * 100) / 100 : null;
  return out;
}

export function screenCommercialBudget(p, {account, P_BUDGET_CNY, PROFILE, commercialBudgetVerdict}) {
  const v = commercialBudgetVerdict({
    budgetCny: P_BUDGET_CNY,
    firstOrderCny: p.firstOrder?.cashCny,
    adTestBudgetCny: PROFILE?.budget?.adCny,
  });
  p.commercialBudget = {
    ...v,
    basis: '商业预算 ≥ 首单到岸成本 × 测试件数 + 测试广告预算（缺数待核；不是用预算倒推数量）',
  };
  if (p.firstOrder) {
    p.firstOrder.cashRequiredCny = v.cashRequiredCny;
    p.firstOrder.withinBudget = v.status === 'passed' ? true : v.status === 'rejected' ? false : null;
  }
  if (v.status === 'passed') return null;
  p.account ??= {};
  if (v.status === 'rejected') {
    p.account.level = 'bad';
    p.account.failureCodes = [...new Set([...(p.account.failureCodes ?? []), ...v.failureCodes])];
    p.account.reasons = [...new Set([...(p.account.reasons ?? []), ...v.reasons])];
    p.economicsStatus = 'rejected';
    account.dropped.push({asin: p.asin, title: p.title, reasons: v.reasons, account: p.account});
    return {status: 'rejected', stage: 'account', reason: v.reasons[0], reasonCodes: v.failureCodes};
  }
  p.account.level = 'unknown';
  p.account.missingCodes = [...new Set([...(p.account.missingCodes ?? []), ...v.missingCodes])];
  p.account.reasons = [...new Set([...(p.account.reasons ?? []), ...v.reasons])];
  p.economicsStatus = 'pending';
  return {
    status: 'manual',
    stage: 'account',
    reason: `商业预算待核：${v.reasons.join('；')}`,
    reasonCodes: v.missingCodes,
  };
}

export function applyAdBillToAccount(p) {
  const blended = numericOrNull(p.adBill?.blendedCostPerAdOrder);
  const grossProfitNum = Number(p.account?.grossProfit);
  if (
    Number.isFinite(blended) &&
    p.account?.grossProfit !== null &&
    p.account?.grossProfit !== undefined &&
    p.account?.grossProfit !== '' &&
    Number.isFinite(grossProfitNum)
  ) {
    p.account.adCostPerOrder = blended;
    p.account.netAfterAd = Math.round((grossProfitNum - blended) * 100) / 100;
    p.account.adSource = 'adBill';
  } else {
    useKeywordAdFallback(p.account);
  }
}

export function applyStrictGateMerges(p, strict) {
  if (strict.reminders?.length)
    p.account.reminders = [...new Set([...(p.account.reminders ?? []), ...strict.reminders])];
  if (!strict.pass) {
    p.account.reasons = [...new Set([...(p.account.reasons ?? []), ...strict.problems])];
    p.account.failureCodes = [...new Set([...(p.account.failureCodes ?? []), ...(strict.failureCodes ?? [])])];
    p.account.missingCodes = [...new Set([...(p.account.missingCodes ?? []), ...(strict.missingCodes ?? [])])];
  }
}

export function accountStrictTailResult(p, strict) {
  if (!strict.pass) {
    p.account.level = 'unknown';
    p.economicsStatus = 'pending';
    return {
      status: 'manual',
      stage: 'account',
      reason: `证据待核实：${p.account.reasons.join('；') || '缺关键证据'}`,
      reasonCodes: strict.missingCodes,
    };
  }
  p.account.level = 'ok';
  p.economicsStatus = 'passed';
  return {status: 'pass', stage: 'account'};
}

export function finalizeAccountAfterAdsWith(p, {account, strictAccountGate}) {
  p.account ??= {
    level: 'unknown',
    reasons: ['算账阶段没有产出可用结果'],
    missingCodes: ['ACCOUNT_NOT_RUN'],
    failureCodes: [],
  };
  applyAdBillToAccount(p);
  const strict = strictAccountGate(p.account);
  applyStrictGateMerges(p, strict);
  if (!strict.pass) {
    if (strict.failureCodes?.length) {
      p.account.level = 'bad';
      p.economicsStatus = 'rejected';
      account.dropped.push({asin: p.asin, title: p.title, reasons: p.account.reasons, account: p.account});
      return {status: 'rejected', stage: 'account', reason: '账/货源过不去', reasonCodes: strict.failureCodes};
    }
  }
  return accountStrictTailResult(p, strict);
}
