// scan-counts.mjs — 方向词数 / 类目数的默认口径（2026-12-23 用户定调：按预算自动算）
//
// 以前不传参就隐藏收窄成 20 个方向词 + 30 个类目，卖家以为"扫了一轮"，其实只看了很小一块。
// 现在：方向词数按本轮积分预算**估算**（自定线，--seeds 可覆盖），类目数默认 100（实际验多少由
// run-discovery 按预算 40% 截断并打印）。手写的 --directions 不再被 seeds 截断。
// 注意：15% 只是"用多少预算估词数"，不是方向词阶段的花费上限——真正的兜底是 --max 调用上限和 credit-budget 守卫。
// 全部是自定线，不是平台规则；日志会写清怎么算出来的。

export const SCAN_DEFAULTS = Object.freeze({
  seedsShare: 0.15, // 估算词数时，方向词扫描按本轮积分预算的 15% 折算（类目验证另占 40%，其余留给专利/广告/算账）
  seedsMin: 20, // 再小的预算也至少扫 20 个词（少于此等于没扫）；预算太小时会超出 15% 份额，日志会写明
  seedsMax: 120, // 封顶：词太多只会把预算摊薄，不如把类目验深
  marketsDefault: 100,
});

/** 显式参数一律以卖家给的为准：0 / 负数 / 非数字不是"没给"，直接报错，不回落更宽口径 */
function givenOrThrow(v, name) {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`--${name} 要正整数（给了 ${v}）：不回落更宽的默认口径`);
  return Math.trunc(n);
}

/**
 * 算这一轮的方向词数 / 类目数。
 * @param {{creditBudget?:number, indexMaxPages?:number, perPageCredits?:number,
 *          seedsArg?:number|null, marketsArg?:number|null}} input
 * @returns {{seeds:number, markets:number, seedsWhy:string, marketsWhy:string}}
 */
export function resolveScanCounts({
  creditBudget = 0,
  indexMaxPages = 3,
  perPageCredits = 2,
  seedsArg = null,
  marketsArg = null,
} = {}) {
  const perWord = Math.max(1, Number(indexMaxPages) || 3) * Math.max(0.1, Number(perPageCredits) || 2);
  const seedsGiven = givenOrThrow(seedsArg, 'seeds');
  const marketsGiven = givenOrThrow(marketsArg, 'markets');
  const budget = Number(creditBudget);
  const unlimited = !(budget > 0); // --credit-budget=0 在蓝海里是"不设限"
  const auto = unlimited ? SCAN_DEFAULTS.seedsMax : Math.floor((budget * SCAN_DEFAULTS.seedsShare) / perWord);
  const seedsAuto = Math.min(SCAN_DEFAULTS.seedsMax, Math.max(SCAN_DEFAULTS.seedsMin, auto));
  const seeds = seedsGiven !== null ? seedsGiven : seedsAuto;
  const markets = marketsGiven !== null ? marketsGiven : SCAN_DEFAULTS.marketsDefault;
  const seedsWhy =
    seedsGiven !== null
      ? `方向词 ${seeds} 个（你显式给了 --seeds）`
      : unlimited
        ? `方向词 ${seeds} 个（--credit-budget=0 不设限，取上限 ${SCAN_DEFAULTS.seedsMax}；--seeds 可改）`
        : auto < SCAN_DEFAULTS.seedsMin
          ? `方向词 ${seeds} 个（预算 ${budget} 积分偏小：按 ${SCAN_DEFAULTS.seedsShare * 100}% 只够 ${auto} 个，这里按下限 ${SCAN_DEFAULTS.seedsMin} 个扫、约需 ${SCAN_DEFAULTS.seedsMin * perWord} 积分，会超出 ${SCAN_DEFAULTS.seedsShare * 100}% 份额；--seeds 可改）`
          : `方向词 ${seeds} 个（按预算 ${budget} 积分的 ${SCAN_DEFAULTS.seedsShare * 100}% ÷ 每词约 ${perWord} 积分估算，夹在 ${SCAN_DEFAULTS.seedsMin}–${SCAN_DEFAULTS.seedsMax} 之间；--seeds 可改）`;
  const marketsWhy =
    marketsGiven !== null
      ? `类目上限 ${markets} 个（你显式给了 --markets）`
      : `类目上限 ${markets} 个（默认 ${SCAN_DEFAULTS.marketsDefault}，实际验多少按预算 40% 截断；--markets 可改）`;
  return {seeds, markets, seedsWhy, marketsWhy};
}

/**
 * 方向词清单：手写的（--directions）全用，不截断；程序生成的按 seeds 截。
 * @param {{dirs?:string[], seeds?:number, explicit?:boolean}} input
 */
export function directionList({dirs = [], seeds = 0, explicit = false} = {}) {
  const list = (Array.isArray(dirs) ? dirs : []).map((w) => String(w)).filter(Boolean);
  if (!list.length) return [];
  return explicit ? list : list.slice(0, Math.max(0, Math.trunc(Number(seeds) || 0)));
}
