// logistics-choice.mjs — 头程怎么选：海运/空运/快船/慢船、混箱规则、抛重、入仓配置费。
//
// 定位：
//   economics/freight-rates.mjs 是**价目表**（多少钱一公斤）。
//   但"该走哪条线"是判断题，不是查表题：急补货和批量备货走的不是同一条，抛重算错整票运费就白算。
//
// 纪律：
//   ① **单价不写在这里**（会变，且价目表已经有一份）——本文件只给选择逻辑和装箱规则；
//   ② 时效区间标 confidence；来自卖家语料的标 consensus，来自行业文章的标 third-party；
//   ③ 装箱规则里凡是"≥N 箱""≈N kg"这类数，全部标出处与置信度，不许当成平台硬规定。

export const LOGISTICS_AS_OF = '2026-11-27';
export const LOGISTICS_VERSION = 1;

/**
 * 运输方式。时效与适用来自行业文章 + 卖家语料，**不含单价**。
 * @type {ReadonlyArray<object>}
 */
export const TRANSPORT_MODES = Object.freeze([
  {
    id: 'sea-slow',
    label: '海运慢船',
    transitDays: [35, 45],
    fit: '大批量、非季节性急货、提前 2–3 个月排产的东西',
    risk: '船期波动大；晚一周就可能错过上架窗口',
    confidence: 'third-party',
  },
  {
    id: 'sea-fast',
    label: '海运快船',
    transitDays: [25, 35],
    fit: '批量备货但比慢船急一档',
    risk: '单价比慢船高；仍受船期影响',
    confidence: 'third-party',
  },
  {
    id: 'air-consolidated',
    label: '空派（空运 + 派送）',
    transitDays: [8, 12],
    fit: '时效与成本的平衡档；首批试水常用',
    risk: '旺季仓位紧张，价格弹性大',
    confidence: 'third-party',
  },
  {
    id: 'air-direct',
    label: '空运直发 / 快递',
    transitDays: [7, 10],
    fit: '急补货、轻小件、断货救火',
    risk: '单价最高；重货不划算',
    confidence: 'third-party',
  },
  {
    id: 'rail-eu',
    label: '铁路（欧洲线）',
    transitDays: [25, 35],
    fit: '欧洲站、比海运快一点、比空运便宜',
    risk: '班列时效受口岸影响；不是所有品都能走',
    confidence: 'third-party',
  },
]);

/** 体积重：物流行业通用按 6000（部分渠道 5000）折算。用哪个问你的货代，别默认。 */
export const VOLUMETRIC_DIVISORS = Object.freeze([6000, 5000]);

/**
 * 抛重（体积重）与计费重。
 * 计费重取"实重"与"体积重"的较大者——箱子越大越吃亏，这就是"轻抛货"的说法来源。
 *
 * @param {{lengthCm:number, widthCm:number, heightCm:number, actualWeightKg:number, divisor?:number}} p
 */
export function chargeableWeight({lengthCm, widthCm, heightCm, actualWeightKg, divisor = 6000} = {}) {
  const dims = [lengthCm, widthCm, heightCm].map(Number);
  const actual = Number(actualWeightKg);
  if (dims.some((d) => !Number.isFinite(d) || d <= 0) || !Number.isFinite(actual) || actual <= 0) {
    return {ok: false, note: '长宽高与实重都要给正数才判得了抛重'};
  }
  const div = VOLUMETRIC_DIVISORS.includes(Number(divisor)) ? Number(divisor) : 6000;
  const volumeCm3 = dims[0] * dims[1] * dims[2];
  const volumetricKg = volumeCm3 / div;
  const chargeableKg = Math.max(actual, volumetricKg);
  return {
    ok: true,
    volumeCm3,
    volumetricKg: Math.round(volumetricKg * 100) / 100,
    actualWeightKg: actual,
    chargeableKg: Math.round(chargeableKg * 100) / 100,
    billedByVolume: volumetricKg > actual,
    note:
      volumetricKg > actual
        ? `按体积重计费（${Math.round(volumetricKg * 100) / 100}kg > 实重 ${actual}kg）：这是轻抛货，压缩包装比换渠道更省钱`
        : `按实重计费（实重 ${actual}kg ≥ 体积重 ${Math.round(volumetricKg * 100) / 100}kg）`,
  };
}

