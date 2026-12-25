// _blueocean-ip-depth-helpers.mjs — blueocean-ip-depth 测试共用夹具
import {createKeywordPatentScreen} from '../programs/blueocean/run-keyword-patent.mjs';
import {splitClaims} from '../programs/blueocean/claims.mjs';
import {hitsFromResponse} from '../compliance/ip-check.mjs';
import {
  keywordPatentNoRelevantReason,
  buildPatentRelevanceInput,
  patentRelevanceMap,
  summarizePatentRelevance,
} from '../programs/blueocean/screening.mjs';

export const hit = (n, extra = {}) => ({
  publication_no: 'US' + String(100000 + n) + 'A1',
  title: 'Car seat organizer with pockets ' + n,
  applicant: n < 4 ? 'ACME SEAT CO LLC' : 'OTHER CORP ' + n,
  publication_date: '2024-01-1' + (n % 9),
  ...extra,
});

export function makeDepthScreen({
  depth,
  guardedCall,
  legalOverride,
  claimsFromPdf,
  runUtilityReview,
  splitClaims: split = splitClaims,
  featureOverlap = () => ({overlap: 0}),
}) {
  const calls = [];
  const seenAiInputs = [];
  const ctx = {
    SITE: 'US',
    PATENT_CHECK: true,
    PATENT_DENSE_MAX: 50,
    PATENT_LEGAL_LOOKUPS: Number.POSITIVE_INFINITY,
    IP_DEPTH: depth,
    FUNNEL: {patentKeywordChecked: 0, keywordBlocked: 0},
    UTILITY_REVIEW: null,
    log: () => {},
    guardedCall: async (tool, args) => {
      calls.push({tool, args});
      return guardedCall(tool, args);
    },
    recordEvidence: () => {},
    CREDIT_PER_TOOL: {patent_search_from_keyword: 60, patent_request: 150},
    stats: () => ({runId: 'test-run'}),
    hitsFromResponse,
    headWords: () => ['car seat', 'organizer'],
    runLocalTask: async (name, input) => {
      seenAiInputs.push(input);
      return {
        ok: true,
        model: 'stub',
        value: {items: input.hits.map((h) => ({id: h.id, verdict: 'unrelated', reason: '测试'}))},
      };
    },
    buildPatentRelevanceInput,
    patentRelevanceMap,
    summarizePatentRelevance,
    patentLegalVerdict: legalOverride
      ? async () => legalOverride
      : async (raw) => {
          const parsed = hitsFromResponse(raw, {tool: 'patent_search_from_keyword'});
          return {
            riskLevel: 'low',
            blocked: false,
            hits: parsed.hits.length,
            relevantHits: 0,
            verified: 0,
            failures: 0,
            strongPending: 0,
            weakHits: 0,
            weakPending: 0,
            strongBlockingDesign: 0,
            strongBlockingUtility: 0,
            lookedUp: [],
            reason: 'ok',
          };
        },
    claimsFromPdf: claimsFromPdf ?? (async () => ({ok: false, reason: 'n/a'})),
    evidenceDir: () => 'out/test',
    splitClaims: split,
    featureOverlap,
    workflowStatusOf: () => 'pending',
    keywordPatentNoRelevantReason,
    patentCountriesFor: () => ['US'],
    isBudgetStopError: () => false,
    canSpend: () => ({ok: true}),
    ...(runUtilityReview ? {runUtilityReview} : {}),
  };
  const {keywordPatentScreen} = createKeywordPatentScreen(ctx);
  return {keywordPatentScreen, calls, seenAiInputs};
}
