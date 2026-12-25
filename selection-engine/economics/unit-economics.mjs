// unit-economics.mjs — 平台无关的单件经济模型（纯函数：不联网、不读文件、缺输入不抛错）。
//
// 口径（outputs 里每个数字的 formula 字段都重复一遍，避免"毛利/净利"各说各话）：
//   净收入 netRevenue      = 售价 × (1 − 退货率/100)                —— 退货退款后到手收入
//   佣金 referralFee       = 净收入 × 佣金率/100                    —— 退货退佣金（config.returns 假设）
//   额外变动费 extraFee    = 净收入 × extraVariablePct/100          —— 关税/达人佣金/交易手续费等
//   履约费 fulfillmentFee  = 履约费（FBA/WFS 单件，来自平台费率配置）
//   关税 dutyCost          = 进口关税/件（按税号分层算；未给按 0 计并警告"未计"）
//   退货成本 returnCost    = 退货率 × [售价×处理比例 + (1−可再售率)×(采购成本+头程)]
//   毛利额 grossProfit     = 净收入 − 采购成本 − 头程 − 关税 − 佣金 − 额外费 − 履约费 − 退货成本（广告前）
//   广告费 adCostPerUnit   = 售价 × 目标ACOS/100                    —— ACOS 口径 = 广告费/售价
//   净利额 netProfit       = 毛利额 − 广告费
//   毛利率 grossMarginPct  = 毛利额 / 净收入 × 100                  —— 收入口径（退货后）
//   净利率 netMarginPct    = 净利额 / 净收入 × 100
//   盈亏平衡ACOS           = 毛利额 / 售价 × 100                    —— 与平台 ACOS 同分母（售价）
//   盈亏平衡CPC            = 毛利额 × 购买转化率/100               —— 单件可承受广告费 × 点击→成交率
//   隐含ACOS               = CPC / (购买转化率/100 × 售价) × 100    —— 与 amazon/keyword.mjs deriveAcos 同式
//
// 纪律（docs/UPGRADE-SPEC.md §6）：
//   1) 缺数据 → 对应输出 null + missing 列出缺哪些输入，绝不用 0/默认值顶替；函数不抛错。
//   2) 退货率 0 由 schema.rate() 归一化为 null（"没采到"），所以本模型算不出"退货率按 0 的虚高净利"。
//   3) 购买转化率必须是"点击→成交"（sales_volume_90d/click_90d）；click_conversion_rate_90d 只作旁证，
//      见 docs/UPGRADE-SPEC.md §4.2 与 platforms/amazon/keyword.mjs derivePurchaseCvr()。
//   4) 每个输入带 source（mcp/config/derived）；每个输出 source 恒为 'derived'。

import {deriveAcosPct, derivePurchaseCvrPct} from './formulas.mjs';
import {num, pct, rate} from '../platforms/core/schema.mjs';
import {CONFIG, CONFIG_VERSION} from './config.mjs';
import {buildOfferInputs} from './inputs.mjs';

