// parse-verify.test.mjs — "接口读得出来吗"对账工具自己的测试：判定口径、契约表、三种状态。
// 全程离线：不读真实留痕、不发请求，用构造的回包。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  countOf,
  rawHasData,
  isSyntheticArgs,
  verifyTool,
  firstRecord,
  pickPath,
  renderMd,
} from '../audit/parse-verify.mjs';

const here = dirname(fileURLToPath(import.meta.url));

test('原始回包有没有数据：接口说"没有"的几种写法都要认，doc 说明不算数据', () => {
  assert.equal(rawHasData(null), false);
  assert.equal(rawHasData('No relevant data.'), false);
  assert.equal(rawHasData('No SP ad structure data was found for this product in the last 1 year / 30 days.'), false);
  assert.equal(rawHasData("An error occurred invoking 'product_reviews'."), false);
  assert.equal(rawHasData({doc: {asin: '字段说明'}}), false, '只有 doc 没有 data：空回包');
  assert.equal(rawHasData({doc: {}, data: []}), false);
  assert.equal(rawHasData({doc: {}, data: '是一大段分析指令文本'}), true, '指令类工具的 data 是字符串也算有数据');
  assert.equal(rawHasData({doc: {}, data: 'No relevant data.'}), false);
  assert.equal(rawHasData({doc: {}, data: [{asin: 'B0X'}]}), true);
  assert.equal(rawHasData({data: {credit_left: 1}}), true, '对象型 data 也算有数据');
});

test('解析结果算几条：集合键取最长的，别让空 variants 把 non-empty photos 盖成 0', () => {
  assert.equal(countOf(null), 0);
  assert.equal(countOf([]), 0);
  assert.equal(countOf([{id: 1}]), 1);
  assert.equal(countOf({variants: [], photos: ['a', 'b']}), 2, '空数组先命中就返回 0 会把"读到"误判成"读空"');
  assert.equal(countOf({products: []}), 0);
  assert.equal(countOf({products: [{id: 1}, {id: 2}]}), 2);
  assert.equal(countOf({productId: '1', photoCount: 8}), 1, '没有集合字段：有非空标量算 1 条');
  assert.equal(countOf({provenance: {tool: 'x'}}), 0, '只有出处信息不算读到');
});

test('测试夹具的假编号要能认出来（B0AAAAAAAA 这类混进留痕的）', () => {
  assert.equal(isSyntheticArgs({asin: 'B0AAAAAAAA'}), true);
  assert.equal(isSyntheticArgs({asin: 'B0HHHHHHHH'}), true);
  assert.equal(isSyntheticArgs({asin: '5123483181'}), true);
  assert.equal(isSyntheticArgs({asin: 'B0GZPGJBSQ'}), false);
  assert.equal(isSyntheticArgs({asin: 'B0FX9P4HXL', amz_site: 'US'}), false);
});

test('三种状态：读到 / 原始没数据 / 解析读空（有数据但解析 0 条）', () => {
  const ok = verifyTool('product_detail', [
    {collectedAt: 'x', args: {asin: 'B0GZPGJBSQ'}, response: {data: {asin: 'B0GZPGJBSQ', title: 't', price: 19.99}}},
  ]);
  assert.equal(ok.status, 'read');
  assert.equal(ok.read, 1);

  const empty = verifyTool('product_customers_say', [
    {collectedAt: 'x', args: {asin: 'B0GZPGJBSQ'}, response: 'No relevant data.'},
  ]);
  assert.equal(empty.status, 'raw-empty', '接口说没有，不算解析错误');

  // 广告结构：嵌套回包（真实形态）必须读得出关键词——老解析在这里读成 0
  const nested = verifyTool('product_sp_ad_structure', [
    {
      collectedAt: 'x',
      args: {asin: 'B0GZPGJBSQ'},
      response: {
        data: [{asin: 'B0GZPGJBSQ', campaigns: [{campaignId: 'C1', ad_groups: [{adid: 'G1', keywords: ['a', 'b']}]}]}],
      },
    },
  ]);
  assert.equal(nested.status, 'read');
  assert.equal(nested.read, 1);

  // 契约对不上：原始有数据、解析 0 条 → 报 parse-empty
  const bad = verifyTool('product_detail', [
    {collectedAt: 'x', args: {asin: 'B0GZPGJBSQ'}, response: {data: {asin: '', title: ''}}},
  ]);
  assert.equal(bad.status, 'parse-empty');
});

