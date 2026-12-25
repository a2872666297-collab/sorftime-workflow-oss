// fulfillment-economics.mjs — 履约成本占售价的判断基准（2026-12-09 建）
//
// 为什么这个文件：
//   程序算得出履约费，但说不出"这个占比算不算高"。行业上对这条线有比较一致的口径，
//   以前只散在报告文案和 rules 的阈值里，还写错过一次（用过 30%，行业口径是 25% 警戒）。
//   费率表本身在 economics/amazon-fulfillment-2026.mjs，这里只放判断基准，不复述费率。
//
// 三条铁律：
//   1. 这里是行业口径，不是平台规则。平台只规定"怎么收钱"，不规定"占比多少算高"。
//   2. 区间只给判断用，不进一票否决；要不要降级/剔除由调用方决定。
//   3. 数字会随平台费率调整漂移，到期复核（见 freshness.mjs 的 fulfillmentEconomics 项）。
//
// 核实日期：2026-12-09（平台费率口径 + 行业对"配送费占售价"的常见区间）

export const FULFILLMENT_ECONOMICS_AS_OF = '2026-12-09';
export const FULFILLMENT_ECONOMICS_VERSION = 1;

/**
 * 配送费占售价的档位（自定线，来自行业口径，不是平台规则）。
 * 判据用"分摊后每单的履约费 ÷ 实际成交价"，不是 ÷ 标价。
 */
export const FULFILLMENT_SHARE_BANDS = Object.freeze([
  {max: 0.15, tier: 'healthy', label: '健康', note: '15% 以内：运费不构成压力'},
  {max: 0.25, tier: 'watch', label: '正常', note: '15–25%：常见区间，定价撑得住就行'},
  {max: 0.3, tier: 'high', label: '偏高', note: '25–30%：要么提价，要么换履约方式，要么换品'},
  {max: Infinity, tier: 'blocker', label: '不适合', note: '30% 以上：这个品基本不适合走 FBA'},
]);

/** 价格带对占比的要求不同：低价带要更严（同样 $7 运费，$15 的货和 $45 的货是两回事） */
export const PRICE_BAND_STRICTNESS = Object.freeze([
  {maxPrice: 20, comfortableMax: 0.2, note: '低价带：物流最好压到 20% 以内'},
  {maxPrice: 50, comfortableMax: 0.25, note: '中价带：25% 左右是常见区间'},
  {maxPrice: Infinity, comfortableMax: 0.3, note: '高价带：可以承受 30% 去换时效和服务'},
]);

/**
 * 判一个品的履约费占比落在哪档。
 * @param {number} share 履约费 ÷ 成交价（0–1 的小数）
 * @returns {{ok:boolean, tier:string|null, label:string, note:string, share?:number}}
 */
export function judgeFulfillmentShare(share) {
  const s = Number(share);
  if (!Number.isFinite(s) || s < 0) {
    return {ok: false, tier: null, label: '判不了', note: '履约费或售价缺一个，算不出占比'};
  }
  const band = FULFILLMENT_SHARE_BANDS.find((b) => s <= b.max);
  return {ok: true, tier: band.tier, label: band.label, note: band.note, share: Math.round(s * 1000) / 1000};
}

/**
 * 包装尺寸/重量分段（2026 美国站口径，有效期至 2027-01-14）。
 * 费率档位表不在这里抄：用 economics/amazon-fulfillment-2026.mjs 按官方规则算。
 */
export const FBA_SIZE_TIERS = Object.freeze({
  asOf: '2026-12-09',
  effectiveThrough: '2027-01-14',
  smallStandard: {longestIn: 15, medianIn: 12, shortestIn: 0.75, maxLb: 1},
  largeStandard: {longestIn: 18, medianIn: 14, shortestIn: 8, maxLb: 20},
  dimWeight: {divisor: 139, minHeightIn: 2, note: '发货重量取实重与体积重的较大值'},
  oversizeNote: '超过大号标准（20 磅或 18×14×8 英寸）就是大件，另用一张价目表',
});
