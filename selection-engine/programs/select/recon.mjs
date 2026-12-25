// programs/select/recon.mjs — 侦察阶段（2026-12-01 新增）
//
// 职责：选品流程里有两个接口**从来没被调用过**，而它们回答的正是
// "我这个新面孔挤得进前两页吗"和"低价带在不在压我"：
//   - keyword_search_results   某关键词搜索结果的自然位/广告位分布（每品 1 次）
//   - category_low_price_search 低价商城类目统计（每类目 1 次）
// 这两样都花钱（亚马逊一次 5–8 积分），所以：
//   ① 默认关闭，`--recon=N` 才跑；
//   ② 只查前 N 个入围品 / 前 N 个类目，不全程扫；
//   ③ 采不到就写"没采到"，不编、不兜底。
//
// 纪律：本阶段**只采事实，不做裁决**。判断由 card.mjs 读取这些事实呈现，
// 不参与"能做/不做"（没有可追溯阈值的数不许当硬线）。

/**
 * 从 SERP 回包里算"前两页新品还有没有位置"。
 * 只算数得出来的：自然位几个、其中评论少于 200 的有几个（低评论还能上首页 = 位子没被焊死）、
 * 涉及几个品牌、我们这个品在第几位。
 * 注意：`keyword_search_results` 的行**不带"是不是广告位"字段**（position_type 是查询参数，不是行字段），
 * 所以这里**不声称**能算广告密度——那要再花一次调用单独查广告位，不值得。宁可不给，不给错的。
 * @returns {{organic:number, lowReview:number, brands:number, ourPos:number|null}|null}
 */
export function summarizeSerp(result, {id = null, reviewCap = 200, lowCap = 100, revenueFloor = 5000} = {}) {
  const items = Array.isArray(result?.products) ? result.products : Array.isArray(result?.data) ? result.data : [];
  if (!items.length) return null;
  let lowReview = 0;
  // 亚马逊官方卖家博客把这两条列成选品八指标之六、之七（2023-05，标注作者 TransBiz）：
  //   指标六「首頁 25% 的產品，有低於 100 個以下的 Review 數」= 这个类目能接受新面孔；
  //   指标七「首頁上有 <100 個 Review 數，且營收 >5,000 美金的產品」= 新面孔真的赚得到钱。
  // 这里只按原文口径数数，不额外发明阈值。
  let lowReview100 = 0;
  let lowReview100HighRevenue = 0;
  let ourPos = null;
  const brands = new Set();
  for (const [i, it] of items.entries()) {
    // 亚马逊行叫 ratingCount，沃尔玛行叫 reviewCount（实测 2026-12-01），两种都认
    const rc = Number(it?.ratingCount ?? it?.reviewCount);
    if (Number.isFinite(rc) && rc < reviewCap) lowReview += 1;
    if (Number.isFinite(rc) && rc < lowCap) {
      lowReview100 += 1;
      const price = Number(it?.price);
      const sales = Number(it?.monthlySalesVolume ?? it?.salesMonthly);
      if (Number.isFinite(price) && price > 0 && Number.isFinite(sales) && price * sales >= revenueFloor)
        lowReview100HighRevenue += 1;
    }
    if (it?.brand) brands.add(String(it.brand).toLowerCase());
    if (ourPos === null && id && String(it?.asin ?? it?.id ?? '').toUpperCase() === String(id).toUpperCase())
      ourPos = i + 1;
  }
  return {organic: items.length, lowReview, lowReview100, lowReview100HighRevenue, brands: brands.size, ourPos};
}

/**
 * 侦察阶段：只对少数入围品/类目补两个接口。
 * @param {object} o
 * @param {object} o.adapter 选品适配器（拿 caps 决定能不能跑）
 * @param {Array} o.candidates runFlow 的候选行（会直接写 c.serpSlots）
 * @param {Array} o.markets    类目记录（会直接写 m.lowPriceBand）
 * @param {number} o.limit     最多查几个（品与类目各限这么多）
 * @returns {Promise<{serp:number, lowPrice:number, skipped:string[]}>}
 */
