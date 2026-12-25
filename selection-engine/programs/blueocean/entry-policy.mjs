// entry-policy.mjs — 画像驱动的入口门槛策略（2026-12-19）
//
// 流程：程序算画像能力上限与确定性底线 → 本地/云端 agent（entry-policy 任务）在能力上限内
// 提议每条门槛 hard/soft 与阈值 + 理由 → 本模块逐条校验（超上限/无能力放宽一律驳回）→ 报告写出
// 模式、阈值、来源和理由。模型没跑成/输出不合规时回退固定底线，不阻塞流程。

import {PROFILE_DEFAULTS, policyOf} from './profile.mjs';
import {
  applyAgeMaxMonthsProposal,
  applyBandProposals,
  applyCertificationProposal,
  applyDroppedAndOverrides,
  applyVariationProposal,
  pruneOverriddenProposals,
} from './entry-policy-proposal-checks.mjs';

// ── 画像入口门槛：能力上限、确定性底线与 agent 输入（2026-12-19）
//
// 用户定调（2026-12-18）：
//   · 入口硬筛必须随画像走：符合当前画像的人必然做不了的（上架太久、变体太多、要认证、价格/月销带外）继续硬淘汰；
//     不能一刀切放开，也不能一刀切全扔。
//   · 画像提升（有供应链/设计/认证/经验/更大资金）后自动解锁：门槛可以放宽或改成“只打标签不淘汰”。
//   · 这种判断交给 agent（本地模型或云端补做）；模型失败/瞎放宽时要有确定回退与能力上限校验。
// 本文件算底线与能力上限（纯函数，可离线测）；校验与应用在 part-02；软门槛打标签与报告在 part-03。

export const ENTRY_POLICY_VERSION = 1;

export const ENTRY_GATE_KEYS = Object.freeze([
  'ageMaxMonths',
  'maxVariationCount',
  'certification',
  'priceBand',
  'salesBand',
]);

export const GATE_LABELS = Object.freeze({
  ageMaxMonths: '上架月数',
  maxVariationCount: '变体数',
  certification: '认证',
  priceBand: '售价带',
  salesBand: '月销带',
});

