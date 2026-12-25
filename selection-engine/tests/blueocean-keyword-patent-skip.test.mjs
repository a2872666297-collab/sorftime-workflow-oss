// blueocean-keyword-patent-skip.test.mjs — 同品命中超过可核件数时不花 450 核状态（2026-12-19，离线，0 积分）
import test from 'node:test';
import assert from 'node:assert/strict';
import {createKeywordPatentScreen} from '../programs/blueocean/run-keyword-patent.mjs';
import {gradeCandidate} from '../programs/blueocean/grade.mjs';
import {
  DEFAULT_PATENT_LEGAL_LOOKUPS,
  parsePatentLegalLookups,
  patentLookupLimitLabel,
} from '../programs/blueocean/patent-lookup-limit.mjs';
import {hitsFromResponse} from '../compliance/ip-check.mjs';
import {
  keywordPatentNoRelevantReason,
  buildPatentRelevanceInput,
  patentRelevanceMap,
  summarizePatentRelevance,
} from '../programs/blueocean/screening.mjs';

function makeScreen({
  hits,
  sameCount,
  relatedCount = 0,
  legalCalls,
  aiFails = false,
  legalOverride = null,
  claimsOk = false,
  overlap = 0,
  utilityReview = null,
  utilityAutoRun = null,
}) {
  const calls = [];
  const ctx = {
    SITE: 'US',
    PATENT_CHECK: true,
    PATENT_DENSE_MAX: 50,
    PATENT_LEGAL_LOOKUPS: 3,
    FUNNEL: {patentKeywordChecked: 0, keywordBlocked: 0},
    UTILITY_REVIEW: utilityReview,
    log: () => {},
    guardedCall: async (tool) => {
      calls.push(tool);
      if (tool === 'patent_search_from_keyword') return {data: hits};
      throw new Error('不该再调 ' + tool);
    },
    recordEvidence: () => {},
    CREDIT_PER_TOOL: {patent_search_from_keyword: 60, patent_request: 150},
    stats: () => ({runId: 'test-run'}),
    hitsFromResponse,
    runLocalTask: async (name, input) =>
      aiFails
        ? {ok: false, errors: ['离线模式：没有调用本地模型']}
        : {
            ok: true,
            model: 'stub',
            value: {
              items: input.hits.map((h, i) => ({
                id: h.id,
                verdict: i < sameCount ? 'same' : i < sameCount + relatedCount ? 'related' : 'unrelated',
                reason: '测试',
              })),
            },
          },
    ...(utilityAutoRun ? {runUtilityReview: (input) => utilityAutoRun(input)} : {}),
    buildPatentRelevanceInput,
    patentRelevanceMap,
    summarizePatentRelevance,
    patentLegalVerdict: async (...args) => {
      legalCalls.push(args);
      if (legalOverride) return legalOverride;
      return {
        riskLevel: 'low',
        blocked: false,
        strongPending: aiFails ? 0 : Math.max(0, sameCount - 3),
        weakHits: relatedCount,
        weakPending: relatedCount,
        strongBlockingDesign: 0,
        strongBlockingUtility: 0,
        lookedUp: [],
        hits: 3,
        verified: 3,
        failures: 0,
        reason: 'ok',
      };
    },
    claimsFromPdf: async () =>
      claimsOk ? {ok: true, text: 'A bin comprising a lid and a body'} : {ok: false, reason: 'n/a'},
    evidenceDir: () => 'out/test',
    splitClaims: () => (claimsOk ? ['A bin comprising a lid and a body'] : []),
    featureOverlap: () => ({overlap}),
    workflowStatusOf: () => 'pending',
    keywordPatentNoRelevantReason,
    patentCountriesFor: () => ['US'],
    isBudgetStopError: () => false,
    canSpend: () => ({ok: true}),
  };
  const {keywordPatentScreen} = createKeywordPatentScreen(ctx);
  return {keywordPatentScreen, calls, ctx};
}

const hit = (n) => ({
  publication_no: 'US' + String(1000 + n) + 'A1',
  title: 'Car seat organizer with pockets ' + n,
  publication_date: '2024-01-0' + ((n % 9) + 1),
});

