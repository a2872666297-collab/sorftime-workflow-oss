// offline-guard.test.mjs — 离线测试的最后一道闸：测试里绝不许起真的 sorftime-cli。
//
// 为什么要有它（2026-12-08 的事故）：MCP 客户端在"MCP 报错"时会自动落到 CLI 兜底。离线测试用假的 MCP 端点，
// 假端点对"没登记回包的工具"是抛错的——于是一条漏登记回包的测试，悄悄把 3 次真调用发到了线上、花了额度。
// 各个测试文件不可能永远登记齐全，所以在 cliCall（进程里唯一会起 CLI 的地方）上加一道闸：offlineEnv 一开就拒绝。
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv, fakeMcp} from './_offline.mjs';
import {tempDir} from './_tmpdir.mjs';

offlineEnv();
const {cliCall, cliBalance} = await import('../platforms/core/cli.mjs');
const {callTool} = await import('../platforms/core/mcp.mjs');
const {runFallback} = await import('../platforms/core/fallback.mjs');
const {startRun, guardedCall} = await import('../platforms/core/budget.mjs');

test('offlineEnv 一开，cliCall 直接拒绝：哪怕本机装着真的 CLI 也起不来', async () => {
  assert.equal(process.env.SORFTIME_OFFLINE, '1');
  assert.throws(
    () => cliCall('ProductRequest', {asin: 'B0TEST'}, {platform: 'amazon', site: 'US', log: false}),
    /离线测试不许调用真实 CLI（ProductRequest）/,
  );
  assert.throws(() => cliBalance(), /离线测试不许调用真实 CLI/);
  // 兜底走的是异步入口：拒绝的是 promise
  await assert.rejects(() => runFallback('product_search', {node_id: '1', page: 1}), /离线测试不许调用真实 CLI/);
});

test('假 MCP 对没登记的工具抛错时，不会落到真 CLI 兜底，而是把原错误抛出来', async () => {
  let fetches = 0;
  fakeMcp(() => {
    fetches += 1;
    return undefined; // 没登记：抛"没给回包"
  });
  await assert.rejects(
    () => callTool('product_search', {node_id: '3744031', page: 1, amz_site: 'US'}, {log: false}),
    /离线测试没有给工具 product_search 准备回包/,
  );
  assert.equal(fetches, 1, '只问了一次假端点，没有第二次尝试');
});

test('call-ledger 路径在每次记账时读环境变量：模块已加载后改到临时目录也能拦住测试写真实台账', async () => {
  const previous = process.env.SORFTIME_CALL_LEDGER;
  const target = join(tempDir('sorftime-ledger-late-env-'), 'call-ledger.jsonl');
  assert.equal(existsSync(target), false);
  process.env.SORFTIME_CALL_LEDGER = target;
  fakeMcp(() => ({data: {asin: 'B0OFFLINE001', title: 'fake'}}));
  try {
    startRun({label: 'offline-ledger-path', maxCalls: 1});
    await guardedCall('product_detail', {asin: 'B0OFFLINE001', amz_site: 'US'});
  } finally {
    if (previous === undefined) delete process.env.SORFTIME_CALL_LEDGER;
    else process.env.SORFTIME_CALL_LEDGER = previous;
  }
  assert.equal(existsSync(target), true, '记账应写到调用时环境变量指向的临时台账');
  assert.match(readFileSync(target, 'utf8'), /offline-ledger-path/);
});
