// tests/blueocean-patent-image-evidence.test.mjs — 图搜证据与真视觉比对（离线，0 积分）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {recordScreenEvidence, collectVisionComparisons} from '../programs/blueocean/patent-image-evidence.mjs';

test('图搜证据：费用按图搜 + 已核法律状态件数算，写失败不抛', () => {
  let captured = null;
  const r = recordScreenEvidence({
    asin: 'B0TEST',
    image: 'img.jpg',
    title: 'Tray',
    risk: {riskLevel: 'high', counts: {blockingCount: 2}, statusLookup: {resolved: 2}, reason: 'x'},
    blockingRows: [{no: 'USD1'}],
    creditPerTool: {patent_search_from_image: 450, patent_request: 150},
    runId: 'r1',
    recordEvidence: (p) => {
      captured = p;
    },
  });
  assert.equal(r.recorded, true);
  assert.equal(captured.cost, 750);
  assert.equal(captured.tool, 'screen_ip_risk');
  assert.equal(captured.args.title, 'Tray');

  const bad = recordScreenEvidence({
    asin: 'B0X',
    image: 'i',
    recordEvidence: () => {
      throw new Error('disk full');
    },
  });
  assert.equal(bad.recorded, false);
  assert.match(bad.error, /disk full/);
});

test('真视觉：没有设计专利或没传比对函数就不调', async () => {
  let called = 0;
  const r = await collectVisionComparisons({
    blocking: [{patentType: 'utility'}],
    visionCompare: async () => {
      called += 1;
    },
  });
  assert.equal(called, 0);
  assert.deepEqual(r.rows, []);
  assert.deepEqual(r.levels, []);
});

test('真视觉：逐件记录可用/不可用/异常，分级只取 A/B/C，最多 3 件', async () => {
  const events = [];
  const r = await collectVisionComparisons({
    asin: 'B0T',
    image: 'prod.jpg',
    productTitle: 'tray',
    blocking: [
      {publicationNo: 'D1', patentType: 'design', photo: 'p1', title: 't1'},
      {publicationNo: 'D2', patentType: 'design', photo: 'p2', title: 't2'},
      {publicationNo: 'D3', patentType: 'design', photo: null},
      {publicationNo: 'D4', patentType: 'design', photo: 'p4'},
      {publicationNo: 'D5', patentType: 'design', photo: 'p5'},
    ],
    visionCompare: async ({patentFigure}) => {
      if (patentFigure === 'p1')
        return {
          available: true,
          similarity: 0.2,
          confidence: 0.9,
          model: 'vlm',
          version: '1',
          costUsd: 0.01,
          sharedFeatures: [],
          differences: [],
        };
      if (patentFigure === 'p2') return {available: false, reason: '图太小'};
      throw new Error('http 500');
    },
    designLevelFromVision: () => 'C',
    recordEvidence: (p) => events.push(p),
    runId: 'r2',
  });
  assert.equal(r.rows.length, 3); // 只取前 3 件设计专利
  assert.equal(r.rows[0].available, true);
  assert.equal(r.rows[0].level, 'C');
  assert.equal(r.rows[1].reason, '图太小');
  assert.equal(r.rows[2].reason, '没有专利附图');
  assert.deepEqual(r.levels, ['C']);
  assert.equal(r.recorded, 1);
  assert.equal(events[0].tool, 'vision_compare');
});

test('真视觉：留痕写失败不影响比对结果', async () => {
  const r = await collectVisionComparisons({
    asin: 'B0T',
    image: 'p',
    blocking: [{publicationNo: 'D1', patentType: 'design', photo: 'f'}],
    visionCompare: async () => ({available: true, model: 'm'}),
    designLevelFromVision: () => 'B',
    recordEvidence: () => {
      throw new Error('disk full');
    },
  });
  assert.equal(r.rows[0].available, true);
  assert.deepEqual(r.levels, ['B']);
  assert.equal(r.recorded, 0);
});