/**
 * 入仓与上架缓冲：货到了不代表能立刻卖，按"离上架还有几天"倒推时先扣掉它（天数，自定线）。
 * 导出给档案用：补货接不上时，"最快的路 + 这段缓冲"和"当前可售能撑的天数"放在一起比。
 */
export const ON_SHELF_BUFFER_DAYS = 10;

/**
 * 选运输方式。按"离上架还有多少天"倒推，而不是按"哪种便宜"。
 *
 * @param {{daysUntilOnShelf:number, weightKg?:number|null, isRestock?:boolean}} p
 */
export function chooseMode({daysUntilOnShelf, weightKg = null, isRestock = false} = {}) {
  // 先判空再转数字（2026-12-08 修）：Number(null) 是 0，不先拦会把"没给天数"报成"离上架只有 0 天、赶不上"
  if (daysUntilOnShelf === null || daysUntilOnShelf === undefined || daysUntilOnShelf === '') {
    return {ok: false, options: [], buffer: null, note: '要给"离上架还有多少天"，否则只能写"待核"'};
  }
  const d = Number(daysUntilOnShelf);
  if (!Number.isFinite(d) || d < 0)
    return {ok: false, options: [], buffer: null, note: '要给"离上架还有多少天"，否则只能写"待核"'};
  // 留出入仓与上架缓冲：货到了不代表能立刻卖（天数带小数时先取一位，不然报出 -1.5999… 天）
  const buffer = ON_SHELF_BUFFER_DAYS;
  const usable = Math.round((d - buffer) * 10) / 10;
  const fits = TRANSPORT_MODES.filter((m) => m.transitDays[1] <= usable);
  if (!fits.length) {
    const fastest = TRANSPORT_MODES.reduce((a, b) => (a.transitDays[1] <= b.transitDays[1] ? a : b));
    return {
      ok: false,
      options: [],
      buffer,
      note: `离上架只有 ${d} 天，扣掉 ${buffer} 天入仓与上架缓冲就剩 ${usable} 天——最快的${fastest.label}也要 ${fastest.transitDays[0]}–${fastest.transitDays[1]} 天，赶不上。要么推迟上架，要么这批不补`,
    };
  }
  const heavy = Number.isFinite(weightKg) && weightKg > 20;
  const options = fits.sort((a, b) => b.transitDays[1] - a.transitDays[1]);
  return {
    ok: true,
    options: options.map((m) => ({id: m.id, label: m.label, transitDays: m.transitDays, fit: m.fit, risk: m.risk})),
    buffer,
    usableDays: usable,
    note: isRestock
      ? '补货场景：先保证不断货，宁可多花运费走快一档，断货的代价高于运费差'
      : heavy
        ? '重货场景：空运单价高，优先海运；先用小批量空派验证销量再批量补'
        : '新品尝鲜：可以先小批量空派试水，跑通流程与销量后再海运批量补',
  };
}

/**
 * 装箱与入仓规则（卖家语料 24★ 那条 + 多条快递帖共同说法，属 consensus，不是平台硬规）。
 * 平台侧的入仓配置费政策每年调整，以官方为准。
 */
export const CARTON_RULES = Object.freeze([
  {
    id: 'mixed-carton',
    rule: '混箱发 FBA 时，同一个箱子里只放同一种 SKU，且该 SKU 箱数要够多（语料里给的是 ≥5 箱）',
    why: '混满不同 SKU 的箱子在分仓与配置费上更吃亏',
    confidence: 'consensus',
  },
  {
    id: 'carton-weight',
    rule: '单箱大约 12kg 上下（语料里提到的箱型材积约 11.5–12kg）',
    why: '太重容易破损、太轻浪费体积与箱数',
    confidence: 'consensus',
  },
  {
    id: 'sea-minimum',
    rule: '海运整票尽量做够量（语料里给的是 ≥60kg 分成 5 箱）再走，量太少走海运不划算',
    why: '货代有最低计费与操作成本',
    confidence: 'consensus',
  },
  {
    id: 'made-in-china',
    rule: '外箱与产品上要有 Made in China 标识（语料：自己在外箱标签上补）',
    why: '美国清关与合规检查要求原产地标识',
    confidence: 'consensus',
  },
  {
    id: 'label-owner',
    rule: 'FNSKU 与箱唛由谁贴要事先定死；供应商贴、自己贴、货代贴，三种成本与出错率不同',
    why: '语料里最常见的翻车是"漏贴标""少了配件"，返工比手工费贵',
    confidence: 'consensus',
  },
]);

