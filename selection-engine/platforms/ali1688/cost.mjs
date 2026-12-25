// ali1688/cost.mjs — 采购 → 到岸成本估算
//
// 原则：
//   1. 1688 报价是阶梯区间，本模块**不取中位数**。区间进来，区间出去（lowCny/highCny）。
//   2. 双币：所有金额同时给 CNY 与 USD；汇率来源必须标 source（config=我们的假设）。
//   3. 缺输入就缺输出：重量/尺寸没给 → 到岸成本 null + missing，不填 0。
//   4. 头程走 economics/freight-rates.mjs（计费重 = 实重与体积重取大；整票最低收费与文件费摊到单件）；
//      关税给税号时走 economics/duty-us.mjs 的官方分层，不给就按 config 的 0（=未计）。
//   5. 起订量占用资金 = 起订量 × 单价（货款）+ 整票头程，分开展示。
//   6. 单位口径：这里的"件"调用方自己定（单件或一整包）；supply-join 把多件装按整包传进来。
import {num} from '../core/schema.mjs';
import {SUPPLY_ASSUMPTIONS} from './config.mjs';
import {chargeableWeight} from '../../economics/chargeable-weight.mjs';
import {FREIGHT_CHANNELS, FREIGHT_VERSION, freightForShipment} from '../../economics/freight-rates.mjs';
import {dutyLayersUS} from '../../economics/duty-us.mjs';
// 汇率（2026-12-11 起必须联网）：没显式给就取实时快照；没有实时汇率就到岸成本算不出，不拿旧假设顶
import {cnyPerUsdNow} from '../../economics/config.mjs';

const round4 = (v) => (v === null || v === undefined || Number.isNaN(v) ? null : Math.round(v * 10000) / 10000);

/**
 * 汇率解析：接受 7.2 或 {usdCny:7.2, source:'config'}。
 * 非法汇率直接抛错——算错币种比算不出更糟。
 */
export function resolveExchangeRate(input) {
  // 没显式给 → 走实时汇率（程序启动时 ensureFx() 拿的快照）；没有实时汇率就返回"算不出"。
  // 显式给数（含测试里的 7.2）行为不变，仍标 source:'config'。
  if (input === undefined || input === null) {
    const now = cnyPerUsdNow();
    return {usdCny: now.value, source: now.live ? 'live' : 'none', asOf: now.date, note: now.basis, live: now.live};
  }
  const raw = input;
  const rateCny = typeof raw === 'object' && raw !== null ? num(raw.usdCny ?? raw.rate) : num(raw);
  if (rateCny === null || rateCny <= 0) {
    throw new Error(`exchangeRate 非法: ${JSON.stringify(raw)}（应为每 1 美元兑多少人民币的正数）`);
  }
  return {
    usdCny: rateCny,
    source: (typeof raw === 'object' && raw !== null && raw.source) || 'config',
    asOf: (typeof raw === 'object' && raw !== null && raw.asOf) || null,
    note: (typeof raw === 'object' && raw !== null && raw.note) || '调用方显式给的汇率（不是实时汇率）',
  };
}

/**
 * 单价归一化：数字 / {min,max} / {low,high} → {lowCny, highCny, isRange}
 * 0 / 负数 / null → null（没采到，不是免费）
 */
function normalizeUnitPrice(unitPriceCny) {
  let low = null;
  let high = null;
  if (typeof unitPriceCny === 'number') {
    low = unitPriceCny;
    high = unitPriceCny;
  } else if (unitPriceCny && typeof unitPriceCny === 'object') {
    low = num(unitPriceCny.min ?? unitPriceCny.low ?? unitPriceCny.lowCny);
    high = num(unitPriceCny.max ?? unitPriceCny.high ?? unitPriceCny.highCny);
    if (low === null && high !== null) low = high;
    if (high === null && low !== null) high = low;
  }
  if (low === null || high === null || low <= 0 || high <= 0) return null;
  if (low > high) [low, high] = [high, low];
  return {lowCny: low, highCny: high, isRange: low !== high};
}

