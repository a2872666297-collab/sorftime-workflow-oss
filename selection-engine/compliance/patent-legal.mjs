// compliance/patent-legal.mjs — 把"专利命中"核成"能不能做"的法律状态层
//
// 分工：
//   免费关键词初筛（patent-screen.mjs）只能报"命中 N 条、法律状态全未核"——它连法律状态字段都拿不到。
//   于是"命中 100 条"和"命中 1 条"在报告里长得一样，读者拿不到"这品到底能不能做"。
//   这里补第二步：对**最相关的前 N 条**逐件调 patent_request（工具清单标价 150 额度/次），
//   把命中分成"有效未过期 / 已过期 / 状态未定"，列出权利人、最近到期，给一句"能不能做"的处置判断。
//
// 三条纪律（写死，不是可调参数）：
//   ① 只核前 N 条（默认 5，上限 10）。**没核到的命中一律算"状态未定"**，
//      所以 verdict 只有在"每一条命中都核实为过期"时才会是 clear。
//      100 条命中只核 5 条就敢说"没问题"，等于把"没查"换成"没事"。
//   ② 状态认不出就不猜：工具报错 / 字段缺失 / 返回结构不认识 → unknown 桶，
//      不落 active 也不落 expired；缺权利人/日期就写 null，不补默认值。
//   ③ 本模块**不给法律结论**。verdict 是处置顺序（blocked / caution / clear / unknown），
//      不是"侵不侵权"：blocked 只说"不能直接做，要改设计或拿授权"，
//      clear 也只说"本次检索范围内没看到在权命中"。
//
// 真机现状（2026-12-10 更正，本账号实测）：
//   ① `patent_request` **能查，前提是带 `refresh: true`**。不带 refresh 实测仍回
//      "An error occurred invoking 'patent_request'."（2026-11-27 / 11-30 / 12-01 / 12-09 都有）；
//      带上 refresh 立刻回完整详情（11-27、12-01 各成过一次，2026-12-10 连试两次都成，
//      回包 8328 字节，字段齐全）。所以默认取数已经写死 `refresh: true`（见 defaultStatusOf）。
//   ② 代价：`refresh` 会强制重新拉取，**每次都计费**（清单标价 150/件；同账号同号在 15 天内
//      本来可以免费复用，带了 refresh 就没了）。所以只核前 N 条，别拿全量去烧。
//   ③ 更省的第二条路：CLI 的 `PatentRequest`（`{publicationNo}`）实测直接可用，回
//      `LegalStatus`（1 失效 / 2 有效 / 3 审查中 …）、`EstimatedExpiryDate`、`Applicant`，
//      首次 150、之后同账号同号免费——批量核状态走它比 MCP 侧带 refresh 便宜。
//   ④ 上面那条旧结论（"patent_request 仍不可用"）是 2026-12-01 写的，已作废。
//
// 集成现状（2026-12-10）：**选品侧已接**（select/flow.mjs 核每个候选的前 N 条，
//   默认 3 条）；**深挖侧还没接**，所以 dive 档案里写"命中 N 条、法律状态未核实"是实情——
//   那不是"接口坏了"，是"深挖这一侧没去逐条查"。
//
// 集成预留（本轮只预留，不写集成代码）：
//   - 挂在现有 `c.patentScreen` 旁边：
//     `c.patentLegal = await screenLegal(c.patentScreen.items, {maxLookups: 5, totalHits: c.patentScreen.total})`
//     （只对已命中的前 N 条核，不要拿全量 100 条去逐件烧额度；items 只留 3 条，必须把 total 传进来，
//       否则"3 条全过期"会被误判成 clear）；
//   - 整轮摘要：`report.patentLegal = ...`，字段与本模块返回一致；
//   - 报告建议字段：`verdict + label` 一句话、`active/expired/unknown` 计数、`owners` 前 3、
//     `nearestExpiry`、`oldestPriority`、`reasons`；未核命中看 `unqueried`，额度看 `creditEstimate`。
//   - 与 patentScreen 定位一致：**不改 decision / 排序 / complianceFlag**，命中只标重点，不自动砍品。

import {detectPatentType, PATENT_TOOL_CREDITS} from './ip-check.mjs';
import {
  TYPE_FIELDS,
  STATUS_FIELDS,
  OWNER_FIELDS,
  APPLICATION_FIELDS,
  PRIORITY_FIELDS,
  PUBLICATION_FIELDS,
} from './patent-legal-fields.mjs';
import {
  GRANT_FIELDS,
  EXPIRY_FIELDS,
  UNCONFIRMED_WORDS,
  PENDING_WORDS,
  EXPIRED_WORDS,
  ACTIVE_WORDS,
} from './patent-legal-fields.mjs';
import {BUCKET_ALIASES} from './patent-legal-fields.mjs';
export * from './patent-legal-fields.mjs';

