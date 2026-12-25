// run-entry-weight.mjs — 蓝海入口重量门（2026-12-22 用户定调：按头程计费重，不只看实重）。
import {recordBudgetStop, resolveWeightFallback} from './entry-fallbacks.mjs';
import {entryWeightGate} from './entry-weight-gate.mjs';

/**
 * 取重量（缺了走 listing 属性兜底）→ 算头程计费重 → 超重淘汰 / 缺重量或包装尺寸待核。
 * @returns {Promise<'stop'|'continue'|undefined>}
 */
export async function applyEntryWeightGate({
  p,
  m,
  earlyMerged,
  detailSig,
  st,
  site,
  guardedCall,
  isBudgetStop,
  es,
  maxWeightKg,
}) {
  const {recordDrop, recordEarlyPending, hasFiniteNumber} = es;
  const {dropped} = st;
  let weightKg = Number(earlyMerged.weightKg);
  if (!hasFiniteNumber(earlyMerged.weightKg) || weightKg <= 0) {
    try {
      const fb = await resolveWeightFallback({guardedCall, site, asin: p.asin});
      if (fb) {
        weightKg = fb.weightKgPerUnit;
        earlyMerged.weightKg = fb.weightKgPerUnit;
        if (detailSig) detailSig.weightKg = fb.weightKgPerUnit;
        p.weightSource = {source: 'product_content_item_weight', ...fb};
        if (fb.productFacts) p.productFacts = fb.productFacts;
      }
    } catch (e) {
      if (recordBudgetStop(e, isBudgetStop, es)) return 'stop';
    }
  }
  if (!hasFiniteNumber(earlyMerged.weightKg) || weightKg <= 0) {
    recordEarlyPending(p, m, 'weight', 'WEIGHT_UNKNOWN', '重量没取到，不能证明 ≤ 上限');
    return 'continue';
  }
  const weightCheck = entryWeightGate({weightKg, dimsCm: earlyMerged.dimsCm ?? null, maxWeightKg});
  if (weightCheck.status === 'weight-unknown') {
    recordEarlyPending(p, m, 'weight', 'WEIGHT_UNKNOWN', '重量没取到，不能证明 ≤ 上限');
    return 'continue';
  }
  if (weightCheck.status === 'dims-unknown') {
    recordEarlyPending(p, m, 'weight', 'DIMS_UNKNOWN', '缺包装尺寸，算不出体积重/计费重，不能证明 ≤ 上限');
    return 'continue';
  }
  if (weightCheck.status === 'over') {
    dropped.profileWeight = (dropped.profileWeight ?? 0) + 1;
    recordDrop(p, m, '超重', weightCheck.tags);
    return 'continue';
  }
  p.weightGate = weightCheck;
  return undefined;
}
