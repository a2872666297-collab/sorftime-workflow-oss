// run-experiment.mjs — 蓝海主程序的实验指纹/无进展重复闸输入（从 blueocean.mjs 拆出，行为不变）
import {arg, numArg, hasArg} from './run-cli.mjs';
import {join} from 'node:path';
import {REPO} from './run-paths.mjs';

export function buildExperimentPlan(config, deps, {directions}) {
  const {SITE, MODE, SEEDS, MARKETS} = config;
  const {WANT, CANDIDATE_POOL, PATENT_BATCH, PER_MARKET_DEEP} = config;
  const {EXPLORE_RATIO, EXPLORE_MAX, MAX, CREDIT_BUDGET} = config;
  const {LEGACY_SINGLE_SHOT, BLOCK_SEASONAL, TREND_MIN, TOP3_MAX} = config;
  const {HEADROOM_MIN, FEE_SHARE_MAX, AD_SHARE_MAX, AD_GATE_ON} = config;
  const {AD_AUDIT_N, AD_AUDIT_CLI, ACCOUNT_N, MIN_MARGIN_PCT} = config;
  const {MARKET_LINES, NEW_FACE_GATE, NEW_FACE_MONTHS, PRODUCT_TREND_MIN} = config;
  const {PATENT_COUNTRY, BUYER_VOICE_N, SAME_GOODS_IMAGE_N, TRADEMARK_CHECK} = config;
  const {CAPITAL_CAP, MARGIN_PCT, PATENT_CHECK, PATENT_IMAGE_GATE} = config;
  const {PATENT_IMAGE_LOOKUPS, SAME_GOODS_GATE, PATENT_LEGAL_LOOKUPS, IP_DEPTH} = config;
  const {P_REVIEW_MAX, P_SALES_MIN, P_SALES_MAX, P_AGE_MAX_MONTHS} = config;
  const {P_PRICE_MIN, P_PRICE_MAX, P_RATING_MIN, PROFILE} = config;
  const {POLICY, NO_SELLER_SENSE, VISION_REVIEW_MODE, INDEX_MAX_PAGES} = config;
  const {INDEX_PRICE_MIN, INDEX_PRICE_MAX, INDEX_SALES_MIN, INDEX_SALES_MAX} = config;
  const {CONTRARIAN_QUOTA, SEED_TAG, patentCountriesFor} = config;
  const {
    attemptSignature,
    readAttemptLedger,
    readAttemptSeeds,
    blockingNoProgressAttempt,
    trailingStartedCount,
    SAME_GOODS_LINES,
  } = deps;
  const DIRS = config.DIRS;

  // 方案身份只收用户原始、稳定、实际生效的设定。不能把随机抽样得到的方向词/种子--没显式给 seed 时
  // 每次 Date.now() 都不同--或按实时汇率折算的预算当成方案；否则同一条命令会悄悄换指纹。
  const EXPERIMENT_GATES = {
    trendMin: TREND_MIN,
    top3Max: TOP3_MAX,
    headroomMin: HEADROOM_MIN,
    reviewMax: P_REVIEW_MAX,
    salesMin: P_SALES_MIN,
    salesMax: P_SALES_MAX,
    ageMaxMonths: P_AGE_MAX_MONTHS,
    priceMin: P_PRICE_MIN,
    priceMax: P_PRICE_MAX,
    ratingMin: P_RATING_MIN,
    feeShareMax: FEE_SHARE_MAX,
    adShareMax: AD_SHARE_MAX,
    sameGoodsMaxReviews: SAME_GOODS_LINES.maxReviews,
    sameGoodsMinFreshSelling: SAME_GOODS_LINES.minFreshSelling,
    patentLegalLookups: Number.isFinite(PATENT_LEGAL_LOOKUPS) ? PATENT_LEGAL_LOOKUPS : 'all',
    // 2026-12-22：ipDepth 只在非默认档位时进指纹——默认 standard = 接线前的范围，
    // 旧台账里同参数的 v2 方案签名（无进展重复闸的种子）要还能对上，不能因为加了字段全失效。
    ...(IP_DEPTH?.key && IP_DEPTH.key !== 'standard' ? {ipDepth: IP_DEPTH.key} : {}),
    adAuditPicks: AD_GATE_ON ? AD_AUDIT_N : 0,
    patentImageGate: PATENT_IMAGE_GATE,
    patentImageLookups: PATENT_IMAGE_LOOKUPS,
    accountPicks: ACCOUNT_N,
    minMarginPct: MIN_MARGIN_PCT,
    returnRateMax: MARKET_LINES.returnRateMaxPct,
    amazonOwnedMax: MARKET_LINES.amazonOwnedMaxPct,
    top3BrandMax: MARKET_LINES.top3BrandMaxPct,
    newProductMin: MARKET_LINES.newProductMinPct,
    // 2026-12-22：死水/新面孔硬门默认就生效，规则集变了，必须如实进指纹（plan version 升 3）；
    // 旧 v2 签名另算一份继续认（见 LEGACY_V2_KEY），免得旧台账的“0 合格”记录整批失效。
    deadWaterAvgReviews: MARKET_LINES.deadWaterAvgReviews,
    deadWaterNewSharePct: MARKET_LINES.deadWaterNewSharePct,
    newFaceGate: NEW_FACE_GATE,
    newFaceMonths: NEW_FACE_MONTHS,
    productTrendMin: PRODUCT_TREND_MIN,
    patentCountries: PATENT_COUNTRY.length ? PATENT_COUNTRY : patentCountriesFor(SITE),
  };
  const EXPERIMENT_INPUTS = {
    capitalCapUsd: CAPITAL_CAP,
    marginPct: MARGIN_PCT,
    commercialBudgetCny: PROFILE.budget.firstOrderCny,
    adTestBudgetCny: PROFILE.budget.adCny,
    buyerVoicePicks: BUYER_VOICE_N,
    sameGoodsImagePicks: SAME_GOODS_IMAGE_N,
  };
  const directionIntent = DIRS.length
    ? {kind: 'explicit', directions: directions.slice()}
    : {kind: 'seed', seed: hasArg('seed') ? SEED_TAG : null};
  const budgetIntent = hasArg('capital-cap')
    ? {kind: 'capital-cap-usd', amount: numArg(arg('capital-cap'), null)}
    : hasArg('budget-cny')
      ? {kind: 'budget-cny', amount: numArg(arg('budget-cny'), null)}
      : {kind: 'profile', firstOrderCny: PROFILE.budget.firstOrderCny, adCny: PROFILE.budget.adCny};
  const profileIntent = {
    site: PROFILE.site,
    description: PROFILE.description ?? null,
    capabilities: PROFILE.capabilities,
    experience: PROFILE.experience,
    risk: PROFILE.risk,
    constraints: PROFILE.constraints,
    goals: PROFILE.goals,
    test: PROFILE.test,
    preferences: PROFILE.preferences,
    taboos: PROFILE.taboos,
    allowedTaboos: PROFILE.allowedTaboos,
    identity: PROFILE.identity,
    role: PROFILE.role,
  };
  const EXPERIMENT_PLAN = {
    version: 3,
    site: SITE,
    mode: MODE,
    directionIntent,
    counts: {
      seeds: SEEDS,
      markets: MARKETS,
      want: WANT,
      candidatePool: CANDIDATE_POOL,
      patentBatch: PATENT_BATCH,
      perMarketDeep: PER_MARKET_DEEP,
      exploreRatio: EXPLORE_RATIO,
      exploreMax: EXPLORE_MAX,
      indexMaxPages: INDEX_MAX_PAGES,
      indexPriceMin: INDEX_PRICE_MIN,
      indexPriceMax: INDEX_PRICE_MAX,
      indexSalesMin: INDEX_SALES_MIN,
      indexSalesMax: INDEX_SALES_MAX,
      contrarianCategoryQuota: CONTRARIAN_QUOTA,
    },
    budgets: {
      maxCalls: MAX,
      creditBudget: CREDIT_BUDGET,
    },
    gates: EXPERIMENT_GATES,
    switches: {
      blockSeasonal: BLOCK_SEASONAL,
      patentCheck: PATENT_CHECK,
      sameGoodsGate: SAME_GOODS_GATE,
      sellerSenseEnabled: !NO_SELLER_SENSE,
      legacySingleShot: LEGACY_SINGLE_SHOT,
      adAuditCli: AD_AUDIT_CLI,
      trademarkCheck: TRADEMARK_CHECK,
      visionReviewMode: VISION_REVIEW_MODE,
    },
    inputs: {
      budget: budgetIntent,
      marginPct: MARGIN_PCT,
      adBudgetCny: PROFILE.budget.adCny,
      buyerVoicePicks: BUYER_VOICE_N,
      sameGoodsImagePicks: SAME_GOODS_IMAGE_N,
    },
    profile: profileIntent,
    policyFlags: {
      dropCertRequired: POLICY.dropCertRequired,
      requireStock: POLICY.requireStock,
      allowCustom: POLICY.allowCustom,
      allowDesign: POLICY.allowDesign,
      allowContent: POLICY.allowContent,
      allowCertification: POLICY.allowCertification,
      outputMode: POLICY.outputMode,
    },
  };
  const EXPERIMENT_KEY = attemptSignature(EXPERIMENT_PLAN);
  // 兼容旧 v2 方案签名：去掉本轮新增的两门字段重算，事故种子仍能拦住同参数重跑。
  const V2_GATES = {...EXPERIMENT_GATES};
  delete V2_GATES.deadWaterAvgReviews;
  delete V2_GATES.deadWaterNewSharePct;
  delete V2_GATES.newFaceGate;
  delete V2_GATES.newFaceMonths;
  // 2026-12-24：本轮新增 indexSalesMin/Max、contrarianCategoryQuota，旧 v2 签名要把它们去掉才是旧方案。
  const LEGACY_COUNTS = {...EXPERIMENT_PLAN.counts};
  delete LEGACY_COUNTS.indexSalesMin;
  delete LEGACY_COUNTS.indexSalesMax;
  delete LEGACY_COUNTS.contrarianCategoryQuota;
  const LEGACY_V2_KEY = attemptSignature({...EXPERIMENT_PLAN, counts: LEGACY_COUNTS, version: 2, gates: V2_GATES});
  // 旧版整份报告方案指纹只留作历史兼容：事故旧轮用这个签名回填，能在同一轮原参数重跑时拦住。
  const LEGACY_SIGNATURE = attemptSignature({
    version: 1,
    directions,
    gates: EXPERIMENT_GATES,
    inputs: EXPERIMENT_INPUTS,
    profile: PROFILE,
    policy: POLICY,
  });
  const EXPERIMENT_GUARD_KEYS = [EXPERIMENT_KEY, LEGACY_V2_KEY];
  const ATTEMPT_LEDGER = join(REPO, 'out/audit/blueocean-attempts.jsonl');
  const NEW_EVIDENCE = String(arg('new-evidence', '')).trim();
  const priorAttempts = [...readAttemptSeeds(), ...readAttemptLedger(ATTEMPT_LEDGER)];
  const noProgressBlocker = blockingNoProgressAttempt(priorAttempts, EXPERIMENT_GUARD_KEYS);
  const priorStartedStreak = trailingStartedCount(priorAttempts, EXPERIMENT_GUARD_KEYS);
  return {
    EXPERIMENT_GATES,
    EXPERIMENT_INPUTS,
    directionIntent,
    budgetIntent,
    profileIntent,
    EXPERIMENT_PLAN,
    EXPERIMENT_KEY,
    LEGACY_SIGNATURE,
    EXPERIMENT_GUARD_KEYS,
    ATTEMPT_LEDGER,
    NEW_EVIDENCE,
    noProgressBlocker,
    priorStartedStreak,
  };
}
