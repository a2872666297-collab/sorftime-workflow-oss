// catalog.mjs — 环节目录（2026-12-02 重构：三层 + 两级编号）
//
// 架构见 docs/架构-三层与编号.md。这里只做三件事：
//   ① 读 workflows.json（stages / dataSurfaces / aliases 三块）；
//   ② 校验：环节编号连续、每个环节写全、数据面参数真实、别名指向存在的东西；
//   ③ 把用户输入解析成"跑哪个程序 + 什么参数"。
//
// 编号规则（用户 2026-12-02 定：彻底重构）：
//   · 主编号只给**环节**（1..N），一个环节一套判据；
//   · 预设/参数挂在环节下面（选品 38 个打法用 --preset 选），不占编号；
//   · 数据面（market/dive/brief 的取数视角）**不占环节号**，只能按 key 调用；
//   · 老编号 1–93 进 aliases：能对上环节的指回环节，对不上的是数据面，数字入口只在"不撞环节号"时保留。

import {VIEWS as MARKET_VIEWS} from './market.mjs';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {repoRoot} from '../platforms/core/mcp.mjs';
import {SELECT_PRESETS} from './select/presets.mjs';

export const DIVE_FLAGS = [
  'platform',
  'site',
  'id',
  'asin',
  'node',
  'keyword',
  'style',
  'hts',
  'origin',
  'pages',
  'qty',
  'max-offers',
  'max',
  'out',
  'cache',
  'no-supply',
  'no-social',
  'no-local',
  'social-keyword',
  'videos',
  'creators',
  'budget',
  'target-daily',
  'on-hand',
  'in-transit',
  'production-days',
  'logistics',
  'upfront-cost',
  'dims',
  'weight-kg',
  'items',
  'cogs-usd',
  'duty-usd',
  'freight-usd',
  'fulfillment-usd',
  'returns-usd',
  'referral-pct',
  'affiliate-pct',
  'category',
  'mall',
  'promo-xtra',
  'mode',
  'as-of',
  'image',
  'source-keyword',
  'page',
  'packages',
  'sales-history',
  'target-profit',
  'no-variants',
  'no-content',
  'discount-pct',
  'price-locked',
  'launch-in',
  'stock-age-days',
  'sell-through',
  'no-patent',
  'patent-legal-lookups',
  'temu-supply-price',
  'temu-commission-pct',
  'temu-shipping-fee',
  'temu-domestic-freight',
  'image-similar',
  'buyer-questions',
  'reviews',
  'no-reviews',
  'brand-profile',
  'ai-report',
  'refresh',
  'financial-instructions',
];
// 2026-12-08：dive.mjs 早就在读、却没登记的 6 个真实参数（page / packages / sales-history / target-profit / no-variants / no-content）一并补上——
// 没登记的参数从卖家入口（ask.json）传不进去，会被判成"不认识的参数"；末尾 5 个是"下一步怎么办"四块要的卖家约束，no-patent 是不查专利。
// 每个参数 dive.mjs 里必须有真实的读取，有测试盯着（dive-playbook.test.mjs）。
export const MARKET_COMMON = [
  'platform',
  'site',
  'voice',
  'voc',
  'global-preference',
  'definition',
  'top',
  'asin',
  'shop-id',
  'no-quora',
  'image',
  'status-lookups',
  'month',
  'pages',
  'max',
  'out',
  'cache',
  'as-of',
];
// 2026-12-08 补：market.mjs 真实在读、却没登记的几个（视角 / 类目节点 / 历史月份 / 监控任务 / 达人榜节点 / 子命令）
export const MARKET_EXTRA = [
  'view',
  'node',
  'seed',
  'date',
  'family',
  'task-id',
  'top-node',
  'list',
  'sites',
  'from-run',
  'asins',
];
export const MARKET_FLAGS = [
  ...new Set([...MARKET_COMMON, ...MARKET_EXTRA, ...Object.values(MARKET_VIEWS).flatMap((v) => v.needs)]),
];
export const BRIEF_FLAGS = [
  'collect',
  'backfill',
  'selfcheck',
  'platform',
  'date',
  'max',
  'out',
  'series',
  'categories',
  'keywords',
  'tree',
  'site',
  'fields',
  'pages',
  'limit',
  'sort',
  'label',
  'topic-file',
  'amazon-node',
  'tiktok-node',
  'walmart-query',
];
export const STAGE_FLAGS = [
  'stage',
  'num',
  'platform',
  'site',
  'id',
  'asin',
  'max',
  'out',
  'cache',
  'no-content',
  'no-variations',
  'as-of',
  'keyword',
  'margin-pct',
  'patent',
  'commission-pct',
];
// 选品的真实参数表（2026-12-02 补齐：原来这里只有 preset/platform/site，校验等于没校验）。
// 来源：select.mjs 里 args['x'] / args.x / 参数名表的全部真实读取。
// 2026-12-08 补齐：这张表以前漏登记了一大半——没登记的参数从卖家入口（ask.json）传不进去，
// 连 --price-floor / --max-per-category / --from-history 这些文档里天天在用的都被判成"不认识的参数"。
// 两个方向都有测试盯着（flag-tables.test.mjs）：读了没登记、登记了没人读，都会红。
export const SELECT_FLAGS = [
  'ad-share-max',
  'allow-regulated',
  'brand-authorized',
  'cache',
  'capital-cap',
  'categories',
  'content-checks',
  'deep',
  'deep-buffer',
  'deep-checks',
  'detail-lookup',
  'directions',
  'directions-from',
  'directions-per-run',
  'exclude-words',
  'factory',
  'final-checks',
  'history',
  'hts',
  'ignore-profile',
  'industries',
  'ledger',
  'main-gap-pt',
  'managed',
  'markets',
  'max',
  'max-offers',
  'max-per-type',
  'names-per-market',
  'no-capital-cap',
  'no-deep-checks',
  'no-detail',
  'no-fba',
  'no-fresh-first',
  'no-fulfillment-gate',
  'no-history',
  'no-ledger',
  'no-local',
  'no-patent-screen',
  'no-review-checks',
  'origin',
  'out',
  'own-brand',
  'pages-per-name',
  'patent-dense-max',
  'patent-image-checks',
  'patent-image-gate',
  'patent-keyword-lookups',
  'patent-legal-lookups',
  'patent-screen-limit',
  'per-market',
  'platform',
  'portfolio',
  'portfolio-limit',
  'premium-tier',
  'preset',
  'qty',
  'recon',
  'return-rate',
  'return-rate-max',
  'review-checks',
  'sales-page-start',
  'sales-pages',
  'seed',
  'show-rows',
  'site',
  'spread',
  'term',
  'top-pages',
  'trend-gate',
  'trial-gap-pt',
  'vertical',
  'vertical-attempts',
  'vertical-min-categories',
  'want',
  'budget-tier',
  'index-only',
  'pages-per-seed',
  'index-max-pages',
  'max-per-category',
  'min-yield',
  'zero-streak',
  'ad-gate',
  'physical-prior',
  'index-topup-rows',
  'node-pages',
  'trend-check',
  'trend-max',
  'from-history',
  'fresh-first',
  'no-seller-sense',
  'sense-review',
  'flop-skip',
  'detail-round',
  'blind-detail-cap',
  'strict-gates',
  'word-bank',
  'basket-budget',
  'basket-size',
  'basket-min-units',
  'list',
  'selfcheck',
  'num',
  'budget',
  'fresh',
  'source',
  'seeds',
  'probe',
  'resume',
  'basket',
  'price-floor',
  'price-ceiling',
  'review-max',
  'sales-floor',
  'sales-ceiling',
  'revenue-floor',
  'weight-max',
  'fulfillment-share-max',
  'fba-share-max',
  'no-return-benchmark',
  'assume-weight-kg',
  'assume-fulfillment-usd',
  'assume-ad-share',
  'nonamazon-word-bank',
  'temu-mode',
  'temu-supply-price',
  'temu-commission-pct',
  'temu-shipping-fee',
  'temu-domestic-freight',
  'no-weight-topup',
  'weight-topup-max',
  'weight-topup-fee-share',
  'weight-topup-weight-max',
];
export const BLUEOCEAN_FLAGS = [
  'seeds',
  'markets',
  'want',
  'max',
  'directions',
  'seed',
  'dive',
  'mode',
  'rating-min',
  'no-same-goods-gate',
  'patent-legal-lookups',
  'ip-depth',
  'auto-patent-deep',
  'auto-patent-deep-max',
  'trend-min',
  'top3-max',
  'headroom-min',
  'contrarian-quota',
  'struct-prefilter-min',
  'no-season-gate',
  'review-max',
  'sales-min',
  'sales-max',
  'age-max-months',
  'price-min',
  'price-max',
  'avg-review-max',
  'fee-share-max',
  'ad-share-max',
  'no-seller-sense',
  'site',
  'index-max-pages',
  'patent-dense-max',
  'no-patent',
  'patent-image-gate',
  'patent-image-lookups',
  'ad-audit',
  'ad-audit-cli',
  'return-rate-max',
  'amazon-owned-max',
  'top3-brand-max',
  'new-product-min',
  'product-trend-min',
  'patent-country',
  'buyer-voice',
  'same-goods-image',
  'capital-cap',
  'margin-pct',
  'account',
  'min-margin',
  'candidate-pool',
  'explore-ratio',
  'explore-max',
  'patent-batch',
  'resume-run',
  'credit-budget',
  'direction-explore-count',
  'fresh-run',
  'no-inherit-picks',
  'new-evidence',
  'per-market-deep',
  'legacy-single-shot',
  'vision-review',
  'profile-text',
  'profile-json',
  'directions-from-profile',
  'trademark-check',
  'seller-brand',
  'index-price-min',
  'index-price-max',
  'budget-cny',
  'ad-budget-cny',
  'supply-chain',
  'design',
  'content',
  'certification',
  'experience',
  'risk',
  'max-weight-kg',
  'max-variations',
  'moq-max',
  'no-new-face-gate',
  'new-face-months',
  'dead-water-reviews',
  'dead-water-new-share',
  'test-units',
  'test-days',
  // 2026-12-23 阶段 3/4 接入主流程的参考信号开关（不进硬门，卖家入口经参数表放行）
  'competition-structure',
  'no-competition-structure',
  'competition-max-cats',
  'voice-pack',
  'no-voice-pack',
  'voice-top',
  'voice-features',
  'voice-qa',
  'voice-qa-polls',
  'voice-qa-poll-ms',
];

