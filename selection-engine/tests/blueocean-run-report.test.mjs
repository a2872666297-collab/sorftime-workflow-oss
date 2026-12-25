// tests/blueocean-run-report.test.mjs — 拆出来的运行报告渲染 / FTO 汇总 / 输出回写（离线，0 积分）
import test from 'node:test';
import {readBlueoceanSourceSync} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

offlineEnv();
const {buildRunReportLines} = await import('../programs/blueocean/run-report.mjs');
const {candidateSectionLines} = await import('../programs/blueocean/run-report-candidates.mjs');
const {pickSectionLines} = await import('../programs/blueocean/markdown-sections.mjs');
const {reportDetailLines} = await import('../programs/blueocean/run-report-details.mjs');
const {generateRunFtoTriages, ftoTriageLines} = await import('../programs/blueocean/fto-run.mjs');
const {emitHtmlReport, recordCompletedAttempt, appendSeenLedger, logRunSummary} =
  await import('../programs/blueocean/run-output.mjs');
const {accountLines, adBillReportLines, patentImageLines} = await import('../programs/blueocean/report.mjs');

function baseCtx(over = {}) {
  return {
    day: '2026-12-18',
    MODE: null,
    SITE: 'US',
    SITE_LABEL: '美国站',
    CUR: '$',
    RESOLVED: {lines: {}, changed: [], overridden: []},
    PROFILE: {
      site: 'US',
      description: 'test',
      capabilities: {supplyChain: false, design: false, content: false, certification: false},
      experience: 'none',
      risk: 'conservative',
      constraints: {maxWeightKg: 1, moqMax: 200, noCertification: true},
      goals: {minMarginPct: 20},
      test: {units: 100, days: 21},
      preferences: {priceMin: 15},
      budget: {firstOrderCny: 100000, adCny: 2000},
      taboos: [],
      suggestedDirections: [],
      identity: '个人卖家',
      role: null,
    },
    PROFILE_ASSUMPTIONS: ['assumption'],
    POLICY: {
      outputMode: 'list',
      feeShareMax: 30,
      adShareMax: 35,
      reviewMax: 300,
      salesMin: 100,
      salesMax: 3000,
      ratingMin: 4,
      priceMin: 15,
      priceMax: 50,
      ageMaxMonths: 24,
      dropCertRequired: false,
      want: 20,
      minMarginPct: 20,
    },
    CAPITAL_CAP: 100000,
    MARGIN_PCT: 20,
    TREND_MIN: 0,
    TOP3_MAX: 50,
    HEADROOM_MIN: 10,
    FEE_SHARE_MAX: 30,
    AD_GATE_ON: true,
    AD_SHARE_MAX: 35,
    AD_AUDIT_N: 100,
    P_REVIEW_MAX: 300,
    P_SALES_MIN: 100,
    P_SALES_MAX: 3000,
    P_RATING_MIN: 4,
    P_AGE_MAX_MONTHS: 24,
    P_PRICE_MIN: 15,
    P_PRICE_MAX: 50,
    borrowedWords: null,
    NO_SELLER_SENSE: false,
    PATENT_CHECK: true,
    PATENT_DENSE_MAX: 50,
    PATENT_LEGAL_LOOKUPS: 3,
    PATENT_COUNTRY: [],
    SAME_GOODS_GATE: true,
    SAME_GOODS_LINES: {maxReviews: 1000, minFreshSelling: 3, sellingMonthly: 200, headroomMin: 20},
    MARKET_LINES: {returnRateMaxPct: 10, amazonOwnedMaxPct: 35, top3BrandMaxPct: 65, newProductMinPct: 5},
    PRODUCT_SIGNAL_LINES: {sellerCountMax: 5, variationCountMax: 10, listPriceGapMaxPct: 40, priceVsMarketMaxPct: 50},
    PRODUCT_TREND_MIN: 0,
    PATENT_IMAGE_GATE: 100,
    PATENT_IMAGE_LOOKUPS: 5,
    PATENT_REVIEW_HASH: null,
    WANT: 20,
    MIN_MARGIN_PCT: 20,
    directions: ['cat bed', 'dog bed'],
    byMarket: new Map([
      ['1', {}],
      ['2', {}],
    ]),
    candidates: [{asin: 'B0X1', title: 'Coaster', market: 'Bar Coasters', price: 20, sales: 150, reviews: 50}],
    passed: [
      {
        name: 'Bar Coasters',
        monthlySales: 120000,
        top3ProductShare: 25,
        headroomPct: 15,
        trend: {yoy: 9},
        seasonal: {ok: true, ratio: 1.3},
        marketSignals: {returnRate: 4, returnBand: '低', amazonOwnedShare: 5, newProduct3mShare: 20},
        marketRisks: [],
        hits: 3,
        wordCount: 1,
      },
    ],
    blocked: [],
    picks: [],
    account: {accounted: 0, limit: 100, dropped: []},
    weightRanking: {attempted: false},
    referenceRanking: {attempted: false},
    entryRankings: [],
    FUNNEL: {patentKeywordChecked: 1},
    FUNNEL_C: {
      rows: 5,
      gatePassed: 2,
      deepChecked: 2,
      cheapDrops: 0,
      skipped: 0,
      keywordBlocked: 0,
      imageChecked: 0,
      imagePaused: 0,
      released: 0,
    },
    pipeline: {
      stop: null,
      batches: [],
      decisions: null,
      qualified: [],
      paused: [],
      manual: [],
      unchecked: [],
      rejected: [],
    },
    poolSizeTotal: 0,
    poolOverflow: 0,
    CREDIT_BUDGET: 15000,
    adPendingCandidates: [],
    exploration: {enabled: false},
    EARLY_PENDING: [],
    DROP_LOG: [],
    scanStopped: null,
    patentImage: {checked: 0, limit: 100, dropped: []},
    adAudit: {limit: 100, audited: 0, dropped: []},
    buyerVoice: {limit: 0, checked: 0, stopped: null},
    sameGoodsImage: {limit: 0, checked: 0, stopped: null},
    scoreboard: null,
    budgetStop: null,
    senseBlocks: [],
    sellerSenseWarnings: [],
    ftoTriages: [],
    ipManual: {cleared: 0, pending: 0, dir: 'out/ip-manual'},
    s: {calls: 12, creditUsed: 34},
    actualCredits: () => 40,
    ...over,
  };
}

