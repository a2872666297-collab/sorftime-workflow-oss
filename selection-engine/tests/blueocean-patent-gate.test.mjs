// 2026-12-11 审计后补的回归测试：关键词专利闸的两处 P0 + 报告漏斗口径。
//
// 数据来自本轮真实留痕（selection-engine/tests/fixtures/patent-relevance-20261211.json，
// 由 demo_raw.jsonl 摘出）。没入留痕的专利状态一律按"未确认"喂回去——**不编有效/过期**，
// 所以这些用例只验证"闸门怎么判"，不冒充法律结论。
import {test} from 'node:test';
import {readBlueoceanSourceSync, readBlueoceanVerifierSourceSync} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const {patentLegalVerdict, patentRelevance, patentStateOf, canProceedToEconomics, PATENT_STATES, PATENT_RELEVANCE} =
  await import('../programs/blueocean/screening.mjs');
const {classifyLegalStatus} = await import('../compliance/ip-check.mjs');
const {riskBucketOf, countRiskBuckets} = await import('../compliance/legal-bucket.mjs');
const {funnelCounts, funnelLines, emptyCandidateLines} = await import('../programs/blueocean/funnel.mjs');

const fixture = JSON.parse(readFileSync(new URL('./fixtures/patent-relevance-20261211.json', import.meta.url), 'utf8'));
const product = (asin) => fixture.products.find((p) => p.asin === asin);

function makeStatusOf(calls) {
  return async (no) => {
    calls.push(no);
    const d = fixture.details[no];
    // 留痕里没有的按"未确认"（6）——不猜有效、不猜过期
    return {ok: true, legalStatus: classifyLegalStatus(d?.legal_status ?? 6)};
  };
}

test('五态边界：blocked:false 绝不直接变 cleared；A/B/C 分级决定 paused/manual', () => {
  assert.deepEqual([...PATENT_STATES], ['cleared', 'cleared_with_notes', 'paused', 'manual', 'unchecked']);
  // paused：关键词在权；外观 A
  assert.equal(patentStateOf({keywordBlocked: true, imageLevel: 'low'}), 'paused');
  assert.equal(patentStateOf({imageLevel: 'high', designLevels: ['A']}), 'paused');
  // manual：外观 B/C、没有分级、发明待核
  assert.equal(patentStateOf({imageLevel: 'high', designLevels: ['B']}), 'manual');
  assert.equal(patentStateOf({imageLevel: 'high', designLevels: ['C']}), 'manual');
  assert.equal(patentStateOf({imageLevel: 'high'}), 'manual', '没有 A/B/C 分级 → 人工，不直接暂停');
  assert.equal(patentStateOf({imageLevel: 'low', utilityPending: true}), 'manual', '发明/实用新型待核 → manual');
  assert.equal(patentStateOf({imageLevel: 'low', strongPending: 1}), 'manual', '强相关未核完 → manual');
  assert.equal(patentStateOf({imageLevel: 'low', noKeywordHits: true}), 'manual', '关键词 0 条 → manual');
  assert.equal(patentStateOf({imageLevel: 'medium'}), 'manual', '图搜没结论 → manual');
  assert.equal(patentStateOf({imageLevel: 'unknown'}), 'manual');
  assert.equal(
    patentStateOf({imageLevel: 'low', weakHits: 3, strongPending: 1}),
    'manual',
    '弱相关+强相关未核 → manual',
  );
  // cleared_with_notes：只有弱相关 + 图搜 low
  assert.equal(patentStateOf({imageLevel: 'low', weakHits: 3}), 'cleared_with_notes');
  // cleared：没有任何弱相关遗留
  assert.equal(patentStateOf({imageLevel: 'low'}), 'cleared');
  // 只有 cleared / cleared_with_notes 能继续广告与算账
  assert.equal(canProceedToEconomics('cleared'), true);
  assert.equal(canProceedToEconomics('cleared_with_notes'), true);
  for (const s of ['paused', 'manual', 'unchecked']) assert.equal(canProceedToEconomics(s), false, s);
});

