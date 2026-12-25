// coverage-f008-split.test.mjs — F-008 全量拆分后新增纯函数/编排辅助模块的离线覆盖（不联网、不写仓库 out）
import './_fx.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

offlineEnv();

const {buildSelectSettings} = await import('../programs/select/select-settings.mjs');
const {resolvePresetContext, resolveRuntimeOptions, resolveSelectProfile, createRunAdapter} =
  await import('../programs/select/select-context.mjs');
const {SELECT_PRESET_KEYS} = await import('../programs/select/presets.mjs');
const {loadNonAmazonBank, applyDirectionDefaults, beginSelectLogging} =
  await import('../programs/select/select-inputs.mjs');
const {buildExperimentPlan} = await import('../programs/blueocean/run-experiment.mjs');

test('buildSelectSettings：默认参数与显式覆盖都能组装出完整 settings', () => {
  const base = {
    args: {},
    preset: {name: 'p', mode: 'premium', source: 'sales'},
    presetKey: 'p0',
    platform: 'amazon',
    site: 'US',
    directions: [],
    typedDirections: false,
    usingDefaultDirections: true,
    profileResolved: {profile: {ownBrand: false, brandAuthorized: false, factory: false}, level: 1},
    policy: {},
    caps: {bestSellers: true},
    product: {salesMin: 100, salesMax: 5000},
    market: {},
    budgetTier: null,
    savedCapital: NaN,
    here: (p) => join('C:/tmp', p),
    seed: 's1',
    portfolio: false,
    directionsFrom: null,
    noDetail: false,
    seededHot: null,
    nonAmazonBankFile: null,
    managedMode: 'all',
  };
  const s = buildSelectSettings(base);
  assert.equal(s.preset, 'p0');
  assert.equal(s.platform, 'amazon');
  assert.equal(s.mode, 'premium');
  assert.equal(s.markets, 8);
  assert.equal(s.physicalPriorFile, join('C:/tmp', 'out/physical-prior.json'));
  assert.equal(s.salesFloor, 100);
  assert.equal(s.weightTopup, true);
  assert.equal(s.freshFirst, true);
  assert.equal(s.sellerSense, true);
  assert.deepEqual(s.excludeWords, []);

  const s2 = buildSelectSettings({
    ...base,
    platform: 'shopee',
    site: 'BR',
    preset: {...base.preset, indexOnly: true, maxPicksPerCategory: 1, strictMarketGates: true, dive: true},
    args: {
      spread: true,
      'allow-regulated': true,
      'trend-gate': 'custom',
      'no-capital-cap': true,
      'return-rate-max': '10',
      markets: '12',
      'names-per-market': '2',
      'pages-per-name': '3',
      'per-market': '1',
      'max-per-type': '1',
      source: 'sales',
      'index-only': true,
      seeds: '4',
      'pages-per-seed': '2',
      'index-max-pages': '5',
      'max-per-category': '2',
      probe: true,
      resume: true,
      'min-yield': '0.2',
      'zero-streak': '3',
      'ad-gate': 'off',
      'physical-prior': 'off',
      'index-topup-rows': '5',
      'no-weight-topup': true,
      'weight-topup-max': '10',
      'weight-topup-fee-share': '0.2',
      'weight-topup-weight-max': '1.5',
      'node-pages': '1',
      'trend-check': 'all',
      'trend-max': '4',
      'from-history': '0',
      'no-fresh-first': true,
      'no-seller-sense': true,
      'sense-review': true,
      'flop-skip': '0',
      'detail-round': '1',
      'blind-detail-cap': '4',
      'strict-gates': 'false',
      'sales-pages': '2',
      'sales-page-start': '1',
      'ad-share-max': '0.4',
      'show-rows': '30',
      recon: '1',
      want: '10',
      categories: '3',
      industries: '2',
      'top-pages': '2',
      vertical: 'auto',
      'vertical-min-categories': '5',
      'vertical-attempts': '1',
      'capital-cap': '300',
      'budget-tier': 'light',
      'premium-tier': 'heavy',
      'main-gap-pt': '12',
      'trial-gap-pt': '8',
      'content-checks': '5',
      deep: '6',
      'deep-buffer': '1.5',
      'max-offers': '1',
      'final-checks': '2',
      'deep-checks': '3',
      'no-deep-checks': false,
      'patent-legal-lookups': '1',
      'patent-image-checks': '2',
      'patent-keyword-lookups': '1',
      'no-review-checks': true,
      'patent-screen': 'false',
      qty: '100',
      hts: '9506.91.00',
      origin: 'CN',
      'return-rate': '20',
      'no-return-benchmark': true,
      'assume-weight-kg': '0.5',
      'assume-fulfillment-usd': '3',
      'assume-ad-share': '30',
      'temu-mode': 'semi',
      'temu-supply-price': '50',
      'temu-commission-pct': '10',
      'temu-shipping-fee': '5',
      'temu-domestic-freight': '2',
      'exclude-words': ' christmas, bed ',
      'directions-per-run': '5',
      'portfolio-limit': '20',
      ledger: 'out/l.jsonl',
      history: 'out/h.json',
      'detail-lookup': '3',
      'nonamazon-word-bank': 'word-bank.json',
    },
    presetKey: 'p1',
    directions: ['cat bed'],
    typedDirections: true,
    usingDefaultDirections: false,
    profileResolved: {profile: {ownBrand: true, brandAuthorized: true, factory: true}, level: 3},
    policy: {x: 1},
    caps: {bestSellers: false},
    product: {salesMin: 50, salesMax: 9000},
    market: {x: 1},
    budgetTier: {key: 'light'},
    savedCapital: 300,
    here: (p) => p,
    portfolio: true,
    directionsFrom: 'validated-bank',
    noDetail: true,
    seededHot: {kept: 2},
    nonAmazonBankFile: 'word-bank.json',
    managedMode: 'semi',
  });
  assert.equal(s2.source, 'index');
  assert.equal(s2.spread, true);
  assert.equal(s2.returnRate, 20);
  assert.equal(s2.temuMode, 'semi');
  assert.deepEqual(s2.excludeWords, ['christmas', 'bed']);
  assert.equal(s2.excludeWords.length, 2);
  assert.equal(s2.detailLookup, 0);
  assert.equal(s2.hotWords.kept, 2);
  assert.equal(s2.nonAmazonWordBankFile, 'word-bank.json');
  assert.equal(s2.product.fulfillmentShareMax, null);
  assert.equal(s2.capitalCapUsd, 300);
  assert.equal(s2.deep, 6);
  assert.equal(s2.budgetSoft, true);
  assert.equal(s2.budgetTier.key, 'light');

  for (const bad of [
    {'return-rate': '61'},
    {'assume-weight-kg': '0'},
    {'assume-weight-kg': '51'},
    {'assume-fulfillment-usd': '0'},
    {'assume-ad-share': '0'},
    {'temu-mode': 'odd'},
    {'temu-supply-price': '0'},
    {'temu-commission-pct': '101'},
    {'temu-shipping-fee': '1001'},
    {'temu-domestic-freight': '1001'},
  ]) {
    assert.throws(() => buildSelectSettings({...base, args: bad}));
  }
});

