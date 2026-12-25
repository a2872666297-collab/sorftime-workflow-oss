// tests/blueocean-ip-depth-wiring.test.mjs — --ip-depth 四档接进 blueocean（2026-12-22，离线，0 积分）
import test from 'node:test';
import assert from 'node:assert/strict';
import {IP_DEPTHS, ipDepth, ipDepthKeyIsKnown} from '../programs/blueocean/ip-depth.mjs';
import {
  planTitlePhraseQueries,
  pickApplicantQuery,
  mergeHitLists,
  countNewHits,
  summarizeSearchLog,
  titleCoreTokens,
} from '../programs/blueocean/ip-depth-search.mjs';
import {applyApiVision} from '../programs/blueocean/vision-apply.mjs';
import {isDependentClaim, claimsForReview, splitClaims} from '../programs/blueocean/claims.mjs';
import {
  conflictCandidates,
  parseGoogleLegalStatus,
  checkStatusConflicts,
} from '../programs/blueocean/patent-status-conflict.mjs';
import {hit, makeDepthScreen} from './_blueocean-ip-depth-helpers.mjs';

test('深度档位的新字段：扩展检索次数/翻页/独立权利要求/附图张数逐档递增', () => {
  for (const k of ['quick', 'standard', 'deep', 'max']) {
    const d = IP_DEPTHS[k];
    assert.equal(d.key, k);
    assert.ok(Number.isFinite(d.extraQueryCap));
    assert.ok(Number.isFinite(d.pageCap));
    assert.equal(typeof d.applicantExpand, 'boolean');
    assert.equal(typeof d.independentClaims, 'boolean');
    assert.ok(Number.isFinite(d.designPhotos));
  }
  assert.equal(IP_DEPTHS.standard.extraQueryCap, 0);
  // 共享给 audit/legal-review 的 top 保持原定义不动（quick 2 / standard 5）；
  // blueocean 自己的读权利要求件数走 blueoceanClaimsTop：默认 standard 必须 = 接线前 slice(0,2)。
  assert.equal(IP_DEPTHS.standard.top, 5, 'audit/legal-review 的默认件数不能被改');
  assert.equal(IP_DEPTHS.quick.top, 2);
  assert.equal(IP_DEPTHS.standard.blueoceanClaimsTop, 2, 'blueocean 默认档必须等于接线前的 2 件');
  assert.equal(IP_DEPTHS.quick.blueoceanClaimsTop, 2);
  assert.equal(IP_DEPTHS.deep.blueoceanClaimsTop, 10);
  assert.equal(IP_DEPTHS.max.blueoceanClaimsTop, 199);
  assert.equal(IP_DEPTHS.quick.designPhotos, 1);
  assert.ok(IP_DEPTHS.deep.extraQueryCap > 0);
  assert.ok(IP_DEPTHS.max.extraQueryCap > IP_DEPTHS.deep.extraQueryCap);
  assert.equal(IP_DEPTHS.deep.independentClaims, true);
  assert.equal(IP_DEPTHS.standard.independentClaims, false);
  assert.equal(IP_DEPTHS.max.designPhotos, 0);
  assert.equal(ipDepthKeyIsKnown('deep'), true);
  assert.equal(ipDepthKeyIsKnown('nonsense'), false);
  assert.equal(ipDepth('nonsense').key, 'standard');
});

test('标题短语扩展是词面（不装同义词）：去品牌/停用词、相邻二元词优先，限额生效', () => {
  const toks = titleCoreTokens('ACME Car Seat Organizer with Large Pockets, ACME', 'ACME');
  assert.ok(!toks.includes('acme'));
  assert.ok(!toks.includes('with'));
  assert.ok(!toks.includes('large'));
  const plan = planTitlePhraseQueries({
    title: 'ACME Car Seat Organizer with Large Pockets',
    brand: 'ACME',
    primary: 'car seat organizer pockets',
    cap: 2,
  });
  assert.equal(plan.length, 2);
  assert.ok(plan.every((x) => x.kind === 'title_phrase' || x.kind === 'ad_keyword'));
  assert.equal(plan[0].keyword, 'car seat');
  assert.ok(!plan.some((x) => x.keyword === 'car seat organizer pockets'), '不能重复主词本身');
  assert.deepEqual(planTitlePhraseQueries({title: 'x', primary: 'x', cap: 0}), []);
});