test('法律状态桶：active 与"审中"都算 blocking，认不出才算 undetermined', () => {
  assert.equal(riskBucketOf({bucket: 'active', normalized: 'active'}), 'blocking');
  assert.equal(riskBucketOf({bucket: 'blocking'}), 'blocking');
  assert.equal(riskBucketOf({bucket: 'unknown', normalized: 'pending'}), 'blocking');
  assert.equal(riskBucketOf({bucket: 'expired', normalized: 'expired'}), 'expired');
  assert.equal(riskBucketOf({bucket: 'undetermined'}), 'undetermined');
  assert.equal(riskBucketOf({bucket: 'unknown', normalized: 'unconfirmed'}), 'undetermined');
  assert.equal(riskBucketOf(2), 'blocking');
  assert.equal(riskBucketOf(3), 'blocking');
  assert.equal(riskBucketOf(1), 'expired');
  assert.equal(riskBucketOf(6), 'undetermined');
  assert.equal(riskBucketOf(null), 'undetermined');
});

test('相关性：只看标题实词重合，专利套话不算（行李箱挂袋）', () => {
  const p = product('B0F28ZJFRL');
  const strong = patentRelevance(p.title, 'Luggage bag with organizer');
  assert.ok(strong.score >= PATENT_RELEVANCE.strong);
  const boilerplate = patentRelevance(p.title, 'System and method for baggage');
  assert.equal(boilerplate.score, 0, 'system/method 这类套话不算相关');
});

test('行李箱挂袋：强相关的在权专利 → 拦；不相关的宠物床专利不花钱', async () => {
  const p = product('B0F28ZJFRL');
  const calls = [];
  const v = await patentLegalVerdict(
    {data: fixture.searches[p.keyword]},
    {maxLookups: 3, statusOf: makeStatusOf(calls), productTitle: p.title},
  );
  assert.equal(v.blocked, true, 'US20230276913A1 有效且强相关，必须拦');
  assert.equal(v.riskLevel, 'high');
  assert.ok(
    v.lookedUp.every((x) => x.relevance >= PATENT_RELEVANCE.strong),
    '只核强相关的',
  );
  assert.ok(calls.includes('US20230276913A1'), '强相关且有效的那件必须在核过的名单里');
  assert.ok(!calls.includes('US12396435B2'), '宠物床专利与本品无关，不该花 150 分去核');
  assert.equal(v.bucketCounts.total, v.hits);
  assert.equal(v.bucketCounts.blocking + v.bucketCounts.expired + v.bucketCounts.undetermined, v.bucketCounts.total);
});

test('磁吸挂钩：只有弱相关（magnetic）→ 一分不花、不误杀', async () => {
  const p = product('B0FPFQX6G8');
  const calls = [];
  const v = await patentLegalVerdict(
    {data: fixture.searches[p.keyword]},
    {maxLookups: 3, statusOf: makeStatusOf(calls), productTitle: p.title},
  );
  assert.equal(v.blocked, false, '不能因为手术器械/机器人立柱/拖车磁感专利被误杀');
  assert.equal(calls.length, 0, '没有强相关命中，状态核实一次都不该调');
  assert.equal(v.verified, 0);
  assert.match(v.reason, /强相关/);
});

test('LED 杯垫：耳机/扑克专利全不相关 → 不拦也不花钱', async () => {
  const p = product('B0FNDPBS67');
  const calls = [];
  const v = await patentLegalVerdict(
    {data: fixture.searches[p.keyword]},
    {maxLookups: 3, statusOf: makeStatusOf(calls), productTitle: p.title},
  );
  assert.equal(v.blocked, false);
  assert.equal(calls.length, 0);
});

test('车用挂包钩：弱相关在权不硬拦（本轮没核到强相关）', async () => {
  const p = product('B0FJW9RFT4');
  const calls = [];
  const v = await patentLegalVerdict(
    {data: fixture.searches[p.keyword]},
    {maxLookups: 3, statusOf: makeStatusOf(calls), productTitle: p.title},
  );
  assert.equal(v.blocked, false);
  assert.notEqual(v.riskLevel, 'high');
  assert.ok(calls.length <= 3);
});

