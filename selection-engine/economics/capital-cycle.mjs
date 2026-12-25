// capital-cycle.mjs — 资金占用与回本周期（纯函数）：第一批货要压多少钱、几个月回本、钱被压多久。
//
// 职责：现有算账到"单件毛利 / 广告费 / 备货量"为止（unit-economics.mjs、restock-plan.mjs），
// 回答不了精铺卖家真正缺的东西——**现金**。同样 8 元单件净利，压 3 个月和压 3 周是两个生意；
// 一次上 15 个品，先要排的是钱够不够，而不是毛利好不好看。
//
// 口径（写死在这里，报告里逐条重复，避免"回本"各说各话）：
//   首单占用 cashRequiredUsd = 到岸成本 × 首批数量 + 广告测试预算（到岸成本与数量必须同一单位：整包价 × 整包数）
//   月净利   monthlyNetProfit = 单件净利 × 月销预估
//   回本周期 paybackMonths    = 首单占用 ÷ 月净利（月净利 ≤ 0 → null：不存在回本）
//   现金周期 cashCycleDays    = 生产 + 头程 + 仓内 + 回款（钱被压住的时间，不是回本周期）
//
// 与已有模块的关系（能复用就复用，不重复造轮子）：
//   - 到岸成本 = 货值 + 头程 + 关税，算法在 economics/supply-join.mjs 的 estimateLandedCost，
//     本模块只把它当入参；也接受 {value, source, basis} 把来源带下来（沿用 inputs.mjs 的字段约定）。
//   - 备货周期 / 头程天数在 economics/restock-plan.mjs（LOGISTICS_DAYS），用 transitDaysFromChannel() 直接取。
//   - 回款链路在 knowledge/planning-lead-times.mjs（CASH_CYCLE：DD+7 解冻 + 14 天双周结算 + 银行 1–5 天），
//     用 settlementDaysFromPolicy() 直接取；**不默认塞一个 17 天**——缺就标"未计"。
//
// 纪律：缺输入 → 该分项 null 或"未计"，warnings 点名，basis 写清原因；绝不用 0 冒充；任何入参都不抛异常。

import {num} from '../platforms/core/schema.mjs';
import {CASH_CYCLE} from '../knowledge/planning-lead-times.mjs';
import {LOGISTICS_DAYS} from './restock-plan.mjs';

export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
export const round1 = (v) => (isNum(v) ? Math.round(v * 10) / 10 : null);
export const round2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
/** 金额展示：$1,234.56；缺值写"缺"，绝不印 $0 冒充真数 */
export function usd(v) {
  if (!isNum(v)) return '缺';
  const sign = v < 0 ? '-' : '';
  const [int, frac] = Math.abs(v).toFixed(2).split('.');
  return `${sign}$${int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac}`;
}
// 入参允许 {value|amount, source, basis}（和 inputs.mjs 的字段约定一致），裸数字照样收
export const unwrap = (raw) =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw.value ?? raw.amount) : raw;
export const provenanceOf = (raw) =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? {source: raw.source ?? null, basis: raw.basis ?? null}
    : {source: null, basis: null};
/**
 * 读一个数值入参。
 * 读不出 / 越界 → given:false，由调用方决定进 missing 还是 unaccounted；这里只负责写"为什么"。
 * -1、''、'N/A' 这类哨兵值由 schema.num 归一成 null，不会静默流进模型。
 */
