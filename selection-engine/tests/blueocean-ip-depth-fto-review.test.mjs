// blueocean-ip-depth-fto-review.test.mjs — IP 深度：FTO 底稿、多图复核与复评回归（从 blueocean-ip-depth-wiring.test.mjs 拆出）
import test from 'node:test';
import assert from 'node:assert/strict';
import {ipDepth} from '../programs/blueocean/ip-depth.mjs';
import {mergeHitLists, countNewHits, summarizeSearchLog, hitKey} from '../programs/blueocean/ip-depth-search.mjs';
import {buildFtoTriage, renderFtoTriageMarkdown} from '../programs/blueocean/fto-triage.mjs';
import {applyApiVision} from '../programs/blueocean/vision-apply.mjs';
import {isDependentClaim, claimsForReview, splitClaims, composeClaimText} from '../programs/blueocean/claims.mjs';
import {expandKeywordSearch} from '../programs/blueocean/keyword-patent-depth.mjs';
import {canSpend} from '../programs/blueocean/queue.mjs';
import {gradeCandidate} from '../programs/blueocean/grade.mjs';
import {collectVisionComparisons} from '../programs/blueocean/patent-image-evidence.mjs';
import {hit, makeDepthScreen} from './_blueocean-ip-depth-helpers.mjs';

test('FTO 底稿：检索范围按本轮 searchLog 动态写，deep 扩过的角度不再说"没查"', () => {
  const candidate = {
    asin: 'B0SCOPE',
    title: 'Car Seat Organizer',
    patentKeyword: 'car seat organizer',
    patentHits: 37,
    patentKeywordLevel: 'low',
    patentStatus: 'cleared',
    patentKeywordCheckedAt: '2026-12-22T00:00:00.000Z',
    patentRelevanceReview: {applied: true, judged: 37, same: 0, related: 0, unrelated: 37, rows: []},
    patentIpDepth: 'deep',
    patentSearchLog: [
      {kind: 'keyword', keyword: 'car seat organizer', page: 1, hits: 30, newHits: 30},
      {kind: 'page', keyword: 'car seat organizer', page: 2, hits: 30, newHits: 5},
      {kind: 'title_phrase', keyword: 'car seat', page: 1, hits: 3, newHits: 1},
      {kind: 'applicant', keyword: 'ACME SEAT CO LLC', page: 1, hits: 4, newHits: 1},
    ],
    patentStatusConflicts: [{no: 'US1234567B2', expiryDate: '2031-01-01', crossCheck: {ok: true, status: 'Active'}}],
  };
  const t = buildFtoTriage(candidate, {generatedAt: '2026-12-22T00:00:00.000Z'});
  assert.match(
    t.searchScope.tools,
    /patent_search_from_keyword（\d+ 个检索词、4 次检索，翻到第 2 页，标题短语扩展 1 个，申请人扩展 1 个）/,
  );
  assert.equal(t.searchScope.depth, 'deep');
  assert.equal(t.searchScope.expanded.length, 2);
  assert.ok(!t.searchScope.notSearched.some((x) => x.includes('申请人扩展检索')), '真查过就不能写没查');
  assert.ok(
    t.searchScope.notSearched.some((x) => x.includes('语义同义词')),
    '词面标题短语不能冒充语义同义词已覆盖',
  );
  assert.ok(t.searchScope.notSearched.some((x) => x.includes('CPC')));
  assert.ok(t.searchScope.notSearched.some((x) => x.includes('同族')));
  assert.ok(t.gaps.some((g) => g.includes('法律状态与预估到期日矛盾') && g.includes('US1234567B2')));
  const md = renderFtoTriageMarkdown(t);
  assert.match(md, /IP 深度档位.*deep/);
  assert.match(md, /扩展检索实际跑过/);
  assert.match(md, /CPC 分类号扩展检索/);
  assert.match(md, /NOT AN OPINION/);
  assert.doesNotMatch(md, /不侵权证明|保证安全|已清权/);
});

