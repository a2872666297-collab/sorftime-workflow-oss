// tests/blueocean-vision-apply.test.mjs — 视觉复核结果落账（离线，0 积分）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {applyVisionRows, applyBridgeVision, applyApiVision} from '../programs/blueocean/vision-apply.mjs';

test('批量落账：C 且置信度够才 confirmed，A/B/C 都记分级，unknown 只算调用', () => {
  const stats = {calls: 0, cReviews: 0, failed: 0, tokens: 0};
  const r = applyVisionRows({
    rows: [
      {no: 'USD1', verdict: 'C', confidence: 0.9},
      {no: 'USD2', verdict: 'C', confidence: 0.4},
      {no: 'USD3', verdict: 'B', confidence: 0.8},
      {no: 'USD4', verdict: 'unknown', confidence: null},
      {no: 'USD5', verdict: 'C', confidence: null},
      {},
    ],
    review: {},
    confirmed: new Set(),
    stats,
  });
  assert.equal(r.review.USD1, 'C');
  assert.equal(r.review.USD2, 'C');
  assert.equal(r.review.USD3, 'B');
  assert.equal(r.confirmed.has('USD1'), true);
  assert.equal(r.confirmed.has('USD2'), false);
  assert.equal(r.review.USD5, 'C');
  assert.equal(r.confirmed.has('USD5'), false, '缺置信度的 C 不能 confirmed');
  assert.equal(r.stats.calls, 5);
  assert.equal(r.stats.cReviews, 1);
  assert.equal(r.applied, 1);
});

test('桥接：读 result 文件并落账；文件不存在只记日志不抛错', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vision-bridge-'));
  fs.writeFileSync(
    path.join(dir, 'B0TEST.result.json'),
    JSON.stringify({results: [{no: 'USD9', verdict: 'C', confidence: 0.8}]}),
  );
  const logs = [];
  const r = applyBridgeVision({
    asin: 'B0TEST',
    blocking: [{publicationNo: 'USD9'}],
    stats: {calls: 0},
    dir,
    log: (m) => logs.push(m),
  });
  assert.equal(r.found, true);
  assert.equal(r.review.USD9, 'C');
  assert.equal(r.confirmed.has('USD9'), true);
  assert.equal(r.rows.length, 1, '桥接结果要回传给流程写 visionReview');
  assert.equal(r.rows[0].no, 'USD9');
  assert.equal(r.rows[0].confidence, 0.8);
  assert.ok(logs.some((m) => m.includes('读了 1 件结果')));

  const miss = applyBridgeVision({
    asin: 'B0MISS',
    blocking: [{publicationNo: 'USD8'}],
    stats: {},
    dir,
    log: (m) => logs.push(m),
  });
  assert.equal(miss.found, false);
  assert.ok(logs.some((m) => m.includes('没找到')));
});

test('API：只对没确认的命中调视觉，结果和 token 记账', async () => {
  const calls = [];
  const fake = async ({patentImage}) => {
    calls.push(patentImage);
    return {model: 'vlm-1', verdict: {verdict: 'C', confidence: 0.9}, usage: {total_tokens: 11}};
  };
  const r = await applyApiVision({
    asin: 'B0TEST',
    blocking: [
      {publicationNo: 'USD1', photo: 'p1'},
      {publicationNo: 'USD2', photo: 'p2'},
    ],
    productImage: 'prod.jpg',
    productTitle: 'tray',
    review: {USD2: 'C'},
    confirmed: new Set(['USD2']),
    stats: {calls: 0, tokens: 0, cReviews: 0},
    config: {url: 'x', model: 'vlm-1'},
    callVision: fake,
  });
  assert.deepEqual(calls, ['p1']);
  assert.equal(r.review.USD1, 'C');
  assert.equal(r.confirmed.has('USD1'), true);
  assert.equal(r.stats.calls, 1);
  assert.equal(r.stats.tokens, 11);
  assert.equal(r.stats.cReviews, 1);
  assert.equal(r.visionRows.length, 1);
});

test('API：置信度不够不 confirmed，也不漏记分级；调用失败计入 failed', async () => {
  const low = await applyApiVision({
    asin: 'B0LOW',
    blocking: [{publicationNo: 'USD1', photo: 'p'}],
    productImage: 'prod',
    config: {url: 'x', model: 'm'},
    callVision: async () => ({model: 'm', verdict: {verdict: 'C', confidence: 0.5}}),
    stats: {},
  });
  assert.equal(low.review.USD1, 'C');
  assert.equal(low.confirmed.has('USD1'), false);
  assert.equal(low.stats.cReviews, 0);

  const logs = [];
  const bad = await applyApiVision({
    asin: 'B0BAD',
    blocking: [{publicationNo: 'USD1', photo: 'p'}],
    productImage: 'prod',
    config: {url: 'x', model: 'm'},
    callVision: async () => {
      throw new Error('http 500');
    },
    stats: {},
    log: (m) => logs.push(m),
  });
  assert.equal(bad.stats.failed, 1);
  assert.equal(bad.visionRows.length, 1);
  assert.equal(bad.visionRows[0].no, 'USD1');
  assert.equal(bad.visionRows[0].verdict, 'unknown');
  assert.match(bad.visionRows[0].error, /http 500/);
  assert.ok(logs.some((m) => m.includes('失败')));
});
