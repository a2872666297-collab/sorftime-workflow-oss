// cross-platform.mjs — 多平台交叉验证：Amazon 里看着能做的品，别的平台是不是也已经一堆人在卖、价格什么水平。
//
// 为什么要这一步（2026-12-01 委派口径）：
//   隐赚指数榜只回答"Amazon 站内还有没有位置"。同一个词在 Temu / Walmart / Shopee / TikTok Shop
//   已经有了几十条 listing，说明这个品的产能和价格带已经被压过一轮，Amazon 的"没人做"很可能只是"没人做美国站"。
//   反过来，其他平台搜不到，也不等于独家——可能只是这个词在别的平台不叫这个名。
//   所以本模块只回答一件事：**别的平台同词能不能搜到一堆人在卖，价格大概什么水平**；不下"能不能做"的结论。
//
// 只做三件纯事 + 一层取数接线：
//   titleToQuery(title)         标题 → 搜索词（只取前 6 个英文词，取不出来就明说取不出来）
//   summarizeRecords(records)   某平台的归一化商品记录 → {count, minPrice, medianPrice, currency, note}
//   summarizePlatforms(by)      各平台摘要 → verdict（also-crowded / only-amazon / unknown）
//
// 口径纪律（照抄仓库铁律，不许违反）：
//   1. 价格缺就 null，**不补 0**。0 在这个仓库里是"没采到"的哨兵（platforms/core/schema.mjs），
//      让它进中位数会把整条价格带拉塌；本模块只认 > 0 的有限数当"采到了价格"。
//   2. 币种不同不许混在一起比：每个平台各自带 medianPrice + currency，不换算、不跨平台求平均。
//      （Shopee 没有美国站，这里用 SG 站代跑，SGD 价只当"当地价格水平"看。）
//   3. 缺数据不等于没有竞争：一个平台没取到 → count 记 null，不进中位数，并写进 note；
//      0 个平台取到 → verdict 一律 unknown，不许说成"只有 Amazon 在卖"。
//   4. 只走 guardedCall（platforms/core/budget.mjs），不裸调 callTool；
//      调用方必须在第一次调用前自己 startRun（本模块不代跑，避免把预算状态藏起来）。
//      一次完整检查最多 4 个平台 × 2 页 = 8 次真实调用。
//
// 归一化复用各平台已有的 from* 函数（temu/walmart/shopee/tiktok 的 product.mjs），
// 本模块**不自己解析平台字段**——字段陷阱（temu 是 product_name、walmart 价格带 "$"、shopee 两种 data 形态、
// tiktok star=0 是哨兵）全部由那些函数负责，重复实现一份必然走样。

import {TEMU_CURRENCY} from '../platforms/temu/market.mjs';
import {fromProductSearch as fromTemuProducts} from '../platforms/temu/product.mjs';
import {fromProductSearch as fromWalmartProducts} from '../platforms/walmart/product.mjs';
import {SHOPEE_CURRENCY} from '../platforms/shopee/market.mjs';
import {fromProductSearch as fromShopeeProducts} from '../platforms/shopee/product.mjs';
import {TIKTOK_CURRENCY} from '../platforms/tiktok/market.mjs';
import {fromProductSearch as fromTiktokProducts} from '../platforms/tiktok/product.mjs';
import {guardedCall} from '../platforms/core/budget.mjs';

// ---------------------------------------------------------------------------
// 判定线（写死；要改只改这两个常量，别在调用处再写一遍数字）
//
// 出处：2026-12-01 委派任务给的验收口径原文——
//   "其他平台同词命中数中位数 ≥20 → also-crowded；≤5 → only-amazon；
//    0 平台成功 → unknown（缺数据不等于没竞争）"。
// 这是本模块的分析口径，**不是平台规则、也不是公司文档**，用户随时可以改。
//
// 6–19 这段任务没给线：不硬凑成 crowded 或 only-amazon，判 unknown（判不了就说判不了）。
// "成功"的定义：count 是有限数（含 0 = 真搜到 0 条）；count 为 null = 没取到，不进中位数。
// ---------------------------------------------------------------------------
export const CROWDED_MIN_HITS = 20;
export const ONLY_AMAZON_MAX_HITS = 5;
/** 标题取词：前 6 个英文词（任务口径）；少于 2 个词算"标题太短"，不猜 */
export const QUERY_WORDS = 6;
export const MIN_QUERY_WORDS = 2;
/** 每个平台最多翻 2 页（第二页只在第一页满页时才发，省额度） */
export const PAGES_PER_PLATFORM = 2;
/**
 * 这四个 from_name 工具都是"每页最多 20 条"（MCP 工具 doc 原文，2026-12-01 复核）：
 *   temu/walmart/shopee/tiktok_product_search_from_name → "returning up to 20 products each call".
 * 第一页没满 20 条就说明没有第二页，不白花一次调用。
 */
