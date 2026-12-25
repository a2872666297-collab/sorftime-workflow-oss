// select.mjs — 选品程序入口（隐赚指数蓝海选品起家，现在是多平台、预设驱动）。
//
// 用法（仓库根目录）：
//   node selection-engine/programs/select.mjs --preset 80                        默认档（Amazon 隐赚榜）
//   node selection-engine/programs/select.mjs --preset 15                        轻小件
//   node selection-engine/programs/select.mjs --preset 81 --site=SG              Shopee 新加坡站蓝海
//   node selection-engine/programs/select.mjs --preset 76 --term="laundry basket" Reddit 需求挖掘
//   node selection-engine/programs/select.mjs --preset 80 --budget-tier=small      首单预算档（小/中/大）
//   node selection-engine/programs/select.mjs --preset 80 --basket --basket-budget=3000  多品小批量组合（总预算拆份）
//   node selection-engine/programs/select.mjs --preset 80 --fresh                     本轮全部重查（不跨轮复用缓存）
//   缓存：默认每轮独立目录（不跨轮复用）；只有 --cache=<目录> 才复用旧缓存
//   node selection-engine/programs/select.mjs --list                              列出全部预设
//   node selection-engine/programs/select.mjs --selfcheck                         只用已存样本，不发请求
// 预设见 select/presets.mjs；命令行参数一律覆盖预设。统一入口是 programs/run.mjs（select <preset>）。
import {existsSync, mkdirSync, rmSync} from 'node:fs';
import {resolve as resolvePath} from 'node:path';

import {
  BudgetExceeded,
  CREDIT_APPROVAL_LIMIT,
  defaultMaxCalls,
  startRun,
  stats as budgetStats,
} from '../platforms/core/budget.mjs';
import {resetCacheStats} from './select/adapters/common.mjs';
import {repoRoot} from '../platforms/core/mcp.mjs';
import {readFresh} from '../platforms/core/response-cache.mjs';
import {fromCategorySearch, fromPotentialProducts} from '../platforms/amazon/catalog.mjs';
import {fromProductSearch} from '../platforms/amazon/product.mjs';
import {redditSearch} from '../platforms/social/index.mjs';
import {createAmazonAdapter, normalizeKeywordRows} from './select/adapters/amazon.mjs';
import {runFlow} from './select/flow.mjs';
import {runSelectProbe} from './select-probe.mjs';
import {cleanupRunCache, pruneStaleRunCaches, runCacheChoice} from './select/run-cache.mjs';
import {
  describeWordSample,
  loadWordBank,
  recentIndexWords,
  sampleDirections,
  termDirection,
  WORD_BANK_FILE,
} from './select/direction-words.mjs';
import {directionWordBand, loadPhysicalPrior, physicalPriorKey} from './select/physical-prior.mjs';
import {intArg} from './shared.mjs';
import {runIfMain} from './select/select-entry.mjs';
import {LABEL, CAPITAL_CAP_BY_PLATFORM} from './select/select-constants.mjs';
import {bootstrapSelect, assertFxReady} from './select/select-bootstrap.mjs';
import {
  resolvePresetContext,
  resolveRuntimeOptions,
  createRunAdapter,
  resolveSelectProfile,
} from './select/select-context.mjs';
import {buildSelectSettings} from './select/select-settings.mjs';
import {createSelfcheck} from './select/select-selfcheck.mjs';
import {directionsFromRedditWith} from './select/select-reddit.mjs';
import {nextFreeOutDir} from './select/select-paths.mjs';
import {
  applyDirectionDefaults,
  beginSelectLogging,
  loadNonAmazonBank,
  resolveSeedDirections,
} from './select/select-inputs.mjs';
import {finalizeSelectRun} from './select/select-finalize.mjs';
import {isMainModule} from '../platforms/core/is-main.mjs';

export {LABEL, CAPITAL_CAP_BY_PLATFORM};
export {patentScreenFlags} from './select/select-flags.mjs';
export {nextFreeOutDir};

const here = (rel) => resolvePath(repoRoot, rel);

/** Reddit 需求挖掘：搜痛点词 → 帖子的 product 字段里被反复提到的产品词 → 当方向词（按点赞+回复加权） */
export async function directionsFromReddit(term, log) {
  return directionsFromRedditWith(redditSearch, term, log);
}

