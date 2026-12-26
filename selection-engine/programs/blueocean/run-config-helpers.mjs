// run-config-helpers.mjs — 蓝海配置解析的判定层/档位/数量/站点汇率/画像输入子步骤（从 run-config-core.mjs 拆出，行为不变）
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {arg, numArg, hasArg, boolArg} from './run-cli.mjs';
import {SCAN_DEFAULTS} from './scan-counts.mjs';
import {REPO, mod} from './run-paths.mjs';

export async function loadRulesAndPlaybooks() {
  // 纯判定层先加载：裸开关（switchOn）在解析档位/闸门时就要用，不能等到后面再 import
  const {
    parseCategoryTrend,
    gateMarket,
    gateProduct,
    salesBandReason,
    ageMonthsOf,
    seasonalityOf,
    pickMainTerm,
    adShareOfTerm,
    marginUnder,
    marginOver,
    marginBand,
    rankOf,
    weakestOf,
    switchOn,
    siblingCategoryMatches,
    saleDataIssue,
  } = await import(mod('selection-engine/programs/blueocean/rules.mjs'));

  // 四档打法（2026-12-10 用户定调）：蓝海是主心骨，四档只换筛孔，不改流程。
  // 不加 --mode 就落回 BASE_LINES，一个数字都不变（tests/blueocean-playbooks.test.mjs 钉住）。
  const {BASE_LINES, PLAYBOOK_MODES, MODE_QUANTITY, resolveLines} = await import(
    mod('selection-engine/programs/blueocean/playbooks.mjs')
  );
  return {
    parseCategoryTrend,
    gateMarket,
    gateProduct,
    salesBandReason,
    ageMonthsOf,
    seasonalityOf,
    pickMainTerm,
    adShareOfTerm,
    marginUnder,
    marginOver,
    marginBand,
    rankOf,
    weakestOf,
    switchOn,
    siblingCategoryMatches,
    saleDataIssue,
    BASE_LINES,
    PLAYBOOK_MODES,
    MODE_QUANTITY,
    resolveLines,
  };
}

export function resolvePlaybookLines({switchOn, BASE_LINES, PLAYBOOK_MODES, resolveLines}) {
  const MODE = String(arg('mode', '')).trim() || null;
  if (MODE && !PLAYBOOK_MODES.includes(MODE)) {
    console.error(`不认识的打法「${MODE}」：可选 ${PLAYBOOK_MODES.join(' / ')}。什么都不跑。`);
    process.exit(2);
  }
  // 季节闸的开关口径：裸 `--no-season-gate` 或 `=1/true/on` 都算关；`=0/false` 仍开着
  const SEASON_OFF = switchOn(process.argv, 'no-season-gate');
  const RESOLVED = (() => {
    try {
      return resolveLines({
        mode: MODE,
        given: {
          ...(hasArg('trend-min') ? {trendMin: numArg(arg('trend-min'), BASE_LINES.trendMin)} : {}),
          ...(hasArg('top3-max') ? {top3Max: numArg(arg('top3-max'), BASE_LINES.top3Max)} : {}),
          ...(hasArg('headroom-min') ? {headroomMin: numArg(arg('headroom-min'), BASE_LINES.headroomMin)} : {}),
          ...(hasArg('review-max') ? {reviewMax: numArg(arg('review-max'), BASE_LINES.reviewMax)} : {}),
          ...(hasArg('sales-min') ? {salesMin: numArg(arg('sales-min'), BASE_LINES.salesMin)} : {}),
          ...(hasArg('sales-max') ? {salesMax: numArg(arg('sales-max'), BASE_LINES.salesMax)} : {}),
          ...(hasArg('price-min') ? {priceMin: numArg(arg('price-min'), BASE_LINES.priceMin)} : {}),
          ...(hasArg('price-max') ? {priceMax: numArg(arg('price-max'), BASE_LINES.priceMax)} : {}),
          ...(hasArg('age-max-months') ? {ageMaxMonths: numArg(arg('age-max-months'), BASE_LINES.ageMaxMonths)} : {}),
          ...(hasArg('fee-share-max') ? {feeShareMax: numArg(arg('fee-share-max'), BASE_LINES.feeShareMax)} : {}),
          ...(hasArg('ad-share-max') ? {adShareMax: numArg(arg('ad-share-max'), BASE_LINES.adShareMax)} : {}),
          ...(hasArg('patent-dense-max')
            ? {patentDenseMax: numArg(arg('patent-dense-max'), BASE_LINES.patentDenseMax)}
            : {}),
          ...(hasArg('patent-image-gate')
            ? {patentImageGate: numArg(arg('patent-image-gate'), BASE_LINES.patentImageGate)}
            : {}),
          ...(hasArg('rating-min') ? {ratingMin: numArg(arg('rating-min'), BASE_LINES.ratingMin)} : {}),
          ...(SEASON_OFF ? {blockSeasonal: false} : {}),
        },
      });
    } catch (e) {
      console.error(`${String(e?.message ?? e)}。什么都不跑。`);
      process.exit(2);
    }
  })();
  if (MODE)
    console.log(
      `打法：${MODE}（本档改了 ${RESOLVED.changed.length} 条线${RESOLVED.overridden.length ? `，你又单改 ${RESOLVED.overridden.length} 条` : ''}）`,
    );
  return {MODE, SEASON_OFF, RESOLVED};
}

