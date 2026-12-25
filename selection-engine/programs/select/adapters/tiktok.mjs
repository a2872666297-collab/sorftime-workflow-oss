// adapters/tiktok.mjs — TikTok Shop 选品适配器：把流程要的每个方法接到具体的 Sorftime 工具上。
//
// 只对 TikTok 成立的事实（夹具 + demo_raw.jsonl 实调，2026-11-24/25）：
//   找类目   tiktok_category_search_from_name 只给 {node_id, category_name}（28 次实调），只能当种子；
//   类目大盘 tiktok_category_search 是 Top-300 商品窗口口径，集中度只有 Top10、没有 Top3（25 次实调）；
//   畅销榜   tiktok_product_search 按节点分页、20 条/页、默认按月销降序（63 次实调，首页 45699→2001 单调下降）；
//   单品     tiktok_product_request（1 次实调 + 历史夹具）：没有重量/尺寸/履约费字段；
//   走势     tiktok_product_trend type=2 月更（466 次实调），sale_count_trend 是 "yyyy-MM"/值 交错数组，值可为 null；
//   上架日   exposure_time = 首次曝光日期（不是上架审核日），当上架日用并在报告里注明；
//   店铺     tiktok_shop_search_from_name 按店铺名反查（候选行只有 store_name，没有 shop_id）；
//            回包字段映射未经成功回包验证 → 只搬认得的字段，raw 原样留着，报告写"字段未核"；
//   品牌     tiktok_brand_search_from_name 同样是 rawResult，候选行里没有 brand_name，本轮不接；
//   没有    CPC/点击/搜索转化（算不了广告费）、退货率、中国卖家占比、机会榜。
import {join} from 'node:path';
import {guardedCall} from '../../../platforms/core/budget.mjs';
import {slug} from '../../../platforms/core/response-cache.mjs';
import {fetchCreditLeft} from '../../../platforms/core/usage.mjs';
import {TIKTOK_CURRENCY, assertSite} from '../../../platforms/tiktok/market.mjs';
import {
  categoryTrend,
  fetchCategoryReport,
  fetchMarket,
  fetchSeeds,
  productRequest,
  productSearch,
  productTrend,
  authorSearchFromName,
  videoSearchFromName,
  shopSearchFromName,
} from '../../../platforms/tiktok/index.mjs';
import {summarizeVideos} from '../../../platforms/tiktok/content.mjs';
import {fromProductSearch} from '../../../platforms/tiktok/product.mjs';
import {joinSupply} from '../../../economics/supply-join.mjs';
import {adapterCaps, adapterHeader, checkKeywordPatent, completeMarketWithReport} from './common.mjs';
import {isNoData, mainImageOf, makeCache, monthly, withNode} from './common.mjs';

export const BOARD_NOTE =
  'TikTok Shop 没有机会榜：取品只有一路——类目畅销榜（tiktok_product_search 按节点分页，接口默认按月销降序，实测首页 45699→2001 单调下降）。' +
  '名次只是销量顺序，不含"门槛低"的意思；门槛全靠品级判据筛。';
export const RANK_NOTE =
  '类目统计（tiktok_category_search）是 Top-300 商品的窗口口径，不是整类目；集中度只有 Top10、没有 Top3，所以"Top3 品牌/产品份额"两条判不了，如实记"没采到"。';
/** 畅销榜每页条数（实测） */
export const PAGE_SIZE = 20;

/**
 * 店铺搜索回包里取第一个店铺。回包形状未验证（平台层 rawResult 只保证 {data,count,error,provenance}），
 * 所以 data 是数组、或 data 里再套 shops/list/items/sellers 都认；认不出来就当没采到，不猜。
 */
const firstShopOf = (res) => {
  const d = res?.data ?? res;
  if (Array.isArray(d)) return d[0] ?? null;
  for (const k of ['shops', 'list', 'items', 'sellers']) if (Array.isArray(d?.[k])) return d[k][0] ?? null;
  return null;
};

/** 百分比/计数：0 是有效值（店铺 0 粉是"采到了 0"），空串与非数才归 null */
const numOf = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * @param {object} o
 * @param {string} [o.site='US']  US/GB/JP/MY/PH/TH/VN/ID（没有 SG）
 * @param {string} o.cacheRoot
 * @param {string} o.day
 * @param {string|null} [o.hts] [o.origin]  关税：给了税号才按官方分层算
 */