test('复评 I4：失败的检索行不算"查过"（did* 只看成功行），失败角度仍留在未查', () => {
  const s = summarizeSearchLog([
    {kind: 'keyword', keyword: 'car seat', page: 1, hits: 30, newHits: 30},
    {kind: 'page', keyword: 'car seat', page: 2, error: 'boom'},
    {kind: 'title_phrase', keyword: 'car seat pad', page: 1, error: 'http 500'},
  ]);
  assert.equal(s.attempts, 1);
  assert.equal(s.attemptedTotal, 3);
  assert.equal(s.errors, 2);
  assert.equal(s.didPages, false);
  assert.equal(s.didTitlePhrase, false);
  assert.equal(s.failed.length, 2);
  assert.ok(s.expanded.some((x) => x.error === 'http 500' && x.kind === 'title_phrase'));
  const t = buildFtoTriage(
    {
      asin: 'B0FAILED',
      title: 'Car Seat Organizer',
      patentKeyword: 'car seat',
      patentHits: 30,
      patentStatus: 'cleared',
      patentKeywordLevel: 'low',
      patentRelevanceReview: {applied: true, judged: 30, same: 0, related: 0, unrelated: 30, rows: []},
      patentIpDepth: 'deep',
      patentSearchLog: s.expanded.length
        ? [
            {kind: 'keyword', keyword: 'car seat', page: 1, hits: 30, newHits: 30},
            {kind: 'page', keyword: 'car seat', page: 2, error: 'boom'},
            {kind: 'title_phrase', keyword: 'car seat pad', page: 1, error: 'http 500'},
          ]
        : [],
    },
    {generatedAt: '2026-12-22T00:00:00.000Z'},
  );
  assert.match(t.searchScope.tools, /1 个检索词、1 次检索/);
  assert.match(t.searchScope.tools, /另有 2 次调用失败/);
  assert.ok(!/翻到第 2 页/.test(t.searchScope.tools));
  assert.ok(t.searchScope.notSearched.some((x) => x.includes('翻页检索（本轮只查了第 1 页）')));
  assert.ok(t.searchScope.notSearched.some((x) => x.includes('失败未补的检索')));
  const md = renderFtoTriageMarkdown(t);
  assert.match(md, /调用失败：http 500/);
  assert.match(md, /语义同义词/);
  // 二次复评 R2：失败行不能同时被算进“标题短语扩展 N 个”
  assert.doesNotMatch(t.searchScope.tools, /标题短语扩展 \d+ 个/);
  assert.doesNotMatch(t.searchScope.tools, /申请人扩展 \d+ 个/);
  const tAllFail = buildFtoTriage(
    {
      asin: 'B0ALLFAIL',
      title: 'Car Seat Organizer',
      patentKeyword: 'car seat',
      patentHits: 1,
      patentStatus: 'manual',
      patentKeywordLevel: 'unknown',
      patentSearchLog: [{kind: 'title_phrase', keyword: 'car seat pad', page: 1, error: 'http 500'}],
    },
    {generatedAt: '2026-12-22T00:00:00.000Z'},
  );
  assert.match(tAllFail.searchScope.tools, /1 次调用均失败/);
});