test('申请人检索词只从"标题有核心词重合"的命中里取，按出现次数挑；没有就返回 null', () => {
  const hits = [hit(1), hit(2), hit(3), hit(4), hit(5, {applicant: 'OTHER CORP'})];
  const aq = pickApplicantQuery(hits, {title: 'Car Seat Organizer with Pockets'});
  assert.ok(aq);
  assert.equal(aq.kind, 'applicant');
  assert.equal(aq.keyword, 'ACME SEAT CO LLC');
  assert.equal(pickApplicantQuery([{title: 'Unrelated', applicant: 'ZZZ'}], {title: 'Car Seat Organizer'}), null);
  assert.equal(pickApplicantQuery([], {title: 'Car Seat Organizer'}), null);
});

test('合并去重 + countNewHits + summarizeSearchLog 按实际日志说做了什么', () => {
  const a = [
    {publication_no: 'US1A1', title: 'a'},
    {publication_no: 'US2A1', title: 'b'},
  ];
  const b = [
    {publication_no: 'US2A1', title: 'b dup'},
    {publication_no: 'US3A1', title: 'c'},
  ];
  assert.equal(mergeHitLists([a, b]).length, 3);
  const seen = new Set(['US1A1']);
  assert.equal(countNewHits(seen, b), 2);
  const s = summarizeSearchLog([
    {kind: 'keyword', keyword: 'car seat', page: 1, hits: 30, newHits: 30},
    {kind: 'page', keyword: 'car seat', page: 2, hits: 30, newHits: 5},
    {kind: 'title_phrase', keyword: 'car seat', page: 1, hits: 3, newHits: 1},
    {kind: 'applicant', keyword: 'ACME', page: 1, hits: 4, newHits: 2},
    {kind: 'page', keyword: 'x', page: 3, error: 'boom'},
  ]);
  assert.equal(s.attempts, 4, '失败行不算成功检索');
  assert.equal(s.attemptedTotal, 5);
  assert.equal(s.didPages, true);
  assert.equal(s.pages, 2, '失败的第 3 页不算翻到');
  assert.equal(s.didTitlePhrase, true);
  assert.equal(s.didApplicant, true);
  assert.equal(s.errors, 1);
  assert.equal(s.queries, 2, '失败行的词不算查过');
  const plain = summarizeSearchLog([{kind: 'keyword', keyword: 'a', page: 1, hits: 1, newHits: 1}]);
  assert.equal(plain.didPages, false);
  assert.equal(plain.didApplicant, false);
});

