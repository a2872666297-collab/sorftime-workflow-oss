// amazon-fulfillment-2026.mjs — 美国站 FBA 配送费：按 2026 官方规则算，不用近似档位表。
//
// 与 amazon-fee-schedule.mjs 的 fulfillmentFor 的区别：
//   后者是按实重查的一张近似表（实测会比官方规则低报 $1.3–1.9），保留只为兼容旧调用；
//   本模块按官方规则走完四步：
//     ① 按包装尺寸+重量定尺寸分段（小号标准 / 大号标准）；
//     ② 计费重 = max(实重, 体积重)；体积重 = 长×宽×高(英寸) ÷ 139，高度不足 2 英寸按 2 英寸；
//     ③ 查 2026 价目表（非旺季 / 旺季 2026-10-15 至 2027-01-14 两张）；
//     ④ 2026-04-17 起叠加 3.5% 燃油与物流附加费。
//
// 价目按 2026 年美国站官方公开规则：
//   配送费表 + 体积重与尺寸分段规则（见下方 SOURCES 各项 note）
//
// 边界（不装作会算）：
//   - 价目是"大号标准尺寸、售价 $10–$50、非服装"这一档；服装、低价商品、超大件另有表，本模块不算；
//   - 小号标准尺寸的旺季价本次没抄录 → peak 返回 null 并写 missing，不用非旺季价冒充；
//   - 尺寸/重量缺任一项就算不出分段与体积重，返回 null + missing，不用假设值填。
import {toDate} from './date-parse.mjs';

const IN_PER_CM = 1 / 2.54;
const LB_PER_KG = 2.2046226218;

export const FULFILLMENT_VERSION = '2026.11-1';

export const SOURCES = {
  feeTable: {
    note: '美国站配送费表（2026 年，zh-CN 公开页）',
  },
  dimWeight: {
    note: '发货重量取实重与体积重的大者；体积重 = 长×宽×高(英寸)÷139，高度最低 2 英寸；成套按整套包装尺寸',
  },
  surcharge: {
    ref: '3.5% 燃油和物流附加费',
    effectiveFrom: '2026-04-17',
    note: '价目表不含该附加费，按下单日叠加',
  },
  peak: {
    from: '2026-10-15',
    to: '2027-01-14',
    note: '旺季配送费窗口（美国站 2026 年假日季）',
  },
};

/** 大号标准尺寸、售价 $10–$50、非服装：非旺季 / 旺季 */
export const LARGE_STANDARD_2026 = [
  {maxLb: 0.25, nonPeak: 3.73, peak: 3.97},
  {maxLb: 0.5, nonPeak: 3.95, peak: 4.21},
  {maxLb: 0.75, nonPeak: 4.2, peak: 4.48},
  {maxLb: 1.0, nonPeak: 4.6, peak: 4.89},
  {maxLb: 1.25, nonPeak: 5.04, peak: 5.34},
  {maxLb: 1.5, nonPeak: 5.42, peak: 5.73},
  {maxLb: 1.75, nonPeak: 5.57, peak: 5.89},
  {maxLb: 2.0, nonPeak: 5.82, peak: 6.15},
  {maxLb: 2.25, nonPeak: 5.92, peak: 6.29},
  {maxLb: 2.5, nonPeak: 6.1, peak: 6.49},
  {maxLb: 2.75, nonPeak: 6.26, peak: 6.66},
  {maxLb: 3.0, nonPeak: 6.67, peak: 7.08},
];

/** 3–20 磅：起步价 + 超出 3 磅每 4 盎司加收 */
export const LARGE_STANDARD_OVER_3 = {
  maxLb: 20,
  baseNonPeak: 6.97,
  basePeak: 7.51,
  per4oz: 0.08,
};

/** 小号标准尺寸（≤15×12×0.75 英寸、≤16 盎司）：只抄了非旺季价，旺季价留空 */
export const SMALL_STANDARD_2026 = [
  {maxLb: 2 / 16, nonPeak: 3.32},
  {maxLb: 4 / 16, nonPeak: 3.42},
  {maxLb: 6 / 16, nonPeak: 3.45},
  {maxLb: 8 / 16, nonPeak: 3.54},
  {maxLb: 10 / 16, nonPeak: 3.68},
  {maxLb: 12 / 16, nonPeak: 3.78},
  {maxLb: 14 / 16, nonPeak: 3.91},
  {maxLb: 16 / 16, nonPeak: 3.96},
];