test('运行报告渲染：关键口径与拆分前一致（标题/计数/硬门/品来源/章节）', () => {
  const md = buildRunReportLines(baseCtx()).join('\n');
  assert.match(md, /^# 蓝海候选（2026-12-18 · 美国站）/);
  assert.match(md, /方向词 2 个 → 类目候选 2 个 → 验 1 个 → 进入排序 1 个 → 合格候选 0 个（算过账 0 个）/);
  assert.match(md, /\*\*品来源：隐赚指数（美国站）。\*\*/);
  assert.match(md, /本轮专利核查通过，不代表不存在任何专利风险/);
  assert.match(md, /## 过闸的类目/);
  assert.match(md, /\| Bar Coasters \|/);
  assert.match(md, /## 候选品/);
  assert.match(md, /## FTO triage 底稿（自动生成，不是法律意见）/);
  assert.match(md, /这一轮没有合格候选，未生成 FTO triage。/);
  assert.match(md, /调用 12 次，积分约 40（记账口径；内部估算 34）/);
  assert.match(md, /类目池.*只验了 1 个.*没验的 1 个不进本轮判断/, '初始报告要写明没验的类目池');
  assert.match(md, /广告（入口软标签）.*只打标签、不淘汰/, '入口广告占比超线是软标签，不是硬淘汰');
});

test('报告开头写本轮生效门槛：影像覆盖到 35% 时不能仍写默认 30%', () => {
  const ctx = baseCtx({FEE_SHARE_MAX: 35, POLICY: {...baseCtx().POLICY, feeShareMax: 35}});
  const md = buildRunReportLines(ctx).join('\n');
  assert.match(md, /履约费 ≤ 35%/);
  assert.doesNotMatch(md, /履约费 ≤ 30%/);
});

test('外观专利章节：实际查过 checked>0 但没最终候选时，不能写“这一轮没查”', () => {
  const text = patentImageLines({picks: [], dropped: [], checked: 1, limit: 100}).join('\n');
  assert.match(text, /本轮已查 1 个候选的外观图搜/);
  assert.doesNotMatch(text, /这一轮没有候选，外观专利没查/);
  assert.match(text, /A\/B\/C 是已核实的外观风险结论.*只有视觉复核没做完才记证据缺口.*继续/);
});

test('两份 Markdown 候选表都逐品显示 A/B/C/D 等级与具体缺口，不能只给总数', () => {
  const pick = {
    asin: 'B0GRADE01',
    title: 'Graded Pick',
    market: 'M',
    price: 25,
    sales: 100,
    reviews: 10,
    star: 4.2,
    ageMonths: 6,
    brand: 'X',
    trendYoy: 1,
    costPct: 30,
    adSharePct: 10,
    adKeyword: 'graded pick',
    adBill: {level: 'unknown'},
    account: {level: 'unknown', grossMarginPct: null},
    ipManual: {cleared: false},
    patentHits: 0,
    patentImage: {level: 'low'},
    seasonRatio: 1,
    grade: {
      letter: 'C',
      label: 'C级（估算）',
      gapCount: 2,
      gaps: [
        {code: 'COST_INCOMPLETE', text: '成本算不全'},
        {code: 'AD_UNKNOWN', text: '完整广告账缺失'},
      ],
    },
  };
  const ctx = baseCtx({picks: [pick]});
  const initial = candidateSectionLines(ctx).join('\n');
  assert.match(initial, /\| # \| 等级 \| 已核实结论 \/ 证据缺口 \| 最弱项/);
  assert.match(initial, /C 级.*成本算不全；完整广告账缺失.*B0GRADE01/);
  const rewritten = pickSectionLines({
    picks: [pick],
    CUR: '$',
    imageGate: 100,
    referenceRanking: {attempted: false},
    funnelView: ctx.FUNNEL_C,
    policy: {},
  }).join('\n');
  assert.match(rewritten, /\| # \| 等级 \| 已核实结论 \/ 证据缺口 \| 最弱项/);
  assert.match(rewritten, /C 级.*成本算不全；完整广告账缺失.*B0GRADE01/);
});

test('报告不再写旧流程：英德广告缺口按等级继续，成本缺项和没报价分开', () => {
  const gb = adBillReportLines({site: 'GB', siteLabel: '英国站', limit: 100, picks: []}).join('\n');
  assert.match(gb, /广告缺口写进候选 A\/B\/C\/D 等级继续/);
  assert.doesNotMatch(gb, /候选整体是 pending/);
  const accountText = accountLines({picks: [], dropped: [], accounted: 0, limit: 100}).join('\n');
  assert.match(accountText, /成本缺项或毛利算不出写进等级缺口继续/);
  assert.doesNotMatch(accountText, /成本缺项、1688 没报价的直接不进候选/);
});

test('接续轮报告头明示来源：发现/类目沿用上一轮，不冒充本轮重新扫描', () => {
  const ctx = baseCtx({
    resumedFrom: {runDir: '/old/run', generatedAt: '2026-12-21T08:47:53.000Z', runId: 'run_old'},
  });
  const md = buildRunReportLines(ctx).join('\n');
  assert.match(md, /接续上一轮/);
  assert.match(md, /run_old/);
  assert.match(md, /不是这一轮重新扫的/);
});

test('运行报告：画像策略有软门槛时硬门口径跟着改，不能自相矛盾；经济预检淘汰计数写进报告', () => {
  const ctx = baseCtx();
  ctx.POLICY = {
    ...ctx.POLICY,
    dropCertRequired: false,
    entryGateModes: {
      ageMaxMonths: 'soft',
      maxVariationCount: 'hard',
      priceBand: 'soft',
      salesBand: 'soft',
      certification: 'soft',
    },
  };
  ctx.ENTRY_POLICY = {
    source: 'agent',
    model: 'stub',
    summary: '按画像放宽',
    gates: [],
    adjustments: [],
    rejected: [],
  };
  ctx.DROP_LOG = [{asin: 'B0X', gate: '经济预检', tags: ['经济预检不过']}];
  const md = buildRunReportLines(ctx).join('\n');
  assert.match(md, /## 门槛（画像策略：硬门槛不达线淘汰，软门槛只打标签\+排序靠后，不淘汰）/);
  assert.match(md, /品级软门槛（只打标签\+排序靠后，不淘汰）：月销 100–3000、售价 \$15–\$50、上架 ≤ 24 个月/);
  assert.match(md, /品级硬门：评论 ≤ 300、评分 ≥ 4、排除已知大牌/);
  assert.match(md, /认证 \/ 类目审核（软门槛，只打标签不淘汰）/);
  assert.match(md, /本轮入口因此淘汰 1 个/);
  assert.doesNotMatch(md, /## 硬门（不达线就淘汰，不进候选）/);
  const cand = candidateSectionLines(ctx).join('\n');
  assert.match(cand, /软门槛命中只打标签和排序靠后提醒，不淘汰/);
  assert.doesNotMatch(cand, /提醒不会让未达线的品留在这里/);
  // 全硬策略保持旧文案
  const hardCtx = baseCtx();
  const hardMd = buildRunReportLines(hardCtx).join('\n');
  assert.match(hardMd, /## 硬门（不达线就淘汰，不进候选）/);
  assert.match(candidateSectionLines(hardCtx).join('\n'), /提醒不会让未达线的品留在这里/);
});

test('运行报告：上架月数被显式设为不限（软门槛 + P_AGE_MAX_MONTHS=null）时写「上架不限」，不能出现「上架 ≤ null 个月」', () => {
  const ctx = baseCtx();
  ctx.P_AGE_MAX_MONTHS = null;
  ctx.POLICY = {...ctx.POLICY, entryGateModes: {ageMaxMonths: 'soft'}};
  const md = buildRunReportLines(ctx).join('\n');
  assert.match(md, /品级软门槛（只打标签\+排序靠后，不淘汰）：上架不限（越老排序越靠后）/);
  assert.doesNotMatch(md, /上架 ≤ null/);
  assert.doesNotMatch(md, /上架 ≤ 24 个月/);
});

test('运行报告渲染：候选节/详情节各司其职，FTO 有内容时写出文件与缺口', () => {
  const ctx = baseCtx({
    ipManual: {cleared: 1, pending: 1, dir: 'out/ip-manual'},
    ftoTriages: [
      {
        asin: 'B0X1',
        result: 'YELLOW',
        reason: '有缺口',
        file: 'fto-triage/B0X1.md',
        jsonFile: 'fto-triage/B0X1.json',
        gapCount: 2,
        gaps: ['缺口A', '缺口B'],
      },
    ],
  });
  const cand = candidateSectionLines(ctx).join('\n');
  const detail = reportDetailLines(ctx).join('\n');
  assert.match(cand, /## 候选品/);
  assert.match(detail, /## 被拦掉的类目/);
  assert.match(buildRunReportLines(ctx).join('\n'), /商标 \/ 版权：签收 1 个、待核 1 个/);
  const fto = ftoTriageLines(ctx.ftoTriages).join('\n');
  assert.match(fto, /\*\*B0X1\*\*：YELLOW — 有缺口/);
  assert.match(fto, /缺口 2 项：缺口A；缺口B/);
  const md = buildRunReportLines(ctx).join('\n');
  assert.match(md, /## FTO triage 底稿/);
  assert.match(md, /\*\*B0X1\*\*：YELLOW/);
});

test('generateRunFtoTriages：写 fto-triage 文件并回填 picks/candidateData；失败记 error 不炸主流程', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bo-fto-run-'));
  try {
    const logs = [];
    const pick = {
      asin: 'B0GEN0001',
      title: 'Coaster',
      brand: 'BRAND',
      market: 'Bar Coasters',
      price: 20,
      patentStatus: 'cleared',
      patentRelevanceReview: {applied: true, judged: 0, same: 0, related: 0, unrelated: 0, rows: []},
    };
    const cd = {asin: 'B0GEN0001'};
    const picked = generateRunFtoTriages({
      picks: [pick],
      candidateData: [cd],
      outDir: dir,
      log: (m) => logs.push(m),
      now: () => '2026-12-18T00:00:00.000Z',
    });
    assert.equal(picked.length, 1);
    assert.equal(picked[0].asin, 'B0GEN0001');
    assert.equal(pick.ftoTriage.result, picked[0].result);
    assert.deepEqual(cd.ftoTriage, pick.ftoTriage);
    assert.ok(existsSync(join(dir, 'fto-triage', 'B0GEN0001.md')));
    assert.match(logs[0], /FTO triage B0GEN0001：/);
    assert.match(logs[0], /fto-triage\/B0GEN0001\.md/);

    const broken = generateRunFtoTriages({picks: [{}], candidateData: [], outDir: dir, log: (m) => logs.push(m)});
    assert.equal(broken.length, 1);
    assert.equal(broken[0].result, null);
    assert.ok(broken[0].error);
    assert.match(logs.at(-1), /没生成/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('run-output：emitHtmlReport 生成 report.html，失败只记日志不抛', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bo-html-'));
  const badDir = mkdtempSync(join(tmpdir(), 'bo-html-bad-'));
  try {
    writeFileSync(
      join(dir, 'blueocean.json'),
      JSON.stringify({generatedAt: '2026-12-18', directions: ['x'], picks: []}),
    );
    const logs = [];
    emitHtmlReport({outDir: dir, log: (m) => logs.push(m)});
    assert.ok(existsSync(join(dir, 'report.html')));
    assert.match(logs[0], /网页版报告：.*report\.html/);
    emitHtmlReport({outDir: badDir, log: (m) => logs.push(m)});
    assert.match(logs.at(-1), /⚠️ 网页版报告没生成：/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
    rmSync(badDir, {recursive: true, force: true});
  }
});

test('run-output：完成回执/往轮台账/摘要日志格式不变，写失败按约定处理', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bo-out-'));
  try {
    const key = 'a'.repeat(64);
    const ledger = join(dir, 'attempts.jsonl');
    recordCompletedAttempt(ledger, {
      experimentKey: key,
      generatedAt: '2026-12-18T00:00:00.000Z',
      runId: 'r1',
      site: 'US',
      directions: 2,
      qualified: 1,
      newEvidence: null,
    });
    const rec = JSON.parse(readFileSync(ledger, 'utf8').trim());
    assert.deepEqual(rec, {
      schema: 2,
      state: 'completed',
      keys: [key],
      at: '2026-12-18T00:00:00.000Z',
      runId: 'r1',
      site: 'US',
      directions: 2,
      qualified: 1,
      progressed: true,
      newEvidence: null,
    });
    const origErr = console.error;
    const errs = [];
    console.error = (m) => errs.push(m);
    try {
      assert.throws(() =>
        recordCompletedAttempt(dir, {
          experimentKey: key,
          generatedAt: '2026-12-18T00:00:00.000Z',
          runId: null,
          site: 'US',
          directions: 0,
          qualified: 0,
          newEvidence: '',
        }),
      );
    } finally {
      console.error = origErr;
    }
    assert.match(errs[0], /无进展试验台账写入失败/);

    const seen = join(dir, 'seen.jsonl');
    appendSeenLedger({
      ledgerPath: seen,
      picks: [{asin: 'B0A', market: 'M', price: 20, sales: 150, reviews: 50}],
      day: '2026-12-18',
      mode: '精铺',
    });
    const seenRec = JSON.parse(readFileSync(seen, 'utf8').trim());
    assert.equal(seenRec.asin, 'B0A');
    assert.equal(seenRec.mode, '精铺');
    appendSeenLedger({ledgerPath: dir, picks: [{asin: 'B0B'}], day: '2026-12-18', mode: null});
    const logs = [];
    logRunSummary({outDir: dir, calls: 12, creditUsed: 34, credits: 40, log: (m) => logs.push(m)});
    assert.equal(logs[0], '');
    assert.match(logs[1], /产物：.*blueocean\.md/);
    assert.equal(logs[2], '调用 12 次，实际积分约 40（内部估算 34）');
    // 程序主文件真的接上了这些模块（不是只建了文件）
    const main = readBlueoceanSourceSync();
    assert.match(main, /buildRunReportLines\(/);
    assert.match(main, /generateRunFtoTriages\(/);
    assert.match(main, /emitHtmlReport\(/);
    assert.match(main, /recordCompletedAttempt\(/);
    assert.match(main, /appendSeenLedger\(/);
    assert.match(main, /logRunSummary\(/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