test('buildExperimentPlan：实验方案、指纹、预算意图与无进展闸接线', () => {
  const config = {
    SITE: 'US',
    MODE: null,
    SEEDS: 1,
    MARKETS: 2,
    WANT: 3,
    CANDIDATE_POOL: 4,
    PATENT_BATCH: 5,
    PER_MARKET_DEEP: 1,
    EXPLORE_RATIO: 0.15,
    EXPLORE_MAX: 2,
    MAX: 100,
    CREDIT_BUDGET: 200,
    LEGACY_SINGLE_SHOT: false,
    BLOCK_SEASONAL: true,
    TREND_MIN: 0,
    TOP3_MAX: 50,
    HEADROOM_MIN: 0,
    FEE_SHARE_MAX: 25,
    AD_SHARE_MAX: 50,
    AD_GATE_ON: true,
    AD_AUDIT_N: 100,
    AD_AUDIT_CLI: false,
    ACCOUNT_N: 100,
    MIN_MARGIN_PCT: 15,
    MARKET_LINES: {
      returnRateMaxPct: 10,
      amazonOwnedMaxPct: 20,
      top3BrandMaxPct: 20,
      newProductMinPct: 10,
      deadWaterAvgReviews: 2500,
      deadWaterNewSharePct: 0,
    },
    NEW_FACE_GATE: true,
    NEW_FACE_MONTHS: 12,
    PRODUCT_TREND_MIN: 20,
    PATENT_COUNTRY: [],
    BUYER_VOICE_N: 2,
    SAME_GOODS_IMAGE_N: 2,
    TRADEMARK_CHECK: false,
    CAPITAL_CAP: 500,
    MARGIN_PCT: 15,
    PATENT_CHECK: true,
    PATENT_IMAGE_GATE: 5,
    PATENT_IMAGE_LOOKUPS: 2,
    SAME_GOODS_GATE: true,
    PATENT_LEGAL_LOOKUPS: 3,
    P_REVIEW_MAX: 300,
    P_SALES_MIN: 100,
    P_SALES_MAX: 3000,
    P_AGE_MAX_MONTHS: 24,
    P_PRICE_MIN: 15,
    P_PRICE_MAX: 50,
    P_RATING_MIN: 4,
    PROFILE: {
      site: 'US',
      budget: {firstOrderCny: 1000, adCny: 200},
      capabilities: {},
      experience: '',
      risk: '',
      constraints: {},
      goals: [],
      test: {},
      preferences: {},
      taboos: [],
      allowedTaboos: [],
      identity: {},
      role: '',
    },
    POLICY: {
      dropCertRequired: false,
      requireStock: true,
      allowCustom: true,
      allowDesign: true,
      allowContent: true,
      allowCertification: true,
      outputMode: 'one-page',
    },
    NO_SELLER_SENSE: true,
    VISION_REVIEW_MODE: null,
    INDEX_MAX_PAGES: 1,
    INDEX_PRICE_MIN: 15,
    INDEX_PRICE_MAX: 50,
    SEED_TAG: 's1',
    patentCountriesFor: () => ['US'],
    DIRS: [],
  };
  const deps = {
    attemptSignature: (plan) => 'sig-' + plan.version,
    readAttemptLedger: () => [],
    readAttemptSeeds: () => [],
    blockingNoProgressAttempt: () => null,
    trailingStartedCount: () => 0,
    SAME_GOODS_LINES: {maxReviews: 1000, minFreshSelling: 2},
  };
  const built = buildExperimentPlan(config, deps, {directions: ['cat bed']});
  // 2026-12-22：死水/新面孔两门进了方案指纹，plan version 升到 3；
  // 旧 v2 签名另算一份继续认（LEGACY_V2_KEY 不进返回，但用于无进展闸）。
  assert.equal(built.EXPERIMENT_KEY, 'sig-3');
  assert.equal(built.LEGACY_SIGNATURE, 'sig-1');
  assert.deepEqual(built.directionIntent, {kind: 'seed', seed: null});
  assert.equal(built.EXPERIMENT_PLAN.version, 3);
  assert.ok(built.EXPERIMENT_GATES.deadWaterAvgReviews >= 0);
  assert.equal(typeof built.EXPERIMENT_GATES.newFaceGate, 'boolean');
  assert.equal(built.EXPERIMENT_PLAN.counts.seeds, 1);
  assert.equal(built.EXPERIMENT_GATES.patentCountries[0], 'US');
  assert.equal(built.noProgressBlocker, null);
  const built2 = buildExperimentPlan({...config, DIRS: ['x'], PATENT_COUNTRY: ['DE']}, deps, {directions: ['a', 'b']});
  assert.deepEqual(built2.directionIntent, {kind: 'explicit', directions: ['a', 'b']});
  assert.deepEqual(built2.EXPERIMENT_GATES.patentCountries, ['DE']);
});

