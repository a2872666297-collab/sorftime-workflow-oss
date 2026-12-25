// programs/select/select-inputs.mjs — 选品输入准备：词库加载、方向词种子、词库抽样与启动日志
import {intArg} from '../shared.mjs';
import {NONAMAZON_BANK_FILE, loadNonAmazonWordBank, seedWordsFor} from './direction-words.mjs';
import {demandSeeds} from './demand-seeds.mjs';
import {policyLine, profileLine} from '../seller-profile.mjs';
import {platformMeta} from './sites.mjs';
import {cell} from './report-common.mjs';

/** 亚马逊以外平台的验证词库文件；用不上/关掉时返回 null 并写明日志 */
export function loadNonAmazonBank({platform, args, here, log}) {
  // 亚马逊以外的验证词库（2026-12-08）：audit/nonamazon-word-bank-build.mjs 从留痕现算"搜过、带回过可用类目"的词。
  // --nonamazon-word-bank=off 关、=<路径> 换文件；环境变量 SORFTIME_NONAMAZON_WORD_BANK 同效，
  // 离线测试沿用 SORFTIME_WORD_BANK=off 的约定一起关（词库是跟着仓库走的数据文件，测试不许读真文件）。
  // 词库没有 / 是空的 → 照旧"热词预筛 + 站点词表"，日志写明，不报错不中断。
  let nonAmazonBank = null;
  let nonAmazonBankFile = null;
  if (platform !== 'amazon') {
    nonAmazonBankFile = String(
      args['nonamazon-word-bank'] ??
        process.env.SORFTIME_NONAMAZON_WORD_BANK ??
        process.env.SORFTIME_WORD_BANK ??
        NONAMAZON_BANK_FILE,
    );
    if (nonAmazonBankFile !== 'off') {
      nonAmazonBank = loadNonAmazonWordBank(here(nonAmazonBankFile));
      if (!nonAmazonBank)
        log(
          `非亚马逊验证词库用不上（${nonAmazonBankFile === NONAMAZON_BANK_FILE ? '还没生成或没有可用的词' : nonAmazonBankFile}），这轮照旧：热词预筛 + 站点词表`,
        );
    }
  }
  return {nonAmazonBank, nonAmazonBankFile};
}

/** 站点词表 / 热词 / Reddit / 社媒方向词解析与补齐 */
export async function resolveSeedDirections(state) {
  let {directions, directionSource, directionsFrom} = state;
  const {platform, site} = state;
  const {adapter, seed, nonAmazonBank, args, portfolio, log, directionsFromReddit} = state;
  // 站点词表要放在 startRun 之后：Shopee/Walmart 的热词是一次真实调用，规矩是"先开跑再调"
  // 点名热词榜的预设（directionsFrom='hotKeywords'，如 75）不掺词库词——它要的就是热词；
  // 流程的热词分支会再预筛一遍并照实记账，词库优先是"没点名词来源"时的规矩。
  let seededBank = null;
  let seededHot = null;
  if (!directions) {
    const seeded = await seedWordsFor({
      platform,
      site,
      adapter,
      seed,
      bank: directionsFrom === 'hotKeywords' ? null : nonAmazonBank,
      log,
    });
    directions = seeded.words;
    directionSource = seeded.source;
    seededBank = seeded.bank;
    seededHot = seeded.hot;
  }

  if (!portfolio && directionsFrom === 'reddit') {
    if (!args.term) throw new Error('预设「Reddit 需求挖掘选品」需要 --term="<痛点词>"');
    directions = await directionsFromReddit(String(args.term), log);
    directionsFrom = null;
  }
  if (!portfolio && directionsFrom === 'social') {
    if (!args.term) throw new Error('社媒需求前置需要 --term="<产品词或痛点词>"');
    const seeds = await demandSeeds({keyword: String(args.term)});
    if (!seeds.ok || !seeds.directions?.length)
      throw new Error(`社媒需求前置没抓到可用方向词：${seeds.note ?? '原因未记录'}`);
    directions = seeds.directions.slice(0, intArg(args['directions-per-run'], 12));
    directionsFrom = null;
    log(`社媒需求前置：${String(args.term)} → ${directions.length} 个方向词（${directions.slice(0, 5).join('、')}…）`);
  }
  return {directions, directionSource, directionsFrom, seededBank, seededHot};
}