const selfcheck = createSelfcheck({
  here,
  startRun,
  readFresh,
  fromCategorySearch,
  fromPotentialProducts,
  fromProductSearch,
  createAmazonAdapter,
  normalizeKeywordRows,
});

// 导出给统一入口 run.mjs 调；直接运行时 argv 就是 process.argv.slice(2)
export async function main(argv = process.argv.slice(2)) {
  const boot = await bootstrapSelect(argv);
  if (boot.listed) return null;
  const {args, fxReady, portfolio} = boot;
  if (args.selfcheck) return selfcheck();
  assertFxReady(fxReady);

  const {preset, presetKey, platform, site, now, day, seed, narrow, log} = resolvePresetContext(args);
  const {product, explicit, market, budgetTier} = resolveRuntimeOptions({args, narrow, log});

  // 缓存口径（2026-12-08 用户定调）：只要缓存可能改卖家决策，就默认不用。
  // 默认每轮用独立缓存目录 → 不读跨轮缓存；同一次运行内的去重保留（防重复调用，不是复用旧数）。
  // 显式 --cache=<目录> 才跨轮复用；--fresh 仍然清空专用目录后重跑。
  const reuseCache = args.cache !== undefined;
  const cacheChoice = runCacheChoice({fresh: Boolean(args.fresh), explicitCache: args.cache});
  let ephemeralCacheDir = null; // 单轮缓存：用完即清；显式 --cache 的共享缓存不动（2026-12-18）
  if (cacheChoice.pruneBefore) pruneStaleRunCaches(here('out/cache'), {log});
  if (cacheChoice.mode === 'fresh') {
    const freshDir = here('out/cache/.fresh');
    rmSync(freshDir, {recursive: true, force: true});
    args.cache = 'out/cache/.fresh';
    ephemeralCacheDir = freshDir;
    log('--fresh：本轮数据全部重查（跨轮缓存已清空；同一次运行内的去重保留）');
  } else if (cacheChoice.mode === 'run') {
    args.cache = cacheChoice.cacheArg;
    ephemeralCacheDir = here(args.cache);
    log('缓存：本轮不跨轮复用（每轮独立目录）；同一次运行内的去重保留。要复用旧缓存，显式给 --cache=<目录>');
  }
  const adapterOptions = {args, platform, site, day, here, product, explicit, market, log};
  const {adapter, caps, managedMode} = await createRunAdapter(adapterOptions);

  // 方向词：命令行 > 预设自带 > 站点词表（Amazon DE 德语；Shopee/Walmart 先用接口热词，拿不到退英文）
  // 2026-12-01：--directions-from 可覆盖预设——非 Amazon 平台必须用该平台自己的热词榜，
  // 拿亚马逊的方向词去 Shopee 搜类目会全不命中（实测 6 个方向词 0 命中）。
  let directionsFrom = String(args['directions-from'] ?? preset.directionsFrom ?? '') || null;
  const usingDefaultDirections =
    args.directions === undefined &&
    args.term === undefined &&
    preset.directions === undefined &&
    !preset.directionsFromTerm &&
    directionsFrom === null;
  let directionSource = 'preset-or-args';
  let directions =
    args.directions !== undefined
      ? String(args.directions)
          .split(/[,，|]/)
          .map((x) => x.trim())
          .filter(Boolean)
      : (preset.directions ?? null);
  if (preset.needsTerm && args.term === undefined && args.directions === undefined && !portfolio)
    throw new Error(`预设「${preset.name}」需要 --term="<产品名或痛点词>"`);
  if (preset.directionsFromTerm && args.term) directions = [String(args.term).trim().toLowerCase()];
  // 卖家给了产品词（--term）、没给 --directions，预设也没自带方向词或指定的词来源（2026-12-08）：这个词就是方向词。
  // 以前只有标了 directionsFromTerm 的预设才认，其余预设拿着 --term 照旧按站点词表 / 热词榜盲扫——
  // 链上真跑：卖家问"收纳这一类"，亚马逊那步去扫"跳绳""毛巾夹子"，沃尔玛那步扫的是热词榜。
  else if (termDirection({term: args.term, hasDirectionsArg: args.directions !== undefined, preset})) {
    const term = termDirection({term: args.term, hasDirectionsArg: args.directions !== undefined, preset});
    directions = [term];
    directionSource = 'term';
    log(`方向词：就按你点的「${term}」找，不盲扫`);
  }

  // 2026-12-01：默认上限从 120 降到 80（80×5=400 积分，在 500 硬线内）。
  // 2026-12-04 用户定调"保护线按真实价格算"后默认放到 250：额度线不再是"次数 × 6"，而是跑的时候按工具的真实单价逐次累计
  // （翻页 2 积分、查详情 1 积分、类目走势 25，留了余量），累计到 500 硬线自动停、要继续必须先请示。250 次是亚马逊的粗估上限
  // （250 × 2 = 500）；贵调用多的轮次会提前停在额度线上。要更大规模仍然必须显式加 --approve-credits，且事先向用户请示。
  // 默认值放在 budget.mjs 的 DEFAULT_MAX_CALLS：计划里的跑前积分预估也按它算，两边不会对不上。
  const maxCalls = intArg(args.max, defaultMaxCalls('select'));
  const defaultOut = here(`out/boards/${day}/select-${portfolio ? 'portfolio' : presetKey}`);
  // 没给 --out：默认目录里已经有今天的 select.json 就顺延到下一个编号，不盖（见 nextFreeOutDir）。
  // 给了 --out：照写点名的那一个——那是调用方明确要的目录；里面已有结果时提醒一句，盖掉那轮出的线索会从清单里掉
  const outDir = args.out ? here(String(args.out)) : nextFreeOutDir(defaultOut);
  mkdirSync(outDir, {recursive: true});
  if (args.out && existsSync(resolvePath(outDir, 'select.json'))) {
    log(
      `注意：你点名的输出目录里已经有结果，这一轮会把它盖掉：${outDir}。上一轮的线索要留，先跑 node selection-engine/audit/leads-pipeline.mjs 并清单并登记`,
    );
  } else if (outDir !== defaultOut) {
    log(`默认输出目录里已经有今天的上一轮：这一轮写到 ${outDir}，每一轮的结果都留着、不盖`);
  }

  resetCacheStats();
  startRun({label: `${LABEL}:${presetKey}${portfolio ? ':portfolio' : ''}`, maxCalls, platform});

  const {nonAmazonBank, nonAmazonBankFile} = loadNonAmazonBank({platform, args, here, log});
  const seedResult = await resolveSeedDirections({
    directions,
    directionSource,
    directionsFrom,
    platform,
    site,
    adapter,
    seed,
    nonAmazonBank,
    args,
    portfolio,
    log,
    directionsFromReddit,
  });
  directions = seedResult.directions;
  directionSource = seedResult.directionSource;
  directionsFrom = seedResult.directionsFrom;
  const seededBank = seedResult.seededBank;
  const seededHot = seedResult.seededHot;
  const noDetail = Boolean(args['no-detail'] || args['no-fulfillment-gate'] || args['no-fba']);

  // 卖家画像 → 分层 → 选品思路（2026-12-02）。以前画像只在入口打印，选品程序不读它，谁来都是同一套规则；
  // 现在每次选品一开始就定画像：说过的（入口存的画像、命令行）优先，没说按"新手、无工厂、无品牌、首批 ≤$500"。
  const {profileResolved, typedDirections, policy, savedCapital} = resolveSelectProfile({args, preset});
  const settings = {
    ...buildSelectSettings({
      args,
      preset,
      presetKey,
      platform,
      site,
      directions,
      typedDirections,
      usingDefaultDirections,
      profileResolved,
      policy,
      caps,
      product,
      market,
      budgetTier,
      savedCapital,
      here,
      seed,
      portfolio,
      directionsFrom,
      noDetail,
      seededHot,
      nonAmazonBankFile,
      managedMode,
    }),
    salesPages: intArg(args['sales-pages'], 1),
    fromHistory: intArg(args['from-history'], 4),
    freshFirst: args['no-fresh-first'] !== true && args['fresh-first'] !== false,
  };
  applyDirectionDefaults({settings, usingDefaultDirections, seededBank, platform, site, seededHot, directions});

  // 验证词库（2026-12-04 用户定调：方向词只用真翻出过货的，每轮按种子随机抽，不要每轮都是同一批）。
  // 只在"没点名方向词 + 走隐赚榜"时启用；抽出来的顺序就是翻的顺序（流程里不再轮换）。
  // --word-bank=off 关、--word-bank=<路径> 换文件（环境变量 SORFTIME_WORD_BANK 同效，离线测试用它关掉）；词库没有 / 本站验证词太少又借不到 → 照旧用站点词表，日志写明。
  if (usingDefaultDirections && settings.source === 'index' && settings.indexOnly === true) {
    const bankFile = String(args['word-bank'] ?? process.env.SORFTIME_WORD_BANK ?? WORD_BANK_FILE);
    const bank = bankFile === 'off' ? null : loadWordBank(here(bankFile));
    // 形态表给词分带（只影响抽到的概率，和流程里用同一份表、同一个键）
    const priorKey = physicalPriorKey({platform, site});
    const prior =
      settings.physicalPriorFile &&
      (settings.product?.weightKgMax != null || settings.product?.fulfillmentShareMax != null)
        ? loadPhysicalPrior(settings.physicalPriorFile)
        : null;
    const sample = bank
      ? sampleDirections({
          bank,
          platform,
          site,
          seed,
          count: Math.max(settings.directionsPerRun ?? 0, settings.indexSeedCount),
          // 今天 / 近几天翻过的词少抽（按调用台账现算）
          recency: recentIndexWords({
            ledgerFile: process.env.SORFTIME_CALL_LEDGER ?? here('out/audit/call-ledger.jsonl'),
            site,
            day,
          }),
          bandOf: prior ? (w) => directionWordBand(prior, priorKey, w).band : null,
        })
      : null;
    if (sample) {
      directions = sample.words;
      settings.directions = sample.words;
      settings.directionSample = {
        source: sample.source,
        site: sample.site,
        borrowedFrom: sample.borrowedFrom,
        size: sample.size,
        asOf: sample.asOf,
        count: sample.words.length,
      };
      directionSource = 'validated-bank';
    } else {
      log(
        `验证词库用不上（${bankFile === 'off' ? '已关' : '文件没有、坏了，或本站验证词太少又借不到同语言的词'}），这轮方向词照旧用站点词表`,
      );
    }
  }

  const wordsFrom = settings.directionSample
    ? describeWordSample(settings.directionSample)
    : directionSource === 'hot-keywords'
      ? seededHot
        ? `本站热词（预筛后 ${seededHot.kept}/${seededHot.total}，滤掉的原因在 meta.settings.hotWords）`
        : '本站热词'
      : directionSource === 'term'
        ? '你点的产品词'
        : '站点词表';
  const {startedAt, creditBefore, creditSkipReason, platformName} = await beginSelectLogging({
    adapter,
    portfolio,
    profileResolved,
    policy,
    preset,
    settings,
    directions,
    maxCalls,
    outDir,
    platform,
    site,
    wordsFrom,
    log,
    deps: {budgetStats, CREDIT_APPROVAL_LIMIT, BudgetExceeded},
  });

  // 探路（2026-12-03）：只跑发现层就收手，给个"这批词值不值得投"的数，不扫类目、不查详情
  if (settings.probe) {
    await runSelectProbe({
      settings,
      adapter,
      directions,
      market,
      product,
      policy,
      seed,
      now,
      args,
      outDir,
      log,
      here,
      platform,
      site,
      ephemeralCacheDir,
      budgetStats,
    });
    return null;
  }

  const report = await runFlow(outDir, {
    now,
    log,
    useLocal: !args['no-local'],
    settings,
    adapter,
    platformName,
    meta: {startedAt, creditBefore},
  });

  await finalizeSelectRun({
    args,
    report,
    outDir,
    adapter,
    settings,
    budgetTier,
    platform,
    preset,
    portfolio,
    seed,
    day,
    creditBefore,
    creditSkipReason,
    reuseCache,
    maxCalls,
    repoRoot,
    log,
    deps: {budgetStats, CREDIT_APPROVAL_LIMIT, BudgetExceeded},
  });
  // 单轮缓存用完即清（显式 --cache 的共享缓存不动）；清理失败不影响报告，下次启动还会兜底清残留
  cleanupRunCache(ephemeralCacheDir, here('out/cache'), {log});
  return report;
}

const isMain = isMainModule(import.meta.url);
runIfMain(isMain, LABEL, main);