const round2 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const round3 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);

export function cmToInches(dimsCm) {
  if (!Array.isArray(dimsCm) || dimsCm.length !== 3) return null;
  const out = dimsCm.map((v) => Number(v));
  if (out.some((v) => !Number.isFinite(v) || v <= 0)) return null;
  return out.map((v) => v * IN_PER_CM);
}

export function kgToLb(kg) {
  const v = Number(kg);
  return Number.isFinite(v) && v > 0 ? v * LB_PER_KG : null;
}

/**
 * 体积重与发货重量。高度不足 2 英寸按 2 英寸（官方规则）。
 * @returns {{dimWeightLb:number|null, shippingWeightLb:number|null, heightUsedIn:number|null, basis:string, missing:string[]}}
 */
export function shippingWeight({actualWeightLb = null, dimsIn = null, dimsCm = null} = {}) {
  const dims = dimsIn ?? cmToInches(dimsCm);
  const actual = Number(actualWeightLb);
  const missing = [];
  if (!Number.isFinite(actual) || actual <= 0) missing.push('weightLb');
  if (!dims) {
    return {
      dimWeightLb: null,
      shippingWeightLb: Number.isFinite(actual) && actual > 0 ? round3(actual) : null,
      heightUsedIn: null,
      basis: '缺包装尺寸：只按实重，体积重未核（泡货会低报）',
      missing: [...missing, 'dimsIn'],
    };
  }
  const [l, w, hRaw] = dims;
  const h = Math.max(hRaw, 2);
  const dimWeight = (l * w * h) / 139;
  const shipping = Math.max(actual || 0, dimWeight);
  return {
    dimWeightLb: round3(dimWeight),
    shippingWeightLb: round3(shipping),
    heightUsedIn: round3(h),
    basis: dimWeight > (actual || 0) ? '体积重大于实重，按体积重计费（泡货）' : '实重大于体积重，按实重计费',
    missing,
  };
}

/** 尺寸分段：小号标准 / 大号标准 / 其他（本模块不算其他） */
export function sizeTier({dimsIn, weightLb} = {}) {
  if (!dimsIn) return {tier: null, basis: '缺包装尺寸，无法定尺寸分段', missing: ['dimsIn']};
  const [l, w, h] = dimsIn;
  const [longest, median, shortest] = [l, w, h].sort((a, b) => b - a);
  if (longest <= 15 && median <= 12 && shortest <= 0.75 && weightLb <= 1) {
    return {
      tier: 'small-standard',
      basis: `最长边 ${round2(longest)} ≤ 15、次长边 ${round2(median)} ≤ 12、最短边 ${round2(shortest)} ≤ 0.75 英寸且 ≤ 1 磅`,
      missing: [],
    };
  }
  if (longest <= 18 && median <= 14 && shortest <= 8 && weightLb <= 20) {
    return {
      tier: 'large-standard',
      basis: `最长边 ${round2(longest)} ≤ 18、次长边 ${round2(median)} ≤ 14、最短边 ${round2(shortest)} ≤ 8 英寸且 ≤ 20 磅`,
      missing: [],
    };
  }
  return {
    tier: 'other',
    basis: `超出小号/大号标准尺寸（${round2(longest)}×${round2(median)}×${round2(shortest)} 英寸，${round2(weightLb)} 磅）`,
    missing: [],
  };
}

/** 大号标准尺寸价目（3 磅以内查档，3–20 磅按起步价+4 盎司加收） */
export function largeStandardFee(weightLb, window = 'non-peak') {
  const w = Number(weightLb);
  if (!Number.isFinite(w) || w <= 0) return null;
  if (w <= 3) {
    const hit = LARGE_STANDARD_2026.find((row) => w <= row.maxLb + 1e-9);
    if (!hit) return null;
    return window === 'peak' ? hit.peak : hit.nonPeak;
  }
  if (w > LARGE_STANDARD_OVER_3.maxLb) return null;
  const base = window === 'peak' ? LARGE_STANDARD_OVER_3.basePeak : LARGE_STANDARD_OVER_3.baseNonPeak;
  const increments = Math.ceil((w - 3) / 0.25 - 1e-9);
  return round2(base + increments * LARGE_STANDARD_OVER_3.per4oz);
}

