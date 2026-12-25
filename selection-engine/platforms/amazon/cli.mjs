// amazon/cli.mjs — CLI 独有的：实时 SERP、官方披露的销量序列、图搜相似品、买家问答、品牌画像、实时刷新、平台 AI 解读
//
// 这几件事 MCP 做不到：
//   serp         : MCP 只有关键词的汇总指标（CPC/转化/坑位数），没有"当前搜索结果页到底是谁"
//   salesHistory : MCP 的 product_trend 只给按月聚合一个点；CLI 的 AsinSalesVolume 给
//                  **每日一条记录的周销/月销序列**（实测 29 条）。
//                  ⚠️ 它是"官方披露值"，与 Sorftime 估算的月销不是同一口径，不可混用。
//
// 落脚点：market 的 keyword 视角加 --realtime 出实时 SERP；dive 加 --sales-history 出官方披露序列，
// 加 --image-similar / --buyer-questions 出图找同款和买家会问什么，加 --brand-profile / --refresh / --ai-report 出品牌画像、
// 让平台实时重采本品、平台 AI 解读（都是 2026-12-09，在文件末尾）。
// 入口都把 call 暴露成参数，测试注入假调用，不发真实请求。
//
// 实时 SERP 的正确用法（sorftime-cli 官方语义，2026-10-05 空转事故实证）：
//   1. 提交是**按入参幂等**的：同一关键词重复提交返回同一个任务 ID，
//      任务终态会永久冻结在该 ID 上 —— 所以"重提"不是重试，是拿回那个死任务。
//   2. 必须先 StatusQuery 按时间窗查状态，再决定采集；直接采集只会拿到 Data=null，
//      而 null 既可能是"在途(99)"也可能是"终态无结果(97/98)"，分不清就会永久空转。
//   3. StatusQuery 零积分消耗，所以先查状态是免费的正确做法。

import {cliCall} from '../core/cli.mjs';
import {REALTIME_STATUS, dataOf, taskRowOf, isCollecting, emptyReason} from './cli/realtime.mjs';
export * from './cli/realtime.mjs';

/** 图搜相似品支持的站点（命令行包的接口说明口径，2026-12-09 读） */
export const IMAGE_SIMILAR_SITES = Object.freeze(['US', 'GB', 'DE', 'FR', 'IN', 'JP', 'ES', 'IT']);
/**
 * 图搜回包 → 行。Price / ListPrice 按留痕的量级是"分"（3597 对着标价 3999，像 $35.97 / $39.99），读成元；
 * 0 是"没有"不是免费，读成 null；Star / Ratings 的 0 同理。
 * 日本站的单位没有留痕可对（日元没有角分），价格不读——宁可空着，不把日元读成百分之一。
 */
export function parseImageSimilar(data, {site = 'US'} = {}) {
  const skipPrice = String(site).toUpperCase() === 'JP';
  const money = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.round(n) / 100 : null;
  };
  return (Array.isArray(data) ? data : [])
    .filter((r) => r && r.Asin)
    .map((r) => {
      const star = Number(r.Star);
      const ratings = Number(r.Ratings);
      return {
        asin: String(r.Asin),
        brand: r.Brand ? String(r.Brand) : null,
        star: Number.isFinite(star) && star > 0 ? star : null,
        ratings: Number.isFinite(ratings) && ratings > 0 ? ratings : null,
        price: skipPrice ? null : money(r.Price),
        listPrice: skipPrice ? null : money(r.ListPrice),
        title: r.Title ? String(r.Title) : null,
        image: r.Photo ? String(r.Photo) : null,
      };
    });
}
/**
 * 端到端：提交 → 轮询 → 取结果。
 * 图片给链接就按 ImageUrl 传（留痕里这样真跑通过），给 Base64 就按接口说明的 image 键传。
 * 状态查询只回 {TaskId, Status}，没有图可以反查——做不到"先看有没有在途任务"，每次提交都是一个新任务（都要计费）。
 * 取结果那一步不计费：每一轮状态查完顺手取一次，取到行就算完（有的任务出了结果状态并不翻牌，2026-11-27 留痕）；
 * 状态不是 99 也算到终态。等超时抛错——"没跑完"不许落进当天的缓存，落了这一天重跑都读那份空的。
 * @returns {{ok:boolean, taskId:number|null, status:number|null, statusLabel:string|null, rows:Array, reason:string|null, polls:number}}
 */
