// freight-rates.mjs — 头程：唯一的一张渠道表（时效 + 每公斤参考价 + 计费规则）。
//
// 2026-11-26 合并了三套互相打架的头程单价：
//   economics/config.mjs（海运 2.2 USD/kg、空派 9.5 USD/kg）、
//   platforms/ali1688/config.mjs（拼箱 6.5 元/kg、空运 28、快递 55）、
//   economics/chargeable-weight.mjs（普船海派 7.5–20 元/kg、海卡 600–900 元/方）。
// 三个地方三个数（海运 6.5 / 15.8 / 7.5–20 元/kg），算出来的到岸成本对不上。现在只认这里。
//
// 时效：公司已发布推文《今年旺季，你的货备对了吗？》配图口径（series/amazon/refs/heisui-article/formulas.md）。
// 单价：**没有一条是核实过的**。普船的 7.5–20 元/kg 来自公开货代报价整理（2024 价目表下限、2026 报价上限），
//       空派/快递是旧 config 的经验值；快船没查到可靠公开价，留 null。下单前必须用货代报价覆盖（quoteCnyPerKg）。
// 计费重由 chargeable-weight.mjs 算（实重与体积重 ÷6000 取大），这里只乘单价。
// 汇率（2026-12-11 接实时）：不给 cnyPerUsd 时走 config 的实时口径——实时快照优先，
// 取不到才回落固定假设；报告里能查到这次用的是哪一种。
import {cnyPerUsdNow} from './config.mjs';

const round = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export const FREIGHT_VERSION = '2026.11-1';

/** 头程渠道。days = 全程时效（天）；price = 每公斤人民币参考价 [低, 高] 或 null（没查到） */
export const FREIGHT_CHANNELS = Object.freeze({
  海运快船: {
    days: [15, 23],
    priceCnyPerKg: null,
    minChargeCny: 350,
    docsFeeCny: 120,
    note: '美森/以星，核心爆款主力库存；没查到可靠公开价，必须用货代报价',
  },
  海运普船: {
    days: [25, 45],
    priceCnyPerKg: [7.5, 20],
    minChargeCny: 350,
    docsFeeCny: 120,
    note: '大件低货值基础库存；公开货代报价整理（2024 价目表下限 7.5、2026 报价上限 20），未核实',
  },
  空派专线: {
    days: [7, 15],
    priceCnyPerKg: [28, 28],
    minChargeCny: 150,
    docsFeeCny: 120,
    note: '小批量紧急补货；28 是旧 config 的经验值，没查到公开报价区间，未核实',
  },
  商业快递: {
    days: [3, 7],
    priceCnyPerKg: [55, 55],
    minChargeCny: 80,
    docsFeeCny: 0,
    note: '断货救急，成本最高；55 是旧 config 的经验值，没查到公开报价区间，未核实',
  },
});

export const FREIGHT_CHANNEL_NAMES = Object.freeze(Object.keys(FREIGHT_CHANNELS));

/** 物流时效（给备货计划用）：[最快, 最慢] 天 */
export function transitDays(channel) {
  const c = FREIGHT_CHANNELS[channel];
  return c ? [...c.days] : null;
}

/**
 * 单件头程（人民币 + 美元区间）。
 * @param {object} p
 * @param {number} p.chargeableWeightKg 计费重（kg）
 * @param {string} [p.channel='海运普船']
 * @param {number} [p.quoteCnyPerKg] 货代报价（元/kg），给了就以它为准（仍标 config）
 * @param {number} [p.cnyPerUsd] 显式汇率（每 1 美元兑多少人民币）；不给就用实时汇率，没有实时汇率就算不出
 * @param {number} [p.textile] 纺织品加价（普船常见 +2 元/kg，只在没给报价时叠加）
 * @returns {object|null} 缺重量或该渠道没有单价 → null + missing
 */
