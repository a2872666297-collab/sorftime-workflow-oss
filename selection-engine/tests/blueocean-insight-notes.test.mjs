// tests/blueocean-insight-notes.test.mjs — 卖家集中度提示 + 主力词 Top3 份额展示（纯展示/人工提醒，不进筛选/排序/打分）
// 离线运行：0 接口调用、0 积分、不碰真实留痕。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {offlineEnv} from './_offline.mjs';

offlineEnv();

const {
  SELLER_GAP_NOTE_DEFAULT_PCT,
  extractMainKeywordShare,
  sellerGapHint,
  sellerConcentrationMdLines,
  mainKeywordShareMdLines,
  sellerConcentrationTableModel,
  mainKeywordShareTableModel,
} = await import('../programs/blueocean/insight-notes.mjs');
const {marketSignals, productRiskOf, PRODUCT_SIGNAL_LINES} = await import('../programs/blueocean/signals.mjs');
const {signalTableLines, productRiskCount} = await import('../programs/blueocean/report.mjs');
const {renderBlueoceanMarkdown} = await import('../programs/blueocean/markdown.mjs');
const {buildRunReportLines} = await import('../programs/blueocean/run-report.mjs');
const {finishEntryCandidate} = await import('../programs/blueocean/run-entry-pick.mjs');
const {buildBlueoceanModel, renderHtml} = await import('../programs/html-report.mjs');

test('卖家份额只进 marketSignals.metrics 展示：risks / notes / 死水判定与不带该字段时完全一致', () => {
  const baseInput = {
    category: 'Test Category',
    returnRate: 12,
    top3ProductShare: 30,
    top3BrandShare: 30,
    amazonOwnedShare: 10,
    newProduct3mShare: 6,
    avgReviewCount: 500,
  };
  const a = marketSignals(baseInput);
  const b = marketSignals({...baseInput, top3SellerShare: 88});
  assert.deepEqual(b.risks, a.risks, '卖家份额不得新增或改变类目风险（会影响风险计数/逆势排序）');
  assert.deepEqual(b.notes, a.notes, 'notes 数组保持原样');
  assert.equal(b.deadWater, a.deadWater, '死水判定不受影响');
  const {top3SellerShare: bs, ...bRest} = b.metrics;
  const {top3SellerShare: as, ...aRest} = a.metrics;
  assert.equal(as, null, '没传时展示份额为 null（缺），不是 0');
  assert.equal(bs, 88);
  assert.deepEqual(bRest, aRest, 'metrics 其它字段完全不变');

  assert.equal(marketSignals({top3SellerShare: 0}).metrics.top3SellerShare, 0, '真实 0 保留为 0');
  assert.equal(marketSignals({top3SellerShare: null}).metrics.top3SellerShare, null);
});

test('卖家差值人工提醒：默认自定线 5 个百分点、可参数改、品牌份额缺失不乱提醒、0 不当缺失', () => {
  assert.equal(SELLER_GAP_NOTE_DEFAULT_PCT, 5);
  const hit = sellerGapHint(56, 50);
  assert.ok(hit && hit.diffPct === 6);
  assert.match(hit.text, /可能是一个老板开多个牌子，人工看一眼/);
  assert.match(hit.text, /只提醒，不自动刷掉/);
  assert.equal(sellerGapHint(55, 50)?.diffPct, 5, '恰好达到自定线触发');
  assert.equal(sellerGapHint(54.9, 50), null, '差 4.9 未达线不触发');
  assert.equal(sellerGapHint(56, null), null, '品牌份额缺失不硬比');
  assert.equal(sellerGapHint(null, 20), null);
  assert.ok(sellerGapHint(6, 0), '品牌份额真实为 0 时正常比较（0 不是缺数据）');
  assert.equal(sellerGapHint(56, 50, 10), null, 'gapLinePct 参数可改：自定 10 时差不触发');
  assert.ok(sellerGapHint(61, 50, 10));
});