/** 合法桶：有效未过期 / 已过期 / 状态未定（缺字段、工具报错、认不出的都进 unknown） */
export const LEGAL_BUCKETS = Object.freeze(['active', 'expired', 'unknown']);
/** 合法 verdict：blocked 不能直接做 / caution 先核再做 / clear 本次范围内可做 / unknown 没查到命中 */
export const LEGAL_VERDICTS = Object.freeze(['clear', 'caution', 'blocked', 'unknown']);
/** 唯一取数工具；报告里标来源用 */
export const LEGAL_SOURCE = 'patent_request';
/** 默认只核前 5 条：150 额度/次，5 条 = 750 额度，够看清"最近最像"的那几件 */
export const DEFAULT_MAX_LOOKUPS = 5;
/** 上限 10 条：防调用方传个大 N 把额度一次烧光（10 × 150 = 1500 额度） */
export const MAX_LOOKUPS_CAP = 10;
// 同一公开号的进程内缓存：Promise<detail>，并发调用也只发一次请求，不重复烧额度。
// 失败也缓存（本环境 patent_request 报错时尤其要停：同一公开号连续重试只是白烧）。
export const DETAIL_CACHE = new Map();
/** 测试/长驻进程用：清掉进程内缓存 */
export function clearLegalCache() {
  DETAIL_CACHE.clear();
}
/** 进程内缓存条数（报告/自检用，不含内容） */
export function legalCacheSize() {
  return DETAIL_CACHE.size;
}
export function unknownStatus(raw = null, normalized = 'unknown', code = null) {
  return {bucket: 'unknown', normalized, code, raw};
}
/**
 * 法律状态归一化（纯函数）。**只认能认出的，认不出就 unknown。**
 *
 * 数字编码按工具清单：1 过期 / 2 有效 / 3 审中 / 4 PCT 过期 / 5 PCT 审中 / 6 未确认。
 * 审中（3/5）既不是"有效未过期"也不是"已过期"，归 unknown 桶（不猜），摘要里会单独说明。
 *
 * @param {*} raw 原始法律状态：数字编码 / 英文 / 中文 / {code,label} 对象
 * @returns {{bucket:'active'|'expired'|'unknown', normalized:string, code:number|null, raw:*}}
 */
