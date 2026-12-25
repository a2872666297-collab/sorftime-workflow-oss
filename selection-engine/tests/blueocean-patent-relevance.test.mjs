// tests/blueocean-patent-relevance.test.mjs — 关键词专利 AI 相关性复核（2026-12-18，离线，0 积分）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildPatentRelevanceInput,
  patentRelevanceMap,
  summarizePatentRelevance,
  patentLegalVerdict,
  keywordPatentNoRelevantReason,
  PATENT_AI_VERDICTS,
} from '../programs/blueocean/screening.mjs';
import {classifyLegalStatus} from '../compliance/ip-check.mjs';
import {TASKS} from '../local/tasks.mjs';
import {writeBridgeRequest} from '../programs/blueocean/vision-apply.mjs';

const rawOf = (rows) => ({
  data: rows.map((r) => ({publication_no: r.no, title: r.title, publication_date: r.date ?? '2020-01-01'})),
});

test('patent-relevance 任务已登记，只认 same/related/unrelated 三档', () => {
  const task = TASKS['patent-relevance'];
  assert.ok(task, '任务必须登记');
  const input = {product: 'The Coaster Library', hits: [{id: 1, title: 'Coaster'}]};
  const ok = task.validate({items: [{id: 1, verdict: 'related', reason: '杯垫相关但不是同一产品'}]}, input);
  assert.equal(ok.ok, true);
  assert.equal(ok.value.items[0].verdict, 'related');
  const bad = task.validate({items: [{id: 1, verdict: 'safe', reason: 'x'}]}, input);
  assert.equal(bad.ok, false);
  const tooLong = task.validate({items: [{id: 1, verdict: 'related', reason: '很'.repeat(31)}]}, input);
  assert.equal(tooLong.ok, false, '理由超过 30 字要拒');
  assert.deepEqual([...PATENT_AI_VERDICTS], ['same', 'related', 'unrelated']);
});

test('输入只带有标题的命中，编号按位置；回包按公开号贴回', () => {
  const hits = [
    {publicationNo: 'US1', title: 'Compact disc coaster'},
    {publicationNo: 'US2', title: '   '},
    {publicationNo: 'US3', title: 'Wooden coaster set'},
  ];
  const prepared = buildPatentRelevanceInput('Wooden coaster set', hits);
  assert.deepEqual(
    prepared.input.hits.map((x) => x.id),
    [1, 2],
  );
  const map = patentRelevanceMap(
    {
      ok: true,
      value: {
        items: [
          {id: 1, verdict: 'unrelated', reason: '光盘用品'},
          {id: 2, verdict: 'same', reason: '木质杯垫'},
        ],
      },
    },
    prepared.byId,
  );
  assert.equal(map.US1.verdict, 'unrelated');
  assert.equal(map.US3.verdict, 'same');
  const summary = summarizePatentRelevance({byId: prepared.byId, map, hits});
  assert.equal(summary.applied, true);
  assert.equal(summary.judged, 2);
  assert.equal(summary.related + summary.same + summary.unrelated, 2);
  assert.ok(
    summary.rows.every((r) => r.no !== 'US1'),
    '无关的不留明细，只计数',
  );
});

test('AI 判相关且已核实过期：不核无关命中、不再挂弱相关备注', async () => {
  const raw = rawOf([
    {no: 'US5823334A', title: 'Compact disc high friction bottom coaster'},
    {no: 'US8983088B2', title: 'Set of interactive coasters'},
    {no: 'US9999999B2', title: 'Robot fleet management'},
  ]);
  const relevanceByNo = {
    US5823334A: {verdict: 'related', reason: '光盘杯垫，不同产品'},
    US8983088B2: {verdict: 'related', reason: '互动杯垫，不同产品'},
    US9999999B2: {verdict: 'unrelated', reason: '机器人，无关'},
  };
  const calls = [];
  const v = await patentLegalVerdict(raw, {
    maxLookups: 3,
    productTitle: 'The Coaster Library',
    relevanceByNo,
    statusOf: async (no) => {
      calls.push(no);
      return {ok: true, legalStatus: classifyLegalStatus(1)}; // 过期
    },
  });
  assert.deepEqual(calls.sort(), ['US5823334A', 'US8983088B2'], '无关命中不花钱');
  assert.equal(v.blocked, false);
  assert.equal(v.weakHits, 0, '已核实过期的相关命中不再挂备注');
  assert.equal(v.strongPending, 0);
  assert.equal(v.riskLevel, 'low');
  assert.equal(v.aiRelevance.unrelated, 1);
  assert.equal(v.relevantHits, 2);
});