/** 小号标准尺寸价目（只到 1 磅；旺季未录 → null） */
export function smallStandardFee(weightLb, window = 'non-peak') {
  const w = Number(weightLb);
  if (!Number.isFinite(w) || w <= 0) return null;
  if (w > 1) return null;
  if (window === 'peak') return null;
  const hit = SMALL_STANDARD_2026.find((row) => w <= row.maxLb + 1e-9);
  return hit ? hit.nonPeak : null;
}

/** 是否旺季窗口（美国站 2026-10-15 至 2027-01-14，按 UTC 日界） */
export function isPeakWindow(date = new Date()) {
  const d = toDate(date);
  const from = new Date('2026-10-15T00:00:00Z');
  const to = new Date('2027-01-14T23:59:59.999Z');
  return d >= from && d <= to;
}

/** 是否已到 3.5% 附加费生效日 */
export function hasSurcharge(date = new Date()) {
  return toDate(date) >= new Date('2026-04-17T00:00:00Z');
}

/**
 * 算一个 ASIN（或一个包装）的 FBA 配送费。
 *
 * @param {object} p
 * @param {number} [p.weightLb] 实重（磅）；与 weightKg 二选一
 * @param {number} [p.weightKg] 实重（公斤）
 * @param {number[]} [p.dimsCm] 包装尺寸（厘米，长宽高任意顺序）
 * @param {number[]} [p.dimsIn] 包装尺寸（英寸）
 * @param {'small-standard'|'large-standard'} [p.tier] 显式尺寸分段；缺尺寸时用它兜底
 * @param {number} [p.salePrice] 售价（美元）——只用于校验 $10–$50 价目档
 * @param {string} [p.category] 类目；服装价目不同，本模块不算
 * @param {string|Date} [p.date] 下单日（默认今天）——决定旺季与附加费
 * @param {'peak'|'non-peak'} [p.window] 强制价格窗口（测试/复算用）
 * @param {boolean} [p.applySurcharge=true] 是否叠加 3.5%
 */