/**
 * 到岸成本估算。
 *
 * @param {object} input
 * @param {number|{min:number,max:number}} input.unitPriceCny 采购单价（CNY/件）；必须是确定数字，不允许"代表值"
 * @param {number} input.moq 起订量（件）
 * @param {number|null} [input.weightKg] 实重（kg）；与 dimsCm 至少给一个
 * @param {number[]|null} [input.dimsCm] 包装尺寸（厘米），给了就按计费重（实重与体积重取大）
 * @param {string} [input.channel='海运普船'] 头程渠道（见 economics/freight-rates.mjs）
 * @param {number|null} [input.quoteCnyPerKg] 货代报价（元/kg），给了就以它为准
 * @param {boolean} [input.textile] 纺织品加价
 * @param {number|{usdCny:number,source?:string}} [input.exchangeRate] 每 1 美元兑多少人民币
 * @param {number} [input.quantity] 本次测算的采购量，默认 = moq
 * @param {object} [input.config] 覆盖假设（默认 SUPPLY_ASSUMPTIONS）
 * @param {string} [input.priceBasis] 价格口径：'own-offer' / 'search-listing' / 'similar-listing'
 * @param {{hts?:string,origin?:string,date?:string,baseRatePct?:number}|null} [input.duty] 关税：给税号走官方分层
 * @returns {object} 到岸成本明细；ok=false 时 missing 说明缺什么
 */
