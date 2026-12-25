// uspto-trademark.mjs — 公开商标库（USPTO tmsearch）查询与风险初筛（2026-12-15）
//
// 为什么接这里：Sorftime MCP/CLI 没有商标接口，但美国商标有公开检索库。
// 本模块只查公开数据、只做初筛记号，不是商标 clearance，也不是法律意见。
//
// 数据源：https://tmsearch.uspto.gov/prod-stage-v1-0-0/tmsearch
//   —— USPTO 商标检索网页背后的接口，非官方 REST API，可能变更或触发 AWS WAF。
//   不需要 key；如遇 403/202，可设 TMSEARCH_WAF_TOKEN（浏览器里的 aws-waf-token）。
//
// 契约按 2026-06-10 验证过的请求体：Elasticsearch 风格 query，响应
// {"hits":{"totalValue":N,"hits":[{"id":"<serial>","source":{...}}]}}。

import {fetchTextWithProxy} from '../platforms/core/proxy.mjs';

const ENDPOINT = 'https://tmsearch.uspto.gov/prod-stage-v1-0-0/tmsearch';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

/** 构造查询体（纯函数） */
export function buildTrademarkSearchBody({
  mark = '',
  owner = '',
  goods = '',
  niceClass = null,
  status = 'live',
  from = 0,
  size = 20,
} = {}) {
  const must = [];
  const filter = [];
  if (mark) must.push({match: {wordmark: String(mark)}});
  if (owner) must.push({match: {ownerFullText: String(owner)}});
  if (goods) must.push({match: {goodsAndServices: String(goods)}});
  if (niceClass !== null && niceClass !== undefined && String(niceClass).trim() !== '') {
    let cls = String(niceClass).trim();
    if (/^\d+$/.test(cls)) cls = cls.padStart(3, '0');
    filter.push({term: {internationalClass: cls}});
  }
  const st = String(status ?? '').toLowerCase();
  if (st === 'live') filter.push({term: {alive: true}});
  if (st === 'dead') filter.push({term: {alive: false}});
  const bool = {};
  if (must.length) bool.must = must;
  if (filter.length) bool.filter = filter;
  if (!Object.keys(bool).length) bool.must = [{match_all: {}}];
  return {query: {bool}, from, size: Math.min(Math.max(1, Number(size) || 20), 100), track_total_hits: true};
}

/** 解析响应（纯函数，兼容两种 ES 外壳） */
export function parseTrademarkResponse(raw) {
  const hitsObj = raw?.hits;
  if (!hitsObj || typeof hitsObj !== 'object') return {total: 0, hits: []};
  const hits = Array.isArray(hitsObj.hits) ? hitsObj.hits : [];
  let total = hitsObj.totalValue ?? hitsObj.total ?? hits.length;
  if (typeof total === 'object' && total !== null) total = total.value ?? hits.length;
  const rows = [];
  for (const h of hits) {
    if (!h || typeof h !== 'object') continue;
    const s = h.source ?? h._source ?? h;
    const owners = Array.isArray(s.ownerFullText) ? s.ownerFullText : s.ownerFullText ? [s.ownerFullText] : [];
    const classes = Array.isArray(s.internationalClass)
      ? s.internationalClass
      : s.internationalClass
        ? [s.internationalClass]
        : [];
    rows.push({
      serial: String(h.id ?? s.id ?? ''),
      wordmark: String(s.wordmark ?? ''),
      owner: owners,
      status: String(s.statusDescription ?? ''),
      alive: s.alive === true ? true : s.alive === false ? false : null,
      classes,
      goods: String(s.goodsAndServices ?? ''),
      markType: s.markType ?? null,
      registrationDate: s.registrationDate ?? null,
      abandonDate: s.abandonDate ?? null,
    });
  }
  return {total: Number(total) || 0, hits: rows};
}