export function amazonFulfillment2026(p = {}) {
  const {
    weightLb = null,
    weightKg = null,
    dimsCm = null,
    dimsIn = null,
    tier: tierOverride = null,
    salePrice = null,
    category = null,
    date = null,
    window: windowOverride = null,
    applySurcharge = true,
  } = p;
  const warnings = [];
  const missing = [];
  const actualWeightLb =
    Number.isFinite(Number(weightLb)) && Number(weightLb) > 0 ? Number(weightLb) : kgToLb(weightKg);
  const actualDimsIn = dimsIn ?? cmToInches(dimsCm);

  if (actualWeightLb === null) missing.push('weightLb');
  const ship = shippingWeight({actualWeightLb, dimsIn: actualDimsIn});
  if (!actualDimsIn) {
    missing.push('dimsIn');
    warnings.push('缺包装尺寸：体积重没算，泡货的配送费会被低报');
  }

  let tier = tierOverride;
  let tierBasis;
  if (actualDimsIn && actualWeightLb !== null) {
    const t = sizeTier({dimsIn: actualDimsIn, weightLb: actualWeightLb});
    tier = t.tier;
    tierBasis = t.basis;
    if (t.tier === 'other') {
      return {
        version: FULFILLMENT_VERSION,
        ok: false,
        tier: 'other',
        tierBasis,
        feeUsd: null,
        missing: ['超出大小号标准尺寸，需另一张价目表'],
        warnings,
        source: SOURCES.feeTable,
        ruleBasis: ship.basis,
      };
    }
  } else if (tierOverride) {
    tierBasis = `调用方指定尺寸分段 ${tierOverride}（缺尺寸，未按规则核）`;
    warnings.push('尺寸分段由调用方指定，未按包装尺寸核验');
  } else {
    tierBasis = '缺包装尺寸且未指定分段';
    return {
      version: FULFILLMENT_VERSION,
      ok: false,
      tier: null,
      tierBasis,
      feeUsd: null,
      missing: [...new Set([...missing, '尺寸分段'])],
      warnings,
      source: SOURCES.feeTable,
      ruleBasis: ship.basis,
    };
  }

  const window = windowOverride ?? (isPeakWindow(date ?? new Date()) ? 'peak' : 'non-peak');
  const shippingLb = ship.shippingWeightLb ?? actualWeightLb;
  // 小号标准的价目只到 16 盎司。体积重把它顶过 1 磅时，按大号标准收费（不能用小号表硬套）。
  if (tier === 'small-standard' && shippingLb > 1) {
    warnings.push(`体积重 ${round3(shippingLb)} 磅超过小号标准 1 磅，按大号标准计费`);
    tier = 'large-standard';
    tierBasis = `${tierBasis}；但发货重量 ${round3(shippingLb)} 磅 > 1 磅，改按大号标准`;
  }
  let baseFee = null;
  if (tier === 'large-standard') baseFee = largeStandardFee(shippingLb, window);
  else if (tier === 'small-standard') baseFee = smallStandardFee(shippingLb, window);

  if (baseFee === null) {
    missing.push(tier === 'small-standard' ? '小号标准尺寸旺季价（本次未录）' : '尺寸分段/重量超表');
    return {
      version: FULFILLMENT_VERSION,
      ok: false,
      tier,
      tierBasis,
      window,
      shippingWeightLb: round3(shippingLb),
      dimWeightLb: ship.dimWeightLb,
      actualWeightLb: round3(actualWeightLb),
      feeUsd: null,
      missing,
      warnings,
      source: SOURCES.feeTable,
      ruleBasis: ship.basis,
    };
  }

  // 价目档校验：$10–$50、非服装。超档不重算，只标出来。
  if (salePrice !== null && salePrice !== undefined) {
    const price = Number(salePrice);
    if (Number.isFinite(price) && (price < 10 || price > 50)) {
      warnings.push(`售价 $${price} 不在本价目档（$10–$50），实际费用需按对应价目表重算`);
    }
  }
  if (category && /apparel|clothing|服装/i.test(String(category))) {
    warnings.push('服装类目价目表不同（含低价服装档），本模块未实现，结果仅供参考');
  }

  const surchargeApplies = applySurcharge && hasSurcharge(date ?? new Date());
  const surchargeUsd = surchargeApplies ? round2(baseFee * 0.035) : 0;
  const feeUsd = round2(baseFee + surchargeUsd);

  return {
    version: FULFILLMENT_VERSION,
    ok: true,
    tier,
    tierBasis,
    window,
    actualWeightLb: round3(actualWeightLb),
    dimWeightLb: ship.dimWeightLb,
    shippingWeightLb: round3(shippingLb),
    heightUsedIn: ship.heightUsedIn,
    weightBasis: ship.basis,
    baseFeeUsd: baseFee,
    surchargePct: surchargeApplies ? 3.5 : 0,
    surchargeUsd,
    feeUsd,
    breakdown: [
      {
        item: window === 'peak' ? '旺季配送费' : '非旺季配送费',
        usd: baseFee,
        basis: `${tier} / ${round3(shippingLb)} 磅`,
      },
      ...(surchargeApplies ? [{item: '燃油与物流附加费 3.5%', usd: surchargeUsd, basis: SOURCES.surcharge.note}] : []),
    ],
    missing,
    warnings,
    source: SOURCES.feeTable,
    ruleBasis: ship.basis,
    confidence: actualDimsIn && !tierOverride ? 'official-rule' : 'official-rule-partial',
    assumptions: {
      priceBand: '$10–$50、非服装',
      peakWindow: `${SOURCES.peak.from} 至 ${SOURCES.peak.to}`,
      surchargeFrom: SOURCES.surcharge.effectiveFrom,
      note: '最终以卖家后台收入计算器为准',
    },
  };
}
