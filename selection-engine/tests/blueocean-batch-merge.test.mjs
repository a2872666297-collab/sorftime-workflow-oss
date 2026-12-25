// tests/blueocean-batch-merge.test.mjs — 多轮候选合并与出候选率（离线）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mergeCandidates, mergeMarkdown} from '../programs/blueocean/batch-merge.mjs';

const c = (asin, status, margin, net = 0, market = 'Jewelry Trays') => ({
  asin,
  title: `T-${asin}`,
  market,
  queueStatus: status,
  workflowStatus: status === 'passed' ? 'ready' : 'ip_review',
  account: {grossMarginPct: margin, netAfterAd: net},
});

test('多轮合并：同一 ASIN 只留一条，保留更好状态并记录出现轮次', () => {
  const r = mergeCandidates([
    {label: 'A', runDir: 'run-a', credits: 1000, candidates: [c('B01', 'manual', 40), c('B02', 'passed', 30)]},
    {label: 'B', runDir: 'run-b', credits: 1200, candidates: [c('B01', 'passed', 45), c('B03', 'manual', 20)]},
  ]);
  assert.equal(r.merged.length, 3);
  assert.equal(r.stats.totalCredits, 2200);
  assert.equal(r.stats.distinctPassed, 2);
  assert.equal(r.stats.distinctReady, 2);
  const b01 = r.merged.find((m) => m.asin === 'B01');
  assert.equal(b01.best.queueStatus, 'passed');
  assert.deepEqual(b01.rounds, ['A', 'B']);
});

test('状态排序：passed 优先于 manual/paused，同状态按毛利', () => {
  const r = mergeCandidates([
    {label: 'A', runDir: 'a', credits: 1, candidates: [c('X', 'paused', 50), c('Y', 'manual', 20)]},
    {label: 'B', runDir: 'b', credits: 1, candidates: [c('X', 'manual', 30), c('Y', 'manual', 25)]},
  ]);
  assert.equal(r.merged[0].asin, 'X');
  assert.equal(r.merged.find((m) => m.asin === 'X').best.queueStatus, 'manual');
});

test('出候选率：没有合格时给 null，不编造', () => {
  const r = mergeCandidates([{label: 'A', runDir: 'a', credits: 900, candidates: [c('X', 'manual', 10)]}]);
  assert.equal(r.stats.distinctPassed, 0);
  assert.equal(r.stats.creditsPerPassed, null);
  assert.equal(r.stats.roundsPerPassed, null);
  assert.equal(r.stats.creditsPerCandidate, 900);
});

test('markdown 包含每轮明细和出候选率', () => {
  const r = mergeCandidates([
    {label: 'A', runDir: 'a', credits: 1000, candidates: [c('X', 'passed', 30)]},
    {label: 'B', runDir: 'b', credits: 500, candidates: []},
  ]);
  const md = mergeMarkdown(r.merged, r.stats).join('\n');
  assert.match(md, /批量轮次合并结果/);
  assert.match(md, /每 1500 积分 1 个干净候选/);
  assert.match(md, /每轮明细/);
  assert.match(md, /\\| B \\|/);
});

test('干净口径：passed 但报价材质不符不算干净，markdown 标出来', () => {
  const tray = {
    asin: 'B0GLASS',
    title: 'Melted Wine Bottle Serving Tray',
    market: 'Serving Trays',
    queueStatus: 'passed',
    workflowStatus: 'ready',
    account: {grossMarginPct: 45, netAfterAd: 5, quote: {title: '竹木托架托盘'}},
  };
  const r = mergeCandidates([{label: 'A', runDir: 'a', credits: 1000, candidates: [tray]}]);
  assert.equal(r.stats.distinctPassed, 1);
  assert.equal(r.stats.distinctClean, 0);
  assert.equal(r.stats.creditsPerClean, null);
  const md = mergeMarkdown(r.merged, r.stats).join('\n');
  assert.match(md, /报价材质不符/);
});