test('复评 I3：扩展词也按页取（上一页满 30 才翻），且总调用不超 extraQueryCap', async () => {
  const wordUsed = 'car seat organizer';
  const base = Array.from({length: 30}, (_, i) => hit(i + 1));
  const seen = new Set(base.map(hitKey));
  const noteSeen = (list) => {
    let n = 0;
    for (const h of Array.isArray(list) ? list : []) {
      const k = hitKey(h);
      if (!seen.has(k)) {
        seen.add(k);
        n += 1;
      }
    }
    return n;
  };
  const calls = [];
  const mk = (prefix) => Array.from({length: 30}, (_, i) => ({publication_no: `${prefix}${i}A1`, title: 'x'}));
  const runSearch = async (kw, {page = 1, kind} = {}) => {
    calls.push({keyword: kw, page, kind});
    if (kw === wordUsed) return {l: [], hits: 0}; // 主词第 2 页没有
    if (page === 1) return {l: mk('USX'), hits: 30};
    return {l: [{publication_no: 'USZONLY1A1', title: 'x'}], hits: 1};
  };
  const depth = {...ipDepth('deep'), applicantExpand: false};
  const out = await expandKeywordSearch({
    p: {title: 'Car Seat Organizer with Pockets', brand: null, adKeyword: ''},
    depth,
    wordUsed,
    list: base,
    searchLog: [],
    runSearch,
    noteSeen,
    isBudgetStop: () => false,
  });
  assert.ok(
    calls.some((c) => c.keyword !== wordUsed && c.page === 2),
    '扩展词也翻到了第 2 页',
  );
  assert.equal(calls.length, ipDepth('deep').extraQueryCap, '总扩展调用不超过 extraQueryCap（含翻页）');
  assert.equal(out.changed, true);
  assert.ok(out.list.length > 30);
});

test('复评 I1：deep 只看 6/10 张不能标"全套已看"；I2：photos 缺失 deep 仍看搜索图但不冒充全套', async () => {
  const photos10 = Array.from({length: 10}, (_, i) => `f${i + 1}`);
  const called = [];
  const r = await applyApiVision({
    asin: 'B0TEN',
    blocking: [{publicationNo: 'USD10', photo: 'cover', photos: photos10}],
    productImage: 'prod',
    config: {url: 'x', model: 'm'},
    designPhotos: 6,
    callVision: async ({patentImage}) => {
      called.push(patentImage);
      return {verdict: {verdict: 'C', confidence: 0.9}};
    },
    stats: {},
  });
  assert.equal(called.length, 6);
  assert.equal(r.visionRows[0].figuresReviewed, 6);
  assert.equal(r.visionRows[0].figuresTotal, 10, '分母是全部 photos 张数，不是截断后的 6');
  assert.equal(r.visionRows[0].allFiguresReviewed, false, '只看了 6/10 不能叫全套');

  const called2 = [];
  const r2 = await applyApiVision({
    asin: 'B0NOPHOTO',
    blocking: [{publicationNo: 'USD11', photo: 'cover'}],
    productImage: 'prod',
    config: {url: 'x', model: 'm'},
    designPhotos: 6,
    callVision: async ({patentImage}) => {
      called2.push(patentImage);
      return {verdict: {verdict: 'C', confidence: 0.9}};
    },
    stats: {},
  });
  assert.deepEqual(called2, ['cover'], 'photos 缺失时 deep 仍回退看搜索命中的那张图，不能 0 次调用');
  assert.equal(r2.visionRows[0].figuresTotal, 1);
  assert.equal(r2.visionRows[0].allFiguresReviewed, false, '没拿到全套 photos 不能标全套');
});

test('复评 I6：canSpend 会把 deep/max 新增的扩展检索最坏开销算进阶段预留', () => {
  const state = {credits: 0, budget: 700, callsLeft: 100};
  assert.equal(canSpend('keyword', state).ok, true, '旧 630 预留本来够');
  assert.equal(
    canSpend('keyword', state, {credits: 4 * 60, calls: 4}).ok,
    false,
    'deep 还要多 4 次检索（240）→ 630+240 > 700，必须提前拦',
  );
  assert.equal(canSpend('keyword', {credits: 0, budget: 900, callsLeft: 100}, {credits: 240, calls: 4}).ok, true);
});

