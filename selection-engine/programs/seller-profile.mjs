// seller-profile.mjs — 卖家画像：卖家什么都不说时，也要能跑（2026-12-02）
//
// 设计见 docs/卖家入口与路由.md。三条纪律：
//   ① 不追问卖家：最多问 1–2 个决定分叉的问题，其余用默认值跑；
//   ② 默认值只有这一份，可覆盖（CLI/配置），别散在各程序里；
//   ③ 报告第一屏必须写"按什么假设跑"和"哪些结论会翻盘"。
import {readFileSync, writeFileSync, existsSync, unlinkSync} from 'node:fs';
export {cnNumber, parseCapitalUsd, CNY_PER_USD} from './budget-parse.mjs';
import {resolve} from 'node:path';
import {creditFloorPerCallFor, defaultMaxCalls, BLUEO_CREDIT_BUDGET} from '../platforms/core/budget.mjs';

/** 画像文件名：第一次说过就存下来，下次自动沿用（卖家不用重说） */
export const PROFILE_FILE = '.seller-profile.json';

/** 读画像文件；没有/坏了/已过期都返回 null，不拦路（只返回干净字段，不含 _meta） */
export function loadProfileFile(dir = process.cwd(), {now = new Date()} = {}) {
  try {
    const p = resolve(dir, PROFILE_FILE);
    if (!existsSync(p)) return null;
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    const exp = raw._meta?.expiresAt ? Date.parse(raw._meta.expiresAt) : NaN;
    if (Number.isFinite(exp) && now.getTime() > exp) return null;
    const clean = {};
    for (const k of Object.keys(DEFAULT_PROFILE)) if (raw[k] !== undefined) clean[k] = raw[k];
    return clean;
  } catch {
    return null;
  }
}

/** 查看画像文件与记忆元数据（来源、更新时间、是否过期），供用户检查自己的记忆 */
export function inspectProfileFile(dir = process.cwd(), {now = new Date()} = {}) {
  const p = resolve(dir, PROFILE_FILE);
  if (!existsSync(p)) return {exists: false, path: p, profile: null, meta: null, expired: false};
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    const meta = raw?._meta && typeof raw._meta === 'object' ? raw._meta : null;
    const exp = meta?.expiresAt ? Date.parse(meta.expiresAt) : NaN;
    const expired = Number.isFinite(exp) && now.getTime() > exp;
    const profile = {};
    for (const k of Object.keys(DEFAULT_PROFILE)) if (raw?.[k] !== undefined) profile[k] = raw[k];
    return {exists: true, path: p, profile, meta, expired};
  } catch {
    return {exists: true, path: p, profile: null, meta: null, expired: false, corrupted: true};
  }
}

/** 删除画像文件（用户随时可清除记忆） */
export function clearProfileFile(dir = process.cwd()) {
  const p = resolve(dir, PROFILE_FILE);
  if (!existsSync(p)) return false;
  unlinkSync(p);
  return true;
}

/** 存画像文件；只存认识的字段并附带记忆来源与时间戳（不把命令行垃圾写进去） */
export function saveProfileFile(
  profile,
  dir = process.cwd(),
  {source = 'user', ttlDays = null, now = new Date()} = {},
) {
  const clean = {};
  for (const k of Object.keys(DEFAULT_PROFILE)) if (profile?.[k] !== undefined) clean[k] = profile[k];
  const updatedAt = now.toISOString();
  const expiresAt =
    Number.isFinite(Number(ttlDays)) && Number(ttlDays) > 0
      ? new Date(now.getTime() + Number(ttlDays) * 86400_000).toISOString()
      : null;
  const payload = {...clean, _meta: {version: 1, source: String(source), updatedAt, expiresAt}};
  writeFileSync(resolve(dir, PROFILE_FILE), `${JSON.stringify(payload, null, 2)}\n`);
  return clean;
}

export const DEFAULT_PROFILE = Object.freeze({
  platform: 'amazon',
  site: 'US',
  mode: '铺货', // 铺货 / 精铺 / 精品 / 品牌化
  capitalCapUsd: 500, // 首批资金上限（项目自定线，不是行业标准）
  factory: false, // 有没有工厂/稳定工厂关系（决定能不能碰带电、儿童类目）
  ownBrand: false, // 有没有自有品牌
  brandAuthorized: false, // 能不能拿品牌代理授权
  goal: '先跑出 3 个能测的品',
  myShop: null, // 卖家自己的店铺 id（说一次就记住）
});

