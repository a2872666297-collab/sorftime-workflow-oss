// entry-weight-gate.mjs — 蓝海入口的重量门按头程计费重判（2026-12-22 用户定调）。
// 入口不再只拿称重（weight_g）过门：头程按 max(实重, 长×宽×高 cm ÷ 6000) 计费。
// 三围来自同一次 product_detail 的 package_size_cm，不增加调用；缺三围 → 没法证明 ≤ 上限，待核不放行。
import {chargeableWeight, dimWeightKgFromCm} from '../../economics/chargeable-weight.mjs';

export const ENTRY_WEIGHT_DIVISOR = 6000;

const dimsOf = (dimsCm) => {
  if (!Array.isArray(dimsCm) || dimsCm.length !== 3) return null;
  const nums = dimsCm.map(Number);
  return nums.every((n) => Number.isFinite(n) && n > 0) ? nums : null;
};

/**
 * @param {{weightKg?:number|null, dimsCm?:number[]|null, maxWeightKg?:number|null, divisor?:number}} [p]
 * @returns {{status:'pass'|'over'|'dims-unknown'|'weight-unknown', actualWeightKg:number|null, dimWeightKg:number|null,
 *   chargeableWeightKg:number|null, dimsCm:number[]|null, bulkyLight:boolean, tags?:string[], reason?:string}}
 */
export function entryWeightGate({
  weightKg = null,
  dimsCm = null,
  maxWeightKg = null,
  divisor = ENTRY_WEIGHT_DIVISOR,
} = {}) {
  const dims = dimsOf(dimsCm);
  const actual = Number(weightKg);
  const actualOk = Number.isFinite(actual) && actual > 0;
  const cw = chargeableWeight({actualWeightKg: actualOk ? actual : null, dimsCm: dims, divisor});
  const detail = {
    actualWeightKg: actualOk ? cw.actualWeightKg : null,
    dimWeightKg: cw.dimWeightKg,
    // 缺三围时 chargeableWeight 只回了实重；那不能冒充"计费重算过了"，这里统一记缺。
    chargeableWeightKg: !actualOk || cw.dimWeightKg === null ? null : cw.chargeableWeightKg,
    dimsCm: dims,
    bulkyLight: actualOk && cw.bulkyLight,
  };
  const max = Number(maxWeightKg);
  // 空重量不能被 chargeableWeight 当成"没有实重，只按体积重"而 fail-open。
  if (!actualOk) return {...detail, status: 'weight-unknown', reason: '重量没取到，不能证明 ≤ 上限'};
  // 实重已经超线：不管有没有三围都已能判超重，不能让缺尺寸把它盖成待核。
  if (actual > max) {
    return {
      ...detail,
      status: 'over',
      tags: [
        `weightKg=${detail.actualWeightKg}`,
        ...(detail.dimWeightKg === null ? [] : [`dimWeightKg=${detail.dimWeightKg}`]),
        ...(detail.chargeableWeightKg === null ? [] : [`chargeableWeightKg=${detail.chargeableWeightKg}`]),
      ],
    };
  }
  if (cw.dimWeightKg === null) {
    return {...detail, status: 'dims-unknown', reason: '缺包装尺寸，算不出体积重/计费重，不能证明 ≤ 上限'};
  }
  // 用未舍入的体积重判边界：round3 会把 1.00033kg 抹成 1kg 漏过去。
  if (Math.max(actual, dimWeightKgFromCm(dims, divisor)) > max) {
    return {
      ...detail,
      status: 'over',
      tags: [
        `weightKg=${detail.actualWeightKg}`,
        `dimWeightKg=${detail.dimWeightKg}`,
        `chargeableWeightKg=${detail.chargeableWeightKg}`,
      ],
    };
  }
  return {...detail, status: 'pass'};
}
