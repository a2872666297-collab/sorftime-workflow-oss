// adapters/walmart.mjs — Walmart 选品适配器：把流程要的每个方法接到具体的 Sorftime 工具上。
//
// 只对 Walmart 成立的事实（夹具 + demo_raw.jsonl 实调，2026-11-24/27）：
//   找类目   walmart_category_search_from_name 只给 {node_id, category_name}；node_id 是 NodePath（父_子_孙，下划线连接），必须整串传回；
//   商品池   walmart_category_report_by_node_id 名为 report，实际回的是**类目 Top100 商品数组**（100 行，与商品搜索行同构）——
//            Walmart 只有这一个按节点取品的入口，所以畅销榜 = 这 Top100，类目大盘 = 这 100 行的聚合（窗口口径，不是整类目）；
//   关键词   关键词族只有搜索量、首页均价/评论/星级，**没有 CPC、点击、搜索转化** → 能定主词，算不了广告费；
//   热词榜   walmart_keyword_list 按周搜索量排名给热词（rank_min/rank_max 必传）；
//   单品     walmart_product_detail_by_product_id：有 shipedby（WFS = 平台履约）、wfs_fee、weight（实测多为 0 = 没给，按没采到处理）；
//   走势     walmart_product_trend_by_product_id 是日度点（裸扁平数组），按月汇总；
//   没有    上架日期（first_reviews_date 是首评日，不是上架日）、退货率、中国卖家占比、机会榜。
import {join} from 'node:path';
import {BudgetExceeded, guardedCall} from '../../../platforms/core/budget.mjs';
import {num} from '../../../platforms/core/schema.mjs';
import {slug} from '../../../platforms/core/response-cache.mjs';
import {fetchCreditLeft} from '../../../platforms/core/usage.mjs';
import {fromTop100} from '../../../platforms/walmart/market.mjs';
import {fromProductSearch} from '../../../platforms/walmart/product.mjs';
import {
  fetchCategoryReport,
  fetchKeywordEvidence,
  fetchKeywordList,
  fetchKeywordSearchFromName,
  fetchKeywordSearchResults,
  fetchProductDetail,
  fetchProductContent,
  fetchProductTrafficTerms,
  fetchSeeds,
  fetchTrend,
  fetchVariationSales,
} from '../../../platforms/walmart/index.mjs';
import {joinSupply, parseAttrPairs, parseWeightKg} from '../../../economics/supply-join.mjs';
import {adapterCaps, adapterHeader, checkKeywordPatent, completeMarketWithReport} from './common.mjs';
import {CURRENCY_SYMBOL, isNoData, mainImageOf, makeCache, monthly, positive, withNode} from './common.mjs';

export const BOARD_NOTE =
  'Walmart 没有机会榜，也没有"按节点翻页"的商品搜索：取品只有一路——类目 Top100（walmart_category_report_by_node_id 一次回 100 行，按月销排列）。' +
  '名次只是这 100 行里的销量顺序；Top100 之外的品这个接口看不到，所以这里的"蓝海"只在头部 100 个品里找低评高销。';
export const RANK_NOTE =
  '类目大盘是这 Top100 商品行的聚合（窗口口径，不是整类目统计）；Walmart 全平台没有上架日期、退货率、中国卖家占比，三条如实记"没采到"。';
/** 类目 Top100 一次全回：一页就是 100 条，没有第二页 */
export const PAGE_SIZE = 100;

/** NodePath（只含数字与下划线）直接当文件名；别的字符一律换成连字符 */
const nodeFile = (nodeId) => String(nodeId).replace(/[^0-9A-Za-z_-]/g, '-');

/** 关键词行 → 跨平台键名（searchVolume；Walmart 没有 CPC / 转化率） */
export function normalizeKeywordRows(rows) {
  return (rows ?? []).map((r) => ({...r, searchVolume: r.monthlySearchVolume ?? null, cpc: null, purchaseCvr: null}));
}