export function createAdapter({site = 'US', cacheRoot, day, hts = null, origin = 'CN'} = {}) {
  assertSite(site);
  if (!cacheRoot || !day) throw new Error('TikTok 选品适配器需要 cacheRoot 与 day');
  const root = join(cacheRoot, 'tiktok', site);
  const {cache, deep} = makeCache(root);
  const currency = TIKTOK_CURRENCY[site];

  return {
    ...adapterHeader({
      platform: 'tiktok',
      site,
      currency,
      cacheRoot,
      day,
      pageSize: PAGE_SIZE,
      boardNote: BOARD_NOTE,
      rankNote: RANK_NOTE,
      caps: adapterCaps({patent: site === 'US', signals: true, categoryTrend: true, shopProfile: true}),
    }),
    async findMarkets({word}) {
      const seeds = await cache(
        join(root, 'directions', `${slug(word, 40)}.json`),
        async () => {
          try {
            return await fetchSeeds(word, {site});
          } catch (err) {
            if (isNoData(err)) return [];
            throw err;
          }
        },
        {maxAgeDays: 30},
      );
      return (seeds ?? []).map((s) => ({id: s.nodeId, name: s.name, direction: word}));
    },
    async getMarket(rec) {
      return cache(join(root, 'markets', day, `${slug(String(rec.id), 24)}.json`), () =>
        fetchMarket(rec.id, {site, name: rec.name}),
      );
    },
    // 平台直报的类目统计（tiktok_category_report，2026-12-15 接入）：Top300 窗口，不含商品排名；
    // 与 getMarket 的 tiktok_category_search 口径不同，供深挖里单独展示
    async getCategoryReport(nodeId) {
      return cache(join(root, 'markets', day, 'category-report', `${slug(String(nodeId), 24)}.json`), () =>
        fetchCategoryReport(String(nodeId), {site}),
      );
    },
    // 选品流程的补充数据（2026-12-15）：只把平台直报挂到 platformReport，旧字段不动、不参与判据
    async completeMarket(rec, full) {
      return completeMarketWithReport(this, rec, full);
    },
    // 内容侧信号（2026-12-01）：TikTok 的入口是「谁在带 + 内容热度」，不是关键词排名。
    // 用 query_type=2（按商品）找达人和相关视频；播放集中度用项目内部门槛判样本够不够，
    // 样本不足只当参考，绝不拿三五条视频下结论。没有广告结构、没有自然排名，如实给 null。
    async signals({id}) {
      const key = String(id);
      const empty = {
        platform: 'tiktok',
        ads: null,
        traffic: null,
        rank: null,
        seller: null,
        content: null,
        error: null,
      };
      try {
        const [authors, videos] = await Promise.all([
          deep(day, 'creators', key, () => authorSearchFromName({queryType: 2, name: key, page: 1, site})),
          deep(day, 'videos', key, () => videoSearchFromName({queryType: 2, name: key, page: 1, site})),
        ]);
        const summary = summarizeVideos(videos?.videos ?? []);
        return {
          ...empty,
          content: {
            creators: authors?.count ?? 0,
            topCreators: (authors?.authors ?? [])
              .map((a) => a?.name ?? a?.handle ?? null)
              .filter(Boolean)
              .slice(0, 3),
            videos: summary.videos,
            effectiveVideos: summary.effectiveCount,
            totalViews: summary.totalViews,
            topAuthorViewShare: summary.topAuthorViewShare,
            sampleSufficient: summary.sampleSufficient,
            note: summary.note ?? null,
          },
          error: authors?.error ?? videos?.error ?? null,
        };
      } catch (err) {
        return {...empty, error: String(err?.message ?? err).slice(0, 80)};
      }
    },
    // 店铺画像（2026-12-01 接线）：按店铺名走 tiktok_shop_search_from_name（query_type=1）。
    // 字段映射没有成功回包可验证（平台层 rawResult 标 verified=false），所以只搬"认得的字段"，
    // 认不出的留 null、原始对象挂 raw，报告里必须写"字段未核"，不能拿它当实测店铺数据。
    // TikTok 没有 Temu 的托管模式，managedType 恒 null（模式轴是内容与渠道，不硬塞）。
    async getShopProfile(shopName) {
      if (!shopName) return null;
      return deep(day, 'shop', slug(String(shopName), 40), async () => {
        const res = await shopSearchFromName({name: String(shopName), page: 1, site});
        const first = firstShopOf(res);
        if (!first) return null;
        const raw = first.raw ?? first;
        const pick = (...keys) => {
          for (const k of keys) if (raw?.[k] !== undefined && raw?.[k] !== null) return raw[k];
          return null;
        };
        return {
          id: pick('shop_id', 'seller_id', 'id'),
          name: pick('shop_name', 'store_name', 'seller_name', 'name'),
          // 2026-12-01 实测（tiktok_shop_search_from_name 真调回包）：
          // 星级是 seller_star、在售数是 seller_product_count、月销额是 monthly_sale_amount。
          // 以前先取 shop_star / product_count，前者不存在（恒 null）、后者是"当前类目商品数"（2），
          // 会把官方店 77 个在售商品读成 2 个。
          shopStar: numOf(pick('seller_star', 'shop_star', 'shop_rating', 'star', 'rating', 'score')),
          productCount: numOf(pick('seller_product_count', 'total_product_count', 'product_count', 'item_count')),
          fansCount: numOf(pick('fans_count', 'follower_count', 'followers')),
          shopType: pick('shop_type', 'type'),
          monthlySaleAmount: numOf(pick('monthly_sale_amount')),
          reviewCount: numOf(pick('seller_review_count')),
          // TikTok 没有 Temu 那种托管模式：模式轴是"内容与渠道"，不硬塞 managedType
          managedType: null,
          verified: true,
          raw,
        };
      });
    },
    // 类目月销走势（2026-12-01 补）：34 个维度里取 0 = 月销量。
    // 实测回包是**周点**（2025-10-19、10-26、11-02…每 7 天一个），不是自然月，所以每月取最后一点代表该月。
    // 折出来的月点不足 6 个时，flow 的 categoryTrend() 自己判「判断不了」，这里不补数不猜。
    async getCategoryTrend(nodeId) {
      return cache(
        join(root, 'category-trend', day, `${slug(String(nodeId), 24)}.json`),
        async () => {
          const res = await categoryTrend(nodeId, {trendIndex: 0, site});
          const byMonth = new Map();
          for (const p of res.points ?? []) {
            const period = String(p.date ?? '').slice(0, 7);
            if (/^\d{4}-\d{2}$/.test(period) && Number.isFinite(p.value)) byMonth.set(period, p.value);
          }
          return {
            points: [...byMonth.entries()].map(([period, value]) => ({period, value})),
            basis: 'weekly-last-of-month',
            metric: res.metric ?? null,
          };
        },
        {maxAgeDays: 7},
      );
    },
    // 畅销榜：不带筛选参数，价格/月销带由流程在本地判（服务端筛选参数只调过 2 次，不保证口径一致）
    async listBestSellers({nodeId, page}) {
      const res = await cache(join(root, 'boards', day, String(nodeId), `sales-p${page}.json`), () =>
        productSearch({nodeId, page, site}),
      );
      return {products: withNode(res.products, {nodeId}), pageCount: null};
    },
    // 单品详情的原始回包按天缓存一次：getProduct（商品记录）与 getDetail（单品事实）共用
    async getProduct(id) {
      return (await deep(day, 'detail', String(id), () => productRequest(id, {site}))).products?.[0] ?? null;
    },
    async getDetail(id) {
      const p = await this.getProduct(id);
      const raw = p?.raw ?? {};
      return {
        id: String(id),
        platformFulfilled: null,
        fulfillmentFee: null,
        weightKg: null,
        dimsCm: null,
        sellerCountry: null,
        sellerName: p?.buyboxSeller ?? null,
        // TikTok 独有：发货来源（海外/本土）、带货达人数、推广视频数
        shippingOrigin: raw.location ? String(raw.location) : null,
        authorCount: Number.isFinite(Number(raw.author_count)) ? Number(raw.author_count) : null,
        videoCount: Number.isFinite(Number(raw.video_count)) ? Number(raw.video_count) : null,
        imageUrl: mainImageOf(p),
      };
    },
    // 盘同款用：有节点翻类目畅销榜，没节点按词搜（每页 20 条）
    async searchProducts({nodeId, keyword, page = 1}) {
      if (nodeId) return (await this.listBestSellers({nodeId, page})).products;
      const raw = await cache(join(root, 'search', day, 'kw', `${slug(String(keyword), 40)}-p${page}.json`), () =>
        guardedCall('tiktok_product_search_from_name', {name: String(keyword), page, site}),
      );
      return fromProductSearch(raw, {site, tool: 'tiktok_product_search_from_name'}).products;
    },
    async getTrend(id) {
      const t = await deep(day, 'trend', String(id), () => productTrend(id, {type: 2, site}));
      return monthly((t.metrics?.sale_count_trend ?? []).map((x) => ({period: x.label, sales: x.value})));
    },
    // 专利库只按美国查（专利工具的 country 参数）；别的站点不查，报告里如实写"专利未查"
    async checkPatent(keyword) {
      return checkKeywordPatent(deep, day, keyword);
    },
    async quoteSupply(opts) {
      return joinSupply({platform: 'tiktok', site, ...opts, duty: opts.duty ?? (hts ? {hts, origin} : null)});
    },
    async credits() {
      return fetchCreditLeft();
    },
  };
}