export function normalizeLegalStatus(raw) {
  if (raw === null || raw === undefined) return unknownStatus(raw);

  // 有些回包会把状态包成对象（{code:2} / {label:'有效'} / {status:'expired'}）：取里层再判一次
  if (typeof raw === 'object') {
    const inner = raw.code ?? raw.value ?? raw.status ?? raw.label ?? raw.name ?? null;
    if (inner === null || inner === undefined || inner === '') return unknownStatus(raw);
    const nested = normalizeLegalStatus(inner);
    return {...nested, raw};
  }

  const text = String(raw).trim();
  if (!text) return unknownStatus(raw);

  // 数字编码（含字符串 "2"、"04"、-1）
  if (/^-?\d+$/.test(text)) {
    const code = Number(text);
    if (code === 1 || code === 4)
      return {bucket: 'expired', normalized: code === 1 ? 'expired' : 'pct-expired', code, raw};
    if (code === 2) return {bucket: 'active', normalized: 'active', code, raw};
    // 3 审中 / 5 PCT 审中 / 6 未确认 / -1 无数据 / 其他：状态未定，不猜
    return unknownStatus(
      raw,
      code === 3 ? 'pending' : code === 5 ? 'pct-pending' : code === 6 ? 'unconfirmed' : 'unknown',
      code,
    );
  }

  if (UNCONFIRMED_WORDS.test(text)) return unknownStatus(raw, 'unconfirmed');
  if (PENDING_WORDS.test(text)) return unknownStatus(raw, 'pending');
  if (EXPIRED_WORDS.test(text)) return {bucket: 'expired', normalized: 'expired', code: null, raw};
  if (ACTIVE_WORDS.test(text)) return {bucket: 'active', normalized: 'active', code: null, raw};
  return unknownStatus(raw);
}
/** 取条目上的法律状态：支持 normalizeLegalStatus 原始值，也支持已经归一化过的 {bucket,...} */
export function statusOfItem(item) {
  const value = item?.legalStatus ?? item?.legal_status ?? item?.status ?? null;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const aliased =
      BUCKET_ALIASES[
        String(value.bucket ?? '')
          .trim()
          .toLowerCase()
      ];
    if (aliased) {
      return {
        bucket: aliased,
        normalized: value.normalized ?? aliased,
        code: value.code ?? null,
        raw: value.raw ?? null,
      };
    }
    if (value.normalized) {
      const nested = normalizeLegalStatus(value.normalized);
      return {...nested, raw: value.raw ?? value.normalized};
    }
    if (value.label) return normalizeLegalStatus(value.label);
  }
  return normalizeLegalStatus(value);
}
export function publicationNoOf(item) {
  const pubNo = item?.pubNo ?? item?.publicationNo ?? item?.publication_no ?? item?.publication_number ?? null;
  return pubNo ? String(pubNo).trim() : null;
}
export function toIsoDay(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  if (value === null || value === undefined) return null;
  const m = String(value)
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
export function pickField(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (const key of keys) {
    if (!(key in obj)) continue;
    const v = obj[key];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
}
export function normalizeOwner(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    for (const x of value) {
      const owner = normalizeOwner(x);
      if (owner) return owner;
    }
    return null;
  }
  if (typeof value === 'object')
    return normalizeOwner(value.name ?? value.applicant ?? value.assignee ?? value.owner ?? null);
  const s = String(value).replace(/\s+/g, ' ').trim();
  return s || null;
}
/** 专利类型：认显式类型/中文，认不出时按公开号前缀兜底（USD…=外观设计） */
export function normalizePatentType(publicationNo, rawType) {
  const explicit = rawType === null || rawType === undefined ? null : rawType;
  const byCode = detectPatentType(publicationNo, explicit);
  if (byCode !== 'unknown') return byCode;
  const text = String(explicit ?? '')
    .trim()
    .toLowerCase();
  if (!text) return 'unknown';
  if (/design|外观/.test(text)) return 'design';
  if (/utility|invention|实用|发明/.test(text)) return 'utility';
  return 'unknown';
}
export function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(String(value).replace('%', '').replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : null;
}
export function normalizeLookups(value, fallback = DEFAULT_MAX_LOOKUPS) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(MAX_LOOKUPS_CAP, n);
}
// 工具报错时服务端把错误当正文返回（2026-11-24 起实测），不能当"详情"解析。
export function failureNote(raw) {
  if (raw === null || raw === undefined) return 'patent_request 返回空响应，状态未核。';
  if (raw instanceof Error) return `patent_request 调用异常：${String(raw.message).slice(0, 160)}（状态未核）`;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return 'patent_request 返回空字符串，状态未核。';
    if (/^An error occurred/i.test(text)) return `patent_request 报错：${text.slice(0, 120)}（工具侧报错，状态未核）`;
    return `patent_request 返回的不是详情：${text.slice(0, 120)}（状态未核）`;
  }
  if (typeof raw === 'object') {
    if (raw.__dryRun) return 'dry-run（演练模式）：没有真实调用 patent_request，状态未核。';
    if (raw.error) return `patent_request 报错：${String(raw.error.message ?? raw.error).slice(0, 120)}（状态未核）`;
    if (raw.ok === false && typeof raw.note === 'string') return raw.note;
  }
  return null;
}
/** 取详情对象：兼容 {data:{...}} / {data:[...]} / 扁平对象；取不到就带 note 返回 null */
export function unwrapBody(raw) {
  let body = raw?.data ?? raw?.result ?? raw;
  if (Array.isArray(body)) body = body.find((x) => x && typeof x === 'object') ?? null;
  if (typeof body === 'string') return {body: null, note: `返回的是文本不是详情：${body.slice(0, 120)}（状态未核）`};
  if (!body || typeof body !== 'object') return {body: null, note: '返回里没有详情对象（结构不认识），状态未核。'};
  return {body, note: null};
}
/**
 * 详情回包 → 归一化记录（纯函数，不发请求）。
 * @param {*} raw patent_request 回包（对象/字符串/Error）
 * @param {string|null} publicationNo 公开号
 */
