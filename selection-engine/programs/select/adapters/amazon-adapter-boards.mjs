// adapters/amazon-adapter-boards.mjs — 亚马逊适配器：榜单、单品与深挖取数方法
/** 造亚马逊适配器的榜单/单品/深挖取数方法；平台取数函数由入口注入 */
export function amazonBoardMethods({
  site,
  cacheRoot,
  day,
  salesFloor,
  salesCeiling,
  priceMin,
  priceMax,
  cache,
  cachedTask,
  deep,
  deps,
  helpers,
}) {
  const {
    join,
    fileSafe,
    slug,
    readFresh,
    guardedCall,
    fromPotentialProducts,
    fromProductSearch,
    fromProductSearchFromName,
    fetchProductVariations,
    fetchProductReviews,
    fetchTrafficTerms,
    fetchAdStructure,
    fetchCategoryProducts,
    fetchProductTrend,
    fetchVariationSalesTrend,
    fetchProductFinancialInstructions,
    fetchAsinSalesHistory,
    fetchImageSimilar,
    fetchBuyerQuestions,
    fetchBrandProfile,
    submitAiReport,
    waitAiReport,
    refreshProductRealtime,
    dropCachedDetail,
    fromProductContent,
    fromCategoryTrend,
    BudgetExceeded,
  } = deps;
  const {summarizeAds, fromProductDetail, productFromDetail, trendPoints} = helpers;
  return {
    // 隐赚榜：不带 search_name 的池子是另一个池子（上架中位 61.8 个月），所以 term 必填。
    // 2026-12-02 补：把价格带和月销带也传给服务端过滤，不再全站乱捞 $3.99 和 $399 的噪音。
    async listBoard({nodeId, term, page, priceMin: pMin, priceMax: pMax, salesMin, salesMax} = {}) {
      if (!term) return null;
      const effPMin = pMin !== undefined ? pMin : priceMin;
      const effPMax = pMax !== undefined ? pMax : priceMax;
      const effSMin = salesMin !== undefined ? salesMin : salesFloor;
      const effSMax = salesMax !== undefined ? salesMax : salesCeiling;
      const hasP = effPMin !== null && effPMin !== undefined && effPMax !== null && effPMax !== undefined;
      const hasS = effSMin !== null && effSMin !== undefined;
      const band =
        hasP || hasS ? `-p${hasP ? `${effPMin}-${effPMax}` : 'any'}-s${effSMin ?? 'x'}-${effSMax ?? 'x'}` : '';
      const raw = await cache(
        join(cacheRoot, 'boards', day, String(nodeId), `index-${slug(term)}${band}-p${page}.json`),
        () =>
          guardedCall('potential_product', {
            amz_site: site,
            search_name: term,
            ...(hasP ? {price_min: effPMin, price_max: effPMax} : {}),
            ...(effSMin !== null && effSMin !== undefined ? {month_sales_volume_min: effSMin} : {}),
            ...(effSMax !== null && effSMax !== undefined ? {month_sales_volume_max: effSMax} : {}),
            page,
          }),
      );
      const res = fromPotentialProducts(raw, {site, name: term});
      return {products: res.products, pageCount: res.pageCount ?? null};
    },
    // 类目内数据库精准筛：product_search 按 node_id + 价格带 + 月销带 + 评论上限 + 评分下限 + FBA（2026-12-02 升级）。
    // 1 次调用直接返回 20 条 100% 落在本类目且全过基本硬线的精准候选，彻底告别跨类垃圾。
    async listBestSellers({
      nodeId,
      page,
      priceMin: pMin,
      priceMax: pMax,
      salesMin,
      salesMax,
      reviewMax = null,
      starMin = null,
      shippingType = 'FBA',
    } = {}) {
      const effPMin = pMin !== undefined ? pMin : priceMin;
      const effPMax = pMax !== undefined ? pMax : priceMax;
      const effSMin = salesMin !== undefined ? salesMin : salesFloor;
      const effSMax = salesMax !== undefined ? salesMax : salesCeiling;
      const hasPrice = effPMin !== null && effPMin !== undefined && effPMax !== null && effPMax !== undefined;
      const hasRev = Number.isFinite(Number(reviewMax)) && Number(reviewMax) > 0;
      const hasStar = Number.isFinite(Number(starMin)) && Number(starMin) > 0;
      const hasShip = typeof shippingType === 'string' && shippingType.trim() !== '';
      const band = [
        `s${effSMin ?? 'x'}-${effSMax ?? 'x'}`,
        `p${hasPrice ? `${effPMin}-${effPMax}` : 'any'}`,
        hasRev ? `r${Math.trunc(Number(reviewMax))}` : null,
        hasStar ? `st${Number(starMin)}` : null,
        hasShip ? shippingType.trim() : null,
      ]
        .filter(Boolean)
        .join('-');
      const raw = await cache(join(cacheRoot, 'boards', day, String(nodeId), `sales-${band}-p${page}.json`), () =>
        guardedCall('product_search', {
          amz_site: site,
          node_id: String(nodeId),
          ...(effSMin !== null && effSMin !== undefined ? {month_sale_volume_range_min: effSMin} : {}),
          ...(effSMax !== null && effSMax !== undefined ? {month_sale_volume_range_max: effSMax} : {}),
          ...(hasPrice ? {price_range_min: effPMin, price_range_max: effPMax} : {}),
          ...(hasRev ? {comment_count_range_max: Math.trunc(Number(reviewMax))} : {}),
          ...(hasStar ? {star_range_min: Number(starMin)} : {}),
          ...(hasShip ? {shipping_type: shippingType.trim()} : {}),
          page,
        }),
      );
      const res = fromProductSearch(raw, {site});
      return {products: res.products, pageCount: res.pageCount ?? null};
    },
    // 单品详情的原始回包按天缓存一次：getProduct（商品记录）与 getDetail（单品事实）共用
    async getProduct(id) {
      const raw = await cache(join(cacheRoot, 'detail', day, `${slug(String(id), 24)}.json`), () =>
        guardedCall('product_detail', {asin: String(id), amz_site: site}),
      );
      return productFromDetail(raw);
    },
    async getDetail(id) {
      const raw = await cache(join(cacheRoot, 'detail', day, `${slug(String(id), 24)}.json`), () =>
        guardedCall('product_detail', {asin: String(id), amz_site: site}),
      );
      return fromProductDetail(raw);
    },
    // 流量词（2026-12-02 补）：product_traffic_terms 一次给曝光词 + 自然位/广告位 + 推荐出价。
    // 以前只在 dive 的对手信号里用过，诊断类环节拿不到 → 关键词覆盖没法判。
    async getTrafficTerms(id) {
      const raw = await deep(day, 'traffic', slug(String(id), 24), () => fetchTrafficTerms(String(id), {site}));
      return raw?.data ?? raw ?? null;
    },
    // 对手 SP 广告结构（2026-12-02 补）：product_sp_ad_structure 一次给在投词/广告组。
    async getAdStructure(id) {
      const raw = await deep(day, 'ads', slug(String(id), 24), () => fetchAdStructure(String(id), {site}));
      return summarizeAds(raw);
    },
    // Listing 内容（2026-12-02 补）：product_content 给主图数组、描述、属性表、A+ 图。
    // 以前它只在供应链串联里用过，选品/诊断适配器没暴露 → "Listing 诊断"这种环节拿不到数据。
    // 2026-12-08 修：以前只返回原始 data，深挖档案按统一字段（photoCount / attributes）去读、一个读不到，
    // 每份亚马逊档案的"Listing 内容"都写"接口没给可读内容"。现在走 fromProductContent：
    // 统一字段 + 原始字段（main_image / a_plus_images / property / product_info / description）都在，环节剧本照旧读原始字段。
    async getListingContent(id) {
      const raw = await cache(join(cacheRoot, 'content', day, `${slug(String(id), 24)}.json`), () =>
        guardedCall('product_content', {asin: String(id), amz_site: site}),
      );
      const data = raw?.data ?? raw ?? null;
      // 没回 / 回的是一段报错文字：当作没取到（映射函数只认对象）
      if (!data || typeof data !== 'object') return null;
      return fromProductContent(raw, {site});
    },
    // 深挖要用的两条原始回包也放在适配器上：生产环境仍由流程做按天 deep 缓存；
    // 测试/离线 eval 注入假 adapter 时就不必走全局 fetch，不会把假回包写进真实留痕。
    async getProductVariations(id) {
      return fetchProductVariations(String(id), {site});
    },
    async getProductReviews(id, {reviewType = 'Both', page = 1} = {}) {
      return fetchProductReviews(String(id), {site, reviewType, page});
    },
    // 盘同款用：有节点就翻类目销量榜（不带月销/价格带——同款常排在后面）；没有节点先按名搜（product_search_from_name
    // 比 product_search 的 keyword 准），没结果再退回 product_search 兜底
    async searchProducts({nodeId, keyword, page = 1}) {
      if (nodeId) {
        const raw = await cache(join(cacheRoot, 'search', day, fileSafe(nodeId), `p${page}.json`), () =>
          guardedCall('product_search', {amz_site: site, node_id: String(nodeId), page}),
        );
        return fromProductSearch(raw, {site}).products;
      }
      try {
        const raw = await cache(
          join(cacheRoot, 'search', day, 'name', `${slug(String(keyword), 40)}-p${page}.json`),
          () => guardedCall('product_search_from_name', {name: String(keyword), query_type: 1, amz_site: site, page}),
        );
        const list = fromProductSearchFromName(raw, {site}).products;
        if (list.length) return list;
      } catch (err) {
        if (err instanceof BudgetExceeded) throw err;
        // 按名搜失败（无数据/服务端错误）不拖垮盘同款：落回 product_search
      }
      const raw = await cache(join(cacheRoot, 'search', day, 'kw', `${slug(String(keyword), 40)}-p${page}.json`), () =>
        guardedCall('product_search', {amz_site: site, keyword: String(keyword), page}),
      );
      return fromProductSearch(raw, {site}).products;
    },
    // 类目 Top100（category_products）：市场体检的头部商品用平台直供榜单，不走带销量/价格带的选品榜
    async listCategoryTop({nodeId, page = 1}) {
      const res = await cache(join(cacheRoot, 'top', day, fileSafe(nodeId), `p${page}.json`), () =>
        fetchCategoryProducts(nodeId, {site, page}),
      );
      return {products: res.products, pageCount: res.pageCount ?? null};
    },
    async getTrend(id) {
      return trendPoints(await deep(day, 'trend', String(id), () => fetchProductTrend(String(id), {site})));
    },
    // MCP 月度发布销量（variation_sales_trend，2026-12-15 接入）：与 product_trend 的文本回包不同，
    // 这是结构化 {month, sales_volume} 序列；由深挖 --sales-history 与 CLI 官方序列并列展示，不互相替代
    async getVariationSalesTrend(id) {
      return deep(day, 'variation-sales', String(id), () => fetchVariationSalesTrend(String(id), {site}));
    },
    // 平台给的产品财务测算指令（product_financial_analysis，2026-12-15 接入）：只回指令框架、不是算好的账；
    // 深挖 --financial-instructions 才调，档案里另存全文
    async getFinancialInstructions(productName) {
      return deep(day, 'financial-instructions', String(productName), () =>
        fetchProductFinancialInstructions(String(productName), {site}),
      );
    },
    // 日销快照（CLI AsinSalesVolume）：每天一条月销/周销记录，不是"当天卖了多少件"。
    // 与 getTrend 的月聚合是两个口径，报告里必须分开写，不能相加。
    async getSalesHistory(id) {
      return deep(day, 'sales-history', String(id), () => fetchAsinSalesHistory({asin: String(id), site}));
    },
    // 图找同款（命令行通道，2026-12-09 接）：拿一张商品图在亚马逊上找"看着相似"的品——整套工具里唯一能按图找同款的，
    // 小众款按类目、按词都盘不出同款的，靠它。异步任务约 5 分钟、提交一步计费；按天缓存，任务没跑完会抛错、不落缓存
    async getSimilarByImage(imageUrl) {
      return deep(day, 'image-similar', String(imageUrl), () => fetchImageSimilar({image: String(imageUrl), site}));
    },
    // 买家会问什么（命令行通道，2026-12-09 接）：平台助手收到的提问，差评之外的另一条买家原声。按天缓存，同上
    async getBuyerQuestions(id) {
      return deep(day, 'buyer-questions', String(id), () => fetchBuyerQuestions({asin: String(id), site}));
    },
    // 品牌画像（命令行通道，2026-12-09 接）：本品品牌名下铺了多少品、谁在卖、铺在哪些类目。按品牌名按天缓存
    async getBrandProfile(brand) {
      return deep(day, 'brand-profile', String(brand), () => fetchBrandProfile({brand: String(brand), site}));
    },
    // 平台 AI 解读（命令行通道，2026-12-09 接）：平台给这个品写的一份解读，提交一步计费，所以默认不跑。
    // 平台只给月销过线的品做：月销（当天详情里就有）一并传进去，不到线不提交。
    // 分两步落盘（cachedTask）：任务号按天存一份、结果另存——生成要十来分钟甚至更久，这一轮等不到，下一轮拿同一个任务号接着等，不重新提交
    async getAiReport(id, {monthlySales = null} = {}) {
      const key = String(id);
      return cachedTask(
        day,
        'ai-report',
        key,
        () => submitAiReport({asin: key, site, monthlySales}),
        (task) => waitAiReport({taskId: task.taskId, site, note: task.note}),
      );
    },
    // 实时刷新（命令行通道，2026-12-09 接）：让平台现在就采一遍这个品（数据超过窗口没更新过才触发）。采完了把当天缓存的
    // 详情作废，后面的 getProduct / getDetail 重新拉——不作废的话刷新白做，读的还是旧缓存。不缓存：每次要刷新都是真去问平台
    async refreshDetail(id) {
      const res = await refreshProductRealtime({asin: String(id), site});
      return {
        ...res,
        cacheCleared: res.ok && res.triggered ? dropCachedDetail(join(cacheRoot, 'detail', day), id) : null,
      };
    },
    // 类目月走势（MCP category_trend）：points 形如 [{period:'2026-11', value:1234}]
    // 类目走势按月更新（返回的是整月的点）。以前跟着 deep 缓存按天分桶，等于每换一天重付一次——
    // 实测这一调用 25 额度一次，是整轮最贵的一笔（2026-12-04）。改成按站点 + 节点缓存 7 天：
    // 一个月里最多重取 4 次，代价是最新一个月的点最多晚 7 天出现。
    // 缓存的是**原始回包**、读取时才解析：2026-12-04 接口把返回从文本换成了数字对，当天缓存的"解析结果"全是 0 个点，
    // 那一轮的走势调用等于白花；存原始回包的话，解析器修好旧缓存照样能读（留痕里还有原始回包，可重建：audit/trend-cache-from-raw.mjs）。
    async getCategoryTrend(nodeId) {
      const id = String(nodeId);
      const file = join(cacheRoot, 'trend', `${String(site).toLowerCase()}-${fileSafe(id)}.json`);
      const raw = await cache(file, () => guardedCall('category_trend', {node_id: id, amz_site: site}), {
        maxAgeDays: 7,
      });
      return fromCategoryTrend(raw, {nodeId: id, site});
    },
    // 走势缓存里有没有这一份（不取数、不花钱）。流程用它决定"拉榜之前查走势"还是"出了可做再查"：
    // 有缓存的照旧先查（免费），要现取的（25 额度一次）等类目出了可做再花。
    hasCategoryTrend(nodeId) {
      return (
        readFresh(join(cacheRoot, 'trend', `${String(site).toLowerCase()}-${fileSafe(String(nodeId))}.json`), {
          maxAgeDays: 7,
        }) !== null
      );
    },
  };
}
