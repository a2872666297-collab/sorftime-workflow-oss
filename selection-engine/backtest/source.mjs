// source.mjs — 历史回测取数：历史快照池 + 单品走势。
//
// 两条接口（都在 docs/接口速查.md 的工具名单里）：
//   product_search_from_history  单月快照，字段与 product_search 同形（已对 fixtures/amazon.product_search_from_history.2026-10.json 核过）；
//   product_trend                单品月度走势，data 是平铺数组 [yyyyMM, 值, ...]，-1 = 没数据。
//
// 成本纪律（2026-12-01 定，回测跑一次要几十次调用）：
//   ① 同一 ASIN 同 type 只请求一次（进程内 Map 缓存，run-backtest 一个进程只算一次）；
//   ② 每个 ASIN 最多 2 个 type（回测只用 SalesVolume；留一格给价格/评论核对，不许无限取）；
//   ③ 单条走势失败返回 {ok:false, note}，不抛给整轮——失败一个 ASIN 不该毁掉整份报告。
//
// ⚠️ 历史快照的 price 实测是 0（2026-10 快照 20/20 条；platforms/amazon/product.mjs 的
//    fromProductSearchHistory 也记了这个坑）：0 不是"零元"，是归档没采到。
//    回测的价格门槛不能因此全灭，所以这里按优先级补一个**可追溯**的估算成交价：
//      快照 price > 0 → 快照价
//      否则 月销售额 ÷ 月销（两个数都是接口给的）→ 反推价（≈该月成交价，实测与划线价不同）
//      否则划线价 list_price
//      三个都没有 → null（门槛按"售价没采到"判，不补 0、不猜）
//    反推价不是成交价凭证，报告里必须标注它的来源与占比。
import {guardedCall, BudgetExceeded} from '../platforms/core/budget.mjs';
import {fromProductSearchHistory} from '../platforms/amazon/product.mjs';
import {nonNeg, num} from './numbers.mjs';

/** product_trend 支持的趋势维度（亚马逊站） */
export const TREND_TYPES = Object.freeze(['SalesVolume', 'Price', 'ReviewCount', 'Star']);
/** 每个 ASIN 最多取几个 type（成本上限，不是接口限制） */
export const MAX_TYPES_PER_ASIN = 2;
/** 历史快照每页条数（接口固定 20 条一页） */
export const HISTORY_PAGE_SIZE = 20;

/**
 * 走势回包 → [{month:'2024-11', value:11188}]（按月份升序，重复月份取最后一条）。
 *
 * 认三种形状：{data:{asin,type,data:[…]}}（真实回包）、{data:[…]}、裸数组。
 * -1 / 其它负数 = 没数据，跳过并计数；非数字、认不出的月份同样跳过——
 * **跳过不等于 0**，报告里要写"跳过了几个点"。
 *
 * @param {any} raw product_trend 的原始回包
 * @returns {{ok:boolean, asin:string|null, type:string|null, points:Array<{month:string,value:number}>,
 *   skipped:number, months:number, note:string|null}}
 */
export function parseTrendSeries(raw) {
  const outer = raw?.data ?? raw;
  const arr = Array.isArray(outer?.data) ? outer.data : Array.isArray(outer) ? outer : null;
  if (!arr) {
    return {
      ok: false,
      asin: outer?.asin ?? null,
      type: outer?.type ?? null,
      points: [],
      skipped: 0,
      months: 0,
      note: '回包里没有平铺走势数组（形状不认识）',
    };
  }
  const points = [];
  const index = new Map();
  let skipped = 0;
  for (let i = 0; i + 1 < arr.length; i += 2) {
    const rawMonth = String(arr[i] ?? '').trim();
    const compact = /^(\d{4})(\d{2})$/.exec(rawMonth);
    const dashed = /^(\d{4})-(\d{2})$/.exec(rawMonth);
    const month = compact ? `${compact[1]}-${compact[2]}` : dashed ? `${dashed[1]}-${dashed[2]}` : null;
    const value = num(arr[i + 1]);
    if (!month || value === null || value < 0) {
      skipped += 1;
      continue;
    }
    // 同月重复：保留后出现的那条（时间更近）
    if (index.has(month)) {
      points[index.get(month)].value = value;
      skipped += 1;
      continue;
    }
    index.set(month, points.length);
    points.push({month, value});
  }
  points.sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
  return {
    ok: points.length > 0,
    asin: outer?.asin ?? null,
    type: outer?.type ?? null,
    points,
    skipped,
    months: points.length,
    note: points.length ? null : '全部是 -1 / 无效值，没有可用走势',
  };
}

