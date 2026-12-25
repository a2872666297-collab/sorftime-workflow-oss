// adapters/temu.mjs — Temu 选品适配器：把流程要的每个方法接到具体的 Sorftime 工具上。
//
// 只对 Temu 成立的事实（夹具 + demo_raw.jsonl 实调，2026-11-24/27）：
//   找类目   temu_category_search_from_name 只给 {node_id, category_name}（节点 id 是纯数字字符串）；
//            实测**大小写敏感**（"kitchen" 无结果、"Kitchen" 有）→ 原词没命中时再按首字母大写试一次；
//   类目大盘 temu_category_search 传 node_id 圈定该类目：Top-100 商品窗口口径，只给 Top10 集中度、没有 Top3，
//            新品口径是 30 天（不是 3 个月）；
//   畅销榜   temu_category_request = "Best Seller product list under the category"，20 条/页，
//            实测首页月销 52883→8706 单调下降；
//   单品     temu_product_request：有 managed_type（全托管/半托管），没有重量/尺寸/履约费字段；
//   走势     temu_product_trend 月度六指标（2026-11-27 实调；值可为 null）；
//   上架日   sale_time = 上架日期；
//   没有    CPC/点击/搜索转化（算不了广告费）、退货率、中国卖家占比、机会榜。
import {join} from 'node:path';
import {guardedCall} from '../../../platforms/core/budget.mjs';
import {slug} from '../../../platforms/core/response-cache.mjs';
import {fetchCreditLeft} from '../../../platforms/core/usage.mjs';
import {TEMU_CURRENCY} from '../../../platforms/temu/market.mjs';
import {fromProductSearch} from '../../../platforms/temu/product.mjs';
import {temuProductMonthlySales} from '../../../knowledge/data-caliber.mjs';
import {temuMonthlySales} from '../../../platforms/temu/trend.mjs';
import {
  fetchCategoryReport,
  fetchCategoryRequest,
  fetchMarket,
  fetchProductRequest,
  fetchSeeds,
  fetchShopRequest,
} from '../../../platforms/temu/index.mjs';
import {joinSupply} from '../../../economics/supply-join.mjs';
import {
  adapterCaps,
  adapterHeader,
  caseKey,
  checkKeywordPatent,
  completeMarketWithReport,
  isNoData,
  mainImageOf,
  makeCache,
  simpleProductDetailMethods,
  withNode,
} from './common.mjs';

export const BOARD_NOTE =
  'Temu 没有机会榜：取品只有一路——类目畅销榜（temu_category_request，"Best Seller product list under the category"，实测首页月销 52883→8706 单调下降）。' +
  '名次只是销量顺序，不含"门槛低"的意思；门槛全靠品级判据筛。';
export const RANK_NOTE =
  '类目统计（temu_category_search）是 Top-100 商品的窗口口径；集中度只有 Top10、没有 Top3，"Top3 品牌/产品份额"两条判不了；新品口径是 30 天，不是 3 个月。';
/** 畅销榜每页条数（实测） */
export const PAGE_SIZE = 20;

