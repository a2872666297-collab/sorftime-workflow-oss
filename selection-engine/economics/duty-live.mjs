// duty-live.mjs — 关税税率联网核实（2026-12-02）
//
// 为什么要有这个模块：关税一直在变，写死在 duty-us.mjs 的表里必然过期。2026-12-02 用户指出
// "为啥不是选到那个品之后，工作流自动调用联网调研去搜，就非得写在工作流里吗"。
// 所以算账前先查官方税表，查到就用最新的，并把来源 URL、抓取时间、原始回包落盘；查不到才退回本地快照。
//
// 三个官方接口（美国国际贸易委员会 USITC，公开、免费、免密钥，不走 Sorftime 接口、不花积分）：
//   ① 完整品目税表（新品自动找税号）：https://hts.usitc.gov/reststop/exportList?from=<4位>&to=<4位+1>&format=JSON&styles=false
//      → 先由本地模型判 1–2 个 4 位品目，程序实时拉官方税则树，再让模型只能从官表真实 8 位税号里挑（不许编、不传税率）
//   ② 基础税率（MFN general）：https://hts.usitc.gov/reststop/search?keyword=<税号> → JSON，看该税号的 general 列
//   ③ 301 清单归属：USITC《China Tariffs》PDF（按 release 更新）→ 税号对应的 99 章税号（如 9903.88.15）
//      → 再用 ② 查那个 99 章税号的 "+ x%"
//   《China Tariffs》文件头自己写明：不含 301 强迫劳动相关的附加税（见 99 章 U.S. note 52），那一层没有结构化来源，
//   仍用 duty-us.mjs 的快照并带核实日期——这一层变了只能靠人工复核（freshness.mjs 月度提醒）。
//
// 源探测记录（2026-12-02 实测，解释为何走"本地模型定品目 + USITC exportList"而不是直搜）：
//   - USITC /search?keyword=<商品名>：单字 OR 匹配，搜 dog brush 返回活狗（0106），搜 garlic press 返回鲜蒜（0703），不能用于新品归类；
//   - CBP CROSS（rulings.cbp.gov/api/search）：HTTP 403 WAF 拦截（"Security parameters are missing"）；
//   - UK Trade Tariff /api/v2/search：12 个日常亚马逊商品 11 个空结果；/api/v2/beta/search HTTP 404；
//   - USITC /exportList：HTTP 200 纯 JSON，官方一手完整层级树与税率，实测 12/12 陌生新品全部命中真实官方税号。
//
// 纪律：
//   - 联网失败、离线测试（SORFTIME_WEB_DISABLED=1）、本机没有 pdftotext / 没开本地模型 → 返回 ok:false 并说明原因，由调用方退回快照；
//   - 原始回包写进缓存文件（TTL 7 天），报告引用时带 URL 与抓取日期；
//   - 复合税率（从量 / 混合）认不出就明说"认不出"，不猜。