// official = 官方公开费率/税则（如 FBA 2026 价目、HTS 税率），比 config 硬、比 mcp 稳
export const SOURCE_SET = new Set(['mcp', 'config', 'derived', 'official']);
/** 输入字段的规范顺序（missing 列表按此排序，保证输出稳定可比对） */
export const FIELD_ORDER = [
  'price',
  'cogs',
  'cogsCurrency',
  'fxRate',
  'freight',
  'duty',
  'referralPct',
  'fulfillment',
  'returnRate',
  'targetAcosPct',
  'extraVariablePct',
  'cpc',
  'purchaseCvrPct',
  'targetDailyProfit',
  'upfrontCost',
  'projectedDailySales',
  'returnResellableRate',
  'returnHandlingPctOfPrice',
];
export const INPUT_NAMES = new Set(FIELD_ORDER);
/** 输入校验规则：不合法按"缺失"处理（不静默修正成 0） */
export const INPUT_RULES = {
  price: {parser: num, ok: (v) => v > 0, hint: '> 0'},
  cogs: {parser: num, ok: (v) => v >= 0, hint: '≥ 0'},
  fxRate: {parser: num, ok: (v) => v > 0, hint: '> 0（1 采购币种 = fxRate 售价币种）'},
  freight: {parser: num, ok: (v) => v >= 0, hint: '≥ 0'},
  duty: {parser: num, ok: (v) => v >= 0, hint: '≥ 0（进口关税/件；不给按 0 计并警告）'},
  referralPct: {parser: pct, ok: (v) => v >= 0 && v < 100, hint: '0–100'},
  fulfillment: {parser: num, ok: (v) => v >= 0, hint: '≥ 0'},
  returnRate: {parser: rate, ok: (v) => v > 0 && v < 100, hint: '0–100（0 视为未采到 → null）'},
  targetAcosPct: {parser: pct, ok: (v) => v >= 0 && v <= 500, hint: '0–500（>100 表示广告费超过售价的亏损压力测试）'},
  extraVariablePct: {parser: pct, ok: (v) => v >= 0 && v < 100, hint: '0–100'},
  cpc: {parser: num, ok: (v) => v >= 0, hint: '≥ 0'},
  purchaseCvrPct: {parser: rate, ok: (v) => v > 0 && v <= 100, hint: '0–100%（0 视为未采到）'},
  targetDailyProfit: {parser: num, ok: (v) => v >= 0, hint: '≥ 0'},
  upfrontCost: {parser: num, ok: (v) => v >= 0, hint: '≥ 0'},
  projectedDailySales: {parser: num, ok: (v) => v >= 0, hint: '≥ 0'},
  returnResellableRate: {parser: num, ok: (v) => v >= 0 && v <= 1, hint: '0–1'},
  returnHandlingPctOfPrice: {parser: pct, ok: (v) => v >= 0 && v < 100, hint: '0–100'},
};
/** 输出定义：名字 → 单位/小数位/公式。单位 'currency' 用输入币种替换。 */
export const OUTPUT_DEFS = {
  netRevenue: {unit: 'currency', decimals: 2, formula: '售价 × (1 − 退货率/100)'},
  cogsInPriceCurrency: {unit: 'currency', decimals: 2, formula: '采购成本 × 汇率（同币种则原值）'},
  freightCost: {unit: 'currency', decimals: 2, formula: '头程（单件，来自物流假设）'},
  dutyCost: {unit: 'currency', decimals: 2, formula: '进口关税（单件，按税号分层算；未给按 0 计并警告）'},
  referralFee: {unit: 'currency', decimals: 2, formula: '净收入 × 佣金率/100'},
  extraVariableFee: {unit: 'currency', decimals: 2, formula: '净收入 × 额外变动费率/100'},
  fulfillmentFee: {unit: 'currency', decimals: 2, formula: '履约费（单件，平台费率）'},
  returnCost: {
    unit: 'currency',
    decimals: 2,
    formula: '退货率/100 × [售价×处理比例/100 + (1−可再售率)×(采购成本+头程)]',
  },
  grossProfit: {
    unit: 'currency',
    decimals: 2,
    formula: '净收入 − 采购 − 头程 − 关税 − 佣金 − 额外费 − 履约费 − 退货成本',
  },
  grossMarginPct: {unit: '%', decimals: 2, formula: '毛利额 / 净收入 × 100'},
  adCostPerUnit: {unit: 'currency', decimals: 2, formula: '售价 × 目标ACOS/100'},
  netProfit: {unit: 'currency', decimals: 2, formula: '毛利额 − 广告费'},
  netMarginPct: {unit: '%', decimals: 2, formula: '净利额 / 净收入 × 100'},
  breakEvenAcosPct: {unit: '%', decimals: 2, formula: '毛利额 / 售价 × 100（代入它作目标ACOS，净利=0）'},
  adCostPerOrder: {unit: 'currency', decimals: 2, formula: 'CPC / (购买转化率/100)'},
  breakEvenCpc: {unit: 'currency/点击', decimals: 4, formula: '毛利额 × 购买转化率/100'},
  impliedAcosPct: {unit: '%', decimals: 2, formula: 'CPC / (购买转化率/100 × 售价) × 100'},
  requiredDailySales: {unit: '件/日', decimals: 2, formula: '目标日利润 / 净利额'},
  monthlyProfitAtPlan: {unit: 'currency', decimals: 2, formula: '计划日销量 × 净利额 × 当月天数'},
  paybackMonths: {unit: '月', decimals: 2, formula: '前期投入 / 月利润'},
};
export const CONFIG_FALLBACKS = {
  extraVariablePct: {path: 'defaults.extraVariablePct', unit: '%净收入'},
  returnResellableRate: {path: 'returns.resellableRate', unit: '0–1'},
  returnHandlingPctOfPrice: {path: 'returns.handlingPctOfPrice', unit: '%售价'},
};
/** 输入缺 unit 时的默认单位（'currency' 用售价币种替换） */
export const FIELD_UNITS = {
  price: 'currency',
  cogs: 'currency',
  fxRate: 'rate',
  freight: 'currency',
  duty: 'currency',
  referralPct: '%',
  fulfillment: 'currency',
  returnRate: '%',
  targetAcosPct: '%',
  extraVariablePct: '%净收入',
  cpc: 'currency/点击',
  purchaseCvrPct: '%',
  targetDailyProfit: 'currency/日',
  upfrontCost: 'currency',
  projectedDailySales: '件/日',
  returnResellableRate: '0–1',
  returnHandlingPctOfPrice: '%售价',
};
/** 输入别名（任务书/旧调用方可能用的名字）→ 规范字段名 */
export const INPUT_ALIASES = {
  targetAcosPct: ['acos', 'acosPct', 'targetAcos', 'adSharePct', 'targetAdSharePct'],
  purchaseCvrPct: ['clickCvr', 'clickCvrPct'],
  returnRate: ['returnRatePct'],
  fulfillment: ['fulfillmentFee'],
  freight: ['freightCost'],
  duty: ['dutyCost', 'dutyPerUnit'],
};
export const round = (v, d) => (v === null || v === undefined ? null : Math.round(v * 10 ** d) / 10 ** d);
export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
export const dedupe = (arr) => [...new Set(arr)];
export function readLabel(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') {
    if (value.value !== undefined) return String(value.value).trim();
    if (value.code !== undefined) return String(value.code).trim();
    return null;
  }
  const s = String(value).trim();
  return s ? s : null;
}
/**
 * 读取一个输入：支持裸数字/字符串（视为未标注来源）或 {value|amount, source, unit, basis, evidence, currency}。
 * 返回 {value, unit, source, basis, evidence, currency} 或 null。
 */
