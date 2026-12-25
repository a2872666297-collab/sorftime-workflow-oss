import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compareRuns} from '../programs/blueocean/compare-runs.mjs';

test('跨轮对账：重复出现的 ASIN 合并、状态/广告/库存漂移能标出来', () => {
  const runs = [
    {
      label: 'r1',
      candidates: [
        {
          asin: 'A1',
          title: 'x',
          queueStatus: 'passed',
          workflowStatus: 'ready',
          account: {grossMarginPct: 40, quote: {stock: 100}},
          adBill: {level: 'ok'},
          patentImage: {allBlocking: [{no: 'USD1'}]},
        },
        {asin: 'A2', title: 'y', queueStatus: 'manual', account: {quote: {stock: 0}}, adBill: {level: 'unknown'}},
      ],
    },
    {
      label: 'r2',
      candidates: [
        {
          asin: 'A1',
          title: 'x',
          queueStatus: 'manual',
          workflowStatus: 'ready_supply_pending',
          account: {grossMarginPct: 40, quote: {stock: 0}},
          adBill: {level: 'unknown'},
          patentImage: {allBlocking: [{no: 'USD1'}, {no: 'USD2'}]},
        },
        {asin: 'A2', title: 'y', queueStatus: 'manual', account: {quote: {stock: 0}}, adBill: {level: 'ok'}},
      ],
    },
  ];
  const r = compareRuns(runs);
  assert.equal(r.candidates, 2);
  const a1 = r.rows.find((x) => x.asin === 'A1');
  assert.equal(a1.times, 2);
  assert.ok(a1.variability.some((v) => v.includes('状态漂移')));
  assert.ok(a1.variability.some((v) => v.includes('库存')));
  const a2 = r.rows.find((x) => x.asin === 'A2');
  assert.ok(a2.variability.some((v) => v.includes('广告数据')));
});
