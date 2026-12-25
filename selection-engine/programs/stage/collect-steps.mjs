// collect-steps.mjs — collectStageDataWith 的分段取数 helper（从 collect.mjs 拆出，调用顺序/返回结构逐字不变）
import {createSelectAdapter} from '../select/adapters/index.mjs';
import {trafficRows} from './metrics.mjs';

export async function fetchListingSections({adapter, call, id, needs, options}) {
  const content =
    needs.has('content') && options.content !== false && typeof adapter.getListingContent === 'function'
      ? await call('getListingContent', () => adapter.getListingContent(id))
      : null;
  // 只有 Amazon 有 getVariations；Walmart/Shopee 的变体在 content.variants 里，没有方法就是 null（不是错误）
  const variations =
    needs.has('variations') && options.variations !== false && typeof adapter.getVariations === 'function'
      ? await call('getVariations', () => adapter.getVariations(id))
      : null;
  return {content, variations};
}

export async function fetchTrafficAndKeyword({adapter, call, id, needs, options}) {
  // 流量词先取：后面的关键词详情与 SERP 都要一个词当锚点（用户给了 --keyword 就用用户的）
  const traffic =
    needs.has('traffic') && typeof adapter.getTrafficTerms === 'function'
      ? await call('getTrafficTerms', () => adapter.getTrafficTerms(id))
      : null;
  const trafficList = traffic ? trafficRows(traffic) : null;
  const keyword = options.keyword ?? (trafficList?.length ? trafficList[0].keyword : null);
  return {trafficList, keyword};
}

export async function fetchKeywordDetail({adapter, call, keyword, needs}) {
  // 关键词明细：Walmart 叫 keywordDetail，Shopee 叫 getKeywordDetail（2026-12-02 补），两种都认
  let keywordDetail = null;
  if (needs.has('keywordDetail') && keyword) {
    if (typeof adapter.getKeywordDetail === 'function') {
      keywordDetail = await call('getKeywordDetail', () => adapter.getKeywordDetail(keyword));
    } else if (typeof adapter.keywordDetail === 'function') {
      keywordDetail = await call('keywordDetail', () => adapter.keywordDetail(keyword));
    }
  }
  return keywordDetail;
}

export async function fetchAdStructureAndReviews({adapter, call, id, needs}) {
  const adStructure =
    needs.has('adStructure') && typeof adapter.getAdStructure === 'function'
      ? await call('getAdStructure', () => adapter.getAdStructure(id))
      : null;
  // 评论档（97）：customers_say 主题 + 差评原文（1 次调用，按 ASIN 缓存）
  const reviews =
    needs.has('reviews') && typeof adapter.getReviews === 'function'
      ? await call('getReviews', () => adapter.getReviews(id))
      : null;
  return {adStructure, reviews};
}

