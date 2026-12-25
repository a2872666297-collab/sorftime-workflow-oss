// ask.mjs — 卖家一句话 → 结构化请求（ask.json）的契约与校验
//
// 分工（2026-12-02 定）：**理解归大模型，校验归这里。**
//   大模型负责把"帮我选十个测品"读成 {stages:[1], preset:'selection-white-label', wants:{count:10}}；
//   本文件负责确认这些字段是真的——环节存在吗？参数存在吗？还缺什么？
// 为什么校验在程序里：大模型会记错参数名、会编不存在的环节；静默忽略就是昨天误路由的同类错。
//
// 契约文档：docs/ask-schema.md
import {readFileSync} from 'node:fs';
import {loadCatalog, PROGRAMS, PLATFORM_DEFAULT_PRESET, isPlaceholder} from './catalog.mjs';
import {SELECT_PRESETS} from './select/presets.mjs';

export const ASK_VERSION = 1;

/** 允许出现在 ask.json 顶层的键。多一个都算错——宁可拒，不许猜。 */
export const ASK_FIELDS = Object.freeze([
  'version',
  'utterance',
  'platform',
  'site',
  // 多平台联合选品（2026-12-08）：同一个选品环节按这几个平台各跑一遍，在同一条链里，跑完合一张对照。至少两个
  'platforms',
  'intent',
  'stages',
  'preset',
  'params',
  'wants',
  'targets',
  'assumptions',
  'confidence',
  // 三种"听不懂"里，除了"没说清楚"（走默认套餐+提问），另外两种必须显式写出来，
  // 不许硬套一个像的环节去跑（2026-12-02 的教训）：
  'unsupported', // 系统没这个能力：{what, why}
  'ambiguous', // 一句话两种理解：{options:[{label, stages}]}
]);

const TARGET_KINDS = Object.freeze(['asin', 'product', 'shop', 'category']);

/** 环节编号或 key → 目录里的环节定义；找不到返回 null */
export function resolveStage(doc, ref) {
  const stages = doc?.stages ?? [];
  if (typeof ref === 'number' || /^\d+$/.test(String(ref))) {
    return stages.find((s) => Number(s.num) === Number(ref)) ?? null;
  }
  return stages.find((s) => s.key === String(ref)) ?? null;
}

/** 数据面：按编号（workflows.json 里的老编号）或 key 找；找不到返回 null */
export function resolveSurface(doc, ref) {
  const surfaces = doc?.dataSurfaces ?? [];
  if (typeof ref === 'number' || /^\d+$/.test(String(ref)))
    return surfaces.find((s) => Number(s.num) === Number(ref)) ?? null;
  return surfaces.find((s) => s.key === String(ref)) ?? null;
}

/**
 * ask 里写的一个编号 / key → 要跑什么：环节、数据面，或老编号带进来的选品预设。
 * 顺序与 catalog.toArgv 一致：环节（编号或 key）→ 数据面（编号或 key）→ 老编号别名。
 * 2026-12-08 以前这里只认 14 个环节，辅助分析（趋势 / 类目体检 / 深挖这些）进不了一条链，只能手跑两次再自己汇总。
 */
export function resolveTarget(doc, ref) {
  const stage = resolveStage(doc, ref);
  if (stage) return {kind: 'stage', stage};
  const surface = resolveSurface(doc, ref);
  if (surface) return {kind: 'surface', surface};
  if (!/^\d+$/.test(String(ref))) return null;
  const alias = doc?.aliases?.[String(ref)] ?? null;
  if (alias?.type === 'preset') {
    const presetStage = resolveStage(doc, alias.stage);
    return presetStage ? {kind: 'preset', preset: alias.preset, stage: presetStage} : null;
  }
  if (alias?.type === 'surface') {
    const aliased = resolveSurface(doc, alias.key);
    if (aliased) return {kind: 'surface', surface: aliased};
  }
  return null;
}