export function readNumber(raw, {label, key, warnings, positiveOnly = false, allowNegative = false}) {
  const inner = unwrap(raw);
  const n = num(inner);
  const prov = provenanceOf(raw);
  const present = raw !== null && raw !== undefined && raw !== '';
  if (n === null) {
    if (present) {
      warnings.push(
        `${label}（${key}）传了 ${JSON.stringify(inner)}，按"未采到/无效值"处理：-1、空串这类哨兵不是真实数字`,
      );
    }
    return {given: false, value: null, ...prov};
  }
  if (positiveOnly && !(n > 0)) {
    warnings.push(`${label}（${key}）= ${n} 不成立（必须 > 0），按缺失处理`);
    return {given: false, value: null, ...prov};
  }
  if (!allowNegative && n < 0) {
    warnings.push(`${label}（${key}）= ${n} 是负数，按缺失处理`);
    return {given: false, value: null, ...prov};
  }
  return {given: true, value: n, ...prov};
}
/** 现金周期的四段（顺序就是报告里的展示顺序） */
export const DAY_PARTS = Object.freeze([
  {key: 'productionDays', label: '生产'},
  {key: 'transitDays', label: '头程'},
  {key: 'stockDays', label: '仓内'},
  {key: 'settlementDays', label: '回款'},
]);
export const DAY_KEYS = new Set(DAY_PARTS.map((p) => p.key));
/** 输入字段的中文名（missing / unaccounted 在报告里要能直接读） */
export const INPUT_LABELS = Object.freeze({
  unitCost: '单件到岸成本',
  firstOrderQty: '首批件数',
  adTestBudget: '广告测试预算',
  price: '售价',
  netProfitPerUnit: '单件净利',
  monthlyUnits: '月销预估',
  productionDays: '生产天数',
  transitDays: '头程天数',
  stockDays: '仓内天数',
  settlementDays: '回款天数',
});
/**
 * 回款周期参考值：从 knowledge/planning-lead-times.mjs 的 CASH_CYCLE 推出来，不在这里另立一套口径。
 * 典型的 17 天 = 送达后 7 天解冻 + 14 天结算的一半（平均 7 天对齐）+ 银行 3 天；
 * 保守的 26 天 = 7 + 14 + 银行上限 5（知识库 caveat 里"按 26 天上限留缓冲"的那个数）。
 *
 * 为什么要这个函数：回款周期是唯一一个"不查知识库就会算成 14 天"的数——直接写 14 会少压半个月现金。
 * 但本模块**不替调用方默认**：要算现金周期，就把返回的 value 显式传给 capitalCycle。
 *
 * @param {{conservative?: boolean}} [options] conservative=true 取上限（旺季/新账号留缓冲）
 */
export function settlementDaysFromPolicy({conservative = false} = {}) {
  const c = CASH_CYCLE;
  const value = conservative
    ? c.reserveDaysAfterDelivery + c.disbursementCycleDays + c.bankTransferDays.max
    : c.reserveDaysAfterDelivery + c.disbursementCycleDays / 2 + c.bankTransferDays.typical;
  return {
    value: Math.round(value),
    conservative,
    components: {
      reserveDaysAfterDelivery: c.reserveDaysAfterDelivery,
      disbursementCycleDays: c.disbursementCycleDays,
      bankTransferDays: {min: c.bankTransferDays.min, max: c.bankTransferDays.max, typical: c.bankTransferDays.typical},
    },
    level: c.level,
    basis: c.basis,
    caveat: c.caveat,
  };
}
/**
 * 头程天数参考值：直接读 economics/restock-plan.mjs 的 LOGISTICS_DAYS，取区间中值。
 * 中值是我们取的近似（低值/高值都照实返回），不是实测——要精确就用货代给的天数。
 *
 * @param {keyof LOGISTICS_DAYS} [channel='海运普船']
 */
export function transitDaysFromChannel(channel = '海运普船') {
  const row = LOGISTICS_DAYS[channel];
  if (!row) {
    // restock-plan 的 planRestock 在这里是 throw；本模块是纯查表，按仓库纪律"不抛异常、缺就 null"
    return {
      ok: false,
      value: null,
      low: null,
      high: null,
      channel,
      note: `物流方式只认 ${Object.keys(LOGISTICS_DAYS).join(' / ')}，收到 ${JSON.stringify(channel)}：头程天数按缺失处理`,
    };
  }
  const value = Math.round((row.low + row.high) / 2);
  return {
    ok: true,
    value,
    low: row.low,
    high: row.high,
    channel,
    note: row.note,
    basis: `${channel} ${row.low}–${row.high} 天取中值 ${value} 天（价目/时效来自 economics/restock-plan.mjs 的 LOGISTICS_DAYS；中值是我们取的近似，不是实测）`,
  };
}