test('CLI 端点按 {Code, Data} 契约判：Code 0 且有数据才算读到；业务错误单独记', () => {
  const ok = verifyTool('cli:CategoryTree', [
    {collectedAt: 'x', args: {}, response: {Code: 0, Message: 'Success', Data: [{Id: 1}]}},
  ]);
  assert.equal(ok.status, 'raw-only');
  assert.equal(ok.read, 1);
  const empty = verifyTool('cli:ASINSubscriptionCollection', [
    {collectedAt: 'x', args: {}, response: {Code: 0, Message: 'Success', Data: null}},
  ]);
  assert.equal(empty.status, 'raw-empty');
  // code 11 = 这批参数没有数据（没订阅 / 没任务），是事实，不是失败
  const noData = verifyTool('cli:BestSellerListDataCollect', [
    {collectedAt: 'x', args: {}, response: {Code: 11, Message: 'No data available', Data: null}},
  ]);
  assert.equal(noData.status, 'raw-empty');
  assert.equal(noData.errored, 0);
  // 其它业务错误（如参数不对 code 10）才算 error
  const bizErr = verifyTool('cli:KeywordBatchScheduleList', [
    {collectedAt: 'x', args: {}, response: {Code: 10, Message: 'Invalid request parameter', Data: null}},
  ]);
  assert.equal(bizErr.status, 'error');
  assert.match(bizErr.rows[0].error, /Code 10/);
});