export const PAGE_SIZE = 20;
/** 单次页面调用超时（毫秒）。超时算这个平台没取到，绝不拖住其他平台 */
export const PLATFORM_TIMEOUT_MS = 45_000;
export const PLATFORM_LABELS = Object.freeze({
  temu: 'Temu',
  walmart: 'Walmart',
  shopee: 'Shopee',
  tiktok: 'TikTok Shop',
});
// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------
export const label = (key) => PLATFORM_LABELS[key] ?? String(key);
export const round1 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
export const round2 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
export function median(nums) {
  const a = nums.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}
/** 错误 → 一行短说明（写进 note，别把整段 stack 塞进报告） */
export function shortError(err) {
  const message = String(err?.message ?? err ?? '未知错误')
    .replace(/\s+/g, ' ')
    .trim();
  return err?.timeout ? `超时：${message.slice(0, 100)}` : message.slice(0, 120);
}
/** Promise.race 加超时；超时的那个请求可能仍在路上（额度已记），所以只当"这次没拿到"处理 */
export function withTimeout(promise, ms, message) {
  if (!Number.isFinite(ms) || ms <= 0) return promise;
  let timer = null;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(message);
      err.timeout = true;
      reject(err);
    }, ms);
    // 不许让计时器把进程钉住（脚本跑完要能自己退出）
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, guard]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
// ---------------------------------------------------------------------------
// 纯函数 1：标题 → 搜索词
// ---------------------------------------------------------------------------

/**
 * 词元：字母或数字开头，后续允许字母/数字/撇号/连字符，整串**必须至少含一个字母**。
 *   - "women's"、"3-in-1" 算一个词（连字符/撇号不断词）；若强制字母开头，"3-in-1" 会被切出 "in-1"，
 *     那是个搜不出东西的碎词，比不取更糟；
 *   - 纯数字（"2026"、"24"）不算英文词，直接丢——title 里的年份/件数当搜索词只会拉回一堆噪音。
 * 2026-12-01 这一轮只处理英文标题：中文/日文标题取不出拉丁词就判 ok:false，不猜（猜出来的词跨平台搜全是噪音）。
 */