export function readField(raw, name, warnings) {
  if (raw === null || raw === undefined) return null;
  const rule = INPUT_RULES[name];
  if (!rule) return null;
  let valueRaw;
  let source = null;
  let basis = null;
  let evidence = null;
  let currency = null;
  let unit = null;
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    if (!('value' in raw) && !('amount' in raw)) {
      warnings.push(`input.${name} 是对象但缺少 value/amount，按缺失处理`);
      return null;
    }
    valueRaw = 'value' in raw ? raw.value : raw.amount;
    source = raw.source ?? null;
    basis = raw.basis ?? raw.note ?? null;
    evidence = raw.evidence ?? null;
    currency = readLabel(raw.currency);
    unit = raw.unit ?? null;
  } else {
    valueRaw = raw;
    warnings.push(`input.${name} 未声明 source（应为 mcp/config/derived/official），按未标注来源保留`);
  }
  if (source !== null && !SOURCE_SET.has(source)) {
    warnings.push(
      `input.${name} source=${JSON.stringify(source)} 非法（应为 mcp/config/derived/official），按未标注来源处理`,
    );
    source = null;
  }
  const parsed = rule.parser(valueRaw);
  if (parsed === null) {
    if (valueRaw !== null && valueRaw !== undefined && valueRaw !== '') {
      warnings.push(`input.${name}=${JSON.stringify(valueRaw)} 归一化为 null（-1/0/空值按"未采到"处理，绝不当 0 用）`);
    }
    return null;
  }
  if (!rule.ok(parsed)) {
    warnings.push(`input.${name}=${JSON.stringify(valueRaw)} 不合规（要求 ${rule.hint}），按缺失处理`);
    return null;
  }
  return {value: parsed, unit, source, basis, evidence, currency};
}
export function normalizeInputs(input, warnings) {
  const raw = {...input};
  for (const [canonical, aliases] of Object.entries(INPUT_ALIASES)) {
    if (raw[canonical] !== undefined) continue;
    const hit = aliases.find((name) => raw[name] !== undefined && raw[name] !== null);
    if (!hit) continue;
    raw[canonical] = raw[hit];
    if (canonical === 'purchaseCvrPct') {
      warnings.push(
        'purchaseCvr 读自 clickCvr 别名：它必须是"点击→成交"购买转化率（sales_volume_90d/click_90d），不是 click_conversion_rate_90d',
      );
    }
  }

  const inputs = {};
  for (const name of FIELD_ORDER) {
    if (name === 'cogsCurrency') continue;
    const field = readField(raw[name], name, warnings);
    if (field) inputs[name] = field;
  }

  // 未被显式提供、但模型必须有数值的假设：从 config 取，并在 assumptions 里记下路径。
  for (const [name, fb] of Object.entries(CONFIG_FALLBACKS)) {
    if (inputs[name]) continue;
    const assumption = fb.path.split('.').reduce((node, k) => node?.[k], CONFIG);
    if (!assumption) continue;
    inputs[name] = {
      value: assumption.value,
      unit: fb.unit,
      source: 'config',
      basis: assumption.basis,
      status: assumption.status,
      configPath: `config.${fb.path}`,
      evidence: null,
      currency: null,
    };
    warnings.push(`${name} 未提供，采用 config.${fb.path}=${assumption.value}（假设，${assumption.status}）`);
  }

  const priceUnitLabel =
    typeof inputs.price?.unit === 'string' && /^[A-Z]{3}$/.test(inputs.price.unit) ? inputs.price.unit : null;
  const priceCurrency = readLabel(raw.currency) ?? inputs.price?.currency ?? priceUnitLabel ?? 'USD';
  if (inputs.price && !readLabel(raw.currency) && !inputs.price.currency) {
    warnings.push('未声明币种，按 USD 处理（假设）');
  }
  const cogsCurrency = readLabel(raw.cogsCurrency) ?? inputs.cogs?.currency ?? priceCurrency;
  const unitOf = (name) => {
    const template = FIELD_UNITS[name];
    if (!template) return null;
    const cur = name === 'cogs' ? cogsCurrency : priceCurrency;
    if (template === 'currency') return cur;
    if (template === 'rate') return `${priceCurrency}/${cogsCurrency}`;
    return template.replace('currency', cur);
  };
  for (const [name, field] of Object.entries(inputs)) {
    if (!field.unit) field.unit = unitOf(name);
  }
  inputs.currency = {value: priceCurrency, unit: '币种', source: null, basis: null, evidence: null, currency: null};
  inputs.cogsCurrency = {value: cogsCurrency, unit: '币种', source: null, basis: null, evidence: null, currency: null};
  return {inputs, priceCurrency, cogsCurrency};
}

