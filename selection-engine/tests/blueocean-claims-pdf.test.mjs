// PR-B：发明专利 PDF 下载/抽文本/缓存（离线，假 fetch + 假解析）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {downloadPdf, claimsFromPdf} from '../programs/blueocean/claims-pdf.mjs';
import {splitClaims} from '../programs/blueocean/claims.mjs';

const tmp = () => fs.mkdtempSync(join(os.tmpdir(), 'dsh-claims-'));
const fakeFetch =
  (bytes = 4000) =>
  async () => ({ok: true, arrayBuffer: async () => new Uint8Array(bytes).buffer});
const claimText = `What is claimed is:
1. A coffee tamper comprising a handle and a base.
2. The tamper of claim 1, wherein the base is stainless steel.`;

test('下载 PDF：正常写入；HTTP 失败/文件太小 → ok:false', async () => {
  const dir = tmp();
  const ok = await downloadPdf('http://x/a.pdf', join(dir, 'a.pdf'), {fetchImpl: fakeFetch(4000)});
  assert.equal(ok.ok, true);
  assert.ok(fs.statSync(join(dir, 'a.pdf')).size >= 1000);
  const bad = await downloadPdf('http://x/a.pdf', join(dir, 'b.pdf'), {
    fetchImpl: async () => ({ok: false, status: 404}),
  });
  assert.equal(bad.ok, false);
  const tiny = await downloadPdf('http://x/a.pdf', join(dir, 'c.pdf'), {fetchImpl: fakeFetch(10)});
  assert.equal(tiny.ok, false);
});

test('抽权利要求：成功后缓存，第二次不再解析', async () => {
  const dir = tmp();
  let calls = 0;
  const first = await claimsFromPdf({
    pdfUrl: 'http://x/a.pdf',
    outDir: dir,
    asin: 'B0T',
    no: 'US123B2',
    fetchImpl: fakeFetch(4000),
    extractImpl: () => {
      calls += 1;
      return claimText;
    },
  });
  assert.equal(first.ok, true);
  assert.equal(calls, 1);
  assert.ok(splitClaims(first.text).length >= 2);
  const second = await claimsFromPdf({
    pdfUrl: 'http://x/a.pdf',
    outDir: dir,
    asin: 'B0T',
    no: 'US123B2',
    fetchImpl: fakeFetch(4000),
    extractImpl: () => {
      calls += 1;
      return 'x';
    },
  });
  assert.equal(second.cached, true);
  assert.equal(calls, 1, '缓存命中不重复解析');
});

test('抽不出文本 → ok:false，不冒充完成', async () => {
  const dir = tmp();
  const r = await claimsFromPdf({
    pdfUrl: 'http://x/a.pdf',
    outDir: dir,
    asin: 'B0T',
    no: 'US999B2',
    fetchImpl: fakeFetch(4000),
    extractImpl: () => 'short',
  });
  assert.equal(r.ok, false);
  assert.match(r.reason, /文字层|Google/);
  const err = await claimsFromPdf({
    pdfUrl: 'http://x/a.pdf',
    outDir: dir,
    asin: 'B0T',
    no: 'US998B2',
    fetchImpl: fakeFetch(4000),
    extractImpl: () => {
      throw new Error('broken');
    },
  });
  assert.equal(err.ok, false);
  assert.match(err.reason, /解析失败/);
});

test('扫描件 PDF 没文字层 → Google Patents HTML 兜底', async () => {
  const dir = tmp();
  const html =
    '<html><section itemprop="claims">1. A device comprising a handle and a base, wherein the base is steel and the handle is wood and the device is used for sharpening.</section></html>';
  const fake = async (url) => {
    if (String(url).includes('patents.google.com')) return {ok: true, text: async () => html};
    return {ok: true, arrayBuffer: async () => new Uint8Array(4000).buffer};
  };
  const r = await claimsFromPdf({
    pdfUrl: 'http://x/a.pdf',
    outDir: dir,
    asin: 'B0T',
    no: 'US8915766B1',
    fetchImpl: fake,
    extractImpl: () => 'short',
  });
  assert.equal(r.ok, true);
  assert.equal(r.source, 'google-patents');
  assert.match(r.text, /sharpening/);
});
