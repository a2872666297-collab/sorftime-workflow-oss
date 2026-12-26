// completion-closure.mjs — 蓝海流程闭环规矩（候选池核完才报完成 / 预算配足不超支 / 继承与续跑先过现行硬门）
//
// 2026-12-24 用户定调（不在乎多花积分，在乎 1) 不浪费 2) 规矩统一 + 防抛货）：
//   ① 候选池必须 100% 核完才算 complete；未核完明确写 incomplete、给精确 --resume-run 命令，不装作选完；
//   ② 默认预算按“前段已花 + 新候选核完专款”配足（不拿 1.5 倍余量卡后段），显式 --credit-budget 由守卫逐次硬停不超支；
//   ③ 跨轮继承好苗子 / 续跑快捷复用一律先过现行本地硬门（重量按计费重门、上架、售价、月销、死水/新面孔），超重抛货绝不溜回；
//   ④ 继承品走统一资格出口（verify 返回后仍由 runBatches 的 qualificationOf 复核），不绕过硬门、不重复花钱核查。
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {setRunCreditBudget} from '../../platforms/core/budget.mjs';
import {grantEntryGate, qualificationOf} from './qualification.mjs';
import {gradeCandidate} from './grade.mjs';

/** 查 1 件专利法律状态的真实单价（patent_request 必须 refresh:true，服务端不缓存、每次必扣 150） */
export const PATENT_STATUS_UNIT_CREDITS = 150;

/**
 * 单候选全链核查预算的自定估算分项（用于默认预算配足与续跑预算建议；非淘汰线、非收费承诺）：
 * account 算账 300 + ads 广告账 120 + keyword（检索 60 + 典型 4 件状态×150=600）+
 * patent（外观图搜 450 + 5 件状态×150=750）+ 自动权利要求深审补详情典型 2 件×150=300。
 */
export const PER_CANDIDATE_VERIFY_PARTS = Object.freeze({
  account: 300,
  ads: 120,
  keywordSearch: 60,
  keywordLegalItems: 4,
  imageSearch: 450,
  imageLegalItems: 5,
  autoDeepDetailItems: 2,
});
export const DEFAULT_MIN_AUTO_CREDIT_BUDGET = 15000; // 自定线下限：自动预算不低于原默认 15000，也不按用户未给的数乱压
export const MAX_INHERIT_PICKS = 10; // 自定线：单轮跨轮继承最多 10 个上轮已通过候选，防无限累积

export function perCandidateVerifyBudget() {
  const p = PER_CANDIDATE_VERIFY_PARTS;
  return (
    p.account +
    p.ads +
    (p.keywordSearch + p.keywordLegalItems * PATENT_STATUS_UNIT_CREDITS) +
    (p.imageSearch + p.imageLegalItems * PATENT_STATUS_UNIT_CREDITS) +
    p.autoDeepDetailItems * PATENT_STATUS_UNIT_CREDITS
  );
}

/** 当前已累计消耗积分（取守卫实测/清单单价累计与真实余额差中较大者，余额过期时只用单价累计，不拿 1.5 倍余量虚增） */
export function spentCreditsNow(ctx) {
  const m = Number(ctx?.stats?.().creditUsedMeasured ?? 0);
  const a = ctx?.actualCreditsFresh?.() ? Number(ctx.actualCredits?.() ?? 0) : 0;
  const validM = Number.isFinite(m) ? m : 0;
  const validA = Number.isFinite(a) ? a : 0;
  return Math.max(0, validM, validA);
}

import {localHardRecheck} from './local-hard-recheck.mjs';
import {DEFAULT_DIRECTION_EXPLORE_COUNT} from './direction-diversity.mjs';
export {localHardRecheck};
export function findLatestPriorRun({repo = process.cwd(), site = 'US', excludeDir = null} = {}) {
  const base = join(repo, 'out/blueocean');
  if (!existsSync(base)) return null;
  const targetSite = String(site ?? 'US').toUpperCase();
  const rows = [];
  for (const entry of readdirSync(base, {withFileTypes: true})) {
    if (!entry.isDirectory() || entry.name.includes('smoke') || entry.name.startsWith('.')) continue;
    const dir = join(base, entry.name);
    const f = join(dir, 'blueocean.json');
    if (!existsSync(f) || (excludeDir && dir === excludeDir)) continue;
    try {
      const data = JSON.parse(readFileSync(f, 'utf8'));
      const s = String(
        data.profile?.site ?? data.inputs?.site ?? (entry.name.includes('-US-') ? 'US' : ''),
      ).toUpperCase();
      if (s !== targetSite || !data.generatedAt || Number.isNaN(Date.parse(data.generatedAt))) continue;
      rows.push({dir, generatedAt: data.generatedAt, data});
    } catch {
      /* 坏文件跳过 */
    }
  }
  rows.sort((a, b) => Date.parse(b.generatedAt) - Date.parse(a.generatedAt));
  return rows[0] ?? null;
}