export async function fetchImageSimilar({
  image,
  site = 'US',
  maxPolls = 16,
  pollMs = 30000,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  call = cliCall,
} = {}) {
  const img = String(image ?? '').trim();
  if (!img) throw new Error('fetchImageSimilar 需要图片（链接或 Base64）');
  const siteKey = String(site).toUpperCase();
  if (!IMAGE_SIMILAR_SITES.includes(siteKey)) {
    return {
      ok: false,
      taskId: null,
      status: null,
      statusLabel: null,
      rows: [],
      reason: `图搜只支持 ${IMAGE_SIMILAR_SITES.join(' / ')} 站，${site} 站没查`,
      polls: 0,
    };
  }
  const opts = {platform: 'amazon', site: siteKey};
  const body = call('SimilarProductRealtimeRequest', /^https?:\/\//i.test(img) ? {ImageUrl: img} : {image: img}, opts);
  const taskId = Number(dataOf(body));
  if (!(taskId > 0)) {
    return {ok: false, taskId: null, status: null, statusLabel: null, rows: [], reason: '提交没返回任务号', polls: 0};
  }
  let polls = 0;
  for (;;) {
    await sleep(pollMs);
    polls += 1;
    const row = taskRowOf(dataOf(call('SimilarProductRealtimeRequestStatusQuery', {update: 2}, opts)), taskId);
    const status = row ? Number(row.Status) : null;
    const statusLabel = row ? (REALTIME_STATUS[status]?.label ?? null) : null;
    const rows = parseImageSimilar(
      dataOf(call('SimilarProductRealtimeRequestCollection', {taskId: String(taskId)}, opts)),
      {site: siteKey},
    );
    if (rows.length) return {ok: true, taskId, status, statusLabel, rows, reason: null, polls};
    if (row && status !== 99)
      return {ok: false, taskId, status, statusLabel, rows, reason: emptyReason(status, '搜完了，没有相似品'), polls};
    if (polls >= maxPolls) {
      throw new Error(
        `图搜任务 ${taskId} 等了 ${Math.round((maxPolls * pollMs) / 60000)} 分钟还在采：稍后重跑会重新提交、重新计费`,
      );
    }
  }
}
/** 平台页面上的固定栏目，不是买家的提问（2026-11-27 留痕里见过这两条，答案是一整段比价文案） */
export const ALEXA_BOILERPLATE = Object.freeze(['compare with similar', 'why you might like this']);
/** 买家问答回包 → 行。问题是买家问的，答案是平台助手写的（机器文案，不是买家原话）——两边分开看 */
export function parseBuyerQuestions(data) {
  return (Array.isArray(data) ? data : [])
    .filter((r) => r && r.AlexaQuestions)
    .map((r) => {
      const question = String(r.AlexaQuestions).trim();
      return {
        asin: r.Asin ? String(r.Asin) : null,
        variationAsin: r.VariationAsin ? String(r.VariationAsin) : null,
        question,
        answer: r.Answer ? String(r.Answer) : null,
        index: Number(r.ItemIndex) || null,
        total: Number(r.ItemTotal) || null,
        boilerplate: ALEXA_BOILERPLATE.includes(question.toLowerCase()),
      };
    });
}

/**
 * 端到端：提交 → 轮询 → 取结果。已有任务在跑回 code=99 时接住回包任务号接着等，不重复提交。
 * 第一轮不等直接查；之后每轮查状态+取结果，取到行或状态非 99 即到终态，超时抛错。查状态/取结果不计费不占调用上限。
 * @returns {{ok:boolean, taskId:number|null, status:number|null, questions:Array, boilerplate:Array, total:number|null, reason:string|null, note:string|null, submittedNew:boolean, polls:number}}
 */
export async function fetchBuyerQuestions({
  asin,
  site = 'US',
  updateHours = 48,
  maxPolls = 20,
  pollMs = 30000,
  // 2026-12-23 实测：默认 false 保持 dive 原行为；传 true 时先查免费 StatusQuery 复用时间窗内已有任务——
  // 因为在原逻辑里「不重复提交」只对 code=99（在采中）成立，若任务刚采完再跑会先新建任务重采一遍、重复扣 5 积分。
  reuseExisting = false,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  call = cliCall,
} = {}) {
  const id = String(asin ?? '').trim();
  if (!id) throw new Error('fetchBuyerQuestions 需要 asin');
  const opts = {platform: 'amazon', site};
  const h = Math.max(1, Math.min(240, Number(updateHours) || 48));
  let taskId = null;
  let note = null;
  let submittedNew = false; // 本轮是否真的新建了采集任务（区分复用 0 积分与新建约 5 积分）
  const statusRows = () => {
    const list = dataOf(call('AlexaQuestionsCollectionStatusQuery', {asin: id, update: h}, opts));
    return Array.isArray(list) ? list : [];
  };
  if (reuseExisting) {
    try {
      const rows = statusRows();
      const inFlight = rows.find((r) => r && Number(r.Status) === 99);
      const done = rows.find((r) => r && Number(r.Status) !== 99);
      const chosen = inFlight ?? done ?? null;
      if (chosen) {
        taskId = Number(chosen.TaskId ?? chosen.taskId) || null;
        note =
          Number(chosen.Status) === 99
            ? '复用时间窗内已在采集的任务（未重复提交）'
            : '复用时间窗内已完成的采集任务（直接取已有结果，未重新建任务）';
      }
    } catch {
      taskId = null; // 状态预查失败则退回原提交流程
    }
  }
  if (!taskId)
    try {
      const got = Number(dataOf(call('AlexaQuestionsCollection', {asin: id}, opts)));
      if (got > 0) {
        taskId = got;
        submittedNew = true;
      }
    } catch (err) {
      if (!isCollecting(err)) {
        if (err && typeof err === 'object') err.submittedNew = submittedNew;
        throw err;
      }
      note = '提交时这个品的任务已经在采（没重复提交），接着等那一个';
      // code=99 的回包里就带着任务号（2026-12-09 真跑实测：Data 是任务号），有它就不必再查一遍状态
      taskId = Number(dataOf(err?.body)) || null;
    }
  if (!taskId) {
    const rows = statusRows();
    const picked = rows.find((r) => r && Number(r.Status) === 99) ?? rows[0] ?? null;
    taskId = picked ? Number(picked.TaskId ?? picked.taskId) || null : null;
  }
  const none = (reason) => ({
    ok: false,
    taskId,
    status: null,
    questions: [],
    boilerplate: [],
    total: null,
    reason,
    note,
    submittedNew,
    polls: 0,
  });
  if (!taskId) return none('没拿到任务号（提交没回，时间窗里也没有这个品的任务）');
  let polls = 0;
  try {
    for (;;) {
      const row = taskRowOf(dataOf(call('AlexaQuestionsCollectionStatusQuery', {asin: id, update: h}, opts)), taskId);
      const status = row ? Number(row.Status) : null;
      // 任务没跑完时取结果也回 code=99（2026-12-09 真跑实测，约 5 分钟）：是在途信号，接着等，不当失败
      let parsed = [];
      try {
        parsed = parseBuyerQuestions(
          dataOf(call('AlexaQuestionsCollectionResultQuery', {taskId: String(taskId)}, opts)),
        );
      } catch (err) {
        if (!isCollecting(err)) throw err;
      }
      if (parsed.length || (row && status !== 99)) {
        return {
          ok: parsed.some((q) => !q.boilerplate),
          taskId,
          status,
          // 平台一共采到几条：取回的条数不够它时照实说（接口怎么翻页没有说明，不猜）
          total: parsed[0]?.total ?? parsed.length,
          questions: parsed.filter((q) => !q.boilerplate),
          boilerplate: parsed.filter((q) => q.boilerplate),
          reason: parsed.length
            ? parsed.some((q) => !q.boilerplate)
              ? null
              : '采到的都是页面固定栏目，没有买家的提问'
            : emptyReason(status, '采完了，这个品没有问答'),
          note,
          polls,
          submittedNew,
        };
      }
      if (polls >= maxPolls) {
        throw new Error(
          `买家问答任务 ${taskId} 等了 ${Math.round((maxPolls * pollMs) / 60000)} 分钟还在采：稍后重跑会接着等这个任务，不重复提交`,
        );
      }
      await sleep(pollMs);
      polls += 1;
    }
  } catch (err) {
    if (err && typeof err === 'object') err.submittedNew = submittedNew;
    throw err;
  }
}
// ─────────────────────────────────────────────────────────────────────────────
// 2026-12-09 再接三样（同样是全量覆盖时各真调过一次、之后没进任何程序；回包形状以留痕为准）：
//   品牌画像：  BrandRequest {Brand} → {BrandName, Representation, PublishDate, Seller, Category, SubCategory, Products}，
//               后几个都是没有表头的"列表的列表"
//   实时刷新：  ProductRealtimeRequest {asin, update} → 窗口内更新过：Code 0、没有 Data、Message 说"无需重复更新"（2026-12-07 留痕）；
//               没更新过就触发实时采集，ProductRealtimeRequestStatusQuery {queryDate} → ["asin:状态:完成时间"]（2026-11-27 留痕）
//   AI 解读：  ProductAssistant {asin, type} → Data 是任务号；AIResult {taskId} → {suc, textReport, htmlReport}（2026-11-27 留痕）
// 命令行包自带的接口说明（2026-12-09 读）：实时刷新触发了才计费、写的是约 5 分钟采完；AI 解读只给月销过线的品做、写的是约 5 分钟生成。
// 2026-12-09 真跑两样都远不止 5 分钟（二十来分钟还在跑），等多久以真跑为准、封装里各自给了上限。
// 积分以留痕里的 RequestConsumed 和跑前跑后的余额差为准（接口说明的标价和留痕实测对不上），单价记在额度守卫的表里。
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 品牌回包里两个没写进接口说明的数（品表第 2、3 列）读不读。
 * 2026-12-09 真跑对上的：同一个时刻拿品牌回包（Vtopmart）和单品详情比，第 2 列 = 单品详情的月销、第 3 列 = 月销额（单位是分）——
 * 每家的头一个品分毫不差，同一家的别的子体差在千分之几。所以读成"月销 / 月销额"。
 * 口径：一家人（一个父体下的各个子体）在品表里每行带的是同一个数，品牌总数那一行 = [品数, Σ第 2 列, Σ第 3 列] 把子体重复算了。
 */
export const BRAND_NUMBER_COLUMNS = Object.freeze({sales: true, amount: true, asOf: '2026-12-09'});
export const countOf = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
};
export const textOf = (v) => (v === undefined || v === null ? null : String(v).trim() || null);
export const rowsOf = (v) => (Array.isArray(v) ? v : []).filter((r) => Array.isArray(r));
/**
 * 品牌画像回包 → 统一形状（纯计算）。列的含义按留痕 2026-11-27 的结构读、2026-12-09 真跑对过账，接口说明没写的列不猜：
 *   Products     [ASIN, 月销, 月销额（分）, '', '', "细类名:节点;细类名:节点"]
 *   Seller       [卖家名, 品数, …]   Category [类目名, 别名, 品数, …]   SubCategory [细类名（可以是空串）, 节点, 品数, …]
 * 月销 / 月销额只有 BRAND_NUMBER_COLUMNS 里对上账才读（分读成元；日本站的金额单位没有留痕可对，不读）；没对上是 null，档案里不出。
 * 品数不去重：接口给几行就是几个品。名下一个品都没有算没出结果。
 * 一家人在品表里每行带同一个数，所以"名下一个月卖多少"不能拿接口的合计：families 是按"月销和月销额都一样的算一家"去掉重复后的估计。
 */