function readCapitalInputs(p, warnings, unaccounted) {
  // ── 一、读入参（读不出/越界的警告由 readNumber 写） ──
  const unitCost = readNumber(p.unitCost, {label: '单件到岸成本', key: 'unitCost', warnings, positiveOnly: true});
  const qtyRaw = readNumber(p.firstOrderQty, {label: '首批件数', key: 'firstOrderQty', warnings});
  const adBudget = readNumber(p.adTestBudget, {label: '广告测试预算', key: 'adTestBudget', warnings});
  const price = readNumber(p.price, {label: '售价', key: 'price', warnings, positiveOnly: true});
  const netPerUnit = readNumber(p.netProfitPerUnit, {
    label: '单件净利',
    key: 'netProfitPerUnit',
    warnings,
    allowNegative: true,
  });
  const monthlyUnits = readNumber(p.monthlyUnits, {label: '月销预估', key: 'monthlyUnits', warnings});

  // 件数只认整数：0.5 件不存在，给了就四舍五入并说明（不静默改数）
  let firstQty = qtyRaw.value;
  if (qtyRaw.given && !Number.isInteger(firstQty)) {
    const rounded = Math.round(firstQty);
    warnings.push(`首批件数（firstOrderQty）= ${firstQty} 不是整数：按 ${rounded} 件算（件数没有半件）`);
    firstQty = rounded;
  }

  const dayValues = {};
  const cycleMissing = [];
  for (const part of DAY_PARTS) {
    const r = readNumber(p[part.key], {label: `${part.label}天数`, key: part.key, warnings});
    dayValues[part.key] = r.given ? round1(r.value) : null;
    if (!r.given) {
      cycleMissing.push(part.key);
      unaccounted.push(part.key);
    }
  }
  return {unitCost, qtyRaw, adBudget, price, netPerUnit, monthlyUnits, firstQty, dayValues, cycleMissing};
}

function collectCapitalGaps(parsed, absent, {missing, warnings, unaccounted}) {
  const {unitCost, qtyRaw, adBudget, price, netPerUnit, monthlyUnits, firstQty, dayValues} = parsed;
  // ── 二、缺什么就点名（必填 → missing；可缺 → 未计，但要说清后果） ──
  if (!unitCost.given) {
    missing.push('unitCost');
    if (absent('unitCost')) {
      warnings.push(
        '没给单件到岸成本（unitCost）：首单占用算不出——到岸成本 = 货值 + 头程 + 关税，可用 economics/supply-join.mjs 的 estimateLandedCost 结果直接传入',
      );
    }
  }
  if (!qtyRaw.given || firstQty === 0) {
    missing.push('firstOrderQty');
    if (absent('firstOrderQty')) {
      warnings.push('没给首批件数（firstOrderQty）：首单占用算不出——件数按预算和备货计划由调用方给，本模块不猜');
    } else if (qtyRaw.given && firstQty === 0) {
      warnings.push('首批件数为 0：没有首单可算，不拿广告预算单独冒充"首单占用"——确认是不是漏传了件数');
    }
  }
  if (!adBudget.given) {
    unaccounted.push('adTestBudget');
    warnings.push(
      absent('adTestBudget')
        ? '没给广告测试预算（adTestBudget）：首单占用只算货款，广告投入未计——新品期这笔钱通常跑不掉（未计 ≠ 不花）'
        : '广告测试预算用不上（原因见上一条）：首单占用只算货款，广告投入未计——未计 ≠ 不花',
    );
  }
  if (!price.given) {
    warnings.push('没给售价（price）：不影响首单占用与回本的计算，但做不了"净利不能超过售价"的口径自检');
  }
  if (!netPerUnit.given) {
    missing.push('netProfitPerUnit');
    warnings.push(
      '没给单件净利（netProfitPerUnit）：回本周期算不出——先跑 computeUnitEconomics 拿广告后 netProfit，毛利不是净利，别拿毛利顶',
    );
  }
  if (!monthlyUnits.given) {
    missing.push('monthlyUnits');
    warnings.push('没给月销预估（monthlyUnits）：月净利算不出，回本周期跟着算不出——按完整月口径给，不要用"本月至今"');
  }
  for (const part of DAY_PARTS) {
    if (dayValues[part.key] !== null) continue;
    if (absent(part.key)) {
      warnings.push(`没给${part.label}天数（${part.key}）：现金周期里的"${part.label}"未计，不按 0 天算`);
    } else {
      warnings.push(`${part.label}天数（${part.key}）用不上：现金周期里的"${part.label}"未计（原因见上一条）`);
    }
  }
}

