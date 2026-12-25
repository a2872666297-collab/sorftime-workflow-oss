// coverage.test.mjs — 全量覆盖计划本身的校验：133 个 MCP 工具一个不漏、CLI 155 个平台×端点都有域名与参数；
// 扫描器对 ok / 业务错 / 写操作 / 订阅类的分类正确，写操作跑完会清理探针。
// 全程离线：调用一律注入假函数，不发请求。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

const tmp = offlineEnv();
const {MCP_PLAN, PROBE_KEYWORD, planStats} = await import('../programs/coverage/mcp-plan.mjs');
const {CLI_PLAN, runMcpSweep, runCliSweep, renderCoverageReport} = await import('../programs/coverage/run.mjs');

const SNAP = JSON.parse(readFileSync(new URL('../../docs/mcp-tools-snapshot.json', import.meta.url), 'utf8'));
const SNAP_NAMES = (SNAP.tools ?? []).map((t) => t.name);

test('MCP 计划：与 tools/list 快照一一对应，133 个一个不漏、没有重复、没有多余', () => {
  const names = MCP_PLAN.map((p) => p.tool);
  assert.equal(names.length, 133);
  assert.equal(new Set(names).size, 133, '不许有重复工具');
  assert.deepEqual([...names].sort(), [...SNAP_NAMES].sort());
  const stats = planStats();
  assert.equal(stats.read + stats.write, 133);
  for (const p of MCP_PLAN) assert.ok(p.args && typeof p.args === 'object', `${p.tool} 缺参数对象`);
});

test('CLI 计划：155 个平台×端点，全部有域名和参数对象；写/订阅分开标', () => {
  assert.equal(CLI_PLAN.length, 155);
  for (const p of CLI_PLAN) {
    assert.ok(Number.isInteger(p.domain) && p.domain > 0, `${p.file}:${p.endpoint} 缺 domain`);
    assert.ok(p.params && typeof p.params === 'object', `${p.file}:${p.endpoint} 缺参数对象`);
    assert.ok(['read', 'task', 'write', 'billing'].includes(p.kind), `${p.file}:${p.endpoint} kind 非法`);
  }
  const by = {};
  for (const p of CLI_PLAN) by[p.kind] = (by[p.kind] ?? 0) + 1;
  assert.deepEqual(by, {read: 134, task: 8, write: 6, billing: 7});
  // 收藏夹写接口用的必须是探针词，跑完能删
  for (const p of CLI_PLAN.filter((x) => x.kind === 'write')) {
    assert.ok(JSON.stringify(p.params).includes(PROBE_KEYWORD), `${p.endpoint} 没用探针词`);
  }
});

test('MCP 扫描：ok / 业务错分别记录；写接口默认跳过，--include-writes 才跑并清理探针', async () => {
  const calls = [];
  const fake = async (tool, args) => {
    calls.push([tool, args]);
    if (tool === 'product_detail') throw new Error('MCP错误 product_detail: 不支持该 ASIN');
    return {data: [{id: 'x'}]};
  };
  const only = ['product_detail', 'keyword_detail', 'favorite_keyword', 'del_favorite_keyword'];
  const plain = await runMcpSweep({only, call: fake, maxCalls: 10});
  assert.equal(plain.stats.ok, 1);
  assert.equal(plain.stats.error, 1);
  assert.equal(plain.stats.skipped, 2, '两个收藏夹写接口默认不跑');
  assert.deepEqual(
    calls.map(([t]) => t),
    ['product_detail', 'keyword_detail'],
  );

  calls.length = 0;
  const withWrites = await runMcpSweep({only, call: fake, maxCalls: 10, includeWrites: true});
  assert.equal(withWrites.stats.ok, 3, 'keyword_detail + 收藏夹加 + 收藏夹删');
  assert.equal(withWrites.stats.error, 1);
  assert.equal(withWrites.stats.cleanup, 1, '跑完再清理一次探针');
  // 写接口跑完后统一清理：再删一次探针（幂等）
  assert.equal(calls.filter(([t]) => t === 'favorite_keyword').length, 1);
  assert.ok(calls.filter(([t]) => t === 'del_favorite_keyword').length >= 2, '跑一遍 + 清理一遍');
  assert.ok(withWrites.items.some((x) => x.status === 'cleanup'));
});

test('CLI 扫描：Code≠0 记业务错、Code=0 记 ok；订阅与写接口默认跳过；CLI 原始返回补进 demo_raw', async () => {
  const rawPath = join(mkdtempSync(join(tmp, 'raw-')), 'demo_raw.jsonl');
  const seen = [];
  const fake = (endpoint, params, opts) => {
    seen.push([endpoint, params, opts.domain]);
    if (endpoint === 'SellerRequest') return {Code: 10, Message: 'Invalid request parameter', RequestConsumed: 0};
    return {Code: 0, Message: 'Success', RequestConsumed: 5, RequestLeft: 100, Data: {ok: true}};
  };
  const only = ['CategoryTree', 'SellerRequest', 'FavoriteKeyword', 'KeywordBatchSubscription'];
  const r = await runCliSweep({only, call: fake, maxCalls: 50, rawPath});
  const pick = (name) => r.items.filter((x) => x.endpoint === name);
  assert.equal(pick('CategoryTree').length, 6, '六个平台文件各有一条 CategoryTree');
  assert.equal(pick('SellerRequest')[0].status, 'error');
  assert.equal(pick('SellerRequest')[0].code, 10);
  assert.ok(
    pick('FavoriteKeyword').length >= 1 && pick('FavoriteKeyword').every((x) => x.status === 'skipped'),
    '收藏夹写操作默认不跑',
  );
  assert.equal(pick('KeywordBatchSubscription')[0].status, 'skipped', '订阅类默认不跑');
  assert.ok(pick('CategoryTree').every((x) => x.status === 'ok'));
  assert.ok(seen.length > 0);
  const lines = readFileSync(rawPath, 'utf8').trim().split('\n');
  assert.ok(lines.length > 0, 'CLI 调用必须写 demo_raw');
  const first = JSON.parse(lines[0]);
  assert.match(first.tool, /^cli:/);
  assert.ok(first.response && typeof first.response === 'object');
});

test('报告：报错与没跑的分开列，逐条结果不丢', async () => {
  const fake = async () => ({data: []});
  const r = await runMcpSweep({only: ['category_tree'], call: fake, maxCalls: 5});
  const md = renderCoverageReport([r]);
  assert.match(md, /## MCP 工具/);
  assert.match(md, /逐条结果/);
  assert.match(md, /category_tree/);
  assert.ok(!md.includes('undefined'));
});