export function parseBrandProfile(data, {site = 'US', numberColumns = BRAND_NUMBER_COLUMNS} = {}) {
  const readSales = numberColumns.sales === true;
  const readAmount = numberColumns.amount === true && String(site).toUpperCase() !== 'JP';
  const products = rowsOf(data?.Products)
    .filter((r) => textOf(r[0]))
    .map((r) => {
      const amount = countOf(r[2]);
      return {
        asin: textOf(r[0]),
        sales: readSales ? countOf(r[1]) : null,
        amount: readAmount && amount !== null ? Math.round(amount) / 100 : null,
        subCategories: String(r[5] ?? '')
          .split(';')
          .map((s) => {
            const at = s.lastIndexOf(':');
            return at > 0 ? {name: textOf(s.slice(0, at)), nodeId: textOf(s.slice(at + 1))} : null;
          })
          .filter(Boolean),
      };
    });
  const base = {
    brand: textOf(data?.BrandName),
    productCount: products.length,
    sellers: rowsOf(data?.Seller)
      .map((r) => ({name: textOf(r[0]), products: countOf(r[1])}))
      .filter((x) => x.name),
    categories: rowsOf(data?.Category)
      .map((r) => ({name: textOf(r[0]), slug: textOf(r[1]), products: countOf(r[2])}))
      .filter((x) => x.name),
    subCategories: rowsOf(data?.SubCategory)
      .map((r) => ({name: textOf(r[0]), nodeId: textOf(r[1]), products: countOf(r[2])}))
      .filter((x) => x.nodeId),
    products,
  };
  if (!products.length) return {...base, ok: false, reason: '这个品牌名下没查到品', reported: null, families: null};
  const rep = rowsOf([data?.Representation])[0] ?? [];
  const totalAmount = countOf(rep[2]);
  // 去掉子体的重复：月销和月销额都一样的行算一家（一家人带的是同一个数）；月销是 0 的不进"有几家"
  const families = new Map();
  for (const p of products) {
    if (p.sales === null) continue;
    const key = `${p.sales}|${p.amount ?? ''}`;
    if (!families.has(key)) families.set(key, {sales: p.sales, amount: p.amount});
  }
  const selling = [...families.values()].filter((f) => f.sales > 0);
  return {
    ...base,
    ok: true,
    reason: null,
    // 品牌总数那一行是接口自己给的合计，照抄、不自己加——它把每个子体都算了一遍，只能当"上限"看
    reported: {
      products: countOf(rep[0]),
      sales: readSales ? countOf(rep[1]) : null,
      amount: readAmount && totalAmount !== null ? Math.round(totalAmount) / 100 : null,
    },
    // 名下一个月卖多少的估计：按一家一个数去掉重复以后的合计（估，不是接口给的）
    families: readSales
      ? {
          count: selling.length,
          sales: selling.reduce((a, f) => a + f.sales, 0),
          amount: readAmount ? Math.round(selling.reduce((a, f) => a + (f.amount ?? 0), 0) * 100) / 100 : null,
        }
      : null,
  };
}
/** 按品牌名取品牌画像（命令行通道的端点） */
export function fetchBrandProfile({brand, site = 'US', call = cliCall} = {}) {
  const name = String(brand ?? '').trim();
  if (!name) throw new Error('fetchBrandProfile 需要品牌名');
  return parseBrandProfile(dataOf(call('BrandRequest', {Brand: name}, {platform: 'amazon', site})), {site});
}
/** 实时刷新任务的状态（命令行包的接口说明口径，2026-12-09 读；和上面 REALTIME_STATUS 不是一套码） */
export const REFRESH_STATUS = Object.freeze({
  0: {label: '采集中', done: false},
  1: {label: '完成', done: true},
  3: {label: '采集失败', done: true},
  4: {label: '额度不足', done: true},
  5: {label: 'ASIN 不存在', done: true},
});
/**
 * 状态查询回的是 ["asin:状态:完成时间", …]（2026-11-27 留痕："B0BC8VSWC7:1:202611271143"；没完成时完成时间写 "--"，2026-12-09 真跑："B0H3C243XY:0:--"）。
 * 同一个品今天刷新过几次就有几行。给了 sinceStamp（yyyyMMddHHmm，这次触发的时刻）就这么挑：
 *   ① 完成时间不早于它的"完成"行（上一次的完成不算这一次的）→ ② 还在采的行 → ③ 失败的行（失败的不带时间，分不出新旧，排在最后）。
 */