/** 原始快照行 → 回测行：只留判断要用的字段，售价按上面的优先级补 */
export function normalizeSnapshotRow(p) {
  const raw = p?.raw ?? p ?? {};
  const salesMonthly = nonNeg(p?.salesMonthly ?? raw.monthly_sales_volume);
  const reviewCount = nonNeg(p?.reviewCount ?? raw.rating_count);
  const rating = num(p?.star ?? raw.ratings);
  const star = rating !== null && rating > 0 ? rating : null;

  const snapshotPrice = num(raw.price);
  let price = null;
  let priceSource = 'missing';
  if (snapshotPrice !== null && snapshotPrice > 0) {
    price = snapshotPrice;
    priceSource = 'snapshot';
  } else {
    const amount = num(raw.monthly_sales_amount);
    if (salesMonthly !== null && salesMonthly > 0 && amount !== null && amount > 0) {
      price = Math.round((amount / salesMonthly) * 100) / 100;
      priceSource = 'derived';
    } else {
      const listPrice = num(raw.list_price);
      if (listPrice !== null && listPrice > 0) {
        price = listPrice;
        priceSource = 'list_price';
      }
    }
  }
  const revenue = price !== null && salesMonthly !== null ? Math.round(price * salesMonthly * 100) / 100 : null;

  return {
    asin: String(raw.asin ?? p?.id ?? '').trim(),
    parentAsin: raw.parent_asin ?? null,
    title: p?.title ?? raw.title ?? null,
    brand: p?.brand ?? raw.brand ?? null,
    salesMonthly,
    price,
    priceSource,
    revenue,
    reviewCount,
    star,
    onlineDate: raw.online_date ?? null,
    subcategoryRank: nonNeg(raw.subcategory_rank),
    raw,
  };
}

/**
 * 造一个回测取数器（call 可注入，离线测试用假的顶上）。
 * @param {{call?:Function, site?:string}} [opts]
 */