test('契约表里的工具名都得是真工具：与 MCP 工具清单对得上，别把名字写错', () => {
  const snapshot = JSON.parse(readFileSync(join(here, '..', '..', 'docs', 'mcp-tools-snapshot.json'), 'utf8'));
  const names = new Set(snapshot.tools.map((t) => (typeof t === 'string' ? t : t.name)));
  const src = readFileSync(join(here, '..', 'audit', 'parse-verify.mjs'), 'utf8');
  // 这是对源码文本的静态检查；Stryker 沙箱会把 `{parser: …}` 包成 stryMutAct_…/stryCov_…，
  // 文本形状对不上（并不代表契约坏了）。变异运行时不查静态文本，日常测试仍照原样严格查。
  if (src.includes('stryMutAct_')) return;
  const contractKeys = [...src.matchAll(/^ {2}([a-z][a-z0-9_]+): \{parser:/gm)].map((m) => m[1]);
  assert.ok(contractKeys.length >= 30, `契约太少：${contractKeys.length}`);
  for (const k of contractKeys) assert.ok(names.has(k), `契约里的 ${k} 不是真工具名`);
});

test('字段缺口：必填字段在有数据的样本里一个都没出现 → field-gap；出现过一次就不算', () => {
  const one = {
    collectedAt: 'x',
    args: {asin: 'B0GZPGJBSQ'},
    response: {data: {asin: 'B0GZPGJBSQ', title: 't', price: null}},
  };
  const gap = verifyTool('product_detail', [one]);
  assert.equal(gap.status, 'field-gap', 'price 每次都是 null');
  assert.deepEqual(gap.fieldGap, ['price']);

  const hasIt = verifyTool('product_detail', [
    one,
    {collectedAt: 'y', args: {asin: 'B0GZPGJBSQ'}, response: {data: {asin: 'B0GZPGJBSQ', title: 't', price: 19.99}}},
  ]);
  assert.equal(hasIt.status, 'read');
  assert.deepEqual(hasIt.fieldGap, []);

  // 取"第一条记录"：数组 / 集合字段 / 对象本身
  assert.deepEqual(firstRecord([{a: 1}]), {a: 1});
  assert.deepEqual(firstRecord({products: [{id: 'p'}]}), {id: 'p'});
  assert.equal(pickPath({demand: {monthlySalesVolume: 5}}, 'demand.monthlySalesVolume'), 5);
  assert.equal(pickPath({}, 'a.b'), undefined);
});

test('CLI 异步任务：Code 99 是"已受理、正在采集"，既不算空也不算报错', () => {
  const r = verifyTool('cli:AlexaQuestionsCollection', [
    {collectedAt: 'x', args: {}, response: {Code: 99, Message: '正在实时抓取该产品信息，预计耗时5分钟', Data: null}},
  ]);
  assert.equal(r.status, 'pending');
  assert.equal(r.errored, 0);
});

test('CLI 有契约的端点用程序真正读数的解析器判：形状变了要报 parse-empty，生成中的 AI 解读不算读空', () => {
  const serp = verifyTool('cli:KeywordSearchRealtimeRequestCollection', [
    {
      collectedAt: 'x',
      args: {},
      response: {Code: 0, Message: 'Success', Data: [['B0GZPGJBSQ', 'img', 'title', '', '', '第1页，第1/74位']]},
    },
  ]);
  assert.equal(serp.status, 'read');
  assert.equal(serp.read, 1);

  const sales = verifyTool('cli:AsinSalesVolume', [
    {collectedAt: 'x', args: {}, response: {Code: 0, Message: 'Success', Data: [['2026-11-23', '20000', '2']]}},
  ]);
  assert.equal(sales.status, 'read');

  // 回包形状变了（不再是 [日期, 值, 类型]）：有数据但解析 0 条 → parse-empty，不许静默当"读到"
  const broken = verifyTool('cli:AsinSalesVolume', [
    {collectedAt: 'x', args: {}, response: {Code: 0, Message: 'Success', Data: [{wrong: 'shape'}]}},
  ]);
  assert.equal(broken.status, 'parse-empty');

  // AI 解读还在生成（suc=2、正文空串）是"还没好"，不是解析读空
  const generating = verifyTool('cli:AIResult', [
    {
      collectedAt: 'x',
      args: {},
      response: {Code: 0, Message: 'Success', Data: {suc: 2, textReport: '', htmlReport: null}},
    },
  ]);
  assert.equal(generating.status, 'expected-empty');
});

test('CLI 解析契约的端点名都得在覆盖清单里（写错端点名，对账永远读不到）', () => {
  const cov = JSON.parse(readFileSync(join(here, '..', '..', 'docs', 'cli-coverage.json'), 'utf8'));
  const names = new Set(cov.items.map((x) => x.endpoint));
  const src = readFileSync(join(here, '..', 'audit', 'parse-verify.mjs'), 'utf8');
  // 同上：Stryker 的文本形状会变，静态检查只在未插桩的源码上做。
  if (src.includes('stryMutAct_')) return;
  const keys = [...src.matchAll(/'cli:([A-Za-z0-9_]+)':\s*\{\s*parser:/g)].map((m) => m[1]);
  assert.ok(keys.length >= 5, `CLI 契约太少：${keys.length}`);
  for (const k of keys) assert.ok(names.has(k), `CLI 契约里的 ${k} 不在覆盖清单里`);
});

test('生成的 CLI 段要把数字印成数字（别把数组插进模板，印出一串 [object Object]）', () => {
  const row = (tool, status) => ({
    tool,
    status,
    samples: 1,
    read: status === 'read' ? 1 : 0,
    rawEmpty: status === 'raw-empty' ? 1 : 0,
    parseEmpty: 0,
    errored: 0,
    fieldGap: [],
  });
  const results = [
    row('product_detail', 'read'),
    row('cli:AsinSalesVolume', 'read'),
    row('cli:VideoRequest', 'raw-empty'),
  ];
  const md = renderMd(results, {
    samples: 1,
    mcpNames: new Set(['product_detail']),
    mcpNoContract: [],
    cliResults: results.filter((r) => r.tool.startsWith('cli:')),
    cliNoContract: 1,
  });
  assert.doesNotMatch(md, /\[object Object\]/);
  assert.match(md, /没登记的 1 个/);
  assert.match(md, /`cli:AsinSalesVolume`/);
});
