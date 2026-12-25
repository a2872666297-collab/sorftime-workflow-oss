// 固定汇率快照（测试专用，见 _fx.mjs）：汇率必须联网之后，离线测试自己钉一份确定的数
import './_fx.mjs';
// architecture-guards.test.mjs — 架构欠账清单里的"可测"部分（2026-12-01）
//
// 这份测试的目的是防止"架构问题悄悄回来"：
//   1. 报告要能列出"本平台缺哪些判据"（缺 ≠ 没问题）；
//   2. 首单上限按平台分档，不再一个 $500 卡所有平台；
//   3. 精品预设必须默认开深挖、放宽资金线；
//   4. 分档阈值可覆盖（15/10 不是刻在石头上的）；
//   5. Shopee 跨语言相关度过滤：命中就筛、全不命中退回原结果；
//   6. caps=true 就必须有对应方法（Walmart 变体那种"名不副实"不许再发生）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv} from './_offline.mjs';

const tmp = offlineEnv();
const {missingCaps, CAP_LABELS} = await import('../programs/select/report.mjs');
const {CAPITAL_CAP_BY_PLATFORM} = await import('../programs/select.mjs');
const {SELECT_PRESETS} = await import('../programs/select/presets.mjs');
const {buildTrialPlan} = await import('../programs/select/vertical.mjs');
const {filterByRelevance} = await import('../programs/select/adapters/shopee.mjs');
const {filterByManaged} = await import('../programs/select/adapters/temu.mjs');
const {renderMd} = await import('../programs/select/report.mjs');
const {createSelectAdapter, SELECT_PLATFORMS} = await import('../programs/select/adapters/index.mjs');
const {startupCostFor} = await import('../knowledge/premium-startup-costs.mjs');

/** 最小可渲染报告（只放 renderMd 会读的字段） */
function baseReport(over = {}) {
  return {
    meta: {
      title: '蓝海选品（Fake）',
      day: '2026-12-01',
      flowNote: '选类目 → 拉榜 → 判品',
      selfcheck: false,
      platform: 'amazon',
      labels: {id: 'ASIN', fulfillment: 'FBA', currency: '$'},
      boardNote: '榜口径',
      rankNote: '名次口径',
      sourceLabel: '畅销榜',
      sourceNote: '月度口径',
      settings: {showRows: 20, deep: 6, spread: false, mode: 'premium', managed: 'all'},
      seed: 'arch-guard',
      directions: ['desk organizer'],
      directionsUsed: ['desk organizer'],
      categories: {total: 1, blacklisted: 0},
      salesPaging: 'paged',
      callsUsed: 1,
      callsFailed: 0,
      creditBefore: 0,
      creditAfter: 0,
      capitalCapUsd: 1500,
      gapThresholds: {main: 12, trial: 8},
    },
    summary: {
      markets: 1,
      candidateMarkets: 1,
      rows: 1,
      byVerdict: {可做: 1, 待核: 0, 不做: 0},
      unseen: 1,
      afterDeep: {},
    },
    picklist: [],
    markets: [],
    blacklisted: [],
    loose: [],
    rescued: [],
    failedDirections: [],
    passed: [],
    candidates: [],
    finalists: [],
    trialPlan: null,
    local: {used: false, reason: '--no-local', stats: {byTask: {}}},
    limitations: ['口径说明'],
    ...over,
  };
}

const premiumFinalist = (over = {}) => ({
  id: 'B0PREMIUM1',
  market: 'Desk Organizers',
  price: 40,
  salesMonthly: 300,
  econ: {status: 'ok', landedCost: 12, grossProfit: 23, marginPct: 58},
  differentiation: {ok: true, hints: ['加承重']},
  patentScreen: {total: 0},
  patentImage: {riskLevel: 'low'},
  variations: {count: 3},
  capital: {cashRequiredUsd: 800},
  ...over,
});