test('法律状态核验默认不再限 3 件：不传或 all 都是全部相关命中，0 仍可只初筛', () => {
  assert.equal(parsePatentLegalLookups(null), Number.POSITIVE_INFINITY);
  assert.equal(parsePatentLegalLookups(null), DEFAULT_PATENT_LEGAL_LOOKUPS);
  assert.equal(parsePatentLegalLookups('all'), Number.POSITIVE_INFINITY);
  assert.equal(parsePatentLegalLookups('9'), 9);
  assert.equal(parsePatentLegalLookups('0'), 0);
  assert.equal(parsePatentLegalLookups('not-a-number'), Number.POSITIVE_INFINITY);
  assert.equal(patentLookupLimitLabel(Number.POSITIVE_INFINITY), '全部相关命中');
  assert.equal(patentLookupLimitLabel('all'), '全部相关命中');
  assert.equal(patentLookupLimitLabel(3), '3 件');
});

test('AI 判同品 6 条 > 最多核 3 件：仍先核本轮允许的件数，剩余记缺口继续，不再一件都不核', async () => {
  const hits = [1, 2, 3, 4, 5, 6, 7, 8].map(hit);
  const legalCalls = [];
  const {keywordPatentScreen, calls, ctx} = makeScreen({hits, sameCount: 6, relatedCount: 2, legalCalls});
  const p = {
    asin: 'B0SKIP0001',
    title: 'Car Seat Organizer',
    patentKeyword: 'car seat organizer',
    patentCountries: ['US'],
  };
  const res = await keywordPatentScreen(p, {});
  assert.equal(res.status, 'pass', '到自定上限不停关，交给等级统一记一条缺口');
  assert.equal(res.stage, 'keyword');
  assert.equal(p.patentStatus, 'graded');
  assert.equal(legalCalls.length, 1, '同品再多也先核本轮允许的最相关件数');
  assert.equal(calls.filter((c) => c === 'patent_search_from_keyword').length, 1);
  assert.equal(ctx.FUNNEL.patentKeywordChecked, 1);
  assert.equal(p.patentStrongPending, 3, '只算没轮到的件数，已核的 3 件不虚报未核');
  assert.equal(p.patentWeakHits, 2, 'AI 判的相关命中要保留，不能清零');
  assert.equal(p.patentRisk.failures, 0);
  assert.equal(p.patentRisk.verified, 3);
  assert.equal(p.patentRelevanceReview.legalLookupsSkipped, undefined, '不再因为数量多而跳过全部状态核实');
  const gaps = gradeCandidate(p).gaps.filter((g) => g.stage === 'keyword');
  assert.equal(gaps.length, 1, '“没轮到核”只记一条缺口，不再另外加一条通用缺口重复扣级');
  assert.equal(gaps[0].code, 'PATENT_WEAK');
  assert.match(gaps[0].text, /8 条相关命中只核了 3 件/);
  assert.match(gaps[0].text, /5 件是自定核验上限没轮到/);
  assert.equal(gaps[0].coverageLimited, true);
});

test('同品命中不超过可核件数（3 条 = 3 件）时照常逐件核状态，不误跳过', async () => {
  const hits = [1, 2, 3].map(hit);
  const legalCalls = [];
  const {keywordPatentScreen, calls} = makeScreen({hits, sameCount: 3, legalCalls});
  const p = {
    asin: 'B0KEEP0001',
    title: 'Car Seat Organizer',
    patentKeyword: 'car seat organizer',
    patentCountries: ['US'],
  };
  const res = await keywordPatentScreen(p, {});
  assert.equal(res.status, 'pass');
  assert.equal(legalCalls.length, 1, '<= 可核件数时仍交给 patentLegalVerdict 核状态');
  assert.equal(p.patentRelevanceReview?.legalLookupsSkipped, undefined);
  assert.equal(calls.filter((c) => c === 'patent_search_from_keyword').length, 1);
});

