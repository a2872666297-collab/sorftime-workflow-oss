// credit-keeper.mjs — 蓝海本轮积分余额/基线闭包（2026-12-18 从 run-setup.mjs 拆出，便于行为测试）
// 预算按实际扣费算：余额差为口径；余额查不到/刷新失败时退回内部估算（保守），并只在有新计费调用时重试，避免空耗 --max 调用次数。
import {setCreditBudgetCalibration} from '../../platforms/core/budget.mjs';

export function createCreditKeeper({guardedCall, stats}) {
  let BALANCE_START = null;
  let BALANCE_LAST = null;
  let BALANCE_STALE = false;
  let LAST_ATTEMPT_CREDIT_USED = null;
  let BASELINE_CLEAN = false; // 起跑第一笔之前就记下基线（没有估算掺进余额差）才允许做校准
  let CALIBRATED_ACTUAL = 0; // 已用于校准的最大实际余额差：只增不减

  async function refreshBalance() {
    const attemptedAt = Number(stats().creditUsed ?? 0);
    LAST_ATTEMPT_CREDIT_USED = attemptedAt;
    try {
      const r = await guardedCall('common_usage_query', {});
      const v = Number(r?.data?.credit_left ?? r?.credit_left);
      if (Number.isFinite(v)) {
        // 首次成功查余额若已花掉一些，用“余额 + 当时内部估算”当基线：
        // 之后用余额差算增量，避免前一次查余额失败、后来成功时把之前的花费抹成 0。
        if (BALANCE_START === null) {
          const usedAtStart = Number(stats().creditUsed ?? 0);
          BALANCE_START = v + usedAtStart;
          BASELINE_CLEAN = !(usedAtStart > 0);
        }
        BALANCE_LAST = v;
        BALANCE_STALE = false;
        // 2026-12-26：用余额差校准「记账价 → 真实扣费」的偏差（measured − actual），避免单价表保守高估提前停线。
        // 复评 B2：只有「干净基线 + 余额确实下降（实际扣费增加）」才更新校准；余额没降（查询延迟）或中途充值
        // （余额上升）时保持上一次校准值，绝不把已用额度清零、把硬上限变软。
        const actual = Math.max(0, BALANCE_START - BALANCE_LAST);
        const measured = Number(stats().creditUsedMeasured);
        if (BASELINE_CLEAN && Number.isFinite(measured) && actual > CALIBRATED_ACTUAL) {
          CALIBRATED_ACTUAL = actual;
          setCreditBudgetCalibration(measured - actual);
        }
        return true;
      }
    } catch {
      /* 取不到就用内部估算兜底 */
    }
    BALANCE_STALE = true;
    return false;
  }

  // 只有自上次“尝试刷新”后有新计费调用才刷新（2026-12-26 起免费余额查询不占 --max 名额，但也不空转）；
  // 失败后没有新消费也不再反复查，避免把熔断计数吃掉。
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
