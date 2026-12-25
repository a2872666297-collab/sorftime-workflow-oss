// mcp-timeout.test.mjs — MCP 请求超时：不再无限等，超时原样抛给 guardedCall 重试，不降级成 CLI 兜底（2026-12-18 审计修 F-004）
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv} from './_offline.mjs';

offlineEnv();
process.env.SORFTIME_MCP_TIMEOUT_MS = '30';
const {callTool} = await import('../platforms/core/mcp.mjs');

test('MCP 请求挂起时按 SORFTIME_MCP_TIMEOUT_MS 超时；有 CLI 兜底的工具也先抛超时', async () => {
  const seen = [];
  globalThis.fetch = (url, init) => {
    seen.push(Boolean(init?.signal));
    return new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason ?? new Error('aborted')));
    });
  };
  const keepAlive = setTimeout(() => {}, 1000); // 2026-12-23：超时定时器是 unref 的，测试要留个句柄防事件循环提前空掉被取消
  try {
    await assert.rejects(
      () => callTool('product_search', {keyword: 'x', amz_site: 'US'}, {log: false}),
      /MCP 请求超时（30ms/,
    );
    assert.deepEqual(seen, [true], 'fetch 必须带 AbortSignal');
  } finally {
    clearTimeout(keepAlive);
  }
});

test('响应头到了但 body 卡住：同样按超时报，不降级 CLI 兜底（复核修）', async () => {
  globalThis.fetch = (url, init) =>
    Promise.resolve({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: () =>
        new Promise((resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason ?? new Error('aborted')));
        }),
    });
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(
      () => callTool('product_search', {keyword: 'x', amz_site: 'US'}, {log: false}),
      /MCP 请求超时（30ms/,
    );
  } finally {
    clearTimeout(keepAlive);
  }
});

test('guardedCall 对 MCP 超时按网络抖动重试（第 2 次成功）', async () => {
  const {guardedCall, startRun} = await import('../platforms/core/budget.mjs');
  startRun({label: 'mcp-timeout-retry', maxCalls: 5, approveCredits: true});
  let n = 0;
  globalThis.fetch = (url, init) => {
    n += 1;
    if (n === 1)
      return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    const req = JSON.parse(init.body);
    const sse =
      'data: ' +
      JSON.stringify({jsonrpc: '2.0', id: req.id, result: {content: [{type: 'text', text: '{"ok":true}'}]}}) +
      '\n\n';
    return Promise.resolve(new Response(sse, {status: 200}));
  };
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    const res = await guardedCall('category_report', {node_id: '1'}, {log: false});
    assert.deepEqual(res, {ok: true});
    assert.equal(n, 2);
  } finally {
    clearTimeout(keepAlive);
  }
});