export function parseRefreshStatus(data, asin, {sinceStamp = null} = {}) {
  const want = String(asin ?? '')
    .trim()
    .toUpperCase();
  let running = null;
  let failed = null;
  for (const raw of Array.isArray(data) ? data : []) {
    const parts = String(raw).split(':');
    if (parts[0].trim().toUpperCase() !== want) continue;
    // 完成时间留痕里是 yyyyMMddHHmm；多带秒的也认，只比到分
    const stamp = /^(\d{12})(?:\d{2})?$/.exec(parts[2] ?? '');
    const row = {status: Number(parts[1]), finishedAt: stamp ? stamp[1] : null};
    if (row.status === 1 && (sinceStamp === null || (row.finishedAt && row.finishedAt >= sinceStamp))) return row;
    if (row.status === 0 && !running) running = row;
    if (REFRESH_STATUS[row.status]?.done === true && row.status !== 1 && !failed) failed = row;
  }
  return running ?? failed;
}
/** 北京时间的 yyyy-MM-dd / yyyyMMddHHmm（平台按北京时间的日期列任务、完成时间也是北京时间，2026-11-27 留痕） */
export const beijingDay = (ms) => new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
export const beijingStamp = (ms) => new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 16).replace(/[-:T]/g, '');
/** 提交以后等它采完：每 30 秒查一次当天（跨零点连前一天）的刷新任务，查到完成或失败为止 */
export async function waitRefresh({id, opts, sure, message, sinceStamp, maxPolls, pollMs, sleep, call, now}) {
  let polls = 0;
  let missed = 0;
  for (;;) {
    await sleep(pollMs);
    polls += 1;
    const at = now().getTime();
    const dates = [beijingDay(at)];
    // 刚过零点的：零点前提交的任务记在前一天名下
    if (beijingStamp(at).slice(8, 10) === '00') dates.unshift(beijingDay(at - 86400000));
    let row = null;
    for (const queryDate of new Set(dates)) {
      row = parseRefreshStatus(dataOf(call('ProductRealtimeRequestStatusQuery', {queryDate}, opts)), id, {sinceStamp});
      if (row) break;
    }
    const def = row ? REFRESH_STATUS[row.status] : undefined;
    const out = {
      triggered: true,
      status: row?.status ?? null,
      statusLabel: def?.label ?? null,
      finishedAt: row?.finishedAt ?? null,
      polls,
      message,
    };
    if (def?.done === true && row.status === 1) return {ok: true, reason: null, ...out};
    if (def?.done === true) return {ok: false, reason: `实时刷新${def.label}`, ...out};
    if (!row) {
      missed += 1;
      // 提交那步没明说触发了（没回"采集中"）、状态列表里又一直等不到这个品的任务：按没触发收，不干等
      if (!sure && missed >= 3)
        return {
          ok: true,
          triggered: false,
          status: null,
          statusLabel: null,
          finishedAt: null,
          polls,
          reason: `接口没说触发了刷新（${message ?? '没回消息'}），状态列表里也没有这个品的任务`,
          message,
        };
    }
    // 等不到不等于任务死了：平台还在采。重跑会再调一次触发——任务在采时它回"采集中"、不重复计费（2026-12-09 真跑实测），接着等
    if (polls >= maxPolls)
      throw new Error(
        `实时刷新 ${id} 等了 ${Math.round((maxPolls * pollMs) / 60000)} 分钟还没采完：平台还在采，重跑会接着等、不重复计费`,
      );
  }
}
/**
 * 让平台现在就采一遍这个品（命令行通道的端点）。`updateHours` 是"多久没更新就重新采"的窗口：
 * 窗口内更新过的，接口直接回"无需重复更新"、不计费；超过窗口的触发实时采集（回"采集中"，业务码 99），等它采完。
 * 触发那步的回包不带实扣数：新触发和"已经在采"回的是同一句，分不出扣没扣——守卫按实测单价记，重跑时会多记一笔。
 * 另两种回包也接：直接回商品详情、只回一句别的消息（去状态列表里等，等了几轮都没有这个品的任务就按没触发收）。
 * 采多久没有准数：接口说明写约 5 分钟，留痕 2026-11-27 有一分钟采完的，2026-12-09 真跑二十多分钟还在采——默认给到 20 分钟，等超时抛错。
 * @returns {{ok:boolean, triggered:boolean, status:number|null, statusLabel:string|null, finishedAt:string|null, polls:number, reason:string|null, message:string|null, updateHours:number}}
 */