test('deep 档：翻页 + 标题短语 + 申请人按上限跑，合并进同一份命中再送 AI 复核', async () => {
  const primary = Array.from({length: 30}, (_, i) => hit(i + 1));
  const page2 = [hit(90), hit(91)];
  const phraseHits = [hit(92), hit(93)];
  const applicantHits = [hit(94), hit(95), hit(96)];
  const all = [...primary, ...page2, ...phraseHits, ...applicantHits];
  const byKey = new Map();
  const add = (keyword, page, list) => byKey.set(`${keyword}|${page}`, {data: list});
  add('car seat organizer pockets', 1, primary);
  add('car seat organizer pockets', 2, page2);
  add('car seat', 1, phraseHits);
  add('seat organizer', 1, []);
  add('ACME SEAT CO LLC', 1, applicantHits);
  const calls = [];
  const {keywordPatentScreen, seenAiInputs} = makeDepthScreen({
    depth: ipDepth('deep'),
    guardedCall: async (tool, args) => {
      calls.push({tool, args});
      if (tool !== 'patent_search_from_keyword') throw new Error('unexpected ' + tool);
      const key = `${args.keyword}|${args.page_index ?? 1}`;
      return byKey.get(key) ?? {data: []};
    },
  });
  const p = {
    asin: 'B0DEPTH',
    title: 'ACME Car Seat Organizer with Large Pockets',
    brand: 'ACME',
    patentKeyword: 'car seat organizer pockets',
  };
  const res = await keywordPatentScreen(p, {});
  // 1 次主词 + 4 次扩展（page2 1 次、标题短语 2 次、申请人 1 次）= extraQueryCap 4
  assert.equal(calls.length, 1 + IP_DEPTHS.deep.extraQueryCap);
  assert.equal(calls[0].args.page_index, undefined, '第 1 页保持旧参数（不加 page_index）');
  assert.ok(
    calls.some((c) => c.args.page_index === 2),
    '主词翻到了第 2 页',
  );
  assert.ok(
    calls.some((c) => c.args.keyword === 'ACME SEAT CO LLC'),
    '按申请人搜了一轮',
  );
  assert.ok(
    calls.some((c) => c.args.keyword === 'car seat'),
    '标题短语扩展',
  );
  assert.equal(calls.filter((c) => c.args.keyword === 'car seat organizer pockets').length, 2);
  // 合并去重：30 + 2 + 2 + 3 = 37（重复公开号不重复计）
  assert.equal(p.patentHits, all.length);
  assert.equal(p.patentIpDepth, 'deep');
  assert.equal(p.patentSearchLog.length, 5);
  assert.ok(p.patentSearchLog.some((x) => x.kind === 'page' && x.page === 2 && x.newHits === 2));
  assert.ok(
    p.patentSearchLog.some((x) => x.kind === 'applicant' && x.keyword === 'ACME SEAT CO LLC' && x.newHits === 3),
  );
  assert.equal(p.patentSearchExpansion.didPages, true);
  assert.equal(p.patentSearchExpansion.didApplicant, true);
  assert.equal(p.patentSearchExpansion.didTitlePhrase, true);
  assert.equal(seenAiInputs.length, 1);
  assert.equal(seenAiInputs[0].hits.length, all.length, 'AI 标题复核看的是合并后的全部命中');
  assert.equal(res.status, 'pass');
  assert.equal(p.patentStatus, 'cleared');
});

test('standard 档（默认）不做任何扩展检索：只 1 次主词调用，行为与接线前一样', async () => {
  const primary = Array.from({length: 30}, (_, i) => hit(i + 1));
  const calls = [];
  const {keywordPatentScreen} = makeDepthScreen({
    depth: ipDepth('standard'),
    guardedCall: async (tool, args) => {
      calls.push({tool, args});
      return {data: primary};
    },
  });
  const p = {asin: 'B0STD', title: 'Car Seat Organizer with Pockets', patentKeyword: 'car seat organizer pockets'};
  const res = await keywordPatentScreen(p, {});
  assert.equal(calls.length, 1);
  assert.equal(p.patentHits, 30);
  assert.equal(p.patentIpDepth, 'standard');
  assert.equal(p.patentSearchLog.length, 1);
  assert.equal(p.patentSearchExpansion.didPages, false);
  assert.equal(res.status, 'pass');
});

