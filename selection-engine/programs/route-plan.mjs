// route-plan.mjs — 路由计划生成与步骤可执行性判断（plan/buildStepArgs/surfaceMissing/runnableStep/makeStepRunner）（从 route.mjs 按职责拆出）

import {estimateCredits} from './seller-profile.mjs';
import {blueoceanStep} from './blueocean/playbooks.mjs';
import {SELECT_PRESETS, missingDirectionArg} from './select/presets.mjs';
import {PLATFORM_DEFAULT_PRESET} from './catalog.mjs';

import {STAGES} from '../knowledge/stages.mjs';
import {NEEDS_PRODUCT, entityFrom} from './route-language.mjs';
import {buildPlanSteps, collectPlanQuestions, resolvePlanContext, resolvePlanIntent} from './route-plan-context.mjs';

/**
 * 生成计划：画像 → 打法 → 意图 → 要跑的步骤 → 缺什么 → 问什么（≤2）。
 * @param {string} utterance 卖家原话
 * @param {object} flags 命令行参数（--platform/--mode/--capital-cap/--id/--keyword 等）
 * @returns {{profile:object, level:string, playbook:object, intent:object, steps:object[], missing:string[], questions:string[], assumptions:string[]}}
 */
export function plan(utterance = '', flags = {}) {
  const {
    link,
    eff,
    profile,
    resolved,
    playbook,
    capitalMention,
    marginTarget,
    saved,
    ownsShopEarly,
    savedShopEarly,
    shopEntityEarly,
    shopRefEarly,
    mentionedList,
  } = resolvePlanContext(utterance, flags);
  const {chosen, goods, compareMode, secondary} = resolvePlanIntent(utterance);
  const {steps, term} = buildPlanSteps({
    utterance,
    chosen,
    eff,
    flags,
    profile,
    playbook,
    link,
    marginTarget,
    shopRefEarly,
    capitalMention,
  });

  // 四档打法接进蓝海主线（2026-12-10）：卖家点名了打法、平台又是亚马逊三站时，
  // 这一步改走 `blueocean --mode=…`——打法不再是标签，真换成那套筛孔。
  // 没点名打法 / 显式给了预设 的，照旧走 select，默认路径一个参数都不动。
  const playbookSite = String(profile.site ?? 'US').toUpperCase();
  const modeWanted =
    Boolean(playbook.mode) &&
    !flags.preset &&
    String(profile.platform ?? 'amazon').toLowerCase() === 'amazon' &&
    ['US', 'GB', 'DE'].includes(playbookSite);
  if (modeWanted) {
    const si = steps.findIndex((s) => s.stage?.program === 'select');
    if (si >= 0) {
      steps[si] = blueoceanStep({
        mode: playbook.picked,
        num: steps[si].stage?.num ?? 1,
        site: playbookSite,
        term: term ?? null,
        want: flags.want ?? null,
        max: flags.max ?? null,
        params: flags,
      });
    }
  }

  // 2026-12-23 用户定调：话里说清预算来问选品，直接走蓝海主线并带真实预算（执行块在 joint 展开之后，避免多平台漏跑）
  const budgetKnown = Boolean(capitalMention?.usd) && !flags.preset && !playbook.mode;
  const isBoSite =
    String(profile.platform ?? 'amazon').toLowerCase() === 'amazon' && ['US', 'GB', 'DE'].includes(playbookSite);
  const budgetDriven = budgetKnown && isBoSite && steps.some((s) => s.stage?.program === 'select');

  // 品牌/店铺：有名字或给了店铺链接，就先跑数据面卖家体检（market seller）
  // 卖家说"我的店/我的店铺"：链接记进画像；只有文字就用上次记住的
  const ownsShop = ownsShopEarly;
  const savedShop = savedShopEarly;
  const shopEntity = shopEntityEarly;
  const entity = entityFrom(utterance) ?? shopEntity ?? (ownsShop ? savedShop : null);
  if (entity && chosen.intent.id === 'brand-shop') {
    steps.unshift({
      stage: {num: 0, name: '卖家/店铺体检（数据面）', program: 'market', view: 'seller', blockKey: null},
      args: {seller: entity},
      given: ['seller'],
      defaults: [],
    });
  }

  if (compareMode) {
    chosen.intent = {...chosen.intent, id: 'compare', stages: []};
    steps.length = 0;
    for (const g of goods) {
      steps.push({
        stage: {num: 0, name: `单品档案 ${g.id}`, program: 'dive', blockKey: null},
        args: {id: g.id},
        given: ['id'],
        defaults: [],
      });
    }
  }

  // 类目链接：先跑一次类目体检（数据面 market category），再进选品
  // 类目体检只认 --term（类目名），链接里的节点号它用不上；话里没说方向词时这一步跳过并说明，不再报"执行失败"
  if (link.ok && link.kind === 'category' && link.nodeId) {
    steps.unshift({
      stage: {num: 0, name: '类目体检（数据面）', program: 'market', view: 'category', blockKey: null},
      args: {node: String(link.nodeId), ...(term ? {term} : {})},
      given: term ? ['term'] : [],
      defaults: [],
    });
  }

  const {missing, questions, assumptions} = collectPlanQuestions({
    steps,
    link,
    term,
    chosen,
    entity,
    eff,
    resolved,
    profile,
  });

  // 多平台联合选品（2026-12-08）：话里点了两个以上平台、又明说"一起 / 对比 / 都跑"，选品这一步按平台各跑一遍，在同一条链里。
  // 没明说就还是老样子——按主平台跑、其余提示单独一轮：选品一轮要上百次调用，不替卖家决定多花几倍。
  const joint = mentionedList.length >= 2 && /一起|对比|都跑|各跑/.test(utterance) ? mentionedList : null;
  const selectIdx = joint ? steps.findIndex((s) => s.stage?.program === 'select') : -1;
  if (joint && selectIdx >= 0) {
    const base = steps[selectIdx];
    const expanded = joint.map((plat) => ({
      ...base,
      stage: {...base.stage, name: `${base.stage.name}（${plat}）`, keyForBlock: 'select'},
      // 点名的打法只属于它那个平台，别的平台用各自的默认打法
      args: {
        ...base.args,
        platform: plat,
        preset:
          String(SELECT_PRESETS[base.args.preset]?.platform ?? '') === plat
            ? base.args.preset
            : (PLATFORM_DEFAULT_PRESET[plat] ?? base.args.preset),
      },
    }));
    steps.splice(selectIdx, 1, ...expanded);
  }

  if (budgetDriven) {
    const si = steps.findIndex(
      (s) => s.stage?.program === 'select' && String(s.args?.platform ?? 'amazon').toLowerCase() === 'amazon',
    );
    if (si >= 0) {
      // 人民币交原值（不折美元）；美元交 capital-cap：二选一；显式给过预算参数就不覆盖
      const budgetArg =
        flags['budget-cny'] !== undefined
          ? {}
          : capitalMention.cny
            ? {'budget-cny': String(capitalMention.cny)}
            : {'capital-cap': String(capitalMention.usd)};
      const base = {
        mode: playbook.picked,
        num: steps[si].stage?.num ?? 1,
        site: playbookSite,
        term: term ?? null,
        want: flags.want ?? null,
        max: flags.max ?? null,
      };
      steps[si] = blueoceanStep({...base, params: {...flags, ...budgetArg}});
      steps[si].given = steps[si].given.filter((x) => x !== 'mode');
      steps[si].defaults.push('mode');
      profile.mode = playbook.picked;
    }
  }

  const budget = estimateCredits(steps, profile.platform);
  const platforms = {
    primary: profile.platform,
    others: joint ? [] : mentionedList.filter((x) => x !== profile.platform),
  };
  const myShopSaved = shopEntity && ownsShop ? shopEntity : null;
  const myShopReused = !shopEntity && ownsShop && savedShop ? savedShop : null;
  return {
    profile,
    level: resolved.level,
    profileResolved: resolved,
    playbook,
    intent: chosen.intent,
    matched: chosen.matched,
    fallback: chosen.fallback,
    steps,
    missing,
    questions: questions.slice(0, 2),
    assumptions,
    link,
    term,
    entity,
    platforms,
    chainPlatforms: joint ? [...joint] : null,
    capitalMention,
    myShopSaved,
    myShopReused,
    compareIds: compareMode ? goods.map((g) => g.id) : null,
    marginTarget: Number.isFinite(marginTarget) ? marginTarget : null,
    budget,
    savedUsed: Boolean(saved),
    secondaryCount: secondary.length,
  };
}
export function buildStepArgs(step) {
  const prog = step?.stage?.program;
  const head =
    prog === 'market'
      ? ['market', step?.stage?.view ?? 'category']
      : prog === 'dive'
        ? ['dive']
        : prog === 'brief'
          ? ['brief']
          : prog === 'blueocean'
            ? ['blueocean']
            : [String(step?.stage?.num)];
  for (const [k, v] of Object.entries(step?.args ?? {})) head.push(`--${k}=${v}`);
  return head;
}
/** 这一步能不能执行：环节需要商品（id/keyword），数据面不需要 */
/** 各环节额外必需参数：缺了就跳过并说明（不是失败） */
export const REQUIRED_ARGS = Object.freeze({compliance: ['keyword']});
/** 数据面要的参数缺了怎么叫（问卖家的话里用） */
export const NEED_LABEL = Object.freeze({term: '品类词', keyword: '产品词', month: '月份', seller: '卖家或达人名'});
/** 老计划里的数据面步骤没带 needs：按视角名补一份（和 market.mjs 的 VIEWS.needs 一致） */
export const VIEW_NEEDS = Object.freeze({
  category: ['term'],
  trend: ['term'],
  social: ['term'],
  keyword: ['keyword'],
  mercado: ['keyword'],
  creator: ['seller'],
  history: ['term', 'month'],
});
export function surfaceMissing(step) {
  const args = step?.args ?? {};
  const name = step?.stage?.name ?? '辅助分析';
  const view = step?.stage?.view;
  const needs = Array.isArray(step?.stage?.needs) ? step.stage.needs : (VIEW_NEEDS[view] ?? []);
  for (const k of needs) {
    if (args[k] === undefined || args[k] === null || args[k] === '')
      return `缺${NEED_LABEL[k] ?? k}：${name}要按这个查（--${k}=…），先跳过`;
  }
  // 这两个视角不写死要哪个参数，但至少得给一个
  if (view === 'seller' && !args.seller && !args.node && !args['shop-id'])
    return `缺卖家：${name}要 --seller / --node / --shop-id 至少一个，先跳过`;
  if (view === 'compliance' && !args.term && !args.image)
    return `缺关键词：${name}要 --term 或 --image 至少一个，先跳过`;
  return null;
}
export function runnableStep(step) {
  if (step?.stage?.program === 'market') {
    const miss = surfaceMissing(step);
    return miss ? {ok: false, reason: miss} : {ok: true};
  }
  // 2026-12-02 以前这里对所有非数据面环节都要商品，把"选品"也拦了：
  // 新手入局没有商品链接，于是文档里的入口示例（没链接、盲扫）一步都跑不了，还报"跑完了"。
  // 现在只有环节剧本 / 单品档案要商品；选品只问预设要不要词。
  // 单品档案给不了商品编号时，给一张图或一个货源词也能跑（1688 以图搜货 / 按词找货）；
  // 只给关键词不够——深挖程序第一条就要求商品编号，放过去只会报"执行失败"。
  const program = String(step?.stage?.program ?? '');
  const diveBySource = program === 'dive' && Boolean(step?.args?.image || step?.args?.['source-keyword']);
  if (NEEDS_PRODUCT.has(program) && !step?.args?.id && !step?.args?.keyword && !diveBySource) {
    return {ok: false, reason: `缺商品：${step?.stage?.name} 需要有 ASIN 或链接，先跳过`};
  }
  if (program === 'dive' && !step?.args?.id && !diveBySource) {
    return {
      ok: false,
      reason: `缺商品编号：${step?.stage?.name} 要先有一个商品（ASIN / 商品 id），只有关键词深挖不了，先跳过`,
    };
  }
  if (step?.stage?.program === 'select') {
    const miss = missingDirectionArg(step?.args?.preset, step?.args);
    if (miss)
      return {
        ok: false,
        reason: `缺${miss === 'term' ? '产品词' : '方向词'}：${step?.stage?.name} 这个打法要按词查（没词就换盲扫类打法），先跳过`,
      };
  }
  // 平台不适用：按 stage 自己声明的 platforms/notes 跳过，不冒充"执行失败"
  const blockKey = step?.stage?.blockKey;
  const stageDef = blockKey ? STAGES?.[blockKey] : null;
  const platform = String(step?.args?.platform ?? 'amazon').toLowerCase();
  if (stageDef?.platforms && !stageDef.platforms.includes(platform)) {
    const why =
      stageDef.platformNotes?.[platform] ??
      `${stageDef.name} 在 ${platform} 上不适用（平台差异见 docs/平台学习路径-*.md）`;
    return {ok: false, reason: why};
  }
  const need = REQUIRED_ARGS[step?.stage?.blockKey] ?? [];
  for (const k of need) {
    if (!step?.args?.[k])
      return {ok: false, reason: `缺${k === 'keyword' ? '关键词' : k}：${step?.stage?.name} 要按词查，先跳过`};
  }
  return {ok: true};
}
/**
 * 链里的一步怎么跑（executePlan 用的就是它，测试可以用假的 run 顶上）：
 *   先看能不能跑——缺参数的记进 skipped、回 {skipped:true, reason}，不冒充"执行失败"；
 *   能跑就拼参数交给 run(step, stepArgs)；run 抛错才记"执行失败"，不拖垮整条链。
 */