test('主力词份额提取：按 adKeyword 精确匹配、大小写不敏感、读 raw 转化份额、缺数与 -1 哨兵不当 0', () => {
  const terms = [
    {
      keyword: 'other term',
      shareClickRate: 60,
      raw: {share_conversion_rate: 55},
    },
    {
      keyword: 'Wooden Tray',
      shareClickRate: 33.26,
      raw: {share_conversion_rate: 25.59, keyword_category: '核心词'},
    },
  ];
  const r = extractMainKeywordShare(terms, 'wooden tray');
  assert.deepEqual(r, {keyword: 'Wooden Tray', clickSharePct: 33.26, convSharePct: 25.59});

  const missingVal = extractMainKeywordShare(
    [{keyword: 'k', shareClickRate: -1, raw: {share_conversion_rate: null}}],
    'k',
  );
  assert.equal(missingVal.clickSharePct, null, '-1 哨兵不当真实份额');
  assert.equal(missingVal.convSharePct, null, 'null 不补 0');

  const notFound = extractMainKeywordShare(terms, 'not in terms');
  assert.deepEqual(notFound, {keyword: 'not in terms', clickSharePct: null, convSharePct: null});
  assert.equal(extractMainKeywordShare(terms, ''), null);
  assert.deepEqual(extractMainKeywordShare(null, 'k'), {keyword: 'k', clickSharePct: null, convSharePct: null});
});

function runFinish(trafficTerms) {
  const p = {
    asin: 'B0INSIGHT',
    title: 'Wooden Serving Tray 13 Inch',
    brand: 'Demo',
    price: 29.99,
    rating_count: 45,
    ratings: 4.6,
    online_date: '2026-09-01',
    monthly_sales_volume: 200,
    monthly_sales_amount: 5998,
  };
  const m = {
    name: 'Serving Trays',
    nodeId: '12345',
    top3ProductShare: 25,
    headroomPct: 30,
    trend: {yoy: 5},
    marketSignals: {top3SellerShare: 55, top3BrandShare: 30},
    marketRisks: ['近 3 个月新品只占 2%：新人挤不进去'],
  };
  const es = {
    picks: [],
    trafficByAsin: new Map([['B0INSIGHT', trafficTerms]]),
  };
  const st = {kept: 0};
  const ctx = {
    SITE: 'US',
    PATENT_COUNTRY: 'US',
    AD_GATE_ON: true,
    AD_SHARE_MAX: 35,
    FEE_SHARE_MAX: 35,
    P_REVIEW_MAX: 1000,
    P_SALES_MIN: 100,
    P_SALES_MAX: null,
    P_AGE_MAX_MONTHS: 24,
    P_PRICE_MIN: 25,
    P_PRICE_MAX: 60,
    P_RATING_MIN: 3.8,
    POLICY: {minMarginPct: 20},
    seenBefore: new Map(),
    productRiskOf,
    PRODUCT_SIGNAL_LINES,
    headWords: (s) => String(s).toLowerCase().split(/\s+/).slice(0, 3),
    patentCountriesFor: () => ['US'],
    ageMonthsOf: () => 3,
    marginUnder: (v, max) => (v === null || max === null ? null : (max - v) / max),
    marginBand: (v, lo, hi) => (v === null ? null : Math.min(v - lo, hi - v) / 100),
    marginOver: (v, min) => (v === null ? null : (v - min) / min),
    rankOf: (ms) => ({sum: ms.filter((x) => x.value !== null).reduce((a, x) => a + x.value, 0), known: 1}),
    weakestOf: (ms) => ms[0] ?? null,
    transferEntryGate: () => {},
    log: () => {},
    num: (v) => (v === null || v === undefined || v === '' ? null : Number(v)),
  };
  const env = {
    isExplore: false,
    rowSig: {variationCount: 2},
    detailSig: null,
    effectiveSales: 200,
    salesChild: null,
    costPct: 20,
    cert: {hard: [], text: '无需认证'},
    sense: {verdict: 'pass'},
    softWarnings: [],
    sameGoods: null,
    adSharePct: 20,
    adKeyword: 'wooden tray',
    adBasis: 'test',
    season: null,
    trendSig: {declining: false},
    econ: {checked: true, pass: true},
    lifeAvg: null,
  };
  finishEntryCandidate(ctx, es, m, p, st, env);
  return es.picks[0];
}

test('finishEntryCandidate：挂上 mainKeywordShare，但排序余量、风险、软提醒、红旗数完全不受影响', () => {
  const low = runFinish([{keyword: 'wooden tray', shareClickRate: 20, raw: {share_conversion_rate: 10}}]);
  const high = runFinish([{keyword: 'wooden tray', shareClickRate: 80, raw: {share_conversion_rate: 70}}]);
  assert.deepEqual(low.mainKeywordShare, {keyword: 'wooden tray', clickSharePct: 20, convSharePct: 10});
  assert.deepEqual(high.mainKeywordShare, {keyword: 'wooden tray', clickSharePct: 80, convSharePct: 70});

  assert.deepEqual(low.softWarnings, high.softWarnings);
  assert.deepEqual(low.signalRisks, high.signalRisks);
  assert.deepEqual(low.marketRisks, high.marketRisks);
  assert.equal(low.marketRiskCount, high.marketRiskCount);
  assert.deepEqual(low.rank, high.rank);
  assert.deepEqual(low.margins, high.margins);
  assert.equal(productRiskCount(low), productRiskCount(high));
  const strip = (x) => {
    const c = {...x};
    delete c.mainKeywordShare;
    return c;
  };
  assert.deepEqual(strip(low), strip(high), '除 mainKeywordShare 展示字段外，pick 其余字段必须逐字节一致');
});