test('deep 档读权利要求：top 决定件数、全部独立权利要求送审；standard 只送权利要求 1', async () => {
  const text = [
    'What is claimed is:',
    '1. A storage bin comprising a body, a lid and a latch mechanism for securing the lid to the body.',
    '2. The storage bin of claim 1, wherein the latch mechanism includes a flexible tab.',
    '3. A lid for a storage bin comprising a top wall and a latch mechanism coupled to the top wall.',
  ].join('\n');
  assert.equal(splitClaims(text).length, 3);
  assert.equal(isDependentClaim(splitClaims(text)[1]), true);
  assert.equal(isDependentClaim(splitClaims(text)[0]), false);
  assert.equal(claimsForReview(splitClaims(text), {allIndependent: false}).forReview.length, 1);
  assert.equal(claimsForReview(splitClaims(text), {allIndependent: true}).forReview.length, 2);

  const utilHits = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
    no: hit(n).publication_no,
    status: 'blocking',
    patentType: 'utility',
    pdfUrl: `https://example.test/${n}.pdf`,
  }));
  const legalOverride = {
    blocked: true,
    riskLevel: 'high',
    strongBlockingDesign: 0,
    strongBlockingUtility: 7,
    strongPending: 0,
    weakHits: 0,
    verified: 7,
    failures: 0,
    hits: 7,
    lookedUp: utilHits,
    reason: '强相关在权 7 件',
  };
  const aiInputs = [];
  const runUtilityReview = async (input) => {
    aiInputs.push(input);
    return {
      ok: true,
      model: 'stub',
      value: {
        items: input.patents.map((x) => ({
          id: x.id,
          verdict: 'no_corresponding_features',
          confidence: 0.9,
          reason: '不匹配',
          missingFeatures: ['latch mechanism'],
        })),
      },
    };
  };

  const deepCalls = [];
  const deep = makeDepthScreen({
    depth: ipDepth('deep'),
    guardedCall: async () => ({data: [hit(1)]}),
    legalOverride,
    claimsFromPdf: async ({no}) => {
      deepCalls.push(no);
      return {ok: true, text, textPath: 'out/test/' + no + '.txt'};
    },
    runUtilityReview,
  });
  const pDeep = {
    asin: 'B0CLAIMDEEP',
    title: 'Storage bin with lid and latch',
    patentKeyword: 'storage bin',
    productFacts: {attributes: [{name: 'Closure Type', value: 'Latch'}]},
  };
  const resDeep = await deep.keywordPatentScreen(pDeep, {});
  assert.equal(deepCalls.length, 7, 'deep top=10 → 7 件在权全读');
  assert.equal(aiInputs[0].patents.length, 7);
  assert.ok(aiInputs[0].patents[0].claimText.includes('A lid for a storage bin'), 'deep 送审含全部独立权利要求');
  assert.ok(!aiInputs[0].patents[0].claimText.includes('The storage bin of claim 1'), '从属权利要求不送');
  assert.equal(pDeep.patentUtilityClaims[0].claimsMode, 'all_independent');
  assert.equal(pDeep.patentUtilityClaims[0].independentCount, 2);
  assert.equal(resDeep.status, 'pass');

  const stdCalls = [];
  const std = makeDepthScreen({
    depth: ipDepth('standard'),
    guardedCall: async () => ({data: [hit(1)]}),
    legalOverride,
    claimsFromPdf: async ({no}) => {
      stdCalls.push(no);
      return {ok: true, text, textPath: 'out/test/' + no + '.txt'};
    },
    runUtilityReview,
  });
  const pStd = {
    asin: 'B0CLAIMSTD',
    title: 'Storage bin with lid and latch',
    patentKeyword: 'storage bin',
    productFacts: {attributes: [{name: 'Closure Type', value: 'Latch'}]},
  };
  await std.keywordPatentScreen(pStd, {});
  assert.equal(stdCalls.length, 2, 'standard top=2 → 与接线前一样只读最相关 2 件');
  assert.ok(!aiInputs.at(-1).patents[0].claimText.includes('A lid for a storage bin'), 'standard 只送权利要求 1');
  assert.equal(pStd.patentUtilityClaims[0].claimsMode, 'claim_1');
  assert.equal(pStd.patentUtilityClaims[0].claimsReviewed, 1);
  // 旧口径：词面重合看前 4 项；standard（claim_1）仍看 2-4 的差异
  assert.equal(pStd.patentUtilityClaims[0].claimCount, 3, 'claimCount 解析到几项就报几项');
});

