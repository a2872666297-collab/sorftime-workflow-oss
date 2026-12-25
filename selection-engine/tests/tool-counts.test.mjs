// tool-counts.test.mjs — 工具数现读脚本的纯函数（离线：不连 MCP、不读真实 CLI 文档）
import test from 'node:test';
import assert from 'node:assert/strict';
import {countFamilies, familyOf, parseCliIndex, renderMarkdown} from '../audit/tool-counts.mjs';

test('工具名归族：带平台前缀的按前缀，没有前缀的算 Amazon/通用', () => {
  assert.equal(familyOf('potential_product'), 'amazon_general');
  assert.equal(familyOf('category_report'), 'amazon_general');
  assert.equal(familyOf('tiktok_product_search'), 'tiktok');
  assert.equal(familyOf('ali1688_product_request'), 'ali1688');
  assert.equal(familyOf('mercado_product_search_from_keyword'), 'mercado');
  assert.equal(familyOf('patent_search_from_image'), 'patent');
});

test('按族计数：数量降序，标签用文档里的叫法', () => {
  const fams = countFamilies([
    'potential_product',
    'category_report',
    'tiktok_product_search',
    'tiktok_category_tree',
    'walmart_keyword_detail',
    'mercado_product_search_from_keyword',
  ]);
  assert.deepEqual(
    fams.map((f) => [f.family, f.count, f.label]),
    [
      ['amazon_general', 2, 'Amazon/通用'],
      ['tiktok', 2, 'TikTok Shop'],
      ['walmart', 1, 'Walmart'],
      ['mercado', 1, 'Mercado'],
    ],
  );
});

test('解析 CLI 端点索引：总数、去重名、按域归并；重复端点名只算一个唯一名', () => {
  const md = [
    '| File | Endpoints | Count |',
    '|------|-----------|-------|',
    '| [amazon-product-api.md](amazon-product-api.md) | `ProductRequest, ProductSearch` | 2 |',
    '| [amazon-keyword-api.md](amazon-keyword-api.md) | `KeywordRequest, CoinQuery` | 2 |',
    '| [tiktok-api.md](tiktok-api.md) | `ProductRequest, CoinQuery, VideoSearchFromName` | 3 |',
    '| [account.md](account.md) | `CoinQuery` | 1 |',
  ].join('\n');
  const cli = parseCliIndex(md);
  assert.equal(cli.files, 4);
  assert.equal(cli.total, 8);
  assert.equal(cli.uniqueNames, 5, 'ProductRequest / CoinQuery 各重复出现两次，只算一次');
  assert.deepEqual(cli.byDomain, [
    {domain: 'amazon', count: 4},
    {domain: 'tiktok', count: 3},
    {domain: 'account', count: 1},
  ]);
});

test('生成的 Markdown 必带快照日期、服务端版本和"别抄旧数字"的提醒', () => {
  const md = renderMarkdown({
    day: '2026-11-25',
    server: {name: 'Sorftime MCP', version: '1.1.8', protocolVersion: '2025-06-18'},
    mcp: {total: 124, families: [{label: 'Amazon/通用', count: 45}]},
    cli: {total: 151, files: 13, uniqueNames: 91, byDomain: [{domain: 'amazon', count: 64}]},
  });
  assert.match(md, /2026-11-25/);
  assert.match(md, /1\.1\.8/);
  assert.match(md, /\*\*124 个工具\*\*/);
  assert.match(md, /\*\*151 个端点\*\*/);
  assert.match(md, /去重后 91/);
  assert.match(md, /以现读为准，别抄旧数字/);
});
