// run-setup-directions.mjs — 蓝海开跑准备的方向词混流与扫描/视觉配置解析（从 run-setup.mjs 拆出，行为不变）
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {arg, numArg, hasArg} from './run-cli.mjs';
import {REPO} from './run-paths.mjs';
import {pickWeightedWords, wordBankWeight, isBulkyPhrase, seedDisposition} from './seed-pick.mjs';
import {resolveScanCounts, directionList} from './scan-counts.mjs';
import {blendProfileDirections, DEFAULT_DIRECTION_EXPLORE_COUNT} from './direction-diversity.mjs';
import {resolveIndexFilters} from './index-filters.mjs';
import {normalizeAutoPatentDeepMode, AUTO_PATENT_DEEP_DEFAULT_MAX} from './auto-patent-deep.mjs';

/** 每个方向词最多翻几页（--index-max-pages 或按打法默认）；setupRun 的指纹口径与 resolveDirectionSetup 共用，避免两处漂移。 */
export function resolveScanPagesFromArgs({QTY, MODE}) {
  return Math.max(
    1,
    numArg(arg('index-max-pages', QTY.indexMaxPages ?? (MODE ? 10 : 3)), QTY.indexMaxPages ?? (MODE ? 10 : 3)),
  );
}

export function resolveDirectionSetup({config, deps, log}) {
  const {SITE, MODE, QTY, DIRS, SEED_TAG, CREDIT_BUDGET, PROFILE, tabooHits} = config;
  const {directionWords, sellerTabooReasons} = deps;
  // 画像自动建议方向词改为在下方 pickDirections 里走防窄混流（组间交错 + 形态簇上限 + 均匀探索名额），不再原样拼接直通
  let directionMixInfo = null;

  // ① 方向词：没给就从本站的词库里按种子抽（同一 seed 可复现，换 seed 换一批）
  //     US / DE 有自己验证过的词库；GB 没有，借美国站的英文词（同一种语言，规则见 AGENTS）
  let borrowedWords = null;
  let staticExtra = 0;
  function wordsForSite() {
    const bank = JSON.parse(readFileSync(join(REPO, 'selection-engine/programs/select/word-bank.json'), 'utf8'));
    const take = (node) => {
      const arr = Array.isArray(node) ? node : (node?.words ?? node?.directions ?? []);
      return arr
        .map((x) => (typeof x === 'string' ? {word: x} : x))
        .filter((x) => x && x.word)
        .map((x) => ({
          word: String(x.word),
          weight: wordBankWeight(x),
          // 2026-12-23：清理/降权要用原始战绩字段（seed-pick.seedDisposition），少传会被当成零产出
          yieldCats: Math.max(0, Number(x?.yieldCats) || 0),
          cats: Math.max(0, Number(x?.cats) || 0),
        }));
    };
    // 2026-12-11 用户定调"词库继续加加宽"：验证词之外，把静态方向词表也并进来。
    // 这部分**没在本站验证过**，只当补充，不冒充验证词；报告和日志会写清楚。
    const addStatic = (base) => {
      const extra = directionWords({platform: 'amazon', site: SITE});
      const seen = new Set(base.map((e) => String(e.word).toLowerCase()));
      const merged = [...base];
      for (const w of extra) {
        const key = String(w).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push({word: String(w), weight: 1});
      }
      staticExtra = merged.length - base.length;
      return merged;
    };
    if (SITE === 'GB') {
      const us = take(bank?.sites?.US);
      if (us.length) {
        borrowedWords = '英国站没有自己的验证词库，借美国站的英文词（同一种语言，没在英国站验证过）';
        return addStatic(us);
      }
    }
    const own = take(bank?.sites?.[SITE]);
    if (own.length) return addStatic(own);
    // 词库缺这一站：退回静态方向词（德国站是德语那 36 个）
    return directionWords({platform: 'amazon', site: SITE}).map((w) => ({word: String(w), weight: 1}));
  }
  // 2026-12-23 用户定调：方向词数按预算自动算（自定线，--seeds 可覆盖）；手写的 --directions 不再被 seeds 截断
  const scanPages = resolveScanPagesFromArgs({QTY, MODE});
  const scan = resolveScanCounts({
    creditBudget: CREDIT_BUDGET,
    indexMaxPages: scanPages,
    perPageCredits: deps?.CREDIT_PER_TOOL?.potential_product ?? 2, // 单价表没接上时按当前值 2 积分/次
    seedsArg: hasArg('seeds') ? arg('seeds') : null, // 传原始值：0 / 负数 / 非数字要报错，不能被 numArg 兜底成默认值（评审 N2）
    marketsArg: hasArg('markets') ? arg('markets') : null,
  });
  const seedsCount = scan.seeds;
  function pickDirections(seedTag) {
    if (hasArg('directions')) return directionList({dirs: DIRS, seeds: seedsCount, explicit: true});
    if (hasArg('directions-from-profile')) {
      const exploreRaw = arg('direction-explore-count', String(DEFAULT_DIRECTION_EXPLORE_COUNT));
      const exploreCount = Math.max(0, Math.trunc(Number(exploreRaw) || 0));
      const bank = wordsForSite();
      const byWord = new Map(bank.map((e) => [String(e.word).toLowerCase(), e]));
      const isStopped = (w) => {
        const e = byWord.get(String(w).toLowerCase());
        return e ? seedDisposition(w, e, {site: SITE}).action === 'stop' : false;
      };
      const r = blendProfileDirections({
        groups: PROFILE.suggestedDirections,
        bankWords: bank,
        seedsCount,
        exploreCount,
        seedTag,
        isTaboo: (w) => Boolean(tabooHits?.(PROFILE, w)?.length || sellerTabooReasons?.(w)?.length),
        isBulky: isBulkyPhrase,
        isStopped,
      });
      directionMixInfo = r.stats;
      log(
        `   画像方向防窄混流：方向词 ${r.words.length} 个（组间交错 + 形态簇上限 ${r.stats.clusterCap} + 均匀探索 ${r.stats.exploreUsed} 个（其中未验证新词 ${r.stats.exploreUnverified ?? 0}），剔抛货；源头覆盖 ${r.stats.clusterCount} 个形态簇）`,
      );
      return r.words;
    }
    if (DIRS.length) return directionList({dirs: DIRS, seeds: seedsCount, explicit: hasArg('directions')});
    let words = [];
    try {
      words = wordsForSite();
    } catch {
      /* 词库坏了再用兜底 */
    }
    if (!words.length)
      words = ['storage organizer', 'kitchen gadget', 'pet supplies', 'garden tools', 'car accessories'].map((w) => ({
        word: w,
        weight: 1,
      }));
    // 2026-12-20（评审返工）：确定性加权抽样抽在 seed-pick.mjs（纯函数可测）；抽词前先按画像/平台禁忌剔除，
    // 画像建议词（非 DE 站）并入候选池，真的能抽到；同一个 seed 抽同一批、换 seed 换一批。
    const suggested = SITE === 'DE' ? [] : (PROFILE.suggestedDirections ?? []).flatMap((d) => d.seedWords ?? []);
    const picked = pickWeightedWords(words, {
      count: seedsCount,
      seedTag,
      site: SITE,
      suggested,
      isTaboo: (w) => Boolean(tabooHits?.(PROFILE, w)?.length || sellerTabooReasons?.(w)?.length),
    });
    if (picked.droppedTaboo.length)
      log(
        `   种子词：按画像/平台禁忌剔除 ${picked.droppedTaboo.length} 个词（${picked.droppedTaboo.slice(0, 6).join(' / ')}）`,
      );
    if (picked.stopped?.length)
      log(`   词库清理：停用 ${picked.stopped.length} 个词（节日、带电、大牌、单个纯泛词且零产出；违规词一律停用）`);
    return picked.words;
  }

  const directions = pickDirections(SEED_TAG);
  const fromProfile = hasArg('directions-from-profile') && !hasArg('directions') && directions.length > 0;
  log(
    hasArg('directions')
      ? `   方向词 ${directions.length} 个（你手写的 --directions，不被词数截断）`
      : fromProfile
        ? `   方向词 ${directions.length} 个（画像建议词：最多 20 个，且不超过按预算/--seeds 算出的 ${seedsCount} 个）`
        : `   ${scan.seedsWhy}`,
  );
  log(`   ${scan.marketsWhy}`);
  log(`① 方向词 ${directions.length} 个：${directions.join(' / ')}`);
  if (borrowedWords) log(`   注意：${borrowedWords}`);
  if (staticExtra > 0) log(`   词库：验证词之外，并入 ${staticExtra} 个静态方向词（未在本站验证，只当补充）`);
  return {directions, seedsCount, scanPages, borrowedWords, staticExtra, directionMixInfo};
}