/** 五个程序：选品与环节剧本是"一整套"，其余三个是数据面/汇总 */
export const PROGRAMS = Object.freeze({
  select: {
    entry: './select.mjs',
    about: '选品：方向词 → 细分类目 → 拉榜 → 品级三档 → 深挖 → 记账',
    flags: SELECT_FLAGS,
  },
  stage: {
    entry: './stage.mjs',
    about: '环节剧本：给一个商品跑某个环节的判据线（三档 + 该改什么 + 什么时候撤）',
    flags: STAGE_FLAGS,
  },
  dive: {
    entry: './dive.mjs',
    about: '单品深挖：成本 / 需求 / 同款 / 对手 / 专利 / 带货 / 备货（档案，不是环节）',
    flags: DIVE_FLAGS,
  },
  market: {
    entry: './market.mjs',
    about: '市场体检：类目 / 走势 / 关键词 / 卖家 / 达人 / 社媒 / 合规 / 历史（数据面，不是环节）',
    flags: MARKET_FLAGS,
  },
  brief: {
    entry: './brief.mjs',
    about: '日报看板：每天采快照，出日报、利润看板、跨平台对比（汇总，不是环节）',
    flags: BRIEF_FLAGS,
  },
  blueocean: {
    entry: './blueocean-cmd.mjs',
    about:
      '蓝海选品：隐赚榜发现 → 类目三道闸（走势/集中度/余量）+ 季节闸 → 过闸类目拉品 → 品级线 + 成本闸（四档变体见 --mode）',
    flags: BLUEOCEAN_FLAGS,
  },
});
/** 数据面不属于环节，但必须有档位标注，免得又被当成"一整套" */
export const SURFACE_LEVEL = Object.freeze({dive: '单品档案', market: '数据面', brief: '汇总'});
export function loadCatalog() {
  const doc = JSON.parse(readFileSync(join(repoRoot, 'workflows.json'), 'utf8'));
  if (!Array.isArray(doc.stages)) throw new Error('workflows.json 缺 stages 数组（2026-12-02 重构后的格式）');
  if (!Array.isArray(doc.dataSurfaces)) throw new Error('workflows.json 缺 dataSurfaces 数组');
  if (!doc.aliases || typeof doc.aliases !== 'object') throw new Error('workflows.json 缺 aliases 映射');
  return doc;
}
/** 占位符：<品类词> 这类。带着占位符去跑等于没给参数 */
export const isPlaceholder = (v) => typeof v === 'string' && /^<.*>$/.test(v.trim());
/** 环节链的 key 不许和这些撞名（run.mjs 靠第一个参数分发） */
export const RESERVED_CHAIN_KEYS = new Set(['chain', 'ask', 'route', 'menu', '--list', '--help', '--menu']);
/**
 * 校验环节链（workflows.json 的 chains，2026-12-14 加；没有这个键就算合格）。
 * 规则：key 唯一且不撞名；每一步必须且只能写 stage / surface / parallel 之一；
 * 指向的环节必须已上线、数据面必须存在；args 必须是那个程序认识的参数；approval 必须写明 reason。
 * @returns {{ok:boolean, errors:string[]}}
 */
