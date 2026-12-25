// compliance/patent-screen.mjs — 专利全量初筛（免费关键词级，只查美国外观设计）
//
// 分工：
//   付费外观图搜（patent_search_from_image）一次 450 额度，现在只查最后 1 个入围品，
//   等于 15 个候选里 14 个没查。这里接一个**免 key 的免费源**做关键词级初筛：
//   把"关键词能撞上、要重点看"的品挑出来，付费图搜只留给真正要下单的。
//   ⚠️ 关键词级初筛只是"值不值得进一步查"，不是侵权判断：
//      - 命中不证明侵权（关键词只匹配标题/摘要，没做权利要求比对）；
//      - 0 命中不证明安全（叫法不同、未公开、未入库都查不到）；
//      - 所以 riskLevel **永远不给 'high'**（high 只能来自外观图搜）。
//
// ── 源探测证据（2026-11-30 18:44–18:57，真实 HTTP，不是凭记忆）────────────────
// 试过并采用的源：Google Patents XHR（唯一免 key、返回稳定 JSON 的源）
//   GET https://patents.google.com/xhr/query?url=<encodeURIComponent('q="shower caddy"&country=US&type=DESIGN&num=10')>&exp=
//   请求头：普通 Chrome User-Agent + Accept: application/json
//   响应：HTTP 200，content-type: application/json，约 27KB，耗时 0.4–0.7s，结构：
//     {"results":{
//        "total_num_results":236, "total_num_pages":24, "many_results":false, "num_page":0,
//        "cluster":[{"result":[
//          {"id":"patent/USD859879S1/en","rank":0,
//           "patent":{"publication_number":"USD859879S1",
//                     "title":" Tray for a <b>shower caddy</b>",
//                     "priority_date":"2017-08-28","grant_date":"2019-09-17",
//                     "publication_date":"2019-09-17","assignee":"…","thumbnail":"…","pdf":"…"}}
//        ]}]
//     }}
//   字段确认：results.total_num_results 有；results.cluster[].result[].patent 里有
//   publication_number / title / priority_date / grant_date。
//   同批实测 6 个词（2026-11-30 18:45）：
//     shower caddy 236 | phone case 746 | cat water fountain 1 | desk organizer 103 |
//     coasters 44 | laundry basket 75；不存在的词（zzzqqqwidget）total_num_results=0，result 为空数组。
//   分页：num 参数生效（num=20 回 20 条；num<10 会被源按最少 10 条回），本次用 num=20、拿到后再截断。
//   ⚠️ 限流实测（同时写进 header 证据，别当它是稳定 API）：
//     连续约 17 次请求（含一组 4 并发）后，源返回 **HTTP 503 + text/html 的 "Sorry..." 页**
//     （无 retry-after 头），20 秒后仍 503；本会话 12 分钟后复测仍 503。所以本模块：一次只发一个请求、
//     内部不并发、失败不抛；调用方并发必须 ≤ 4（flow 里就是 4），失败就记"源不可用"并停止本轮，不重试轰炸。
//   ⚠️ 该源**不返回法律状态**（响应里没有 legal_status / status 字段），也没有权利要求文本。
//     因此 items[].status 恒为 'unknown'（未核），不能当"已失效"用。
//   ⚠️ 该源只覆盖公开的外观设计（type=DESIGN），且只按标题/摘要关键词命中；
//     发明专利、未公开申请、叫法不同的同款都覆盖不到。
//
// 未采用的源（按任务要求试过/评估过）：
//   USPTO PatentsView → 2026-11-30 18:57 无 key 直连：fetch failed（ECONNRESET，TLS 都没建立；官方要求 API key）；
//   EPO OPS        → 同上：HTTP 403 + application/xml「rejected due to the violation of Fair Use policy」（需 OAuth 认证）；
//   Lens           → 同上：HTTP 401 + application/json「Missing/Incorrect Authorization Header」（需 API token）。
//   本仓库没有这些 key，全部跳过；USPTO 网页检索没有稳定的免费 JSON 接口，解析 HTML 的维护成本高于收益，也不做。
//
// 分级映射（写死，唯一入口 riskLevelForHits）：
//   0 命中 → 'none'（只代表这个关键词没撞上，不代表不侵权）
//   1–3 条 → 'low'
//   ≥4 条 → 'medium'
//   没有、也不允许出现 'high'：关键词初筛没有法律状态、没有权利要求比对，给 high 是假精确。

