// plan.mjs — 把一份 ask.json 变成"跑什么、缺什么、花多少"的计划
//
// 这里不做理解，也不猜：ask 里的环节就是环节，参数就是参数。
// 计划的对象形状与 route.mjs 的 plan() 一致，所以渲染仍然复用 renderPlan。
import {PLATFORM_DEFAULT_PRESET, loadCatalog} from './catalog.mjs';
import {resolveProfile, recommendPlaybook, checkPlaybookFit, estimateCredits} from './seller-profile.mjs';
import {VIEWS as MARKET_VIEWS} from './market.mjs';
import {SELECT_PRESETS, missingDirectionArg} from './select/presets.mjs';
import {blueoceanStep} from './blueocean/playbooks.mjs';

// 先有一个品才能往下查的程序：环节剧本（Listing / 关键词 / 广告…）和单品档案。
// 选品不在里面——没点名品类就盲扫，这正是新手入局的入口（docs/ask-schema.md 例子 1）。
const isStageProgram = (s) => s?.program === 'stage' || s?.program === 'dive';

/** 卖家给的参数里，哪些是"环节剧本"要的商品标识 */
function idOfAsk(ask) {
  const t = (ask.targets ?? []).find((x) => ['asin', 'product'].includes(String(x.kind)));
  return t?.id ?? ask.params?.id ?? ask.params?.asin ?? null;
}

const NEED_NAME = {term: '品类词', keyword: '产品词', month: '月份（YYYY-MM）', seller: '卖家 / 达人名'};

function resolveAskProfile(ask, savedProfile) {
  const profileInput = {platform: ask.platform};
  if (ask.site) profileInput.site = ask.site;
  if (ask.wants?.budget) profileInput.capitalCapUsd = Number(ask.wants.budget);
  if (ask.params?.mode) profileInput.mode = String(ask.params.mode);
  const resolved = resolveProfile({...(savedProfile ?? {}), ...profileInput});
  const profile = resolved.profile;
  return {resolved, profile};
}

function playbookForAsk(saidMode, profile) {
  return saidMode
    ? {mode: saidMode, check: checkPlaybookFit(saidMode, profile), picked: saidMode}
    : {mode: null, recommend: recommendPlaybook(profile), picked: recommendPlaybook(profile).primary.id};
}

function blockedPlan({ask, source, profile, resolved, playbook}) {
  // 三种"听不懂"里的两种在这里显式回给卖家：做不到 / 有两种理解。
  // 绝不硬套一个像的环节去跑——那正是 2026-12-02 误路由的性质。
  const blocked = ask.unsupported
    ? {kind: 'unsupported', what: ask.unsupported.what, why: ask.unsupported.why}
    : {kind: 'ambiguous', options: ask.ambiguous.options};
  return {
    source,
    ask,
    blocked,
    profile,
    level: resolved.level,
    profileResolved: resolved,
    playbook,
    intent: {id: 'blocked', stages: []},
    matched: [],
    fallback: false,
    steps: [],
    missing: [],
    questions: [],
    assumptions: [],
    budget: estimateCredits([], profile.platform),
    platforms: {primary: profile.platform, others: []},
    wants: ask.wants ?? {count: null, budget: null},
    secondaryCount: 0,
  };
}