function computeCapitalCore(parsed, {warnings, missing}) {
  const {unitCost, adBudget, price, netPerUnit, monthlyUnits, firstQty, dayValues} = parsed;
  // ── 三、首单占用 ──
  const goodsCostUsd = unitCost.given && firstQty !== null ? round2(unitCost.value * firstQty) : null;
  const cashRequiredUsd =
    goodsCostUsd !== null && firstQty > 0 ? round2(goodsCostUsd + (adBudget.given ? adBudget.value : 0)) : null;

  // ── 四、月净利与回本周期 ──
  const monthlyNetProfitUsd =
    netPerUnit.given && monthlyUnits.given ? round2(netPerUnit.value * monthlyUnits.value) : null;
  let paybackMonths = null;
  if (cashRequiredUsd !== null && monthlyNetProfitUsd !== null) {
    if (monthlyNetProfitUsd > 0) {
      paybackMonths = round2(cashRequiredUsd / monthlyNetProfitUsd);
    } else {
      const why = netPerUnit.given && netPerUnit.value <= 0 ? '单件净利 ≤ 0' : '月销预估为 0';
      warnings.push(
        `月净利 ${usd(monthlyNetProfitUsd)} ≤ 0（${why}）：不存在回本周期，不给 0 个月这种假数——先把净利做正`,
      );
    }
  }
  // 口径自检：净利不可能高过售价（高过说明成本链或币种错位）
  if (netPerUnit.given && price.given && netPerUnit.value > price.value) {
    warnings.push(
      `单件净利 ${usd(netPerUnit.value)} 高于售价 ${usd(price.value)}：口径对不上（净利最多等于售价），首单占用与回本都要重核`,
    );
  }

  // ── 五、现金周期（缺项按缺项算：只加已知的，缺的标"未计"） ──
  const knownDays = DAY_PARTS.filter((part) => dayValues[part.key] !== null);
  const cashCycleDays = knownDays.length ? round1(knownDays.reduce((sum, part) => sum + dayValues[part.key], 0)) : null;
  if (!knownDays.length) {
    for (const key of DAY_KEYS) if (!missing.includes(key)) missing.push(key);
    warnings.push('生产/头程/仓内/回款四个天数都缺：现金周期算不出（不拿 0 天冒充"不用压钱"）');
  }
  return {goodsCostUsd, cashRequiredUsd, monthlyNetProfitUsd, paybackMonths, cashCycleDays};
}

function buildCapitalBasis(parsed) {
  const {adBudget, dayValues, unitCost, firstQty, qtyRaw} = parsed;
  // ── 六、口径说明（报告里逐条照抄，读者不用猜每个数怎么来的） ──
  const basis = [
    '首单占用 = 到岸成本 × 首批数量 + 广告测试预算（到岸成本与数量必须同一单位：多件装按整包算，就整包价 × 整包数）；到岸成本 = 货值 + 头程 + 关税（口径同 economics/supply-join.mjs 的 estimateLandedCost）',
    '回本周期 = 首单占用 ÷ 月净利；月净利 = 单件净利 × 月销预估（单件净利用广告后净利，不用毛利；月销用完整月，不用"本月至今"）',
    '现金周期 = 生产 + 头程 + 仓内 + 回款；它衡量的是钱被压住多久，不是回本周期——两个数不能互相顶替',
  ];
  if (adBudget.given) {
    basis.push(`广告测试预算 ${usd(adBudget.value)} 计入首单占用：它是新品期的广告投入，不是单件成本，别混进单件净利`);
  } else {
    basis.push('广告测试预算未计：首单占用只含货款，新品期广告投入要另外加（未给不等于不用花）');
  }
  if (dayValues.settlementDays !== null) {
    basis.push(
      `回款 ${dayValues.settlementDays} 天按调用方口径计入；平台回款实际分三段（送达后 7 天解冻 + 14 天双周结算 + 银行 1–5 个工作日），可用 settlementDaysFromPolicy() 直接取知识库口径`,
    );
  } else {
    basis.push(
      '回款周期未计：现金周期只算到货进仓，钱回到账上还要再等——知识库口径典型 17 天、上限 26 天（knowledge/planning-lead-times.mjs）',
    );
  }
  if (unitCost.source || unitCost.basis) {
    basis.push(`单件到岸成本来源：${unitCost.source ?? '未标注'}${unitCost.basis ? `（${unitCost.basis}）` : ''}`);
  }
  if (firstQty === 0 && qtyRaw.given)
    basis.push('首批件数为 0：没有货要压，不算首单占用（广告预算也不单独当首单占用）');
  basis.push('只算第一单的现金占用；后续补货、在途库存、退货压款、平台费结算周期另算（要就按同一函数逐批算）');
  return basis;
}