export function validateChains(doc) {
  const errors = [];
  if (doc?.chains === undefined) return {ok: true, errors};
  if (!Array.isArray(doc.chains)) return {ok: false, errors: ['workflows.json 的 chains 必须是数组']};
  const stageKeys = new Set((doc.stages ?? []).map((s) => s.key));
  const surfaceKeys = new Set((doc.dataSurfaces ?? []).map((w) => w.key));
  const seen = new Set();

  const checkRef = (ref, tag) => {
    const stage = findStage(doc, ref);
    if (stage) {
      if (stage.status !== '已上线') errors.push(`${tag} 指向的环节 ${stage.key} 还没上线`);
      return stage.program;
    }
    const surface = findSurface(doc, ref);
    if (surface) return surface.program;
    errors.push(`${tag} 指向不存在的环节或数据面：${ref}`);
    return null;
  };
  const checkArgs = (program, args, tag) => {
    const p = PROGRAMS[program];
    if (!p) return;
    for (const k of Object.keys(args ?? {}))
      if (!p.flags.includes(k)) errors.push(`${tag} 的参数 --${k} 不是 ${program} 认识的`);
  };

  for (const chain of doc.chains) {
    const tag = `环节链 ${chain?.key ?? '?'}`;
    if (!String(chain?.key ?? '').trim()) {
      errors.push(`${tag} 缺 key`);
      continue;
    }
    if (seen.has(chain.key)) errors.push(`${tag} 的 key 重复`);
    seen.add(chain.key);
    if (!String(chain?.name ?? '').trim()) errors.push(`${tag} 缺 name`);
    if (
      RESERVED_CHAIN_KEYS.has(chain.key) ||
      stageKeys.has(chain.key) ||
      surfaceKeys.has(chain.key) ||
      PROGRAMS[chain.key]
    ) {
      errors.push(`${tag} 的 key 与环节 / 数据面 / 程序 / 保留字撞名`);
    }
    if (!Array.isArray(chain?.steps) || !chain.steps.length) {
      errors.push(`${tag} 没有步骤`);
      continue;
    }
    if (
      chain.maxSteps !== undefined &&
      (!Number.isInteger(chain.maxSteps) || chain.maxSteps < 1 || chain.maxSteps > 200)
    ) {
      errors.push(`${tag} 的 maxSteps 必须是 1–200 的整数`);
    }
    chain.steps.forEach((step, i) => {
      const stepTag = `${tag} 第 ${i + 1} 步`;
      const forms = ['stage', 'surface', 'parallel'].filter((k) => step?.[k] !== undefined);
      if (forms.length !== 1) {
        errors.push(`${stepTag} 必须且只能写 stage / surface / parallel 之一`);
        return;
      }
      if (
        step.approval !== undefined &&
        (!step.approval || typeof step.approval !== 'object' || !String(step.approval.reason ?? '').trim())
      ) {
        errors.push(`${stepTag} 的 approval 必须写明 reason`);
      }
      if (step.parallel !== undefined) {
        if (!Array.isArray(step.parallel) || step.parallel.length < 2) {
          errors.push(`${stepTag} 的 parallel 至少要两个分支`);
          return;
        }
        for (const ref of step.parallel) {
          const program = checkRef(ref, `${stepTag} 的分支 ${ref}`);
          if (program) checkArgs(program, step.args, `${stepTag} 的分支 ${ref}`);
        }
        return;
      }
      const program = checkRef(step.stage ?? step.surface, stepTag);
      if (program) checkArgs(program, step.args, stepTag);
    });
  }
  return {ok: errors.length === 0, errors};
}
function validateCatalogStages(stages, errors) {
  const nums = new Set();
  for (const s of stages) {
    const tag = `环节 ${s.num}（${s.key ?? '?'}）`;
    if (nums.has(s.num)) errors.push(`${tag} 编号重复`);
    nums.add(s.num);
    const p = PROGRAMS[s.program];
    if (!p) {
      errors.push(`${tag} 没有指向已知程序：${s.program}`);
      continue;
    }
    for (const f of ['key', 'name', 'level', 'input', 'question', 'how'])
      if (!String(s[f] ?? '').trim()) errors.push(`${tag} 缺 ${f}`);
    if (!['一整套'].includes(s.level)) errors.push(`${tag} 的主表环节 level 只能是「一整套」`);
    if (!['已上线', '计划'].includes(s.status)) errors.push(`${tag} status 只能是 已上线/计划`);
    for (const k of Object.keys(s.args ?? {}))
      if (!p.flags.includes(k)) errors.push(`${tag} 的参数 --${k} 不是 ${s.program} 认识的`);
    if (s.program === 'select') {
      const presets = Array.isArray(s.presets) ? s.presets : [];
      if (presets.length < 10) errors.push(`${tag} 的预设太少（选品环节应挂全部打法预设）`);
      for (const pr of presets) {
        const real = SELECT_PRESETS[pr.key];
        if (!real) errors.push(`${tag} 的预设不存在：${pr.key}`);
        else if (real.num !== pr.oldNum) errors.push(`${tag} 预设 ${pr.key} 的老编号对不上（预设是 No.${real.num}）`);
      }
    }
  }
  return nums;
}
function validateCatalogSurfaces(surfaces, errors) {
  for (const w of surfaces) {
    const tag = `数据面 ${w.num}（${w.key ?? '?'}）`;
    const p = PROGRAMS[w.program];
    if (!p) {
      errors.push(`${tag} 没有指向已知程序：${w.program}`);
      continue;
    }
    if (!String(w.how ?? '').trim()) errors.push(`${tag} 没写靠什么实现`);
    for (const k of Object.keys(w.args ?? {}))
      if (!p.flags.includes(k)) errors.push(`${tag} 的参数 --${k} 不是 ${w.program} 认识的`);
    if (w.program === 'market') {
      const view = MARKET_VIEWS[w.view];
      if (!view) errors.push(`${tag} 市场视角不存在：${w.view}`);
      else
        for (const k of view.needs) if (w.args?.[k] === undefined) errors.push(`${tag} 视角 ${w.view} 需要参数 --${k}`);
    }
  }
}
function validateCatalogAliases(aliases, stageNums, surfaceKeys, errors) {
  for (const [oldNum, target] of Object.entries(aliases)) {
    if (!/^\d+$/.test(String(oldNum))) errors.push(`别名 ${oldNum} 不是数字`);
    if (target?.type === 'preset') {
      if (!SELECT_PRESETS[target.preset]) errors.push(`别名 ${oldNum} 指向不存在的预设 ${target.preset}`);
      if (!stageNums.has(target.stage)) errors.push(`别名 ${oldNum} 指向不存在的环节 ${target.stage}`);
    } else if (target?.type === 'surface') {
      if (!surfaceKeys.has(target.key)) errors.push(`别名 ${oldNum} 指向不存在的数据面 ${target.key}`);
    } else errors.push(`别名 ${oldNum} 类型不认识`);
  }
}
/**
 * 校验整份目录：环节连续、写全、预设真实、数据面参数真实、别名有指向、环节链合法。
 * @returns {{ok:boolean, errors:string[]}}
 */