/** 类目名搜索大小写敏感：原词没命中时，按"每个词首字母大写"再试一次（"kitchen organizer" → "Kitchen Organizer"） */
export const titleCase = (word) =>
  String(word ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');

/**
 * @param {object} o
 * @param {string} [o.site='US']  US/EU
 * @param {string} o.cacheRoot
 * @param {string} o.day
 * @param {string|null} [o.hts] [o.origin]  关税：给了税号才按官方分层算
 */
/**
 * 托管模式过滤（2026-12-01）：全托管是买手核价、平台定售价；半托管是卖家自主定价。
 * 两套账混在一起算毛利必然错。mode: all / full / semi。
 * 行上拿不到 managedType 的一律保留（宁可多带一个，不许悄悄丢品）。
 */
export function filterByManaged(products, managed = 'all') {
  const m = String(managed ?? 'all').toLowerCase();
  const list = Array.isArray(products) ? products : [];
  if (m === 'all') return list;
  return list.filter((p) => {
    const type = String(p?.signals?.managedType ?? p?.managedType ?? '');
    if (!type) return true;
    if (m === 'full') return type.includes('全托管');
    if (m === 'semi') return type.includes('半托管');
    return true;
  });
}

export function createAdapter({site = 'US', cacheRoot, day, hts = null, origin = 'CN', managed = 'all'} = {}) {
  if (!TEMU_CURRENCY[site]) throw new Error(`Temu site 必须是 ${Object.keys(TEMU_CURRENCY).join('/')}，收到 ${site}`);
  if (!cacheRoot || !day) throw new Error('Temu 选品适配器需要 cacheRoot 与 day');
  const root = join(cacheRoot, 'temu', site);
  const {cache, deep} = makeCache(root);
  const currency = TEMU_CURRENCY[site];
  const managedKeep = (p) => filterByManaged([p], managed).length > 0;
  const seedsFor = (name) =>
    cache(
      join(root, 'directions', `${caseKey(name)}.json`),
      async () => {
        try {
          return await fetchSeeds({name, site});
        } catch (err) {
          if (isNoData(err)) return [];
          throw err;
        }
      },
      {maxAgeDays: 30},
    );

  return {
    ...adapterHeader({
      platform: 'temu',
      site,
      currency,
      cacheRoot,
      day,
      pageSize: PAGE_SIZE,
      boardNote: BOARD_NOTE,
      rankNote: RANK_NOTE,
      caps: adapterCaps({detailSalesMonthly: true, patent: site === 'US', shopProfile: true}),
    }),
    async findMarkets({word}) {
      // 两种写法各自缓存 30 天：没命中的写法也缓存，下一轮不再为它花调用
      let seeds = await seedsFor(word);
      if (!seeds.length && titleCase(word) !== word) seeds = await seedsFor(titleCase(word));
      return seeds.map((s) => ({id: s.nodeId, name: s.name, direction: word}));
    },
    async getMarket(rec) {
      return cache(join(root, 'markets', day, `${slug(String(rec.id), 24)}.json`), () =>
        fetchMarket({nodeId: String(rec.id), site, name: rec.name}),
      );
    },
    // 平台直报的类目统计（temu_category_report，2026-12-15 接入）：Top320 窗口，不含商品排名；
    // 与 getMarket 的 temu_category_search（Top100 窗口）口径不同，供深挖里单独展示
    async getCategoryReport(nodeId) {
      return cache(join(root, 'markets', day, 'category-report', `${slug(String(nodeId), 24)}.json`), () =>
        fetchCategoryReport({nodeId: String(nodeId), site}),
      );
    },
    // 选品流程的补充数据（2026-12-15）：只把平台直报挂到 platformReport，旧字段不动、不参与判据
    async completeMarket(rec, full) {
      return completeMarketWithReport(this, rec, full);
    },
    async listBestSellers({nodeId, page}) {
      let res;
      try {
        res = await cache(join(root, 'boards', day, String(nodeId), `sales-p${page}.json`), () =>
          fetchCategoryRequest({nodeId, site, page}),
        );
      } catch (err) {
        if (isNoData(err)) return null;
        throw err;
      }
      // boards/ 缓存里存的是**映射后**的记录（2026-12-08 加哨兵之前落的盘，月销哨兵被存成了真 0）。
      // 缓存按天分桶，当天重跑会命中 → 读出来把月销再过一遍哨兵归一，别让当天的旧缓存把"没采到"读回真 0
      const products = withNode(res.products, {nodeId})
        .map((p) => ({...p, salesMonthly: temuProductMonthlySales(p.salesMonthly, p.salesCumulative)}))
        .filter(managedKeep);
      return {products, pageCount: null};
    },
    // 单品详情的原始回包按天缓存一次：getProduct（商品记录）与 getDetail（单品事实）共用
    ...simpleProductDetailMethods(deep, day, site, fetchProductRequest, isNoData, (p) => ({
      // 月销（2026-12-08）：详情里这个字段另有数，0 哨兵照旧归一成 null
      salesMonthly: temuProductMonthlySales(p.salesMonthly, p.salesCumulative),
      // Temu 独有：全托管 / 半托管
      managedType: p.signals?.managedType ?? null,
      imageUrl: mainImageOf(p),
    })),
    // 盘同款用：有节点翻类目畅销榜，没节点按词搜（每页 20 条）
    async searchProducts({nodeId, keyword, page = 1}) {
      if (nodeId) return (await this.listBestSellers({nodeId, page})).products;
      const raw = await cache(join(root, 'search', day, 'kw', `${slug(String(keyword), 40)}-p${page}.json`), () =>
        guardedCall('temu_product_search_from_name', {name: String(keyword), site, page}),
      );
      return fromProductSearch(raw, {site}).products.filter(managedKeep);
    },
    async getTrend(id) {
      const raw = await deep(day, 'trend', String(id), () =>
        guardedCall('temu_product_trend', {product_id: String(id), site}),
      );
      return temuMonthlySales(raw);
    },
    async checkPatent(keyword) {
      return checkKeywordPatent(deep, day, keyword);
    },
    async quoteSupply(opts) {
      return joinSupply({platform: 'temu', site, ...opts, duty: opts.duty ?? (hts ? {hts, origin} : null)});
    },
    // 店铺画像（2026-12-01）：Temu 没有对手信号（没有广告结构/流量词），
    // 但店铺侧信息很关键——`managed_type` 直接告诉你竞争者是全托管还是半托管，
    // 两者的定价权与成本结构完全不同。接口实测可直接传店铺展示名（商品行的 store_name）。
    async getShopProfile(name) {
      if (!name) return null;
      return deep(day, 'shop', slug(String(name), 40), () => fetchShopRequest(String(name)));
    },
    async credits() {
      return fetchCreditLeft();
    },
  };
}
