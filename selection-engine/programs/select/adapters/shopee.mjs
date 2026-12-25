// adapters/shopee.mjs — Shopee 选品适配器：把流程要的每个方法接到具体的 Sorftime 工具上。
//
// 只对 Shopee 成立的事实（夹具 + demo_raw.jsonl 实调，2026-11-24/27）：
//   找类目   shopee_category_search_from_name 只给 {node_id, category_name}（节点 id 是纯数字字符串）；
//   类目大盘 Shopee 没有类目快照工具：类目级指标只在 shopee_category_trend 里，一次只回一个维度，
//            本适配器取三个月销量/均价/Top3 商品销量占比各取最新点 = 3 次调用；没有退货率、中国卖家占比；
//   畅销榜   shopee_product_search 按节点分页（20 条/页，接口按月销降序，回包 data={page, page_count, products[]}；
//            2026-11-27 实调：水壶类目 25 页，首页月销 1448→272 单调下降）；
//   单品     shopee_product_request（data 是单个商品对象）：没有重量/尺寸/履约费字段，有店铺类型（本土店/跨境店）；
//   走势     shopee_product_trend：sale_count_trend 是近 30 天滚动销量的日点，月销量取累计销量的月末差（见 shopee/trend.mjs）；
//   类目月销 shopee_category_trend 的 MonthlySalesVolume 也是"近 30 天滚动销量"（doc 原文），不是自然月；
//   上架日   sale_time = 上架日期；
//   没有    CPC/点击/搜索转化（算不了广告费）、机会榜。
// 站点必传合法枚举（VN/ID/SG/TH/MY/TW/PH/BR），不传或传 US 服务端直接报错。

import {SHOPEE_CURRENCY, fromCategoryTrend} from '../../../platforms/shopee/market.mjs';
import {join} from 'node:path';
import {
  adapterCaps,
  adapterHeader,
  completeMarketWithReport,
  isNoData,
  mainImageOf,
  makeCache,
  simpleProductDetailMethods,
  withNode,
} from './common.mjs';
import {BudgetExceeded, guardedCall} from '../../../platforms/core/budget.mjs';
import {slug} from '../../../platforms/core/response-cache.mjs';
import {
  fetchCategoryReport,
  fetchProductRequest,
  fetchProductContent,
  fetchSeeds,
  fetchKeywordSearch,
  fetchShopRequest,
  fetchTrendingKeywords,
} from '../../../platforms/shopee/index.mjs';
import {monthlySalesFromTrend, parseShopeeSeries} from '../../../platforms/shopee/trend.mjs';
import {fromProductSearch} from '../../../platforms/shopee/product.mjs';
import {joinSupply} from '../../../economics/supply-join.mjs';
import {fetchCreditLeft} from '../../../platforms/core/usage.mjs';

export const BOARD_NOTE =
  'Shopee 没有机会榜：取品只有一路——类目商品榜（shopee_product_search 按节点分页）。名次只是榜单顺序，不含"门槛低"的意思；门槛全靠品级判据筛。';
export const RANK_NOTE =
  'Shopee 没有类目快照工具：类目级指标来自 shopee_category_trend 逐维度取最新点（本轮取月销量、均价、Top3 商品销量占比三个维度）；' +
  '其中"月销量"是近 30 天滚动销量（Shopee 口径），不是自然月，跟亚马逊的类目月销不是一个口径，只在本平台内比。没有退货率、没有中国卖家占比，这两条如实记"没采到"。';
/** 畅销榜每页条数（实测） */
export const PAGE_SIZE = 20;
/** 类目大盘取哪几个维度：每个维度一次真实调用，要加维度就在这里加 */
export const MARKET_METRICS = Object.freeze(['MonthlySalesVolume', 'AveragePrice', 'Top3ProductSalesVolumeRatio']);
/**
 * 复数 → 单数（只用于 Shopee 类目名搜索的重试，不做语义处理）。
 * 2026-12-01 实测：Shopee 的 category_search_from_name 对词形敏感——"water bottle" 命中，
 * "water bottles" 回"没有相关数据"。所以复数先按规则退化一次再搜。
 */
