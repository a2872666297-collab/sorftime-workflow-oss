// _blueocean-consistency-helpers.mjs — 蓝海报告一致性测试的共享样本与假运行目录（不是测试文件，node --test 不会跑它）。
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

offlineEnv();

const sample = (over = {}) => ({
  generatedAt: '2026-12-17T17:00:00.000Z',
  directions: ['drawer organizer', 'coaster'],
  inputs: {commercialBudgetCny: 100000},
  gates: {
    trendMin: 0,
    top3Max: 50,
    headroomMin: 10,
    adAuditPicks: 100,
    patentImageGate: 100,
    patentImageLookups: 5,
    patentLegalLookups: 3,
    patentCountries: ['US'],
    sameGoodsMaxReviews: 1000,
    sameGoodsMinFreshSelling: 3,
    productTrendMin: 0,
  },
  passedMarkets: [
    {
      name: 'Bar Coasters',
      monthlySales: 120000,
      top3ProductShare: 25.5,
      headroomPct: 18.2,
      trend: {yoy: 9.5},
      hits: 12,
      wordCount: 2,
    },
  ],
  blockedMarkets: [],
  profile: {
    site: 'US',
    budget: {firstOrderCny: 100000, adCny: 2000},
    capabilities: {},
    constraints: {},
    goals: {minMarginPct: 20},
  },
  policy: {outputMode: 'list', want: 5, minMarginPct: 20, dropCertRequired: true},
  profileAssumptions: [],
  picks: [
    {
      asin: 'B0EXAMPLE01',
      title: 'Coaster',
      brand: 'BRAND',
      market: 'Bar Coasters',
      price: 19.99,
      sales: 320,
      reviews: 50,
      star: 4.5,
      ageMonths: 6,
      trendYoy: 9.5,
      decisionStatus: 'passed',
      qualification: {qualified: true},
      patentHits: 30,
      patentStatus: 'cleared',
      account: {
        complete: true,
        goods: {usd: 5},
        duty: {usd: 1},
        freight: {usd: 1},
        totalCost: 20,
        grossProfit: 8,
        grossMarginPct: 40,
        breakEvenAcosPct: 40,
        adCostPerOrder: 2,
        netAfterAd: 6,
        quote: {cny: 30, moq: 1},
      },
      grade: {letter: 'C', label: 'C级（估算）', gapCount: 1, gaps: [{text: '采购报价是参考价'}]},
    },
  ],
  candidates: [
    {
      asin: 'B0EXAMPLE01',
      title: 'Coaster',
      brand: 'BRAND',
      price: 19.99,
      sales: 320,
      decisionStatus: 'passed',
      queueStatus: 'passed',
      qualification: {qualified: true},
    },
    {
      asin: 'B0EXAMPLE02',
      title: 'Other',
      decisionStatus: 'pending',
      queueStatus: 'manual',
      queueStage: 'weight',
      queueReason: '重量没取到',
    },
  ],
  funnel: {
    rows: 200,
    gatePassed: 8,
    deepChecked: 8,
    cheapDrops: 0,
    skipped: 0,
    keywordBlocked: 0,
    imageChecked: 0,
    imagePaused: 0,
    released: 1,
  },
  queue: {
    poolSize: 1,
    poolOverflow: 0,
    poolScanned: 1,
    batchSize: 5,
    creditBudget: 5000,
    stop: '候选池耗尽',
    batches: [{index: 1}],
    counts: {
      qualified: 1,
      cleared: 1,
      clearedWithNotes: 0,
      paused: 0,
      manual: 1,
      rejected: 0,
      unchecked: 0,
      decisions: {passed: 1, pending: 1, rejected: 0, undecided: 0},
      earlyPending: 0,
    },
  },
  account: {limit: 100, accounted: 1, dropped: [], stopped: null, minMarginPct: 20},
  patentImage: {limit: 100, checked: 0, dropped: [], stopped: null},
  adAudit: {limit: 100, audited: 0, dropped: [], stopped: null},
  drops: [],
  evidencePending: [],
  sellerSense: [],
  calls: 120,
  credits: 888,
  ...over,
});

function makeRun(result, {md = null, html = null, ev = null} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bo-writeback-'));
  writeFileSync(join(dir, 'blueocean.json'), JSON.stringify(result, null, 1));
  if (md != null) writeFileSync(join(dir, 'blueocean.md'), md);
  if (html != null) writeFileSync(join(dir, 'report.html'), html);
  if (ev != null) writeFileSync(join(dir, 'evidence-index.json'), JSON.stringify(ev));
  return dir;
}

export {sample, makeRun};
