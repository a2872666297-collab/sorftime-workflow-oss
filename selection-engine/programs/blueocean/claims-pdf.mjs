// claims-pdf.mjs — 发明专利：下载 PDF、抽权利要求文本（2026-12-11 第十五阶段 PR-B）
//
// patent_request 只回 pdf_url，不回权利要求；PDF 是免费下载的（实测 1.6MB 可下），
// 用 pypdf 抽文本后交给 claims.mjs 拆权利要求/做特征对照。
// 抽不出（扫描件/加密/下载失败）→ claimsText=null → evidenceStatus partial，不冒充分析完成。
import fs from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {fetchTextWithProxy, proxyFailureHint} from '../../platforms/core/proxy.mjs';
import {findPdfPython, shortExecError} from '../../platforms/core/python-pdf.mjs';

export const PDF_PYTHON = process.env.SORFTIME_PYTHON ?? 'python';
export const PDF_SCRIPT = new URL('../../tools/pdf_extract.py', import.meta.url);
export const OCR_SCRIPT = new URL('../../tools/pdf_ocr.py', import.meta.url);

/** 下载 PDF（免费；失败不抛，返回 ok:false） */
export async function downloadPdf(url, outPath, {fetchImpl = globalThis.fetch, timeoutMs = 60000} = {}) {
  if (!url) return {ok: false, reason: '没有 pdf_url'};
  try {
    const res = await fetchImpl(url, {signal: AbortSignal.timeout(timeoutMs)});
    if (!res.ok) return {ok: false, reason: `HTTP ${res.status}`};
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1000) return {ok: false, reason: `PDF 太小（${buf.length}B）`};
    fs.writeFileSync(outPath, buf);
    return {ok: true, bytes: buf.length, path: outPath};
  } catch (e) {
    return {ok: false, reason: String(e?.message ?? e).slice(0, 120)};
  }
}

/**
 * 抽 PDF 全文（pypdf 或 pymupdf；stdout 返回）。
 * 不显式指定 python 时自动找本机装了 PDF 库的 Python（WorkBuddy 内置 python 无库时自动回退到用户安装的 Python）；
 * 显式传 python 时只试那一个（保持测试桩与调用方覆盖语义）。
 */
