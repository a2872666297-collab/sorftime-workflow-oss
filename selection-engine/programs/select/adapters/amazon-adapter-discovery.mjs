// adapters/amazon-adapter-discovery.mjs — 亚马逊适配器：类目发现与关键词方法
/** 造亚马逊适配器的发现/类目/关键词方法；平台取数函数由入口注入 */
export function amazonDiscoveryMethods({site, cacheRoot, day, cache, deep, deps}) {
  const {
    join,
    slug,
    guardedCall,
    fromCategorySearch,
    fetchMarket,
    mergeCategorySearch,
    fetchCategoryKeywords,
    normalizeKeywordRows,
    fetchKeyword,
  } = deps;
  return {
    async findMarkets({word}) {
      const raw = await cache(
        join(cacheRoot, 'directions', `${slug(word, 40)}.json`),
        () => guardedCall('category_search_from_product_name', {product_name: word, amz_site: site}),
        {maxAgeDays: 30},
      );
      const res = fromCategorySearch(raw, {site, source: 'category_search_from_product_name'});
      return res.categories.map((c) => ({...c, direction: word}));
    },
    /**
     * 按安全日常顶级行业做服务端多维过滤（category_search_from_top_node，2026-12-03 接入）：
     * 相比 search_categories_broadly（全站盲筛 56% 撞禁区/偏门冷类），按 8 大日常轻小件安全行业轮转，
     * 每次调用拿回 20 个同行业已过月销/价格/Top3/自营/评论/新品门槛的细分类目，且自带行业标签用于跨行业交错。
     */
    async discoverTopNodeMarkets({
      topNode,
      label = null,
      page = 1,
      minMonthlySales = 3000,
      priceMin: pMin = null,
      priceMax: pMax = null,
      maxTop3Share = 45,
      maxAmazonOwned = 20,
      maxAvgReviews = 1500,
      minNewProductShare = 5,
    } = {}) {
      const tn = String(topNode ?? '').trim();
      if (!tn) return [];
      const key = [
        `tn-${tn}`,
        `ms${minMonthlySales ?? 'x'}`,
        `p${pMin ?? 'x'}-${pMax ?? 'x'}`,
        `t3${maxTop3Share ?? 'x'}`,
        `amz${maxAmazonOwned ?? 'x'}`,
        `rev${maxAvgReviews ?? 'x'}`,
        `new${minNewProductShare ?? 'x'}`,
        `pg${page}`,
      ].join('_');
      const raw = await cache(
        join(cacheRoot, 'top-nodes', `${slug(key, 72)}.json`),
        () =>
          guardedCall('category_search_from_top_node', {
            top_node: tn,
            amz_site: site,
            page,
            ...(minMonthlySales ? {month_sales_volume_min: minMonthlySales} : {}),
            ...(pMin !== null && pMin !== undefined ? {price_min: pMin} : {}),
            ...(pMax !== null && pMax !== undefined ? {price_max: pMax} : {}),
            ...(maxTop3Share !== null && maxTop3Share !== undefined
              ? {top3_product_sales_share_max: maxTop3Share}
              : {}),
            ...(maxAmazonOwned !== null && maxAmazonOwned !== undefined
              ? {amazon_owned_sales_share_max: maxAmazonOwned}
              : {}),
            ...(maxAvgReviews ? {ratings_count_max: maxAvgReviews} : {}),
            ...(minNewProductShare !== null && minNewProductShare !== undefined
              ? {newproduct_sales_share_min: minNewProductShare}
              : {}),
          }),
        {maxAgeDays: 7},
      );
      const res = fromCategorySearch(raw, {site, source: 'category_search_from_top_node'});
      const tag = label || tn;
      return res.categories.map((c) => ({...c, direction: tag, topNode: tn}));
    },
    /**
     * 服务端全站蓝海细分类目直筛（search_categories_broadly，2026-12-02 接入）：
     * 1 次调用拿 20 个已按月销、均价、亚马逊自营上限、Top3 垄断上限、评论上限、新品占比过滤好的细分类目（自带完整大盘数据）。
     * 彻底替换“盲抽 10 个随机词碰运气”的低效发现方式。
     */
    async discoverMarkets({
      page = 1,
      minMonthlySales = 5000,
      priceMin: pMin = null,
      priceMax: pMax = null,
      maxTop3Share = 45,
      maxAmazonOwned = 20,
      maxAvgReviews = 1500,
      minNewProductShare = 5,
    } = {}) {
      const key = [
        `ms${minMonthlySales ?? 'x'}`,
        `p${pMin ?? 'x'}-${pMax ?? 'x'}`,
        `t3${maxTop3Share ?? 'x'}`,
        `amz${maxAmazonOwned ?? 'x'}`,
        `rev${maxAvgReviews ?? 'x'}`,
        `new${minNewProductShare ?? 'x'}`,
        `pg${page}`,
      ].join('_');
      const raw = await cache(
        join(cacheRoot, 'broad', `${slug(key, 64)}.json`),
        () =>
          guardedCall('search_categories_broadly', {
            amz_site: site,
            page,
            ...(minMonthlySales ? {month_sales_volume_min: minMonthlySales} : {}),
            ...(pMin !== null && pMin !== undefined ? {price_min: pMin} : {}),
            ...(pMax !== null && pMax !== undefined ? {price_max: pMax} : {}),
            ...(maxTop3Share !== null && maxTop3Share !== undefined
              ? {top3_product_sales_share_max: maxTop3Share}
              : {}),
            ...(maxAmazonOwned !== null && maxAmazonOwned !== undefined
              ? {amazon_owned_sales_share_max: maxAmazonOwned}
              : {}),
            ...(maxAvgReviews ? {ratings_count_max: maxAvgReviews} : {}),
            ...(minNewProductShare !== null && minNewProductShare !== undefined
              ? {newproduct_sales_share_min: minNewProductShare}
              : {}),
          }),
        {maxAgeDays: 7},
      );
      const res = fromCategorySearch(raw, {site, source: 'search_categories_broadly'});
      return res.categories.map((c) => ({...c, direction: '全站蓝海直筛'}));
    },
    // 2026-12-04：验类目那条主流程只取 category_report（传 search:false）。"集中度 / 中国卖家占比 / 新品占比"那一搜挪到 completeMarket，
    // 由流程在大盘判不死之后再补（当天真跑：60 次调用里 11 次花在这一搜，其中 5 个类目随即被大盘自己的数据判死，白花）。
    // search: true 是老行为（大盘 + 一搜，给"按行业展开类目"那条路用：它要对一批类目打分排名，离不开这几项）
    async getMarket(rec, {search = true} = {}) {
      return cache(
        join(cacheRoot, 'markets', day, `${slug(String(rec.id), 24)}-${slug(rec.name, 24)}.json`),
        async () => {
          // category_report 不返回类目名（2026-11-30 实测），名字从搜索记录兜底。
          // 发现层（category_search_from_top_node / search_categories_broadly）已经免费带回 chinaSellerShare / newProduct3mShare / avgReviewCount，
          // 下游 mergeMarketSeed 会原样合并，不用再搜。
          const comp = rec?.competition ?? {};
          const hasDiscoveryStats =
            (comp.chinaSellerShare !== null && comp.chinaSellerShare !== undefined) ||
            (comp.newProduct3mShare !== null && comp.newProduct3mShare !== undefined) ||
            (comp.avgReviewCount !== null && comp.avgReviewCount !== undefined);
          const market = await fetchMarket(rec.id, {
            site,
            withSearch: search && Boolean(rec.name) && !hasDiscoveryStats,
            keyword: rec.name ?? null,
          });
          market.name ??= rec.name ?? null;
          return market;
        },
      );
    },
    // 补"集中度 / 中国卖家占比 / 新品占比"：category_report 不返回，要按类目名另搜一次，只认同 node 那一条。
    // 已有其中任何一项（发现层免费带回的）就不搜；搜的是类目名，结果按名字缓存 30 天，与方向词搜索共用一份。
    async completeMarket(rec, market) {
      const name = String(rec?.name ?? '').trim();
      const has = (x) => x !== null && x !== undefined;
      const hasAny = (c = {}) => has(c.chinaSellerShare) || has(c.newProduct3mShare) || has(c.avgReviewCount);
      if (!name || !market || hasAny(market.competition) || hasAny(rec?.competition)) return market;
      const raw = await cache(
        join(cacheRoot, 'directions', `${slug(name, 40)}.json`),
        () => guardedCall('category_search_from_product_name', {product_name: name, amz_site: site}),
        {maxAgeDays: 30},
      );
      const row = (raw?.data ?? []).find((r) => String(r.node_id) === String(rec.id)) ?? null;
      if (!row) return market;
      const out = {...market, demand: {...(market.demand ?? {})}, competition: {...(market.competition ?? {})}};
      return mergeCategorySearch(out, row);
    },
    // 类目树（2026-11-30）：垂类展开用。topCategories 一次拿到一级+二级；
    // categoryChildren(节点) 拿某个垂类下面的细分类目。
    async topCategories() {
      const raw = await cache(
        join(cacheRoot, 'tree', 'top.json'),
        () => guardedCall('category_tree', {amz_site: site}),
        {maxAgeDays: 60},
      );
      const rows = Array.isArray(raw?.data) ? raw.data : [];
      return rows
        .map((r) => ({
          id: String(r.node_id ?? ''),
          name: r.category_name ?? null,
          children: (r.children ?? []).map((c) => ({id: String(c.node_id ?? ''), name: c.category_name ?? null})),
        }))
        .filter((x) => x.id && x.children.length);
    },
    async categoryChildren(nodeId) {
      const raw = await cache(
        join(cacheRoot, 'tree', `${slug(String(nodeId), 24)}.json`),
        () => guardedCall('category_tree', {amz_site: site, node_id: String(nodeId)}),
        {maxAgeDays: 30},
      );
      const rows = Array.isArray(raw?.data) ? raw.data : [];
      return rows
        .map((r) => ({id: String(r.node_id ?? ''), name: r.category_name ?? null}))
        .filter((x) => x.id && x.name);
    },
    async listKeywords(nodeId) {
      const data = await cache(
        join(cacheRoot, 'keywords', `${slug(String(nodeId), 24)}.json`),
        () => fetchCategoryKeywords(nodeId, {site}),
        {maxAgeDays: 7},
      );
      return normalizeKeywordRows(data.keywords);
    },
    async keywordDetail(keyword) {
      return deep(day, 'keyword', keyword, () => fetchKeyword(keyword, {site}));
    },
  };
}