/** 该环节 / 数据面能带哪些参数（按它背后的程序取） */
function allowedFlagsOf(stage) {
  const set = new Set(PROGRAMS[stage?.program]?.flags ?? []);
  // 选品环节（2026-12-11 修）：点名了打法时，入口会改走蓝海主线（blueoceanStep），
  // 但 ask.json 的校验只按 select 的参数表放行——`mode` / `ad-audit` / 蓝海自己的线
  // 全被判"不认识"。这里把蓝海的参数并进来；非亚马逊平台用不上这些参数，route 会自己过滤。
  if (stage?.key === 'selection') {
    for (const f of PROGRAMS.blueocean?.flags ?? []) set.add(f);
  }
  return set;
}

/**
 * 校验并归一化一份 ask。返回 {ok, errors[], ask}——ask 是补了默认值后的版本。
 * 只挑错，不猜意图：意图对不对是大模型的事，这里只管"你说的东西存不存在"。
 */
function validateAskEnvelope(raw, errors) {
  const list = raw.stages;
  const blocked = raw.unsupported || raw.ambiguous;
  for (const k of Object.keys(raw)) {
    if (!ASK_FIELDS.includes(k)) errors.push(`不认识的字段：${k}（允许：${ASK_FIELDS.join('、')}）`);
  }
  if (raw.version !== undefined && Number(raw.version) !== ASK_VERSION) {
    errors.push(`version 只认 ${ASK_VERSION}，给的是 ${raw.version}`);
  }
  if (!Array.isArray(list) || !list.length) {
    // 说了"做不到"或"有两种理解"时，本来就不该有 stages
    if (!blocked) errors.push('stages 必须是非空数组（要跑哪些环节，例如 [1] 或 ["selection"]）');
  } else if (blocked) {
    errors.push('unsupported / ambiguous 与 stages 互斥：既然还没定跑什么，就别填 stages');
  }
  if (raw.unsupported) {
    if (typeof raw.unsupported !== 'object' || !raw.unsupported.what)
      errors.push('unsupported 要有 what（做不到的是什么）');
  }
  if (raw.ambiguous) {
    const opts = raw.ambiguous?.options;
    if (!Array.isArray(opts) || opts.length < 2) errors.push('ambiguous.options 至少要有两种理解');
    else {
      for (const o of opts) if (!o?.label) errors.push('ambiguous.options 每一项要有 label');
    }
  }
}

function resolveAskTargets(raw, doc, errors) {
  const list = raw.stages;
  const stages = [];
  const surfaces = [];
  const flow = [];
  const presetRefs = [];
  const seenPresets = new Set();
  for (const ref of Array.isArray(list) ? list : []) {
    const t = resolveTarget(doc, ref);
    if (!t) {
      errors.push(`没有这个环节：${ref}（用 run.mjs --menu 看环节，run.mjs --list 看数据面和预设）`);
      continue;
    }
    if (t.kind === 'surface') {
      const first = !surfaces.some((x) => x.num === t.surface.num);
      if (first) surfaces.push(t.surface);
      if (first) flow.push({kind: 'surface', num: t.surface.num, key: t.surface.key});
      continue;
    }
    if (t.kind === 'preset') {
      const first = !seenPresets.has(t.preset);
      seenPresets.add(t.preset);
      if (first) presetRefs.push(t.preset);
      if (!stages.some((x) => x.num === t.stage.num)) stages.push(t.stage);
      if (first) flow.push({kind: 'preset', preset: t.preset, num: t.stage.num});
      continue;
    }
    const first = !stages.some((x) => x.num === t.stage.num);
    if (first) stages.push(t.stage);
    if (first) flow.push({kind: 'stage', num: t.stage.num});
  }
  return {stages, surfaces, flow, presetRefs};
}

