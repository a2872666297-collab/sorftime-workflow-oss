// _blueocean-auto-patent-deep-helpers.mjs — 自动专利深审测试共用的离线环境与候选/运行时夹具（非测试文件）。
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

export const TMP = offlineEnv();

const {normalizeAutoPatentDeepMode, unresolvedUtilityTargets, patentDeepConclusionOf, buildPatentDeepReview} =
  await import('../programs/blueocean/auto-patent-deep.mjs');
const {renderPatentDeepReviewMarkdown, autoPatentDeepLines, writePatentDeepReviewFiles} =
  await import('../programs/blueocean/auto-patent-deep-render.mjs');
const {createVerifyCandidate} = await import('../programs/blueocean/verify-candidate.mjs');
const {gradeCandidate} = await import('../programs/blueocean/grade.mjs');
const {grantEntryGate, hasEntryGate, qualificationOf, assertQualifiedCandidate} =
  await import('../programs/blueocean/qualification.mjs');
const {findBlueoceanContradictions} = await import('../programs/blueocean/contradictions.mjs');
const {splitClaims, featureOverlap} = await import('../programs/blueocean/claims.mjs');
const {BLUEOCEAN_FLAGS} = await import('../programs/catalog.mjs');

const CLAIMS_TEXT =
  '1. A cat litter deodorizer comprising a housing and an activated carbon core arranged inside the housing, wherein the housing is sealed.\n\n2. The deodorizer of claim 1 further comprising a fan.\n\n3. A method of deodorizing air comprising contacting air with an activated carbon core within a sealed cartridge.';

function makeCand(over = {}) {
  const p = {
    asin: 'B0DEEP0001',
    title: 'Silicone Cat Mat Plain Gray',
    brand: 'PlainBrand',
    market: 'Cat Litter Mats',
    price: 35.99,
    sales: 200,
    ageMonths: 3,
    commercialStatus: 'pass',
    economicsStatus: 'passed',
    commercialBudget: {status: 'passed'},
    workflowStatus: 'ready',
    account: {
      level: 'ok',
      complete: true,
      priceUsd: 35.99,
      grossProfit: 13.23,
      grossMarginPct: 36.8,
      netAfterAd: 5.18,
      missing: [],
      missingCodes: [],
      failureCodes: [],
      reasons: [],
      quote: {grade: 'B', priceBasis: 'similar-listing', matchReason: 'B 级相似商品挂牌价参考'},
    },
    adBill: {level: 'ok'},
    adEstimate: null,
    productFacts: {
      attributes: [
        {name: 'Material', value: 'Silicone'},
        {name: 'Type', value: 'Flat litter trapping mat'},
      ],
      description: 'Flat silicone mat placed under a litter box to catch loose granules. No electronic parts.',
    },
    patentStatus: 'cleared_with_notes',
    patentKeywordLevel: 'low',
    patentHits: 29,
    patentWeakHits: 2,
    patentWeakPending: 0,
    patentStrongPending: 0,
    patentWeakSamples: [
      {no: 'US111A', title: 'Clumping deodorizer', status: 'blocking'},
      {no: 'US222B', title: 'Clumping deodorizer', status: 'blocking'},
    ],
    patentRisk: {
      hits: 29,
      verified: 4,
      failures: 0,
      lookedUp: [
        {no: 'US000X', status: 'expired', patentType: 'utility', aiVerdict: 'same', pdfUrl: 'https://pdf/US000X.pdf'},
        {
          no: 'US111A',
          status: 'blocking',
          patentType: 'utility',
          aiVerdict: 'related',
          pdfUrl: 'https://pdf/US111A.pdf',
        },
        {
          no: 'US222B',
          status: 'blocking',
          patentType: 'utility',
          aiVerdict: 'related',
          pdfUrl: 'https://pdf/US222B.pdf',
        },
      ],
    },
    patentImage: {level: 'low', hits: 0, blocking: 0, allBlocking: [], visionReview: []},
    patentDesignLevels: null,
    gradingGaps: [],
    ...over,
  };
  grantEntryGate(p);
  return p;
}