/**
 * 计算单件经济。
 * @param {object} input 见 src/economics/README.md；也可直接传 {} 得到"全 null + missing"
 * @returns {object} {ok, inputs, outputs, values, missing, coreMissing, warnings, assumptions, measured, ...}
 */
export function computeUnitEconomics(input = {}) {
  const warnings = [];
  const {src, built, inputs, priceCurrency, cogsCurrency} = resolveUnitInputs(input, warnings);

  const {cache, missingByOutput, notesByOutput, rootsOf, derive} = createUnitDeriver(inputs, warnings);

  const {netProfit} = computeCoreOutputs({
    inputs,
    priceCurrency,
    cogsCurrency,
    cache,
    missingByOutput,
    warnings,
    derive,
  });

  const {planBasis} = computePlanOutputs({
    inputs,
    cache,
    missingByOutput,
    notesByOutput,
    warnings,
    rootsOf,
    netProfit,
  });

  // 组装 metrics / values
  const {outputs, values} = assembleUnitOutputs({cache, missingByOutput, notesByOutput, priceCurrency});
  const {missing, coreMissing} = collectUnitMissing(missingByOutput);

  return {
    ok: netProfit !== null,
    platform: src.platform ?? null,
    currency: priceCurrency,
    cogsCurrency,
    configVersion: CONFIG_VERSION,
    planBasis,
    acosBasis: 'price',
    marginBasis: 'netRevenue',
    inputs,
    outputs,
    values,
    missing,
    coreMissing,
    warnings,
    assumptions: detailFields(inputs, 'config'),
    measured: detailFields(inputs, 'mcp'),
    derivedInputs: detailFields(inputs, 'derived'),
    provenance: src.provenance ?? null,
    // 简写输入（归一化记录）时的附加信息：构建说明、平台费率档、平台口径参照利润
    notes: built?.notes ?? [],
    platformFees: built?.platformFees ?? null,
    platformAnchor: built?.platformAnchor ?? null,
    offer: built?.offer ?? null,
  };
}