/**
 * 首单资金占用、回本周期、现金周期。
 *
 * @param {object} [input]
 * @param {number|{value?:number, amount?:number, source?:string, basis?:string}} input.unitCost 到岸成本单价（货值+头程+关税；必填，必须 > 0）。**单位 = 一个销售单位**：多件装 listing 的到岸成本按整包算，这里就传整包价
 * @param {number|{value?:number, source?:string, basis?:string}} input.firstOrderQty 首批数量（必填）。**单位必须与 unitCost 相同**：unitCost 是整包价就传整包数（不是散件数），两者不同单位会按倍率算错现金；本模块不猜件数
 * @param {number} [input.adTestBudget] 新品期广告测试预算（可缺；缺了标"未计"，不按 0 当"不打广告"）
 * @param {number} [input.price] 售价（只用于"净利不能超过售价"的自检与展示）
 * @param {number} [input.netProfitPerUnit] 单件净利（广告后净利，不是毛利；可缺，可负）
 * @param {number} [input.monthlyUnits] 月销预估（完整月口径，不是"本月至今"；可缺）
 * @param {number} [input.productionDays] 生产周期（天；可缺）
 * @param {number} [input.transitDays] 头程运输（天；可缺，可用 transitDaysFromChannel() 取）
 * @param {number} [input.stockDays] 仓内可售天数（到仓后卖完要多久；可缺）
 * @param {number} [input.settlementDays] 平台回款周期（天；可缺，可用 settlementDaysFromPolicy() 取）
 * @returns {{
 *   ok: boolean,
 *   currency: string,
 *   cashRequiredUsd: number|null,
 *   paybackMonths: number|null,
 *   cashCycleDays: number|null,
 *   cashCycleComplete: boolean,
 *   components: object,
 *   basis: string[],
 *   warnings: string[],
 *   missing: string[],
 *   unaccounted: string[],
 * }}
 *   ok 只表示"首单占用算出来了"；回本周期与现金周期各自独立（null + warnings），不拖累 ok。
 *   missing = 让某个主结果算不出的输入 key；unaccounted = 没给、因此按"未计"处理的输入 key。
 */
export function capitalCycle(input = {}) {
  const warnings = [];
  const missing = [];
  const unaccounted = [];
  const p = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {};
  if (p !== input) warnings.push('input 不是对象（或为数组），按"全部输入缺失"处理');

  const absent = (key) => p[key] === null || p[key] === undefined || p[key] === '';

  // ── 一、读入参（读不出/越界的警告由 readNumber 写） ──
  const parsed = readCapitalInputs(p, warnings, unaccounted);
  const {unitCost, qtyRaw, adBudget, price, netPerUnit, monthlyUnits, firstQty, dayValues, cycleMissing} = parsed;

  // ── 二、缺什么就点名（必填 → missing；可缺 → 未计，但要说清后果） ──
  collectCapitalGaps(parsed, absent, {missing, warnings, unaccounted});

  const {goodsCostUsd, cashRequiredUsd, monthlyNetProfitUsd, paybackMonths, cashCycleDays} = computeCapitalCore(
    parsed,
    {warnings, missing},
  );

  // ── 六、口径说明（报告里逐条照抄，读者不用猜每个数怎么来的） ──
  const basis = buildCapitalBasis(parsed);

  return {
    ok: cashRequiredUsd !== null,
    currency: 'USD',
    cashRequiredUsd,
    paybackMonths,
    cashCycleDays,
    cashCycleComplete: cycleMissing.length === 0,
    components: {
      unitCost: unitCost.given ? round2(unitCost.value) : null,
      firstOrderQty: qtyRaw.given ? firstQty : null,
      goodsCostUsd,
      adTestBudgetUsd: adBudget.given ? round2(adBudget.value) : null,
      price: price.given ? round2(price.value) : null,
      netProfitPerUnit: netPerUnit.given ? round2(netPerUnit.value) : null,
      monthlyUnits: monthlyUnits.given ? round2(monthlyUnits.value) : null,
      monthlyNetProfitUsd,
      productionDays: dayValues.productionDays,
      transitDays: dayValues.transitDays,
      stockDays: dayValues.stockDays,
      settlementDays: dayValues.settlementDays,
    },
    basis,
    warnings,
    missing,
    unaccounted,
  };
}