import {existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {pdfPythonCandidates} from '../platforms/core/python-pdf.mjs';
import {runTask} from '../local/tasks.mjs';
import {suggestHtsFor} from './duty-us.mjs';

export const HTS_SEARCH_URL = 'https://hts.usitc.gov/reststop/search?keyword=';
export const HTS_EXPORT_URL = 'https://hts.usitc.gov/reststop/exportList';
export const CHINA_TARIFFS_URL = 'https://hts.usitc.gov/reststop/file?release=currentRelease&filename=China%20Tariffs';
/** 官方税表的缓存时长：HTS 按 release 更新，一年改不了几次；7 天足够新鲜，又不至于每次跑都打官方接口 */
export const DUTY_LIVE_TTL_HOURS = 24 * 7;
export const digitsOf = (s) => String(s ?? '').replace(/[^0-9]/g, '');
/** 8 位税号的带点写法：95069100 → 9506.91.00 */
export const dots8 = (s) => {
  const d = digitsOf(s).slice(0, 8);
  return d.length === 8 ? `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6, 8)}` : '';
};
/** general 列 → 从价百分比。"4.6%" → 4.6；"Free" → 0；"6.5¢/kg" 这类复合税率 → null（本模型不算） */
export function parseAdValoremPct(text) {
  const t = String(text ?? '').trim();
  if (/^free$/i.test(t)) return 0;
  const m = /^(\d+(?:\.\d+)?)\s*%$/.exec(t);
  return m ? Number(m[1]) : null;
}
/**
 * HTS general 列里的简单税率：
 *   - Free / 17.6% → 纯从价；
 *   - 3¢ each + 3% → 每件 3 美分从量 + 3% 从价（8213 剪刀就是这种复合写法）。
 * 只认这两类能算清的；6.5¢/kg 这类按重量复合税不猜。
 * @returns {{ratePct:number, specificUsdPerUnit:number|null}|null}
 */
export function parseDutyRateText(text) {
  const t = String(text ?? '').trim();
  const adValorem = parseAdValoremPct(t);
  if (adValorem !== null) return {ratePct: adValorem, specificUsdPerUnit: null};
  const m = /^([0-9]*\.?[0-9]+)\s*\u00a2\s*(?:each)?\s*\+\s*([0-9]*\.?[0-9]+)\s*%$/i.exec(t);
  if (m) return {ratePct: Number(m[2]), specificUsdPerUnit: Number(m[1]) / 100};
  return null;
}
/** 99 章的写法："The duty provided in the applicable subheading + 7.5%" → 7.5 */
export function parseChapter99Rate(general) {
  const m = /\+\s*(\d+(?:\.\d+)?)\s*%/.exec(String(general ?? ''));
  return m ? Number(m[1]) : null;
}
/**
 * 官方税表搜索回包 → 基础税率。
 * 统计位（10 位）那一行自己不带税率，税率在 8 位父行上；反过来，没有统计细分的 8 位税号（如 4419.11.00）
 * 官方税表直接写成 10 位带 .00 的行（4419.11.00.00）。所以精确行、8 位补 00 行、8 位父行都要认。
 */
export function parseHtsSearch(json, hts) {
  const want = digitsOf(hts);
  if (!Array.isArray(json) || !want) return {ok: false, reason: '官方税表没返回记录'};
  const rows = json.filter((x) => x && typeof x.htsno === 'string');
  const exact = rows.find((x) => digitsOf(x.htsno) === want);
  const zeroStat = want.length === 8 ? rows.find((x) => digitsOf(x.htsno) === `${want}00`) : null;
  const parent = rows.find((x) => digitsOf(x.htsno) === want.slice(0, 8));
  const row = exact ?? zeroStat ?? parent ?? null;
  if (!row) return {ok: false, reason: `官方税表里没有 ${hts}`};
  const rateRow = String(row.general ?? '').trim() ? row : (parent ?? zeroStat ?? null);
  if (!rateRow) return {ok: false, reason: `${hts} 没有基础税率行`};
  const general = String(rateRow.general ?? '').trim();
  const parsedRate = parseDutyRateText(general);
  if (parsedRate === null) {
    return {
      ok: false,
      reason: `${hts} 的 general 是「${general}」，不是单纯的从价百分比，本模型不算复合税率`,
      general,
      htsno: rateRow.htsno,
    };
  }
  return {
    ok: true,
    ...parsedRate,
    general,
    htsno: rateRow.htsno,
    description: rateRow.description ?? null,
    statOnly: Boolean(exact && rateRow !== exact),
  };
}
export const cleanHtml = (s) =>
  String(s ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
/**
 * 解析 USITC exportList 回包（一个 4 位品目下的完整官方税则树）→ 带层级路径的 8 位税率条目。
 *
 * 实测踩过的三个坑（2026-12-02）：
 *   1. exportList?from=7323&to=7324 末尾会顺带 7324 的头行，必须按 heading4 截断；
 *   2. 没有 10 位统计细分的税号（如 8210.00.00.00），税率直接挂在 10 位行上，不能只认 digits.length === 8；
 *   3. indent=0 的品目总述动辄 200+ 字，若拼进每条再截断会把叶子描述切光——总述单独放表头，子目只拼 indent>=1，
 *      且下方统计位里有兜底 Other 时必须保留 "and Other (catch-all)"，否则 6307.90.98 看着像只含国旗和口罩。
 */
export function parseHeadingTree(rows, heading4) {
  const code4 = digitsOf(heading4).slice(0, 4);
  if (!Array.isArray(rows) || code4.length !== 4) return {heading: code4, headingDesc: '', entries: []};
  const stack = [];
  let headingDesc = '';
  let entered = false;
  const seen8 = new Set();
  const entries = [];
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (!r || typeof r !== 'object') continue;
    const d = digitsOf(r.htsno);
    if (d.length >= 4) {
      if (d.startsWith(code4)) entered = true;
      else if (entered) break;
      else continue;
    } else if (!entered) {
      continue;
    }
    const indent = Math.max(0, Number(r.indent ?? 0) || 0);
    stack.length = indent;
    const desc = cleanHtml(r.description);
    stack[indent] = desc;
    if (indent === 0 && d.startsWith(code4) && !headingDesc) headingDesc = desc;
    const general = String(r.general ?? '').trim();
    if (d.length >= 8 && d.startsWith(code4) && general) {
      const hts = dots8(r.htsno);
      if (!hts || seen8.has(hts)) continue;
      seen8.add(hts);
      const children = [];
      let hasCatchAllOther = false;
      for (let j = i + 1; j < rows.length; j += 1) {
        const cj = rows[j];
        const cd = digitsOf(cj?.htsno);
        if (cd.length >= 4 && !cd.startsWith(code4)) break;
        const cind = Math.max(0, Number(cj?.indent ?? 0) || 0);
        if (cind <= indent) break;
        const cdesc = cleanHtml(cj?.description);
        if (!cdesc) continue;
        if (/^other:?$/i.test(cdesc)) hasCatchAllOther = true;
        else children.push(cdesc);
      }
      const subParts =
        indent === 0
          ? [desc]
          : stack
              .slice(1)
              .filter(Boolean)
              .map((p, idx, arr) => (idx === arr.length - 1 ? p : p.slice(0, 70)));
      let hint = '';
      if (children.length || hasCatchAllOther) {
        const examples = children.slice(0, 4).join('; ').slice(0, 100);
        hint = hasCatchAllOther
          ? ` [${examples ? `e.g. ${examples}; ` : ''}and Other (catch-all)]`
          : ` [includes: ${examples}]`;
      }
      entries.push({hts, rawHts: String(r.htsno), general, heading: code4, path: subParts.join(' > ') + hint});
    }
  }
  return {heading: code4, headingDesc: headingDesc.slice(0, 200), entries};
}
export const CHINA_301_LINE = /^[ \t\f]*(\d{4}\.\d{2}\.\d{2}(?:\.?\d{2})?)[ \t]+(9903\.\d{2}\.\d{2})[ \t]*$/;
/**
 * 《China Tariffs》文本（pdftotext -layout）→ 该税号的 301 归属详情。
 *
 * 2026-12-02 审计全表 10,460 行发现的两处格式细节：
 *   - pdftotext 每页首行带换页符 \f，行尾可能带 \r\n；
 *   - 部分税号（如 6307.90.98）在清单里按 10 位无点写法列出（6307.90.9825 / 6307.90.9844 / 6307.90.9891），
 *     且不同统计位可能对应不同 99 章税号（口罩 9903.91.07 vs 其他 9903.88.15）。
 * 规则：10 位先精确匹配再退 8 位；8 位先精确匹配再看 10 位子行——全部子行同一 99 章就用它，
 * 若分裂成多个不同 99 章就报 split:true，绝不把"不同统计位税率不同"当成"无 301 附加"。
 */
export function parseChina301Detail(text, hts) {
  const digits = digitsOf(hts);
  if (digits.length < 8) return {authority: null, exact: false, split: false, authorities: []};
  const d8 = digits.slice(0, 8);
  const d10 = digits.length >= 10 ? digits.slice(0, 10) : null;
  let match10 = null;
  let match8 = null;
  const children10 = [];
  for (const line of String(text ?? '')
    .replace(/\r/g, '')
    .split('\n')) {
    const m = CHINA_301_LINE.exec(line);
    if (!m) continue;
    const ld = digitsOf(m[1]);
    const auth = m[2];
    if (d10 && ld === d10) {
      match10 = auth;
      break;
    }
    if (ld === d8) match8 = auth;
    else if (ld.length === 10 && ld.startsWith(d8)) children10.push({hts10: m[1], authority: auth});
  }
  if (match10) return {authority: match10, exact: true, split: false, authorities: [match10]};
  if (match8) return {authority: match8, exact: true, split: false, authorities: [match8]};
  if (!children10.length) return {authority: null, exact: false, split: false, authorities: []};
  const unique = [...new Set(children10.map((x) => x.authority))];
  if (unique.length === 1) return {authority: unique[0], exact: false, split: false, authorities: unique};
  return {authority: null, exact: false, split: true, authorities: unique, subheadings: children10};
}
/** 《China Tariffs》文本（pdftotext -layout）→ 该税号对应的 99 章税号；不在清单里或 10 位分裂返回 null */
export function parseChina301List(text, hts) {
  return parseChina301Detail(text, hts).authority;
}
// ---------------------------------------------------------------- 联网 + 缓存

export const isoDate = (d) =>
  (d instanceof Date && !Number.isNaN(d.getTime()) ? d : new Date()).toISOString().slice(0, 10);
export const isoNow = (d) => (d instanceof Date && !Number.isNaN(d.getTime()) ? d : new Date()).toISOString();
export function readCache(file, now, ttlHours) {
  try {
    if (!existsSync(file)) return null;
    const c = JSON.parse(readFileSync(file, 'utf8'));
    const ageH = (now.getTime() - Date.parse(c.fetchedAt)) / 3600000;
    if (!Number.isFinite(ageH) || ageH < 0 || ageH > ttlHours) return null;
    return c;
  } catch {
    return null;
  }
}
export function writeCache(file, body) {
  try {
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, JSON.stringify(body));
  } catch {
    /* 缓存写不进去不影响结论，只是下次还得重新查 */
  }
}
export async function getWithTimeout(fetchImpl, url, as, {timeoutMs}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {signal: ctrl.signal, headers: {'user-agent': 'sorftime-workflow/duty-live'}});
    if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 'no response'}`);
    return await (as === 'json' ? res.json() : res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}
/** pdftotext（poppler）从 stdin 读 PDF、往 stdout 吐文本；没有就退回本机 python 的 pypdf/fitz */
export function pdfToTextDefault(buf) {
  const probe = spawnSync('pdftotext', ['-v'], {encoding: 'utf8'});
  if (!probe.error) {
    const r = spawnSync('pdftotext', ['-layout', '-', '-'], {input: buf, maxBuffer: 64 * 1024 * 1024});
    const text = Buffer.from(r.stdout ?? '').toString('utf8');
    if (r.status === 0 && text.trim()) return {ok: true, text};
  }
  const py = pythonPdfText(buf);
  if (py.ok) return py;
  if (probe.error) return {ok: false, reason: `本机没有 pdftotext（poppler）；${py.reason}`};
  return {ok: false, reason: `pdftotext 没吐出文本；${py.reason}`};
}
export const PY_PDF_SCRIPT = fileURLToPath(new URL('../tools/pdf_extract.py', import.meta.url));
/** 没有 pdftotext 时的兜底：写临时文件 → python（fitz/pypdf）抽文本 */
export function pythonPdfText(buf) {
  const tmp = join(tmpdir(), `sorftime-duty-${process.pid}-${Date.now()}.pdf`);
  try {
    writeFileSync(tmp, buf);
  } catch (e) {
    return {ok: false, reason: `临时 PDF 写不了：${String(e?.message ?? e).slice(0, 80)}`};
  }
  const candidates = pdfPythonCandidates({env: process.env});
  let last = null;
  for (const py of candidates) {
    const r = spawnSync(py, [PY_PDF_SCRIPT, tmp, 'rows'], {
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024,
      timeout: 120000,
    });
    if (!r.error && r.status === 0 && String(r.stdout ?? '').trim()) {
      try {
        unlinkSync(tmp);
      } catch {
        /* ignore */
      }
      return {ok: true, text: String(r.stdout)};
    }
    last = r.error ? r.error.message : `status ${r.status}`;
  }
  try {
    unlinkSync(tmp);
  } catch {
    /* ignore */
  }
  return {ok: false, reason: `python 也抽不出 PDF：${last}`};
}
/**
 * 查一个税号在官方税表里的 general 列。
 * @returns {Promise<{ok:boolean, ratePct?:number, general?:string, htsno?:string, description?:string, reason?:string, url:string, fetchedAt?:string, cached?:boolean}>}
 */
export async function lookupHtsRate(
  hts,
  {cacheDir, now = new Date(), ttlHours = DUTY_LIVE_TTL_HOURS, fetchImpl = globalThis.fetch, timeoutMs = 20000} = {},
) {
  const code8 = dots8(hts);
  if (!code8) return {ok: false, reason: '税号格式不对', url: ''};
  const url = `${HTS_SEARCH_URL}${encodeURIComponent(code8)}`;
  if (!cacheDir) return {ok: false, reason: '没给缓存目录', url};
  const file = join(cacheDir, `hts-${code8.replace(/\./g, '')}.json`);
  let hit;
  try {
    hit = readCache(file, now, ttlHours);
  } catch {
    hit = null;
  }
  let json = hit?.json;
  let fetchedAt = hit?.fetchedAt;
  const cached = Boolean(hit);
  if (!hit) {
    try {
      json = await getWithTimeout(fetchImpl, url, 'json', {timeoutMs});
    } catch (err) {
      return {ok: false, reason: `官方税表没连上：${String(err?.message ?? err).slice(0, 80)}`, url};
    }
    fetchedAt = isoNow(now);
    writeCache(file, {url, fetchedAt, json});
  }
  const parsed = parseHtsSearch(json, hts);
  return {...parsed, url, fetchedAt, cached};
}

/**
 * 查一个税号在 USITC《China Tariffs》里的 301 归属与加征比例。
 * 不在清单里 → {ok:true, authority:null, ratePct:0}（这是官方清单给出的"没有 301 附加"，不是没查到）。
 */
export async function lookupChina301(
  hts,
  {
    cacheDir,
    now = new Date(),
    ttlHours = DUTY_LIVE_TTL_HOURS,
    fetchImpl = globalThis.fetch,
    timeoutMs = 60000,
    pdfToText = pdfToTextDefault,
  } = {},
) {
  const code8 = dots8(hts);
  if (!code8) return {ok: false, reason: '税号格式不对', url: ''};
  if (!cacheDir) return {ok: false, reason: '没给缓存目录', url: CHINA_TARIFFS_URL};
  const file = join(cacheDir, 'china-tariffs.json');
  let hit;
  try {
    hit = readCache(file, now, ttlHours);
  } catch {
    hit = null;
  }
  let text = hit?.text;
  let fetchedAt = hit?.fetchedAt;
  let cached = Boolean(hit);
  if (!hit) {
    let buf;
    try {
      buf = await getWithTimeout(fetchImpl, CHINA_TARIFFS_URL, 'arrayBuffer', {timeoutMs});
    } catch (err) {
      return {
        ok: false,
        reason: `USITC 中国关税清单没连上：${String(err?.message ?? err).slice(0, 80)}`,
        url: CHINA_TARIFFS_URL,
      };
    }
    const pdf = await pdfToText(Buffer.from(buf));
    if (!pdf.ok) return {ok: false, reason: pdf.reason, url: CHINA_TARIFFS_URL};
    text = pdf.text;
    fetchedAt = isoNow(now);
    cached = false;
    writeCache(file, {url: CHINA_TARIFFS_URL, fetchedAt, text});
  }
  const detail = parseChina301Detail(text, hts);
  if (detail.split) {
    return {
      ok: false,
      reason: `${code8} 下不同 10 位统计码的 301 税号不同（${detail.authorities.join(' / ')}），需给 10 位统计码确认`,
      splitAuthorities: detail.authorities,
      url: CHINA_TARIFFS_URL,
      fetchedAt,
      cached,
    };
  }
  const authority = detail.authority;
  if (!authority)
    return {
      ok: true,
      authority: null,
      ratePct: 0,
      url: CHINA_TARIFFS_URL,
      fetchedAt,
      cached,
      note: `USITC《China Tariffs》里没有 ${code8}：无 301 附加`,
    };
  // 99 章那一行的 general 写法是"the duty provided in the applicable subheading + 7.5%"，不是单纯的从价百分比，
  // 所以这里不看 lookupHtsRate 的 ok（它只认 "x%"），只拿原文自己解析
  const rate = await lookupHtsRate(authority, {cacheDir, now, ttlHours, fetchImpl, timeoutMs});
  const ratePct = parseChapter99Rate(rate.general);
  if (!rate.general || ratePct === null) {
    return {
      ok: false,
      reason: rate.reason ?? `99 章 ${authority} 的写法认不出：${rate.general ?? ''}`,
      url: rate.url ?? CHINA_TARIFFS_URL,
      fetchedAt,
    };
  }
  return {
    ok: true,
    authority,
    ratePct,
    general: rate.general,
    url: rate.url,
    listUrl: CHINA_TARIFFS_URL,
    fetchedAt,
    cached,
  };
}
/**
 * 算账前的一次联网核实：基础税率 + 301 归属。任何一步失败都不抛，只在结果里说明原因，调用方退回本地快照。
 * @returns {Promise<{ok:boolean, checkedAt:string, base:object|null, baseError:string|null, section301:object|null, section301Error:string|null, sources:string[], note:string}|null>}
 */
export async function liveDutyFor({
  hts,
  origin = 'CN',
  cacheDir,
  now = new Date(),
  ttlHours = DUTY_LIVE_TTL_HOURS,
  fetchImpl = globalThis.fetch,
  pdfToText,
  log = null,
} = {}) {
  if (!digitsOf(hts)) return null;
  if (process.env.SORFTIME_WEB_DISABLED === '1') {
    return {
      ok: false,
      checkedAt: isoDate(now),
      base: null,
      baseError: '离线模式，没联网核实',
      section301: null,
      section301Error: '离线模式，没联网核实',
      sources: [],
      note: '离线模式：用本地快照',
    };
  }
  if (!cacheDir)
    return {
      ok: false,
      checkedAt: isoDate(now),
      base: null,
      baseError: '没给缓存目录',
      section301: null,
      section301Error: null,
      sources: [],
      note: '用本地快照',
    };
  const o = {cacheDir, now, ttlHours, fetchImpl, pdfToText};
  let base = null;
  let s301 = null;
  try {
    base = await lookupHtsRate(hts, o);
    if (String(origin).toUpperCase() === 'CN')
      s301 = await lookupChina301(hts, {...o, pdfToText: pdfToText ?? pdfToTextDefault});
  } catch (err) {
    return {
      ok: false,
      checkedAt: isoDate(now),
      base,
      baseError: base && !base.ok ? base.reason : null,
      section301: null,
      section301Error: `联网核实出错：${String(err?.message ?? err).slice(0, 80)}`,
      sources: base?.url ? [base.url] : [],
      note: '联网核实没完成，用本地快照',
    };
  }
  const baseOk = Boolean(base?.ok);
  const s301Ok = String(origin).toUpperCase() !== 'CN' || Boolean(s301?.ok);
  const out = {
    ok: baseOk && s301Ok,
    checkedAt: isoDate(now),
    base: baseOk ? base : null,
    baseError: baseOk ? null : (base?.reason ?? '没查到基础税率'),
    section301: String(origin).toUpperCase() === 'CN' ? (s301Ok ? s301 : null) : null,
    section301Error: String(origin).toUpperCase() === 'CN' && !s301Ok ? (s301?.reason ?? '没查到 301 归属') : null,
    sources: [base?.url, s301?.listUrl ?? s301?.url].filter(Boolean),
    note: '基础税率与 301 归属联网核实；对华附加那一层没有结构化来源，仍用本地快照（带核实日期）',
  };
  const baseLabel = baseOk
    ? `${base.ratePct}%${Number(base.specificUsdPerUnit) > 0 ? ` + $${Number(base.specificUsdPerUnit)}/件` : ''}`
    : `没查到（${out.baseError}）`;
  log?.(
    `关税联网核实 ${dots8(hts)}：基础 ${baseLabel}；301 ${s301Ok ? (s301.authority ? `${s301.authority} +${s301.ratePct}%` : '不在清单里') : `没查到（${out.section301Error}）`}；来源 ${out.sources.join(' ')}`,
  );
  return out;
}
/**
 * 拉取美国海关官网（USITC exportList）某一个 4 位品目的完整税则树（7 天缓存，免费免密钥）。
 * @returns {Promise<{ok:boolean, heading?:string, headingDesc?:string, entries?:Array, reason?:string, url:string, fetchedAt?:string, cached?:boolean}>}
 */
export async function lookupHtsHeading(
  heading4,
  {cacheDir, now = new Date(), ttlHours = DUTY_LIVE_TTL_HOURS, fetchImpl = globalThis.fetch, timeoutMs = 20000} = {},
) {
  const code = digitsOf(heading4).slice(0, 4);
  const chapter = code.length === 4 ? Number(code.slice(0, 2)) : 0;
  if (code.length !== 4 || chapter < 1 || chapter > 97)
    return {ok: false, reason: `品目格式不对（需要 01–97 章的 4 位数字）：${heading4}`, url: ''};
  const next = String(Number(code) + 1).padStart(4, '0');
  const url = `${HTS_EXPORT_URL}?from=${code}&to=${next}&format=JSON&styles=false`;
  if (!cacheDir) return {ok: false, reason: '没给缓存目录', url};
  const file = join(cacheDir, `hts-heading-${code}.json`);
  let hit;
  try {
    hit = readCache(file, now, ttlHours);
  } catch {
    hit = null;
  }
  let json = hit?.json;
  let fetchedAt = hit?.fetchedAt;
  const cached = Boolean(hit);
  if (!hit) {
    try {
      json = await getWithTimeout(fetchImpl, url, 'json', {timeoutMs});
    } catch (err) {
      return {ok: false, reason: `官方品目税表 ${code} 没连上：${String(err?.message ?? err).slice(0, 80)}`, url};
    }
    if (!Array.isArray(json)) return {ok: false, reason: `官方品目税表 ${code} 返回格式异常`, url};
    fetchedAt = isoNow(now);
    writeCache(file, {url, fetchedAt, json});
  }
  const tree = parseHeadingTree(json, code);
  if (!tree.entries.length)
    return {ok: false, reason: `官方税表里没有 ${code} 下的 8 位税率条目`, url, fetchedAt, cached};
  return {ok: true, ...tree, url, fetchedAt, cached};
}
/**
 * 不认识的新品：自动联网查美国海关官网完整税表，找最贴合的候选 8 位税号。
 *
 * 两步分工（严守"模型不编数、不编税号"铁律）：
 *   1. 本地模型（hts-headings）看商品名/类目 → 给 1–2 个最可能的 4 位 HS 品目；
 *   2. 程序实时联网查 USITC exportList 拉官方真实 8 位条目树（7 天缓存）；
 *   3. 本地模型（hts-pick）只能在官表返回的真实列表里选 1 个 id（不传税率，校验器锁死 id 必须来自输入）。
 * 任何一步失败都不抛，返回 ok:false 并写明原因。
 */
export async function discoverHtsLive({
  title = '',
  category = '',
  keyword = '',
  cacheDir,
  now = new Date(),
  ttlHours = DUTY_LIVE_TTL_HOURS,
  fetchImpl = globalThis.fetch,
  timeoutMs = 20000,
  runLocal = runTask,
  useLocal = true,
  log = null,
} = {}) {
  const cleanTitle = String(title ?? '').trim();
  const cleanKw = String(keyword ?? '').trim();
  if (!cleanTitle && !cleanKw) return {ok: false, reason: '没有商品标题或关键词，没法联网找税号'};
  if (process.env.SORFTIME_WEB_DISABLED === '1') return {ok: false, reason: '离线模式，没联网找税号'};
  if (!useLocal) return {ok: false, reason: '已关闭本地模型（--no-local），没法自动帮新品找税号'};
  if (!cacheDir) return {ok: false, reason: '没给缓存目录'};

  const productInput = {title: cleanTitle, category: String(category ?? '').trim(), keyword: cleanKw};
  let headRes;
  try {
    headRes = await runLocal('hts-headings', productInput);
  } catch (err) {
    return {ok: false, reason: `本地模型判品目出错：${String(err?.message ?? err).slice(0, 80)}`};
  }
  if (!headRes?.ok || !headRes.value?.headings?.length) {
    const why =
      headRes?.available === false
        ? '本机没开本地模型（llama-server），没法自动帮新品联网找税号'
        : `本地模型没判出合法 4 位品目（${headRes?.errors?.[0] ?? headRes?.reason ?? '原因未记录'}）`;
    return {ok: false, reason: why, localAvailable: headRes?.available !== false};
  }

  const trees = [];
  const fetchErrors = [];
  for (const h of headRes.value.headings.slice(0, 2)) {
    const t = await lookupHtsHeading(h, {cacheDir, now, ttlHours, fetchImpl, timeoutMs});
    if (t.ok) trees.push(t);
    else fetchErrors.push(`${h}: ${t.reason}`);
  }
  if (!trees.length) {
    return {
      ok: false,
      reason: `美国海关官网品目税表没拉到（${fetchErrors.join('；') || '空结果'}）`,
      triedHeadings: headRes.value.headings,
    };
  }

  // 2 个品目时均匀分配名额（每品目 ≤60 条），避免第一个大品目把第二个品目挤没；单品目最多 120 条
  const perCap = trees.length > 1 ? 60 : 120;
  const flat = [];
  const treeByHeading = new Map();
  for (const t of trees) {
    treeByHeading.set(t.heading, t);
    for (const e of t.entries.slice(0, perCap)) flat.push(e);
  }
  const candidates = flat.map((e, i) => ({id: i + 1, hts: e.hts, desc: e.path}));
  const headingsSummary = trees.map((t) => ({heading: t.heading, description: t.headingDesc}));

  let pickRes;
  try {
    pickRes = await runLocal('hts-pick', {product: productInput, headings: headingsSummary, candidates});
  } catch (err) {
    return {
      ok: false,
      reason: `本地模型挑官方税号出错：${String(err?.message ?? err).slice(0, 80)}`,
      triedHeadings: trees.map((t) => t.heading),
    };
  }
  if (!pickRes?.ok) {
    return {
      ok: false,
      reason: `本地模型没能从官方税表里挑出税号（${pickRes?.errors?.[0] ?? pickRes?.reason ?? '原因未记录'}）`,
      triedHeadings: trees.map((t) => t.heading),
      sources: trees.map((t) => t.url),
    };
  }
  if (pickRes.value.id === null) {
    return {
      ok: false,
      reason: `查了美国海关税表（品目 ${trees.map((t) => t.heading).join('、')}），没有贴合子目：${pickRes.value.reason}`,
      triedHeadings: trees.map((t) => t.heading),
      sources: trees.map((t) => t.url),
    };
  }

  const picked = flat[pickRes.value.id - 1];
  const srcTree = treeByHeading.get(picked.heading);
  const checkedAt = isoDate(now);
  const out = {
    ok: true,
    hts: picked.hts,
    rawHts: picked.rawHts,
    general: picked.general,
    officialDesc: picked.path,
    heading: picked.heading,
    headingDesc: srcTree?.headingDesc ?? '',
    reason: pickRes.value.reason,
    url: srcTree?.url ?? '',
    sources: trees.map((t) => t.url).filter(Boolean),
    checkedAt,
    cached: Boolean(srcTree?.cached),
    basis: `联网查美国海关税表找到候选 ${picked.hts}（${pickRes.value.reason}），归类以报关行为准`,
  };
  log?.(
    `自动联网找税号：查美国海关税表（品目 ${trees.map((t) => t.heading).join('、')}）→ 候选 ${out.hts}（${out.reason}）；来源 ${out.url}`,
  );
  return out;
}

/**
 * 为一个商品确定要拿去算关税的税号（四级顺序）：
 *   1. 调用方显式给了 --hts → 直接用（source='given'）
 *   2. 联网查美国海关官网完整税表（discoverHtsLive）→ 任意新品都能查到官方真实 8 位税号（source='live-candidate'）
 *   3. 离线 / 断网 / 没开本地模型 / 官网没查出 → 退回本地快捷表 suggestHtsFor（唯一命中才用，source='local-candidate'）
 *   4. 还是没有 → hts:null，附具体原因，绝不按 0 算。
 */
export async function resolveHtsForProduct({
  hts = null,
  title = '',
  category = '',
  keyword = '',
  cacheDir = null,
  useLocal = true,
  now = new Date(),
  ttlHours = DUTY_LIVE_TTL_HOURS,
  fetchImpl = globalThis.fetch,
  timeoutMs = 20000,
  runLocal = runTask,
  log = null,
} = {}) {
  if (hts && digitsOf(hts)) {
    return {hts: String(hts).trim(), basis: 'given', reason: null, discovery: null, note: null};
  }
  const disc = await discoverHtsLive({
    title,
    category,
    keyword,
    cacheDir,
    now,
    ttlHours,
    fetchImpl,
    timeoutMs,
    runLocal,
    useLocal,
    log,
  });
  if (disc.ok && disc.hts) {
    return {hts: disc.hts, basis: 'live-candidate', reason: disc.reason, discovery: disc, note: disc.basis};
  }
  // 联网没查成（离线 / 断网 / 没开本地模型 / 无匹配）：退回本地快捷表，避免既有离线能力失效
  if (title || category) {
    const sug = suggestHtsFor({title: String(title ?? ''), category: String(category ?? '')});
    if (sug.candidates.length === 1) {
      const c = sug.candidates[0];
      log?.(`税号：联网找税号未完成（${disc.reason}），退回本地表匹配到候选 ${c.hts}（${c.label}）——归类以报关行为准`);
      return {
        hts: c.hts,
        basis: 'local-candidate',
        reason: c.label,
        discovery: disc,
        note: `税号 ${c.hts} 是按标题匹配的本地候选，归类以报关行为准`,
      };
    }
    if (sug.candidates.length > 1) {
      const multi = `联网找税号未完成（${disc.reason}）；本地表匹配到 ${sug.candidates.length} 个候选（${sug.candidates.map((c) => c.hts).join('、')}），不敢替你选，关税按未计`;
      log?.(`税号：${multi}`);
      return {hts: null, basis: null, reason: multi, discovery: disc, note: null};
    }
  }
  if (disc.reason) log?.(`税号：没找到（${disc.reason}），关税按未计`);
  return {hts: null, basis: null, reason: disc.reason ?? '没找到候选税号', discovery: disc, note: null};
}