export async function refreshProductRealtime({
  asin,
  site = 'US',
  updateHours = 24,
  maxPolls = 40,
  pollMs = 30000,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  call = cliCall,
  now = () => new Date(),
} = {}) {
  const id = String(asin ?? '').trim();
  if (!id) throw new Error('refreshProductRealtime 需要 asin');
  const opts = {platform: 'amazon', site};
  const hours = Math.max(1, Math.min(120, Math.trunc(Number(updateHours)) || 24));
  const sinceStamp = beijingStamp(now().getTime());
  const wait = (sure, message) =>
    waitRefresh({id, opts, sure, message, sinceStamp, maxPolls, pollMs, sleep, call, now});
  let first;
  try {
    first = call('ProductRealtimeRequest', {asin: id, update: hours}, opts);
  } catch (err) {
    if (isCollecting(err))
      return wait(true, String(err?.body?.Message ?? err?.body?.message ?? '正在实时抓取该产品信息'));
    throw err;
  }
  const message = textOf(first?.Message ?? first?.message);
  const detail = dataOf(first);
  if (detail && typeof detail === 'object' && !Array.isArray(detail) && textOf(detail.asin ?? detail.Asin)) {
    return {
      ok: true,
      triggered: false,
      status: null,
      statusLabel: null,
      finishedAt: null,
      polls: 0,
      reason: '接口直接回了商品详情，没重新采',
      message,
      updateHours: hours,
    };
  }
  if (message && /无需重复更新|已经更新过/.test(message)) {
    return {
      ok: true,
      triggered: false,
      status: null,
      statusLabel: null,
      finishedAt: null,
      polls: 0,
      reason: message,
      message,
      updateHours: hours,
    };
  }
  return {...(await wait(false, message)), updateHours: hours};
}
/** AI 解读支持的站点（命令行包的接口说明口径：美国 / 英国 / 德国 / 法国 / 加拿大 / 日本 / 西班牙 / 意大利 / 墨西哥） */
export const AI_REPORT_SITES = Object.freeze(['US', 'GB', 'DE', 'FR', 'CA', 'JP', 'ES', 'IT', 'MX']);
/** 平台只给月销过这个线的品做 AI 解读（接口说明口径；不到线的提交了也直接失败、退回请求） */
export const AI_REPORT_MIN_MONTHLY_SALES = 500;
/**
 * AI 解读回包 → {done, text, html, headings}。suc 生成完是字符串 "1"（2026-11-27 留痕），没生成完是数字 2、正文是空串
 * （2026-12-09 真跑）；htmlReport 两次都是 null。textReport 是 markdown 正文；headings 是正文里的标题
 * （档案里只列一级标题 = 报告分几大块，全文另存）。
 */
