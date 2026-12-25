// account-evidence.mjs — “这个候选到底有没有算账证据”的唯一判断。
// p.account 有可能是 --account=0 的 ACCOUNT_NOT_RUN 占位，或额度到线时的只有 reasons 的空对象；
// 这些对象 truthy，但没有任何成本/毛利/报价数据，不能写成“算过账”。
const num = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

/**
 * @param {{account?: object|null}} candidate
 * @returns {boolean}
 */
export function hasAccountEvidence(candidate) {
  const a = candidate?.account;
  if (!a || typeof a !== 'object') return false;
  if (Array.isArray(a.missingCodes) && a.missingCodes.map(String).includes('ACCOUNT_NOT_RUN')) return false;
  if (a.complete === true) return true;
  if (['grossProfit', 'grossMarginPct', 'netAfterAd', 'totalCost'].some((k) => num(a[k]))) return true;
  if (a.quote && typeof a.quote === 'object') return true;
  return ['goods', 'duty', 'freight', 'referral', 'fulfillment', 'returns'].some(
    (k) => a[k] && typeof a[k] === 'object',
  );
}