export function makeStepRunner({run, skipped = [], calls = () => 0, log = () => {}} = {}) {
  return async (step) => {
    const ok = runnableStep(step);
    if (!ok.ok) {
      skipped.push(ok.reason);
      log(`[route] 跳过：${ok.reason}`);
      return {label: null, skipped: true, reason: ok.reason};
    }
    const stepArgs = buildStepArgs(step);
    log(`[route] 执行：run.mjs ${stepArgs.join(' ')}`);
    let out;
    try {
      out = await run(step, stepArgs);
    } catch (err) {
      log(`[route] 这步没跑成：${String(err?.message ?? err).slice(0, 80)}`);
      return {label: '执行失败', error: String(err?.message ?? err).slice(0, 120), calls: calls()};
    }
    return {...(out && typeof out === 'object' ? out : {}), calls: calls()};
  };
}
/** 数据面跑完给一句摘要：只报结构里有的，不编 */
export function dataSurfaceSummary(out) {
  if (!out) return null;
  if (Array.isArray(out.markets)) return `类目 ${out.markets.length} 个`;
  if (Array.isArray(out.matches)) return `卖家/店铺匹配 ${out.matches.length} 个`;
  if (Array.isArray(out.items)) return `条目 ${out.items.length} 个`;
  if (Array.isArray(out.rows)) return `行 ${out.rows.length} 条`;
  if (out.seller) return `卖家 ${out.seller}`;
  if (out.term) return `词：${out.term}`;
  return '完成（没给摘要）';
}
