// credit-keeper.mjs — 蓝海本轮积分余额/基线闭包（2026-12-18 从 run-setup.mjs 拆出，便于行为测试）
// 预算按实际扣费算：余额差为口径；余额查不到/刷新失败时退回内部估算（保守），并只在有新计费调用时重试，避免空耗 --max 调用次数。
export function createCreditKeeper({guardedCall, stats}) {
  let BALANCE_START = null;
  let BALANCE_LAST = null;
  let BALANCE_STALE = false;
  let LAST_ATTEMPT_CREDIT_USED = null;

  async function refreshBalance() {
    const attemptedAt = Number(stats().creditUsed ?? 0);
    LAST_ATTEMPT_CREDIT_USED = attemptedAt;
    try {
      const r = await guardedCall('common_usage_query', {});
      const v = Number(r?.data?.credit_left ?? r?.credit_left);
      if (Number.isFinite(v)) {
        // 首次成功查余额若已花掉一些，用“余额 + 当时内部估算”当基线：
        // 之后用余额差算增量，避免前一次查余额失败、后来成功时把之前的花费抹成 0。
        if (BALANCE_START === null) BALANCE_START = v + Number(stats().creditUsed ?? 0);
        BALANCE_LAST = v;
        BALANCE_STALE = false;
        return true;
      }
    } catch {
      /* 取不到就用内部估算兜底 */
    }
    BALANCE_STALE = true;
    return false;
  }

  // 免费余额查询也算一次调用（占 --max）：只有自上次“尝试刷新”后有新计费调用才重试；
  // 失败后没有新消费也不再反复查，避免把 --max 和熔断计数吃掉。
  async function refreshBalanceIfSpent() {
    const cur = Number(stats().creditUsed ?? 0);
    if (LAST_ATTEMPT_CREDIT_USED !== null && cur === LAST_ATTEMPT_CREDIT_USED) return !BALANCE_STALE;
    return refreshBalance();
  }

  const actualCredits = () =>
    BALANCE_STALE || BALANCE_START === null || BALANCE_LAST === null
      ? stats().creditUsed
      : Math.max(0, BALANCE_START - BALANCE_LAST);
  const actualCreditsFresh = () => !BALANCE_STALE && BALANCE_START !== null && BALANCE_LAST !== null;

  return {refreshBalance, refreshBalanceIfSpent, actualCredits, actualCreditsFresh};
}