export function estimateLandedCost(input = {}) {
  const {
    unitPriceCny,
    moq,
    weightKg = null,
    dimsCm = null,
    channel = '海运普船',
    quoteCnyPerKg = null,
    textile = false,
    exchangeRate,
    quantity,
    // 注意：默认 null（不是 SUPPLY_ASSUMPTIONS）。默认值直接塞 config 的话，
    // 下面 resolveExchangeRate 永远拿到一个显式汇率，实时汇率就永远进不来（2026-12-11 接线时踩到）。
    config = null,
    priceBasis = 'unspecified',
    duty = null,
  } = input;

  if (!FREIGHT_CHANNELS[channel]) {
    throw new Error(`channel 不支持: ${channel}（可选 ${Object.keys(FREIGHT_CHANNELS).join(' / ')}）`);
  }
  const assumptions = config ?? SUPPLY_ASSUMPTIONS;
  // 优先级：显式 exchangeRate > 显式传入的 config.exchangeRate > 实时汇率
  const fx = resolveExchangeRate(exchangeRate ?? (config ? config.exchangeRate : undefined));
  // 必须联网（2026-12-11 用户定调）：没有实时汇率就到岸成本算不出，不拿旧假设顶
  if (fx.usdCny === null) {
    return {
      ok: false,
      missing: ['exchangeRate'],
      exchangeRate: fx,
      notes: ['没有实时汇率：到岸成本折不出美元，这项算不出，要联网重跑'],
    };
  }

  const missing = [];
  const unit = normalizeUnitPrice(unitPriceCny);
  if (unit === null) missing.push('unitPriceCny');

  const moqN = num(moq);
  if (moqN === null || moqN <= 0) missing.push('moq');
  const qty = num(quantity) ?? moqN;
  if (qty === null || qty <= 0) missing.push('quantity');

  const cw = chargeableWeight({actualWeightKg: num(weightKg), dimsCm});
  if (cw.chargeableWeightKg === null) missing.push('weightKg');

  // 关税：显式传入 > config 给了税号 > config 的旧费率（默认 0 = 未计，不是免税）
  const dutyInput = duty ?? (config?.duty?.hts ? {hts: config.duty.hts, origin: config.duty.origin, date: null} : null);
  const dutyRec = dutyInput
    ? dutyLayersUS({
        hts: dutyInput.hts,
        origin: dutyInput.origin ?? 'CN',
        date: dutyInput.date ?? null,
        baseRatePct: dutyInput.baseRatePct,
        live: dutyInput.live ?? null,
        unitValueUsd: unit && Number(fx.usdCny) > 0 ? (unit.lowCny + unit.highCny) / 2 / fx.usdCny : null,
      })
    : null;
  let dutyRate = num(config?.duty?.rate ?? 0) ?? 0;
  let dutyPartial = false;
  if (dutyRec && dutyRec.totalPct !== null) {
    dutyRate = dutyRec.totalPct / 100;
  } else if (dutyRec && Number(dutyRec.knownPct) > 0) {
    // 基础税率是复合条款/查不到，但 301、对华附加这些已知层不能当 0：按下限计并标 partial
    dutyRate = Number(dutyRec.knownPct) / 100;
    dutyPartial = true;
  }
  const dutyCalculated = Boolean(dutyRec && dutyRec.totalPct !== null);
  if (dutyRec && dutyRec.totalPct === null && !dutyPartial) missing.push('duty');

  const handlingPerUnit = num(config?.handling?.perUnitCny ?? 0) ?? 0;
  const lossRate = num(config?.loss?.rate ?? 0) ?? 0;

  const toUsd = (cny) => round4(cny / fx.usdCny);

  // ── 采购价 ─────────────────────────────────────────────────────────────
  const unitPrice = unit
    ? {
        lowCny: unit.lowCny,
        highCny: unit.highCny,
        lowUsd: toUsd(unit.lowCny),
        highUsd: toUsd(unit.highCny),
        isRange: unit.isRange,
        ...(unit.isRange ? {} : {unitPriceCny: unit.lowCny}),
        currency: 'CNY',
      }
    : null;

  // ── 头程（整票计费，再摊到单件）────────────────────────────────────────
  let freight = null;
  if (cw.chargeableWeightKg !== null && qty) {
    const f = freightForShipment({
      chargeableWeightKg: cw.chargeableWeightKg,
      quantity: qty,
      channel,
      quoteCnyPerKg,
      cnyPerUsd: fx.usdCny,
      textile,
    });
    if (!f.ok) {
      missing.push('freightPrice');
      freight = {
        channel,
        ok: false,
        weightKg: cw.chargeableWeightKg,
        actualWeightKg: cw.actualWeightKg,
        dimWeightKg: cw.dimWeightKg,
        chargeableWeightKg: cw.chargeableWeightKg,
        bulkyLight: cw.bulkyLight,
        weightBasis: cw.basis,
        note: f.note ?? '头程算不出',
        source: 'config',
        configVersion: FREIGHT_VERSION,
      };
    } else {
      freight = {
        ok: true,
        channel,
        method: channel,
        label: channel,
        days: f.days,
        transitDays: `${f.days[0]}-${f.days[1]}`,
        weightKg: f.weightKg,
        actualWeightKg: cw.actualWeightKg,
        dimWeightKg: cw.dimWeightKg,
        chargeableWeightKg: f.weightKg,
        bulkyLight: cw.bulkyLight,
        weightBasis: cw.basis,
        dimsCm: Array.isArray(dimsCm) ? dimsCm : null,
        priceCnyPerKg: f.priceCnyPerKg,
        quoteUsed: num(quoteCnyPerKg) !== null,
        minChargeCny: f.minChargeCny,
        docsFeeCny: f.docsFeeCny,
        docsPerUnitCny: round4(f.docsFeeCny / qty),
        totalCny: f.totalCny,
        totalUsd: {low: toUsd(f.totalCny.low), high: toUsd(f.totalCny.high), mid: toUsd(f.totalCny.mid)},
        // 区间 + 中值：单值字段（perUnitCny/perUnitUsd）取中值，方便只认一个数的下游
        rangeCny: f.perUnitCny,
        rangeUsd: f.perUnitUsd,
        perUnitCny: f.perUnitCny.mid,
        perUnitUsd: f.perUnitUsd.mid,
        source: 'config',
        status: f.status,
        note: `${f.basis}；${cw.basis}`,
        configVersion: FREIGHT_VERSION,
      };
    }
  }

  const dutyInfo = dutyRec
    ? {
        hts: dutyRec.hts,
        origin: dutyRec.origin,
        totalPct: dutyRec.totalPct,
        knownPct: dutyRec.knownPct ?? null,
        partial: dutyPartial,
        layers: dutyRec.layers,
        calculated: dutyCalculated,
        perUnitCny:
          unit && freight ? {low: round4(unit.lowCny * dutyRate), high: round4(unit.highCny * dutyRate)} : null,
        missing: dutyRec.missing,
        warnings: dutyRec.warnings,
        source: dutyRec.source,
        note: dutyRec.note,
      }
    : {
        hts: null,
        totalPct: round4(dutyRate * 100),
        calculated: false,
        layers: [],
        perUnitCny:
          unit && freight ? {low: round4(unit.lowCny * dutyRate), high: round4(unit.highCny * dutyRate)} : null,
        missing: [],
        warnings: ['没给税号：按 config 费率计（默认 0 = 未计关税，不是免税）'],
        note: config?.duty?.note ?? null,
      };

  // ── 到岸成本 = 采购价 + 头程 + 关税 + 杂费（头程有区间，所以下限配低价、上限配高价）────
  const canLand = unit !== null && freight?.ok;
  const landed = canLand
    ? {
        lowCny: round4(unit.lowCny * (1 + lossRate) + freight.rangeCny.low + dutyInfo.perUnitCny.low + handlingPerUnit),
        highCny: round4(
          unit.highCny * (1 + lossRate) + freight.rangeCny.high + dutyInfo.perUnitCny.high + handlingPerUnit,
        ),
        midCny: round4(
          ((unit.lowCny + unit.highCny) / 2) * (1 + lossRate) +
            freight.rangeCny.mid +
            (dutyInfo.perUnitCny.low + dutyInfo.perUnitCny.high) / 2 +
            handlingPerUnit,
        ),
      }
    : null;
  const landedCostPerUnit = landed
    ? {
        lowCny: landed.lowCny,
        highCny: landed.highCny,
        midCny: landed.midCny,
        lowUsd: toUsd(landed.lowCny),
        highUsd: toUsd(landed.highCny),
        midUsd: toUsd(landed.midCny),
        isRange: landed.lowCny !== landed.highCny,
        currency: 'CNY',
      }
    : null;

  // ── 起订量占用资金 ────────────────────────────────────────────────────
  const totalFreight = freight?.ok ? freight.totalCny : null;
  const moqCapital =
    unit !== null && moqN !== null && moqN > 0
      ? {
          moq: moqN,
          goodsLowCny: round4(unit.lowCny * moqN),
          goodsHighCny: round4(unit.highCny * moqN),
          goodsLowUsd: toUsd(unit.lowCny * moqN),
          goodsHighUsd: toUsd(unit.highCny * moqN),
          freightCny: totalFreight,
          freightUsd: totalFreight
            ? {low: toUsd(totalFreight.low), high: toUsd(totalFreight.high), mid: toUsd(totalFreight.mid)}
            : null,
          totalLowCny: totalFreight ? round4(unit.lowCny * moqN + totalFreight.low) : null,
          totalHighCny: totalFreight ? round4(unit.highCny * moqN + totalFreight.high) : null,
          note: 'goods* = 起订量 × 单价（压在货上的钱）；total* = 货款 + 整票头程（货到手还要付的钱）',
        }
      : null;

  const missingOut = [...new Set(missing)];
  return {
    ok: missingOut.length === 0 && landedCostPerUnit !== null,
    priceBasis,
    currency: {quote: 'CNY', display: ['CNY', 'USD']},
    exchangeRate: fx,
    quantity: qty,
    moq: moqN,
    unitPrice,
    freight,
    duty: dutyInfo,
    landedCostPerUnit,
    moqCapital,
    assumptions: {
      version: assumptions.version,
      channel,
      dutyRate: {
        value: round4(dutyRate * 100),
        unit: '%',
        source: dutyCalculated ? 'official' : 'config',
        note: dutyInfo.note,
      },
      handlingPerUnitCny: {value: handlingPerUnit, source: 'config'},
      lossRate: {value: lossRate, source: 'config'},
      chargeableWeight: {
        actualWeightKg: cw.actualWeightKg,
        dimWeightKg: cw.dimWeightKg,
        chargeableWeightKg: cw.chargeableWeightKg,
        basis: cw.basis,
      },
      note: '1688 报价是平台实测；头程单价、汇率、杂费是我们的假设（source:config 或 live）；关税给税号时按官方分层（source:official）',
    },
    missing: missingOut,
    notes: [
      '1688 阶梯价随采购量变：本结果按给定 quantity 取对应层单价，未取中位数',
      '到岸成本不含目的国 VAT/平台佣金/平台仓储，只含货款 + 头程 + 关税 + 杂费',
      '批发采购单价 ≠ 零售售价，不可直接相减当毛利',
    ],
  };
}