export function singularize(word) {
  const w = String(word ?? '').trim();
  if (!w) return w;
  if (/ies$/i.test(w)) return w.replace(/ies$/i, 'y');
  if (/(ches|shes|sses|xes|zes)$/i.test(w)) return w.replace(/es$/i, '');
  if (/[^s]s$/i.test(w)) return w.replace(/s$/i, '');
  return w;
}
/**
 * 按标题词块过滤（2026-12-01）：Shopee 跨语言站点的"按名搜"相关度很松——
 * 越南站搜 "shower caddy" 会混进浇水壶。规则：标题里至少命中一个 ≥3 字母的查询词块。
 * **一条都不命中就退回原结果**：宁可让人工多看一眼，也不许静默把整页清空。
 * @returns {{products: any[], dropped: number, reason: string|null}}
 */
export function filterByRelevance(products, keyword, {minTokenLength = 3} = {}) {
  const list = Array.isArray(products) ? products : [];
  const tokens = String(keyword ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= minTokenLength);
  if (!tokens.length) return {products: list, dropped: 0, reason: '关键词没有可用词块，未过滤'};
  const kept = list.filter((p) => {
    const title = String(p?.title ?? '').toLowerCase();
    return tokens.some((t) => title.includes(t));
  });
  if (!kept.length)
    return {products: list, dropped: 0, reason: '标题一条都没命中，退回原结果（平台相关度松，人工看一眼）'};
  return {products: kept, dropped: list.length - kept.length, reason: null};
}
/** 翻页信息：回包 data 里除了 products 之外可能带总页数；字段名各接口不一，认不出就回 null（流程按"不满一页"收尾） */
export function pageCountOf(raw) {
  const d = raw?.data;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  for (const k of ['total_page', 'totalPage', 'page_count', 'pageCount', 'pages']) {
    const n = Number(d[k]);
    if (d[k] !== undefined && d[k] !== null && d[k] !== '' && Number.isInteger(n) && n > 0) return n;
  }
  return null;
}

/**
 * @param {object} o
 * @param {string} [o.site='SG']  VN/ID/SG/TH/MY/TW/PH/BR（没有 US）
 * @param {string} o.cacheRoot
 * @param {string} o.day
 * @param {string|null} [o.hts] [o.origin]  关税：给了税号才按官方分层算
 */