test('未跑 AI 相关性（退回词面口径）时不按同品数跳过——维持原来的逐件核口径', async () => {
  const hits = [1, 2, 3, 4, 5, 6].map(hit);
  const legalCalls = [];
  const {keywordPatentScreen} = makeScreen({hits, sameCount: 6, legalCalls, aiFails: true});
  const p = {
    asin: 'B0FALL0001',
    title: 'Car Seat Organizer',
    patentKeyword: 'car seat organizer',
    patentCountries: ['US'],
  };
  const res = await keywordPatentScreen(p, {});
  assert.equal(res.status, 'pass');
  assert.equal(legalCalls.length, 1, 'AI 没跑成时走原口径（逐件核）');
  assert.equal(p.patentRelevanceReview?.applied, false);
  assert.equal(p.patentRelevanceReview?.legalLookupsSkipped, undefined);
});

test('强相关在权发明/实用新型：权利要求没抽出来时不当成已确认侵权，转成等级缺口继续', async () => {
  const hits = [1].map(hit);
  const legalCalls = [];
  const {keywordPatentScreen} = makeScreen({
    hits,
    sameCount: 1,
    legalCalls,
    legalOverride: {
      blocked: true,
      riskLevel: 'high',
      strongBlockingDesign: 0,
      strongBlockingUtility: 1,
      strongPending: 0,
      weakHits: 0,
      verified: 1,
      failures: 0,
      hits: 1,
      lookedUp: [
        {no: hit(1).publication_no, status: 'blocking', patentType: 'utility', pdfUrl: 'https://example.test/p.pdf'},
      ],
      reason: '强相关在权 1 件',
    },
  });
  const p = {
    asin: 'B0UTILBLOCK',
    title: 'Car Seat Organizer',
    patentKeyword: 'car seat organizer',
    patentCountries: ['US'],
  };
  const res = await keywordPatentScreen(p, {});
  assert.equal(res.status, 'manual');
  assert.deepEqual(res.reasonCodes, ['PATENT_UTILITY_REVIEW_REQUIRED']);
  assert.equal(p.patentStatus, 'graded');
  assert.equal(p.patentConfirmedBlocking, false);
  assert.match(res.reason, /权利要求没抽出来/);
  assert.match(res.reason, /记证据缺口继续/);
  assert.doesNotMatch(res.reason, /待人工/);
});

test('强相关在权发明/实用新型：权利要求已看完、词面没重合但缺独立复核，不再自动淘汰', async () => {
  const {keywordPatentScreen} = makeScreen({
    hits: [1].map(hit),
    sameCount: 1,
    legalCalls: [],
    claimsOk: true,
    overlap: 0,
    legalOverride: {
      blocked: true,
      riskLevel: 'high',
      strongBlockingDesign: 0,
      strongBlockingUtility: 1,
      strongPending: 0,
      weakHits: 0,
      verified: 1,
      failures: 0,
      hits: 1,
      lookedUp: [
        {no: hit(1).publication_no, status: 'blocking', patentType: 'utility', pdfUrl: 'https://example.test/p.pdf'},
      ],
      reason: '强相关在权 1 件',
    },
  });
  const p = {
    asin: 'B0UTILNOOVERLAP',
    title: '20 Gallon Large Storage Bins with Lids',
    patentKeyword: 'large storage bins',
    patentCountries: ['US'],
  };
  const res = await keywordPatentScreen(p, {});
  assert.equal(res.status, 'manual');
  assert.deepEqual(res.reasonCodes, ['PATENT_UTILITY_REVIEW_REQUIRED']);
  assert.equal(p.patentStatus, 'graded');
  assert.equal(p.patentConfirmedBlocking, false);
  assert.equal(p.patentUtilityPending, false);
  assert.match(res.reason, /抽看权利要求 1\/1 件/);
  assert.match(res.reason, /没有词面重合/);
  assert.match(res.reason, /缺自动复核/);
  assert.doesNotMatch(res.reason, /自动淘汰/);
});