test('Markdown 片段：缺数据显示「缺」不当 0、可显示自定义阈值，纯函数不改入参数组', () => {
  const mkts = [
    {name: '触发类目', marketSignals: {top3SellerShare: 60, top3BrandShare: 40}},
    {name: '未触发类目', marketSignals: {top3SellerShare: 30, top3BrandShare: 35}},
    {name: '缺卖家数据', marketSignals: {top3SellerShare: null, top3BrandShare: 20}},
  ];
  const snap = JSON.stringify(mkts);
  const md = sellerConcentrationMdLines(mkts).join('\n');
  assert.equal(JSON.stringify(mkts), snap, '纯函数不修改传入数组');
  assert.match(md, /卖家集中度参考（只展示与人工提醒，不筛选、不排序）/);
  assert.match(md, /前 3 个卖家占了多少/);
  assert.match(md, /可能是一个老板开多个牌子，人工看一眼/);
  assert.match(md, /60% \| 40%/);
  assert.match(md, /缺卖家数据 \| 缺 \| 20% \| —/);
  const strictMd = sellerConcentrationMdLines(mkts, {gapLinePct: 30}).join('\n');
  assert.ok(!strictMd.includes('可能是一个老板开多个牌子'), '传 gapLinePct=30 时差 20 不触发提醒');
  assert.deepEqual(sellerConcentrationMdLines([]), []);

  const items = [
    {
      asin: 'B1',
      mainKeywordShare: {keyword: 'kw a', clickSharePct: 30, convSharePct: 22},
    },
    {asin: 'B2', adKeyword: 'kw b', mainKeywordShare: {keyword: 'kw b', clickSharePct: 0, convSharePct: null}},
    {asin: 'B3', mainKeywordShare: null},
  ];
  const kmd = mainKeywordShareMdLines(items).join('\n');
  assert.match(kmd, /主力词前 3 名份额（只展示数字，不筛选、不排序）/);
  assert.match(kmd, /\| B1 \| kw a \| 30% \| 22% \|/);
  assert.match(kmd, /\| B2 \| kw b \| 0% \| 缺 \|/, '真实 0 写 0%，null 写缺');
  assert.match(kmd, /\| B3 \| 缺 \| 缺 \| 缺 \|/, '没有 mainKeywordShare 时如实写缺');

  const st = signalTableLines(items).join('\n');
  assert.match(st, /## 每个品的硬信号/);
  assert.match(st, /### 主力词前 3 名份额/);
  assert.deepEqual(mainKeywordShareMdLines([]), []);
});

test('HTML 报告 model 与 renderHtml：两张参考表正确渲染、缺字段写缺，不影响原有表格', () => {
  const j = {
    generatedAt: '2026-12-24T12:00:00.000Z',
    directions: ['tray'],
    funnel: {rows: 10, gatePassed: 5, deepChecked: 3, released: 1},
    picks: [
      {
        asin: 'B0PICK1',
        title: 'Tray',
        price: 30,
        sales: 200,
        mainKeywordShare: {keyword: 'wooden tray', clickSharePct: 32.5, convSharePct: 24.1},
      },
    ],
    candidates: [],
    passedMarkets: [
      {
        nodeId: '1',
        name: 'Trays',
        monthlySales: 5000,
        top3ProductShare: 25,
        headroomPct: 30,
        trend: {yoy: 4},
        marketSignals: {top3SellerShare: 52, top3BrandShare: 25, returnRate: 5},
        marketRisks: [],
        hits: 5,
      },
    ],
  };
  const model = buildBlueoceanModel(j);
  const st = model.tables.find((t) => t.title.startsWith('卖家集中度参考'));
  const kt = model.tables.find((t) => t.title.startsWith('主力词前 3 名份额'));
  assert.ok(st && kt, 'HTML model 含两张新参考表');
  assert.equal(st.rows.length, 1);
  assert.equal(st.rows[0][1], '52%');
  assert.match(st.rows[0][3], /可能是一个老板开多个牌子/);
  assert.deepEqual(kt.rows[0], ['B0PICK1', 'wooden tray', '32.5%', '24.1%']);
  assert.ok(
    model.tables.some((t) => t.title === '合格候选'),
    '原有表格仍在',
  );

  const html = renderHtml(model);
  assert.match(html, /卖家集中度参考/);
  assert.match(html, /主力词前 3 名份额/);
  assert.match(html, /32\.5%/);

  // 直接调用 model builder 函数本身也稳定
  assert.equal(sellerConcentrationTableModel([]).rows.length, 0);
  assert.equal(mainKeywordShareTableModel([]).rows.length, 0);
  assert.equal(typeof buildBlueoceanModel({}), 'object');
});

test('生产模块健康门禁：全仓无机械拆分且函数分支复杂度不越线', async () => {
  const {scanModuleHealth} = await import('../audit/module-health.mjs');
  const r = scanModuleHealth({root: process.cwd()});
  assert.equal(r.findings.length, 0, JSON.stringify(r.findings.slice(0, 3)));
});

test('整份 Markdown 渲染包含两个新参考小节；源码接线防误删', () => {
  const md = renderBlueoceanMarkdown(
    {
      generatedAt: '2026-12-24T12:00:00.000Z',
      directions: ['tray'],
      gates: {},
      policy: {},
      funnel: {rows: 10, gatePassed: 5, deepChecked: 3, released: 1},
      picks: [
        {
          asin: 'B0PICK1',
          title: 'Tray',
          price: 30,
          sales: 200,
          mainKeywordShare: {keyword: 'wooden tray', clickSharePct: 32.5, convSharePct: 24.1},
        },
      ],
      candidates: [],
      passedMarkets: [
        {
          nodeId: '1',
          name: 'Trays',
          monthlySales: 5000,
          top3ProductShare: 25,
          headroomPct: 30,
          trend: {yoy: 4},
          marketSignals: {top3SellerShare: 52, top3BrandShare: 25, returnRate: 5},
          marketRisks: [],
          hits: 5,
        },
      ],
    },
    {site: 'US'},
  );
  assert.match(md, /### 卖家集中度参考（只展示与人工提醒，不筛选、不排序）/);
  assert.match(md, /\| Trays \| 52% \| 25% \| 可能是一个老板开多个牌子/);
  assert.match(md, /### 主力词前 3 名份额（只展示数字，不筛选、不排序）/);
  assert.match(md, /\| B0PICK1 \| wooden tray \| 32\.5% \| 24\.1% \|/);

  const readSrc = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
  assert.match(readSrc('../programs/blueocean/run-discovery-helpers.mjs'), /top3SellerShare: comp\.top3SellerShare/);
  assert.match(
    readSrc('../programs/blueocean/run-pipeline-stage.mjs'),
    /mainKeywordShare: c\.mainKeywordShare \?\? null/,
  );
  assert.match(readSrc('../programs/blueocean/run-report-sections.mjs'), /passedMarketsLines\(passed\)/);
  assert.match(readSrc('../programs/blueocean/markdown-sections.mjs'), /sellerConcentrationMdLines\(list\)/);
});

test('gapLinePct 异常入参：说明文案写的阈值与实际判定/提醒文案阈值必须完全一致', () => {
  const mkts = [{name: 'A', marketSignals: {top3SellerShare: 56, top3BrandShare: 50}}];
  for (const bad of [-3, -100, NaN, 'abc', Infinity, -Infinity, null]) {
    const md = sellerConcentrationMdLines(mkts, {gapLinePct: bad}).join('\n');
    const tm = sellerConcentrationTableModel(mkts, {gapLinePct: bad});
    const hint = sellerGapHint(56, 50, bad);
    assert.ok(md.includes('高 ≥5 个百分点'), `bad=${bad} 说明行必须回退写 5：${md.slice(0, 260)}`);
    assert.ok(!md.includes('≥-'), `bad=${bad} 说明行不得出现负数阈值`);
    assert.ok(tm.note.includes('高 ≥5 个百分点'));
    assert.ok(hint && hint.text.includes('自定提示线 5 个百分点'), `bad=${bad} 提醒文案也必须用 5`);
  }
  // 数字字符串参数两边一致
  const strMd = sellerConcentrationMdLines(mkts, {gapLinePct: '10'}).join('\n');
  assert.ok(strMd.includes('高 ≥10 个百分点') && !strMd.includes('可能是一个老板'));
  assert.equal(sellerGapHint(56, 50, '10'), null);
  assert.ok(sellerGapHint(61, 50, '10').text.includes('自定提示线 10 个百分点'));
});

test('首报 buildRunReportLines 真实执行：同时包含卖家集中度与主力词份额两个新小节', () => {
  const ctx = {
    day: '2026-12-24',
    MODE: null,
    SITE: 'US',
    SITE_LABEL: '美国站',
    CUR: '$',
    RESOLVED: {lines: {}, changed: [], overridden: []},
    PROFILE: {site: 'US', capabilities: {}, constraints: {}, goals: {}, preferences: {}},
    PROFILE_ASSUMPTIONS: [],
    POLICY: {outputMode: 'list', priceMin: 25, priceMax: 60},
    CAPITAL_CAP: 100000,
    MARGIN_PCT: null,
    TREND_MIN: 0,
    TOP3_MAX: 50,
    HEADROOM_MIN: 10,
    FEE_SHARE_MAX: 35,
    AD_GATE_ON: true,
    AD_SHARE_MAX: 35,
    AD_AUDIT_N: 100,
    P_REVIEW_MAX: 300,
    P_SALES_MIN: 100,
    P_SALES_MAX: null,
    P_RATING_MIN: 4,
    P_AGE_MAX_MONTHS: 24,
    P_PRICE_MIN: 25,
    P_PRICE_MAX: 60,
    NO_SELLER_SENSE: false,
    PATENT_CHECK: true,
    PATENT_DENSE_MAX: 50,
    PATENT_LEGAL_LOOKUPS: 3,
    PATENT_COUNTRY: [],
    SAME_GOODS_GATE: true,
    SAME_GOODS_LINES: {maxReviews: 1000, minFreshSelling: 3, sellingMonthly: 200, headroomMin: 20},
    MARKET_LINES: {returnRateMaxPct: 10, amazonOwnedMaxPct: 35, top3BrandMaxPct: 65, newProductMinPct: 5},
    PRODUCT_SIGNAL_LINES: {},
    PATENT_IMAGE_GATE: 0,
    PATENT_IMAGE_LOOKUPS: 5,
    PATENT_REVIEW_HASH: null,
    WANT: 5,
    MIN_MARGIN_PCT: 20,
    directions: ['tray'],
    byMarket: new Map([['1', {}]]),
    candidates: [],
    passed: [
      {
        name: 'Serving Trays',
        monthlySales: 50000,
        top3ProductShare: 25,
        headroomPct: 30,
        trend: {yoy: 5},
        marketSignals: {top3SellerShare: 56, top3BrandShare: 40},
        marketRisks: [],
        hits: 4,
        wordCount: 1,
      },
    ],
    blocked: [],
    picks: [
      {
        asin: 'B0RP1',
        title: 'Tray',
        price: 30,
        sales: 150,
        reviews: 20,
        star: 4.5,
        ageMonths: 4,
        market: 'Serving Trays',
        signals: {},
        mainKeywordShare: {keyword: 'wooden tray', clickSharePct: 33, convSharePct: 26},
      },
    ],
    account: {accounted: 0, limit: 100, dropped: []},
    weightRanking: {attempted: false},
    referenceRanking: {attempted: false},
    entryRankings: [],
    FUNNEL: {},
    FUNNEL_C: {rows: 10, gatePassed: 3, deepChecked: 2, cheapDrops: 0, skipped: 0, released: 1},
    pipeline: {
      stop: null,
      batches: [],
      qualified: [],
      paused: [],
      manual: [],
      unchecked: [],
      rejected: [],
    },
    poolSizeTotal: 1,
    poolOverflow: 0,
    CREDIT_BUDGET: 15000,
    adPendingCandidates: [],
    exploration: {enabled: false},
    EARLY_PENDING: [],
    DROP_LOG: [],
    scanStopped: null,
    patentImage: {checked: 0, limit: 0, dropped: []},
    adAudit: {limit: 0, audited: 0, dropped: []},
    buyerVoice: {limit: 0, checked: 0, stopped: null},
    sameGoodsImage: {limit: 0, checked: 0, stopped: null},
    scoreboard: null,
    budgetStop: null,
    senseBlocks: [],
    sellerSenseWarnings: [],
    ftoTriages: [],
    ipManual: {cleared: 0, pending: 0, dir: 'out/ip-manual'},
    s: {calls: 5, creditUsed: 10},
    actualCredits: () => 10,
  };
  const md = buildRunReportLines(ctx).join('\n');
  assert.match(md, /### 卖家集中度参考（只展示与人工提醒，不筛选、不排序）/);
  assert.match(md, /\| Serving Trays \| 56% \| 40% \| 可能是一个老板开多个牌子/);
  assert.match(md, /### 主力词前 3 名份额（只展示数字，不筛选、不排序）/);
  assert.match(md, /\| B0RP1 \| wooden tray \| 33% \| 26% \|/);
});
