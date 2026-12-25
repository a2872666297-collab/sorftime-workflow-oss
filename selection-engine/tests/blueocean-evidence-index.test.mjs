// tests/blueocean-evidence-index.test.mjs — 阶段 4：证据索引与跨轮变化对比（离线）
import test from 'node:test';
import {readBlueoceanSource} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {buildEvidenceIndex, compareEvidenceIndexes} from '../programs/blueocean/evidence-index.mjs';

const candidate = () => ({
  asin: 'B0TEST',
  title: 'Leather journal',
  market: 'Journals',
  direction: 'leather journal',
  price: 30,
  sales: 300,
  reviews: 80,
  star: 4.4,
  decisionStatus: 'passed',
  flowStatus: 'completed',
  reasonCodes: [],
  queueStatus: 'passed',
  referenceRank: 1,
  rankingReason: '数据完整',
  exploration: null,
  originalRank: 2,
  softWarnings: [],
  account: {
    sourceFound: true,
    complete: true,
    quote: {id: '1688-1', url: 'https://example.invalid/1688-1', cny: 42, moq: 20, stock: 80, stockSentinel: false},
    goods: {usd: 5.83},
    returns: {usd: 0.64},
    referral: {usd: 4.5},
    totalCost: 21,
    grossProfit: 9,
    grossMarginPct: 30,
    breakEvenAcosPct: 30,
    netAfterAd: 4,
    adCostPerOrder: 5,
    missingCodes: [],
  },
  patentStatus: 'cleared',
  patentHits: 0,
  demand: {status: 'partial', summary: '核心词：leather journal', searchTrend: {changePct: 20, latestValue: 1200}},
  adBill: {level: 'ok', reasons: [], tacosPct: 12, blendedCostPerAdOrder: 5},
});

test('证据索引能按 ASIN 回溯来源、账、货源、同款、专利、排序', () => {
  const idx = buildEvidenceIndex({
    runId: 'run-1',
    generatedAt: '2026-12-17T00:00:00.000Z',
    candidates: [candidate()],
  });
  assert.equal(idx.runId, 'run-1');
  const e = idx.entries[0];
  assert.equal(e.asin, 'B0TEST');
  assert.equal(e.source.direction, 'leather journal');
  assert.equal(e.source.originalRank, 2);
  assert.equal(e.decision.status, 'passed');
  assert.equal(e.supply.quote.cny, 42);
  assert.equal(e.supply.quote.url, 'https://example.invalid/1688-1');
  assert.equal(e.cost.netAfterAd, 4);
  assert.equal(e.patent.status, 'cleared');
  assert.equal(e.ranking.referenceRank, 1);
  assert.match(e.refs.candidateSnapshot, /blueocean\.json/);
  assert.match(e.refs.callLedger, /call-ledger/);
});

test('证据索引投影月销来源（多子体代表子体），但不把整份来源明细塞进索引', () => {
  const plain = candidate();
  plain.salesFrom = 'listing_row';
  plain.salesChild = null;
  const c = candidate();
  c.sales = 400;
  c.salesFrom = 'variation_sales_trend';
  c.salesChild = {
    asin: 'B0CHILD02',
    property: 'Color:Blue',
    monthlySales: 400,
    caliberLabel: '近 1 个完整月均值',
    zeroDemand: false,
    parentCheck: 'detail_parent_asin',
    checked: [{asin: 'B0CHILD01', ok: true, monthlySales: 120}],
    trend: {asin: 'B0CHILD02', points: [{period: '2026-11', sales: 400}]},
    childrenTotal: 2,
  };
  const idx = buildEvidenceIndex({runId: 'run-src', candidates: [plain, c]});
  assert.equal(idx.entries[0].marketData.salesFrom, 'listing_row');
  assert.equal(idx.entries[0].marketData.salesChild, null);
  const md = idx.entries[1].marketData;
  assert.equal(md.sales, 400);
  assert.equal(md.salesFrom, 'variation_sales_trend');
  assert.equal(md.salesChild.asin, 'B0CHILD02');
  assert.equal(md.salesChild.monthlySales, 400);
  assert.equal(md.salesChild.caliberLabel, '近 1 个完整月均值');
  assert.equal(md.salesChild.parentCheck, 'detail_parent_asin');
  assert.equal('checked' in md.salesChild, false, '不投影各子体校验明细');
  assert.equal('trend' in md.salesChild, false, '不投影月点序列');
});

test('跨轮对比能识别需求、价格、成本、货源和利润变化', () => {
  const a = buildEvidenceIndex({runId: 'a', candidates: [candidate()]});
  const next = candidate();
  next.price = 27;
  next.account.quote.cny = 48;
  next.account.quote.stock = 20;
  next.account.grossMarginPct = 18;
  next.account.netAfterAd = -1;
  next.account.adCostPerOrder = 8;
  next.demand = {
    status: 'partial',
    summary: '核心词：leather journal',
    searchTrend: {changePct: -10, latestValue: 800},
  };
  next.patentStatus = 'manual';
  const b = buildEvidenceIndex({runId: 'b', candidates: [next]});
  const r = compareEvidenceIndexes(a, b);
  const fields = r.rows[0].changes.map((x) => x.field);
  for (const f of [
    'price',
    'quoteCny',
    'stock',
    'grossMarginPct',
    'netAfterAd',
    'adCostPerOrder',
    'searchLatest',
    'patentStatus',
  ]) {
    assert.ok(fields.includes(f), `缺少变化字段 ${f}`);
  }
  assert.equal(r.rows[0].changes.find((x) => x.field === 'searchLatest').before, 1200);
  assert.equal(r.rows[0].changes.find((x) => x.field === 'searchLatest').after, 800);
});

test('主流程把证据索引写到同轮目录，并给报告/结果留索引指针', async () => {
  const src = await readBlueoceanSource();
  assert.match(src, /buildEvidenceIndex/);
  assert.match(src, /evidence-index\.json/);
  assert.match(src, /evidenceIndex/);
});