test('复评 I7：全部独立权利要求超长要显式报截断；多项从属权利要求要识别为从属', () => {
  const dep1 = '3. The storage bin according to any one of claims 1 to 3, wherein the lid is hinged.';
  const dep2 = '4. The storage bin as recited in claim 1, wherein the body is rectangular.';
  const dep3 = '5. The storage bin defined by claim 1, wherein the latch is flexible.';
  assert.equal(isDependentClaim(dep1), true);
  assert.equal(isDependentClaim(dep2), true);
  assert.equal(isDependentClaim(dep3), true);
  assert.equal(isDependentClaim('1. A storage bin comprising a body, a lid and a latch mechanism.'), false);

  const claims = ['A'.repeat(30), 'B'.repeat(30), 'C'.repeat(30)];
  const composed = composeClaimText(claims, 70);
  assert.equal(composed.truncated, true);
  assert.equal(composed.included, 2);
  assert.equal(composed.omitted, 1);
  assert.ok(composed.text.length <= 70);
  assert.ok(!composed.text.includes('CCCC'));

  const many = ['1. A bin comprising a body and a lid.', '2. The bin of claim 1, wherein the lid is flat.'];
  const picked = claimsForReview(many, {allIndependent: false});
  assert.equal(picked.forReview.length, 1);
});

test('复评 S3：countNewHits 与 merge 用同一个 key（没有公开号时按 标题+公开日）', () => {
  const seen = new Set();
  const noNo = {title: 'synthetic hit', publication_date: '2024-01-01'};
  const n = countNewHits(seen, [noNo]);
  assert.equal(n, 1);
  assert.equal(countNewHits(seen, [noNo]), 0);
  assert.equal(hitKey(noNo), 'T:synthetic hit|2024-01-01');
  assert.equal(mergeHitLists([[noNo], [noNo]]).length, 1);
});

test('二次复评 R1：权利要求超长截断 + 已送部分无对应特征 → 不能 cleared/pass，等级也不能当已清', async () => {
  const text = `What is claimed is:\n1. A storage bin comprising a body and a lid ${'x'.repeat(6500)}.\n2. A lid assembly for a storage bin comprising a hinge ${'y'.repeat(6500)}.`;
  assert.equal(splitClaims(text).length, 2, '两段独立权利要求都要被 splitClaims 认出来');
  const legalOverride = {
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
      {no: hit(1).publication_no, status: 'blocking', patentType: 'utility', pdfUrl: 'https://example.test/a.pdf'},
    ],
    reason: '强相关在权 1 件',
  };
  const aiSeen = [];
  const runUtilityReview = async (input) => {
    aiSeen.push(input);
    return {
      ok: true,
      model: 'stub',
      value: {
        items: input.patents.map((x) => ({
          id: x.id,
          verdict: 'no_corresponding_features',
          confidence: 0.9,
          reason: '已送那项不匹配',
          missingFeatures: ['hinge'],
        })),
      },
    };
  };
  const {keywordPatentScreen} = makeDepthScreen({
    depth: ipDepth('deep'),
    guardedCall: async () => ({data: [hit(1)]}),
    legalOverride,
    claimsFromPdf: async () => ({ok: true, text, textPath: 'out/test/trunc.txt'}),
    runUtilityReview,
  });
  const p = {
    asin: 'B0TRUNC',
    title: 'Storage bin with lid and hinge',
    patentKeyword: 'storage bin',
    productFacts: {attributes: [{name: 'Closure Type', value: 'Latch'}]},
  };
  const res = await keywordPatentScreen(p, {});
  assert.equal(aiSeen.length, 1);
  assert.equal(aiSeen[0].patents.length, 1, '同一个专利只发一条，但 claimText 里是截断后的部分');
  const row = p.patentUtilityClaims[0];
  assert.equal(row.claimsTruncated, true);
  assert.equal(row.claimsReviewed, 1, '实际只送审 1 项独立权利要求');
  assert.equal(row.claimsOmitted, 1, '另 1 项没送审');
  assert.ok(!aiSeen[0].patents[0].claimText.includes('A lid assembly'));
  assert.notEqual(res.status, 'pass', '截断后不能直接通过');
  assert.notEqual(p.patentStatus, 'cleared', '截断后不能算已清');
  assert.equal(p.patentStatus, 'graded');
  assert.equal(p.patentUtilityPending, true);
  assert.equal(p.aiReviewStatus, 'uncertain');
  assert.deepEqual(res.reasonCodes, ['PATENT_UTILITY_CLAIMS_TRUNCATED']);
  assert.match(res.reason, /权利要求原文太长/);

  // grade 也不能把截断的那件当"已清"结论；必须出一条未解决缺口。
  const g = gradeCandidate({
    commercialStatus: 'pass',
    economicsStatus: 'passed',
    account: {level: 'ok', netAfterAd: 7.66, quote: {priceBasis: 'own-offer', matchReason: '同款'}},
    patentStatus: p.patentStatus,
    workflowStatus: 'pending',
    adBill: {level: 'ok'},
    commercialBudget: {status: 'passed'},
    patentUtilityClaims: p.patentUtilityClaims,
  });
  assert.ok(g.gaps.some((x) => x.code === 'PATENT_UTILITY_CLAIMS_TRUNCATED'));
  assert.ok(!g.conclusions.some((x) => x.code === 'PATENT_UTILITY_AUTO_CLEARED'));
  assert.notEqual(g.letter, 'A');
});