export async function reconStage({adapter, candidates = [], markets = [], limit = 0, log = null} = {}) {
  const out = {serp: 0, lowPrice: 0, shop: 0, skipped: []};
  const n = Number(limit) > 0 ? Number(limit) : 0;
  if (!n) return out;

  const canSerp = adapter?.caps?.serpSlots === true && typeof adapter.getSerpSlots === 'function';
  const canLow = adapter?.caps?.lowPriceBand === true && typeof adapter.getLowPriceBand === 'function';
  const canShop = adapter?.caps?.shopProfile === true && typeof adapter.getShopProfile === 'function';
  if (!canSerp && !canLow && !canShop) {
    out.skipped.push('本平台不支持 SERP / 低价带 / 店铺画像侦察');
    return out;
  }

  if (canSerp) {
    // 挑有主词的、还没采过的前 N 个；没有主词就查不了（keyword_search_results 必须带词）
    const targets = candidates.filter((c) => c?.mainKeyword && !c.serpSlots).slice(0, n);
    for (const c of targets) {
      try {
        const raw = await adapter.getSerpSlots(c.mainKeyword);
        const s = summarizeSerp(raw, {id: c.id});
        c.serpSlots = s ?? {error: '搜索结果为空或格式没认出', keyword: c.mainKeyword};
        if (s) out.serp += 1;
      } catch (err) {
        // 单个品失败不该让整轮崩（同深挖那条纪律）
        c.serpSlots = {error: String(err?.message ?? err).slice(0, 80), keyword: c.mainKeyword};
        if (err?.name === 'BudgetExceeded' || err?.quota) {
          out.skipped.push('SERP 侦察撞到调用上限');
          break;
        }
      }
    }
    if (!targets.length) out.skipped.push('没有带主词的品可查 SERP');
  }

  if (canLow) {
    // 实测（2026-12-01 冒烟）：category_low_price_search **不认 node_id**，
    // 带 node_id 查返回 0 行；不带则返回全站低价类目前 20，且行里没有 node_id。
    // 所以只能"全站查一次 + 按类目名匹配"，不是每类目各查一次（那样既烧钱又全是空）。
    try {
      const raw = await adapter.getLowPriceBand();
      const rows = Array.isArray(raw?.categories) ? raw.categories : [];
      out.lowPrice = rows.length;
      const norm = (s) =>
        String(s ?? '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();
      let matched = 0;
      for (const m of markets) {
        const key = norm(m?.name);
        if (!key) continue;
        const hit = rows.find((r) => norm(r.name) === key);
        // 匹配上就挂整行；没匹配上但这次查询成功，明确标"不在低价榜上"——
        // 缺席本身是信息（说明低价带还没压到这个类目），但不能当成"没有低价竞争"。
        m.lowPriceBand = hit ?? {notListed: true, scanned: rows.length};
        if (hit) matched += 1;
      }
      out.lowPriceMatched = matched;
    } catch (err) {
      out.skipped.push(`低价带取数失败：${String(err?.message ?? err).slice(0, 60)}`);
    }
  }

  if (canShop) {
    // 优先店铺 id（Shopee/Temu 要它），没有才退回卖家名。
    // 没名字没 id 的品跳过，不猜。
    // 2026-12-01 实跑：Shopee 的榜行里卖家在 `buyboxSeller`（shop_name 映射来的），
    // 没有 sellerName / shopId 这两个字段——只认那两个名字，侦察永远"0 个店铺"。
    const sellerOf = (c) =>
      c?.shopId ??
      c?.sellerName ??
      c?.buyboxSeller ??
      c?.shopName ??
      c?.product?.shopId ??
      c?.product?.buyboxSeller ??
      c?.product?.channel?.shopId ??
      c?.product?.channel?.shopName ??
      null;
    const targets = candidates.filter((c) => sellerOf(c) && !c.shopProfile).slice(0, n);
    for (const c of targets) {
      try {
        const s = await adapter.getShopProfile(sellerOf(c));
        if (s) {
          c.shopProfile = s;
          out.shop += 1;
        }
      } catch (err) {
        c.shopProfile = {error: String(err?.message ?? err).slice(0, 80)};
        if (err?.name === 'BudgetExceeded' || err?.quota) {
          out.skipped.push('店铺画像撞到调用上限');
          break;
        }
      }
    }
    if (!targets.length) out.skipped.push('没有带卖家名的品可查店铺画像');
  }

  log?.(
    `侦察：SERP ${out.serp} 个品、低价榜 ${out.lowPrice} 个类目（匹配上 ${out.lowPriceMatched ?? 0} 个）、店铺 ${out.shop} 个${out.skipped.length ? `（${out.skipped.join('；')}）` : ''}`,
  );
  return out;
}