export function normalizeDetail(publicationNo, raw) {
  const base = {
    ok: false,
    source: LEGAL_SOURCE,
    publicationNo,
    patentType: 'unknown',
    legalStatus: unknownStatus(),
    owner: null,
    applicationDate: null,
    priorityDate: null,
    publicationDate: null,
    grantDate: null,
    expiryDate: null,
    cached: false,
    note: null,
    fetchedAt: new Date().toISOString(),
    // 2026-12-22 深度：patent_request 回包自带 photos（全部附图 URL）与原始状态文本；之前被丢掉，
    // 外观只能看搜索命中带回的第一张图。这里顺手留全套附图（上限 24 张，防止把回包塞爆）。
    photos: [],
    legalRaw: null,
  };

  const failure = failureNote(raw);
  if (failure) return {...base, note: failure};

  const {body, note} = unwrapBody(raw);
  if (!body) return {...base, note};

  const rawStatus = pickField(body, STATUS_FIELDS);
  const status = normalizeLegalStatus(rawStatus);
  const detail = {
    ...base,
    patentType: normalizePatentType(publicationNo, pickField(body, TYPE_FIELDS)),
    legalStatus: status,
    owner: normalizeOwner(pickField(body, OWNER_FIELDS)),
    applicationDate: toIsoDay(pickField(body, APPLICATION_FIELDS)),
    priorityDate: toIsoDay(pickField(body, PRIORITY_FIELDS)),
    publicationDate: toIsoDay(pickField(body, PUBLICATION_FIELDS)),
    grantDate: toIsoDay(pickField(body, GRANT_FIELDS)),
    expiryDate: toIsoDay(pickField(body, EXPIRY_FIELDS)),
    // 2026-12-11：详情回包自带 pdf_url（实测可下载）；权利要求分析要用，不能在这一层丢掉
    pdfUrl: body.pdf_url ?? body.pdfUrl ?? null,
    title: body.title ?? null,
    // 2026-12-22：全套附图（外观逐张比对用）与原始法律状态文本（状态矛盾复核用）。
    photos: Array.isArray(body.photos) ? body.photos.filter((x) => typeof x === 'string' && x.trim()).slice(0, 24) : [],
    legalRaw: rawStatus === null || rawStatus === undefined ? null : String(rawStatus),
  };

  // 一个字段都认不出 = 结构变了/回包不是详情：ok 仍是 false，别让下游以为核到了
  const gotSomething =
    rawStatus !== null ||
    [detail.owner, detail.applicationDate, detail.publicationDate, detail.grantDate, detail.expiryDate].some(
      (x) => x !== null,
    );
  if (!gotSomething) return {...base, note: '返回里没认出法律状态/权利人/日期字段（结构可能变了），状态未核。'};

  detail.ok = true;
  if (status.bucket === 'unknown') {
    detail.note =
      status.normalized === 'pending'
        ? '法律状态是审中/未授权：既不算有效也不算过期，归状态未定。'
        : status.normalized === 'unconfirmed'
          ? '法律状态是"未确认"：按状态未定处理。'
          : rawStatus === null
            ? '详情里没有法律状态字段，状态未定（不猜成有效/过期）。'
            : `法律状态「${String(rawStatus).slice(0, 40)}」认不出有效/过期，状态未定。`;
  }
  return detail;
}
/**
 * 默认取数：走 core/budget.mjs 的 guardedCall（额度上限 + 逐次记账 + 网络抖动重试）。
 * 铁律 7：自动跑的代码不许裸调 callTool，所以这里动态 import，保证离线测试不加载不触发。
 */
export async function defaultStatusOf(publicationNo) {
  const {guardedCall} = await import('../platforms/core/budget.mjs');
  // 2026-12-01 实测：不传 refresh 时服务端一律回 "An error occurred invoking 'patent_request'."，
  // 传 refresh:true 就返回完整详情（仓库 docs/接口覆盖结果.md 里 11-27 就记过这条）。
  // 所以默认带 refresh:true，真机上就能拿到法律状态，不必等"工具修好"。
  return guardedCall(LEGAL_SOURCE, {publication_no: publicationNo, refresh: true});
}
/**
 * 取一件专利的法律状态（默认 patent_request 带 refresh:true；工具报错时 ok:false + note，不猜状态）。
 *
 * 同一公开号进程内缓存：第二次调用直接返回缓存（`cached:true`），不重复发请求。
 * 失败也缓存，避免同一公开号连续重试白烧额度；要重查用 `fresh:true` 或先 `clearLegalCache()`。
 *
 * @param {string} publicationNo 公开号（USD714571S / USD714571S1 / CN308683395S …）
 * @param {object} [options]
 * @param {Function} [options.statusOf] 注入取数函数（测试用），签名 (publicationNo) => 回包
 * @param {Map} [options.cache] 注入缓存（测试隔离用），默认模块级缓存
 * @param {boolean} [options.fresh] true = 跳过缓存重查
 * @returns {Promise<object>} 归一化详情（ok / patentType / legalStatus / owner / 日期 / note / cached）
 */