export const numOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** 2026-12-19 复评补：模型提议里的数字必须是 number 或纯数字字符串；数组/布尔/空白/对象一律不算数字（不能 Number() 成 0）。 */
export const gateNumber = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && /^-?\d+(?:\.\d+)?$/.test(v.trim())) {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

export const finiteOr = (v, dflt) => {
  const n = numOrNull(v);
  return n === null ? dflt : n;
};

export const cleanReason = (v) => {
  const s = String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return s ? [...s].slice(0, 80).join('') : null;
};

/**
 * 缺省或字段不全的 policy 按画像现算补全（2026-12-20 评审补：不传 policy 不能落回旧默认线）。
 * 显式传入的字段优先；ageMaxMonths === null 是显式“不限”，不会被补成数字。
 */
export function resolveEntryPolicyBase(profile = {}, policy = null) {
  const p = profile && typeof profile === 'object' ? profile : {};
  const withDefaults = (defaults, given) => {
    const out = {...defaults};
    for (const [k, v] of Object.entries(given && typeof given === 'object' ? given : {})) {
      if (v !== undefined) out[k] = v;
    }
    return out;
  };
  const computed = policyOf({
    site: p.site ?? 'US',
    capabilities: withDefaults(PROFILE_DEFAULTS.capabilities, p.capabilities),
    budget: withDefaults(PROFILE_DEFAULTS.budget, p.budget),
    experience: p.experience ?? PROFILE_DEFAULTS.experience,
    risk: p.risk ?? PROFILE_DEFAULTS.risk,
    constraints: withDefaults(PROFILE_DEFAULTS.constraints, p.constraints),
    goals: withDefaults(PROFILE_DEFAULTS.goals, p.goals),
    test: withDefaults(PROFILE_DEFAULTS.test, p.test),
    preferences: p.preferences ?? {},
  });
  if (!policy || typeof policy !== 'object') return computed;
  const merged = {...computed};
  for (const [k, v] of Object.entries(policy)) if (v !== undefined) merged[k] = v;
  return merged;
}

/**
 * 当前画像允许每个门槛放到多宽（能力上限）。agent 只能在里面调，不能突破。
 * 变体基线由 buildProfile 按资金档从兜底线 6 往上定（显式指定优先）；上架月数是卖家定死硬线（默认 ≤24 个月），上限不高于基线、不能改软；
 * 无认证能力 → 不能把认证改成软门槛。
 */
export function profileCapabilityCeilings(profile = {}, policy = null) {
  const pol = resolveEntryPolicyBase(profile, policy);
  const caps = profile.capabilities ?? {};
  const cons = profile.constraints ?? {};
  const budget = finiteOr(profile.budget?.firstOrderCny, 0);
  const exp = String(profile.experience ?? 'none');

  // 2026-12-23 用户再次明确（恢复 12-18 定调）：上架超 24 个月硬筛；能力上限等于基线（unlockable 恒为 false）。
  // 显式 --age-max-months / --mode 走 overrides 分支覆盖（那里的 ceiling 取显式值），不在这里放开。
  const noAgeLimit = pol.ageMaxMonths === null || pol.ageMaxMonths === undefined;
  const ageMaxMonths = noAgeLimit ? 24 : finiteOr(pol.ageMaxMonths, 24);

  const baseVar = pol.maxVariationCount;
  let maxVariationCount;
  if (baseVar === null || baseVar === undefined) maxVariationCount = null;
  else {
    // 2026-12-19 复核修正：上限起点就是 baseline 本身，不能再硬编码至少 3——
    // 卖家明确最多 1/2 个变体时，没有相应能力就不能被 agent 抬回 3。
    const base = Math.max(0, finiteOr(baseVar, 3));
    let cap = base;
    if (caps.design) cap = Math.max(cap, 6);
    if (caps.supplyChain) cap = Math.max(cap, 10);
    if (caps.design && caps.supplyChain) cap = Math.max(cap, 20);
    if (budget >= 300000) cap = Math.max(cap, 6);
    if (caps.supplyChain && budget >= 300000) cap = Math.max(cap, 20);
    maxVariationCount = cap;
  }

  const certification = Boolean(caps.certification) && cons.noCertification !== true;

  const basePriceMin = finiteOr(pol.priceMin, 25);
  const basePriceMax = finiteOr(pol.priceMax, 60);
  let priceMax = basePriceMax;
  if (exp === 'pro') priceMax = Math.max(priceMax, basePriceMax + 20);
  if (budget >= 300000) priceMax = Math.max(priceMax, basePriceMax + 20);
  priceMax = Math.min(100, Math.max(basePriceMax, Math.round(priceMax)));

  const baseSalesMin = finiteOr(pol.salesMin, 100);
  // 2026-12-23 用户确认：月销不设上限硬门（null = 不设上限；>3000 只打标签交竞争结构分析）
  const baseSalesMax = pol.salesMax === null || pol.salesMax === undefined ? null : finiteOr(pol.salesMax, 3000);
  let salesMin = baseSalesMin;
  let salesMax = baseSalesMax;
  if (caps.supplyChain || exp === 'pro') {
    salesMin = Math.min(baseSalesMin, 50);
    if (salesMax !== null) salesMax = Math.max(salesMax, 6000);
  }

  return {
    ageMaxMonths,
    maxVariationCount,
    certification,
    priceBand: {min: basePriceMin, max: priceMax},
    salesBand: {min: salesMin, max: salesMax},
  };
}

/**
 * 确定性底线（固定规则）：模型失败/不合规时就用这一份。
 * 口径与 policyOf 一致：上架 ≤24 个月硬筛（2026-12-23 恢复卖家定死线）/ 变体随资金档基线（底线 6）/ 要认证就淘汰 / $25–60 / 月销 ≥100 不设上限。
 */
export function buildEntryPolicyBaseline(profile = {}, policy = null) {
  const pol = resolveEntryPolicyBase(profile, policy);
  const ceilings = profileCapabilityCeilings(profile, pol);
  const exp = String(profile.experience ?? 'none');
  const budget = finiteOr(profile.budget?.firstOrderCny, 0);
  const caps = profile.capabilities ?? {};
  const ability =
    [
      caps.supplyChain ? '有供应链' : null,
      caps.design ? '能改款' : null,
      caps.certification ? '能认证' : null,
      exp === 'pro' ? '老手' : exp === 'some' ? '做过' : null,
      budget >= 300000 ? '资金 30 万+' : null,
    ]
      .filter(Boolean)
      .join('、') || '新手、无供应链/设计/认证、资金未到 30 万';

  const noAgeLimit = pol.ageMaxMonths === null || pol.ageMaxMonths === undefined;
  const age = noAgeLimit ? null : finiteOr(pol.ageMaxMonths, 24);
  const ageUnlockable = !noAgeLimit && ceilings.ageMaxMonths !== null && ceilings.ageMaxMonths > age;
  const ageGate = {
    key: 'ageMaxMonths',
    label: GATE_LABELS.ageMaxMonths,
    mode: noAgeLimit ? 'soft' : 'hard',
    value: age,
    baseline: age,
    ceiling: ceilings.ageMaxMonths,
    unlockable: ageUnlockable,
    reason: noAgeLimit
      ? '卖家画像不限上架月数（不淘汰，越老排序越靠后）'
      : ageUnlockable
        ? `当前画像（${ability}）上架 ≤ ${age} 个月；画像能力上限可到 ${ceilings.ageMaxMonths} 个月`
        : `当前画像（${ability}）上架 ≤ ${age} 个月硬筛淘汰；不再放宽、不改软（超 2 年直接筛掉）`,
  };

  const baseVar = pol.maxVariationCount;
  const varValue = baseVar === null || baseVar === undefined ? null : Math.max(0, finiteOr(baseVar, 3));
  const varCeiling = ceilings.maxVariationCount;
  const varUnlockable = varCeiling === null ? varValue !== null : varValue === null || varCeiling > varValue;
  const varGate = {
    key: 'maxVariationCount',
    label: GATE_LABELS.maxVariationCount,
    mode: varValue === null ? 'soft' : 'hard',
    value: varValue,
    baseline: varValue,
    ceiling: varCeiling,
    unlockable: varUnlockable,
    reason:
      varValue === null
        ? '卖家画像已明确不限变体'
        : varUnlockable
          ? `当前画像最多 ${varValue} 个变体；画像能力上限可到 ${varCeiling === null ? '不限' : `${varCeiling} 个`}`
          : `当前画像最多 ${varValue} 个变体（${ability}；不抬变体上限）`,
  };

  const certDrop = pol.dropCertRequired !== false;
  const canCert = ceilings.certification;
  const certGate = {
    key: 'certification',
    label: GATE_LABELS.certification,
    mode: certDrop ? 'hard' : 'soft',
    value: certDrop,
    baseline: certDrop,
    ceiling: canCert ? 'soft' : certDrop ? 'hard' : 'soft',
    unlockable: canCert || !certDrop,
    reason: certDrop
      ? `画像${caps.certification ? '' : '没有认证能力'}，需要认证的品直接淘汰`
      : '画像能做认证，需要认证只打标签不淘汰',
  };

  const priceMin = finiteOr(pol.priceMin, 25);
  const priceMax = finiteOr(pol.priceMax, 60);
  // 2026-12-19 复核修正：有设计能力时允许把售价带设为软门槛（上限仍按 ceiling.max，不能借设计乱抬）
  const priceUnlockable = ceilings.priceBand.max > priceMax || Boolean(caps.design);
  const priceGate = {
    key: 'priceBand',
    label: GATE_LABELS.priceBand,
    mode: 'hard',
    value: {min: priceMin, max: priceMax},
    baseline: {min: priceMin, max: priceMax},
    ceiling: {...ceilings.priceBand},
    unlockable: priceUnlockable,
    reason: priceUnlockable
      ? `当前画像售价带 ${priceMin}–${priceMax}（${ability}）；画像能力上限可到 ${ceilings.priceBand.max}`
      : `当前画像售价带 ${priceMin}–${priceMax}（${ability}；不抬高上限）`,
  };

  const salesMin = finiteOr(pol.salesMin, 100);
  const salesMax = pol.salesMax === null || pol.salesMax === undefined ? null : finiteOr(pol.salesMax, 3000);
  const maxAsNum = salesMax === null ? Infinity : salesMax;
  const ceilMaxAsNum = ceilings.salesBand.max === null ? Infinity : ceilings.salesBand.max;
  const salesUnlockable = ceilMaxAsNum > maxAsNum || ceilings.salesBand.min < salesMin;
  const salesRangeText = salesMax === null ? `≥ ${salesMin}` : `${salesMin}–${salesMax}`;
  const salesGate = {
    key: 'salesBand',
    label: GATE_LABELS.salesBand,
    mode: 'hard',
    value: {min: salesMin, max: salesMax},
    baseline: {min: salesMin, max: salesMax},
    ceiling: {...ceilings.salesBand},
    unlockable: salesUnlockable,
    reason:
      salesMax === null
        ? `当前画像月销 ${salesRangeText}（${ability}；不设上限，>3000 只打标签交竞争结构分析、不再自动淘汰）`
        : salesUnlockable
          ? `当前画像月销带 ${salesMin}–${salesMax}（${ability}）；画像能力上限可到 ${ceilings.salesBand.min}–${ceilings.salesBand.max}`
          : `当前画像月销带 ${salesMin}–${salesMax}（${ability}；不放大销量带）`,
  };

  return {
    version: ENTRY_POLICY_VERSION,
    gates: [ageGate, varGate, certGate, priceGate, salesGate],
    ceilings,
  };
}

/** 发给本地/云端 `entry-policy` 任务的输入：只送画像与底线（不含内部报告字段）。 */
export function buildEntryPolicyInput(profile = {}, baseline = {}) {
  return {
    profile: {
      site: profile.site ?? 'US',
      budget: profile.budget ?? {},
      capabilities: profile.capabilities ?? {},
      experience: profile.experience ?? 'none',
      risk: profile.risk ?? 'conservative',
      constraints: {
        maxWeightKg: profile.constraints?.maxWeightKg ?? null,
        moqMax: profile.constraints?.moqMax ?? null,
        noCertification: profile.constraints?.noCertification !== false,
        maxVariationCount: profile.constraints?.maxVariationCount ?? null,
      },
      goals: profile.goals ?? {},
      preferences: profile.preferences ?? {},
    },
    gates: (baseline.gates ?? []).map((g) => ({
      key: g.key,
      label: g.label,
      mode: g.mode,
      value: g.value,
      ceiling: g.ceiling,
      unlockable: Boolean(g.unlockable),
      baselineReason: g.reason,
    })),
  };
}

// ── 画像入口门槛：agent 输出校验、应用与回退（2026-12-19）

function reject(out, gate, reason) {
  out.rejected.push({key: gate.key, label: gate.label, reason});
}

function publicGate(g) {
  return {
    key: g.key,
    label: g.label,
    mode: g.mode,
    value: g.value,
    baseline: g.baseline,
    ceiling: g.ceiling,
    unlockable: Boolean(g.unlockable),
    reason: g.reason,
    source: g.source ?? 'baseline',
    ...(g.overridden ? {overridden: true, profileCeiling: g.profileCeiling ?? null} : {}),
  };
}

function applyGates(policy, gates) {
  const byKey = new Map(gates.map((g) => [g.key, g]));
  const age = byKey.get('ageMaxMonths');
  const variation = byKey.get('maxVariationCount');
  const cert = byKey.get('certification');
  const price = byKey.get('priceBand');
  const sales = byKey.get('salesBand');
  const modes = {};
  for (const g of gates) modes[g.key] = g.mode;
  return {
    ...policy,
    ...(age ? {ageMaxMonths: age.value} : {}),
    ...(variation ? {maxVariationCount: variation.value} : {}),
    ...(cert ? {dropCertRequired: cert.value === true} : {}),
    ...(price ? {priceMin: price.value.min, priceMax: price.value.max} : {}),
    ...(sales ? {salesMin: sales.value.min, salesMax: sales.value.max} : {}),
    entryGateModes: modes,
  };
}

const cloneGate = (g) => ({
  ...g,
  value: g.value && typeof g.value === 'object' ? {...g.value} : g.value,
  baseline: g.baseline && typeof g.baseline === 'object' ? {...g.baseline} : g.baseline,
  ceiling: g.ceiling && typeof g.ceiling === 'object' ? {...g.ceiling} : g.ceiling,
  source: 'baseline',
});

/**
 * 纯校验：把 agent 的输出按画像能力上限逐条审，超上限/无能力放宽一律驳回。
 * @param {{profile?:object, policy?:object, aiResult?:{ok?:boolean,value?:object,model?:string,errors?:string[]}}} input
 */
export function resolveEntryPolicy({profile = {}, policy = null, aiResult = null, overrides = {}} = {}) {
  const basePolicy = resolveEntryPolicyBase(profile, policy);
  const baseline = buildEntryPolicyBaseline(profile, basePolicy);
  const gates = baseline.gates.map(cloneGate);
  const out = {adjustments: [], rejected: [], model: aiResult?.model ?? null};
  const helperDeps = {GATE_LABELS, cleanReason, gateNumber, reject};
  applyDroppedAndOverrides(aiResult, gates, out, overrides, helperDeps);
  const applied = aiResult?.ok && aiResult.value && typeof aiResult.value === 'object';
  if (!applied) {
    const why = aiResult?.errors?.length
      ? `入口策略任务没跑成（${String(aiResult.errors[0]).slice(0, 100)}），按画像固定规则`
      : '入口策略任务没有可用输出，按画像固定规则';
    return {
      policy: applyGates(basePolicy, gates),
      entryPolicy: {
        version: ENTRY_POLICY_VERSION,
        source: 'fallback',
        model: out.model,
        summary: why,
        gates: gates.map(publicGate),
        adjustments: [],
        rejected: out.rejected,
        overrides: Object.keys(overrides ?? {}).filter((k) => overrides[k]),
      },
    };
  }

  const proposals = {
    ...(aiResult.value.gates && typeof aiResult.value.gates === 'object' ? aiResult.value.gates : {}),
  };
  pruneOverriddenProposals(gates, proposals, out, helperDeps);
  const byKey = new Map(gates.map((g) => [g.key, g]));
  const setApplied = (g, extra) => {
    Object.assign(g, extra, {source: 'agent'});
    out.adjustments.push({key: g.key, label: g.label, mode: g.mode, value: g.value, reason: g.reason});
  };
  applyAgeMaxMonthsProposal(byKey, proposals, out, setApplied, helperDeps);
  applyVariationProposal(byKey, proposals, out, setApplied, helperDeps);
  applyCertificationProposal(byKey, proposals, out, setApplied, helperDeps);
  applyBandProposals(byKey, proposals, out, setApplied, helperDeps);
  const summary = cleanReason(aiResult.value.summary) ?? '按画像能力上限裁定入口门槛';
  return {
    policy: applyGates(basePolicy, gates),
    entryPolicy: {
      version: ENTRY_POLICY_VERSION,
      source: 'agent',
      model: out.model,
      summary,
      gates: gates.map(publicGate),
      adjustments: out.adjustments,
      rejected: out.rejected,
      overrides: Object.keys(overrides ?? {}).filter((k) => overrides[k]),
    },
  };
}

/** 跑 `entry-policy` 任务并校验；任何抛错都回退底线（不拖垮主流程）。 */
export async function runEntryPolicyAgent({profile = {}, policy = null, runTask, log = () => {}, overrides = {}} = {}) {
  const basePolicy = resolveEntryPolicyBase(profile, policy);
  const baseline = buildEntryPolicyBaseline(profile, basePolicy);
  const input = buildEntryPolicyInput(profile, baseline);
  let aiResult;
  if (typeof runTask === 'function') {
    try {
      const res = await runTask('entry-policy', input, {retries: 1, timeoutMs: 120000});
      aiResult = res
        ? {
            ok: Boolean(res.ok),
            value: res.value ?? null,
            model: res.model ?? null,
            errors: res.errors ?? [],
            dropped: Array.isArray(res.dropped) ? res.dropped : [],
          }
        : {ok: false, errors: ['入口策略任务没有返回']};
    } catch (e) {
      aiResult = {ok: false, errors: [String(e?.message ?? e).slice(0, 160)]};
    }
  } else {
    aiResult = {ok: false, errors: ['没有可用的模型任务通道']};
  }
  const resolved = resolveEntryPolicy({profile, policy: basePolicy, aiResult, overrides});
  const ep = resolved.entryPolicy;
  const gateText = ep.gates
    .map((g) => {
      const value =
        g.key === 'certification'
          ? ''
          : g.value === null
            ? '=不限'
            : typeof g.value === 'object'
              ? `=${g.value.min}–${g.value.max}`
              : `=${g.value}`;
      return `${GATE_LABELS[g.key] ?? g.key}${g.mode === 'soft' ? '软' : '硬'}${value}`;
    })
    .join(' / ');
  log(
    `画像入口策略：${ep.source === 'agent' ? `agent${ep.model ? `（${ep.model}）` : ''}` : '固定规则回退'}` +
      `｜${gateText}` +
      (ep.rejected.length ? `｜驳回 ${ep.rejected.length} 条超画像能力上限的放宽` : ''),
  );
  return resolved;
}

// ── 画像入口门槛：软门槛打标签（不淘汰）、确定性排序与报告渲染（2026-12-19）

/** 上架月数不限（null）时只用于排序的参考月数（自定线）：越老余量越低，不淘汰、不打标签。 */
export const AGE_RANK_REF_MONTHS = 36;
export const ageRankLimit = (ageMaxMonths) =>
  ageMaxMonths === null || ageMaxMonths === undefined ? AGE_RANK_REF_MONTHS : ageMaxMonths;

/**
 * 软门槛只打标签：超出软门槛的候选返回提醒文字（进 pick.softWarnings / softGateHits，排序靠后），不淘汰。
 * 硬门槛由入口的 gateProduct / variationLimitReason / 认证淘汰照常处理。
 */
export function entrySoftGateHits(candidate = {}, policy = {}) {
  const modes = policy.entryGateModes ?? {};
  const hits = [];
  if (modes.ageMaxMonths === 'soft') {
    const max = numOrNull(policy.ageMaxMonths);
    // max 为 null = 显式不设上架月数上限（默认已是 24 硬门，只有显式不限才走这里），不缺数待核、也不打标签
    if (max !== null) {
      const age = numOrNull(candidate.ageMonths);
      if (age === null) hits.push('上架月数缺失，待核（软门槛）');
      else if (age > max) hits.push(`上架 ${age} 个月 > ${max}（软门槛，只打标签不淘汰）`);
    }
  }
  if (modes.maxVariationCount === 'soft') {
    const vc = numOrNull(candidate.variationCount ?? candidate.signals?.variationCount);
    const max = numOrNull(policy.maxVariationCount);
    // 2026-12-19 复核补：软门槛下缺数也要标待核，不能当“已满足”静默进池
    if (vc === null) hits.push('变体数缺失，待核（软门槛）');
    else if (max !== null && vc > max) hits.push(`变体 ${vc} 个 > ${max} 个（软门槛，只打标签不淘汰）`);
  }
  if (modes.priceBand === 'soft') {
    const price = numOrNull(candidate.price);
    const min = numOrNull(policy.priceMin);
    const max = numOrNull(policy.priceMax);
    if (price === null) hits.push('售价缺失，待核（软门槛）');
    else if ((min !== null && price < min) || (max !== null && price > max))
      hits.push(`售价 ${price} 不在 ${min ?? '?'}–${max ?? '?'}（软门槛，只打标签不淘汰）`);
  }
  if (modes.salesBand === 'soft') {
    const sales = numOrNull(candidate.sales);
    const min = numOrNull(policy.salesMin);
    const max = numOrNull(policy.salesMax);
    if (sales === null) hits.push('月销缺失，待核（软门槛）');
    else if ((min !== null && sales < min) || (max !== null && sales > max))
      hits.push(
        `月销 ${sales} 不在 ${max === null ? `≥ ${min ?? '?'}` : `${min ?? '?'}–${max ?? '?'}`}（软门槛，只打标签不淘汰）`,
      );
  }
  if (modes.certification === 'soft' && candidate.certification?.hard?.length) {
    hits.push(`需要认证：${candidate.certification.hard.join('、')}（软门槛，只打标签不淘汰）`);
  }
  return hits;
}

/** 软门槛命中数（确定性扣分用：数越大越往后排；0 表示没有软门槛命中）。 */
export function softGatePenalty(candidate = {}) {
  return Array.isArray(candidate.softGateHits) ? candidate.softGateHits.length : 0;
}

/** 确定性排序比较器：软门槛命中多的排在后面（配合稳定排序保留原相对顺序）。 */
export function compareSoftGateHits(a, b) {
  return softGatePenalty(a) - softGatePenalty(b);
}

/** 报告一节：入口门槛策略来源、每条门槛模式/阈值/理由。 */
/** 区间文案（2026-12-23：max 为 null 代表不设上限，不能拼成 "100–null"） */
const bandText = (lo, hi) => (hi === null || hi === undefined ? `≥ ${lo}` : `${lo}–${hi}`);

export function entryPolicyLines({entryPolicy, policy = null} = {}) {
  if (!entryPolicy || !Array.isArray(entryPolicy.gates) || !entryPolicy.gates.length) return [];
  const source =
    entryPolicy.source === 'agent'
      ? `本地/云端策略 agent${entryPolicy.model ? `（${entryPolicy.model}）` : ''}`
      : '固定规则回退（模型没跑成或输出不合规）';
  const L = ['### 画像入口门槛（本轮按画像定）', ''];
  L.push(`来源：${source}。${entryPolicy.summary ? `${entryPolicy.summary}。` : ''}`);
  if (entryPolicy.adjustments?.length) L.push(`本次 agent 调整 ${entryPolicy.adjustments.length} 条；`);
  if (entryPolicy.rejected?.length) {
    L.push(
      `驳回 ${entryPolicy.rejected.length} 条超画像能力上限/无能力放宽的提议：` +
        entryPolicy.rejected.map((r) => `${r.label ?? r.key}（${r.reason}）`).join('；') +
        '。',
    );
  }
  L.push('| 门槛 | 模式 | 阈值 | 为什么 |', '| --- | --- | --- | --- |');
  for (const g of entryPolicy.gates) {
    const value =
      g.key === 'certification'
        ? g.value === true
          ? '要认证就淘汰'
          : '要认证只打标签'
        : g.value === null
          ? '不限'
          : typeof g.value === 'object'
            ? bandText(g.value.min, g.value.max)
            : String(g.value);
    // 显式覆盖的门槛理由已写明“取实际值（画像基线…）”，不再把画像上限贴在阈值后造成“36（上限 24）”矛盾
    const ceiling =
      g.key === 'certification' || g.overridden
        ? ''
        : g.ceiling === null
          ? ''
          : typeof g.ceiling === 'object'
            ? `（上限 ${g.ceiling.max === null || g.ceiling.max === undefined ? `≥ ${g.ceiling.min}` : `${g.ceiling.min}–${g.ceiling.max}`}）`
            : `（上限 ${g.ceiling}）`;
    const modeText =
      g.key === 'maxVariationCount' && g.value === null
        ? '不限（不淘汰）'
        : g.mode === 'soft'
          ? '软门槛（打标签+排序靠后，不淘汰）'
          : '硬门槛（不达线就淘汰）';
    L.push(`| ${g.label} | ${modeText} | ${value}${ceiling} | ${g.reason} |`);
  }
  if (policy?.entryGateModes) {
    const soft = Object.entries(policy.entryGateModes)
      .filter(([, mode]) => mode === 'soft')
      .map(([key]) => GATE_LABELS[key] ?? key);
    L.push('', soft.length ? `软门槛：${soft.join('、')}（只打标签不淘汰）` : '所有门槛都是硬门槛（不达线就淘汰）。');
  }
  L.push('');
  return L;
}

/** 报告表格模型（Markdown 与网页版共用）：来源、模式、阈值、理由、驳回/调整说明。 */
export function entryPolicyTable(entryPolicy) {
  if (!entryPolicy || !Array.isArray(entryPolicy.gates) || !entryPolicy.gates.length) return null;
  const source =
    entryPolicy.source === 'agent'
      ? `本地/云端策略 agent${entryPolicy.model ? `（${entryPolicy.model}）` : ''}`
      : '固定规则回退（模型没跑成或输出不合规）';
  const rows = entryPolicy.gates.map((g) => {
    const value =
      g.key === 'certification'
        ? g.value === true
          ? '要认证就淘汰'
          : '要认证只打标签'
        : g.value === null
          ? '不限'
          : typeof g.value === 'object'
            ? bandText(g.value.min, g.value.max)
            : String(g.value);
    const mode =
      g.key === 'maxVariationCount' && g.value === null
        ? '不限（不淘汰）'
        : g.mode === 'soft'
          ? '软门槛（打标签+排序靠后，不淘汰）'
          : '硬门槛（不达线就淘汰）';
    return [g.label ?? g.key, mode, value, g.reason ?? ''];
  });
  const note = [
    `来源：${source}。${entryPolicy.summary ?? ''}`,
    entryPolicy.adjustments?.length ? `本次 agent 调整 ${entryPolicy.adjustments.length} 条。` : '',
    entryPolicy.rejected?.length
      ? `驳回 ${entryPolicy.rejected.length} 条超画像能力上限/无能力放宽的提议：${entryPolicy.rejected
          .map((r) => `${r.label ?? r.key}（${r.reason}）`)
          .join('；')}。`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    title: '画像入口门槛（本轮按画像定）',
    headers: ['门槛', '模式', '阈值', '为什么'],
    rows,
    note,
  };
}