function resolveUnitInputs(input, warnings) {
  let src = input;
  if (src === null || typeof src !== 'object' || Array.isArray(src)) {
    warnings.push('input 不是对象，按"全部输入缺失"处理');
    src = {};
  }

  // 简写：直接传归一化记录 {market, keyword, product, ...经营假设}，内部先走 inputs.buildOfferInputs。
  // 这样 pipeline/评分引擎不需要自己拼 offer；缺的成本项仍会进 missing，不会编数。
  let built = null;
  if (!src.price && (src.market || src.keyword || src.product)) {
    built = buildOfferInputs(src);
    warnings.push(...built.warnings);
    src = {
      ...built.offer,
      platform: src.platform ?? built.platform ?? null,
      currency: src.currency ?? built.currency,
      provenance: src.provenance ?? built.provenance,
    };
  }

  const {inputs, priceCurrency, cogsCurrency} = normalizeInputs(src, warnings);
  return {src, built, inputs, priceCurrency, cogsCurrency};
}

function createUnitDeriver(inputs, warnings) {
  const cache = {};
  const missingByOutput = new Map();
  const notesByOutput = new Map();
  const get = (d) => (Object.hasOwn(cache, d) ? cache[d] : (inputs[d]?.value ?? null));
  const rootsOf = (d) => (INPUT_NAMES.has(d) ? [d] : (missingByOutput.get(d) ?? [d]));

  /** 计算一个输出；依赖里有 null 就把根因输入记进 missing，不计算。 */
  function derive(name, deps, fn) {
    const miss = [];
    for (const d of deps) {
      const val = get(d);
      if (!isNum(val)) miss.push(...rootsOf(d));
    }
    if (miss.length) {
      missingByOutput.set(name, dedupe(miss));
      cache[name] = null;
      return null;
    }
    const out = fn();
    cache[name] = isNum(out) ? out : null;
    if (cache[name] === null) {
      warnings.push(`${name} 计算出非有限值，按 null 处理（不写 0）`);
      missingByOutput.set(name, ['(非有限值)']);
    }
    return cache[name];
  }

  return {cache, missingByOutput, notesByOutput, get, rootsOf, derive};
}