export function parseScanArgNumbers(MODE, MODE_QUANTITY) {
  // 数量：档位只给"要几个"，词数 / 类目数不动（多给词就是多花积分，得人点头）
  const QTY = MODE ? (MODE_QUANTITY[MODE] ?? {}) : {};
  const SEEDS = numArg(arg('seeds', QTY.seeds ?? 60), QTY.seeds ?? 60);
  const MARKETS = numArg(
    arg('markets', QTY.markets ?? SCAN_DEFAULTS.marketsDefault),
    QTY.markets ?? SCAN_DEFAULTS.marketsDefault,
  );
  const WANT = numArg(arg('want', QTY.want ?? 20), QTY.want ?? 20);
  // 第二阶段（2026-12-11 用户定调）：候选池与批次递补。
  // want 只管"最终合格数"；池子管"专利检查前收多少条线索"；credit-budget 是硬预算，不够就停、不自动追加。
  // candidate-pool / patent-batch / credit-budget 在入口文件读取后并入。
  const PER_MARKET_DEEP = Math.max(1, numArg(arg('per-market-deep', 8), 8));
  const EXPLORE_RATIO = Math.min(1, Math.max(0, numArg(arg('explore-ratio', 0.15), 0.15)));
  const EXPLORE_MAX = Math.max(0, Math.floor(numArg(arg('explore-max', 2), 2)));
  // 扫描阶段最多花掉预算的 40%：剩下的要留给候选的专利/广告/算账，不能被扫榜吃光
  const SCAN_CREDIT_SHARE = 0.4;
  const LEGACY_SINGLE_SHOT = process.argv.includes('--legacy-single-shot');
  // 2026-12-10：默认 200 次对'12 词×最多 3 页 + 验 20 个类目 + 品级检查'偏紧，容易刚好卡住；放到 300。
  const MAX = numArg(arg('max', 4000), 4000);
  const DIRS = String(arg('directions', ''))
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const SEED_TAG = String(arg('seed', String(Date.now())));
  return {
    QTY,
    SEEDS,
    MARKETS,
    WANT,
    PER_MARKET_DEEP,
    EXPLORE_RATIO,
    EXPLORE_MAX,
    SCAN_CREDIT_SHARE,
    LEGACY_SINGLE_SHOT,
    MAX,
    DIRS,
    SEED_TAG,
  };
}