export function validateCatalog(doc) {
  const errors = [];
  const stages = Array.isArray(doc?.stages) ? doc.stages : [];
  const surfaces = Array.isArray(doc?.dataSurfaces) ? doc.dataSurfaces : [];
  const aliases = doc?.aliases && typeof doc.aliases === 'object' ? doc.aliases : {};
  const nums = validateCatalogStages(stages, errors);
  const want = Math.max(13, stages.length);
  for (let n = 1; n <= want; n += 1) if (!nums.has(n)) errors.push(`环节缺 ${n} 号`);
  validateCatalogSurfaces(surfaces, errors);
  const stageNums = new Set(stages.map((s) => s.num));
  const surfaceKeys = new Set(surfaces.map((w) => w.key));
  validateCatalogAliases(aliases, stageNums, surfaceKeys, errors);
  errors.push(...validateChains(doc).errors);
  return {ok: errors.length === 0, errors};
}
/** 找环节：按 key 或新编号 */
export function findStage(doc, keyOrNum) {
  const s = String(keyOrNum ?? '');
  if (!s) return null;
  return (doc?.stages ?? []).find((x) => x.key === s) ?? (doc?.stages ?? []).find((x) => String(x.num) === s) ?? null;
}
/** 找数据面：按 key；也允许直接按市场视角名（如 keyword / category / trend）指代该视角的第一条 */
export function findSurface(doc, key) {
  const s = String(key ?? '');
  const list = doc?.dataSurfaces ?? [];
  return list.find((x) => x.key === s) ?? list.find((x) => x.program === 'market' && x.view === s) ?? null;
}
/** 选品环节按平台用的默认打法——Amazon 走低门槛（品来源再看站点有没有隐赚），其他平台用各自的榜（TikTok 畅销榜 / Temu 热销榜 / Shopee 飙升榜 / Walmart Top100）。2026-12-03 定 */
export const PLATFORM_DEFAULT_PRESET = Object.freeze({
  amazon: 'selection-low-barrier',
  tiktok: 'selection-tiktok-trend',
  temu: 'temu-trend-selection',
  shopee: 'shopee-trend-selection',
  walmart: 'walmart-trend-selection',
});
/** 找别名（老编号）：只在"不撞环节号"时作为数字入口 */
export function findAlias(doc, keyOrNum) {
  const s = String(keyOrNum ?? '');
  return doc?.aliases?.[s] ?? null;
}
/**
 * 一条输入 → 要跑什么。
 * 解析顺序：环节 key/编号 → 数据面 key → 老编号别名。
 * @returns {{kind:'stage'|'surface'|'preset', entry:object, program:string, argv:string[], missing:string[], note?:string}}
 */