test('AI 判同品且在权：只核相关命中并硬拦', async () => {
  const raw = rawOf([
    {no: 'US1000A1', title: 'Wooden coaster set with book design', date: '2024-01-01'},
    {no: 'US2000A1', title: 'Garden hose reel', date: '2024-02-01'},
  ]);
  const calls = [];
  const v = await patentLegalVerdict(raw, {
    maxLookups: 3,
    productTitle: 'Wooden coaster set',
    relevanceByNo: {
      US1000A1: {verdict: 'same', reason: '同为木质杯垫'},
      US2000A1: {verdict: 'unrelated', reason: '园艺水管'},
    },
    statusOf: async (no) => {
      calls.push(no);
      return {ok: true, legalStatus: classifyLegalStatus(2)}; // 有效
    },
  });
  assert.deepEqual(calls, ['US1000A1']);
  assert.equal(v.blocked, true);
  assert.equal(v.riskLevel, 'high');
  assert.equal(v.strongBlockingUtility, 1);
});

test('AI 判相关但在权：不硬拦，留弱相关备注', async () => {
  const raw = rawOf([{no: 'US3000B2', title: 'Drinking coaster with grooves'}]);
  const v = await patentLegalVerdict(raw, {
    maxLookups: 1,
    productTitle: 'Wooden coaster set',
    relevanceByNo: {US3000B2: {verdict: 'related', reason: '相邻品类'}},
    statusOf: async () => ({ok: true, legalStatus: classifyLegalStatus(2)}),
  });
  assert.equal(v.blocked, false);
  assert.equal(v.riskLevel, 'medium');
  assert.equal(v.weakHits, 1);
  assert.equal(v.weakSamples[0].status, 'blocking');
});

test('AI 没覆盖到的命中退回标题实词口径：强相关仍核，弱相关只留备注', async () => {
  const raw = rawOf([
    {no: 'US4000A1', title: 'Wooden coaster holder set', date: '2024-01-01'},
    {no: 'US5000A1', title: 'Coaster', date: '2020-01-01'},
    {no: 'US6000A1', title: 'Wooden coaster holder set', date: '2023-01-01'},
  ]);
  const calls = [];
  const v = await patentLegalVerdict(raw, {
    maxLookups: 3,
    productTitle: 'Wooden coaster holder set',
    relevanceByNo: {US4000A1: {verdict: 'unrelated', reason: '误判示例'}},
    statusOf: async (no) => {
      calls.push(no);
      return {ok: true, legalStatus: classifyLegalStatus(1)};
    },
  });
  assert.ok(!calls.includes('US4000A1'), 'AI 判无关的不核');
  assert.ok(!calls.includes('US5000A1'), '没判到的实词弱相关只留备注，不花钱核');
  assert.ok(calls.includes('US6000A1'), '没判到的实词强相关按旧口径仍核');
  assert.equal(v.weakHits, 1, '没判到的弱相关仍计入备注');
  assert.equal(v.aiRelevance.judged, 1);
});

test('AI 全部判无关：不为无关命中花法律状态钱，也不把“在权”当成本品风险', async () => {
  const raw = rawOf([
    {no: 'US7000A1', title: 'Robot fleet management'},
    {no: 'US8000A1', title: 'Garden hose reel'},
  ]);
  const calls = [];
  const v = await patentLegalVerdict(raw, {
    maxLookups: 3,
    productTitle: 'The Coaster Library',
    relevanceByNo: {
      US7000A1: {verdict: 'unrelated', reason: '机器人无关'},
      US8000A1: {verdict: 'unrelated', reason: '水管无关'},
    },
    statusOf: async (no) => {
      calls.push(no);
      return {ok: true, legalStatus: classifyLegalStatus(2)};
    },
  });
  assert.equal(calls.length, 0, '标题已判无关，再查它是不是在权既不能证明相关，也只会白花积分');
  assert.equal(v.relevantHits, 0);
  assert.equal(v.blocked, false);
  assert.equal(v.riskLevel, 'unknown', '没有相关命中就只能说未检出，不能说低风险');
  assert.equal(v.verified, 0);
  assert.equal(v.unrelatedLookups, 0);
  assert.equal(v.unrelatedBlocking, 0);
  assert.equal(v.unrelatedExpired, 0);
  assert.deepEqual(v.unrelatedRows, []);
  const note = keywordPatentNoRelevantReason(v);
  assert.match(note, /关键词命中 2 条.*无相关命中/);
  assert.match(note, /本轮数据未发现相关专利/);
  assert.match(note, /不保证没有漏检/);
  assert.match(note, /不是法律意见/);
  assert.doesNotMatch(note, /证据缺口|没查清|待人工/);
  assert.equal(keywordPatentNoRelevantReason({hits: 3, relevantHits: 3}), null);
  assert.equal(keywordPatentNoRelevantReason({hits: 0, relevantHits: 0}), null);
  const legacy = keywordPatentNoRelevantReason({
    hits: 30,
    relevantHits: 0,
    verified: 3,
    unrelatedLookups: 3,
    unrelatedBlocking: 2,
  });
  assert.match(legacy, /旧规则曾抽核无关命中 3 件.*其中法律在权 2 件.*费用已发生/);
  assert.match(legacy, /不采信、不扣级/);
});