test('强相关在权发明自动第二遍：本地模型读权利要求+属性判无对应特征，自动 cleared、不再留缺口', async () => {
  const seen = [];
  const {keywordPatentScreen} = makeScreen({
    hits: [1].map(hit),
    sameCount: 1,
    legalCalls: [],
    claimsOk: true,
    overlap: 0,
    utilityAutoRun: async (input) => {
      seen.push(input);
      return {
        ok: true,
        model: 'gemma-test',
        value: {
          items: input.patents.map((x) => ({
            id: x.id,
            verdict: 'no_corresponding_features',
            confidence: 0.9,
            reason: '商品是卡扣盖储物箱，不具备螺纹环',
            matchingFeatures: ['储物箱', '盖子'],
            missingFeatures: ['带内螺纹的环'],
            source: 'auto',
          })),
        },
      };
    },
    legalOverride: {
      blocked: true,
      riskLevel: 'high',
      strongBlockingDesign: 0,
      strongBlockingUtility: 1,
      strongPending: 0,
      weakHits: 0,
      verified: 1,
      failures: 0,
      hits: 1,
      lookedUp: [
        {no: hit(1).publication_no, status: 'blocking', patentType: 'utility', pdfUrl: 'https://example.test/p.pdf'},
      ],
      reason: '强相关在权 1 件',
    },
  });
  const p = {
    asin: 'B0UTILAUTO',
    title: '20 Gallon Storage Bins with Lids',
    market: 'Storage Bins',
    productFacts: {attributes: [{name: 'Closure Type', value: 'Latch'}]},
    patentKeyword: 'storage bins',
    patentCountries: ['US'],
  };
  const res = await keywordPatentScreen(p, {});
  assert.equal(res.status, 'pass');
  assert.equal(p.patentStatus, 'cleared');
  assert.equal(p.patentKeywordLevel, 'low');
  assert.equal(p.patentRisk.level, 'low');
  assert.equal(p.patentConfirmedBlocking, false);
  assert.equal(p.patentUtilityClaims[0].autoReview.verdict, 'no_corresponding_features');
  assert.equal(p.patentUtilityClaims[0].autoReview.confidence, 0.9);
  assert.match(seen[0].patents[0].claimText, /A bin comprising/);
  assert.match(seen[0].product.attributes[0], /Closure Type: Latch/);
  assert.match(p.patentUtilityClaims[0].autoReview.reason, /不具备螺纹环/);
});

test('自动第二遍置信度不够或只给 weak 时仍按未解决缺口继续，不能冒充 cleared', async () => {
  const {keywordPatentScreen} = makeScreen({
    hits: [1].map(hit),
    sameCount: 1,
    legalCalls: [],
    claimsOk: true,
    overlap: 0,
    utilityAutoRun: async (input) => ({
      ok: true,
      model: 'gemma-test',
      value: {
        items: input.patents.map((x) => ({id: x.id, verdict: 'weak', confidence: 0.9, reason: '只能确认有盖子'})),
      },
    }),
    legalOverride: {
      blocked: true,
      riskLevel: 'high',
      strongBlockingDesign: 0,
      strongBlockingUtility: 1,
      strongPending: 0,
      weakHits: 0,
      verified: 1,
      failures: 0,
      hits: 1,
      lookedUp: [
        {no: hit(1).publication_no, status: 'blocking', patentType: 'utility', pdfUrl: 'https://example.test/p.pdf'},
      ],
      reason: '强相关在权 1 件',
    },
  });
  const p = {
    asin: 'B0UTILWEAK',
    title: 'Storage bins',
    productFacts: {attributes: [{name: 'Closure Type', value: 'Latch'}]},
    patentKeyword: 'storage bins',
    patentCountries: ['US'],
  };
  const res = await keywordPatentScreen(p, {});
  assert.equal(res.status, 'manual');
  assert.deepEqual(res.reasonCodes, ['PATENT_UTILITY_REVIEW_REQUIRED']);
  assert.equal(p.patentStatus, 'graded');
  assert.match(res.reason, /autoReview|自动复核仍不能确定|weak/);
});