/** 资金三档情景：不追问，按情景给结论，让卖家自己对号入座 */
export const CAPITAL_TIERS = Object.freeze([
  {id: 'trial', label: '试水档 ≤$500', capitalCapUsd: 500, what: '低客单、轻小件、无认证'},
  {id: 'small', label: '小卖档 $500–$3,000', capitalCapUsd: 3000, what: '中客单、可少量试认证'},
  {id: 'stock', label: '备货档 $3,000–$20,000', capitalCapUsd: 20000, what: '带电、中高客单、可备货'},
]);

/**
 * 解析卖家画像：说了就用，没说用默认，缺的部分标出来。
 * @param {object} input 卖家/调用方给的信息（可以只有一两个字段）
 * @returns {{profile:object, level:'L1'|'L2'|'L3', given:string[], assumed:string[]}}
 */
export function resolveProfile(input = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    if (v === null || v === undefined || v === '') continue;
    if (v === '<待确认>') continue;
    clean[k] = v;
  }
  const profile = {...DEFAULT_PROFILE, ...clean};
  const given = Object.keys(clean).filter((k) => k in DEFAULT_PROFILE);
  const assumed = Object.keys(DEFAULT_PROFILE).filter((k) => !given.includes(k));
  const level = given.length === 0 ? 'L3' : assumed.length ? 'L2' : 'L1';
  return {profile, level, given, assumed};
}

/** 报告第一屏：按什么假设跑的（Markdown） */
export function renderProfileHeader({profile, level, assumed} = resolveProfile()) {
  const levelText =
    level === 'L1' ? '卖家说全了' : level === 'L2' ? '卖家说了一部分，其余按默认' : '卖家没说，全部按默认画像';
  const L = [
    `**跑之前先说明（${levelText}）**`,
    `- 平台/站点：${profile.platform} ${profile.site}`,
    `- 打法：${profile.mode}｜目标：${profile.goal}`,
    `- 首批资金上限：$${profile.capitalCapUsd}（项目自定线，不是行业标准）`,
    `- 供应链：${profile.factory ? '有工厂/稳定工厂关系' : '无工厂，1688 拿货'}`,
    `- 品牌：${profile.ownBrand ? '自有品牌' : profile.brandAuthorized ? '有品牌授权' : '无品牌、无授权'}`,
  ];
  if (assumed.length) L.push(`- 其中**假设**的部分：${assumed.join('、')}（如果不是，改这几个值重跑）`);
  return L.join('\n');
}

/** 报告末尾：哪些结论会翻盘（按资金三档） */
export function renderSensitivity({tiers = CAPITAL_TIERS} = {}) {
  const L = ['**如果你的情况不一样，这些结论会翻盘：**'];
  for (const t of tiers) L.push(`- ${t.label}：能做的是「${t.what}」；对照上面的清单看哪些会被放开或拦下`);
  L.push('- 有工厂/自有品牌：认证类、品牌类品会从"不做"变成"可做"');
  return L.join('\n');
}

/** 一句话：这轮按谁的画像跑的（日志/报告标题用） */
export function profileLine(resolved = resolveProfile()) {
  const {profile, level} = resolved;
  return `画像(${level})：${profile.platform} ${profile.site} / ${profile.mode} / 首批 ≤$${profile.capitalCapUsd}${profile.factory ? ' / 有工厂' : ''}${profile.ownBrand ? ' / 自有品牌' : ''}`;
}

/**
 * 四种打法（不是标签，是阶段与资源分配）。数字区间是经验值，写清"自己定的"，不是平台规则。
 */