export async function resolveSiteAndFx() {
  // 站点（2026-12-10 用户定调：只做隐赚指数有的三个站 US / GB / DE）
  // 隐赚榜本身只有这三站，其余站点在这个程序里没有意义——直接拒绝，别跑到一半才发现没数据。
  const INDEX_SITES = ['US', 'GB', 'DE'];
  const SITE = String(arg('site', 'US')).toUpperCase();
  if (!INDEX_SITES.includes(SITE)) {
    throw new Error(`--site=${SITE} 不支持：隐赚指数只有 ${INDEX_SITES.join(' / ')} 三站，蓝海选品只在这三站跑`);
  }
  const CUR = {US: '$', GB: '£', DE: '€'}[SITE];
  // 画像驱动：用户说多少能力/预算就按多少，没说按"没有/最低"（2026-12-11 用户定调）
  const {buildProfileFull} = await import(mod('selection-engine/programs/blueocean/profile-parse.mjs'));
  const {suggestDirections, tabooHits, variationLimitReason} = await import(
    mod('selection-engine/programs/blueocean/personalize.mjs')
  );
  const {ensureFx, currentFx, cnyPerCurrency, fxLine} = await import(mod('selection-engine/economics/fx-live.mjs'));
  // 进程内单例：run.mjs 可能已经取过一次，这里复用同一份快照，不重复打网络
  await ensureFx({cacheFile: join(REPO, 'out/cache/fx/usd-latest.json')});
  const LIVE_FX = currentFx() ?? {ok: false, error: '离线或没取到实时汇率'};
  // 这里的 log 还没定义（const log 在后面 345 行附近），直接用 console.log；
  // 2026-12-11 补汇率块时把它放在了 log 声明前面，一跑就 ReferenceError（TDZ）。
  console.log(fxLine(LIVE_FX, 'USD'));
  // 必须联网（2026-12-11 用户定调）：算账要折汇，取不到就不跑，别拿固定假设算出一个假毛利
  if (!LIVE_FX.ok) {
    console.error('没取到实时汇率：选品算账必须联网。请给这台机器网络后重跑。');
    process.exit(2);
  }
  const USD_CNY_RATE = cnyPerCurrency(LIVE_FX, 'USD');
  if (USD_CNY_RATE === null || !Number.isFinite(USD_CNY_RATE) || USD_CNY_RATE <= 0) {
    console.error('实时汇率里没有 USD→CNY：不能把美元商业预算折算成人民币，本轮不跑。');
    process.exit(2);
  }
  // 商业预算只有一笔：--budget-cny 和 --capital-cap 只是输入币种不同。
  // 同时给会让“以哪个为准”说不清，直接拒绝；商业预算最终只在成本和广告账齐了以后核。
  if (hasArg('budget-cny') && hasArg('capital-cap')) {
    console.error('--budget-cny 和 --capital-cap 都是商业预算，只是币种不同；只给一个。');
    process.exit(2);
  }
  const CAPITAL_CAP_CNY =
    hasArg('capital-cap') && numArg(arg('capital-cap'), null) !== null
      ? Math.round(numArg(arg('capital-cap'), null) * USD_CNY_RATE * 100) / 100
      : null;
  if (hasArg('capital-cap') && CAPITAL_CAP_CNY === null) {
    console.error('--capital-cap 不是有效数字：商业预算没给对，本轮不跑。');
    process.exit(2);
  }
  return {
    INDEX_SITES,
    SITE,
    CUR,
    buildProfileFull,
    suggestDirections,
    tabooHits,
    variationLimitReason,
    cnyPerCurrency,
    LIVE_FX,
    USD_CNY_RATE,
    CAPITAL_CAP_CNY,
  };
}