/** 方向词池宽度与非亚马逊验证词库元信息写回 settings */
export function applyDirectionDefaults({
  settings,
  usingDefaultDirections,
  seededBank,
  platform,
  site,
  seededHot,
  directions,
}) {
  // 方向词池要跟"要几个"一起放大（2026-12-02）：只按 markets 配词的话，
  // --want=10 也只会拿到 markets*6 个方向 → 类目池很浅，补扫两批就"用完了"。
  if (usingDefaultDirections && settings.directionsPerRun === null) {
    const poolSize = Math.max(settings.markets, Number(settings.want) > 0 ? Number(settings.want) : 0);
    settings.directionsPerRun = poolSize * 6;
  }

  // 亚马逊以外的验证词库（2026-12-08）：seedWordsFor 已把词库词排在前、预筛过的热词补在后。
  // 这里把词库的来历写进 directionSample：流程不再轮换这批词（词库词先翻），报告口径段照 describeWordSample 的说法写。
  if (seededBank && platform !== 'amazon') {
    settings.directionSample = {
      source: 'validated-bank',
      platform,
      site,
      borrowedFrom: seededBank.borrowedFrom,
      size: seededBank.size,
      asOf: seededBank.asOf,
      count: directions.length,
      hotKept: seededHot?.kept ?? null,
    };
  }
}

/** 跑前余额查询与启动日志；返回 runFlow 需要的 startedAt/creditBefore 等上下文 */
export async function beginSelectLogging(state) {
  const {adapter, portfolio, profileResolved, policy, preset, settings, directions} = state;
  const {maxCalls, outDir, platform, site, wordsFrom, log, deps} = state;
  const {budgetStats, CREDIT_APPROVAL_LIMIT, BudgetExceeded} = deps;
  const startedAt = new Date().toISOString();
  let creditBefore = null;
  // 组合视图只看台账 + 走势：多查一次余额就是白花一次调用，跳过并把原因写进报告
  const creditSkipReason = portfolio ? '组合视图只读台账，不查余额' : null;
  if (!portfolio) {
    try {
      creditBefore = (await adapter.credits())?.creditLeft ?? null;
    } catch (err) {
      if (!(err instanceof BudgetExceeded)) throw err;
    }
  }
  const platformName = `${platform === 'amazon' ? 'Amazon' : platform} ${site}`;
  log(profileLine(profileResolved));
  log(policyLine(policy));
  for (const r of policy.reasons) log(`  · ${r}`);
  log(`预设 ${preset.num}「${preset.name}」：${preset.basis}`);
  log(
    `通道：${platformMeta(platform)?.label ?? platform} ${site}｜品来源 ${settings.source === 'index' ? '隐赚榜' : '畅销榜'}` +
      `｜方向词 ${directions.length} 个（${wordsFrom}）`,
  );
  if (settings.directionSample)
    log(`这轮先翻的词：${directions.slice(0, Math.max(1, settings.indexSeedCount)).join('、')}`);
  log(`额度 ${cell(creditBefore, '没查')}；调用上限 ${maxCalls} 次；输出 ${outDir}`);
  log(
    `积分口径：跑前粗估 ≤ ${budgetStats().creditEstimate}（按最常见的单价）；跑的时候按工具真实单价逐次累计，累计到 ${CREDIT_APPROVAL_LIMIT} 自动停（要继续得先请示）`,
  );
  return {startedAt, creditBefore, creditSkipReason, platformName};
}