/**
 * 给一批货的装箱体检。只判"有没有明显问题"，报出来的都是"该去确认"的点。
 * @param {{skuCount?:number, cartonCount?:number, sameSkuPerCarton?:boolean|null, kgPerCarton?:number|null, totalKg?:number|null, hasOriginMark?:boolean|null}} p
 */
export function cartonCheck({
  skuCount = null,
  cartonCount = null,
  sameSkuPerCarton = null,
  kgPerCarton = null,
  totalKg = null,
  hasOriginMark = null,
} = {}) {
  const warnings = [];
  if (sameSkuPerCarton === false) warnings.push('混箱里混了不同 SKU：分仓与配置费上可能吃亏，先按同 SKU 装箱再算');
  if (Number.isFinite(kgPerCarton) && (kgPerCarton < 8 || kgPerCarton > 20)) {
    warnings.push(`单箱 ${kgPerCarton}kg 偏离常见区间（约 12kg）：太轻浪费箱数，太重易破损`);
  }
  if (Number.isFinite(totalKg) && totalKg > 0 && totalKg < 60)
    warnings.push(`整票只有 ${totalKg}kg：走海运可能不划算，先问货代最低计费`);
  if (hasOriginMark === false) warnings.push('外箱没有 Made in China 标识：清关与合规检查会卡');
  if (Number.isFinite(skuCount) && Number.isFinite(cartonCount) && cartonCount > 0 && skuCount / cartonCount > 0.5) {
    warnings.push(`${skuCount} 个 SKU 摊在 ${cartonCount} 个箱子里：SKU 太散，建议先合并或减少首发 SKU`);
  }
  return {
    warnings,
    ok: warnings.length === 0,
    checked: [sameSkuPerCarton, kgPerCarton, totalKg, hasOriginMark, skuCount].filter((v) => v !== null).length,
    note: warnings.length ? '这些是"该去确认"的点，不是平台硬性拒绝' : '已给的项没有明显问题',
  };
}

/** 渲染成报告段落 */
export function renderLogisticsNotes() {
  return [
    '- 运输方式按"离上架还有几天"倒推，不按"哪种便宜"：扣掉约 10 天入仓与上架缓冲再选',
    '- 计费重取实重与体积重的较大者（体积重按长×宽×高÷6000，部分渠道 5000，问货代）；轻抛货先压包装再谈换渠道',
    '- 装箱规则（混箱同 SKU、单箱约 12kg、整票够量、Made in China、谁贴标）来自卖家语料共识，**不是平台硬规定**；入仓配置费以官方当期政策为准',
    '- 本文件不含单价：价目在 `economics/freight-rates.mjs`，且会随船期与季节浮动',
  ];
}

/** 自检：不含单价、时效区间合法、装箱规则都标了置信度 */
export function logisticsAudit() {
  const problems = [];
  for (const m of TRANSPORT_MODES) {
    if (!(Array.isArray(m.transitDays) && m.transitDays.length === 2 && m.transitDays[0] <= m.transitDays[1])) {
      problems.push(`${m.id} 的时效区间不合法`);
    }
    if (!['official', 'documented', 'third-party', 'consensus'].includes(m.confidence))
      problems.push(`${m.id} 置信度不合法`);
    if (!m.risk) problems.push(`${m.id} 没写风险——只说好不说坏，选型会跑偏`);
  }
  for (const r of CARTON_RULES) {
    if (!r.why) problems.push(`装箱规则 ${r.id} 没写为什么`);
    if (!['official', 'documented', 'third-party', 'consensus'].includes(r.confidence))
      problems.push(`装箱规则 ${r.id} 置信度不合法`);
  }
  return {
    ok: problems.length === 0,
    problems,
    asOf: LOGISTICS_AS_OF,
    count: TRANSPORT_MODES.length + CARTON_RULES.length,
  };
}
