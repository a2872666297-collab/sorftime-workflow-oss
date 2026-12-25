// cli-fallback.test.mjs — MCP 挂了用 CLI 兜底：字段转成 MCP 形状、留痕标明来源、没兜底的照旧报错。
// 全程离线：MCP 用假 fetch 抛错，CLI 用 SORFTIME_CLI_ENTRY 指到一个只打印 JSON 的假入口。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv, fakeMcp} from './_offline.mjs';

const tmp = offlineEnv();

// 假 CLI 入口：cliCall 会执行 node <entry> api <Endpoint> <json> --domain N
const cliEntry = join(mkdtempSync(join(tmp, 'cli-')), 'fake-cli.mjs');
writeFileSync(
  cliEntry,
  `const endpoint = process.argv[3];
const bodies = {
  ProductSearch: {Code: 0, Data: {Page: 1, PageCount: 1, Products: [{Asin: 'B0X', Title: 'X', Price: 19.99, ListingSalesVolumeOfMonth: 123, ListingSalesOfMonth: 2456, Ratings: 4.5, RatingsCount: 77, BuyboxSeller: 'S', OnlineDate: '2026-01-01', Category: 'Kitchen', Rank: 5, Season: '均衡'}]}},
  KeywordRequest: {Code: 0, Data: {Keyword: 'yoga mat', SearchVolume: 54543, Rank: 12, Cpc: 0.45, SearchConversionRateD90: 3.5, Top3asin: ['A1']}},
};
console.log(JSON.stringify(bodies[endpoint] ?? {Code: 0, Data: null}));
`,
);
process.env.SORFTIME_CLI_ENTRY = cliEntry;
// 这个文件测的就是 CLI 兜底：入口已经指到假程序，所以显式放开"离线测试不许起 CLI"的闸（offlineEnv 默认关着）
delete process.env.SORFTIME_OFFLINE;

const {callTool} = await import('../platforms/core/mcp.mjs');
const {fromProductSearch} = await import('../platforms/amazon/product.mjs');
const {fromKeywordDetail} = await import('../platforms/amazon/keyword.mjs');

test('MCP 网络失败：product_search 走 CLI 兜底，字段转成 MCP 形状，解析器直接能用', async () => {
  fakeMcp(() => {
    throw new Error('ECONNRESET');
  });
  const res = await callTool('product_search', {keyword: 'storage organizer', amz_site: 'US'});
  assert.equal(res.data.length, 1);
  assert.equal(res.data[0].asin, 'B0X');
  assert.equal(res.data[0].monthly_sales_volume, 123);
  assert.equal(res.data[0].buybox_seller, 'S');
  const parsed = fromProductSearch(res, {site: 'US'});
  assert.equal(parsed.products[0].id, 'B0X');
  assert.equal(parsed.products[0].salesMonthly, 123);
  const raw = readFileSync(process.env.SORFTIME_RAW_LOG, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.ok(raw.some((x) => x.tool === 'cli-fallback:product_search' && String(x.cause).includes('ECONNRESET')));
});

test('MCP 把错误当正文返回：keyword_detail 也走 CLI 兜底', async () => {
  fakeMcp(() => "An error occurred invoking 'keyword_detail'.");
  const res = await callTool('keyword_detail', {keyword: 'yoga mat', keyword_support_site: 'US'});
  assert.equal(res.data.keyword, 'yoga mat');
  assert.equal(res.data.monthly_search_volume, 54543);
  const parsed = fromKeywordDetail(res, {keyword: 'yoga mat'});
  assert.equal(parsed.keywords?.monthlySearchVolume ?? parsed.monthlySearchVolume, 54543);
});

test('没有兜底的工具：照旧把 MCP 错误抛出去，不装成功', async () => {
  fakeMcp(() => {
    throw new Error('ECONNRESET');
  });
  await assert.rejects(() => callTool('category_report', {node_id: '3744031'}), /ECONNRESET/);
});

test('兜底也失败：错误里同时保留 MCP 原因和 CLI 失败原因', async () => {
  fakeMcp(() => {
    throw new Error('ECONNRESET');
  });
  process.env.SORFTIME_CLI_ENTRY = join(tmp, 'no-such-cli.mjs');
  await assert.rejects(() => callTool('product_search', {keyword: 'x'}), /CLI 兜底也失败/);
  process.env.SORFTIME_CLI_ENTRY = cliEntry;
});