/**
 * 从上一轮已选出的 picks 里挑选可继承的好苗子：
 *   · 必须与本轮方向词有交集（不跨无关方向乱塞）；
 *   · 重算当前 gradeCandidate / qualificationOf，必须通过资格证据出口；
 *   · 必须通过 localHardRecheck(strictMissing=true)（现行重量/三围、上架、售价、月销、死水/新面孔硬门）。
 */
export function selectInheritedPicks({prior, runtime, currentDirections = [], maxInherit = MAX_INHERIT_PICKS} = {}) {
  const skipped = [];
  const items = [];
  const plan = new Map();
  if (!prior?.data) return {items, plan, skipped, overlapDirections: 0};
  const priorDirs = new Set(
    (prior.data.directions ?? [])
      .map((w) =>
        String(w ?? '')
          .trim()
          .toLowerCase(),
      )
      .filter(Boolean),
  );
  const curDirs = (currentDirections ?? [])
    .map((w) =>
      String(w ?? '')
        .trim()
        .toLowerCase(),
    )
    .filter(Boolean);
  const overlap = curDirs.filter((w) => priorDirs.has(w));
  if (priorDirs.size && curDirs.length && !overlap.length) {
    return {items, plan, skipped, overlapDirections: 0, skipReason: '上一轮方向词与本轮无重叠，不跨方向继承'};
  }
  for (const raw of Array.isArray(prior.data.picks) ? prior.data.picks : []) {
    if (items.length >= maxInherit) break;
    if (!raw?.asin || !raw.grade?.letter) continue;
    // structuredClone 不携带 WeakSet 入口凭证；与 prepareResumeRun 相同，载入上一轮已核完证据后按主流程口径重新发凭证
    const p = grantEntryGate(structuredClone(raw));
    const hardFail = localHardRecheck(p, runtime, {strictMissing: true});
    if (hardFail) {
      skipped.push({asin: p.asin, reason: hardFail});
      continue;
    }
    p.qualification = undefined;
    p.stageReviews = undefined;
    p.gradingGaps = structuredClone(Array.isArray(raw.gradingGaps) ? raw.gradingGaps : []);
    p.grade = gradeCandidate(p);
    if (!qualificationOf(p).qualified) {
      skipped.push({asin: p.asin, reason: '继承复核：当前资格证据口径未通过（可能上轮后规则收紧）'});
      continue;
    }
    p.inheritedFrom = {runDir: prior.dir, generatedAt: prior.generatedAt ?? null};
    items.push(p);
    plan.set(String(p.asin), {result: {status: 'passed', stage: 'account', reason: p.grade.label}});
  }
  return {
    items,
    plan,
    skipped,
    overlapDirections: overlap.length,
    fromRunDir: prior.dir,
    fromGeneratedAt: prior.generatedAt,
  };
}

/**
 * 批次核查前统一调用：新轮可选继承上轮好苗子（续跑不重复继承）+ 核定本轮生效积分预算并接到守卫逐次硬顶。
 * 不修改 EXPERIMENT_INPUTS / EXPERIMENT_GATES / POLICY，保证落盘前方案指纹自检不变。
 */