function computeCoreOutputs({inputs, priceCurrency, cogsCurrency, cache, missingByOutput, warnings, derive}) {
  // 采购成本换到售价币种：同币种直接取；异币种必须有汇率，否则 null + missing fxRate。
  const cogsAmount = inputs.cogs?.value ?? null;
  let cogsInPriceCurrency = null;
  if (cogsAmount === null) {
    missingByOutput.set('cogsInPriceCurrency', ['cogs']);
  } else if (cogsCurrency === priceCurrency) {
    cogsInPriceCurrency = cogsAmount;
  } else if (inputs.fxRate?.value == null) {
    missingByOutput.set('cogsInPriceCurrency', ['fxRate']);
  } else {
    cogsInPriceCurrency = cogsAmount * inputs.fxRate.value;
  }
  cache.cogsInPriceCurrency = cogsInPriceCurrency;

  const netRevenue = derive(
    'netRevenue',
    ['price', 'returnRate'],
    () => inputs.price.value * (1 - inputs.returnRate.value / 100),
  );
  const freightCost = derive('freightCost', ['freight'], () => inputs.freight.value);
  // 关税是可选项：传了才算，没传就留 null 并提醒"毛利未扣关税"（不编一个 0 当已扣）
  const dutyCost = inputs.duty ? derive('dutyCost', ['duty'], () => inputs.duty.value) : null;
  if (!inputs.duty) warnings.push('未提供 duty（进口关税/件）：毛利未扣关税；按税号算完请传入');
  const referralFee = derive(
    'referralFee',
    ['netRevenue', 'referralPct'],
    () => netRevenue * (inputs.referralPct.value / 100),
  );
  const extraVariableFee = derive(
    'extraVariableFee',
    ['netRevenue', 'extraVariablePct'],
    () => netRevenue * (inputs.extraVariablePct.value / 100),
  );
  const fulfillmentFee = derive('fulfillmentFee', ['fulfillment'], () => inputs.fulfillment.value);
  const returnCost = derive('returnCost', ['returnRate', 'price', 'cogsInPriceCurrency', 'freight'], () => {
    const r = inputs.returnRate.value / 100;
    const handling = inputs.price.value * (inputs.returnHandlingPctOfPrice.value / 100);
    const unsellable = (1 - inputs.returnResellableRate.value) * (cogsInPriceCurrency + inputs.freight.value);
    return r * (handling + unsellable);
  });
  const grossProfit = derive(
    'grossProfit',
    [
      'netRevenue',
      'cogsInPriceCurrency',
      'freightCost',
      'referralFee',
      'extraVariableFee',
      'fulfillmentFee',
      'returnCost',
    ],
    () =>
      netRevenue -
      cogsInPriceCurrency -
      freightCost -
      (dutyCost ?? 0) -
      referralFee -
      extraVariableFee -
      fulfillmentFee -
      returnCost,
  );
  derive('grossMarginPct', ['grossProfit', 'netRevenue'], () => (grossProfit / netRevenue) * 100);
  const adCostPerUnit = derive(
    'adCostPerUnit',
    ['price', 'targetAcosPct'],
    () => inputs.price.value * (inputs.targetAcosPct.value / 100),
  );
  const netProfit = derive('netProfit', ['grossProfit', 'adCostPerUnit'], () => grossProfit - adCostPerUnit);
  derive('netMarginPct', ['netProfit', 'netRevenue'], () => (netProfit / netRevenue) * 100);
  derive('breakEvenAcosPct', ['grossProfit', 'price'], () => (grossProfit / inputs.price.value) * 100);
  const adCostPerOrder = derive(
    'adCostPerOrder',
    ['cpc', 'purchaseCvrPct'],
    () => inputs.cpc.value / (inputs.purchaseCvrPct.value / 100),
  );
  derive('breakEvenCpc', ['grossProfit', 'purchaseCvrPct'], () => grossProfit * (inputs.purchaseCvrPct.value / 100));
  derive('impliedAcosPct', ['adCostPerOrder', 'price'], () => (adCostPerOrder / inputs.price.value) * 100);
  return {netProfit};
}

