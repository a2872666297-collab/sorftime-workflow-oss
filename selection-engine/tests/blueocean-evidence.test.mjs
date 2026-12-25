// PR-A：证据账本的存取、去重、时效。离线测试，不碰真实目录。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {
  recordEvidence,
  findEvidence,
  evidenceKey,
  evidenceSummary,
  evidenceDir,
  freshnessDaysFor,
} from '../programs/blueocean/evidence.mjs';

const tmp = () => fs.mkdtempSync(join(os.tmpdir(), 'dsh-evidence-'));

test('证据键：参数顺序不影响 key', () => {
  assert.equal(evidenceKey('t', {a: 1, b: 2}), evidenceKey('t', {b: 2, a: 1}));
  assert.notEqual(evidenceKey('t', {a: 1}), evidenceKey('t', {a: 2}));
});

test('记录后能查回，且 raw 按内容去重', () => {
  const root = tmp();
  const args = {keyword: 'magnetic hook', country: ['US']};
  const r1 = recordEvidence({
    asin: 'B0TEST0001',
    tool: 'patent_search_from_keyword',
    args,
    response: {data: [{publication_no: 'USD1'}]},
    cost: 60,
    root,
  });
  assert.equal(r1.reused, false);
  const r2 = recordEvidence({
    asin: 'B0TEST0001',
    tool: 'patent_search_from_keyword',
    args,
    response: {data: [{publication_no: 'USD1'}]},
    cost: 60,
    root,
  });
  assert.equal(r2.reused, true, '同样内容复用 raw，不再写第二份');
  assert.equal(r1.rawPath, r2.rawPath);
  const hit = findEvidence({asin: 'B0TEST0001', tool: 'patent_search_from_keyword', args, root});
  assert.equal(hit.found, true);
  assert.equal(hit.fresh, true);
  assert.equal(hit.response.data[0].publication_no, 'USD1');
  const s = evidenceSummary('B0TEST0001', {root});
  assert.equal(s.calls, 2);
  assert.equal(s.cost, 120);
  assert.equal(s.tools.patent_search_from_keyword, 2);
});

test('同 key 不同响应：另存一份，不覆盖旧证据', () => {
  const root = tmp();
  const args = {publication_no: 'USD2'};
  const a = recordEvidence({
    asin: 'B0TEST0002',
    tool: 'patent_request',
    args,
    response: {data: {legal_status: 2}},
    cost: 150,
    root,
  });
  const b = recordEvidence({
    asin: 'B0TEST0002',
    tool: 'patent_request',
    args,
    response: {data: {legal_status: 1}},
    cost: 150,
    root,
  });
  assert.equal(a.reused, false);
  assert.equal(b.reused, false);
  assert.notEqual(a.rawPath, b.rawPath);
  // 查回的是最后一条
  const hit = findEvidence({asin: 'B0TEST0002', tool: 'patent_request', args, root});
  assert.equal(hit.response.data.legal_status, 1);
});

test('时效：法律状态 7 天、专利文本 30 天；过期不算 fresh', () => {
  const root = tmp();
  const old = new Date(Date.now() - 10 * 864e5);
  recordEvidence({
    asin: 'B0TEST0003',
    tool: 'patent_request',
    args: {publication_no: 'USD3'},
    response: {data: {}},
    cost: 150,
    at: old,
    root,
  });
  recordEvidence({
    asin: 'B0TEST0003',
    tool: 'patent_search_from_keyword',
    args: {keyword: 'x'},
    response: {data: []},
    cost: 60,
    at: old,
    root,
  });
  const legal = findEvidence({asin: 'B0TEST0003', tool: 'patent_request', args: {publication_no: 'USD3'}, root});
  const text = findEvidence({asin: 'B0TEST0003', tool: 'patent_search_from_keyword', args: {keyword: 'x'}, root});
  assert.equal(legal.fresh, false, '10 天前的法律状态要重核');
  assert.equal(text.fresh, true, '10 天前的专利文本还在 30 天内');
});

test('没有账本 / 没有匹配：found=false，不抛错', () => {
  const root = tmp();
  assert.equal(findEvidence({asin: 'B0NONE', tool: 'x', args: {}, root}).found, false);
  recordEvidence({asin: 'B0NONE', tool: 'x', args: {a: 1}, response: {}, root});
  assert.equal(findEvidence({asin: 'B0NONE', tool: 'y', args: {}, root}).found, false);
});

test('目录按 ASIN 隔离，脏字符被替换', () => {
  const root = tmp();
  const d = evidenceDir('../bad asin', {root});
  assert.ok(d.startsWith(root));
  assert.ok(!d.includes('..'));
});

test('广告账 7 天时效：过期不复用，7 天内可复用；unknown 不写缓存由调用方保证', () => {
  assert.equal(freshnessDaysFor('ad_bill'), 7);
  assert.equal(freshnessDaysFor('patent_request'), 7);
  assert.equal(freshnessDaysFor('claims_pdf'), 30);
  const root = tmp();
  const args = {asin: 'B0TESTAD', site: 'US'};
  const old = new Date(Date.now() - 8 * 864e5);
  recordEvidence({
    asin: 'B0TESTAD',
    tool: 'ad_bill',
    args,
    response: {level: 'ok', blendedCostPerAdOrder: 3},
    at: old,
    root,
  });
  const stale = findEvidence({asin: 'B0TESTAD', tool: 'ad_bill', args, root});
  assert.equal(stale.found, true);
  assert.equal(stale.fresh, false);
  const fresh = findEvidence({asin: 'B0TESTAD', tool: 'ad_bill', args, root, freshnessDays: 30});
  assert.equal(fresh.fresh, true);
});
