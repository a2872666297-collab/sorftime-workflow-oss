// report-completion.test.mjs — "半成品不许被当成成品读"（2026-12-01）
//
// 钉五件事：
//   1. 撞上限/深挖没跑完 → 报告头和正文都要标"本轮没跑完 + 原因"；
//   2. 没开 --spread → 说清"没有分档/试水清单"，别让人以为没品；
//   3. 复用缓存 → 说清"没重新取数"；
//   4. 分层表带成本口径，并把"相似品估算"的口径提醒写出来；
//   5. 两个 renderer 的关键数字必须一致（主力数不能一个说 2 一个说 3）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv} from './_offline.mjs';

const tmp = offlineEnv();
const {renderMd} = await import('../programs/select/report.mjs');
const {buildOnePage} = await import('../programs/select/one-page.mjs');
const budget = await import('../platforms/core/budget.mjs');

function baseReport(over = {}) {
  return {
    meta: {
      title: '蓝海选品（Fake）',
      day: '2026-12-01',
      flowNote: '选类目 → 拉榜 → 判品',
      selfcheck: false,
      labels: {id: 'ASIN', fulfillment: 'FBA', currency: '$'},
      boardNote: '榜口径',
      rankNote: '名次口径',
      sourceLabel: '畅销榜',
      sourceNote: '月度口径',
      settings: {showRows: 20, deep: 15, spread: true},
      seed: 'completion-test',
      directions: ['desk organizer'],
      directionsUsed: ['desk organizer'],
      categories: {total: 1, blacklisted: 0},
      salesPaging: 'paged',
      callsUsed: 220,
      callsFailed: 0,
      creditBefore: 0,
      creditAfter: 0,
    },
    summary: {
      markets: 1,
      candidateMarkets: 1,
      rows: 10,
      byVerdict: {可做: 2, 待核: 0, 不做: 0},
      unseen: 2,
      afterDeep: {},
    },
    picklist: [],
    markets: [],
    blacklisted: [],
    loose: [],
    rescued: [],
    failedDirections: [],
    passed: [],
    candidates: [],
    finalists: [],
    trialPlan: null,
    local: {used: false, reason: '--no-local', stats: {byTask: {}}},
    limitations: ['口径说明'],
    ...over,
  };
}

const planRow = (id, basis = 'same-offer') => ({
  id,
  market: 'Desk Organizers',
  gapPt: 33.2,
  capitalUsd: 120,
  costBasis: basis,
  marginPct: 58,
});
// 精铺方案区块只在这个开关打开时渲染（report.vertical.enabled）
const verticalOn = {enabled: true, chosen: 'Desk Storage', categories: 3, reasons: ['测试用'], alternates: []};

test('没跑完：报告头和正文都标"本轮没跑完"并列出原因', () => {
  const report = baseReport();
  report.meta.completion = {
    status: 'partial',
    reasons: ['撞到调用上限 220 次，后面的步骤被截断'],
    calls: 220,
    maxCalls: 220,
  };
  const text = renderMd(report);
  assert.match(text, /⚠️ \*\*本轮没跑完\*\*/);
  assert.match(text, /撞到调用上限 220 次/);
  const page = buildOnePage({report, stats: {calls: 220}, day: '2026-12-01'});
  assert.match(page, /本轮没跑完/);
  assert.equal(tmp.length > 0, true);
});

test('没开精铺模式：说清没有分档/试水清单，别让人以为没品', () => {
  const report = baseReport();
  report.meta.spread = false;
  report.meta.settings.spread = false;
  const text = renderMd(report);
  assert.match(text, /没开精铺模式/);
  assert.match(text, /没有资金分档与试水清单/);
});

test('复用缓存：写明"没重新取数"，两个 renderer 都要有', () => {
  const report = baseReport();
  report.meta.cache = {hits: 42, misses: 3};
  const text = renderMd(report);
  assert.match(text, /复用缓存\*\* 42 个响应/);
  const page = buildOnePage({report, stats: {calls: 5}});
  assert.match(page, /复用缓存 \*\*42\*\* 个响应/);
});

test('分层表带成本口径，并把"相似品估算偏乐观"说出来', () => {
  const report = baseReport();
  report.trialPlan = {
    main: [planRow('A1', 'same-offer'), planRow('A2', 'similar-estimate')],
    trial: [],
    watch: [],
    target: 15,
    capitalCapUsd: 500,
    shortfall: 13,
  };
  report.vertical = verticalOn;
  const text = renderMd(report);
  assert.match(text, /成本口径/);
  assert.match(text, /同款报价/);
  assert.match(text, /相似品估算/);
  assert.match(text, /毛利会偏乐观/);
});

test('专利官方核对没开时明说"别当已核实"', () => {
  const report = baseReport();
  report.patentScreen = {enabled: true, attempted: 3, screened: 3, withHits: 1, officialLookups: 0, ok: true};
  const text = renderMd(report);
  assert.match(text, /本轮没开/);
  assert.match(text, /别当已核实/);
});

test('两个 renderer 的关键数字必须一致（主力/试款数量）', () => {
  const report = baseReport();
  report.trialPlan = {
    main: [planRow('A1'), planRow('A2')],
    trial: [planRow('A3')],
    watch: [],
    target: 15,
    capitalCapUsd: 500,
    shortfall: 12,
  };
  report.vertical = verticalOn;
  const text = renderMd(report);
  const page = buildOnePage({report, stats: {calls: 100}, day: '2026-12-01'});
  for (const n of ['主力 2 个', '试款 1 个']) {
    assert.ok(text.includes(n), `完整报告缺「${n}」`);
    assert.ok(page.includes(n), `一页版缺「${n}」`);
  }
  assert.match(page, /能直接上手 3 个/);
});

test('按平台分档估算积分：Amazon 与非 Amazon 不同，缺平台退回 5', () => {
  assert.equal(budget.creditPerCallFor('amazon'), 6);
  assert.equal(budget.creditPerCallFor('shopee'), 2);
  assert.equal(budget.creditPerCallFor(null), budget.CREDIT_PER_CALL_ESTIMATE);
  assert.equal(budget.estimateCredits(100, {platform: 'amazon'}), 600);
  assert.equal(budget.estimateCredits(100, {platform: 'shopee'}), 200);
  assert.equal(budget.estimateCredits(100), 500);
});
