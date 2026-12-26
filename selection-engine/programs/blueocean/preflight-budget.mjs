// preflight-budget.mjs — 开跑前余额预检：把本轮积分预算封顶在「账户余额 − 保留余量」（2026-12-26）
//
// 由来：2026-12-26 实跑暴露——未显式给 --credit-budget 时默认 15000，scan-counts 按它算出 112 个方向词；
// 但账户只有 9,031 积分，跑一半会被配额截停。开跑前免费查一次余额（common_usage_query，0 积分），
// 余额不够就封顶并把词数/类目数/调用上限一起拉低；余额取不到时保持原口径（不拦开跑）。

/** 启动时留在账上不动的保留余量（积分，自定线；防把余额花到 0 后连"--resume-run"都跑不动） */
export const BALANCE_RESERVE_CREDITS = 500;

/**
 * 纯函数：按余额决定本轮实际可用预算。
 * - requested <= 0（--credit-budget=0 不设限）：原样返回，不动；
 * - 余额取不到（null / NaN / 负数）：保持原预算；
 * - 余额 ≤ 保留线（扣掉保留线后可跑预算为 0）：budget=0、insufficient=true，调用方应拒绝开跑；
 * - 否则 budget = min(requested, floor(balance − reserve))；被封顶时 locked=true（后续不再自动抬预算）。
 *
 * @param {{requested:number, explicit?:boolean, balance?:number|null, reserve?:number}} input
 * @returns {{requested:number, explicit:boolean, balance:number|null, reserve:number, budget:number,
 *            cappedByBalance:boolean, locked:boolean, insufficient:boolean}}
 */
export function capBudgetByBalance({
  requested,
  explicit = false,
  balance = null,
  reserve = BALANCE_RESERVE_CREDITS,
} = {}) {
  const req = Number(requested);
  const bal = Number(balance);
  const balKnown = balance !== null && balance !== undefined && Number.isFinite(bal) && bal >= 0;
  const base = {
    requested: req,
    explicit: Boolean(explicit),
    balance: balKnown ? bal : null,
    reserve: Number(reserve),
    budget: req,
    cappedByBalance: false,
    locked: Boolean(explicit),
    insufficient: false,
  };
  if (!Number.isFinite(req) || req <= 0) return base;
  if (!balKnown) return base;
  const available = Math.max(0, Math.floor(bal - (Number(reserve) || 0)));
  if (available >= req) return base;
  return {...base, budget: available, cappedByBalance: true, locked: true, insufficient: available <= 0};
}