export function extractPdfText(pdfPath, {python = null, script = PDF_SCRIPT, timeoutMs = 120000} = {}) {
  // Windows 下 URL.pathname 会带前导 / 和 %E5 编码，必须用 fileURLToPath 转本地路径
  const scriptPath = script instanceof URL ? fileURLToPath(script) : String(script);
  let py = python;
  if (!py) {
    const found = findPdfPython();
    if (!found.python) {
      const err = new Error(
        `找不到装有 pypdf/pymupdf 的 Python（已试 ${found.tried.slice(0, 4).join('、')} 等 ${found.tried.length} 个），请设 SORFTIME_PYTHON 指向装了库的 python.exe`,
      );
      err.name = 'PDFPythonNotFoundError';
      throw err;
    }
    py = found.python;
  }
  try {
    const out = execFileSync(py, [scriptPath, pdfPath], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      timeout: timeoutMs,
      windowsHide: true,
      // 只捕获不直通 stderr：扫描件/坏 PDF 失败是常见路径，别把 Python Traceback 刷进调用方（如 WorkBuddy 会话）日志
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return String(out ?? '');
  } catch (e) {
    const wrapped = new Error(shortExecError(e));
    wrapped.name = 'PDFExtractError';
    throw wrapped;
  }
}

/**
 * Google Patents 页面里的权利要求文本（PDF 是扫描件/没有文字层时的兜底）。
 * 只取 <section itemprop="claims">，去掉标签；拿不到返回 null。
 */
export function claimsFromHtml(html) {
  const m = String(html ?? '').match(/<section[^>]*itemprop="claims"[^>]*>([\s\S]*?)<\/section>/i);
  if (!m) return null;
  const text = m[1]
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length >= 100 ? text : null;
}

export async function claimsFromGooglePatents(publicationNo, {fetchImpl = globalThis.fetch} = {}) {
  const no = String(publicationNo ?? '').trim();
  if (!no) return {ok: false, reason: '缺公告号'};
  try {
    const url = `https://patents.google.com/patent/${encodeURIComponent(no)}/en`;
    const res = await fetchTextWithProxy(url, {
      headers: {'user-agent': 'Mozilla/5.0 sorftime-workflow'},
      timeoutMs: 20000,
      fetchImpl,
    });
    if (!res.ok) return {ok: false, reason: `Google Patents HTTP ${res.status}`};
    const text = claimsFromHtml(await res.text());
    if (!text) return {ok: false, reason: 'Google Patents 页面没有权利要求段'};
    return {ok: true, text, url};
  } catch (e) {
    return {ok: false, reason: `Google Patents 没连上：${String(e?.message ?? e).slice(0, 80)}`};
  }
}

/**
 * 取一件专利的权利要求文本（缓存到 out/patent-evidence/<asin>/<no>.claims.txt）。
 * 顺序：PDF 文字层 → Google Patents HTML（扫描件 PDF 没有文字层，必须兜底）。
 * @returns {{ok:true, text:string, source:string, pdfPath:string|null, textPath:string, cached:boolean}|{ok:false, reason:string}}
 */
export async function claimsFromPdf({
  pdfUrl,
  outDir,
  no,
  fetchImpl = globalThis.fetch,
  extractImpl = null,
  ocrImpl = null,
} = {}) {
  if (!no) return {ok: false, reason: '缺公告号'};
  if (!outDir) return {ok: false, reason: '缺输出目录'};
  fs.mkdirSync(outDir, {recursive: true});
  const textPath = join(outDir, `${no}.claims.txt`);
  if (fs.existsSync(textPath) && fs.statSync(textPath).size > 100) {
    return {
      ok: true,
      text: fs.readFileSync(textPath, 'utf8'),
      source: 'cache',
      pdfPath: join(outDir, `${no}.pdf`),
      textPath,
      cached: true,
    };
  }
  const pdfPath = join(outDir, `${no}.pdf`);
  let pdfReason = null;
  if (pdfUrl) {
    if (!fs.existsSync(pdfPath)) {
      const dl = await downloadPdf(pdfUrl, pdfPath, {fetchImpl});
      if (!dl.ok) pdfReason = `下载失败：${dl.reason}`;
    }
    if (!pdfReason) {
      try {
        const text = extractImpl ? String(extractImpl(pdfPath)) : extractPdfText(pdfPath);
        if (text.trim().length >= 100) {
          fs.writeFileSync(textPath, text, 'utf8');
          return {ok: true, text, source: 'pdf', pdfPath, textPath, cached: false};
        }
        pdfReason = 'PDF 没有文字层（扫描件）';
      } catch (e) {
        pdfReason = `PDF 解析失败：${shortExecError(e)}`;
      }
    }
    // 扫描件没有文字层：本地 OCR 兜底（RapidOCR，按双栏切页）
    if ((!extractImpl || ocrImpl) && (!pdfReason || /没有文字层|解析失败/.test(pdfReason))) {
      try {
        const ocrText = ocrImpl
          ? String(ocrImpl(pdfPath))
          : extractPdfText(pdfPath, {script: OCR_SCRIPT, timeoutMs: 300000});
        if (ocrText.trim().length >= 100) {
          fs.writeFileSync(textPath, ocrText, 'utf8');
          return {ok: true, text: ocrText, source: 'pdf-ocr', pdfPath, textPath, cached: false};
        }
      } catch {
        /* OCR 也失败就走 Google 兜底 */
      }
    }
  } else {
    pdfReason = '没有 pdf_url';
  }
  // 扫描件/下载失败 → Google Patents HTML 兜底
  const gp = await claimsFromGooglePatents(no, {fetchImpl});
  if (gp.ok) {
    fs.writeFileSync(textPath, gp.text, 'utf8');
    return {
      ok: true,
      text: gp.text,
      source: 'google-patents',
      pdfPath: fs.existsSync(pdfPath) ? pdfPath : null,
      textPath,
      cached: false,
    };
  }
  // 代理提示只在最终失败返回处统一拼一次（避免与 Google Patents 层重复两遍）
  const hint = proxyFailureHint();
  return {ok: false, reason: `${pdfReason}；${gp.reason}${hint ? ' ' + hint : ''}`};
}