/** 商标文字归一化（比对用） */
export function normalizeMark(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function tokensOf(s) {
  return normalizeMark(s).split(' ').filter(Boolean);
}

/**
 * 给命中分级：
 *   exact  = 商标文字与查询词完全一致；
 *   contains = 查询词作为完整词出现在商标里；
 *   other  = 其余（模糊命中）。
 * live=true 才计入在册；状态以命中里的 alive 为准。
 */
export function assessTrademarkHits({mark, hits = [], niceClasses = []} = {}) {
  const want = normalizeMark(mark);
  const wantTokens = want.split(' ').filter(Boolean);
  const classSet = new Set((niceClasses ?? []).map((c) => String(c).replace(/[^0-9]/g, '')).filter(Boolean));
  const rows = [];
  for (const h of hits) {
    const wm = normalizeMark(h.wordmark);
    const tokens = wm.split(' ').filter(Boolean);
    let relevance = 'other';
    if (wm && wm === want) relevance = 'exact';
    else if (wantTokens.length && wantTokens.every((t) => tokens.includes(t))) relevance = 'contains';
    const hitClasses = (h.classes ?? []).map((c) => String(c).replace(/[^0-9]/g, '')).filter(Boolean);
    const classRelevant =
      classSet.size === 0 ? null : hitClasses.some((c) => classSet.has(c) || classSet.has(c.replace(/^0+/, '')));
    const live = h.alive === true;
    let risk = 'ignore';
    if (live && relevance === 'exact') risk = 'high';
    else if (live && relevance === 'contains') risk = 'medium';
    else if (live && classRelevant === true) risk = 'low';
    if (h.alive === null && relevance !== 'other') risk = 'unknown';
    rows.push({...h, relevance, live, classRelevant, risk});
  }
  const liveRows = rows.filter((r) => r.live);
  return {
    mark,
    total: rows.length,
    liveCount: liveRows.length,
    exactLive: rows.filter((r) => r.live && r.relevance === 'exact'),
    containsLive: rows.filter((r) => r.live && r.relevance === 'contains'),
    highRisk: rows.filter((r) => r.risk === 'high'),
    mediumRisk: rows.filter((r) => r.risk === 'medium'),
    rows,
  };
}

/** 按商品标题猜可能相关的 Nice 分类（仅供参考，不是法律分类意见） */
export function suggestedNiceClasses(title = '') {
  const t = String(title ?? '').toLowerCase();
  const out = new Set();
  if (/jewelry|ring|necklace|bracelet|earring|watch|tray|holder|organizer|display|box|case/.test(t)) {
    for (const c of ['14', '20', '21', '35']) out.add(String(Number(c)));
  }
  if (/leather|craft|tool|kit|sewing|wood|metal/.test(t)) {
    for (const c of ['8', '16', '18', '21']) out.add(c);
  }
  if (/paint|canvas|brush|art/.test(t)) for (const c of ['2', '16']) out.add(c);
  if (/dice|game|toy|puzzle/.test(t)) for (const c of ['16', '28']) out.add(c);
  if (/tray|plate|board|kitchen|cook|bake/.test(t)) for (const c of ['08', '16', '21']) out.add(c);
  if (/pet|dog|cat|bird/.test(t)) for (const c of ['20', '21', '31']) out.add(c);
  if (!out.size) for (const c of ['16', '20', '21']) out.add(c);
  return [...out].sort((a, b) => Number(a) - Number(b));
}

/**
 * 查 USPSO 公开商标库（网络可注入）。
 * @returns {{ok:boolean, mark:string, total:number, hits:Array, error?:string}}
 */
export async function searchTrademarks({
  mark,
  status = 'live',
  niceClass = null,
  size = 20,
  timeoutMs = 20000,
  wafToken = process.env.TMSEARCH_WAF_TOKEN ?? null,
  fetchImpl = globalThis.fetch,
  endpoint = ENDPOINT,
} = {}) {
  if (!mark) return {ok: false, mark: '', total: 0, hits: [], error: 'missing_mark'};
  const headers = {
    'user-agent': UA,
    accept: 'application/json, text/plain, */*',
    origin: 'https://tmsearch.uspto.gov',
    referer: 'https://tmsearch.uspto.gov/',
    'content-type': 'application/json',
  };
  if (wafToken) headers.cookie = `aws-waf-token=${wafToken}`;
  try {
    const res = await fetchTextWithProxy(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(buildTrademarkSearchBody({mark, niceClass, status, size})),
      timeoutMs,
      fetchImpl,
    });
    if (res.status === 202 || res.status === 403)
      return {ok: false, mark, total: 0, hits: [], error: `waf_blocked_${res.status}`};
    if (!res.ok) return {ok: false, mark, total: 0, hits: [], error: `http_${res.status}`};
    const text = await res.text();
    let raw;
    try {
      raw = JSON.parse(text);
    } catch {
      return {ok: false, mark, total: 0, hits: [], error: 'non_json_waf_or_html'};
    }
    const parsed = parseTrademarkResponse(raw);
    return {ok: true, mark, total: parsed.total, hits: parsed.hits};
  } catch (e) {
    return {
      ok: false,
      mark,
      total: 0,
      hits: [],
      error: String(e?.name === 'TimeoutError' ? 'timeout' : (e?.message ?? e)).slice(0, 120),
    };
  }
}