test('自动第二遍必须要有商品属性/描述证据：只有标题时不能猜“没有对应特征”并 cleared', async () => {
  let called = 0;
  const {keywordPatentScreen} = makeScreen({
    hits: [1].map(hit),
    sameCount: 1,
    legalCalls: [],
    claimsOk: true,
    overlap: 0,
    utilityAutoRun: async () => {
      called += 1;
      return {ok: true, value: {items: []}};
    },
    legalOverride: {
      blocked: true,
      riskLevel: 'high',
      strongBlockingDesign: 0,
      strongBlockingUtility: 1,
      strongPending: 0,
      weakHits: 0,
      verified: 1,
      failures: 0,
      hits: 1,
      lookedUp: [
        {no: hit(1).publication_no, status: 'blocking', patentType: 'utility', pdfUrl: 'https://example.test/p.pdf'},
      ],
      reason: '强相关在权 1 件',
    },
  });
  const p = {asin: 'B0UTILNOPROOF', title: 'Storage bins', patentKeyword: 'storage bins', patentCountries: ['US']};
  const res = await keywordPatentScreen(p, {});
  assert.equal(called, 0, '没有商品属性/描述证据时不能调用自动复核下硬结论');
  assert.equal(res.status, 'manual');
  assert.deepEqual(res.reasonCodes, ['PATENT_UTILITY_REVIEW_REQUIRED']);
  assert.equal(p.patentStatus, 'graded');
  assert.match(res.reason, /没有商品属性或描述证据/);
});

test('独立复核明确有对应特征才淘汰；明确“无对应技术特征”才判 cleared', async () => {
  const build = (verdict) =>
    makeScreen({
      hits: [1].map(hit),
      sameCount: 1,
      legalCalls: [],
      claimsOk: true,
      overlap: 0,
      utilityReview: {[hit(1).publication_no]: {verdict, note: '独立复核'}},
      legalOverride: {
        blocked: true,
        riskLevel: 'high',
        strongBlockingDesign: 0,
        strongBlockingUtility: 1,
        strongPending: 0,
        weakHits: 0,
        verified: 1,
        failures: 0,
        hits: 1,
        lookedUp: [
          {no: hit(1).publication_no, status: 'blocking', patentType: 'utility', pdfUrl: 'https://example.test/p.pdf'},
        ],
        reason: '强相关在权 1 件',
      },
    });

  const strong = build('strong');
  const strongP = {asin: 'B0UTILSTRONG', title: 'Storage bin', patentKeyword: 'bin', patentCountries: ['US']};
  const strongRes = await strong.keywordPatentScreen(strongP, {});
  assert.equal(strongRes.status, 'rejected');
  assert.deepEqual(strongRes.reasonCodes, ['PATENT_CONFIRMED_BLOCKING']);
  assert.equal(strongP.patentConfirmedBlocking, true);

  const cleared = build('no_corresponding_features');
  const clearedP = {asin: 'B0UTILCLEAR', title: 'Storage bin', patentKeyword: 'bin', patentCountries: ['US']};
  const clearedRes = await cleared.keywordPatentScreen(clearedP, {});
  assert.equal(clearedRes.status, 'pass');
  assert.equal(clearedP.patentStatus, 'cleared');
  assert.equal(clearedP.patentConfirmedBlocking, false);
});

test('AI 标题复核全部无相关：本轮结论通过 cleared、带可能漏检定语，状态/关键词级/风险级都同步成新语义', async () => {
  const {keywordPatentScreen} = makeScreen({
    hits: [1, 2].map(hit),
    sameCount: 0,
    legalCalls: [],
    legalOverride: {
      blocked: false,
      riskLevel: 'unknown',
      hits: 2,
      relevantHits: 0,
      verified: 0,
      failures: 0,
      strongPending: 0,
      weakHits: 0,
      weakPending: 0,
      strongBlockingDesign: 0,
      strongBlockingUtility: 0,
      lookedUp: [],
      reason: '没有相关命中',
    },
  });
  const p = {asin: 'B0NORELEVANT', title: 'Storage bins', patentKeyword: 'storage bins', patentCountries: ['US']};
  const res = await keywordPatentScreen(p, {});
  assert.equal(res.status, 'pass');
  assert.equal(p.patentStatus, 'cleared');
  assert.equal(p.patentNoRelevant, true);
  assert.equal(p.patentKeywordLevel, 'low');
  assert.equal(p.patentRisk.level, 'low');
  assert.match(p.patentKeywordNote, /本轮数据未发现相关专利/);
  assert.match(p.patentKeywordNote, /不保证/);
});