test('精品评审：默认按最保守的轻档，并把"要多少钱"算成区间（不问卖家要数字）', () => {
  const text = renderMd(baseReport({finalists: [premiumFinalist()]}));
  assert.match(text, /精品单品评审/);
  assert.match(text, /轻档（现货改造）/);
  assert.match(text, /没有指定档位/);
  assert.match(text, /按最保守的轻档处理/);
  assert.match(text, /报价单/);
  assert.match(text, /启动资金/);
  assert.match(text, /模具：\$0/, '轻档不开模');
  assert.match(text, /广告测试：/, '广告测试必须列出来');
  assert.match(text, /区间不是报价/, '必须声明是区间');
  assert.doesNotMatch(text, /https?:\/\//, '报价单不该再印来源链接（出处已移除）');
  assert.match(text, /按轻档（现货改造）可做|0 个/);
});

test('精品评审：换重档后毛利线和成本都变，差项逐条列出', () => {
  const light = renderMd(baseReport({finalists: [premiumFinalist()]}));
  assert.match(light, /≥35%/, '轻档门槛 35%');
  const heavyMeta = baseReport().meta;
  const heavy = renderMd(
    baseReport({
      meta: {...heavyMeta, settings: {...heavyMeta.settings, premiumTier: 'heavy', premiumTierProvided: true}},
      finalists: [premiumFinalist({econ: {status: 'ok', landedCost: 12, grossProfit: 16, marginPct: 40}})],
    }),
  );
  assert.match(heavy, /重档（真私模）/);
  assert.match(heavy, /≥55%/, '重档门槛 55%');
  assert.match(heavy, /毛利 40%<55%/, '售价口径 16/40=40%，不够 55%');
  assert.match(heavy, /模具：\$/, '重档要算开模费');
});

test('启动成本三档：轻档只算广告测试，重档含模具+认证+回本', () => {
  const light = startupCostFor('light', {unitCostUsd: 12, cnyPerUsd: 7.2, monthlyProfitUsd: 6900});
  assert.equal(light.moldUsd[1], 0);
  assert.equal(light.certUsd[1], 0);
  assert.ok(light.adUsd[0] > 0, '轻档也要广告测试预算');
  assert.ok(light.paybackMonths, '有月毛利就能算回本月数');
  const heavy = startupCostFor('heavy', {unitCostUsd: 12, cnyPerUsd: 7.2, monthlyProfitUsd: 6900});
  assert.ok(heavy.moldUsd[1] > heavy.moldUsd[0], '重档模具是区间');
  assert.ok(heavy.certUsd[1] > 0, '重档要认证');
  assert.ok(heavy.batchUsd[1] > light.batchUsd[1], '重档首批更多');
  assert.ok(heavy.paybackMonths[1] > light.paybackMonths[1], '重档回本更慢');
  assert.ok(heavy.notes.length >= 0);
});

test('汇率口径：报告里要写清用的是哪个汇率（2026-12-11 起只认实时）', () => {
  const text = renderMd(baseReport());
  assert.match(text, /CNY\/USD 按实时汇率 7\.2/);
  assert.match(text, /2026-12-01/);
});

test('TikTok 报告要写明达人佣金/平台佣金没进毛利模型', () => {
  const text = renderMd(baseReport({meta: {...baseReport().meta, platform: 'tiktok'}}));
  assert.match(text, /达人佣金行业口径 \*\*10–30%\*\*/);
  assert.match(text, /没进当前毛利模型/);
});

test('广告余量必须同分母：没给 breakEvenAcosPct 时用 毛利÷售价 补，不许退回净收入口径', async () => {
  const {toCandidate} = await import('../programs/select/report.mjs');
  // 售价 20、毛利 4 → 售价口径上限 20%；净收入口径 marginPct 25%（退货 10% 时常见的虚高）
  const market = {
    market: {nodeId: 'N1', name: 'M'},
    score: {total: 1},
    verify: {meet: [], miss: [], unknown: [], keywordRec: null},
  };
  const item = {
    row: {id: 'A1', board: 'sales', rank: 1, bestRank: 1, title: 'x', price: 20, subCategories: []},
    index: 0,
    flags: {meet: [], miss: [], unknown: [], notes: []},
  };
  const econRow = {status: 'ok', marginPct: 25, impliedAcosPct: 10, grossProfitUsd: 4, landedCostUsd: 8};
  const c = toCandidate(market, item, econRow);
  assert.equal(c.econ.breakEvenAcosPct, 20, '毛利 4 ÷ 售价 20 = 20%');
  assert.equal(c.econ.gapPt, 10, '20% − 10% = 10pt；若用净收入口径会虚高成 15pt');
  // 上游明确给了同口径值时不再重算
  const c2 = toCandidate(market, item, {...econRow, breakEvenAcosPct: 18});
  assert.equal(c2.econ.gapPt, 8);
  // 拿不到毛利/售价就不编：gap 为 null
  const c3 = toCandidate(market, item, {status: 'ok', marginPct: 25, impliedAcosPct: 10});
  assert.equal(c3.econ.breakEvenAcosPct, null);
});

test('Temu 托管模式过滤：拿不到托管类型的行保留，不悄悄丢品', () => {
  const rows = [{id: '1', signals: {managedType: '全托管'}}, {id: '2', signals: {managedType: '半托管'}}, {id: '3'}];
  assert.deepEqual(
    filterByManaged(rows, 'all').map((r) => r.id),
    ['1', '2', '3'],
  );
  assert.deepEqual(
    filterByManaged(rows, 'full').map((r) => r.id),
    ['1', '3'],
    '未知类型保留',
  );
  assert.deepEqual(
    filterByManaged(rows, 'semi').map((r) => r.id),
    ['2', '3'],
  );
});

test('报告能列出缺失判据：只有明确 false 才算缺，未声明不算', () => {
  const miss = missingCaps({bestSellers: true, keywords: false, signals: false, categoryTrend: true});
  assert.deepEqual(miss, [CAP_LABELS.keywords, CAP_LABELS.signals]);
  assert.deepEqual(missingCaps(null), []);
  assert.deepEqual(missingCaps({}), []);
});

test('首单上限按平台分档：低价平台不再用 $500 空卡', () => {
  assert.equal(CAPITAL_CAP_BY_PLATFORM.amazon, 500);
  assert.equal(CAPITAL_CAP_BY_PLATFORM.temu, 200);
  assert.equal(CAPITAL_CAP_BY_PLATFORM.shopee, 300);
  assert.ok(CAPITAL_CAP_BY_PLATFORM.walmart >= CAPITAL_CAP_BY_PLATFORM.amazon, 'Walmart 客单更高，上限不该更低');
});

test('精品预设：默认开深挖、资金线放宽、阈值可调', () => {
  const p = SELECT_PRESETS['selection-brand'];
  assert.ok(p, '精品预设要在');
  assert.ok(p.deep > 0, '不深挖就等于没有成本/差异化/专利，不叫精品');
  assert.ok(p.capitalCapUsd > 500, '精品首单只给 $500 不现实');
  assert.ok(p.mainGapPt > 0 && p.trialGapPt > 0 && p.mainGapPt > p.trialGapPt, '主力线要高于试款线');
});

test('分档阈值可覆盖：同一批品换阈值换结果', () => {
  const cand = (id, gap, cash) => ({
    id,
    market: 'M',
    econ: {gapPt: gap},
    capital: {cashRequiredUsd: cash},
    trial: {ready: true},
  });
  const rows = [cand('A', 13, 100), cand('B', 9, 100)];
  const strict = buildTrialPlan(rows, {capitalCapUsd: 500, target: 15, mainGap: 15, trialGap: 10});
  assert.equal(strict.main.length, 0, '13pt 不够 15pt 主力线');
  assert.equal(strict.trial.length, 1, '13pt 够 10pt 试款线，进试款');
  assert.equal(strict.watch.length, 1, '9pt 不够试款线，进观察');
  const loose = buildTrialPlan(rows, {capitalCapUsd: 500, target: 15, mainGap: 12, trialGap: 8});
  assert.equal(loose.main.length, 1, '换 12pt 线后 A 进主力');
  assert.equal(loose.trial.length, 1, '换 8pt 线后 B 进试款');
});

test('Shopee 相关度过滤：命中就筛掉不相关，全不命中退回原结果', () => {
  const rows = [
    {id: '1', title: 'Stainless Steel Shower Caddy Shelf'},
    {id: '2', title: 'Bình tưới cây 4 lít vòi hoa sen'}, // 越南文浇水壶：标题里没有 shower caddy 词块
  ];
  const kept = filterByRelevance(rows, 'shower caddy');
  assert.deepEqual(
    kept.products.map((r) => r.id),
    ['1'],
    '不相关的那条要被筛掉',
  );
  assert.equal(kept.dropped, 1);
  const all = filterByRelevance([{id: '9', title: '完全不相干'}], 'shower caddy');
  assert.equal(all.products.length, 1, '一条都不命中时退回原结果，不许静默清空');
  assert.match(String(all.reason), /退回原结果/);
});

test('caps=true 必须有对应方法（防止再出现名不副实的接口被当能力）', async () => {
  const methodOf = {
    opportunityBoard: 'listBoard',
    bestSellers: 'listBestSellers',
    keywords: 'listKeywords',
    keywordCpc: 'keywordDetail',
    signals: 'signals',
    categoryTrend: 'getCategoryTrend',
    supplyQuote: 'quoteSupply',
    patent: 'checkPatent',
    reviews: 'getReviews',
    variations: 'getVariations',
    patentImage: 'checkPatentImage',
    sellerProfile: 'sellerProfile',
  };
  const sites = {amazon: 'US', walmart: 'US', temu: 'US', tiktok: 'US', shopee: 'SG'};
  for (const platform of SELECT_PLATFORMS) {
    const a = await createSelectAdapter(platform, {site: sites[platform], cacheRoot: tmp, day: '2026-12-01'});
    for (const [cap, method] of Object.entries(methodOf)) {
      if (a.caps?.[cap] !== true) continue;
      assert.equal(typeof a[method], 'function', `${platform} 声明了 caps.${cap} 但没有 ${method}()`);
    }
  }
});