function makeRuntime(pOverrides = {}, {utilityItems, pdfOk = true, imageBehavior = 'pass'} = {}) {
  const calls = {guarded: [], pdf: [], model: [], evidence: [], seq: []};
  const runtime = {
    RESUME_PLAN: new Map(),
    beginSpan: () => ({}),
    endSpan: () => {},
    hasEntryGate,
    refreshBalanceIfSpent: async () => {},
    P_SALES_MIN: 100,
    P_SALES_MAX: 3000,
    P_AGE_MAX_MONTHS: 24,
    POLICY: {entryGateModes: {salesBand: 'hard', ageMaxMonths: 'hard'}},
    accountScreen: async () => {
      calls.seq.push('account');
      return {status: 'pass', stage: 'account'};
    },
    adsScreen: async () => {
      calls.seq.push('ads');
      return {status: 'pass', stage: 'ads'};
    },
    finalizeAccountAfterAds: () => ({status: 'pass'}),
    capitalSnapshotFor: () => ({}),
    budgetScreen: () => null,
    keywordPatentScreen: async (p) => {
      calls.seq.push('keyword_patent');
      if (pOverrides.onKeyword) pOverrides.onKeyword(p);
      return pOverrides.kwResult ?? {status: 'pass', stage: 'keyword'};
    },
    imagePatentScreen: async (p) => {
      calls.seq.push('image_patent');
      if (imageBehavior === 'bGrade') {
        p.patentImage = {
          level: 'high',
          hits: 100,
          blocking: 1,
          allBlocking: [{no: 'USD1S', photo: 'https://img/1.png'}],
          visionReview: [{no: 'USD1S', verdict: 'B', confidence: 0.85}],
        };
        p.patentDesignLevels = ['B'];
        p.patentImage.independentReview = false;
        p.patentStatus = 'graded';
        return {status: 'manual', stage: 'patent', reasonCodes: ['PATENT_IMAGE_RISK'], reason: '图搜在权，复核为 B'};
      }
      return {status: 'pass', stage: 'patent'};
    },
    gradeCandidate: (p) => {
      calls.seq.push('grade');
      return gradeCandidate(p);
    },
    guardedCall: async (tool, args) => {
      calls.guarded.push({tool, args});
      return {
        data: {
          publication_no: args.publication_no,
          pdf_url: `https://pdf/${args.publication_no}-detail.pdf`,
          legal_status: 2,
        },
      };
    },
    CREDIT_PER_TOOL: {patent_request: 150},
    recordEvidence: (row) => calls.evidence.push(row),
    stats: () => ({runId: 'offline-deep-test'}),
    evidenceDir: (asin) => join(TMP, 'patent-evidence', asin),
    claimsFromPdf: async ({no}) => {
      calls.pdf.push(no);
      if (!pdfOk) return {ok: false, reason: 'PDF 无文字层（测试桩）'};
      return {ok: true, text: CLAIMS_TEXT, textPath: join(TMP, `${no}.txt`), cached: false};
    },
    splitClaims,
    featureOverlap,
    runUtilityReview: async (input) => {
      calls.model.push(input);
      const items = typeof utilityItems === 'function' ? utilityItems(input) : (utilityItems ?? []);
      return {ok: true, model: 'fake-local-qwen', value: {items}};
    },
    log: () => {},
    ...pOverrides.runtimeExtra,
  };
  return {runtime, calls};
}

const modelVerdict = (id, verdict, confidence = 0.95, extra = {}) => ({
  id,
  verdict,
  confidence,
  reason: verdict === 'strong' ? '必要特征均具备' : verdict === 'weak' ? '部分特征对应' : '缺少必要特征',
  matchingFeatures: verdict === 'no_corresponding_features' ? [] : ['壳体结构'],
  missingFeatures: verdict === 'strong' ? [] : ['活性炭滤芯芯体'],
  source: 'auto',
  ...extra,
});

export {
  BLUEOCEAN_FLAGS,
  CLAIMS_TEXT,
  assertQualifiedCandidate,
  autoPatentDeepLines,
  buildPatentDeepReview,
  createVerifyCandidate,
  featureOverlap,
  findBlueoceanContradictions,
  gradeCandidate,
  grantEntryGate,
  hasEntryGate,
  makeCand,
  makeRuntime,
  modelVerdict,
  normalizeAutoPatentDeepMode,
  patentDeepConclusionOf,
  qualificationOf,
  renderPatentDeepReviewMarkdown,
  splitClaims,
  unresolvedUtilityTargets,
  writePatentDeepReviewFiles,
};