export function applyPoolClosurePolicy(ctx, {hasArg = () => false, log = () => {}} = {}) {
  const repo = ctx.REPO ?? process.cwd();
  // 1) 跨轮继承（只在新开一轮且未显式 --no-inherit-picks 时执行）
  let inheritSummary = {enabled: false, inheritedCount: 0, skipped: []};
  if (!ctx.RESUMED_FROM && !hasArg('no-inherit-picks')) {
    const prior = findLatestPriorRun({repo, site: ctx.SITE ?? 'US', excludeDir: ctx.outDir ?? null});
    const sel = selectInheritedPicks({prior, runtime: ctx, currentDirections: ctx.directions ?? []});
    inheritSummary = {
      enabled: true,
      fromRunDir: sel.fromRunDir ?? prior?.dir ?? null,
      fromGeneratedAt: sel.fromGeneratedAt ?? prior?.generatedAt ?? null,
      overlapDirections: sel.overlapDirections ?? 0,
      skipReason: sel.skipReason ?? null,
      inheritedCount: sel.items.length,
      skipped: sel.skipped,
    };
    if (sel.items.length) {
      ctx.INHERIT_PLAN = sel.plan;
      const inheritedAsins = new Set(sel.items.map((p) => String(p.asin)));
      const fresh = (ctx.pickedPool ?? []).filter((c) => !inheritedAsins.has(String(c.asin)));
      ctx.pickedPool = [...sel.items, ...fresh];
      log(
        `跨轮继承：承接上一轮已核完通过且过现行硬门的 ${sel.items.length} 个品（0 重复核查积分）；另有 ${sel.skipped.length} 个上轮品未通过继承复核不继承`,
      );
    } else if (sel.skipped?.length) {
      log(`跨轮继承：上一轮候选本轮复核未通过继承（${sel.skipped.length} 个），不强行带入`);
    }
  } else if (hasArg('no-inherit-picks')) {
    inheritSummary = {enabled: false, inheritedCount: 0, skipped: [], skipReason: '显式 --no-inherit-picks 关闭继承'};
  }
  ctx.INHERIT_SUMMARY = inheritSummary;

  // 2) 预算按真正需要花钱核查的候选数配足（有直通 plan.result 的继承/续跑复用项 0 核查调用，不占预算数）
  const perCandidate = perCandidateVerifyBudget();
  const poolTotal = (ctx.pickedPool ?? []).length;
  const inheritedCount = inheritSummary.inheritedCount ?? 0;
  const needsPaidVerify = (c) =>
    !(ctx.RESUME_PLAN?.get(String(c.asin))?.result || ctx.INHERIT_PLAN?.get(String(c.asin))?.result);
  const newPoolCount = (ctx.pickedPool ?? []).filter(needsPaidVerify).length;
  const frontSpent = spentCreditsNow(ctx);
  // 自动接续链深度与上轮未核基线（写进 closureBudget 供下轮 decideAutoResume 做“最多连跳 1 次”硬熔断）
  let autoResumeDepth = 0;
  let prevPoolUnchecked = null;
  if (ctx.RESUMED_FROM?.runDir) {
    try {
      const f = join(ctx.RESUMED_FROM.runDir, 'blueocean.json');
      const prev = JSON.parse(readFileSync(f, 'utf8'));
      const u = Number(prev?.completion?.poolUnchecked ?? prev?.queue?.counts?.unchecked);
      prevPoolUnchecked = Number.isFinite(u) ? u : null;
      if (ctx.autoResumeInfo?.auto) autoResumeDepth = Number(prev?.closureBudget?.autoResumeDepth ?? 0) + 1;
    } catch {
      /* 读取不到旧 JSON 时不额外续链（depth 保持 0） */
    }
  }
  let activeBudget;
  let source = 'user_explicit';
  if (ctx.creditBudgetExplicit) {
    activeBudget = Number(ctx.CREDIT_BUDGET);
    if (!Number.isFinite(activeBudget) || activeBudget <= 0) {
      activeBudget = 0;
      source = 'user_unlimited';
    } else if (ctx.creditBudgetCappedByBalance) {
      source = 'balance_cap';
    }
  } else {
    activeBudget = Math.ceil(Math.max(DEFAULT_MIN_AUTO_CREDIT_BUDGET, frontSpent + newPoolCount * perCandidate));
    source = 'auto_pool_complete';
  }
  ctx.ACTIVE_CREDIT_BUDGET = activeBudget;
  ctx.CREDIT_BUDGET = activeBudget; // 不在 POLICY/inputs/gates 指纹哈希内；同步给 runBatches state.budget 与报告预算口径
  setRunCreditBudget(activeBudget);
  ctx.CLOSURE_BUDGET = {
    budget: activeBudget,
    source,
    perCandidateVerifyCredits: perCandidate,
    perCandidateParts: PER_CANDIDATE_VERIFY_PARTS,
    frontSpent: Math.round(frontSpent),
    newPoolCount,
    inheritedCount,
    poolTotal,
    autoResumeDepth,
    prevPoolUnchecked,
    balance: ctx.balancePreflight?.balance ?? null,
    reserve: ctx.balancePreflight?.reserve ?? null,
  };
  log(
    source === 'auto_pool_complete'
      ? `本轮积分预算按核完需求自动配足：${activeBudget} 积分（前段已用约 ${Math.round(frontSpent)} + 新候选 ${newPoolCount} 个 × ${perCandidate} 单候选全链预算；不设 0 硬砍后段，守卫逐次防超支）`
      : source === 'balance_cap'
        ? `本轮积分预算按账户余额封顶 ${activeBudget} 积分（余额 ${ctx.balancePreflight?.balance ?? '?'} − 保留 ${ctx.balancePreflight?.reserve ?? '?'}）：用完自动停、不追加，没核完的候选如实标未完成并给续跑命令`
        : activeBudget > 0
          ? `按你指定的积分硬预算 ${activeBudget} 执行：守卫逐次硬停不超支，没核完的候选如实标未完成并给续跑命令`
          : '你指定 --credit-budget=0 不设积分上限：本轮不启用积分硬顶（仍受调用次数与安全护栏管）',
  );
  return ctx;
}