function buildStepArgs({
  ask,
  ref,
  w,
  plat,
  id,
  stepPlatform,
  blueEligible,
  profile,
  playbookPreset,
  hasBudget,
  askBudget,
}) {
  const args = {};
  const given = [];
  const defaults = [];
  const put = (k, v, from) => {
    if (v === undefined || v === null || v === '') return;
    args[k] = String(v);
    (from === 'given' ? given : defaults).push(k);
  };
  // 平台：非 amazon 必传，否则会被当成亚马逊跑
  if (stepPlatform !== 'amazon') put('platform', stepPlatform, 'default');
  // 站点只跟主平台走：别的平台用程序自己的默认站点
  if (
    profile.site &&
    stepPlatform === String(profile.platform).toLowerCase() &&
    !(stepPlatform === 'amazon' && profile.site === 'US')
  )
    put('site', profile.site, 'default');
  put('id', id, 'given');
  for (const [k, v] of Object.entries(ask.params ?? {})) {
    if (k === 'mode') continue;
    put(k, v, 'given');
  }
  // 预设：ask 里点名就用，否则按打法推
  if (w.program === 'select' && !blueEligible) {
    let preset = ref.preset ?? ask.preset ?? playbookPreset;
    // 多平台时点名的打法只属于它那个平台：别的平台用各自的默认打法（亚马逊走隐赚榜，TikTok 走趋势选品……）
    if (plat && String(SELECT_PRESETS[preset]?.platform ?? '').toLowerCase() !== stepPlatform)
      preset = PLATFORM_DEFAULT_PRESET[plat] ?? preset;
    args.preset = String(preset);
    (ref.preset || ask.preset ? given : defaults).push('preset');
    // 按编号带进来的预设自带平台（TikTok 的打法在 TikTok 上跑）：和这一步的平台不一样时，这一步单独标平台
    const presetPlatform = String(SELECT_PRESETS[preset]?.platform ?? '').toLowerCase();
    if (presetPlatform && presetPlatform !== stepPlatform) put('platform', presetPlatform, 'default');
    // 数量诉求：写进参数，程序跑完要对着它报缺口
    if (ask.wants?.count) put('want', ask.wants.count, 'given');
    // 显式预设/非亚马逊三站仍走 select，但预算要带下去（否则画像按预算、执行按默认 $500）
    if (hasBudget && args['capital-cap'] === undefined && args['budget-cny'] === undefined)
      put('capital-cap', askBudget, 'given');
  }
  return {args, given, defaults};
}

function pushBlueoceanStep({ask, w, saidMode, playbook, profile, blueSite, args, state, hasBudget, askBudget}) {
  const blueParams = {...(ask.params ?? {})};
  const hasBudgetParam = blueParams['budget-cny'] !== undefined || blueParams['capital-cap'] !== undefined;
  if (!saidMode && hasBudget && !hasBudgetParam) blueParams['capital-cap'] = String(askBudget);
  const blue = blueoceanStep({
    mode: saidMode || playbook.picked,
    num: w.num,
    site: blueSite,
    term: args.term ?? null,
    want: ask.wants?.count ?? null,
    max: ask.params?.max ?? null,
    params: blueParams,
  });
  if (!saidMode) {
    blue.given = blue.given.filter((x) => x !== 'mode'); // 推荐打法不是卖家点名的
    blue.defaults.push('mode');
    profile.mode = blue.args.mode;
  }
  state.steps.push(blue);
  state.givenAll.push(...blue.given);
  state.defaultsAll.push(...blue.defaults);
}

function pushSelectStep({ref, w, stepName, spec, args, given, defaults, state}) {
  state.steps.push({
    stage:
      ref.kind === 'surface'
        ? {
            num: w.num,
            name: w.name,
            program: w.program,
            view: w.view,
            key: w.key,
            blockKey: null,
            needs: spec ? [...spec.needs] : [],
          }
        : {num: w.num, name: stepName, program: w.program, blockKey: w.key},
    args,
    given,
    defaults,
  });
  state.givenAll.push(...given);
  state.defaultsAll.push(...defaults);
}

