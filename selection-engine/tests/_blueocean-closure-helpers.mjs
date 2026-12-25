// _blueocean-closure-helpers.mjs — blueocean-closure 系列离线测试共用夹具（候选、运行时、临时目录）
process.env.SORFTIME_TRACE_PERSIST = '0';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

export const isoDir = offlineEnv();

const {grantEntryGate} = await import('../programs/blueocean/qualification.mjs');
const {gradeCandidate} = await import('../programs/blueocean/grade.mjs');

export const mkTmp = () => mkdtempSync(join(isoDir, 'closure-test-'));

/** 造一个证据完整、过现行硬门、可合法通过 qualificationOf 的候选（不 mock 任何函数） */
export function makeGoodPick(asin, over = {}) {
  const p = {
    asin,
    title: 'Sample Organizer Product',
    price: 29.99,
    sales: 220,
    reviews: 40,
    star: 4.5,
    ageMonths: 5,
    onlineDate: '2026-07-01',
    weightKg: 0.6,
    dimsCm: [22, 20, 6],
    commercialStatus: 'pass',
    economicsStatus: 'passed',
    patentStatus: 'cleared',
    workflowStatus: 'ready',
    account: {
      level: 'ok',
      quote: {grade: 'A', cny: 20},
      missingCodes: [],
      failureCodes: [],
      grossMarginPct: 35,
      netAfterAd: 4,
    },
    adBill: {level: 'ok'},
    commercialBudget: {status: 'passed'},
    gradingGaps: [],
    ...over,
  };
  grantEntryGate(p);
  p.grade = gradeCandidate(p);
  return p;
}

export const hardRuntime = () => ({
  SITE: 'US',
  POLICY: {entryGateModes: {ageMaxMonths: 'hard', priceBand: 'hard', salesBand: 'hard'}},
  PROFILE: {constraints: {maxWeightKg: 2}},
  P_AGE_MAX_MONTHS: 24,
  P_PRICE_MIN: 25,
  P_PRICE_MAX: 60,
  P_SALES_MIN: 100,
  P_SALES_MAX: null,
  NEW_FACE_GATE: false,
  NEW_FACE_MONTHS: 12,
  WANT: 5,
});