export async function resolveMarketAndLowPrice({adapter, call, needs, options, product}) {
  // 类目与低价带（98）：先用商品自己的类目名找节点，再拉类目大盘与低价带
  let market = null;
  let lowPrice = null;
  if (needs.has('market') || needs.has('lowPrice')) {
    // 类目词：优先细分类（product_detail.subCategory），再退大类，再退用户给的关键词。
    // product_detail 的 category 是 ['大类名','别名'] 数组，直接当查找词会退化成大类口径。
    const firstOf = (v) => {
      if (typeof v === 'string') return v;
      if (Array.isArray(v))
        return (
          v
            .map((x) => (typeof x === 'string' ? x : (x?.name ?? null)))
            .find((x) => typeof x === 'string' && x.trim()) ?? null
        );
      // Top 类目/子类目可能是对象：{name, node_id}；取 name 当查找词
      return v && typeof v === 'object' ? (v.name ?? null) : null;
    };
    const sub =
      firstOf(product?.subCategory) ??
      firstOf(product?.taxonomy?.subCategory?.name) ??
      firstOf(product?.raw?.sub_category) ??
      null;
    const word =
      options.categoryWord ??
      sub ??
      firstOf(product?.category) ??
      firstOf(product?.taxonomy?.category?.name) ??
      firstOf(product?.raw?.category) ??
      options.keyword ??
      null;
    if (word && typeof adapter.findMarkets === 'function') {
      const recs = await call('findMarkets', () => adapter.findMarkets({word}));
      const rec = Array.isArray(recs)
        ? [...recs].sort(
            (a, b) => (Number(b?.demand?.monthlySalesVolume) || 0) - (Number(a?.demand?.monthlySalesVolume) || 0),
          )[0]
        : null;
      if (rec && needs.has('market')) market = await call('getMarket', () => adapter.getMarket(rec));
      if (needs.has('lowPrice') && typeof adapter.getLowPriceBand === 'function') {
        const band = await call('getLowPriceBand', () => adapter.getLowPriceBand());
        const rows = Array.isArray(band?.categories) ? band.categories : [];
        const norm = (s) =>
          String(s ?? '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .trim();
        const name = market?.name ?? rec?.name ?? null;
        const hit = name ? rows.find((r) => norm(r.name) === norm(name) || norm(r.name).includes(norm(name))) : null;
        lowPrice = hit ?? (rows.length ? {notListed: true, scanned: rows.length} : null);
      }
    }
  }
  return {market, lowPrice};
}

export async function resolveSellerProfile({adapter, call, needs, product, market}) {
  // 卖家结构（99）：要在类目记录上拿 nodeId，再查 Top100 卖家
  let sellerProfile =
    needs.has('sellerProfile') && market?.id && typeof adapter.sellerProfile === 'function'
      ? await call('sellerProfile', () => adapter.sellerProfile(market.id))
      : null;
  // Temu/Shopee/TikTok 没有 sellerProfile（卖家搜索），但能按店铺 id/名查店铺画像；托管模式就藏在画像里
  if (needs.has('sellerProfile') && !sellerProfile && typeof adapter.getShopProfile === 'function') {
    const shopKey =
      product?.shopId ||
      product?.buyboxSeller ||
      product?.sellerName ||
      product?.channel?.shopId ||
      product?.channel?.shopName ||
      product?.raw?.store_name ||
      product?.raw?.shop_name ||
      null;
    if (shopKey) sellerProfile = await call('getShopProfile', () => adapter.getShopProfile(shopKey));
  }
  return sellerProfile;
}

export async function fetchCrossPlatform({adapter, errors, needs, options}) {
  // 跨平台（10）：同一个词在 4 个平台各搜一遍，比"有没有人卖、价差、量级"
  let crossPlatform = null;
  if (needs.has('crossPlatform') && options.keyword) {
    crossPlatform = [];
    for (const pf of ['walmart', 'shopee', 'temu', 'tiktok']) {
      try {
        const ad = await createSelectAdapter(pf, {
          site: pf === 'shopee' ? 'SG' : 'US',
          cacheRoot: adapter.cacheRoot,
          day: adapter.day,
        });
        // 各平台 searchProducts 返回的是**商品数组**（不是 {products}）；两种都认，读错层会得到 0 个在售
        const res = await ad.searchProducts({keyword: String(options.keyword), page: 1});
        const products = Array.isArray(res) ? res : Array.isArray(res?.products) ? res.products : [];
        const med = (pick) => {
          const vals = products
            .map(pick)
            .filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v)))
            .map(Number)
            .sort((a, b) => a - b);
          return vals.length ? vals[Math.floor(vals.length / 2)] : null;
        };
        crossPlatform.push({
          platform: pf,
          count: products.length,
          priceMedian: med((p) => p.price),
          salesMedian: med((p) => p.salesMonthly),
          reviewMedian: med((p) => p.reviewCount),
          // TikTok 的内容证据：视频数与达人数（判断"扩到 TikTok 有没有内容能力"）
          videoMedian: pf === 'tiktok' ? med((p) => p.raw?.video_count) : null,
          authorMedian: pf === 'tiktok' ? med((p) => p.raw?.author_count) : null,
        });
      } catch (err) {
        errors.push({step: 'cross:' + pf, error: String(err?.message ?? err).slice(0, 120)});
        crossPlatform.push({platform: pf, count: 0, error: true});
      }
    }
  }
  return crossPlatform;
}

export async function fetchSocial({call, needs, options, redditSearch, quoraSearch}) {
  // 站外（13）：Reddit + Quora 各一次
  let social = null;
  if (needs.has('social') && options.keyword) {
    const kw = String(options.keyword);
    const reddit = await call('redditSearch', () => redditSearch(kw, {page: 1}));
    const quora = await call('quoraSearch', () => quoraSearch(kw, {page: 1}));
    const posts = Array.isArray(reddit?.posts) ? reddit.posts : [];
    const engaged = posts.filter((p) => (Number(p.likes) || 0) + (Number(p.replies) || 0) > 0).length;
    social = {
      keyword: kw,
      posts: posts.length,
      engaged,
      questions: Array.isArray(quora?.questions) ? quora.questions.length : null,
    };
  }
  return social;
}