/** 免费源标识；源不可用时返回 'unavailable' */
export const SCREEN_SOURCE = 'google-patents';
/** 关键词级初筛允许出现的风险等级。故意没有 'high' —— high 只能来自外观图搜 */
export const SCREEN_RISK_LEVELS = Object.freeze(['none', 'low', 'medium']);
/** 免费源不返回法律状态：每一条都标"未核"，不许当"已失效" */
export const ITEM_STATUS_UNVERIFIED = 'unknown';
export const ENDPOINT = 'https://patents.google.com/xhr/query';
export const DEFAULT_LIMIT = 20;
export const DEFAULT_TIMEOUT_MS = 8000;
// 普通浏览器 UA。实测不带 UA 时也能通，但带上更稳；这里不伪造 cookie / 不绕验证码。
export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
/** 一条命中最多留几件（调用方写进 JSON 前还要再截到 3 条） */
export const MAX_ITEMS = 100;
/**
 * 关键词归一化：只保留英文字母/数字/空格/连字符，转小写，最多取前 2 个词。
 *
 * 为什么取前两个词：关键词级初筛要的是"品类主词"，长句在 Google 短语检索里几乎命不中
 * （实测 `q="shower caddy"` 236 条，整句长尾会接近 0）。取前两个词是写死的规则，
 * 超过两个词时 note 里会写明"只取前两个"，避免读者以为查的是整句。
 *
 * @param {*} raw 原始关键词
 * @returns {{query:string, words:string[], truncated:boolean, original:string}|null}
 *   没有可检索英文词时返回 null（调用方必须当成"没查"，不能当"0 命中"）
 */