export const PLAYBOOKS = Object.freeze({
  铺货: {
    id: '铺货',
    what: '批量上架低客单轻小件，靠数量和上新拿自然流量',
    capitalHint: '首批单 SKU ≤$300，总盘子 $500–$2,000',
    minCapitalUsd: 500,
    fit: (p) => p.capitalCapUsd >= 500,
    why: '门槛最低、试错便宜；缺点是同质化、价格战',
    watch: '别碰带电/儿童/品牌货（认证与授权过不了）',
  },
  精铺: {
    id: '精铺',
    what: '同时测 3–5 个款，每个只备 30–50 件，用数据筛出 1–2 个再加注',
    capitalHint: '总盘子 $2,000–$8,000（3–5 个款同时压货）',
    minCapitalUsd: 2000,
    fit: (p) => p.capitalCapUsd >= 2000,
    why: '比铺货有筛选，比精品试错便宜；要有人盯数据',
    watch: '资金不够时"精铺"会变成"每个款都备不足"，反而测不出结论',
  },
  精品: {
    id: '精品',
    what: '1–2 个品做深：改款、认证、备货、广告集中打',
    capitalHint: '单 SKU $3,000 起（含认证/开模/首批/广告）',
    minCapitalUsd: 3000,
    fit: (p) => p.capitalCapUsd >= 3000 && (p.factory || p.ownBrand),
    why: '毛利与壁垒最高，但要求供应链或品牌能力',
    watch: '没工厂/自有品牌就做精品，等于用贸易商的钱打工厂的仗',
  },
  品牌化: {
    id: '品牌化',
    what: '注册品牌、做品牌页与复购，长期经营',
    capitalHint: '$10,000 起，回报周期以半年计',
    minCapitalUsd: 10000,
    fit: (p) => p.capitalCapUsd >= 10000 && (p.ownBrand || p.brandAuthorized),
    why: '能摆脱价格战，但慢、且要先有产品力',
    watch: '没有复购和品牌词搜索时，做品牌就是多花钱',
  },
});

/**
 * 卖家没提打法时：按画像推荐一个主推 + 一个备选。
 * @param {object} profile
 * @returns {{primary:object, alternative:object|null, why:string, flip:string}}
 */
export function recommendPlaybook(profile = DEFAULT_PROFILE) {
  const order = ['品牌化', '精品', '精铺', '铺货'];
  const fit = order.map((id) => PLAYBOOKS[id]).filter((b) => b.fit(profile));
  const primary = fit[0] ?? PLAYBOOKS['铺货'];
  const alternative = fit[1] ?? (primary.id === '铺货' ? PLAYBOOKS['精铺'] : PLAYBOOKS['铺货']);
  const capital = profile.capitalCapUsd;
  const why =
    primary.id === '铺货'
      ? `首批 ≤$${capital}：只够低客单轻小件，先跑量再谈精铺`
      : `首批 $${capital} + ${profile.factory ? '有工厂' : profile.ownBrand ? '自有品牌' : '无工厂无品牌'}：够 ${primary.id} 的启动条件`;
  const flip =
    primary.id === '铺货'
      ? '资金到 $2,000 以上时，改走精铺（同时测 3–5 个款）'
      : primary.id === '精铺'
        ? '有工厂或自有品牌、资金到 $3,000 以上时，可收口做精品'
        : primary.id === '精品'
          ? '卖满 6 个月、有复购和品牌词搜索后，再谈品牌化'
          : '品牌化是长期投入，先确保有 1 个能稳定复购的品';
  return {primary, alternative, why, flip};
}

/**
 * 卖家自己提了打法：先做适配检查，不硬顶也不盲从。
 * @param {string} mode 卖家说的打法
 * @param {object} profile
 * @returns {{ok:boolean, mode:string, notes:string[], options:string[]}}
 */
export function checkPlaybookFit(mode, profile = DEFAULT_PROFILE) {
  const b = PLAYBOOKS[mode];
  if (!b) return {ok: false, mode, notes: [`不认识的打法：${mode}（可选：铺货/精铺/精品/品牌化）`], options: []};
  const notes = [];
  if (!b.fit(profile)) {
    notes.push(
      `按现在画像（首批 ≤$${profile.capitalCapUsd}${profile.factory ? '、有工厂' : ''}${profile.ownBrand ? '、自有品牌' : ''}）走${mode}，条件不够`,
    );
  } else {
    notes.push(`画像够 ${mode} 的启动条件（${b.capitalHint}）`);
  }
  notes.push(`这项打法要注意：${b.watch}`);
  const options = b.fit(profile)
    ? [`按 ${mode} 跑`, `如果资金/供应链有变，改走 ${recommendPlaybook(profile).alternative.id}`]
    : [`降低到 ${recommendPlaybook(profile).primary.id} 先跑`, `加资源（资金/工厂/品牌）后再走 ${mode}`];
  return {ok: b.fit(profile), mode, notes, options};
}