test('deep 档：法律状态=过期但到期日在未来 → 记矛盾并复核；否则不查（纯函数）', async () => {
  const lookedUp = [
    {no: 'US1', status: 'expired', expiryDate: '2999-01-01', title: 'x'},
    {no: 'US2', status: 'expired', expiryDate: '2000-01-01', title: 'y'},
    {no: 'US3', status: 'blocking', expiryDate: '2999-01-01', title: 'z'},
  ];
  const cand = conflictCandidates(lookedUp, '2026-12-22');
  assert.deepEqual(
    cand.map((x) => x.no),
    ['US1'],
  );
  const html = 'foo legal conclusion.) Active Application number US1 Inventor x';
  assert.equal(parseGoogleLegalStatus(html), 'Active');
  assert.equal(parseGoogleLegalStatus('<html>nothing</html>'), null);
  let fetched = '';
  const rows = await checkStatusConflicts(lookedUp, {
    today: '2026-12-22',
    fetchText: async (url) => {
      fetched = url;
      return html;
    },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sorftimeStatus, 'expired');
  assert.equal(rows[0].crossCheck.ok, true);
  assert.match(rows[0].crossCheck.status, /Active/);
  assert.match(fetched, /patents\.google\.com\/patent\/US1\/en/);
  const failed = await checkStatusConflicts(lookedUp, {
    today: '2026-12-22',
    fetchText: async () => {
      throw new Error('timeout');
    },
  });
  assert.equal(failed[0].crossCheck.ok, false);
  assert.match(failed[0].crossCheck.error, /timeout/);
});

test('applyApiVision 多图：逐张比对、取最坏分级（A>B>C），全看完才 allFiguresReviewed', async () => {
  const seen = [];
  const r = await applyApiVision({
    asin: 'B0MULTI',
    blocking: [{publicationNo: 'USD1', photo: 'p1', photos: ['f1', 'f2', 'f3']}],
    productImage: 'prod',
    productTitle: 'tray',
    config: {url: 'x', model: 'm'},
    designPhotos: 6,
    callVision: async ({patentImage}) => {
      seen.push(patentImage);
      return {
        model: 'm',
        verdict:
          patentImage === 'f2' ? {verdict: 'B', confidence: 0.8, reason: '相近'} : {verdict: 'C', confidence: 0.9},
        usage: {total_tokens: 2},
      };
    },
    stats: {},
  });
  assert.deepEqual(seen, ['f1', 'f2', 'f3']);
  assert.equal(r.review.USD1, 'B', '最坏（风险最高）的分级是 B');
  assert.equal(r.visionRows[0].verdict, 'B');
  assert.equal(r.visionRows[0].figuresReviewed, 3);
  assert.equal(r.visionRows[0].figuresTotal, 3);
  assert.equal(r.visionRows[0].allFiguresReviewed, true);
  assert.equal(r.stats.calls, 3);
  assert.equal(r.stats.tokens, 6);

  const single = [];
  await applyApiVision({
    asin: 'B0SINGLE',
    blocking: [{publicationNo: 'USD2', photo: 'p2', photos: ['f1', 'f2']}],
    productImage: 'prod',
    config: {url: 'x', model: 'm'},
    designPhotos: 1,
    callVision: async ({patentImage}) => {
      single.push(patentImage);
      return {verdict: {verdict: 'C', confidence: 0.9}};
    },
    stats: {},
  });
  assert.deepEqual(single, ['p2'], 'standard/quick 仍是旧行为：只看搜索命中带回的那张图');

  const partial = await applyApiVision({
    asin: 'B0PART',
    blocking: [{publicationNo: 'USD3', photo: 'p3', photos: ['g1', 'g2']}],
    productImage: 'prod',
    config: {url: 'x', model: 'm'},
    designPhotos: 0,
    callVision: async ({patentImage}) => {
      if (patentImage === 'g2') throw new Error('http 500');
      return {verdict: {verdict: 'C', confidence: 0.9}};
    },
    stats: {},
  });
  assert.equal(partial.review.USD3, 'C');
  assert.equal(partial.visionRows[0].figuresReviewed, 1);
  assert.equal(partial.visionRows[0].figuresTotal, 2);
  assert.equal(partial.visionRows[0].allFiguresReviewed, false, '一张失败不算全套都看过');
});