export async function legalStatusOf(publicationNo, options = {}) {
  const {statusOf = defaultStatusOf, cache = DETAIL_CACHE, fresh = false} = options;
  const pubNo = String(publicationNo ?? '').trim();

  // 缺公开号：不是"没命中"，是"没法查"——同样按状态未定，不落有效/过期
  if (!pubNo) {
    return {
      ...normalizeDetail(null, null),
      note: '缺公开号：没法查 patent_request，按状态未定处理。',
    };
  }

  if (!fresh && cache.has(pubNo)) {
    const hit = await cache.get(pubNo);
    return {...hit, cached: true};
  }

  const task = (async () => {
    let raw;
    try {
      raw = await statusOf(pubNo);
    } catch (err) {
      // 额度超限 / 网络异常 / 工具报错都收敛成"状态未核"，不许打断整轮选品
      raw = err instanceof Error ? err : new Error(String(err));
    }
    return normalizeDetail(pubNo, raw);
  })();

  cache.set(pubNo, task);
  const detail = await task;
  return {...detail, cached: false};
}

/**
 * 按 legalStatus 把命中归三桶（纯函数）。未知不猜：缺字段/认不出 → unknown。
 *
 * @param {object[]} items 命中条目（可带 legalStatus/status 原始值，或已归一化的 {bucket,...}）
 * @returns {{active:number, expired:number, unknown:number, total:number,
 *   buckets:{active:object[], expired:object[], unknown:object[]}}}
 */
export function classifyHits(items) {
  const list = Array.isArray(items) ? items.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : [];
  const buckets = {active: [], expired: [], unknown: []};
  for (const item of list) {
    const status = statusOfItem(item);
    buckets[status.bucket].push({...item, legalStatus: status});
  }
  return {
    active: buckets.active.length,
    expired: buckets.expired.length,
    unknown: buckets.unknown.length,
    total: list.length,
    buckets,
  };
}
/** 权利人：按风险优先级排（有效 > 状态未定 > 已过期），去重取前 3。要授权先找有效/未定的权利人 */
export function collectOwners(buckets, limit = 3) {
  const owners = [];
  const seen = new Set();
  for (const bucket of ['active', 'unknown', 'expired']) {
    for (const item of buckets[bucket]) {
      const owner = normalizeOwner(item.owner ?? item.applicant ?? item.assignee ?? null);
      if (!owner) continue;
      const key = owner.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      owners.push(owner);
      if (owners.length >= limit) return owners;
    }
  }
  return owners;
}
/**
 * 命中摘要 → "能不能做"（纯函数）。判定顺序写死，不许在别处另写一套：
 *   1) 一条命中都没有 → unknown（"没查到命中"不是"查过没问题"）
 *   2) 有 active 命中 → blocked（不能直接做：改设计或拿授权）
 *   3) 没有 active、但有 unknown → caution（有命中但状态没核清，先核再做）
 *   4) 全部命中核实为 expired → clear（只代表本次检索范围内没有在权命中）
 *
 * @param {object[]} hitsWithStatus 命中（前 N 条已核，其余也应作为 unknown 传进来）
 * @param {object} [options]
 * @param {string|Date} [options.today] 基准日（yyyy-MM-dd 或 Date），默认今天；只影响"最近到期"取未来日期
 * @returns {{active:number, expired:number, unknown:number, total:number, owners:string[],
 *   nearestExpiry:string|null, oldestPriority:string|null,
 *   verdict:'clear'|'caution'|'blocked'|'unknown', label:string, advice:string, reasons:string[]}}
 */