/**
 * 一轮计划的跑前积分预估（2026-12-04 起和额度守卫同一个公式，不再各算各的）：
 *   每个环节按"调用上限 × 平台最常见的单价"估。调用上限：步骤里显式给了 --max 就按它，没给就按程序的默认上限
 *   （budget.mjs 的 DEFAULT_MAX_CALLS：选品 250、环节程序 20）。这是跑前的保守口径：实际跑起来守卫按工具真实单价逐次累计，
 *   累计到硬线会停；判不过会提前停，实际通常更少。几个环节加起来超线，由 route 的积分闸在开跑前拦。
 * @param {Array<string|{stage?:{program?:string, blockKey?:string, key?:string}, args?:object}>} steps 环节 key 或计划里的步骤
 */
export function estimateCredits(steps = [], platform = 'amazon') {
  let calls = 0;
  let blueoceanCredits = 0;
  for (const s of steps) {
    const step = typeof s === 'string' ? {stage: {blockKey: s}} : (s ?? {});
    const key = String(step.stage?.blockKey ?? step.stage?.key ?? '');
    const program = step.stage?.program ?? (key === 'select' || key === 'selection' ? 'select' : 'stage');
    // 蓝海按自定积分硬预算控上限（不是 --max 调用数）：预估按它报，才会被 6000 审批闸拦下
    if (program === 'blueocean') {
      const cb = Number(step.args?.['credit-budget']);
      blueoceanCredits += Number.isFinite(cb) && cb > 0 ? cb : BLUEO_CREDIT_BUDGET;
      continue;
    }
    const explicit = Number(step.args?.max);
    if (Number.isFinite(explicit) && explicit > 0) {
      calls += Math.trunc(explicit);
      continue;
    }
    calls += defaultMaxCalls(program);
  }
  const per = creditFloorPerCallFor(platform);
  return {
    calls,
    credits: Math.round(calls * per) + blueoceanCredits,
    per,
    ...(blueoceanCredits ? {blueoceanCredits} : {}),
  };
}

/**
 * 卖家分层（2026-12-02）：用户里大多数是新手 / 小 / 中卖家，且是中国卖家；工厂卖家、大卖家是一部分。
 * 分层看两个维度——**钱**（首批资金）和**供应链能力**（工厂 / 自有品牌 / 授权），两个维度共同决定选品思路。
 * 资金分界沿用 CAPITAL_TIERS 与 PLAYBOOKS 已有的线（$2,000 / $3,000 / $10,000），不另立数字。
 */
export const SELLER_TIERS = Object.freeze([
  {id: 'newbie', label: '新手', maxCapitalUsd: 2000, what: '预算紧，一次测一两个品'},
  {id: 'small', label: '小卖家', maxCapitalUsd: 3000, what: '可以多测几个款'},
  {id: 'medium', label: '中卖家', maxCapitalUsd: 10000, what: '可以看中高客单、要备货的品'},
  {id: 'large', label: '大卖家', maxCapitalUsd: null, what: '可以铺开做，重点看能不能长期站住'},
]);

/** 卖家属于哪一层：只按首批资金判（能力另算，见 selectionPolicyOf） */
export function sellerTierOf(profile = DEFAULT_PROFILE) {
  const cap = Number(profile?.capitalCapUsd);
  const money = Number.isFinite(cap) && cap >= 0 ? cap : DEFAULT_PROFILE.capitalCapUsd;
  return SELLER_TIERS.find((t) => t.maxCapitalUsd === null || money < t.maxCapitalUsd) ?? SELLER_TIERS.at(-1);
}

/**
 * 画像 → 选品思路（2026-12-02）。这是"画像"和"选品规则"之间原来缺的那根线：
 * 以前画像只在入口打印一遍，选品程序并不读它，谁来都是同一套规则。
 *
 * 管什么、不管什么：**画像管"这类卖家能不能碰"（安全闸），预设管"想找什么样的品"（打法线）。**
 *  - categoryMode：需要认证 / 高退货 / 大件 / 日抛的类目怎么处理
 *      'block'   整个不进候选（盲扫时的默认：新手、小卖家）
 *      'pending' 看得见但只算"待核"、不算可做（卖家点名了，或中卖家没工厂）
 *      'note'    进推荐，认证清单随品列出（有工厂 / 自有品牌 / 授权，或显式 --allow-regulated）
 *  - strictReturnRate：新手、小卖家遇到退货率 >10% 的类目直接不进
 *  - strictChinaSeller：新手遇到中国卖家 >90% 的类目直接不进（没供应链优势别去挤）
 *  - capitalCapUsd：首批资金上限，一律执行（没说预算就是 $500，不替卖家往多了猜）
 *
 * @param {object} profile
 * @param {{typed?:boolean, allowRegulated?:boolean}} [opts] typed = 卖家自己给了品类词
 * @returns {{tier:object, capable:boolean, categoryMode:'block'|'pending'|'note', strictReturnRate:boolean, strictChinaSeller:boolean, capitalCapUsd:number, reasons:string[]}}
 */
