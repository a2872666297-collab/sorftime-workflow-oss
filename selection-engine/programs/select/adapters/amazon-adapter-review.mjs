// adapters/amazon-adapter-review.mjs — 亚马逊适配器：复检、专利、对手信号与额度方法

import {patentSummary} from './common.mjs';
/** 造亚马逊适配器的复检/专利/信号/额度方法；平台取数函数由入口注入 */
export function amazonReviewMethods({site, cacheRoot, day, hts, origin, cache, deep, deps, helpers}) {
  const {
    join,
    slug,
    guardedCall,
    fetchCustomersSay,
    analyzeCustomersSay,
    fetchProductReviews,
    fetchSellers,
    fetchProductVariations,
    fetchKeywordSearchResults,
    fetchLowPriceCategories,
    screenIpRisk,
    joinSupply,
    fetchCreditLeft,
    BudgetExceeded,
  } = deps;
  const {summarizeAds, summarizeTraffic, summarizeRank, summarizeSeller} = helpers;
  return {
    // 入围复检（2026-11-30）：差评主题 / 变体族 / 主图 / 外观专利图搜。
    // 这四样都贵（图搜 450 额度一次），所以只给最后 3-5 个品用，按天缓存避免同一天重复烧。
    // 接口"没数据"是常态（product_customers_say 会直接缺 data）：一律记"没取到"，不许让整轮崩掉。
    async getReviews(id) {
      return deep(day, 'reviews', String(id), async () => {
        const out = {
          rec: null,
          analysis: {ok: false, missing: ['customersSay'], note: '没取到'},
          // 2026-12-01 补：评论原文（差评）。摘要看主题，原文看具体抱怨在哪一句，改款线索靠它。
          raw: null,
        };
        try {
          out.rec = await fetchCustomersSay(String(id), {site});
          out.analysis = analyzeCustomersSay(out.rec);
        } catch (err) {
          out.analysis = {
            ok: false,
            missing: ['customersSay'],
            note: `没取到：${String(err?.message ?? err).slice(0, 80)}`,
          };
        }
        try {
          out.raw = await fetchProductReviews(String(id), {site, reviewType: 'Negative'});
        } catch (err) {
          out.raw = {count: 0, lowStarCount: 0, reviews: [], error: String(err?.message ?? err).slice(0, 80)};
        }
        return out;
      });
    },
    // 卖家画像（2026-12-01）：seller_search 按节点查卖家。
    // 回答的是"这门生意是几家大卖瓜分，还是一堆散户混战"——类目报告给不了这个。
    async sellerProfile(nodeId) {
      const res = await cache(
        join(cacheRoot, 'sellers', `${slug(String(nodeId), 24)}.json`),
        () => fetchSellers({nodeId: String(nodeId), site, page: 1, minTop100Products: 1}),
        {maxAgeDays: 7},
      );
      const sellers = res?.sellers ?? [];
      const bySku = [...sellers].sort(
        (a, b) => (b.catalog?.top100ProductCount ?? 0) - (a.catalog?.top100ProductCount ?? 0),
      );
      return {
        total: sellers.length,
        chinaCount: sellers.filter((s) => s.isChinaSeller).length,
        // 中国卖家占比按"家数"算，不是按销量；口径写清楚，别当市场份额用
        chinaShareOfSellers: sellers.length
          ? Math.round((sellers.filter((s) => s.isChinaSeller).length / sellers.length) * 1000) / 10
          : null,
        top: bySku.slice(0, 3).map((s) => ({
          name: s.name ?? null,
          nationality: s.nationality ?? null,
          top100ProductCount: s.catalog?.top100ProductCount ?? null,
          totalProductCount: s.catalog?.totalProductCount ?? null,
        })),
        source: 'seller_search（只含本类目 Top100 有上榜品的卖家）',
      };
    },
    async getVariations(id) {
      return deep(day, 'variations', String(id), async () => {
        try {
          return await fetchProductVariations(String(id), {site});
        } catch (err) {
          return {asin: String(id), variants: [], count: 0, error: String(err?.message ?? err).slice(0, 80)};
        }
      });
    },
    // 侦察（2026-12-01）：以前这两个接口在选品流程里从没被调用过。
    // 必须带关键词/节点，所以只对"有主词的入围品"和"已选的类目"跑，见 recon.mjs。
    async getSerpSlots(keyword) {
      return deep(day, 'serp', slug(String(keyword), 40), async () => {
        // positionType 1 = 只要自然位。广告位是查询参数不是行字段，要单独一次调用，不值得。
        return fetchKeywordSearchResults(String(keyword), {site, page: 1, positionType: 1});
      });
    },
    async getLowPriceBand() {
      // 实测：该接口不认 node_id（带 node_id 查回 0 行），只能全站查一次再按类目名匹配。
      return deep(day, 'low-price', 'all', () => fetchLowPriceCategories({site, page: 1}));
    },
    async getMainImage(id) {
      return deep(day, 'main-image', String(id), async () => {
        try {
          // 2026-12-08：改走 getListingContent（guardedCall + 当天文件缓存）。以前这里裸调 fetchProductContent——
          // 不计调用上限、不进调用台账，同一个品还和 Listing 内容各取一遍
          const c = await this.getListingContent(id);
          return Array.isArray(c?.main_image) ? (c.main_image[0] ?? null) : null;
        } catch {
          return null;
        }
      });
    },
    // 图搜外观专利（2026-12-10 接进选品的双闸）：一次 450 积分 + 状态核实 150/件。
    // statusLookups 控制核几件状态；老调用不带参按 2 件核（图搜命中多，全核付不起）。
    async checkPatentImage(id, imageUrl, {statusLookups = 2} = {}) {
      const lookups = Math.max(0, Number(statusLookups) || 0);
      // 缓存键带核几件，否则当天先跑过一次少核的，后面改成多核会读到旧结果（同 checkPatent 的坑）
      return deep(day, 'patent-image', `${id}::look${lookups}`, async () => {
        try {
          return await screenIpRisk({imageUrl, mode: 'image', country: ['US'], maxStatusLookups: lookups});
        } catch (err) {
          return {riskLevel: 'unknown', reason: `图搜没拿到可用数据：${String(err?.message ?? err).slice(0, 80)}`};
        }
      });
    },
    // statusLookups：法律状态核几件（每件 150 积分，失败一次即停）。默认 0 = 老行为（只初筛、不核状态）。
    // 2026-12-10：深挖按 --patent-legal-lookups 传进来（默认 3）——patent_request 必须带 refresh:true 才通，
    // 这段由 compliance/ip-check.mjs 的 screenIpRisk 内部处理，这里只把件数透传。
    // 2026-12-18：关键词模式先按标题筛相关命中再核状态（深挖传 productTitle + relevanceOf；不传的老调用方不变）。
    async checkPatent(keyword, {statusLookups = 0, productTitle = null, relevanceOf = null} = {}) {
      const lookups = Math.max(0, Number(statusLookups) || 0);
      // 缓存键要带核几件/是否做相关性筛选：否则当天先跑过一次旧口径，后面改了会读到旧缓存。
      // 2026-12-10：之前不带核几件，"不核状态"和"核状态"混用一份缓存。
      const cacheKey = `${keyword}${lookups > 0 ? `::legal${lookups}` : ''}${relevanceOf ? '::rel1' : ''}`;
      const p = await deep(day, 'patent', cacheKey, async () =>
        JSON.parse(
          JSON.stringify(
            await screenIpRisk({
              keyword,
              country: ['US'],
              maxStatusLookups: lookups,
              query: (tool, args) => guardedCall(tool, args),
              ...(productTitle ? {productTitle} : {}),
              ...(relevanceOf ? {relevanceOf} : {}),
            }),
          ),
        ),
      );
      return patentSummary(p);
    },
    async signals({id, keyword, sellerName}) {
      const out = {ads: null, traffic: null, rank: null, seller: null, error: null};
      try {
        out.ads = summarizeAds(
          await deep(day, 'ads', slug(String(id), 24), () =>
            guardedCall('product_sp_ad_structure', {asin: id, site, page: 1}),
          ),
        );
        const trafficRaw = await deep(day, 'traffic', slug(String(id), 24), () =>
          guardedCall('product_traffic_terms', {asin: id, page: 1, amz_site: site}),
        );
        out.traffic = summarizeTraffic(trafficRaw);
        // 原始回包一并带出：深挖的"流量词逐个看"（analyzeTrafficTerms）要用，省一次调用
        out.trafficRaw = trafficRaw;
        if (keyword)
          out.rank = summarizeRank(
            await deep(day, 'rank', `${id}-${keyword}`, () =>
              guardedCall('product_ranking_trend_by_keyword', {asin: id, keyword, page: 1, amz_site: site}),
            ),
          );
        if (sellerName)
          out.seller = summarizeSeller(
            await deep(day, 'seller', sellerName, () =>
              guardedCall('seller_detail', {name: sellerName, query_type: 1, amz_seller_site: site}),
            ),
          );
      } catch (err) {
        if (!(err instanceof BudgetExceeded)) throw err;
        out.error = '调用上限';
      }
      return out;
    },
    async quoteSupply(opts) {
      return joinSupply({...opts, duty: opts.duty ?? (hts ? {hts, origin} : null)});
    },
    async credits() {
      return fetchCreditLeft();
    },
  };
}