export function freightPerUnit({
  chargeableWeightKg = null,
  channel = '海运普船',
  quoteCnyPerKg = null,
  cnyPerUsd = null,
  textile = false,
} = {}) {
  const c = FREIGHT_CHANNELS[channel];
  if (!c) throw new Error(`未知头程渠道: ${channel}（可选 ${FREIGHT_CHANNEL_NAMES.join(' / ')}）`);
  const kg = num(chargeableWeightKg);
  if (kg === null || kg <= 0)
    return {ok: false, channel, missing: ['chargeableWeightKg'], note: '没有计费重，头程算不出'};

  let low;
  let high;
  let basis;
  if (num(quoteCnyPerKg) !== null) {
    low = high = num(quoteCnyPerKg);
    basis = `货代报价 ${low} 元/kg × 计费重 ${round(kg, 3)}kg（${channel}）`;
  } else {
    if (!c.priceCnyPerKg) {
      return {
        ok: false,
        channel,
        weightKg: round(kg, 3),
        missing: ['priceCnyPerKg'],
        note: `${channel} 没有可用的参考单价：${c.note}`,
      };
    }
    const extra = textile ? 2 : 0;
    low = c.priceCnyPerKg[0] + extra;
    high = c.priceCnyPerKg[1] + extra;
    basis = `${channel} ${low}–${high} 元/kg（未核实的参考价）× 计费重 ${round(kg, 3)}kg，取中值`;
  }
  const fxRes = cnyPerUsdNow(num(cnyPerUsd));
  const fx = fxRes.value;
  // 必须联网（2026-12-11 用户定调）：没有实时汇率就不折美元，宁可算不出，也不拿旧假设顶
  if (fx === null)
    return {
      ok: false,
      channel,
      weightKg: round(kg, 3),
      missing: ['cnyPerUsd'],
      note: '没有实时汇率：头程折不出美元，要联网重跑',
    };
  const perUnitCny = {low: round(low * kg, 2), high: round(high * kg, 2), mid: round(((low + high) / 2) * kg, 2)};
  return {
    ok: true,
    channel,
    days: [...c.days],
    weightKg: round(kg, 3),
    priceCnyPerKg: {low, high, mid: round((low + high) / 2, 2)},
    perUnitCny,
    perUnitUsd: {
      low: round(perUnitCny.low / fx, 4),
      high: round(perUnitCny.high / fx, 4),
      mid: round(perUnitCny.mid / fx, 4),
    },
    fx: {cnyPerUsd: fx, source: fxRes.live ? 'live' : 'config', date: fxRes.date, live: fxRes.live, basis: fxRes.basis},
    basis,
    source: 'config',
    status: num(quoteCnyPerKg) !== null ? '待核' : low === high ? '待核' : 'approx',
    configVersion: FREIGHT_VERSION,
  };
}

/**
 * 整票摊到单件（给批量到岸成本用）：整票运费 = max(单价 × 计费重 × 件数, 最低收费)，再加文件费摊分。
 * @returns {{ok:boolean, totalCny:{low,high,mid}|null, perUnitCny:{low,high,mid}|null, perUnitUsd:{low,high,mid}|null, missing:string[]}}
 */
export function freightForShipment({
  chargeableWeightKg = null,
  quantity = null,
  channel = '海运普船',
  quoteCnyPerKg = null,
  cnyPerUsd = null,
  textile = false,
} = {}) {
  const c = FREIGHT_CHANNELS[channel];
  if (!c) throw new Error(`未知头程渠道: ${channel}（可选 ${FREIGHT_CHANNEL_NAMES.join(' / ')}）`);
  const qty = num(quantity);
  if (qty === null || qty <= 0)
    return {ok: false, missing: ['quantity'], channel, totalCny: null, perUnitCny: null, perUnitUsd: null};
  const unit = freightPerUnit({chargeableWeightKg, channel, quoteCnyPerKg, cnyPerUsd, textile});
  if (!unit.ok) return {...unit, totalCny: null, perUnitCny: null, perUnitUsd: null};
  const sum = (k) => {
    const raw = unit.priceCnyPerKg[k] * unit.weightKg * qty;
    return Math.max(raw, c.minChargeCny);
  };
  const perUnit = (k) => round((sum(k) + c.docsFeeCny) / qty, 2);
  const fx = unit.fx.cnyPerUsd;
  return {
    ok: true,
    channel,
    days: unit.days,
    weightKg: unit.weightKg,
    quantity: qty,
    priceCnyPerKg: unit.priceCnyPerKg,
    minChargeCny: c.minChargeCny,
    docsFeeCny: c.docsFeeCny,
    totalCny: {
      low: round(sum('low') + c.docsFeeCny, 2),
      high: round(sum('high') + c.docsFeeCny, 2),
      mid: round(sum('mid') + c.docsFeeCny, 2),
    },
    perUnitCny: {low: perUnit('low'), high: perUnit('high'), mid: perUnit('mid')},
    perUnitUsd: {
      low: round(perUnit('low') / fx, 4),
      high: round(perUnit('high') / fx, 4),
      mid: round(perUnit('mid') / fx, 4),
    },
    basis: `${unit.basis}；整票取 max(运费, 最低收费 ${c.minChargeCny} 元) + 文件费 ${c.docsFeeCny} 元/票，再摊到 ${qty} 件（组）`,
    source: unit.source,
    status: unit.status,
    configVersion: FREIGHT_VERSION,
  };
}