export const WORD_RE = /[A-Za-z0-9][A-Za-z0-9'’-]*/g;
export const HAS_LETTER = /[A-Za-z]/;
/**
 * 标题 → 搜索词（前 maxWords 个英文词）。
 *
 * @param {string} title 候选品标题（Amazon listing 标题）
 * @param {{maxWords?:number, minWords?:number}} [opts]
 * @returns {{ok:boolean, query:string|null, words:string[], reason:string|null}}
 *   ok=false 时 query 为 null，reason 说明为什么取不出来（上层直接把 ok:false 透出去，不许瞎搜）。
 */
export function titleToQuery(title, {maxWords = QUERY_WORDS, minWords = MIN_QUERY_WORDS} = {}) {
  const text = typeof title === 'string' ? title : '';
  const words = (text.match(WORD_RE) ?? []).filter((w) => HAS_LETTER.test(w));
  if (!words.length) {
    return {ok: false, query: null, words: [], reason: '标题里没有英文词：跨语言标题这一轮只处理英文，不猜中文/日文词'};
  }
  if (words.length < minWords) {
    return {
      ok: false,
      query: null,
      words,
      reason: `标题只有 ${words.length} 个英文词（少于 ${minWords} 个）：单个词搜出来太泛，命中全是噪音，不猜`,
    };
  }
  const picked = words.slice(0, maxWords);
  return {ok: true, query: picked.join(' '), words: picked, reason: null};
}
// ---------------------------------------------------------------------------
// 纯函数 2：某平台的归一化记录 → {count, minPrice, medianPrice, currency, note}
// ---------------------------------------------------------------------------

/**
 * 把某平台 from* 归一化出来的 productRecord 列表压成一个价格摘要。
 *
 * @param {object[]} records productRecord 列表（各平台 from* 的 products）
 * @param {{currency?:string, note?:string|null}} [opts] currency 取该平台该站点的币种
 * @returns {{count:number, minPrice:number|null, medianPrice:number|null, currency:string|null, note:string|null}}
 *
 * 规则：
 *   - count 按商品 id 去重（两页之间可能重叠，同一条 listing 不许算两次，否则命中数虚高）；
 *   - 价格只认 > 0 的有限数；缺失/0/负 → 不进 min/median（缺就 null，不补 0）；
 *   - currency 是站点口径，跟价格有没有采到无关（有价无币比有价有币更危险，宁可显式带币）。
 */
export function summarizeRecords(records, {currency = null, note = null} = {}) {
  const rows = Array.isArray(records) ? records : [];
  const seen = new Set();
  const uniq = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const id = r.id === null || r.id === undefined || String(r.id) === '' ? null : String(r.id);
    if (id !== null) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    uniq.push(r);
  }
  const prices = uniq.map((r) => r.price).filter((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);
  return {
    count: uniq.length,
    minPrice: prices.length ? round2(Math.min(...prices)) : null,
    medianPrice: prices.length ? round2(median(prices)) : null,
    currency,
    note,
  };
}
// ---------------------------------------------------------------------------
// 纯函数 3：各平台摘要 → verdict
// ---------------------------------------------------------------------------

/**
 * 各平台摘要 → 跨平台判定。
 *
 * @param {Record<string, {count?:number|null, minPrice?:number|null, medianPrice?:number|null, currency?:string|null, note?:string|null}>} byPlatform
 * @returns {{verdict:'only-amazon'|'also-crowded'|'unknown', medianCount:number|null, platformsOk:string[], platformsFailed:string[], note:string}}
 *
 * 判定（写死，见文件头的 CROWDED_MIN_HITS / ONLY_AMAZON_MAX_HITS 注释）：
 *   - 0 个平台成功（count 全是 null）→ unknown：缺数据不等于没竞争；
 *   - 同词命中数中位数 ≥20 → also-crowded；
 *   - ≤5 → only-amazon；
 *   - 6–19 灰区 → unknown（两条线都不满足，不硬凑）。
 *
 * 注意 count=0 是"成功但没搜到"，**要**进中位数；count=null 是"没取到"，**不许**当 0 进中位数。
 */
export function summarizePlatforms(byPlatform = {}) {
  const rows = Object.entries(byPlatform ?? {}).map(([key, entry]) => ({key, entry: entry ?? {}}));
  const okRows = rows.filter(({entry}) => Number.isFinite(entry.count));
  const failedRows = rows.filter(({entry}) => !Number.isFinite(entry.count));
  const medianCount = round1(median(okRows.map(({entry}) => entry.count)));

  let verdict;
  if (!okRows.length) verdict = 'unknown';
  else if (medianCount >= CROWDED_MIN_HITS) verdict = 'also-crowded';
  else if (medianCount <= ONLY_AMAZON_MAX_HITS) verdict = 'only-amazon';
  else verdict = 'unknown';

  const okText = okRows.map(({key, entry}) => `${label(key)} ${entry.count}`).join(' / ');
  let note;
  if (!okRows.length) {
    note =
      '0 个平台取到数据（' +
      (failedRows.length ? failedRows.map(({key}) => label(key)).join('、') : '没有平台可查') +
      '）→ 判不了：缺数据不等于没有竞争，这条不能当"只有 Amazon 在卖"。';
  } else if (verdict === 'also-crowded') {
    note =
      `${okRows.length} 个平台取到数（${okText}），同词命中数中位数 ${medianCount} ≥ ${CROWDED_MIN_HITS} → ` +
      'also-crowded：别的平台也已经一堆人在卖，Amazon 这边看着空的位置要按红海重新验一遍。';
  } else if (verdict === 'only-amazon') {
    note =
      `${okRows.length} 个平台取到数（${okText}），同词命中数中位数 ${medianCount} ≤ ${ONLY_AMAZON_MAX_HITS} → ` +
      'only-amazon：其他平台同词命中很少，至少不是"到处都在卖"；但这也可能是这个词在那些平台不叫这个名，' +
      '不等于独家机会。';
  } else {
    note =
      `${okRows.length} 个平台取到数（${okText}），同词命中数中位数 ${medianCount} 落在 ` +
      `${ONLY_AMAZON_MAX_HITS + 1}–${CROWDED_MIN_HITS - 1} 的灰区，两条线都不满足 → 判不了（不硬凑成 crowded / only-amazon）。`;
  }
  if (okRows.length && failedRows.length) {
    note += ` 另有 ${failedRows.length} 个平台没取到（${failedRows.map(({key}) => label(key)).join('、')}），不计入中位数；缺数据不等于没有竞争。`;
  }
  // 只有一家取到数时，中位数就是那一家自己的命中数：够线也不能当"多平台共识"，必须说出来
  if (okRows.length === 1 && verdict !== 'unknown') {
    note += ` 注意：只有 1 个平台取到数，中位数就来自 ${label(okRows[0].key)} 一家，不是多平台共识，别当结论用。`;
  }

  return {
    verdict,
    medianCount,
    platformsOk: okRows.map(({key}) => key),
    platformsFailed: failedRows.map(({key}) => key),
    note,
  };
}
// ---------------------------------------------------------------------------
// 平台定义（站点/币种/参数名全部照抄各平台现有调用，不凭记忆）
// ---------------------------------------------------------------------------

/**
 * 站点参数实测硬约束（都读过对应 platforms/<平台>/index.mjs）：
 *   temu    : site 可选 US/EU（US = USD）
 *   walmart : 19 个业务工具**都没有 site 参数**（单站 US，USD）→ 这里也不传
 *   shopee  : site 必传且只有 VN/ID/SG/TH/MY/TW/PH/BR —— **没有 US**，传 US 直接报错；
 *             这里用 SG 站代跑（仓库默认站），SGD 价只当当地价格水平看
 *   tiktok  : site 可选 8 站（US = USD）
 */
export const PLATFORM_DEFS = [
  {
    key: 'temu',
    site: 'US',
    currency: TEMU_CURRENCY.US,
    args: (name, page) => ['temu_product_search_from_name', {name, site: 'US', page}],
    normalize: (raw) => fromTemuProducts(raw, {site: 'US'}),
  },
  {
    key: 'walmart',
    site: null,
    // walmart/market.mjs 的 fromTop100 默认 currency='USD'（单站）→ 这里同口径
    currency: 'USD',
    args: (name, page) => ['walmart_product_search_from_name', {name, page}],
    normalize: (raw) => fromWalmartProducts(raw),
  },
  {
    key: 'shopee',
    site: 'SG',
    currency: SHOPEE_CURRENCY.SG,
    args: (name, page) => ['shopee_product_search_from_name', {name, site: 'SG', page}],
    normalize: (raw) => fromShopeeProducts(raw, {site: 'SG'}),
  },
  {
    key: 'tiktok',
    site: 'US',
    currency: TIKTOK_CURRENCY.US,
    /**
     * ⚠️ 2026-12-01 真机实测（同一账号、额度充足，控制组 tiktok_category_tree 正常返回类目树）：
     *   - 默认不传 query_type（= 1 按商品名模糊搜）当天**整批**回 "No data available."，
     *     连历史覆盖记录里成功过的词也一样 → 是默认模式这一侧没数据，不是账号或额度问题；
     *   - 显式传 query_type=3（标题必须含全部搜索词）能拿回带价格的真实 listing。
     * 但 mode 3 是严格模式：搜索词越长越搜不到，任务口径的 6 词基本 0 条，2–3 词才稳定有。
     * 把它和别的平台的"同词命中数"混在一个中位数里会系统性低估，所以**默认不切**，
     * 保持与 platforms/tiktok/index.mjs 的 productSearchFromName 完全一致的调用；
     * 需要时由调用方显式传 tiktokQueryType: 3，并在报告里标明"TikTok 是严格模式、命中数是下限"。
     * （具体命中数/价格不写进注释：它们随平台数据变化，写死必然过期，见 AGENTS.md 铁律 11）
     */
    args: (name, page, {tiktokQueryType = null} = {}) => [
      'tiktok_product_search_from_name',
      {name, site: 'US', page, ...(tiktokQueryType ? {query_type: Number(tiktokQueryType)} : {})},
    ],
    // verified=false 与 platforms/tiktok/index.mjs 的 productSearchFromName 同口径（该工具未单独抓夹具）
    normalize: (raw) => fromTiktokProducts(raw, {site: 'US', tool: 'tiktok_product_search_from_name', verified: false}),
  },
];
/** 四个平台的键（输出顺序也是这个顺序：temu / walmart / shopee / tiktok） */
export const PLATFORM_KEYS = PLATFORM_DEFS.map((d) => d.key);
export const currencyOf = (key) => PLATFORM_DEFS.find((d) => d.key === key)?.currency ?? null;
/**
 * 单平台取数：最多 maxPages 页，一页失败就停（这个平台记 note，不影响别人）。
 * 不抛错 —— 所有失败都转成 error 字符串交给上层，这是"一个平台挂了不能拖垮整轮"的实现点。
 */
export async function fetchPlatform(def, query, {call, maxPages, timeoutMs, pageSize, extra = {}}) {
  const collected = [];
  let pages = 0;
  let error = null;
  for (let page = 1; page <= maxPages; page += 1) {
    try {
      const [tool, args] = def.args(query, page, extra);
      const raw = await withTimeout(
        call(tool, args),
        timeoutMs,
        `${label(def.key)} 第 ${page} 页超过 ${timeoutMs}ms 没回`,
      );
      pages += 1;
      // 服务端经常直接回一句字符串（"No data available." / "No relevant data."）：
      // 这是"这次没拿到"，既不是 0 条也不是正常回包。原样写进 note——
      // 否则下游只能看到"data 不是数组"这种内部报错，看不出到底是没货还是接口在喊没数据。
      // （2026-12-01 真机实测：四个 from_name 搜索接口整批回的就是这两句话，见 note）
      if (typeof raw === 'string' || raw === null || raw === undefined) {
        throw new Error(
          `服务端原文：${String(raw ?? '（空回包）')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 80)}`,
        );
      }
      const rec = def.normalize(raw);
      // 有的平台把"没数据/没开通"做成 {products:[], count:0, error:{...}}（tiktok）：
      // 这是"没采到"，不是"0 条在卖"，必须当失败处理，否则会把缺数据算成 0 命中、拉低中位数。
      if (rec?.error) {
        throw new Error(
          `${label(def.key)} 回包是错误形状（${rec.error.reason ?? 'unknown'}）${rec.error.detail ? `：${String(rec.error.detail).slice(0, 80)}` : ''}`,
        );
      }
      const items = Array.isArray(rec?.products) ? rec.products : [];
      collected.push(...items);
      // 没满页 = 没有下一页；满页才继续翻（每多翻一页就多一次真实调用）
      if (items.length < pageSize) break;
    } catch (err) {
      error = shortError(err);
      break;
    }
  }
  return {key: def.key, def, collected, pages, error};
}

// ---------------------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------------------

/**
 * 多平台交叉验证：给一个候选品（标题 + 可选 ASIN），看其他平台同词是不是也一堆人在卖、价格什么水平。
 *
 * @param {object} p
 * @param {string} p.title  候选品标题（Amazon listing 标题）；只取前 6 个英文词当搜索词
 * @param {string} [p.asin] 可选 ASIN。**只做标签/溯源**：四个平台都只有"按名搜索"，没有 ASIN 直查，
 *                          而且 ASIN 跨平台不通用，所以绝不拿它当搜索词。
 * @param {string[]} [p.only] 只查这几家（默认四家全查）
 * @param {number} [p.maxWords=6] 搜索词取前几个英文词（任务口径是 6；真机遇到"6 词搜不到"时可调小，
 *                   见 PLATFORM_DEFS.tiktok 的实测记录——词越长越搜不到，这不是本模块能改的）
 * @param {number} [p.maxPages=2] 每平台最多几页（1 页 = 最多 1 次调用/平台）
 * @param {number} [p.pageSize=20] 页面容量（四个工具都是 20）
 * @param {number} [p.timeoutMs] 单次页面调用超时
 * @param {number|null} [p.tiktokQueryType=null] TikTok 搜索模式：null=与仓库现有调用一致（不传，服务端默认 1）；
 *                          传 3 = 标题必须含全部搜索词（严格模式，命中数是下限）。理由见 PLATFORM_DEFS.tiktok
 * @param {Function} [p.call=guardedCall] 取数函数（测试可注入假实现；生产一律 guardedCall）
 * @returns {Promise<{ok:boolean, query:string|null, asin:string|null,
 *   platforms:Record<string,{count:number|null, minPrice:number|null, medianPrice:number|null, currency:string|null, note:string}>,
 *   verdict:'only-amazon'|'also-crowded'|'unknown', medianCount:number|null, note:string}>}
 *
 * ok 的含义是"这次分析本身跑成了没有"：
 *   - 标题取不出英文搜索词 → ok:false（不是"没竞争"，是**没法查**，不猜）；
 *   - 查了但全是没取到 → ok:true + verdict:'unknown'（缺数据不等于没竞争）。
 */
export async function checkCrossPlatform({
  title,
  asin = null,
  only = PLATFORM_KEYS,
  maxWords = QUERY_WORDS,
  maxPages = PAGES_PER_PLATFORM,
  pageSize = PAGE_SIZE,
  timeoutMs = PLATFORM_TIMEOUT_MS,
  tiktokQueryType = null,
  call = guardedCall,
} = {}) {
  const wanted = (Array.isArray(only) && only.length ? only : PLATFORM_KEYS).filter((k) => PLATFORM_KEYS.includes(k));
  const q = titleToQuery(title, {maxWords});

  // 取不出搜索词：把要查的平台都标成"没跑"，别留空对象让下游以为"查了但没结果"
  if (!q.ok) {
    const platforms = {};
    for (const key of wanted) {
      platforms[key] = {
        count: null,
        minPrice: null,
        medianPrice: null,
        currency: currencyOf(key),
        note: '没跑：标题取不出可用搜索词',
      };
    }
    return {
      ok: false,
      query: null,
      asin: asin == null || asin === '' ? null : String(asin),
      platforms,
      verdict: 'unknown',
      medianCount: null,
      note: `没算：${q.reason}`,
    };
  }

  const defs = wanted.map((k) => PLATFORM_DEFS.find((d) => d.key === k)).filter(Boolean);
  const extra = {tiktokQueryType};
  // 四个平台并行但互不依赖：一个超时/报错只影响它自己的 note
  const results = await Promise.all(
    defs.map((def) =>
      fetchPlatform(def, q.query, {call: (tool, args) => call(tool, args), maxPages, timeoutMs, pageSize, extra}),
    ),
  );

  const cap = maxPages * pageSize;
  const platforms = {};
  for (const r of results) {
    const name = label(r.key);
    const siteText = r.def.site ? `${r.def.site} 站` : '美国站（该平台无 site 参数）';
    if (r.error) {
      platforms[r.key] = {
        count: null,
        minPrice: null,
        medianPrice: null,
        currency: r.def.currency,
        note: `${name} ${siteText}没取到：${r.error}。缺数据不等于没有竞争，这一条不进中位数。`,
      };
      continue;
    }
    const summary = summarizeRecords(r.collected, {currency: r.def.currency});
    const parts = [
      `${name} ${siteText}：${r.pages} 页共 ${r.collected.length} 条，去重后 ${summary.count} 条`,
      `币种 ${r.def.currency ?? '未知'}（价格只在本平台内看，不跨币种换算）`,
    ];
    if (r.collected.length >= cap) parts.push(`已到本轮上限 ${cap} 条，命中数只会更多（不是全平台库存）`);
    if (summary.count === 0) parts.push(`同词 0 条：要么真没人卖，要么这个词在 ${name} 上不叫这个名（搜索词≠平台词）`);
    // 开了严格模式就必须在 entries 里也写明口径：否则报告里 TikTok 的命中数会被当成和别家同口径
    if (r.key === 'tiktok' && Number(tiktokQueryType)) {
      parts.push(
        `TikTok 用了严格模式 query_type=${Number(tiktokQueryType)}（标题必须含全部搜索词）：命中数是下限，不能和别家直接比`,
      );
    }
    platforms[r.key] = {...summary, note: parts.join('｜')};
  }

  const summary = summarizePlatforms(platforms);
  return {
    ok: true,
    query: q.query,
    asin: asin == null || asin === '' ? null : String(asin),
    platforms,
    verdict: summary.verdict,
    medianCount: summary.medianCount,
    note: summary.note,
  };
}