test('二次复评 R4：旧 SORFTIME_VISION_* 通道也逐张看多图；FTO 读得到 vision 行（不只 visionReview）', async () => {
  const called = [];
  const r = await collectVisionComparisons({
    asin: 'B0OLDV',
    image: 'prod',
    productTitle: 'tray',
    blocking: [{publicationNo: 'USD1', patentType: 'design', title: 't', photo: 'cover', photos: ['f1', 'f2', 'f3']}],
    visionCompare: async ({patentFigure}) => {
      called.push(patentFigure);
      if (patentFigure === 'f2') {
        return {available: true, similarity: 80, confidence: 0.9, model: 'm', version: '1', costUsd: 0.01};
      }
      return {available: true, similarity: 10, confidence: 0.9, model: 'm', version: '1', costUsd: 0.01};
    },
    designLevelFromVision: ({similarity}) => (similarity >= 75 ? 'A' : similarity >= 55 ? 'B' : 'C'),
    recordEvidence: () => {},
    runId: 'r',
    designPhotos: 6,
    limit: 10,
  });
  assert.deepEqual(called, ['f1', 'f2', 'f3'], '旧通道 deep 也看 photos 全部张（不是只看 cover）');
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].level, 'A', '多张取最坏级别 A>B>C');
  assert.equal(r.rows[0].figuresReviewed, 3);
  assert.equal(r.rows[0].figuresTotal, 3);
  assert.equal(r.rows[0].allFiguresReviewed, true);
  assert.deepEqual(r.levels, ['A']);

  // FTO 仅拿到 patentImage.vision（没有 visionReview）时也要识别为已看图复核
  const t = buildFtoTriage({
    asin: 'B0OLDVFTO',
    title: 'Tray',
    patentStatus: 'graded',
    patentKeywordLevel: 'low',
    patentImage: {
      level: 'high',
      hits: 5,
      blocking: 1,
      verified: 1,
      allBlocking: [{no: 'USD1', title: 't'}],
      vision: [
        {no: 'USD1', level: 'A', confidence: 0.9, figuresReviewed: 3, figuresTotal: 3, allFiguresReviewed: true},
      ],
      allFiguresReviewed: true,
    },
  });
  assert.equal(t.design.visionRows.length, 1, 'vision 行也要读进 FTO');
  assert.equal(t.design.visionA, 1);
  assert.equal(t.design.reviewedBlocking, 1);
  assert.ok(!t.gaps.some((g) => g.includes('已看图复核 0 件')));
});