export function normalizeKeyword(raw) {
  const original = String(raw ?? '').trim();
  if (!original) return null;
  // 先折掉重音（Café → cafe），否则非 ASCII 字母会被下面按标点清掉，留下 "caf" 这种残词
  const folded = original.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const cleaned = folded
    .replace(/<[^>]*>/g, ' ')
    .replace(/[^A-Za-z0-9\s-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!cleaned) return null;
  const all = cleaned.split(/\s+/).filter(Boolean);
  if (!all.length) return null;
  const words = all.slice(0, 2);
  return {query: words.join(' '), words, truncated: all.length > 2, original};
}
/**
 * 命中数 → 风险等级。**这是本模块唯一的等级判定入口，写死如下：**
 *   0 → none；1–3 → low；≥4 → medium；永远不给 high。
 * 非法/缺命中数（null/NaN/负数）→ null（表示"没结论"，不冒充 none）。
 * @param {*} total 命中总数（源给的 total_num_results）
 * @returns {'none'|'low'|'medium'|null}
 */
export function riskLevelForHits(total) {
  // null/undefined/空串不能走 Number()（Number(null) = 0 → 会被误判成 none）
  if (total === null || total === undefined || total === '') return null;
  const n = typeof total === 'number' ? total : Number(total);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n === 0) return 'none';
  if (n <= 3) return 'low';
  return 'medium'; // 任何情况下都不给 'high'：high 只能来自外观图搜
}
/** 两位国家码；认不出就按美国（本模块只接了美国源） */
export function countryCode(country) {
  const raw = String(country ?? '')
    .trim()
    .toUpperCase();
  return /^[A-Z]{2}$/.test(raw) ? raw : 'US';
}
/** 拼 Google Patents XHR 的 URL。query 是已经归一化过的英文词 */
export function buildQueryUrl({query, country = 'US', limit = DEFAULT_LIMIT} = {}) {
  const cc = countryCode(country);
  const num = Math.min(MAX_ITEMS, Math.max(10, Math.trunc(Number(limit)) || DEFAULT_LIMIT));
  // 查询词进的是源自己的 query string，必须清掉能改变参数结构的字符（引号 / & / = 等），
  // 否则 `a"&type=ALL` 这类输入会改掉检索条件。
  const safeQuery = String(query ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9\s-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // 源自己的查询串：q="关键词" & country & type=DESIGN & num=条数
  const inner = `q="${safeQuery}"&country=${cc}&type=DESIGN&num=${num}`;
  const url = new URL(ENDPOINT);
  url.searchParams.set('url', inner);
  url.searchParams.set('exp', ''); // 实测缺 exp 参数时也回，但按探测到的地址保留
  return url.toString();
}
/** 标题去 HTML（源会用 <b> 高亮命中的词）+ 常见实体解码 + 压空白 */
export function cleanTitle(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw)
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s || null;
}
/** 日期只认 yyyy-MM-dd 形状；认不出就 null（不补今天、不猜） */
export function cleanDate(raw) {
  if (raw === null || raw === undefined) return null;
  const m = String(raw)
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
/** 单条命中归一化；缺 publication_number 返回 null（测试要求：缺公开号的条目跳过） */
export function normalizeItem(raw) {
  const p = raw?.patent;
  if (!p || typeof p !== 'object') return null;
  const pubNo = p.publication_number ? String(p.publication_number).trim() : '';
  if (!pubNo) return null;
  return {
    pubNo,
    title: cleanTitle(p.title),
    // 外观设计看授权/公开日；优先 grant_date，其次 publication_date，最后优先权日
    date: cleanDate(p.grant_date ?? p.publication_date ?? p.priority_date),
    status: ITEM_STATUS_UNVERIFIED,
  };
}
export function unavailable(keyword, note) {
  return {
    ok: false,
    source: 'unavailable',
    keyword: keyword ?? null,
    total: null,
    items: [],
    riskLevel: null,
    note,
    checkedAt: new Date().toISOString(),
  };
}
export function describeError(err, timeoutMs) {
  const name = String(err?.name ?? '');
  if (name === 'TimeoutError' || name === 'AbortError') return `请求超时（${timeoutMs}ms）或已中止`;
  return `请求失败：${String(err?.message ?? err ?? '未知错误').slice(0, 160)}`;
}
// 代理发现与 HTTPS 隧道统一走 platforms/core/proxy.mjs（2026-12-25 去重：原先整段 parseProxySetting / resolveProxyUrl / fetchHttpsViaProxy 复制了一份）
import {parseProxySetting, resolveProxyUrl, fetchHttpsViaProxy, isNativeFetch} from '../platforms/core/proxy.mjs';
export {parseProxySetting, resolveProxyUrl, fetchHttpsViaProxy, isNativeFetch};
export {cachedWinProxy} from '../platforms/core/proxy.mjs';
/**
 * 免费关键词级专利初筛（只查美国外观设计）。
 *
 * 设计约束（全部来自实测，见文件头）：
 *   - 单次调用只发 **一个** HTTP 请求；模块内部不并发（并发由调用方控制，上限 4）；
 *   - 超时 / HTTP 错误 / 非 JSON / 结构不认识 → 返回 ok:false，**不抛异常**；
 *   - 0 命中 → riskLevel 'none'；1–3 → 'low'；≥4 → 'medium'；永远不给 'high'。
 *
 * @param {object} input
 * @param {string} input.keyword 商品主词（英文，最多用前 2 个词）
 * @param {string} [input.country='US'] 专利局；本模块只按外观设计查，默认美国
 * @param {number} [input.limit=20] 最多返回几件（源最少回 10 条，拿到后再截断）
 * @param {Function} [input.fetchImpl=fetch] 注入 fetch（测试用）
 * @param {number} [input.timeoutMs=8000] 单次超时
 * @returns {Promise<{ok:boolean, source:string, keyword:string|null, total:number|null,
 *   items:{pubNo:string,title:string|null,date:string|null,status:string}[],
 *   riskLevel:'none'|'low'|'medium'|null, note:string, checkedAt:string}>}
 */
export async function screenPatents({
  keyword,
  country = 'US',
  limit = DEFAULT_LIMIT,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const norm = normalizeKeyword(keyword);
  if (!norm) {
    // 没有可检索的英文词：明确写"没查"，不是"0 命中"。
    // source 仍是 google-patents（源没坏，是输入没法查）。
    return {
      ok: false,
      source: SCREEN_SOURCE,
      keyword: String(keyword ?? '').trim() || null,
      total: null,
      items: [],
      riskLevel: null,
      note: '关键词里没有可检索的英文/数字词（免费源只认英文商品词）：这条没查，不等于没命中。',
      checkedAt: new Date().toISOString(),
    };
  }

  if (fetchImpl === globalThis.fetch && process.env.SORFTIME_WEB_DISABLED === '1') {
    return unavailable(norm.query, '离线模式已禁用外网（SORFTIME_WEB_DISABLED=1），本轮未查免费专利源');
  }

  const url = buildQueryUrl({query: norm.query, country, limit});
  const ms = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : DEFAULT_TIMEOUT_MS;
  const reqHeaders = {'User-Agent': USER_AGENT, Accept: 'application/json,text/plain,*/*'};
  const proxyUrl = isNativeFetch(fetchImpl) ? resolveProxyUrl() : null;
  let response = null;

  if (proxyUrl) {
    try {
      response = await fetchHttpsViaProxy(url, {proxyUrl, headers: reqHeaders, timeoutMs: ms});
    } catch {
      // 代理没开或连不上时退回直连一次，不让旧系统代理设置把本来能直连的环境卡死
      response = null;
    }
  }

  if (!response) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null;
    try {
      // 双保险：signal 让真 fetch 中断；race 保证注入的 fetch 不理会 signal 时也能按时返回。
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          try {
            controller?.abort();
          } catch {
            // abort 失败也不影响下面 reject
          }
          const err = new Error(`请求超时（${ms}ms）`);
          err.name = 'TimeoutError';
          reject(err);
        }, ms);
      });
      const request = Promise.resolve().then(() =>
        fetchImpl(url, {
          headers: reqHeaders,
          signal: controller?.signal,
        }),
      );
      response = await Promise.race([request, timeout]);
    } catch (err) {
      return unavailable(norm.query, describeError(err, ms));
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  if (!response || typeof response !== 'object')
    return unavailable(norm.query, '返回不是 HTTP 响应（fetch 实现可能不对）');
  const status = Number(response.status);
  const statusOk = response.ok === true || (response.ok === undefined && (!Number.isFinite(status) || status === 200));
  if (!statusOk) {
    const suffix = status === 503 || status === 429 ? '（源限流/被挡，稍后再试，别连发）' : '';
    return unavailable(norm.query, `HTTP ${Number.isFinite(status) ? status : '?'}${suffix}`);
  }

  let text;
  try {
    text = typeof response.text === 'function' ? await response.text() : String(response.body ?? '');
  } catch (err) {
    return unavailable(norm.query, `读取响应失败：${String(err?.message ?? err).slice(0, 120)}`);
  }

  // 被挡时源回的是 HTML 的 "Sorry..." 页（实测 503 + text/html）
  const contentType = String(response.headers?.get?.('content-type') ?? '');
  if (/text\/html/i.test(contentType) || /^\s*</.test(text)) {
    return unavailable(
      norm.query,
      `返回是 HTML 不是 JSON（HTTP ${Number.isFinite(status) ? status : '?'}，可能被限流/验证码页挡了）`,
    );
  }

  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return unavailable(norm.query, '返回不是 JSON（可能被限流/验证码页挡了）');
  }

  const results = json?.results;
  const total = Number(results?.total_num_results);
  if (!results || typeof results !== 'object' || !Number.isFinite(total) || total < 0) {
    // 结构不认识时绝不能当 0 命中 —— 那会把"没查成"说成"查过了没问题"
    return unavailable(norm.query, '返回结构不认识（缺 results.total_num_results），不能当 0 命中');
  }

  const clusters = Array.isArray(results.cluster) ? results.cluster : [];
  const rawResults = clusters.flatMap((c) => (Array.isArray(c?.result) ? c.result : []));
  const seen = new Set();
  const items = [];
  for (const raw of rawResults) {
    const item = normalizeItem(raw);
    if (!item) continue; // 缺 publication_number 的条目跳过：没有公开号就无法复核
    if (seen.has(item.pubNo)) continue;
    seen.add(item.pubNo);
    items.push(item);
  }
  // 按公开日期倒序：items[0] 就是"最近公开"的那件，报告里直接取它
  items.sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));

  const cap = Math.min(MAX_ITEMS, Math.max(1, Math.trunc(Number(limit)) || DEFAULT_LIMIT));
  const riskLevel = riskLevelForHits(total);
  const cc = countryCode(country);
  const where = cc === 'US' ? '美国' : cc;
  const noteParts = [
    `只查${where}外观设计（type=DESIGN），关键词「${norm.query}」${norm.truncated ? `（原词超过 2 个词，只取前两个）` : ''}`,
    '命中不证明侵权，0 命中不证明安全',
    `该源不返回法律状态（每件 status=${ITEM_STATUS_UNVERIFIED} 未核）`,
    '关键词初筛不给 high（high 只能来自外观图搜）',
  ];
  return {
    ok: true,
    source: SCREEN_SOURCE,
    keyword: norm.query,
    total,
    items: items.slice(0, cap),
    riskLevel,
    note: `${noteParts.join('；')}。`,
    checkedAt: new Date().toISOString(),
  };
}