/** product_detail 的商品行 → 单品事实（跨平台统一的字段名） */
export function fromWalmartDetail(p) {
  const raw = p?.raw ?? {};
  const by = raw.shipedby ? String(raw.shipedby) : null;
  return {
    id: p?.id ? String(p.id) : null,
    // shipedby = "WFS" 表示沃尔玛履约；是别的卖家名 = 卖家自发
    platformFulfilled: by === null ? null : by.toUpperCase() === 'WFS',
    // 实测 WFS 商品的 wfs_fee 也可能回 "0"：0 当没采到，不当"免费履约"
    fulfillmentFee: positive(num(raw.wfs_fee)),
    // 2026-12-01：product_detail 的 weight 接口没写单位（代码注释里写着 "unit not specified in the API"），
    // 实测全是 0。以前直接把数字当 kg 用——一旦哪天回 2500（克）或 8（磅），头程运费会静默错 20 倍。
    // 单位不明就不换算：宁可重量记 null（毛利算不出），也不拿错单位算出一个像真的毛利。
    // 能带单位的重量在 listing 内容里（"Weight": "3.65 lb"），由 getDetail 从那里补。
    weightKg: null,
    weightRaw: num(raw.weight),
    dimsCm: null,
    sellerCountry: null,
    sellerName: p?.buyboxSeller ?? null,
    imageUrl: mainImageOf(p),
  };
}

/**
 * 从 walmart_product_content 抽单件重量（2026-12-01）。
 * 两种形状都要认：原始回包是扁平数组 [名字, 值, …]，fromProductContent 处理过之后是 [{name, value}]。
 * 只有带单位才换算：没有单位就不猜（product_detail.weight 就是没单位的那一列，实测全 0）。
 * @returns {{unitWeightKg:number|null, rawText:string|null}}
 */
export function weightKgFromContent(contentRaw) {
  const d = contentRaw?.data ?? contentRaw ?? {};
  const pairs = Array.isArray(d.attributes)
    ? d.attributes
        .filter((p) => p && p.name !== undefined)
        .map((p) => ({name: String(p.name).trim(), value: String(p.value ?? '').trim()}))
    : parseAttrPairs(d.attribute);
  const hit = pairs.find((p) => /^weight$/i.test(p.name)) ?? pairs.find((p) => /weight/i.test(p.name)) ?? null;
  if (!hit) return {unitWeightKg: null, rawText: null};
  return {unitWeightKg: parseWeightKg(hit.value), rawText: hit.value};
}

/** 反向查词 → 对手侧流量词（按月搜降序取前 8；位次字符串 "page,row/total" 原样带出） */
export function summarizeTraffic(terms) {
  const rows = (terms ?? [])
    .map((t) => ({
      keyword: t.keyword,
      volume: t.monthlySearchVolume ?? null,
      organic: t.organicPosition?.text ?? null,
      ad: t.adPosition?.text ?? null,
    }))
    .sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0));
  return {count: rows.length, top: rows.slice(0, 8)};
}

/**
 * @param {object} o
 * @param {string} [o.site='US']  Walmart 只有美国站
 * @param {string} o.cacheRoot
 * @param {string} o.day
 * @param {string|null} [o.hts] [o.origin]  关税：给了税号才按官方分层算
 */