function processFlowRef({
  ref,
  ask,
  playbook,
  playbookPreset,
  profile,
  saidMode,
  id,
  stageByNum,
  surfaceByKey,
  chainPlatforms,
  state,
}) {
  const w = ref.kind === 'surface' ? surfaceByKey.get(ref.key) : stageByNum.get(Number(ref.num));
  if (!w) return;
  const askBudget = Number(ask.wants?.budget);
  const hasBudget = Number.isFinite(askBudget) && askBudget > 0;
  for (const plat of w.program === 'select' && chainPlatforms ? chainPlatforms : [null]) {
    const stepPlatform = String(plat ?? profile.platform).toLowerCase();
    const stepName = plat && chainPlatforms.length > 1 ? `${w.name}（${stepPlatform}）` : w.name;
    // 四档打法接蓝海主线（2026-12-10）：ask 里点了打法、这一步是亚马逊三站、又没点名预设 → 改走 blueocean --mode。
    // 没点打法的照旧走 select 预设（默认路径一个参数都不动）。
    const blueSite = String(profile.site ?? 'US').toUpperCase();
    // 2026-12-23：带预算来问（ask.wants.budget，美元）也直接走蓝海主线，按真实预算判
    const blueEligible =
      (Boolean(saidMode) || hasBudget) &&
      w.program === 'select' &&
      stepPlatform === 'amazon' &&
      ['US', 'GB', 'DE'].includes(blueSite) &&
      !(ref.preset || ask.preset);
    const {args, given, defaults} = buildStepArgs({
      ask,
      ref,
      w,
      plat,
      id,
      stepPlatform,
      blueEligible,
      profile,
      playbookPreset,
      hasBudget,
      askBudget,
    });
    if (w.program === 'select') state.selectBefore += 1;
    // 数据面（辅助分析）：按它要的参数查缺。类目词前面有选品时到跑的时候再补——
    // 选品只出一个类目才自动用；出了好几个就不替卖家挑，那一步会跳过并说明。
    const spec = ref.kind === 'surface' && w.program === 'market' ? MARKET_VIEWS[w.view] : null;
    if (ref.kind === 'surface') {
      for (const k of spec?.needs ?? []) {
        if (args[k] !== undefined) continue;
        if (k === 'term' && state.selectBefore > 0) {
          defaults.push('term←选品类目');
          continue;
        }
        state.missing.push(`辅助分析「${w.name}」需要一个${NEED_NAME[k] ?? k}：--${k}=…`);
      }
    }
    // 单品档案要有商品编号，或者一张图 / 一个货源词（1688 以图搜货、按词找货）；只给关键词不够
    const diveBySource = w.program === 'dive' && Boolean(args.image || args['source-keyword']);
    if (isStageProgram(w) && !args.id && !(w.program === 'stage' && args.keyword) && !diveBySource) {
      state.missing.push(`${w.name} 需要一个商品：ASIN / 商品 id，或给 keyword`);
    }
    // 选品里"从词来"的打法（相似品 / Reddit 需求挖掘 / 1688 供应链）没词跑不了；其余没词照跑
    // 改走蓝海主线时不套这条（蓝海没词就从验证词库抽）
    const missWord = w.program === 'select' && !blueEligible ? missingDirectionArg(args.preset, args) : null;
    if (missWord) state.missing.push(`${stepName}（${args.preset}）需要一个产品词或痛点词：${missWord}`);
    if (blueEligible) {
      pushBlueoceanStep({
        ask,
        w,
        saidMode,
        playbook,
        profile,
        blueSite,
        args,
        state,
        hasBudget,
        askBudget,
      });
    } else {
      pushSelectStep({ref, w, stepName, spec, args, given, defaults, state});
    }
  }
}

/**
 * ask → 计划。返回值可直接喂给 route.renderPlan。
 * @param {object} ask 已通过 validateAsk 的归一化 ask
 * @param {{savedProfile?:object, source?:string}} [opts]
 */