function validateAskPreset(raw, doc, stages, presetRefs, errors) {
  if (raw.preset !== undefined && raw.preset !== null && raw.preset !== '') {
    const sel = (doc?.stages ?? []).find((s) => s.key === 'selection');
    const known = (sel?.presets ?? []).some((p) => p.key === String(raw.preset));
    if (!known) errors.push(`没有这个选品预设：${raw.preset}（用 run.mjs --list 看预设表）`);
    if (!stages.some((s) => s.key === 'selection')) errors.push('给了 preset，但 stages 里没有选品环节（1）');
    const clash = presetRefs.filter((k) => k !== String(raw.preset));
    if (clash.length)
      errors.push(`stages 里的编号已经带了选品预设（${clash.join('、')}），不要再另写 preset（${raw.preset}）：留一个`);
  }
}

function resolveAskPlatform(raw, presetRefs, errors) {
  const presetPlatform = presetRefs.length ? String(SELECT_PRESETS[presetRefs[0]]?.platform ?? '') : '';
  // 多平台联合选品：platforms 至少两个、都得是能上架选品的平台；主平台 platform 必须在其中一个
  const knownPlatforms = Object.keys(PLATFORM_DEFAULT_PRESET);
  let chainPlatforms = null;
  if (raw.platforms !== undefined && raw.platforms !== null) {
    if (!Array.isArray(raw.platforms) || raw.platforms.length < 2) {
      errors.push('platforms 至少写两个平台才有对照（只跑一个用 platform）');
    } else {
      chainPlatforms = [...new Set(raw.platforms.map((x) => String(x).toLowerCase()))];
      for (const p of chainPlatforms)
        if (!knownPlatforms.includes(p))
          errors.push(`platforms 里有不认识的平台：${p}（只认 ${knownPlatforms.join(' / ')}）`);
      if (raw.platform && !chainPlatforms.includes(String(raw.platform).toLowerCase()))
        errors.push(`platform（${raw.platform}）必须写在 platforms 里`);
    }
  }
  const platform =
    raw.platform !== undefined && raw.platform !== null && raw.platform !== ''
      ? String(raw.platform).toLowerCase()
      : chainPlatforms?.[0] || presetPlatform || 'amazon';
  return {platform, chainPlatforms};
}

function validateAskParams(params, stages, surfaces, errors) {
  if (typeof params !== 'object' || Array.isArray(params)) {
    errors.push('params 必须是对象，例如 {"capital-cap": 500}');
  } else {
    const allowed = new Set();
    for (const s of [...stages, ...surfaces]) for (const f of allowedFlagsOf(s)) allowed.add(f);
    // 选品以外没给环节时，也允许选品参数（常见写法：stages=[1] 省略参数表）
    for (const k of Object.keys(params)) {
      if (!allowed.has(k)) errors.push(`环节 ${[...stages, ...surfaces].map((s) => s.num).join('/')} 不认识参数：${k}`);
      if (isPlaceholder(params[k])) errors.push(`参数 ${k} 还是占位符 ${params[k]}，跑起来等于没给`);
    }
  }
}

function validateAskWants(wants, errors) {
  if (typeof wants !== 'object' || Array.isArray(wants)) {
    errors.push('wants 必须是对象，例如 {"count": 10}');
  } else {
    for (const k of Object.keys(wants))
      if (!['count', 'budget'].includes(k)) errors.push(`wants 不认识的字段：${k}（只认 count / budget）`);
    if (wants.count !== undefined && wants.count !== null) {
      const n = Number(wants.count);
      if (!Number.isInteger(n) || n <= 0) errors.push(`wants.count 必须是正整数，给的是 ${wants.count}`);
    }
  }
}

function validateAskTargets(targets, errors) {
  if (!Array.isArray(targets)) errors.push('targets 必须是数组');
  else {
    for (const t of targets) {
      if (!t || typeof t !== 'object') {
        errors.push('targets 里每一项要是对象，例如 {"kind":"asin","id":"B0…"}');
        continue;
      }
      if (!TARGET_KINDS.includes(String(t.kind)))
        errors.push(`targets.kind 只认 ${TARGET_KINDS.join(' / ')}，给的是 ${t.kind}`);
      if (!t.id) errors.push('targets 里缺 id');
    }
  }
}

