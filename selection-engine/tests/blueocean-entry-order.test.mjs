// blueocean-entry-order.test.mjs — 入口候选的付费顺序回归：子体月销（10 积分/次）必须在
// 经济预检、同款焊死这些更便宜的门之后（2026-12-26 积分审计 T3）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const src = readFileSync(
  fileURLToPath(new URL('../programs/blueocean/run-entry-candidate.mjs', import.meta.url)),
  'utf8',
);

test('入口候选顺序：先取流量词 → 广告/经济预检/同款焊死 → 才查子体月销 → 趋势', () => {
  const iTraffic = src.indexOf('fetchEntryTrafficTerms(');
  const iAd = src.indexOf('runAdAndSameGoodsChecks(');
  const iChild = src.indexOf('fetchEntryChildSales(');
  const iTrend = src.indexOf('fetchEntryTrendAndSeason(');
  assert.ok(iTraffic >= 0 && iAd >= 0 && iChild >= 0 && iTrend >= 0, '四个步骤都要在');
  assert.ok(iTraffic < iAd, '流量词要先给广告账/经济预检用');
  assert.ok(iAd < iChild, '子体月销必须排在经济预检/同款焊死之后，不能先花这笔钱');
  assert.ok(iChild < iTrend, '子体月销在单品走势之前（与拆分前一致）');
  assert.equal(src.includes('fetchChildSalesAndTraffic('), false, '不再直接用旧合并步骤（顺序会回到子体月销在前）');
});

test('run-entry-helpers 保留旧合并导出供兼容，且内部顺序仍是旧的（子体月销 → 流量词）', () => {
  const h = readFileSync(
    fileURLToPath(new URL('../programs/blueocean/run-entry-helpers.mjs', import.meta.url)),
    'utf8',
  );
  const i = h.indexOf('export async function fetchChildSalesAndTraffic');
  assert.ok(i > 0);
  const body = h.slice(i, i + 400);
  assert.ok(body.indexOf('fetchEntryChildSales(') < body.indexOf('fetchEntryTrafficTerms('), '兼容口径行为不变');
});
