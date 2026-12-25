// chargeable-weight.mjs — 头程计费重：实重与体积重取大（÷6000），标出泡货。单价在 freight-rates.mjs。
//
// 职责：头程按计费重算，不能只按实重×每公斤——纺织收纳篮这种"轻但占地"的货
// 会被低报一大截（一组 33.5×30×5cm 实重 1kg，体积重只有 0.84kg；反过来蓬松的布艺篮
// 实重 0.6kg、体积重 2.4kg，按实重算就少算四倍）。
//
// 计费重规则（货代通用）：计费重 = max(实重, 长×宽×高(厘米) ÷ 6000)。
// 本模块只算重量；每公斤单价、整票最低收费在 freight-rates.mjs（原来这里还有一套报价区间，2026-11-26 并过去了）。
const round3 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);

export const CHARGEABLE_VERSION = '2026.11-1';

/** 体积重（kg）：厘米尺寸 ÷ 6000 */
export function dimWeightKgFromCm(dimsCm, divisor = 6000) {
  if (!Array.isArray(dimsCm) || dimsCm.length !== 3) return null;
  const [l, w, h] = dimsCm.map(Number);
  if (![l, w, h].every((v) => Number.isFinite(v) && v > 0)) return null;
  return (l * w * h) / divisor;
}

/**
 * 计费重与泡货判断。
 * @returns {{actualWeightKg:number|null, dimWeightKg:number|null, chargeableWeightKg:number|null,
 *   cbm:number|null, densityKgPerCbm:number|null, bulkyLight:boolean, basis:string, missing:string[]}}
 */
export function chargeableWeight({actualWeightKg = null, dimsCm = null, divisor = 6000} = {}) {
  const actual = Number(actualWeightKg);
  const actualOk = Number.isFinite(actual) && actual > 0;
  const dim = dimWeightKgFromCm(dimsCm, divisor);
  const [l, w, h] = Array.isArray(dimsCm) ? dimsCm.map(Number) : [null, null, null];
  const cbm = [l, w, h].every((v) => Number.isFinite(v) && v > 0) ? (l * w * h) / 1e6 : null;
  const missing = [];
  if (!actualOk) missing.push('actualWeightKg');
  if (dim === null) missing.push('dimsCm');

  const chargeable = Math.max(actualOk ? actual : 0, dim ?? 0);
  if (!(chargeable > 0)) {
    return {
      actualWeightKg: null,
      dimWeightKg: dim,
      chargeableWeightKg: null,
      cbm: round3(cbm),
      densityKgPerCbm: null,
      bulkyLight: false,
      basis: '缺实重与包装尺寸，算不出计费重',
      missing,
    };
  }
  const bulkyLight = dim !== null && actualOk && dim > actual;
  let basis;
  if (!actualOk) {
    basis = `缺实重，按体积重 ${round3(dim)}kg 计费（泡货会低报）`;
  } else if (bulkyLight) {
    basis = `体积重 ${round3(dim)}kg 大于实重 ${round3(actual)}kg，按体积重计费（泡货）`;
  } else if (dim !== null) {
    basis = `实重 ${round3(actual)}kg 大于体积重 ${round3(dim)}kg，按实重计费`;
  } else {
    basis = `缺包装尺寸，只按实重 ${round3(actual)}kg（泡货会低报）`;
  }
  return {
    actualWeightKg: actualOk ? round3(actual) : null,
    dimWeightKg: round3(dim),
    chargeableWeightKg: round3(chargeable),
    cbm: round3(cbm),
    densityKgPerCbm: actualOk && cbm ? Math.round(actual / cbm) : null,
    bulkyLight,
    basis,
    missing,
  };
}