export function summarizeLegal(hitsWithStatus, options = {}) {
  const list = Array.isArray(hitsWithStatus)
    ? hitsWithStatus.filter((x) => x && typeof x === 'object' && !Array.isArray(x))
    : [];
  const todayIso = toIsoDay(options.today) ?? new Date().toISOString().slice(0, 10);
  const cls = classifyHits(list);
  const {active, expired, unknown, total} = cls;
  const activeItems = cls.buckets.active;

  // 最近到期：只看 active 命中里**未来**最早的到期日。
  // 没有 active 或到期日缺失就是 null —— 不拿过期专利的日期、也不拿今天顶。
  const futureExpiries = activeItems
    .map((x) => toIsoDay(x.expiryDate))
    .filter(Boolean)
    .filter((d) => d >= todayIso)
    .sort();
  const nearestExpiry = futureExpiries[0] ?? null;

  // 最早优先权/申请日：判断这批专利有多老（找在先技术用），不拿来判有效/过期
  const oldestPriority =
    list
      .map((x) => toIsoDay(x.priorityDate ?? x.applicationDate))
      .filter(Boolean)
      .sort()[0] ?? null;

  const owners = collectOwners(cls.buckets);
  const reasons = [];
  reasons.push(`本次纳入 ${total} 条命中：有效未过期 ${active} 条、已过期 ${expired} 条、状态未定 ${unknown} 条。`);

  if (total === 0) {
    reasons.push('一条命中都没有可核的对象——这不是"查过没问题"，是"专利这一关没查"。');
  }

  if (active > 0) {
    const ids = activeItems.map(publicationNoOf).filter(Boolean).slice(0, 3);
    reasons.push(
      `有效命中 ${active} 件${ids.length ? `（${ids.join('、')}）` : ''}：还在保护期内，直接上架会暴露在投诉/TRO 风险下。`,
    );
    reasons.push(
      nearestExpiry
        ? `最近一件到期日：${nearestExpiry}；在此之前不能靠"等它过期"解决。`
        : '有效命中没取到预估到期日：什么时候解禁未知，按"一直有效"处理。',
    );
    if (unknown > 0) reasons.push(`另有 ${unknown} 条命中状态未定，不能当成已排除。`);
  } else if (unknown > 0) {
    reasons.push(
      `有 ${unknown} 条命中没核到可用法律状态（工具报错/字段缺失/本次没核到）：未核不等于没问题，先人工核再决定。`,
    );
  } else if (total > 0) {
    reasons.push(`命中的 ${expired} 条都已核实为过期/失效：本次检索范围内没有在权命中（不等于"没专利"）。`);
  }

  if (owners.length) reasons.push(`权利人（按风险优先级取前 ${owners.length}）：${owners.join('、')}。`);
  else if (total > 0) reasons.push('权利人没取到（详情里没有申请人/当前权利人字段），要授权得先自己查。');

  if (oldestPriority)
    reasons.push(`最早优先权/申请日：${oldestPriority}（用来判断这批专利有多老、找在先技术；结论归律师）。`);

  // 数据自相矛盾：状态说有效，但预估到期日早于今天。不悄悄改桶，只提示人工核。
  const staleActive = activeItems.filter((x) => {
    const d = toIsoDay(x.expiryDate);
    return d && d < todayIso;
  });
  if (staleActive.length) {
    reasons.push(
      `注意：${staleActive.length} 件状态=有效但预估到期日早于今天（${todayIso}），数据自相矛盾，按"仍需人工核"处理。`,
    );
  }

  // 把取数失败的原因带到摘要里（报告写"为什么是未定"时要用）
  const notes = [...new Set(list.map((x) => x?.note).filter(Boolean))];
  if (notes.length) reasons.push(`未取到状态的命中：${notes.slice(0, 3).join('；')}`);

  let verdict;
  let label;
  let advice;
  if (total === 0) {
    verdict = 'unknown';
    label = '没查到命中：专利这关没查，不能当安全';
    advice = '不能当"可以做"：这次没有命中可核，专利风险等于没查；先补检索（换关键词/以图搜）再谈下单。';
  } else if (active > 0) {
    verdict = 'blocked';
    label = '有有效命中：不能直接做（改设计或拿授权）';
    advice = `不能直接做：${active} 件仍在保护期，先拿授权或改设计绕开；以专利律师读权利要求为准。`;
  } else if (unknown > 0) {
    verdict = 'caution';
    label = '有命中但状态未核清：先核再做';
    advice = '先别下单：有命中没核清法律状态，人工核完（专利局/智慧芽）再决定；未核不等于安全。';
  } else {
    verdict = 'clear';
    label = '命中均已过期：本次范围内可做';
    advice = `可以做，但只在本次检索范围内（${expired} 件命中均已过期）；换个叫法、未公开申请、未入库的专利仍可能没查到。`;
  }

  return {active, expired, unknown, total, owners, nearestExpiry, oldestPriority, verdict, label, advice, reasons};
}
/**
 * 取前 N 条去核状态（纯函数，不发请求）。
 * 排序：相似度降序 → 公开日期降序 → 原顺序（稳定）。缺相似度的排后面，
 * 因为关键词级命中本来就没有相似度，这时"最近公开"的就是最该先看的。
 * 缺公开号的跳过（没公开号没法调 patent_request）；同一公开号只留第一条。
 *
 * @param {object[]} hits 命中条目
 * @param {number} [n=5] 取几条（0–10，超上限按 10 截）
 * @returns {object[]}
 */