test('锅盖收纳：检索 0 条 → unknown，不拦、不调状态核实', async () => {
  const p = product('B0FXL5RC91');
  const calls = [];
  const v = await patentLegalVerdict(
    {data: fixture.searches[p.keyword]},
    {maxLookups: 3, statusOf: makeStatusOf(calls), productTitle: p.title},
  );
  assert.equal(v.blocked, false);
  assert.equal(v.riskLevel, 'unknown');
  assert.equal(calls.length, 0);
});

test('没有品名时退回老口径：按最新核（兼容旧调用方）', async () => {
  const raw = {
    data: [
      {publication_no: 'US1', publication_date: '2015-01-01', title: 'old'},
      {publication_no: 'US2', publication_date: '2026-01-01', title: 'new'},
    ],
  };
  const calls = [];
  const v = await patentLegalVerdict(raw, {maxLookups: 1, statusOf: makeStatusOf(calls)});
  assert.deepEqual(calls, ['US2']);
  assert.equal(v.relevanceApplied, false);
});

test('过期命中不算在权拦截，计数能对上', () => {
  const hits = [
    {publicationNo: 'US1', legalStatus: {bucket: 'expired', normalized: 'expired'}},
    {publicationNo: 'US2', legalStatus: {bucket: 'unknown', normalized: 'pending'}},
    {publicationNo: 'US3', legalStatus: {bucket: 'undetermined', normalized: 'unknown'}},
  ];
  const c = countRiskBuckets(hits);
  assert.deepEqual(c, {total: 3, blocking: 1, expired: 1, undetermined: 1});
});

test('报告漏斗：293 过品级 / 5 进图搜 / 5 暂停 / 0 放行，口径分得开', () => {
  const c = funnelCounts({
    rows: 1915,
    gatePassed: 293,
    deepChecked: 35,
    senseWarnings: 1,
    keywordBlocked: 0,
    imageChecked: 5,
    imagePaused: 5,
    released: 0,
  });
  const table = funnelLines(c).join('\n');
  assert.match(table, /\| 过品级线 \| 293 \|/);
  assert.match(table, /\| 被外观图搜暂停（旧流程） \| 5 \|/);
  assert.match(table, /\| 最终放行 \| 0 \|/);
  const empty = emptyCandidateLines(c).join('');
  assert.match(empty, /过品级线 293 个/);
  assert.match(empty, /5 个被外观专利暂停/);
  assert.ok(!/没有品同时满足品级线/.test(empty), '不许再把"0 个候选"写成"0 个过品级线"');
  assert.equal(c.skipped, 293 - 35, '模型常识提示已经不是删品，不能从漏斗的已检查数里扣掉');
});

test('报告漏斗：新流程外观风险/缺口按等级继续，不再把 imagePaused=0 写成有在权就停', () => {
  const c = funnelCounts({rows: 100, gatePassed: 20, deepChecked: 10, imageChecked: 3, imageGraded: 2, released: 2});
  const table = funnelLines(c).join('\n');
  assert.match(table, /\| 外观风险结论\/未核完按等级继续 \| 2 \|/);
  assert.match(table, /A\/B\/C 风险是结论另列，真正没核完才记证据缺口，不转人工、不暂停/);
  assert.doesNotMatch(table, /\| 被外观图搜暂停 \|/);
});

test('接续沿用上一轮漏斗：已有 cheapDrops/skipped 要保留，不能因缺 taboo/welded 重算成 0/26', () => {
  const c = funnelCounts({rows: 1188, gatePassed: 192, deepChecked: 166, cheapDrops: 19, skipped: 7});
  assert.equal(c.cheapDrops, 19);
  assert.equal(c.skipped, 7);
});

test('复核 hash 必须有定义且落快照（2026-12-11 真跑崩过：只用了常量没定义）', async () => {
  const src = readBlueoceanSourceSync();
  assert.match(src, /const PATENT_REVIEW_HASH =/);
  assert.match(src, /patent-review\.snapshot\.json/);
});

test('双轨顺序：商业(广告/算账)必须先于专利，商业不合格不花专利钱', () => {
  const body = readBlueoceanVerifierSourceSync();
  assert.ok(body.indexOf('const ads = await adsScreen') > 0);
  assert.ok(body.indexOf('const ads = await adsScreen') < body.indexOf('const kw = await keywordPatentScreen'));
  assert.match(body, /p\.commercialStatus\s*=/);
});