/** 汇总本轮完整度（供 blueocean.json.completion 与报告首页「质量与完整度卡」同源） */
export function buildCompletionSummary(ctx = {}) {
  const pipeline = ctx.pipeline ?? {};
  const picks = Array.isArray(ctx.picks) ? ctx.picks : [];
  const poolTotal = Number(ctx.poolSizeTotal ?? ctx.CLOSURE_BUDGET?.poolTotal ?? 0);
  const uncheckedAll = Array.isArray(pipeline.unchecked) ? pipeline.unchecked : [];
  // 探索抽查批次的未核项单列，避免混入主候选池分母导致 poolChecked/poolTotal 数字对不上（R1 小项 5）
  const expAsins = new Set(
    (pipeline.batches ?? [])
      .filter((b) => b?.exploration === true)
      .flatMap((b) => b.candidates ?? [])
      .map((x) => String(x)),
  );
  const poolUnchecked = expAsins.size
    ? uncheckedAll.filter((c) => !expAsins.has(String(c.asin))).length
    : uncheckedAll.length;
  const exploreUnchecked = uncheckedAll.length - poolUnchecked;
  const remainingUnchecked = poolUnchecked + exploreUnchecked;
  const poolChecked = Math.max(0, poolTotal - poolUnchecked);
  const poolVerifiedComplete = remainingUnchecked === 0;
  const reasons = [...new Set([pipeline.stop, ctx.budgetStop, ctx.scanStopped].filter((x) => x && String(x).trim()))];
  const inheritedInPicks = picks.filter((p) => p?.inheritedFrom).length;
  const suggestedResumeBudget =
    remainingUnchecked > 0 ? Math.ceil(remainingUnchecked * perCandidateVerifyBudget()) : null;
  const resumeCommand =
    remainingUnchecked > 0 && ctx.outDir
      ? `node selection-engine/programs/blueocean.mjs --resume-run=${ctx.outDir} --credit-budget=${suggestedResumeBudget}`
      : null;
  const cb = ctx.CLOSURE_BUDGET ?? {};
  const extraNote = [
    exploreUnchecked > 0 ? `另有探索抽查未核 ${exploreUnchecked} 个` : '',
    cb.autoResumeDepth > 0 && cb.prevPoolUnchecked !== null
      ? `本次自动接续较上轮未核数（${cb.prevPoolUnchecked}）变化 ${remainingUnchecked - cb.prevPoolUnchecked >= 0 ? '+' : ''}${remainingUnchecked - cb.prevPoolUnchecked}`
      : '',
  ]
    .filter(Boolean)
    .map((s) => `（${s}）`)
    .join('');
  return {
    status: poolVerifiedComplete ? 'complete' : 'incomplete',
    poolVerifiedComplete,
    poolTotal,
    poolChecked,
    poolUnchecked,
    exploreUnchecked,
    remainingUnchecked,
    newPoolCount: Number(cb.newPoolCount ?? poolTotal - (ctx.INHERIT_SUMMARY?.inheritedCount ?? 0)),
    inheritedInPool: Number(ctx.INHERIT_SUMMARY?.inheritedCount ?? 0),
    inheritedInPicks,
    newInPicks: Math.max(0, picks.length - inheritedInPicks),
    qualifiedTotal: picks.length,
    budget: cb.budget ?? ctx.CREDIT_BUDGET ?? null,
    budgetSource: cb.source ?? null,
    autoResumeDepth: Number(cb.autoResumeDepth ?? 0),
    prevPoolUnchecked: cb.prevPoolUnchecked ?? null,
    reasons,
    suggestedResumeBudget,
    resumeCommand,
    note: poolVerifiedComplete
      ? `本轮候选池已全部核完（不排除池子本身未凑满目标；未达标仍按实写，不放宽硬门凑数）${extraNote}`
      : `本轮未完成：候选池共 ${poolTotal} 个，已核 ${poolChecked} 个、主池还有 ${poolUnchecked} 个未核完${extraNote}（原因：${reasons.join('；') || '未走完全部关卡'}）。已列入的 ${picks.length} 个不代表全部候选池机会`,
  };
}

