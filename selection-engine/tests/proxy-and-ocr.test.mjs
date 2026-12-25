// tests/proxy-and-ocr.test.mjs — 系统代理自动读取 + 扫描件 OCR 兜底（离线）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {parseProxySetting, resolveProxyUrl, fetchTextWithProxy} from '../platforms/core/proxy.mjs';
import {claimsFromPdf} from '../programs/blueocean/claims-pdf.mjs';

test('解析系统代理：环境变量优先，其次 Windows 注册表；无代理返回 null', () => {
  assert.equal(parseProxySetting('127.0.0.1:7897'), 'http://127.0.0.1:7897/');
  assert.equal(parseProxySetting('http=127.0.0.1:7890;https=127.0.0.1:7897'), 'http://127.0.0.1:7897/');
  assert.equal(parseProxySetting('socks=127.0.0.1:1080'), null);
  assert.equal(resolveProxyUrl({env: {HTTPS_PROXY: 'http://127.0.0.1:7890'}}), 'http://127.0.0.1:7890/');
  assert.equal(
    resolveProxyUrl({env: {}, platform: 'win32', queryWinReg: () => '127.0.0.1:7897'}),
    'http://127.0.0.1:7897/',
  );
  assert.equal(resolveProxyUrl({env: {}, platform: 'linux'}), null);
});

test('注入 fetchImpl 时不走系统代理，原样调用', async () => {
  let seen = null;
  const fake = async (url, opts) => {
    seen = {url, method: opts.method, body: opts.body};
    return {ok: true, status: 200, text: async () => 'ok'};
  };
  const r = await fetchTextWithProxy('https://example.com/x', {method: 'POST', body: '{"a":1}', fetchImpl: fake});
  assert.equal(r.status, 200);
  assert.equal(seen.method, 'POST');
  assert.equal(seen.body, '{"a":1}');
});

test('扫描件：PDF 文字层抽不出时用 OCR 兜底，标记来源 pdf-ocr', async () => {
  const dir = fs.mkdtempSync(join(os.tmpdir(), 'dsh-ocr-'));
  const claims =
    '1. A leather tool comprising a handle and a metal blade, wherein the handle is wood and the blade is steel and the tool is used for cutting leather.';
  const r = await claimsFromPdf({
    pdfUrl: 'http://x/a.pdf',
    outDir: dir,
    no: 'US123B2',
    fetchImpl: async () => ({ok: true, arrayBuffer: async () => new Uint8Array(4000).buffer}),
    extractImpl: () => 'short',
    ocrImpl: () => claims,
  });
  assert.equal(r.ok, true);
  assert.equal(r.source, 'pdf-ocr');
  assert.match(r.text, /leather/);
});