export function topHits(hits, n = DEFAULT_MAX_LOOKUPS) {
  const limit = normalizeLookups(n);
  const list = Array.isArray(hits) ? hits : [];
  const seen = new Set();
  const scored = [];

  list.forEach((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return;
    const pubNo = publicationNoOf(item);
    if (!pubNo || seen.has(pubNo)) return;
    seen.add(pubNo);
    const similarity = numberOrNull(item.similarity ?? item.score);
    const date = toIsoDay(item.date ?? item.publicationDate ?? item.publication_date ?? item.grantDate);
    scored.push({item, index, similarity: similarity === null ? -Infinity : similarity, date});
  });

  scored.sort(
    (a, b) =>
      b.similarity - a.similarity || String(b.date ?? '').localeCompare(String(a.date ?? '')) || a.index - b.index,
  );
  return scored.slice(0, limit).map((x) => x.item);
}

/**
 * 一轮法律状态核查（编排：纯逻辑在前，取数靠注入的 lookup）。
 *
 * 只对 topHits 选出的前 N 条调 patent_request；其余命中作为"状态未定"参与摘要，
 * 所以"命中 100 条只核 5 条"的结论最多是 caution，不会变成 clear。
 *
 * @param {object[]} hits 命中条目（patent-screen 的 items 或 ip-check 的 hits 都能吃；
 *   条目上带的历史状态不采信，统一按本次核查结果算，避免把旧结论当新证据）
 * @param {object} [options]
 * @param {number} [options.maxLookups=5] 最多核几件（0–10）
 * @param {number} [options.totalHits] 源里实际命中总数（如 c.patentScreen.total）。
 *   patentScreen.items 只留前 3 条，传了这个数才能把"没带进来的命中"也算成状态未定，
 *   否则 3 条全过期就会被误判成 clear；不传就按传入条数算。
 * @param {string|Date} [options.today] 基准日，传给 summarizeLegal
 * @param {Function} [options.lookup=legalStatusOf] 注入单件核查函数，签名 (pubNo, opts) => 归一化详情
 * @param {Function} [options.statusOf] 注入 raw patent_request 回包函数（传给 legalStatusOf）
 * @param {Map} [options.cache] 注入缓存（传给 legalStatusOf）
 * @param {Date} [options.now] checkedAt 用的时间（测试用）
 * @returns {Promise<object>} 可直接挂到 `c.patentLegal` 的对象（summary 字段已摊平）
 */