// 用户显式改动下列硬门参数时，不自动把上一轮未核完候选池接续进来（尊重本轮新方案，不拿旧池顶替）
export const GATE_OVERRIDE_FLAGS = Object.freeze([
  'price-min',
  'price-max',
  'sales-min',
  'sales-max',
  'review-max',
  'age-max-months',
  'rating-min',
  'max-weight-kg',
  'max-variations',
  'fee-share-max',
  'min-margin',
]);

export function hasGateOverrideFlags(hasArg) {
  return GATE_OVERRIDE_FLAGS.some((f) => Boolean(hasArg(f)));
}

/** blueocean 主入口联网/startRun 前的闭环参数格式校验：返回错误文案或 null */
export function closureCliArgError(arg) {
  const raw = arg('direction-explore-count', null);
  if (raw !== null && raw !== undefined && raw !== '') {
    const s = String(raw).trim();
    if (!/^\d+$/.test(s) || !Number.isInteger(Number(s))) {
      return `--direction-explore-count 必须是非负整数（默认 ${DEFAULT_DIRECTION_EXPLORE_COUNT}，0 = 不留均匀探索名额）\n什么都不跑。看用法加 --help。`;
    }
  }
  return null;
}

/**
 * 决定本轮是否走断点接续（显式 --resume-run 优先）：
 *   · 用户显式传了 --credit-budget / --max / 硬门 / 方向词或 --fresh-run 时不静默改接续（尊重显式预算跑新方案的意图）；
 *   · 自动接续只针对上轮因积分/预算线中断且候选池有未核项（STOP_LOSS 主动停损、已核完不续）；
 *   · 硬熔断：自动接续链深度上限 MAX_AUTO_RESUME_DEPTH（默认 1）——上一轮已是自动接续仍未核完就不再自动重试，机械保证不无限重买同一候选。
 */
export const MAX_AUTO_RESUME_DEPTH = 1;

export function decideAutoResume({
  repo = process.cwd(),
  site = 'US',
  explicitDir = null,
  freshRun = false,
  hasExplicitDirs = false,
  gateOverrides = false,
  hasExplicitCreditBudget = false,
  hasExplicitMax = false,
} = {}) {
  if (explicitDir !== null && explicitDir !== undefined && String(explicitDir).trim())
    return {dir: String(explicitDir), auto: false, reason: '显式 --resume-run'};
  if (freshRun || hasExplicitDirs || gateOverrides || hasExplicitCreditBudget || hasExplicitMax)
    return {
      dir: null,
      auto: false,
      reason: '显式 --fresh-run / 方向词 / 硬门 / --credit-budget / --max 指定，不静默改续跑',
    };
  const prior = findLatestPriorRun({repo, site});
  if (!prior) return {dir: null, auto: false, reason: null};
  const q = prior.data.queue ?? {};
  const completion = prior.data.completion ?? null;
  const unchecked = completion ? Number(completion.poolUnchecked ?? 0) : Number(q?.counts?.unchecked ?? 0);
  const stopText = String(q?.stop ?? '');
  const budgetInterrupted =
    /预算|积分|上限|credit|budget|max_calls|中断/i.test(stopText) || Boolean(prior.data.budgetStop);
  if (Number.isFinite(unchecked) && unchecked > 0 && budgetInterrupted) {
    if (Number(prior.data.closureBudget?.autoResumeDepth ?? 0) >= MAX_AUTO_RESUME_DEPTH) {
      return {
        dir: null,
        auto: false,
        reason: `上一轮已是自动接续（连跳 ${prior.data.closureBudget.autoResumeDepth} 次）且仍有 ${unchecked} 个未核完，触发防原地重买硬熔断；请显式 --resume-run 并给足 --credit-budget`,
      };
    }
    return {dir: prior.dir, auto: true, unchecked, reason: `上一轮候选池有 ${unchecked} 个因预算/调用线未核完`};
  }
  return {dir: null, auto: false, reason: null};
}

/** 主入口联网/startRun 前的闭环参数硬校验（非法值直接 exit 2，不发任何请求） */
export function assertClosureCliArgs(arg) {
  const msg = closureCliArgError(arg);
  if (msg) {
    console.error(msg);
    process.exit(2);
  }
}
