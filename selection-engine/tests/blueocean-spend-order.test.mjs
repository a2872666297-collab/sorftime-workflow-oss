// tests/blueocean-spend-order.test.mjs — 花钱顺序：先便宜账/广告账/预算复核，最后才烧专利的钱（离线）
import test from 'node:test';
import assert from 'node:assert/strict';
import {createVerifyCandidate, cheapGateBeforePatent} from '../programs/blueocean/verify-candidate.mjs';
import {grantEntryGate, hasEntryGate} from '../programs/blueocean/qualification.mjs';

const makeP = (o = {}) => ({
  asin: 'B0ORDER001',
  title: 'A plain good item',
  price: 30,
  sales: 150,
  ageMonths: 3,
  commercialStatus: 'pass',
  economicsStatus: 'passed',
  workflowStatus: 'ready',
  account: {
    level: 'ok',
    grossProfit: 9,
    grossMarginPct: 30,
    netAfterAd: 7,
    quote: {priceBasis: 'similar-listing', matchReason: 'B 级参考报价'},
  },
  adBill: {level: 'ok'},
  patentStatus: 'cleared',
  commercialBudget: {status: 'passed'},
  gradingGaps: [],
  ...o,
});

function makeVerify(rec) {
  return createVerifyCandidate({
    RESUME_PLAN: new Map(),
    beginSpan: () => ({}),
    endSpan: () => {},
    hasEntryGate,
    refreshBalanceIfSpent: async () => {},
    P_SALES_MIN: 100,
    P_SALES_MAX: 3000,
    P_AGE_MAX_MONTHS: 24,
    POLICY: {
      entryGateModes: {
        salesBand: 'hard',
        priceBand: 'hard',
        ageMaxMonths: 'hard',
        maxVariationCount: 'hard',
        certification: 'hard',
      },
    },
    accountScreen: async () => {
      rec.push('account');
      return {status: 'pass', stage: 'account-pre'};
    },
    adsScreen: async () => {
      rec.push('ads');
      return {status: 'pass'};
    },
    finalizeAccountAfterAds: () => {
      rec.push('finalize_account');
      return {status: 'pass'};
    },
    capitalSnapshotFor: () => ({}),
    budgetScreen: () => {
      rec.push('budget');
      return null;
    },
    keywordPatentScreen: async () => {
      rec.push('keyword_patent');
      return {status: 'pass'};
    },
    imagePatentScreen: async () => {
      rec.push('image_patent');
      return {status: 'pass'};
    },
    gradeCandidate: (p) => {
      rec.push('grade');
      p.grade = {label: 'D级', letter: 'D'};
      return p.grade;
    },
  });
}

test('花钱顺序：verifyCandidate 先算账/广告账/最终账/预算，后关键词专利、外观专利', async () => {
  const rec = [];
  const p = makeP();
  grantEntryGate(p);
  const r = await makeVerify(rec)(p, {});
  assert.equal(r.status, 'passed');
  assert.deepEqual(rec, ['account', 'ads', 'finalize_account', 'budget', 'keyword_patent', 'image_patent', 'grade']);
});

test('专利前便宜硬门复核：月销不足 / 上架超 24 月的品不进专利，不烧 450+150/件的钱', async () => {
  for (const bad of [{sales: 50}, {ageMonths: 89}, {ageMonths: null}]) {
    const rec = [];
    const p = makeP(bad);
    grantEntryGate(p);
    const r = await makeVerify(rec)(p, {});
    assert.equal(r.status, 'rejected', JSON.stringify(bad));
    assert.equal(r.reasonCodes?.[0], 'PRE_PATENT_CHEAP_GATE');
    assert.ok(!rec.includes('keyword_patent'), `不合格品不该查关键词专利：${JSON.stringify(bad)}`);
    assert.ok(!rec.includes('image_patent'), `不合格品不该查外观专利：${JSON.stringify(bad)}`);
  }
});

test('专利前复核只照原线：月销带是 soft 时不因月销 50 拦（软线仍只打标签）', () => {
  const rt = {
    P_SALES_MIN: 100,
    P_SALES_MAX: 3000,
    P_AGE_MAX_MONTHS: 24,
    POLICY: {entryGateModes: {salesBand: 'soft', ageMaxMonths: 'hard'}},
  };
  assert.equal(cheapGateBeforePatent({sales: 50, ageMonths: 3}, rt), null);
  rt.POLICY.entryGateModes.salesBand = 'hard';
  assert.match(cheapGateBeforePatent({sales: 50, ageMonths: 3}, rt) ?? '', /月销 50 < 100/);
  assert.equal(cheapGateBeforePatent({sales: 150, ageMonths: 3}, rt), null);
});