export function readProfileInput(SITE, CAPITAL_CAP_CNY) {
  // 画像：用户说了就按说的；没说按"没有能力、最低预算、没经验"（2026-12-11 用户定调）
  const capInput = {};
  for (const [flag, key] of [
    ['supply-chain', 'supplyChain'],
    ['design', 'design'],
    ['content', 'content'],
    ['certification', 'certification'],
  ]) {
    if (hasArg(flag)) capInput[key] = boolArg(flag);
  }
  const PROFILE_TEXT = hasArg('profile-text') ? String(arg('profile-text')) : undefined;
  let PROFILE_BASE = {};
  if (hasArg('profile-json')) {
    try {
      PROFILE_BASE = JSON.parse(readFileSync(String(arg('profile-json')), 'utf8'));
    } catch (e) {
      console.error(`画像文件读不了：${String(e?.message ?? e).slice(0, 120)}`);
      process.exit(2);
    }
  }
  let MAX_VARIATIONS_OVERRIDE;
  if (hasArg('max-variations')) {
    const raw = String(arg('max-variations')).trim().toLowerCase();
    if (['off', 'none', 'unlimited', '不限', '不限制'].includes(raw)) MAX_VARIATIONS_OVERRIDE = null;
    else {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0) {
        console.error('--max-variations 只收 0 以上的整数，或 off（不限）');
        process.exit(2);
      }
      MAX_VARIATIONS_OVERRIDE = n;
    }
  }
  const PROFILE_INPUT = {
    ...PROFILE_BASE,
    site: SITE,
    description: PROFILE_TEXT,
    budget: {
      firstOrderCny: hasArg('budget-cny')
        ? numArg(arg('budget-cny'), null)
        : CAPITAL_CAP_CNY !== null
          ? CAPITAL_CAP_CNY
          : PROFILE_BASE.budget?.firstOrderCny,
      adCny: hasArg('ad-budget-cny') ? numArg(arg('ad-budget-cny'), null) : PROFILE_BASE.budget?.adCny,
    },
    capabilities: {...(PROFILE_BASE.capabilities ?? {}), ...capInput},
    experience: hasArg('experience') ? String(arg('experience')) : PROFILE_BASE.experience,
    risk: hasArg('risk') ? String(arg('risk')) : PROFILE_BASE.risk,
    constraints: {
      maxWeightKg: hasArg('max-weight-kg') ? numArg(arg('max-weight-kg'), null) : PROFILE_BASE.constraints?.maxWeightKg,
      moqMax: hasArg('moq-max') ? numArg(arg('moq-max'), null) : PROFILE_BASE.constraints?.moqMax,
      maxVariationCount: hasArg('max-variations')
        ? MAX_VARIATIONS_OVERRIDE
        : PROFILE_BASE.constraints?.maxVariationCount,
    },
    goals: {minMarginPct: hasArg('min-margin') ? numArg(arg('min-margin'), null) : PROFILE_BASE.goals?.minMarginPct},
    test: {
      units: hasArg('test-units') ? numArg(arg('test-units'), null) : PROFILE_BASE.test?.units,
      days: hasArg('test-days') ? numArg(arg('test-days'), null) : PROFILE_BASE.test?.days,
    },
  };
  return {PROFILE_INPUT, PROFILE_BASE};
}

export function attachSuggestedDirections(PROFILE, SITE, suggestDirections, tabooHits) {
  // 2026-12-24：方向建议不再写死，只从本站词库「有战绩」的词里按画像挑（GB 没有自己的词库，借美国站英文词）。
  let bankWords = [];
  try {
    const bank = JSON.parse(readFileSync(join(REPO, 'selection-engine/programs/select/word-bank.json'), 'utf8'));
    bankWords = bank?.sites?.[SITE] ?? (SITE === 'GB' ? bank?.sites?.US : []) ?? [];
  } catch {
    /* 词库缺了就没有建议，不硬造 */
  }
  PROFILE.suggestedDirections = suggestDirections(PROFILE, {
    site: SITE,
    words: bankWords,
    isTaboo: (w) => Boolean(tabooHits(PROFILE, w)?.length),
  });
}