function validateAskConfidence(raw, errors) {
  if (raw.confidence !== undefined) {
    const c = Number(raw.confidence);
    if (!(c >= 0 && c <= 1)) errors.push(`confidence 要在 0–1 之间，给的是 ${raw.confidence}`);
  }
}

function validateAskStageTarget(raw, stages, targets, params, errors) {
  if (raw.stages && stages.length && stages.some((s) => s.program === 'stage')) {
    const hasTarget = targets.some((t) => t.id) || params.id || params.keyword || params.asin;
    if (!hasTarget) errors.push('跑环节剧本（诊断类）需要一个商品：targets 里给 asin，或 params 里给 id/keyword');
  }
}

function buildAsk(raw, {platform, chainPlatforms, stages, flow, surfaces, presetRefs, params, wants, targets}) {
  return {
    version: ASK_VERSION,
    utterance: String(raw.utterance ?? ''),
    platform,
    site: raw.site ?? null,
    // 多平台联合选品：没写就是 null（只按主平台跑）
    platforms: chainPlatforms && chainPlatforms.length > 1 ? chainPlatforms : null,
    intent: raw.intent ?? null,
    stages: stages.map((s) => s.num),
    stageKeys: stages.map((s) => s.key),
    // 一条链：按卖家写的顺序，每一步是环节（stage）/ 老编号带进来的选品预设（preset）/ 数据面（surface）
    flow,
    // 数据面定义（flow 里 kind=surface 的那些），计划层按它拼 market/dive/brief 的参数
    surfaces,
    preset: raw.preset ? String(raw.preset) : (presetRefs[0] ?? null),
    presets: raw.preset ? [String(raw.preset)] : [...presetRefs],
    params,
    wants: {count: wants.count ?? null, budget: wants.budget ?? null},
    targets,
    assumptions: Array.isArray(raw.assumptions) ? raw.assumptions.map(String) : [],
    confidence: raw.confidence === undefined ? null : Number(raw.confidence),
    // "做不到" / "有两种理解"：原样带下去，由计划层显式回给卖家，绝不静默忽略
    unsupported: raw.unsupported
      ? {what: String(raw.unsupported.what), why: raw.unsupported.why ? String(raw.unsupported.why) : null}
      : null,
    ambiguous: raw.ambiguous
      ? {
          options: raw.ambiguous.options.map((o) => ({
            label: String(o.label),
            stages: Array.isArray(o.stages) ? o.stages : [],
          })),
        }
      : null,
  };
}

export function validateAsk(raw, doc = loadCatalog()) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {ok: false, errors: ['ask 必须是一个对象'], ask: null};
  }
  validateAskEnvelope(raw, errors);
  const {stages, surfaces, flow, presetRefs} = resolveAskTargets(raw, doc, errors);
  validateAskPreset(raw, doc, stages, presetRefs, errors);
  const {platform, chainPlatforms} = resolveAskPlatform(raw, presetRefs, errors);
  const params = raw.params ?? {};
  validateAskParams(params, stages, surfaces, errors);
  const wants = raw.wants ?? {};
  validateAskWants(wants, errors);
  const targets = raw.targets ?? [];
  validateAskTargets(targets, errors);
  validateAskConfidence(raw, errors);
  validateAskStageTarget(raw, stages, targets, params, errors);
  const ask =
    errors.length === 0
      ? buildAsk(raw, {platform, chainPlatforms, stages, flow, surfaces, presetRefs, params, wants, targets})
      : null;
  return {ok: errors.length === 0, errors, ask};
}

/** 从文件读一份 ask（不存在或不是 JSON 就直说） */
export function loadAsk(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`读不到 ask 文件：${path}（先用 docs/ask-schema.md 的格式写一份）`);
  }
  try {
    // 去掉 BOM：Windows 上记事本/PowerShell 存出来的 UTF-8 常带 BOM，JSON.parse 会直接报错
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`ask 不是合法 JSON：${path}（${String(err?.message ?? err).slice(0, 60)}）`, {cause: err});
  }
}