export function planFromAsk(ask, {savedProfile = null, source = 'ask.json'} = {}) {
  const doc = loadCatalog();
  const stageByNum = new Map((doc.stages ?? []).map((s) => [Number(s.num), s]));

  const {resolved, profile} = resolveAskProfile(ask, savedProfile);

  const saidMode = ask.params?.mode ? String(ask.params.mode) : '';
  const playbook = playbookForAsk(saidMode, profile);

  if (ask.unsupported || ask.ambiguous) {
    return blockedPlan({ask, source, profile, resolved, playbook});
  }

  const id = idOfAsk(ask);
  const state = {steps: [], missing: [], givenAll: [], defaultsAll: [], selectBefore: 0};
  // 一条链按卖家写的顺序（2026-12-08）：环节 / 老编号带进来的选品预设 / 数据面（辅助分析）。
  // 老格式的 ask 没有 flow，就按 stages 走。
  const flow =
    Array.isArray(ask.flow) && ask.flow.length ? ask.flow : (ask.stages ?? []).map((num) => ({kind: 'stage', num}));
  const surfaceByKey = new Map((ask.surfaces ?? []).map((w) => [w.key, w]));
  const playbookPreset =
    playbook.picked === '铺货'
      ? 'selection-white-label'
      : playbook.picked === '精品'
        ? 'selection-brand'
        : 'selection-hidden-profit-index';
  // 多平台联合选品（2026-12-08）：ask 里写了 platforms（两个以上），选品这一步按平台各跑一遍，在同一条链里，
  // 跑完由合并结论合一张对照。环节诊断、辅助分析只按主平台跑——它们查的是一个平台上的一个品 / 一个词。
  const chainPlatforms = Array.isArray(ask.platforms) && ask.platforms.length > 1 ? ask.platforms : null;

  for (const ref of flow) {
    processFlowRef({
      ref,
      ask,
      playbook,
      playbookPreset,
      profile,
      saidMode,
      id,
      stageByNum,
      surfaceByKey,
      chainPlatforms,
      state,
    });
  }

  const {steps, missing} = state;
  const questions = [];
  if (missing.some((m) => /需要一个商品/.test(m))) questions.push('有具体商品吗？（给我一个 ASIN 或链接，我直接跑）');
  if (missing.some((m) => /需要一个产品词或痛点词/.test(m)))
    questions.push('这个打法要按词查：给我一个产品名或痛点词（没词的话换成盲扫类打法，我直接跑）');
  if (missing.some((m) => /^辅助分析/.test(m)))
    questions.push('辅助分析要按词查：给我一个品类词或产品词（前面选品只出一个类目时，我自动拿它当这个词）');
  if (ask.confidence !== null && ask.confidence < 0.5) {
    questions.push(`我对这句话的理解把握只有 ${Math.round(ask.confidence * 100)}%，先确认要跑的环节对不对`);
  }

  const stageKeys = (ask.stages ?? []).map((n) => stageByNum.get(Number(n))?.key).filter(Boolean);
  const listedNums = [...new Set(flow.map((f) => f.num))];
  const assumptions = [...resolved.assumed.map((k) => `${k}=${profile[k]}`), ...(ask.assumptions ?? [])];
  if (chainPlatforms) {
    assumptions.push(
      `选品在 ${chainPlatforms.join('、')} 各跑一遍，各出各的清单；各平台的月销、评论数不是一个口径，只并排摆、不横比`,
    );
    if (ask.wants?.count) assumptions.push(`数量诉求按每个平台各算：每个平台各要 ${ask.wants.count} 个`);
  }
  return {
    source,
    ask,
    profile,
    level: resolved.level,
    profileResolved: resolved,
    playbook,
    intent: {id: ask.intent ?? 'ask', stages: stageKeys},
    matched: [`${source} 指定：${listedNums.join('、')}`],
    fallback: false,
    steps,
    missing,
    questions: questions.slice(0, 2),
    assumptions,
    budget: estimateCredits(steps, profile.platform),
    platforms: {primary: profile.platform, others: []},
    chainPlatforms: chainPlatforms ? [...chainPlatforms] : null,
    wants: ask.wants ?? {count: null, budget: null},
    secondaryCount: 0,
  };
}