export function createAdapter({site = 'SG', cacheRoot, day, hts = null, origin = 'CN'} = {}) {
  if (!SHOPEE_CURRENCY[site])
    throw new Error(`Shopee site 必须是 ${Object.keys(SHOPEE_CURRENCY).join('/')}，收到 ${site}`);
  if (!cacheRoot || !day) throw new Error('Shopee 选品适配器需要 cacheRoot 与 day');
  const root = join(cacheRoot, 'shopee', site);
  const {cache, deep} = makeCache(root);
  const currency = SHOPEE_CURRENCY[site];

  return {
    ...adapterHeader({
      platform: 'shopee',
      site,
      currency,
      cacheRoot,
      day,
      pageSize: PAGE_SIZE,
      boardNote: BOARD_NOTE,
      rankNote: RANK_NOTE,
      caps: adapterCaps({keywords: true, categoryTrend: true, shopProfile: true}),
    }),
    async findMarkets({word}) {
      // 2026-12-01 顺序改了：**类目树优先**。
      // 理由：Shopee 的类目名搜索词面太窄（phone cases / storage boxes 都搜不到），
      // 而类目树一次调用就拿到全部二级类目、还能跨轮复用——先查树，命中就不花搜索调用。
      const tokens = String(word ?? '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 3);
      if (tokens.length) {
        try {
          const tops = await this.topCategories();
          const fromTree = [];
          for (const top of tops) {
            for (const child of top.children ?? []) {
              const name = String(child.name ?? '').toLowerCase();
              if (tokens.some((t) => name.includes(t)))
                fromTree.push({id: child.id, name: child.name, direction: word});
            }
          }
          if (fromTree.length) return fromTree;
        } catch (err) {
          if (err instanceof BudgetExceeded) throw err;
          // 树拿不到就退回名字搜索，不阻塞
        }
      }
      const trySearch = async (w) =>
        cache(
          join(root, 'directions', `${slug(w, 40)}.json`),
          async () => {
            try {
              return await fetchSeeds({name: w, site});
            } catch (err) {
              if (isNoData(err)) return [];
              throw err;
            }
          },
          {maxAgeDays: 30},
        );
      let seeds = await trySearch(String(word));
      // Shopee 的类目名搜索挑词形：2026-12-01 实测 "water bottle" 命中、"water bottles" 不命中，
      // "phone cases""storage boxes" 同样不命中。复数先按规则去复数再搜一次；还不行就当没命中，不编类目。
      if (!seeds?.length) {
        const singular = singularize(word);
        if (singular && singular !== String(word)) seeds = await trySearch(singular);
      }
      return (seeds ?? []).map((s) => ({id: s.nodeId, name: s.name, direction: word}));
    },
    // 每个维度单独缓存：中途额度用完，已取到的维度不白花
    async getMarket(rec) {
      const entries = [];
      for (const index of MARKET_METRICS) {
        entries.push({
          index,
          raw: await cache(join(root, 'markets', day, String(rec.id), `${index}.json`), () =>
            guardedCall('shopee_category_trend', {node_id: String(rec.id), site, trend_index: index}),
          ),
        });
      }
      const market = fromCategoryTrend({nodeId: String(rec.id), name: rec.name, site, entries});
      // Top3 占比按原始值直通：Shopee 的占比字段是百分数点（keyword_relation_results 的 saleshare 文档原文
      // "22.94 = 22.94%"），pct() 会把 <1 的值放大 100 倍
      const series = market.trendSeries?.[MARKET_METRICS[2]] ?? [];
      const latest = [...series].reverse().find((p) => p?.value !== null && p?.value !== undefined) ?? null;
      market.competition.top3ProductShare = latest ? latest.value : null;
      return market;
    },
    // 平台直报的类目统计（shopee_category_report，2026-12-15 接入）：Top500 窗口，不含商品排名；
    // 与 getMarket 的逐维度趋势是两套口径，供深挖里单独展示
    async getCategoryReport(nodeId) {
      return cache(join(root, 'markets', day, 'category-report', `${slug(String(nodeId), 40)}.json`), () =>
        fetchCategoryReport({nodeId: String(nodeId), site}),
      );
    },
    // 选品流程的补充数据（2026-12-15）：只把平台直报挂到 platformReport，旧字段不动、不参与判据
    async completeMarket(rec, full) {
      return completeMarketWithReport(this, rec, full);
    },
    // 类目月销走势（2026-12-01 补）：实测回包是周点（每 7 天一个），每月取最后一点代表该月。
    // 口径：MonthlySalesVolume 是「近 30 天滚动销量」，不是自然月；只在本平台内比，不跟亚马逊混。
    // 点不够时 categoryTrend() 自己判「判断不了」，这里不补数不猜。
    async getCategoryTrend(nodeId) {
      return cache(
        join(root, 'category-trend', day, `${slug(String(nodeId), 24)}.json`),
        async () => {
          const raw = await guardedCall('shopee_category_trend', {
            node_id: String(nodeId),
            site,
            trend_index: 'MonthlySalesVolume',
          });
          const points = parseShopeeSeries(raw);
          const byMonth = new Map();
          for (const p of points) {
            const period = String(p.date ?? '').slice(0, 7);
            if (/^\d{4}-\d{2}$/.test(period) && Number.isFinite(p.value)) byMonth.set(period, p.value);
          }
          return {
            points: [...byMonth.entries()].map(([period, value]) => ({period, value})),
            basis: 'weekly-last-of-month',
          };
        },
        {maxAgeDays: 7},
      );
    },
    // 主词来源（2026-12-01 补）：Shopee 只有「词 → 搜索量/CPC/商品数」，没有「节点 → 词」。
    // 所以拿类目名当种子词搜相关词；没名字就返回空，流程按「没采到」走，不编词。
    async listKeywords(nodeId, name) {
      if (!name) return [];
      const rows = await cache(
        join(root, 'keywords', day, `${slug(String(nodeId), 24)}.json`),
        async () => {
          try {
            const res = await fetchKeywordSearch(String(name), {site, page: 1});
            return res.keywords;
          } catch (err) {
            if (isNoData(err)) return [];
            throw err;
          }
        },
        {maxAgeDays: 7},
      );
      return rows ?? [];
    },
    // 类目树（2026-12-01）：Shopee 的 category_search_from_name 词面太窄（water bottle 能命中、
    // phone cases / storage boxes 都不命中），所以垂类展开改走类目树——
    // 一次调用拿全一级+二级，直接把二级类目当候选市场，不再逐词去猜。
    async topCategories() {
      const raw = await cache(join(root, 'tree', 'top.json'), () => guardedCall('shopee_category_tree', {site}), {
        maxAgeDays: 60,
      });
      const rows = Array.isArray(raw?.data) ? raw.data : [];
      return rows
        .map((r) => ({
          id: String(r.node_id ?? ''),
          name: r.category_name ?? null,
          children: (r.children ?? []).map((c) => ({id: String(c.node_id ?? ''), name: c.category_name ?? null})),
        }))
        .filter((x) => x.id && x.name && x.children.length);
    },
    async categoryChildren(nodeId) {
      const raw = await cache(
        join(root, 'tree', `${slug(String(nodeId), 24)}.json`),
        () => guardedCall('shopee_category_tree', {site, node_id: String(nodeId)}),
        {maxAgeDays: 30},
      );
      const rows = Array.isArray(raw?.data) ? raw.data : [];
      return rows
        .map((r) => ({id: String(r.node_id ?? ''), name: r.category_name ?? null}))
        .filter((x) => x.id && x.name);
    },
    // 方向词来源（2026-12-01）：方向词必须用平台自己的热词榜。
    // 实测拿亚马逊那套方向词（pet travel accessories / wall shelves…）去 Shopee 搜类目，6 个全不命中，
    // 8 次调用白跑。所以这里改用 shopee_keyword_search 不传 keyword 的热搜榜（按月搜索量降序）。
    // 关键词明细（2026-12-02 补）：shopee_keyword_search 给 search_volume / cpc / product_count / season，
    // 没有点击与转化率，所以只能回答"量多大、贵不贵"，算不出 ACOS。
    // 2026-12-09 接进深挖：深挖流程认的名字是 keywordDetail（和亚马逊 / 沃尔玛一样），以前这里叫 getKeywordDetail、名字对不上，
    // 深挖里 Shopee 的主词一直取不到。回包的形状也统一成 keywords.{cpc, purchaseCvr, monthlySearchVolume}：不给的写 null，不补 0。
    async keywordDetail(keyword) {
      if (!keyword) return null;
      const rows = await cache(join(root, 'kwdetail', day, `${slug(String(keyword), 40)}.json`), async () => {
        const res = await fetchKeywordSearch(String(keyword), {site, page: 1});
        return Array.isArray(res?.keywords) ? res.keywords : [];
      });
      const list = Array.isArray(rows) ? rows : [];
      const hit =
        list.find((k) => String(k.keyword ?? '').toLowerCase() === String(keyword).toLowerCase()) ?? list[0] ?? null;
      if (!hit) return null;
      const num = (v) => {
        if (typeof v === 'number') return Number.isFinite(v) ? v : null;
        return v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null;
      };
      const volume = num(hit.searchVolume);
      // 点击价回 0 不是"免费"：这个接口不给的时候就回 0，读成 null（没采到），别拿 0 去算广告费
      const cpcRaw = num(hit.cpc);
      const cpc = cpcRaw !== null && cpcRaw > 0 ? cpcRaw : null;
      const products = num(hit.productCount);
      return {
        keyword: hit.keyword ?? String(keyword),
        searchVolume: volume,
        cpc,
        productCount: products,
        season: hit.season ?? null,
        keywords: {
          cpc,
          purchaseCvr: null,
          monthlySearchVolume: volume,
          firstPageAvgPrice: null,
          firstPageAvgReviews: null,
          firstPageAvgStar: null,
        },
        note: 'Shopee 的主词只给搜索量 / 点击价 / 商品数，不给点击与转化率：每单广告费和 ACOS 算不出',
      };
    },
    // 老名字留着，指向同一个实现（防旧的调用方）
    async getKeywordDetail(keyword) {
      return this.keywordDetail(keyword);
    },
    async listHotKeywords() {
      const res = await cache(join(root, 'hot', day, 'rank-1-20.json'), () => fetchTrendingKeywords({site, page: 1}));
      return (res?.keywords ?? []).map((k) => k.keyword).filter(Boolean);
    },
    // 类目榜：先用平台直供的 shopee_category_request（Best Seller Top500，一页 20 条按月销降序）；
    // 无数据/报错再落回 shopee_product_search（多维筛选版，口径相同）
    async listBestSellers({nodeId, page}) {
      let raw = null;
      try {
        raw = await cache(join(root, 'boards', day, String(nodeId), `cat-p${page}.json`), () =>
          guardedCall('shopee_category_request', {site, page, node_id: String(nodeId)}),
        );
      } catch (err) {
        if (err instanceof BudgetExceeded) throw err;
      }
      if (raw !== null) {
        try {
          const res = fromProductSearch(raw, {site});
          if (res.products.length) return {products: withNode(res.products, {nodeId}), pageCount: pageCountOf(raw)};
        } catch (err) {
          if (err instanceof BudgetExceeded) throw err;
        }
      }
      const fallback = await cache(join(root, 'boards', day, String(nodeId), `sales-p${page}.json`), () =>
        guardedCall('shopee_product_search', {site, page, node_id: String(nodeId)}),
      );
      let res;
      try {
        res = fromProductSearch(fallback, {site});
      } catch (err) {
        if (isNoData(err)) return {products: [], pageCount: null};
        throw err;
      }
      return {products: withNode(res.products, {nodeId}), pageCount: pageCountOf(fallback)};
    },
    // 单品详情的原始回包按天缓存一次：getProduct（商品记录）与 getDetail（单品事实）共用
    ...simpleProductDetailMethods(deep, day, site, fetchProductRequest, isNoData, (p) => ({
      // Shopee 独有：本土店 / 跨境店
      shopLocType: p.raw?.shop_loc_type ? String(p.raw.shop_loc_type) : null,
      imageUrl: mainImageOf(p),
    })),
    // Listing 内容（深挖用）：图片数、优惠券、发货地
    async getListingContent(id) {
      return deep(day, 'content', String(id), () => fetchProductContent(id, {site}));
    },
    // 店铺画像（2026-12-01 补）：shopee_shop_request 按店铺 ID 回店铺详情 + Top500 商品快照。
    // 只有店铺名、没有 ID 的情况也照传——接口自己处理；真出错就让异常抛出去，由上游 try/catch 兜，
    // 这里不吞异常，免得报告把"取数失败"写成"这家店没数据"。
    async getShopProfile(shopNameOrId) {
      if (!shopNameOrId) return null;
      return deep(day, 'shop', slug(String(shopNameOrId), 40), () => fetchShopRequest(String(shopNameOrId)));
    },
    // 盘同款用：有节点翻类目商品榜，没节点按词搜（每页 20 条）
    async searchProducts({nodeId, keyword, page = 1}) {
      if (nodeId) return (await this.listBestSellers({nodeId, page})).products;
      const raw = await cache(join(root, 'search', day, 'kw', `${slug(String(keyword), 40)}-p${page}.json`), () =>
        guardedCall('shopee_product_search_from_name', {name: String(keyword), site, page}),
      );
      const all = fromProductSearch(raw, {site}).products;
      // 2026-12-01：Shopee 按名搜在跨语言站点相关度很松（越南站 "shower caddy" 会混进浇水壶），
      // 所以过一道标题词相关度；一条都不命中就退回原结果，不许静默清空。
      return filterByRelevance(all, keyword).products;
    },
    // 月销量 = 累计销量在月末的差（sale_count_trend 是近 30 天滚动值，不能按月求和；见 shopee/trend.mjs）
    async getTrend(id) {
      const raw = await deep(day, 'trend', String(id), () =>
        guardedCall('shopee_product_trend', {product_id: String(id), site}),
      );
      return monthlySalesFromTrend(raw).points;
    },
    async quoteSupply(opts) {
      return joinSupply({platform: 'shopee', site, ...opts, duty: opts.duty ?? (hts ? {hts, origin} : null)});
    },
    async credits() {
      return fetchCreditLeft();
    },
  };
}
