// blueocean-entry-policy-report.test.mjs — 入口策略在初始 md / 回写 md / report.html 都要显示（2026-12-19 复评补，离线）
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {renderBlueoceanMarkdown} from '../programs/blueocean/markdown.mjs';
import {buildBlueoceanModel} from '../programs/html-report.mjs';
import {renderHtml} from '../programs/html-report.mjs';

const entryPolicy = {
  source: 'agent',
  model: 'stub-model',
  summary: '团队+工厂+认证+老手，按能力放宽',
  gates: [
    {key: 'ageMaxMonths', label: '上架月数', mode: 'soft', value: 36, ceiling: 48, reason: '老手能打老品'},
    {key: 'maxVariationCount', label: '变体数', mode: 'hard', value: 10, ceiling: 20, reason: '有工厂能备变体'},
    {key: 'certification', label: '认证', mode: 'soft', value: false, ceiling: 'soft', reason: '能做认证'},
    {
      key: 'priceBand',
      label: '售价带',
      mode: 'hard',
      value: {min: 15, max: 80},
      ceiling: {min: 15, max: 80},
      reason: '能改款抬价',
    },
    {
      key: 'salesBand',
      label: '月销带',
      mode: 'soft',
      value: {min: 50, max: 6000},
      ceiling: {min: 50, max: 6000},
      reason: '工厂能接量',
    },
  ],
  adjustments: [{key: 'ageMaxMonths', label: '上架月数', mode: 'soft', value: 36, reason: '老手能打老品'}],
  rejected: [{key: 'priceBand', label: '售价带', reason: '超过上限'}],
};

function resultWithPolicy() {
  return {
    generatedAt: '2026-12-19T00:00:00.000Z',
    directions: ['cat bed'],
    inputs: {},
    gates: {},
    passedMarkets: [],
    blockedMarkets: [],
    profile: {
      site: 'US',
      capabilities: {supplyChain: true, design: true, content: false, certification: true},
      experience: 'pro',
      risk: 'conservative',
      constraints: {maxWeightKg: 2, moqMax: 1000, noCertification: false, maxVariationCount: 3},
      goals: {minMarginPct: 20},
      test: {units: 100, days: 21, stopSellThroughPct: 30},
      preferences: {},
      budget: {firstOrderCny: 300000, adCny: 2000},
      taboos: [],
      allowedTaboos: [],
    },
    policy: {
      outputMode: 'list',
      minMarginPct: 20,
      maxVariationCount: 10,
      dropCertRequired: false,
      priceMin: 15,
      priceMax: 80,
      salesMin: 50,
      salesMax: 6000,
      ageMaxMonths: 36,
      entryGateModes: {
        ageMaxMonths: 'soft',
        maxVariationCount: 'hard',
        certification: 'soft',
        priceBand: 'hard',
        salesBand: 'soft',
      },
    },
    entryPolicy,
    profileAssumptions: [],
    picks: [],
    passed: [],
    blocked: [],
    candidates: [],
    drops: [],
    funnel: {},
    calls: 10,
    credits: 20,
  };
}

test('初始 md（run-report 与回写 renderBlueoceanMarkdown）都渲染画像入口门槛表', () => {
  const md = renderBlueoceanMarkdown(resultWithPolicy());
  assert.match(md, /### 画像入口门槛（本轮按画像定）/);
  assert.match(md, /来源：本地\/云端策略 agent（stub-model）/);
  assert.match(md, /老手能打老品/);
  assert.match(md, /软门槛（打标签\+排序靠后，不淘汰）/);
  assert.match(md, /驳回 1 条/);
  const rr = readFileSync(
    fileURLToPath(new URL('../programs/blueocean/run-report-intro.mjs', import.meta.url)),
    'utf8',
  );
  assert.match(rr, /entryPolicyLines\(\{entryPolicy: ENTRY_POLICY/);
  const wb = readFileSync(fileURLToPath(new URL('../programs/blueocean/writeback.mjs', import.meta.url)), 'utf8');
  assert.match(wb, /renderBlueoceanMarkdown\(/);
  assert.match(wb, /writeHtmlReport\(/);
});

test('report.html 模型与渲染包含画像入口门槛表、来源、阈值和理由', () => {
  const model = buildBlueoceanModel(resultWithPolicy());
  const table = model.tables.find((t) => t.title === '画像入口门槛（本轮按画像定）');
  assert.ok(table, 'buildBlueoceanModel 要生成入口门槛表');
  assert.deepEqual(table.headers, ['门槛', '模式', '阈值', '为什么']);
  assert.equal(table.rows.length, 5);
  assert.ok(
    table.rows.some((r) => r[0] === '上架月数' && r[1].includes('软门槛') && r[2] === '36' && r[3].includes('老手')),
  );
  assert.ok(table.rows.some((r) => r[0] === '售价带' && r[2] === '15–80'));
  assert.match(table.note, /来源：本地\/云端策略 agent（stub-model）/);
  assert.match(table.note, /驳回 1 条/);
  assert.ok(model.plain.some((line) => /入口门槛由策略 agent/.test(line)));
  const html = renderHtml(model);
  assert.match(html, /画像入口门槛（本轮按画像定）/);
  assert.match(html, /老手能打老品/);
  assert.match(html, /本地\/云端策略 agent（stub-model）/);
  assert.match(html, /15–80/);
});