export async function screenLegal(hits, options = {}) {
  const {
    maxLookups = DEFAULT_MAX_LOOKUPS,
    totalHits = null,
    today,
    lookup = legalStatusOf,
    statusOf,
    cache,
    now = new Date(),
  } = options;
  const list = Array.isArray(hits) ? hits.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : [];
  const limit = normalizeLookups(maxLookups);
  const picked = topHits(list, limit);

  const items = [];
  const queriedByPubNo = new Map();
  let attempted = 0;
  let cached = 0;
  let resolved = 0;
  let failed = 0;

  for (const hit of picked) {
    const pubNo = publicationNoOf(hit);
    if (!pubNo) continue;
    attempted += 1;
    let detail;
    try {
      detail = await lookup(pubNo, {statusOf, cache});
    } catch (err) {
      // lookup 自己抛了（预算超限/注入函数报错）：也收敛成一条"状态未核"，整轮不停
      detail = {
        ok: false,
        publicationNo: pubNo,
        patentType: 'unknown',
        legalStatus: unknownStatus(),
        owner: null,
        applicationDate: null,
        priorityDate: null,
        publicationDate: null,
        grantDate: null,
        expiryDate: null,
        cached: false,
        note: `patent_request 调用异常：${String(err?.message ?? err).slice(0, 160)}（状态未核）`,
      };
    }
    if (detail?.cached === true) cached += 1;
    if (detail?.ok === true) resolved += 1;
    else failed += 1;

    const merged = {
      pubNo,
      title: hit.title ?? null,
      similarity: numberOrNull(hit.similarity),
      date: toIsoDay(hit.date ?? hit.publicationDate ?? hit.publication_date ?? hit.grantDate),
      // 详情没认出来时按公开号兜底（USD… = 外观设计）：这是编号事实，不是法律状态猜测
      patentType:
        detail?.patentType && detail.patentType !== 'unknown'
          ? detail.patentType
          : normalizePatentType(pubNo, hit.patentType),
      legalStatus: detail?.legalStatus ?? unknownStatus(),
      // 详情没给权利人时退回检索结果里的申请人（标出来源差异见 note 口径）
      owner: detail?.owner ?? normalizeOwner(hit.applicant ?? hit.owner ?? null),
      applicationDate: detail?.applicationDate ?? toIsoDay(hit.applicationDate ?? hit.application_date),
      priorityDate: detail?.priorityDate ?? toIsoDay(hit.priorityDate ?? hit.priority_date),
      publicationDate: detail?.publicationDate ?? toIsoDay(hit.publicationDate ?? hit.publication_date),
      grantDate: detail?.grantDate ?? toIsoDay(hit.grantDate ?? hit.grant_date),
      expiryDate: detail?.expiryDate ?? toIsoDay(hit.expiryDate ?? hit.expiry_date),
      queried: true,
      note: detail?.note ?? null,
    };
    items.push(merged);
    queriedByPubNo.set(pubNo, merged);
  }

  // 所有命中都要进摘要：查过的用详情，没查过的（含超 N 条的、缺公开号的）= 状态未定。
  // 这样"只核前 5 条"不会被误读成"全部核清"，clear 只可能发生在全部命中都核实过期时。
  const all = [];
  const seen = new Set();
  for (const hit of list) {
    const pubNo = publicationNoOf(hit);
    if (pubNo) {
      if (seen.has(pubNo)) continue;
      seen.add(pubNo);
      if (queriedByPubNo.has(pubNo)) {
        all.push(queriedByPubNo.get(pubNo));
        continue;
      }
    }
    all.push({
      pubNo,
      title: hit.title ?? null,
      similarity: numberOrNull(hit.similarity),
      date: toIsoDay(hit.date ?? hit.publicationDate ?? hit.publication_date ?? hit.grantDate),
      patentType: normalizePatentType(pubNo, hit.patentType),
      legalStatus: unknownStatus(null, 'unqueried'),
      owner: normalizeOwner(hit.applicant ?? hit.owner ?? null),
      applicationDate: toIsoDay(hit.applicationDate ?? hit.application_date),
      priorityDate: toIsoDay(hit.priorityDate ?? hit.priority_date),
      publicationDate: toIsoDay(hit.publicationDate ?? hit.publication_date),
      grantDate: toIsoDay(hit.grantDate ?? hit.grant_date),
      expiryDate: toIsoDay(hit.expiryDate ?? hit.expiry_date),
      queried: false,
      note: null,
    });
  }

  // 源里还有没传进来的命中（patentScreen.items 只留前 3 条）：按"状态未定"补进摘要。
  // 不造公开号、不造权利人，只补计数——不补的话"3 条全过期"会被误判成 clear。
  const declared =
    Number.isFinite(Number(totalHits)) && Number(totalHits) > all.length ? Math.trunc(Number(totalHits)) : 0;
  for (let i = all.length; i < declared; i += 1) {
    all.push({
      pubNo: null,
      title: null,
      similarity: null,
      date: null,
      patentType: 'unknown',
      legalStatus: unknownStatus(null, 'unqueried'),
      owner: null,
      applicationDate: null,
      priorityDate: null,
      publicationDate: null,
      grantDate: null,
      expiryDate: null,
      queried: false,
      note: null,
    });
  }

  const summary = summarizeLegal(all, {today});
  const lookups = {
    maxLookups: limit,
    lookedUp: items.length,
    attempted,
    cached,
    resolved,
    failed,
    unqueried: all.length - items.length,
  };

  const unitCredits = PATENT_TOOL_CREDITS[LEGAL_SOURCE] ?? 150;
  const billable = Math.max(0, attempted - cached);
  const creditEstimate = {
    calls: attempted,
    cached,
    billable,
    unitCredits,
    total: billable * unitCredits,
    source: 'mcp-tool-manifest',
    note: '按工具清单标价估算的额度消耗；实际扣费以 Sorftime 账单为准',
  };

  const noteParts = [];
  if (all.length === 0) {
    noteParts.push('没有命中可核（0 条公开号）');
  } else {
    noteParts.push(
      `命中 ${all.length} 条，本次只核前 ${items.length} 条` +
        `（patent_request ${attempted} 次${cached ? `，其中 ${cached} 次命中缓存` : ''}）`,
    );
    if (lookups.unqueried > 0) noteParts.push(`${lookups.unqueried} 条未核，按"状态未定"算，不当没问题`);
    if (failed > 0) noteParts.push(`${failed} 条没取到详情，状态未核`);
  }
  const failures = [...new Set(items.map((x) => x.note).filter(Boolean))];
  if (failures.length) noteParts.push(failures.slice(0, 2).join('；'));
  noteParts.push('未核不等于安全；blocked 只说不能直接做，法律结论归专利律师');

  return {
    enabled: true,
    ok: attempted > 0 && resolved > 0,
    source: LEGAL_SOURCE,
    tool: LEGAL_SOURCE,
    ...lookups,
    totalHits: all.length,
    items,
    ...summary,
    creditEstimate,
    note: `${noteParts.join('；')}。`,
    checkedAt: (now instanceof Date ? now : new Date()).toISOString(),
  };
}