/**
 * 资金结论的展示行（给报告直接 push 进 Markdown 用）：中文、金额 $ 格式、月保留一位小数。
 *
 * @param {ReturnType<typeof capitalCycle>} result
 * @returns {string[]}
 */
export function capitalLines(result) {
  if (!result || typeof result !== 'object' || !result.components) {
    return ['资金与回本：没有可展示的测算结果（capitalCycle 没跑或返回空），不拿 0 凑数'];
  }
  const c = result.components;
  const L = [];
  const has = (v) => isNum(v);

  // 一、首单占用
  if (has(result.cashRequiredUsd)) {
    const parts = [`货款 ${usd(c.goodsCostUsd)}`];
    if (has(c.adTestBudgetUsd)) {
      parts.push(`广告测试 ${usd(c.adTestBudgetUsd)}`);
      L.push(`首单占用：${usd(result.cashRequiredUsd)}（${parts.join(' + ')}）`);
    } else {
      L.push(`首单占用：${usd(result.cashRequiredUsd)}（${parts.join(' + ')}；广告测试未计）`);
    }
  } else if (c.firstOrderQty === 0) {
    L.push('首单占用：算不出（首批件数为 0，没有货要压）');
  } else {
    const lack = (result.missing ?? [])
      .filter((k) => k === 'unitCost' || k === 'firstOrderQty')
      .map((k) => INPUT_LABELS[k]);
    L.push(`首单占用：算不出（${lack.length ? `缺${lack.join('、')}` : '输入不全'}）`);
  }

  // 二、回本周期（月保留一位小数）
  if (has(result.paybackMonths)) {
    L.push(`回本周期：${result.paybackMonths.toFixed(1)} 个月（月净利 ${usd(c.monthlyNetProfitUsd)}）`);
  } else if (!has(result.cashRequiredUsd)) {
    L.push('回本周期：算不出（首单占用还没算出来）');
  } else if (!has(c.monthlyNetProfitUsd)) {
    L.push('回本周期：算不出（缺单件净利或月销预估）');
  } else {
    L.push(`回本周期：算不出（月净利 ${usd(c.monthlyNetProfitUsd)} ≤ 0，不存在回本周期）`);
  }

  // 三、现金周期（缺项照实写"未计"，不拿 0 天补齐）
  const known = DAY_PARTS.filter((part) => has(c[part.key]));
  const unknownLabels = DAY_PARTS.filter((part) => !has(c[part.key])).map((part) => part.label);
  if (has(result.cashCycleDays)) {
    const partsText = known.map((part) => `${part.label} ${c[part.key]}`).join(' + ');
    L.push(
      `现金周期：${result.cashCycleDays} 天（${partsText}${unknownLabels.length ? `；${unknownLabels.join('、')}未计，实际只会更长` : ''}）`,
    );
  } else {
    L.push('现金周期：算不出（生产/头程/仓内/回款天数都缺）');
  }

  // 四、未计项（天数已在上一行点名，这里只列其他）
  const otherUnaccounted = (result.unaccounted ?? []).filter((k) => !DAY_KEYS.has(k));
  if (otherUnaccounted.length) {
    const labels = otherUnaccounted.map((k) => INPUT_LABELS[k] ?? k);
    L.push(`未计：${labels.join('、')}——上面的数字不含这些，实际要压的钱更多、回本更慢`);
  }

  // 五、口径（一条讲清三个公式，细节看 result.basis）
  L.push(
    '口径：首单占用 = 到岸成本 × 首批数量（两者必须同单位）+ 广告测试预算；回本周期 = 首单占用 ÷ 月净利；现金周期 = 生产 + 头程 + 仓内 + 回款（压钱时间，不是回本周期）',
  );
  return L;
}