export function toArgv(doc, input, user = {}) {
  const pair = ([k, v]) => (v === true ? `--${k}` : `--${k}=${v}`);
  const stage = findStage(doc, input);
  if (stage) {
    if (stage.status === '计划')
      return {
        kind: 'stage',
        entry: stage,
        program: stage.program,
        argv: [],
        missing: [],
        note: `环节 ${stage.num}「${stage.name}」还没上线（计划中）：先把它做完再跑`,
      };
    if (stage.program === 'select') {
      const platformArg = String(user.platform ?? 'amazon').toLowerCase();
      const presetKey = user.preset
        ? String(user.preset)
        : (PLATFORM_DEFAULT_PRESET[platformArg] ?? 'selection-low-barrier');
      const preset = SELECT_PRESETS[presetKey];
      const missing = preset ? [] : [`--preset=${presetKey} 不存在`];
      const rest = Object.entries(user)
        .filter(([k]) => k !== 'preset')
        .map(pair);
      return {kind: 'stage', entry: stage, program: 'select', argv: [`--preset=${presetKey}`, ...rest], missing};
    }
    const merged = {...(stage.args ?? {}), ...user};
    return {
      kind: 'stage',
      entry: stage,
      program: stage.program,
      argv: Object.entries(merged).map(pair),
      missing: Object.keys(merged).filter((k) => isPlaceholder(merged[k])),
    };
  }
  const surface = findSurface(doc, input);
  if (surface) {
    const merged = {...(surface.args ?? {}), ...user};
    const argv =
      surface.program === 'market'
        ? [surface.view, ...Object.entries(merged).map(pair)]
        : Object.entries(merged).map(pair);
    return {
      kind: 'surface',
      entry: surface,
      program: surface.program,
      argv,
      missing: Object.keys(merged).filter((k) => isPlaceholder(merged[k])),
      note: `这是数据面（${SURFACE_LEVEL[surface.program] ?? surface.program}），不是环节：它只给数据，不给三档结论`,
    };
  }
  const alias = findAlias(doc, input);
  if (alias) {
    if (alias.type === 'preset') {
      const preset = SELECT_PRESETS[alias.preset];
      const stage1 = findStage(doc, String(alias.stage));
      return {
        kind: 'preset',
        entry: stage1,
        program: 'select',
        argv: [`--preset=${alias.preset}`, ...Object.entries(user).map(pair)],
        missing: [],
        note: `老编号 ${input} = 选品环节的预设「${preset?.name ?? alias.preset}」；新入口是 \`选品 --preset=${alias.preset}\``,
      };
    }
    const surfaceEntry = findSurface(doc, alias.key);
    const merged = {...(surfaceEntry?.args ?? {}), ...user};
    const argv =
      surfaceEntry?.program === 'market'
        ? [surfaceEntry.view, ...Object.entries(merged).map(pair)]
        : Object.entries(merged).map(pair);
    return {
      kind: 'surface',
      entry: surfaceEntry,
      program: surfaceEntry.program,
      argv,
      missing: Object.keys(merged).filter((k) => isPlaceholder(merged[k])),
      note: `老编号 ${input} 现在是数据面「${surfaceEntry?.name ?? alias.key}」`,
    };
  }
  return null;
}
/** 目录 → Markdown：主表只列环节；数据面与老编号放附录 */
export function renderCatalog(doc) {
  const stages = [...(doc?.stages ?? [])].sort((a, b) => a.num - b.num);
  const surfaces = [...(doc?.dataSurfaces ?? [])].sort((a, b) => a.num - b.num);
  const L = ['## 一、环节（一套判据：问题 → 判据线 → 三档 → 动作 → 退出 → 节奏）', ''];
  L.push('| 编号 | 环节 | 程序 | 输入 | 状态 | 怎么跑 / 判什么 |');
  L.push('| ---: | --- | --- | --- | --- | --- |');
  for (const s of stages) {
    const run =
      s.program === 'select'
        ? `select --preset=<${(s.presets ?? []).length} 个打法预设之一>`
        : `stage --stage=${s.key} ${Object.entries(s.args ?? {})
            .filter(([k, v]) => k !== 'stage' && v !== true)
            .map(([k, v]) => `--${k}=${v}`)
            .join(' ')}`.trim();
    L.push(`| ${s.num} | ${s.name} | ${s.program} | ${s.input} | ${s.status} | ${run}<br>${s.how ?? ''} |`);
  }
  L.push('', '## 二、数据面（取数通道：给数据，不给三档结论）', '');
  L.push('| 老编号 | 名称 | 程序 | 怎么跑 |');
  L.push('| ---: | --- | --- | --- |');
  for (const w of surfaces) {
    const run = `${w.program}${w.view ? ` ${w.view}` : ''}${
      Object.keys(w.args ?? {}).length
        ? ' ' +
          Object.entries(w.args)
            .map(([k, v]) => (v === true ? `--${k}` : `--${k}=${v}`))
            .join(' ')
        : ''
    }`;
    L.push(`| ${w.num} | ${w.name} | ${w.program} | ${run}<br>${w.how ?? ''} |`);
  }
  L.push('', '## 三、选品环节的 38 个打法预设', '');
  L.push('| 老编号 | 预设 | 名称 | 跑法 |');
  L.push('| ---: | --- | --- | --- |');
  const sel = stages.find((s) => s.key === 'selection');
  for (const pr of (sel?.presets ?? []).sort((a, b) => a.oldNum - b.oldNum)) {
    L.push(`| ${pr.oldNum} | ${pr.key} | ${pr.name} | \`run.mjs 选品 --preset=${pr.key}\` |`);
  }
  return L.join('\n');
}