function computePlanOutputs({inputs, cache, missingByOutput, notesByOutput, warnings, rootsOf, netProfit}) {
  // 达到目标日利润需要的日销量
  {
    const miss = [];
    if (netProfit === null) miss.push(...rootsOf('netProfit'));
    if (inputs.targetDailyProfit?.value == null) miss.push('targetDailyProfit');
    if (miss.length) {
      missingByOutput.set('requiredDailySales', dedupe(miss));
      cache.requiredDailySales = null;
    } else if (netProfit <= 0) {
      cache.requiredDailySales = null;
      notesByOutput.set('requiredDailySales', '净利额 ≤ 0：任何日销量都到不了正的目标利润');
      warnings.push('净利额 ≤ 0，无法反推目标利润所需日销量');
    } else {
      cache.requiredDailySales = inputs.targetDailyProfit.value / netProfit;
    }
  }

  // 月利润与回本周期：优先用计划日销量，没有就用"达到目标日利润所需日销量"
  const daysPerMonth = CONFIG.plan.daysPerMonth.value;
  let plannedDailySales = null;
  let planBasis = null;
  if (inputs.projectedDailySales?.value != null) {
    plannedDailySales = inputs.projectedDailySales.value;
    planBasis = 'projectedDailySales（计划日销量）';
  } else if (isNum(cache.requiredDailySales)) {
    plannedDailySales = cache.requiredDailySales;
    planBasis = 'requiredDailySales（按目标日利润反推的日销量）';
  }
  {
    const miss = [];
    if (netProfit === null) miss.push(...rootsOf('netProfit'));
    if (plannedDailySales === null) miss.push('projectedDailySales');
    if (miss.length) {
      missingByOutput.set('monthlyProfitAtPlan', dedupe(miss));
      missingByOutput.set('paybackMonths', dedupe(miss));
      cache.monthlyProfitAtPlan = null;
      cache.paybackMonths = null;
    } else {
      cache.monthlyProfitAtPlan = plannedDailySales * netProfit * daysPerMonth;
      if (cache.monthlyProfitAtPlan <= 0) {
        cache.paybackMonths = null;
        notesByOutput.set('paybackMonths', '月利润 ≤ 0：不存在回本周期');
        warnings.push('月利润 ≤ 0，无法计算回本周期');
      } else if (inputs.upfrontCost?.value == null) {
        cache.paybackMonths = null;
        missingByOutput.set('paybackMonths', ['upfrontCost']);
      } else {
        cache.paybackMonths = inputs.upfrontCost.value / cache.monthlyProfitAtPlan;
      }
    }
  }
  return {planBasis};
}

function assembleUnitOutputs({cache, missingByOutput, notesByOutput, priceCurrency}) {
  const outputs = {};
  const values = {};
  for (const [name, def] of Object.entries(OUTPUT_DEFS)) {
    const rawValue = Object.hasOwn(cache, name) ? cache[name] : null;
    const value = isNum(rawValue) ? round(rawValue, def.decimals) : null;
    outputs[name] = {
      value,
      unit: def.unit === 'currency' ? priceCurrency : def.unit.replaceAll('currency', priceCurrency),
      decimals: def.decimals,
      source: 'derived',
      formula: def.formula,
    };
    if (value === null) {
      const missing = missingByOutput.get(name) ?? null;
      if (missing) outputs[name].missing = missing;
      const note = notesByOutput.get(name);
      if (note) outputs[name].note = note;
    }
    values[name] = value;
  }
  return {outputs, values};
}

function collectUnitMissing(missingByOutput) {
  const missingSet = new Set();
  for (const deps of missingByOutput.values()) for (const d of deps) if (INPUT_NAMES.has(d)) missingSet.add(d);
  const missing = [...missingSet].sort((x, y) => {
    const ix = FIELD_ORDER.indexOf(x);
    const iy = FIELD_ORDER.indexOf(y);
    return (ix < 0 ? 999 : ix) - (iy < 0 ? 999 : iy);
  });

  const coreSet = new Set();
  for (const name of ['grossProfit', 'netProfit']) {
    for (const d of missingByOutput.get(name) ?? []) if (INPUT_NAMES.has(d)) coreSet.add(d);
  }
  const coreMissing = [...coreSet].sort((x, y) => FIELD_ORDER.indexOf(x) - FIELD_ORDER.indexOf(y));
  return {missing, coreMissing};
}

function detailFields(fields, wanted) {
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([, f]) => f.source === wanted)
      .map(([name, f]) => [
        name,
        {
          value: f.value,
          unit: f.unit ?? null,
          source: f.source,
          basis: f.basis ?? null,
          status: f.status ?? null,
          configPath: f.configPath ?? null,
          evidence: f.evidence ?? null,
        },
      ]),
  );
}

export {deriveAcosPct, derivePurchaseCvrPct};