export function parseAiReport(data) {
  const text = typeof data?.textReport === 'string' ? data.textReport : '';
  const html = typeof data?.htmlReport === 'string' && data.htmlReport.trim() ? data.htmlReport : null;
  const headings = text
    .split('\n')
    .filter((l) => /^#{1,6} /.test(l))
    .map((l) => ({level: l.match(/^#+/)[0].length, text: l.replace(/^#+\s+/, '').trim()}));
  return {done: String(data?.suc) === '1' && text.trim().length > 0, text, html, headings};
}

/**
 * 提交解读任务（只提交纯文字版 type 0：档案要的是正文，图文版另要加钱）。
 * 平台只给月销过线的品做：传了 monthlySales 就先替它判，不到线不提交。提交时已有解读在生成会回 code=99（cliCall 当业务错误抛）：
 * 接住、拿回包里的任务号接着等那一个，不重复提交。
 * @returns {{ok:boolean, taskId:string|null, reason:string|null, note:string|null}} ok=false 是没提交成（原因在 reason），没花钱
 */
export function submitAiReport({asin, site = 'US', monthlySales = null, call = cliCall} = {}) {
  const id = String(asin ?? '').trim();
  if (!id) throw new Error('submitAiReport 需要 asin');
  const siteKey = String(site).toUpperCase();
  const none = (reason) => ({ok: false, taskId: null, reason, note: null});
  if (!AI_REPORT_SITES.includes(siteKey))
    return none(`AI 解读只支持 ${AI_REPORT_SITES.join(' / ')} 站，${site} 站没做`);
  const sales = monthlySales === null || monthlySales === undefined ? null : Number(monthlySales);
  if (sales !== null && Number.isFinite(sales) && sales <= AI_REPORT_MIN_MONTHLY_SALES) {
    return none(`平台只给月销 ${AI_REPORT_MIN_MONTHLY_SALES} 以上的品做 AI 解读，本品月销 ${sales}，没提交`);
  }
  // 任务号是一串十六进制，不是数字：留成字符串
  let taskId;
  let note = null;
  try {
    taskId = textOf(dataOf(call('ProductAssistant', {asin: id, type: 0}, {platform: 'amazon', site: siteKey})));
  } catch (err) {
    if (!isCollecting(err)) throw err;
    note = '提交时这个品的解读已经在生成（没重复提交），接着等那一个';
    taskId = textOf(dataOf(err?.body));
  }
  return taskId ? {ok: true, taskId, reason: null, note} : none('提交没返回任务号');
}
/**
 * 等一个已提交的任务出结果：每 30 秒取一次（不计费）。没生成完时回 suc=2、正文是空串（2026-12-09 真跑）——一律当"还没好"接着等。
 * 等超时抛错并带上最后一次的回包文字。抛错不等于任务死了：平台还在生成，**任务号要留着**，下一轮接着等这一个，不重新提交。
 * 生成要多久没有准数：接口说明写约 5 分钟，2026-12-09 真跑等了十来分钟还在生成——默认给到 20 分钟。
 * @returns {{ok:true, taskId:string, report:string, parts:string[], chars:number, reason:null, note:string|null, polls:number}}
 */
export async function waitAiReport({
  taskId,
  site = 'US',
  note = null,
  maxPolls = 40,
  pollMs = 30000,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  call = cliCall,
} = {}) {
  const task = String(taskId ?? '').trim();
  if (!task) throw new Error('waitAiReport 需要 taskId');
  const opts = {platform: 'amazon', site: String(site).toUpperCase()};
  let polls = 0;
  for (;;) {
    await sleep(pollMs);
    polls += 1;
    let last = null;
    let parsed = {done: false};
    try {
      parsed = parseAiReport(dataOf(call('AIResult', {taskId: task}, opts)));
    } catch (err) {
      last = String(err?.message ?? err);
    }
    if (parsed.done) {
      return {
        ok: true,
        taskId: task,
        report: parsed.text,
        parts: parsed.headings.filter((h) => h.level === 1).map((h) => h.text),
        chars: parsed.text.length,
        reason: null,
        note,
        polls,
      };
    }
    if (polls >= maxPolls) {
      throw new Error(
        `AI 解读任务 ${task} 等了 ${Math.round((maxPolls * pollMs) / 60000)} 分钟还没生成${last ? `（最后一次取结果：${last.slice(0, 120)}）` : ''}：平台还在生成，重跑会接着等这个任务、不重新提交`,
      );
    }
  }
}
/**
 * 端到端：提交 → 等结果（一次跑完的用法）。流程里走适配器那层（任务号落盘、这一轮等不到下一轮接着等），这里是给冒烟和测试用的。
 * @returns {{ok:boolean, taskId:string|null, report:string|null, parts:string[], chars:number, reason:string|null, note:string|null, polls:number}}
 */
export async function fetchAiReport({
  asin,
  site = 'US',
  monthlySales = null,
  taskId = null,
  maxPolls = undefined,
  pollMs = undefined,
  sleep,
  call = cliCall,
} = {}) {
  let task = String(taskId ?? '').trim() || null;
  let note = null;
  if (!task) {
    const submitted = submitAiReport({asin, site, monthlySales, call});
    if (!submitted.ok)
      return {
        ok: false,
        taskId: null,
        report: null,
        parts: [],
        chars: 0,
        reason: submitted.reason,
        note: submitted.note,
        polls: 0,
      };
    task = submitted.taskId;
    note = submitted.note;
  }
  const extra = {};
  if (maxPolls !== undefined) extra.maxPolls = maxPolls;
  if (pollMs !== undefined) extra.pollMs = pollMs;
  if (sleep) extra.sleep = sleep;
  return waitAiReport({taskId: task, site, note, call, ...extra});
}