export function createSource({call = guardedCall, site = 'US'} = {}) {
  const trendCache = new Map(); // `${asin}|${type}` → 结果（失败也缓存，不重复烧额度）
  const typesUsed = new Map(); // asin → Set(type)

  /**
   * 历史快照池：按 node / 词取若干页，去重后返回归一化行。
   * 不做排序判断：接口实测按 monthly_sales_volume 降序返回（2026-10 快照第 1、2 页核对过），
   * 但这里把 sortedDesc 如实算出来，页面顺序变了报告要能看出来。
   *
   * @param {{month:string, nodeId?:string|number, keyword?:string, pages?:number, filters?:object}} opts
   *   filters：直接并进 product_search_from_history 的筛选参数（如 comment_count_range_max）。
   *   2026-12-01 加：默认池是按月销降序的头部 100，评论区动辄几千，现行门槛（评论 ≤500）在里面
   *   天然 0 样本 → 回测永远"样本不足"。按评论段取池，才是这套门槛该验的人群。
   * @returns {Promise<{ok:boolean, month:string, rows:Array<object>, pagesFetched:number,
   *   pageCount:number|null, sortedDesc:boolean, filters:object, note:string|null}>}
   */
  async function fetchHistoryPool({month, nodeId = null, keyword = null, pages = 1, filters = null} = {}) {
    const wanted = Math.max(1, Math.trunc(Number(pages) || 1));
    const extra = filters && typeof filters === 'object' && !Array.isArray(filters) ? {...filters} : {};
    const args = {
      search_time: month,
      amz_site: site,
      ...(nodeId !== null && nodeId !== undefined && String(nodeId) !== '' ? {node_id: String(nodeId)} : {}),
      ...(keyword ? {keyword} : {}),
      ...extra,
    };
    if (!nodeId && !keyword) {
      return {
        ok: false,
        month,
        rows: [],
        pagesFetched: 0,
        pageCount: null,
        sortedDesc: false,
        filters: extra,
        note: '必须给 node_id 或 keyword 之一',
      };
    }
    const rows = [];
    const seen = new Set();
    let pageCount = null;
    let pagesFetched = 0;
    let lastRawText = null;
    for (let page = 1; page <= wanted; page += 1) {
      let raw;
      try {
        raw = await call('product_search_from_history', {...args, page});
      } catch (err) {
        // 额度用尽是整轮停机信号（AGENTS 铁律 7），不能记成"这个月没货"
        if (err instanceof BudgetExceeded) throw err;
        const note = `历史快照第 ${page} 页没取到：${String(err?.message ?? err).slice(0, 160)}`;
        return {
          ok: rows.length > 0,
          month,
          rows,
          pagesFetched,
          pageCount,
          sortedDesc: isSortedDesc(rows),
          filters: extra,
          note,
        };
      }
      let mapped;
      try {
        mapped = fromProductSearchHistory(raw, {site, searchTime: month});
      } catch (err) {
        const note = `历史快照第 ${page} 页形状不认识：${String(err?.message ?? err).slice(0, 160)}`;
        return {
          ok: rows.length > 0,
          month,
          rows,
          pagesFetched,
          pageCount,
          sortedDesc: isSortedDesc(rows),
          filters: extra,
          note,
        };
      }
      // 实测：还没归档的月份回的是纯文本 "No data available."（2026-11 在 2026-12-01 就是这样）。
      // 这不是"这个月类目没货"，必须把接口原文带进报告。
      if (typeof raw === 'string') lastRawText = raw.trim().slice(0, 120);
      pagesFetched += 1;
      if (pageCount === null && Number.isFinite(Number(mapped.pageCount))) pageCount = Number(mapped.pageCount);
      for (const p of mapped.products) {
        const row = normalizeSnapshotRow(p);
        if (!row.asin || seen.has(row.asin)) continue;
        seen.add(row.asin);
        rows.push(row);
      }
      if (!mapped.products.length) break;
      if (pageCount !== null && page >= pageCount) break;
    }
    return {
      ok: rows.length > 0,
      month,
      rows,
      pagesFetched,
      pageCount,
      sortedDesc: isSortedDesc(rows),
      filters: extra,
      note: rows.length
        ? null
        : `该月快照没有返回任何商品${lastRawText ? `（接口原文：${lastRawText}）` : ''}——不是"没有货"，是这期档案取不到`,
    };
  }

  /** 接口给的顺序是不是按 monthly_sales_volume 降序（报告要标"top N 是真 top 还是页面 top"） */
  function isSortedDesc(rows) {
    let prev = Infinity;
    for (const row of rows) {
      const s = row.salesMonthly;
      if (s === null) continue;
      if (s > prev) return false;
      prev = s;
    }
    return true;
  }

  /**
   * 单品走势：同一 ASIN 同 type 只发一次请求；每个 ASIN 最多 MAX_TYPES_PER_ASIN 个 type。
   * 失败也进缓存（避免重跑同一个坏 ASIN 反复烧额度）。
   *
   * @param {string} asin
   * @param {'SalesVolume'|'Price'|'ReviewCount'|'Star'} [type]
   */
  async function fetchTrend(asin, type = 'SalesVolume') {
    const id = String(asin ?? '').trim();
    const kind = String(type ?? 'SalesVolume');
    if (!id) return {ok: false, asin: id, type: kind, points: [], skipped: 0, months: 0, note: 'ASIN 为空'};
    if (!TREND_TYPES.includes(kind)) {
      return {
        ok: false,
        asin: id,
        type: kind,
        points: [],
        skipped: 0,
        months: 0,
        note: `type 不在名单（${TREND_TYPES.join('/')}）：${kind}`,
      };
    }
    const key = `${id}|${kind}`;
    if (trendCache.has(key)) return {...trendCache.get(key), cached: true};

    const used = typesUsed.get(id) ?? new Set();
    if (used.size >= MAX_TYPES_PER_ASIN && !used.has(kind)) {
      return {
        ok: false,
        asin: id,
        type: kind,
        points: [],
        skipped: 0,
        months: 0,
        note: `该 ASIN 已取过 ${used.size} 个 type（上限 ${MAX_TYPES_PER_ASIN}），不再请求 ${kind}`,
      };
    }
    used.add(kind);
    typesUsed.set(id, used);

    let raw;
    try {
      raw = await call('product_trend', {asin: id, amz_site: site, type: kind});
    } catch (err) {
      // 额度用尽是整轮停机信号，不能被"失败继续"吞掉
      if (err instanceof BudgetExceeded) throw err;
      const failed = {
        ok: false,
        asin: id,
        type: kind,
        points: [],
        skipped: 0,
        months: 0,
        note: `走势没取到：${String(err?.message ?? err).slice(0, 160)}`,
      };
      trendCache.set(key, failed);
      return failed;
    }
    const parsed = parseTrendSeries(raw);
    const result = {...parsed, asin: id, type: kind};
    trendCache.set(key, result);
    return result;
  }

  return {
    site,
    fetchHistoryPool,
    fetchTrend,
    /** 本进程实际请求过的 type 数（成本对账用） */
    stats: () => ({trendRequests: trendCache.size, asins: typesUsed.size}),
  };
}