export function selectionPolicyOf(profile = DEFAULT_PROFILE, {typed = false, allowRegulated = false} = {}) {
  const tier = sellerTierOf(profile);
  const capable =
    allowRegulated === true ||
    profile?.factory === true ||
    profile?.ownBrand === true ||
    profile?.brandAuthorized === true;
  // 有工厂/品牌：认证是自己的事，带电儿童类目照常进推荐。
  // 没有：盲扫时整个不进（新手/小卖家）；卖家点名了、或中卖家以上，看得见但只算待核。
  const categoryMode = capable ? 'note' : typed || tier.id === 'medium' || tier.id === 'large' ? 'pending' : 'block';
  const strictReturnRate = !capable && (tier.id === 'newbie' || tier.id === 'small');
  const strictChinaSeller = !capable && tier.id === 'newbie';
  const cap = Number(profile?.capitalCapUsd);
  const capitalCapUsd = Number.isFinite(cap) && cap >= 0 ? cap : DEFAULT_PROFILE.capitalCapUsd;

  const reasons = [];
  reasons.push(`${tier.label}（首批 ≤$${capitalCapUsd}）：${tier.what}`);
  if (capable) {
    const which =
      [
        profile?.factory === true ? '有工厂' : null,
        profile?.ownBrand === true ? '自有品牌' : null,
        profile?.brandAuthorized === true ? '有品牌授权' : null,
      ]
        .filter(Boolean)
        .join('、') || '已声明可做认证类目';
    reasons.push(`${which}：带电、儿童等需要认证的类目可以进推荐，要办的认证随品列出`);
  } else if (categoryMode === 'pending') {
    reasons.push('无工厂、无品牌：需要认证的品（带电/儿童/食品接触）只列出来、不算可做，先看要花多少钱办证');
  } else {
    reasons.push('无工厂、无品牌：带电、儿童、食品、服装、大件、日抛这类不推荐，只找无认证的轻小件');
  }
  if (strictReturnRate) reasons.push('退货率超过 10% 的类目不进');
  if (strictChinaSeller) reasons.push('中国卖家占比超过 90% 的类目不进');
  return {tier, capable, categoryMode, strictReturnRate, strictChinaSeller, capitalCapUsd, reasons};
}

/** 一句话：这轮按哪一层的什么思路选（日志/报告标题用） */
export function policyLine(policy = selectionPolicyOf()) {
  const mode = {block: '认证类/大件/日抛不进', pending: '认证类只列不推荐', note: '认证类可进推荐（附认证清单）'}[
    policy.categoryMode
  ];
  return `选品思路（${policy.tier.label}）：${mode}｜首批 ≤$${policy.capitalCapUsd}`;
}

/** 按当前画像给"再往上走一步会放开什么"——只提条件，不画饼 */
export function renderProfileSensitivity(resolved = resolveProfile()) {
  const p = resolved.profile ?? resolved;
  const cap = Number(p.capitalCapUsd) || 0;
  const L = ['**如果你往上走一步，会放开什么：**'];
  if (cap < 2000) L.push('- 预算到 $2,000：可以做精铺（同时测 3–5 个款），不再是单款试水');
  if (cap < 3000) L.push('- 预算到 $3,000：单品可以做深（改款/备货/广告集中打）');
  if (cap >= 3000 && !p.factory && !p.ownBrand)
    L.push('- 有工厂或自有品牌：带电/儿童类目从"不做"变"可做"，但要能办认证');
  if (cap < 10000) L.push('- 预算到 $10,000 且有自有品牌：才谈品牌化，回报周期按半年算');
  L.push('- 反过来：预算砍半，只有低客单轻小件能测；砍到 $500 以下，基本只能做铺货');
  return L.join('\n');
}