test('相关命中超过可核件数：真实 patentLegalVerdict 只调 maxLookups 次状态，剩余记 strongPending', async () => {
  const rows = Array.from({length: 6}, (_, i) => ({
    no: `US90${i}0A1`,
    title: `Wooden coaster holder set version ${i}`,
    date: `202${i}-01-01`,
  }));
  const relevanceByNo = Object.fromEntries(rows.map((r) => [r.no, {verdict: 'same', reason: '同类木质杯垫'}]));
  const calls = [];
  const v = await patentLegalVerdict(rawOf(rows), {
    maxLookups: 3,
    productTitle: 'Wooden coaster holder set',
    relevanceByNo,
    statusOf: async (no) => {
      calls.push(no);
      return {ok: true, legalStatus: classifyLegalStatus(1)};
    },
  });
  assert.equal(calls.length, 3, '超过可核件数也先核本轮允许的 3 件，不再一件都不核');
  assert.equal(v.verified, 3);
  assert.equal(v.strongPending, 3, '剩余 3 件按未核记，不冒充全核完');
  assert.equal(v.blocked, false);
});

test('法律状态核验不设默认件数：maxLookups=Infinity 时 9 条相关命中全部核完，剩 0 条', async () => {
  const rows = Array.from({length: 9}, (_, i) => ({
    no: `US91${i}0A1`,
    title: `Wooden coaster holder set version ${i}`,
    date: `202${i}-01-01`,
  }));
  const relevanceByNo = Object.fromEntries(rows.map((r) => [r.no, {verdict: 'same', reason: '同类木质杯垫'}]));
  const calls = [];
  const v = await patentLegalVerdict(rawOf(rows), {
    maxLookups: Number.POSITIVE_INFINITY,
    productTitle: 'Wooden coaster holder set',
    relevanceByNo,
    statusOf: async (no) => {
      calls.push(no);
      return {ok: true, legalStatus: classifyLegalStatus(1)};
    },
  });
  assert.equal(calls.length, 9, '不再默认只核前 3 件');
  assert.equal(v.verified, 9);
  assert.equal(v.strongPending, 0);
  assert.equal(v.weakPending, 0);
  assert.equal(v.blocked, false);
});

test('续跑补核复用已付费状态：旧 lookedUp 的公告号不再调 patent_request，只核剩余', async () => {
  const rows = [
    {no: 'USOLD0001A1', title: 'Wooden coaster holder'},
    {no: 'USNEW0002A1', title: 'Wooden coaster holder'},
  ];
  const calls = [];
  const v = await patentLegalVerdict(rawOf(rows), {
    maxLookups: Number.POSITIVE_INFINITY,
    productTitle: 'Wooden coaster holder',
    relevanceByNo: {
      USOLD0001A1: {verdict: 'same', reason: '同款'},
      USNEW0002A1: {verdict: 'same', reason: '同款'},
    },
    knownLookups: [
      {
        no: 'USOLD0001A1',
        status: 'expired',
        patentType: 'utility',
        legalStatus: classifyLegalStatus(1),
        lookupBasis: 'relevant',
      },
    ],
    statusOf: async (no) => {
      calls.push(no);
      return {ok: true, legalStatus: classifyLegalStatus(1)};
    },
  });
  assert.deepEqual(calls, ['USNEW0002A1'], '已经核过的 USOLD0001A1 不能再花钱');
  assert.equal(v.verified, 2, '旧核验也算在已核件数里');
  assert.equal(v.lookedUp[0].reused, true);
  assert.equal(v.strongPending, 0);
});

test('桥接请求包：没有结果文件时写 request，已有结果不覆盖', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vision-req-'));
  const blocking = [{publicationNo: 'USD1', title: 'Cup', photo: 'https://img/1.png', similarity: 50}];
  assert.equal(
    writeBridgeRequest({asin: 'B0TEST', productImage: 'https://img/p.jpg', productTitle: 'Coaster', blocking, dir}),
    true,
  );
  const req = JSON.parse(fs.readFileSync(path.join(dir, 'B0TEST.request.json'), 'utf8'));
  assert.equal(req.patents[0].no, 'USD1');
  assert.equal(req.results[0].verdict, 'unknown');
  fs.writeFileSync(path.join(dir, 'B0TEST.result.json'), JSON.stringify({asin: 'B0TEST', results: []}));
  assert.equal(
    writeBridgeRequest({asin: 'B0TEST', productImage: 'https://img/p.jpg', blocking, dir}),
    false,
    '已有结果文件就不覆盖',
  );
  assert.equal(writeBridgeRequest({asin: 'B0NONE', productImage: 'https://img/p.jpg', blocking: [], dir}), false);
  fs.rmSync(dir, {recursive: true, force: true});
});
