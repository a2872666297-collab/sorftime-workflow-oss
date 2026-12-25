// tests/blueocean-entry-path.test.mjs — 阶段 4：可行进入路径（画像 + 候选证据，离线）
import test from 'node:test';
import {readBlueoceanSource, readBlueoceanModuleFamily} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {analyzeEntryPath} from '../programs/blueocean/entry-path.mjs';

const profile = (capabilities = {}) => ({
  capabilities: {supplyChain: false, design: false, content: false, certification: false, ...capabilities},
  constraints: {maxWeightKg: 1, moqMax: 200},
  goals: {minMarginPct: 20},
});
const candidate = (o = {}) => ({
  asin: 'B0TEST',
  title: 'Leather journal',
  brand: 'SomeBrand',
  price: 30,
  reviews: 80,
  sales: 300,
  trendYoy: 12,
  account: {sourceFound: true, complete: true, grossMarginPct: 28, quote: {stock: 80, moq: 10}},
  trademark: {exactLive: []},
  ...o,
});

test('默认画像（无供应链、无设计）先走白牌现货自建链接，不默认转售或贴牌', () => {
  const r = analyzeEntryPath({profile: profile(), candidate: candidate()});
  assert.equal(r.primary.route, 'same_listing_own');
  assert.match(r.primary.label, /现货.*自建|自建链接/);
  assert.equal(r.routes.find((x) => x.route === 'resale').status, 'not_ready');
  assert.equal(r.routes.find((x) => x.route === 'private_label').status, 'not_fit');
  assert.equal(r.routes.find((x) => x.route === 'light_modification').status, 'not_fit');
  assert.ok(r.primary.evidenceGaps.some((x) => /授权|商标|不侵权|图/.test(x)));
});

test('有供应链可贴牌；能设计才出现轻度改款；授权明确才允许现有商品转售', () => {
  const r = analyzeEntryPath({
    profile: profile({supplyChain: true, design: true}),
    candidate: candidate({authorization: {resaleConfirmed: true}}),
  });
  assert.equal(r.routes.find((x) => x.route === 'private_label').status, 'possible');
  assert.equal(r.routes.find((x) => x.route === 'light_modification').status, 'possible');
  assert.equal(r.routes.find((x) => x.route === 'resale').status, 'possible');
  assert.ok(['private_label', 'light_modification'].includes(r.primary.route));
});

test('货源/报价未核时进入路径是待核，不假装可以立刻开卖', () => {
  const r = analyzeEntryPath({profile: profile(), candidate: candidate({account: {sourceFound: false}})});
  assert.equal(r.primary.status, 'pending');
  assert.ok(r.primary.evidenceGaps.some((x) => /货源|报价/.test(x)));
});

test('blueocean 把进入路径接到通过硬门的候选并落盘/可报告', async () => {
  const src = await readBlueoceanSource();
  assert.match(src, /analyzeEntryPath/);
  assert.match(src, /entryPath/);
  const report = await readBlueoceanModuleFamily('report.mjs');
  assert.match(report, /entryPath\.summary/);
});