export function createAdapter({site = 'US', cacheRoot, day, hts = null, origin = 'CN'} = {}) {
  if (site !== 'US') throw new Error(`Walmart 只有美国站，收到 ${site}`);
  if (!cacheRoot || !day) throw new Error('Walmart 选品适配器需要 cacheRoot 与 day');
  const root = join(cacheRoot, 'walmart', site);
  const {cache, deep} = makeCache(root);
  // 节点 → 类目名：拉关键词要用类目名去搜（Walmart 没有按节点取关键词的接口）
  const names = new Map();
  // 类目 Top100 的原始回包：同一份行同时做"畅销榜"和"类目大盘"，所以单独缓存原始行
  const top100 = (nodeId) =>
    cache(join(root, 'markets', day, `${nodeFile(nodeId)}.json`), () =>
      guardedCall('walmart_category_report_by_node_id', {node_id: String(nodeId)}),
    );

  return {
    ...adapterHeader({
      platform: 'walmart',
      site,
      currency: 'USD',
      cacheRoot,
      day,
      pageSize: PAGE_SIZE,
      extra: {salesPaging: 'single'},
      labels: {id: '商品 ID', product: '商品', fulfillment: 'WFS', currency: CURRENCY_SYMBOL.USD},
      boardNote: BOARD_NOTE,
      rankNote: RANK_NOTE,
      caps: adapterCaps({
        keywords: true,
        productFacts: true,
        launchDate: false,
        patent: true,
        signals: true,
        salesHistory: true,
        serpSlots: true,
      }),
    }),
    async findMarkets({word}) {
      const seeds = await cache(
        join(root, 'directions', `${slug(word, 40)}.json`),
        async () => {
          try {
            return await fetchSeeds(word);
          } catch (err) {
            if (isNoData(err)) return [];
            throw err;
          }
        },
        {maxAgeDays: 30},
      );
      return (seeds ?? []).map((s) => {
        names.set(String(s.nodeId), s.name);
        return {id: s.nodeId, name: s.name, direction: word};
      });
    },
    async getMarket(rec) {
      return fromTop100(await top100(rec.id), {nodeId: String(rec.id), name: rec.name});
    },
    // 平台直报的类目统计（walmart_category_report，2026-12-15 接入）：Top100 窗口，不含商品排名；
    // 与 getMarket 的 Top100 商品数组聚合是两套口径，供深挖里单独展示
    async getCategoryReport(nodeId) {
      return cache(join(root, 'markets', day, 'category-report', `${slug(String(nodeId), 40)}.json`), () =>
        fetchCategoryReport({nodeId: String(nodeId), name: names.get(String(nodeId)) ?? null}),
      );
    },
    // 选品流程的补充数据（2026-12-15）：只把平台直报挂到 platformReport，旧字段不动、不参与判据
    async completeMarket(rec, full) {
      return completeMarketWithReport(this, rec, full);
    },
    // 畅销榜 = Top100：第 1 页回全部 100 行；价格/月销带由流程在本地判（这个接口没有筛选参数）
    async listBestSellers({nodeId, page}) {
      if (page > 1) return {products: [], pageCount: 1};
      const res = fromProductSearch(await top100(nodeId));
      return {products: withNode(res.products, {nodeId}), pageCount: 1};
    },
    // 按类目名搜关键词（20 条/页）：只有搜索量与首页统计
    async listKeywords(nodeId) {
      const name = names.get(String(nodeId));
      if (!name) return [];
      const res = await cache(
        join(root, 'keywords', `${nodeFile(nodeId)}.json`),
        async () => {
          try {
            return await fetchKeywordSearchFromName(name);
          } catch (err) {
            if (isNoData(err)) return {keywords: []};
            throw err;
          }
        },
        {maxAgeDays: 7},
      );
      return normalizeKeywordRows(res?.keywords ?? []);
    },
    async keywordDetail(keyword) {
      let rec;
      try {
        rec = await deep(day, 'keyword', keyword, () => fetchKeywordEvidence(keyword));
      } catch (err) {
        if (isNoData(err)) return null;
        throw err;
      }
      return {
        ...rec,
        keywords: {
          cpc: null,
          purchaseCvr: null,
          monthlySearchVolume: rec.monthlySearchVolume ?? null,
          firstPageAvgPrice: rec.firstPageAvgPrice ?? null,
          firstPageAvgReviews: rec.firstPageAvgReviews ?? null,
          firstPageAvgStar: rec.firstPageAvgStar ?? null,
        },
      };
    },
    // 热词榜：按周搜索量排名。榜上混着影视/品牌/成人词，流程的共识黑名单会剔掉对应的类目，剩下的才当方向词
    async listHotKeywords() {
      const res = await cache(join(root, 'hot', day, 'rank-1-50.json'), () =>
        fetchKeywordList({rankMin: 1, rankMax: 50, page: 1}),
      );
      return (res?.keywords ?? []).map((k) => k.keyword).filter(Boolean);
    },
    // 单品详情的原始回包按天缓存一次：getProduct（商品记录）与 getDetail（单品事实）共用
    async getProduct(id) {
      return (await deep(day, 'detail', String(id), () => fetchProductDetail(id))).products?.[0] ?? null;
    },
    // 单品事实：重量优先从 listing 内容的 "Weight"（带单位）取；detail 的 weight 没单位，不当 kg 用。
    // 内容取不到只是重量缺，不影响履约费/卖家事实——所以这里吃掉非额度类异常，如实记 null。
    async getDetail(id) {
      const base = fromWalmartDetail(await this.getProduct(id));
      if (base.weightKg === null) {
        let content;
        try {
          content = await this.getListingContent(id);
        } catch (err) {
          if (err instanceof BudgetExceeded) throw err;
          content = null;
        }
        const w = weightKgFromContent(content);
        if (w.unitWeightKg !== null) {
          base.weightKg = w.unitWeightKg;
          base.weightSource = 'listing 内容属性（带单位，已换算成 kg）';
          base.weightText = w.rawText;
        }
      }
      return base;
    },
    // Listing 内容（深挖用）：图片数、属性对、变体
    async getListingContent(id) {
      return deep(day, 'content', String(id), () => fetchProductContent(String(id)));
    },
    // 盘同款用：按节点只有 Top100（一次回全部），按词搜每页 20 条
    async searchProducts({nodeId, keyword, page = 1}) {
      if (nodeId) return (await this.listBestSellers({nodeId, page})).products;
      const raw = await cache(join(root, 'search', day, 'kw', `${slug(String(keyword), 40)}-p${page}.json`), () =>
        guardedCall('walmart_product_search_from_name', {name: String(keyword), page}),
      );
      return fromProductSearch(raw).products;
    },
    // 流量词反查（2026-12-02 补）：walmart_product_traffic_terms 给"这个 listing 最近在哪些词下曝光"。
    // 沃尔玛没有 ABA，反向曝光词是判断"词覆盖"的唯一入口。
    async getTrafficTerms(id) {
      const raw = await cache(join(root, 'traffic', day, `${slug(String(id), 24)}.json`), () =>
        fetchProductTrafficTerms(String(id)),
      );
      return raw?.data ?? raw ?? null;
    },
    async getTrend(id) {
      return monthly(
        (await deep(day, 'trend', String(id), () => fetchTrend(id, {trendType: 'SalesVolume'}))).points ?? [],
      );
    },
    async checkPatent(keyword) {
      return checkKeywordPatent(deep, day, keyword);
    },
    // 对手侧只有反向查词：Walmart 没有广告结构、类目排名、卖家画像接口。"没数据"是有效信息，不当故障
    async signals({id}) {
      const out = {ads: null, traffic: null, rank: null, seller: null, error: null};
      try {
        out.traffic = summarizeTraffic(
          (await deep(day, 'traffic', String(id), () => fetchProductTrafficTerms(id))).terms,
        );
      } catch (err) {
        if (!isNoData(err)) throw err;
        out.traffic = {count: 0, top: []};
      }
      return out;
    },
    // 日销序列（2026-12-01）：`walmart_product_variation_sales_by_product_id` 早就封装了，
    // 但选品流程从没调用过——所以 Walmart 一直没有趋势闸（每个品都"判不了"）。
    // 实测它是**父体日销序列**，不是逐变体拆分（子体可能回 "No data available."）。
    // 这里转成流程要的 {monthly:[{date, sales}]}；字段名按可能的归一结果逐个兜，拿不到就不编。
    async getSalesHistory(id) {
      return deep(day, 'sales-history', String(id), async () => {
        const res = await fetchVariationSales(String(id));
        const dailyPoints = (res?.points ?? [])
          .map((p) => ({date: p?.date, sales: Number(p?.sales ?? p?.value ?? p?.count), kind: 'daily'}))
          .filter((p) => p.date && Number.isFinite(p.sales));
        // kind='daily'：Walmart 回的是**父体日销序列**（实测 2026-12-01：21 个点、{date, value}），
        // 不是亚马逊那种"每天记一条月销"。标错单位会让"近 14 天跌了 X%"读成月销在跌。
        return {
          monthly: dailyPoints,
          kind: 'daily',
          noData: res?.noData ?? dailyPoints.length === 0,
          limitation: res?.limitation ?? null,
        };
      });
    },
    // 搜索结果页（2026-12-01）：`walmart_keyword_search_results` 同样早就封装了，从没被调用过。
    async getSerpSlots(keyword) {
      return deep(day, 'serp', slug(String(keyword), 40), () => fetchKeywordSearchResults(String(keyword), {page: 1}));
    },
    async quoteSupply(opts) {
      return joinSupply({platform: 'walmart', site, ...opts, duty: opts.duty ?? (hts ? {hts, origin} : null)});
    },
    async credits() {
      return fetchCreditLeft();
    },
  };
}