test('select-context：预设解析、运行时覆盖、画像解析与适配器创建（离线）', async () => {
  const key = SELECT_PRESET_KEYS[0];
  const ctx = resolvePresetContext({preset: key});
  assert.ok(ctx.preset && ctx.presetKey === key && ctx.platform && ctx.site);
  const opts = resolveRuntimeOptions({
    args: {'price-floor': '10', 'price-ceiling': '80', 'review-max': '200', 'sales-floor': '50'},
    narrow: ctx.narrow,
    log: () => {},
  });
  assert.equal(opts.product.priceMin, 10);
  assert.equal(opts.product.priceMax, 80);
  assert.equal(opts.explicit.has('priceMin'), true);
  assert.equal(typeof opts.market, 'object');
  const prof = resolveSelectProfile({
    args: {'ignore-profile': true, 'capital-cap': '400', factory: true, 'own-brand': true, 'brand-authorized': true},
    preset: ctx.preset,
  });
  assert.equal(prof.profileResolved.profile.factory, true);
  assert.equal(prof.typedDirections, false);
  assert.ok(prof.policy);

  const tmp = mkdtempSync(join(tmpdir(), 'f008-ctx-'));
  try {
    const cacheRoot = join(tmp, 'out/cache');
    mkdirSync(cacheRoot, {recursive: true});
    const built = await createRunAdapter({
      args: {},
      platform: ctx.platform,
      site: ctx.site,
      day: ctx.day,
      here: (p) => join(tmp, p),
      product: {...opts.product},
      explicit: opts.explicit,
      market: opts.market,
      log: () => {},
    });
    assert.ok(built.adapter && built.caps);
    const builtTemu = await createRunAdapter({
      args: {managed: 'full', origin: 'CN'},
      platform: 'temu',
      site: 'US',
      day: ctx.day,
      here: (p) => join(tmp, p),
      product: {...opts.product},
      explicit: new Set(),
      market: {...opts.market},
      log: () => {},
    });
    assert.equal(builtTemu.managedMode, 'full');
    assert.equal(existsSync(cacheRoot), true);
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
});

test('select-inputs：非亚马逊词库加载、方向词默认值与启动日志（离线）', async () => {
  const logs = [];
  const here = (p) => join('C:/none', p);
  const a = loadNonAmazonBank({platform: 'amazon', args: {}, here, log: (m) => logs.push(m)});
  assert.equal(a.nonAmazonBankFile, null);
  const b = loadNonAmazonBank({
    platform: 'shopee',
    args: {'nonamazon-word-bank': 'off'},
    here,
    log: (m) => logs.push(m),
  });
  assert.equal(b.nonAmazonBank, null);
  assert.equal(b.nonAmazonBankFile, 'off');
  const c = loadNonAmazonBank({
    platform: 'shopee',
    args: {'nonamazon-word-bank': 'missing.json'},
    here,
    log: (m) => logs.push(m),
  });
  assert.equal(c.nonAmazonBank, null);
  assert.ok(logs.some((m) => /验证词库用不上/.test(m)));

  const settings = {markets: 2, want: 4, directionsPerRun: null};
  applyDirectionDefaults({
    settings,
    usingDefaultDirections: true,
    seededBank: {borrowedFrom: 'amazon', size: 10, asOf: '2026-12-18'},
    platform: 'shopee',
    site: 'BR',
    seededHot: {kept: 3},
    directions: ['a', 'b'],
  });
  assert.equal(settings.directionsPerRun, 24);
  assert.equal(settings.directionSample.source, 'validated-bank');
  assert.equal(settings.directionSample.hotKept, 3);

  const ctx = resolvePresetContext({preset: SELECT_PRESET_KEYS[0]});
  resolveRuntimeOptions({args: {}, narrow: ctx.narrow, log: () => {}});
  const prof = resolveSelectProfile({args: {'ignore-profile': true}, preset: ctx.preset});
  class BudgetExceeded extends Error {}
  const logs2 = [];
  const deps = {budgetStats: () => ({creditEstimate: 12}), CREDIT_APPROVAL_LIMIT: 6000, BudgetExceeded};
  const r1 = await beginSelectLogging({
    adapter: {credits: async () => ({creditLeft: 77})},
    portfolio: false,
    profileResolved: prof.profileResolved,
    policy: prof.policy,
    preset: ctx.preset,
    settings: {source: 'index', indexSeedCount: 2, directionSample: {}},
    directions: ['a', 'b'],
    maxCalls: 100,
    outDir: 'out/x',
    platform: ctx.platform,
    site: ctx.site,
    wordsFrom: 'seed',
    log: (m) => logs2.push(m),
    deps,
  });
  assert.equal(r1.creditBefore, 77);
  assert.equal(r1.creditSkipReason, null);
  const r2 = await beginSelectLogging({
    adapter: {
      credits: async () => {
        throw new BudgetExceeded('budget');
      },
    },
    portfolio: false,
    profileResolved: prof.profileResolved,
    policy: prof.policy,
    preset: ctx.preset,
    settings: {source: 'sales'},
    directions: [],
    maxCalls: 5,
    outDir: 'out/y',
    platform: ctx.platform,
    site: ctx.site,
    wordsFrom: 'default',
    log: () => {},
    deps,
  });
  assert.equal(r2.creditBefore, null);
  const r3 = await beginSelectLogging({
    adapter: {credits: async () => ({creditLeft: 999})},
    portfolio: true,
    profileResolved: prof.profileResolved,
    policy: prof.policy,
    preset: ctx.preset,
    settings: {source: 'sales'},
    directions: [],
    maxCalls: 5,
    outDir: 'out/z',
    platform: ctx.platform,
    site: ctx.site,
    wordsFrom: 'default',
    log: () => {},
    deps,
  });
  assert.equal(r3.creditSkipReason, '组合视图只读台账，不查余额');
});