export async function resolveScanVisionSetup({config, deps, log, scanPages}) {
  const {P_PRICE_MIN, P_PRICE_MAX, P_SALES_MIN, P_SALES_MAX} = config;
  const {resolveVisionProvider} = deps;
  // ② 扫隐赚榜 → 品按子类目归堆
  // 翻页补货（2026-12-10 补，吸收老流程）：一个词只翻第 1 页时货太少，实测会出现
  // "过闸的类目在榜里没有货，只能跳过"。现在一个词最多翻 --index-max-pages 页，
  // 某页带回的新货不足 3 条就不再往下翻（和老流程同一条规矩，省积分）。
  const INDEX_MAX_PAGES = scanPages;
  // 2026-12-24：隐赚榜服务端筛选默认跟随本轮生效的品级线（价格带 + 月销下限/上限），
  // --index-price-min/max 仍可独立覆盖（0 = 这一项不传）；由 index-filters.mjs 统一算、报告可核对。
  const INDEX_F = resolveIndexFilters({
    effective: {priceMin: P_PRICE_MIN, priceMax: P_PRICE_MAX, salesMin: P_SALES_MIN, salesMax: P_SALES_MAX},
    overrides: {
      priceMin: hasArg('index-price-min') ? numArg(arg('index-price-min'), 0) : null,
      priceMax: hasArg('index-price-max') ? numArg(arg('index-price-max'), 0) : null,
    },
    // 售价带/月销带是 soft（只打标签不淘汰）时，接口层也不能把它们当硬筛传。
    modes: config.POLICY?.entryGateModes ?? {},
  });
  const {
    priceMin: INDEX_PRICE_MIN,
    priceMax: INDEX_PRICE_MAX,
    salesMin: INDEX_SALES_MIN,
    salesMax: INDEX_SALES_MAX,
    args: INDEX_SCAN_ARGS,
  } = INDEX_F;
  // 2026-12-24：视觉复核三选一（本地 qwen4 / VISION_* API / harness 的 AI 桥接）可显式选；auto 本地优先。
  const VISION_REQUESTED = String(arg('vision-review', 'auto'));
  let VISION_RESOLVED;
  try {
    VISION_RESOLVED = await resolveVisionProvider({mode: VISION_REQUESTED, env: process.env});
  } catch (err) {
    console.error(`❌ ${String(err?.message ?? err)}`);
    process.exit(2);
  }
  const VISION_REVIEW_MODE = VISION_RESOLVED.mode;
  const VISION_CFG = VISION_RESOLVED.config;
  const VISION_BRIDGE = VISION_RESOLVED.bridge;
  // 2026-12-24 用户定调：律师 IP 深审按需自动跑（不让卖家挑）；off 可关，非法值在 startRun 前拒绝。
  const AUTO_PATENT_DEEP = normalizeAutoPatentDeepMode(arg('auto-patent-deep', 'auto'));
  const AUTO_PATENT_DEEP_MAX_RAW = Number(arg('auto-patent-deep-max', String(AUTO_PATENT_DEEP_DEFAULT_MAX)));
  if (AUTO_PATENT_DEEP === null) {
    console.error(`❌ 不认识的 --auto-patent-deep 值：${String(arg('auto-patent-deep', 'auto'))}（可选 auto|off）`);
    process.exit(2);
  }
  if (!Number.isInteger(AUTO_PATENT_DEEP_MAX_RAW) || AUTO_PATENT_DEEP_MAX_RAW < 0) {
    console.error(
      `❌ --auto-patent-deep-max 必须是非负整数（0 = 不自动新查），收到：${String(arg('auto-patent-deep-max', ''))}`,
    );
    process.exit(2);
  }
  const AUTO_PATENT_DEEP_MAX = AUTO_PATENT_DEEP_MAX_RAW;
  const AUTO_PATENT_DEEP_STATE = {utilityUsed: 0};
  const VISION_STATS = {
    mode: VISION_REVIEW_MODE,
    provider: VISION_RESOLVED.provider,
    model: VISION_CFG?.model ?? null,
    calls: 0,
    cReviews: 0,
    failed: 0,
    tokens: 0,
  };
  if (VISION_RESOLVED.provider === 'bridge') {
    log(
      `   视觉复核：${VISION_RESOLVED.message}——带视觉的 AI 把结果写到 out/vision-bridge/<ASIN>.result.json，本流程读取后复核`,
    );
  } else if (VISION_RESOLVED.provider === 'local') {
    log(`   视觉复核：本地 qwen4（${VISION_CFG.model} @ ${VISION_CFG.url}）当场看图`);
  } else if (VISION_RESOLVED.provider === 'api') {
    log(`   视觉复核：${VISION_RESOLVED.message}，当场看图`);
  } else if (VISION_REVIEW_MODE !== 'off') {
    log(`   视觉复核：${VISION_RESOLVED.message}，看图证据写成等级缺口继续（不会用标题/相似度冒充看图）`);
  }
  return {
    AUTO_PATENT_DEEP_STATE,
    AUTO_PATENT_DEEP_MAX,
    AUTO_PATENT_DEEP,
    VISION_STATS,
    VISION_BRIDGE,
    VISION_CFG,
    VISION_REVIEW_MODE,
    INDEX_SCAN_ARGS,
    INDEX_SALES_MAX,
    INDEX_SALES_MIN,
    INDEX_PRICE_MAX,
    INDEX_PRICE_MIN,
    INDEX_MAX_PAGES,
  };
}
