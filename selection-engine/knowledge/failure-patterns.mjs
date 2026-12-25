// failure-patterns.mjs — 信号 → 归因 → 要验什么（2026-11-27 建）
//
// 为什么这个文件：
//   程序能算出"月销 800、评论 12"，但读不出"这是新品潮还是刷单"。
//   老运营看到这组数会立刻想到三种可能，然后去看上架时间——这一步以前全靠 agent 现场发挥，
//   现在把它固化成规则表，程序命中就打标，报告里直接给出归因方向。
//
// ⚠️ 三条铁律，写这个文件时反复守：
//
//   1. **归因不是结论。** 每条都带 confidence，并且必须给出 verify（要再查什么）。
//      看到"月销高评论少"就说人家刷单，是这行最容易犯的错——它可能只是新品上架三周。
//   2. **一条信号经常对应多个原因。** 销量断崖有五种解释，不许只挑一种写进报告。
//      所以 trigger 命中后，同一组信号下的其他解释必须一起列出来（见 explainPatterns 的 grouping）。
//   3. **不参与否决。** 本文件只进报告的"怎么读这些数"一节，绝不进 stop。
//      真正的一票否决在 category-rules + product-rules；这里是解释层，不是裁决层。
//
// 来源级别（confidence 字段）：
//   'data-logic'      = 数学上穷尽。例：评论少还月销高，只能是"上架不久"或"销量不真实"两种，没有第三种。
//   'common-practice' = 行业普遍经验，多方这么讲，但没有官方数据能证明因果。
//   'hypothesis'      = 只能当假设，必须验完才能用。**报告里必须写成"可能是"，不许写成"是"。**

export const FAILURE_PATTERNS_VERSION = '2026-11-27.1';
/** 上次核对外部来源的日期。程序据此判断是否过期（见 knowledge/freshness.mjs），复核后必须改。 */
export const FAILURE_PATTERNS_AS_OF = '2026-11-27';
/**
 * @typedef {object} Pattern
 * @property {string} id
 * @property {string} group          同组信号共享一组解释；命中任一即列全组（防"只挑一种说"）
 * @property {string} signal         人话：什么数触发了
 * @property {(c: MapContext) => boolean} trigger
 * @property {string} reading        这大概率是什么（人话）
 * @property {string} verify         要再查什么才能确认
 * @property {'进'|'慎'|'改良'|'换'} lean  倾向
 * @property {'data-logic'|'common-practice'|'hypothesis'} confidence
 * @property {string} [caveat]
 */

/** @typedef {{[k: string]: any}} MapContext */

export const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** 每评论对应多少销量：越大越反常。retail 经验值：评论率约 1–3%（即 1 条评论对 30–100 件销量） */
export function salesPerReview(c) {
  const s = num(c.salesMonthly);
  const r = num(c.reviewCount);
  if (s === null || r === null) return null;
  if (r === 0) return s > 0 ? Infinity : null;
  return s / r;
}
export const PATTERNS = Object.freeze([
  // ─────────── 组 1：销量与评论倒挂 ───────────
  {
    id: 'high_sales_low_review',
    group: 'sales_review_gap',
    signal: '月销不低，但评论数很少（每评论对应销量远高于 1–3% 的正常评论率）',
    trigger: (c) => {
      const r = salesPerReview(c);
      return r !== null && r > 150 && num(c.salesMonthly) >= 100;
    },
    reading: '只有两种可能：①上架时间短，评论还没攒起来；②销量不真实（刷单/站外冲量/变体合并蹭评论）。没有第三种。',
    verify: '查上架月数：<6 个月且评论在增长 → 新品潮；≥12 个月还这样 → 查变体是不是合并了老链接的评论。',
    lean: '慎',
    confidence: 'data-logic',
    caveat: '新手最容易在这里下"刷单"结论。它可能就是个正常新品。',
  },
  {
    id: 'low_star_high_sales',
    group: 'sales_review_gap',
    signal: '评分低于 4.0，但月销依然不低',
    trigger: (c) => num(c.star) !== null && c.star < 4 && num(c.salesMonthly) >= 150,
    reading: '需求是真的，产品是烂的。买家没得选才买——这是改良机会的典型形态，不是雷。',
    verify: '拉差评看主题：集中在尺寸/材质/装配哪一类。集中的那一类就是你的改良点。',
    lean: '改良',
    confidence: 'common-practice',
    caveat: '例外：刚需消耗品（垃圾袋、电池）买家对品质不敏感，低分也能卖，改良带不来溢价。',
  },
  {
    id: 'high_review_low_sales',
    group: 'sales_review_gap',
    signal: '评论几百上千条，但月销很低',
    trigger: (c) =>
      num(c.reviewCount) !== null && c.reviewCount >= 500 && num(c.salesMonthly) !== null && c.salesMonthly < 150,
    reading: '老链接在衰退。可能是被新品替代、断货掉排名、或者这个品本身就小众。',
    verify: '看销量走势：持续下滑 → 衰退；断崖后横盘 → 断货掉排名，对手可能也没接住。',
    lean: '换',
    confidence: 'common-practice',
  },

  // ─────────── 组 2：销量突然变化 ───────────
  {
    id: 'sales_cliff',
    group: 'sales_shift',
    signal: '月销出现断崖式下跌（近 3 月比前 3 月腰斩以上）',
    trigger: (c) => (num(c.growthPct) !== null ? c.growthPct <= -50 : false),
    reading: '五种解释，不下结论：①断货；②被跟卖/低价抢走；③降价战打崩了价格带；④季节性淡季；⑤链接被限流/下架。',
    verify: '看当前库存与在售状态、看同款是否出现低价新链接、看去年同期走势是不是也这样。',
    lean: '慎',
    confidence: 'hypothesis',
    caveat: '季节性类目的一定要对比去年同期，否则会把正常淡季当崩盘。',
  },
  {
    id: 'sales_spike',
    group: 'sales_shift',
    signal: '月销突然暴涨（近 3 月比前 3 月翻倍以上）',
    trigger: (c) => (num(c.growthPct) !== null ? c.growthPct >= 100 : false),
    reading: '三种解释：①达人/站外带了一波；②旺季；③刷单冲排名。',
    verify: '看评论增长曲线是否同步；看 TikTok/社媒是否有对应视频；看是否刚好在旺季月份。',
    lean: '慎',
    confidence: 'hypothesis',
  },
  {
    id: 'new_entry_fast_rank',
    group: 'sales_shift',
    signal: '上架不到 6 个月就冲进类目头部',
    trigger: (c) =>
      num(c.ageMonths) !== null && c.ageMonths <= 6 && num(c.rankInMarket) !== null && c.rankInMarket <= 20,
    reading: '新品起量快。要么产品对路，要么有站外/达人推力。这类品的护城河通常不深——别人也能复制。',
    verify: '查流量词结构：如果自然排名很差、全靠广告或达人，说明需求被外力催出来的。',
    lean: '慎',
    confidence: 'common-practice',
  },
  {
    id: 'old_link_still_top',
    group: 'sales_shift',
    signal: '上架两年以上，还在类目头部',
    trigger: (c) =>
      num(c.ageMonths) !== null && c.ageMonths >= 24 && num(c.rankInMarket) !== null && c.rankInMarket <= 30,
    reading: '真需求，经得住时间。这种品的竞争通常也不温柔——评论墙、品牌认知、供应链成本都堆得很厚。',
    verify: '看评论数与评分的分布，判断它的墙有多厚；看有没有低价新链接在蚕食。',
    lean: '慎',
    confidence: 'common-practice',
  },

  // ─────────── 组 3：价格带结构 ───────────
  {
    id: 'narrow_price_band',
    group: 'price_structure',
    signal: '类目价格带极窄（头部品的价格都挤在一个小区间里）',
    trigger: (c) => {
      const lo = num(c.priceP10);
      const hi = num(c.priceP90);
      if (lo === null || hi === null || lo <= 0) return false;
      return hi / lo < 1.5;
    },
    reading: '价格战已经打完了，全类目焊在一个价位上。进去只能在同一个价位抢，没有溢价空间。',
    verify: '看有没有人靠差异化（套装/材质/尺寸）跳出这个价带还卖得动。',
    lean: '换',
    confidence: 'common-practice',
  },
  {
    id: 'wide_price_band',
    group: 'price_structure',
    signal: '类目价格带很宽（头部品从低价到高价都有）',
    trigger: (c) => {
      const lo = num(c.priceP10);
      const hi = num(c.priceP90);
      if (lo === null || hi === null || lo <= 0) return false;
      return hi / lo >= 3;
    },
    reading: '市场分层了，有低价走量也有高价溢价。对新手是好消息——能从低端切进去，再往上做。',
    verify: '看高价品靠什么撑住溢价（品牌/材质/套装），确认你是不是做得到同样的事。',
    lean: '进',
    confidence: 'common-practice',
  },
  {
    id: 'price_floor_race',
    group: 'price_structure',
    signal: '低价段集中了大量高销量品',
    trigger: (c) =>
      num(c.priceMedian) !== null &&
      num(c.avgPrice) !== null &&
      c.priceMedian < c.avgPrice * 0.6 &&
      num(c.marketSales) >= 5000,
    reading: '走量靠低价。这个类目的买家对价格敏感，毛利空间会被不断压。',
    verify: '算低价段的单件经济：低售价能不能覆盖 FBA + 广告，算不下来就是死路。',
    lean: '慎',
    confidence: 'common-practice',
  },

  // ─────────── 组 4：竞争结构 ───────────
  {
    id: 'brand_locked',
    group: 'competition',
    signal: 'Top3 品牌占了类目大半销量',
    trigger: (c) => num(c.top3BrandShare) !== null && c.top3BrandShare >= 60,
    reading: '被焊死了。品牌认知 + 评论墙 + 供应链成本，三样一起挡。新手进去基本是陪跑。',
    verify: '看剩下 40% 是谁在吃、有没有白牌在中间活着。有的话说明还有缝。',
    lean: '换',
    confidence: 'common-practice',
  },
  {
    id: 'fragmented_market',
    group: 'competition',
    signal: 'Top3 品牌份额低，品牌数多且分散',
    trigger: (c) =>
      num(c.top3BrandShare) !== null && c.top3BrandShare < 30 && num(c.brandCount) !== null && c.brandCount >= 30,
    reading: '碎片市场。容易进，但也容易被别人同样容易地打进来——价格战风险高，难做长期。',
    verify: '看头部有没有稳定赚到钱的（能守住排名 12 个月以上的），有就说明碎片里也有壁垒。',
    lean: '慎',
    confidence: 'common-practice',
  },
  {
    id: 'amazon_owned_heavy',
    group: 'competition',
    signal: '亚马逊自营占了一定份额',
    trigger: (c) => num(c.amazonOwnedShare) !== null && c.amazonOwnedShare >= 5,
    reading: '自营位小卖家抢不到。价格、流量位置、Buy Box 都不在你手上。',
    verify: '看自营品是哪些子类，避开它们的正面战场去别的细分。',
    lean: '慎',
    confidence: 'common-practice',
  },
  {
    id: 'china_seller_dominant',
    group: 'competition',
    signal: '中国卖家占比极高',
    trigger: (c) => num(c.chinaSellerShare) !== null && c.chinaSellerShare >= 90,
    reading: '纯内卷市场。同质化 + 价格战是标配，最后比的是谁能亏得起。',
    verify: '看有没有靠品牌或专利跳出内卷的例外。一般是少数。',
    lean: '换',
    confidence: 'common-practice',
  },
  {
    id: 'mixed_seller_base',
    group: 'competition',
    signal: '中国卖家与本土卖家大致各占一半',
    trigger: (c) => num(c.chinaSellerShare) !== null && c.chinaSellerShare >= 30 && c.chinaSellerShare <= 70,
    reading: '说明这个品还有差异化空间——本土卖家能站住，是因为不是纯拼价格。',
    verify: '看本土卖家靠什么站住（设计/品牌/售后/合规），你能不能复制。',
    lean: '进',
    confidence: 'common-practice',
  },

  // ─────────── 组 5：需求真实性 ───────────
  {
    id: 'thin_long_tail',
    group: 'demand',
    signal: '类目月销看着不小，但销量高度集中在头部，Top100 之外几乎没量',
    trigger: (c) =>
      num(c.top3ProductShare) !== null &&
      c.top3ProductShare >= 50 &&
      num(c.marketSales) !== null &&
      c.marketSales >= 10000,
    reading: '要么是刚需标品（头部吃掉了大部分），要么是假体量。长尾进去拿不到量。',
    verify: '看第 50–100 名的月销：低于 50 就基本没量可分。',
    lean: '慎',
    confidence: 'hypothesis',
  },
  {
    id: 'no_new_entrants',
    group: 'demand',
    signal: '类目新品占比很低',
    trigger: (c) => num(c.newShare) !== null && c.newShare < 5,
    reading: '两种解释：①壁垒高，新人进不来；②市场在死，没人愿意进。',
    verify: '看头部是不是老链接、销量是否下滑。老链接 + 销量稳 = 壁垒；销量跌 = 市场在退。',
    lean: '慎',
    confidence: 'hypothesis',
  },
  {
    id: 'high_new_share',
    group: 'demand',
    signal: '类目新品占比很高',
    trigger: (c) => num(c.newShare) !== null && c.newShare >= 30,
    reading: '洗牌期。新人不断涌进来，说明市场还开着门——但也说明门槛低，容易被后来者打。',
    verify: '看新品的存活率：上架 6 个月还能在榜上的有多少。',
    lean: '进',
    confidence: 'common-practice',
  },

  // ─────────── 组 6：广告经济性 ───────────
  {
    id: 'expensive_traffic',
    group: 'ads',
    signal: 'CPC 高、转化率一般，每个订单的广告费很高',
    trigger: (c) => {
      const cpc = num(c.cpc);
      const cvr = num(c.purchaseCvr);
      const price = num(c.price);
      if (cpc === null || cvr === null || price === null || cvr <= 0) return false;
      return cpc / (cvr / 100) / price > 0.5;
    },
    reading: '每单广告费超过售价一半，这个类目靠广告打是跑不通账的。',
    verify: '看头部是不是靠自然流量（自然排名很稳、流量词多）。是的话说明进来了可以省广告。',
    lean: '慎',
    confidence: 'data-logic',
    caveat: '这是按大词算的。实际投长尾 CPC 会低很多，所以只能当"类目整体贵"的提示。',
  },
  {
    id: 'ad_supported_category',
    group: 'ads',
    signal: '头部对手在大量投词',
    trigger: (c) => num(c.topAdKeywordCount) !== null && c.topAdKeywordCount >= 30,
    reading: '这个类目靠广告撑位。进去就得跟着烧钱，自然位很难白拿。',
    verify: '算自己的广告可投性：毛利率能不能覆盖隐含 ACOS。算不下来就别进。',
    lean: '慎',
    confidence: 'common-practice',
  },
  {
    id: 'rank_swing',
    group: 'ads',
    signal: '对手自然排名上下摆动很大',
    trigger: (c) => num(c.rankSwing) !== null && c.rankSwing > 15,
    reading: '排名靠广告顶着，广告一停就掉。说明自然权重不稳——这对新进入者其实是好消息。',
    verify: '看它的自然位和广告位比例。广告位为主 = 位置可以买。',
    lean: '进',
    confidence: 'common-practice',
  },

  // ─────────── 组 7：履约与物理属性 ───────────
  {
    id: 'heavy_low_price',
    group: 'fulfillment',
    signal: '重量大但售价低',
    trigger: (c) => num(c.weightKg) !== null && c.weightKg >= 1.5 && num(c.price) !== null && c.price < 25,
    reading: '运费吃掉利润。FBA 配送费按重量算，重货低价几乎是必亏。',
    verify:
      '按官方 FBA 规则算实际配送费，跟售价比。15–25% 是常见区间，超 25% 要重新看定价，超 30% 基本不适合走 FBA（口径见 fulfillment-economics.mjs）。',
    lean: '换',
    confidence: 'data-logic',
  },
  {
    id: 'fragile_high_return',
    group: 'fulfillment',
    signal: '类目退货率高，且差评里有破损/损坏主题',
    trigger: (c) =>
      num(c.returnRate) !== null &&
      c.returnRate >= 10 &&
      (c.reviewThemes ?? []).some((t) => /broken|damaged|crack|leak/i.test(t)),
    reading: '易碎 + 破损退货 = 每单真实成本被低估。退货一次吃掉好几单利润。',
    verify: '看退货是否可再售（可再售率低就纯亏），看包装能不能改。',
    lean: '慎',
    confidence: 'common-practice',
  },

  // ─────────── 组 8：差评主题（有评论证据时才判） ───────────
  {
    id: 'fit_issue',
    group: 'review_themes',
    signal: '差评集中在尺寸/适配不符',
    trigger: (c) => (c.reviewThemes ?? []).some((t) => /size|fit|too small|too large|doesn'?t fit/i.test(t)),
    reading: '尺码表或规格描述的问题，不是产品本身烂。改图片和尺码表就能拉回一部分。',
    verify: '看差评里说的是"跟描述不符"还是"产品本身不行"。前者可救，后者要改产品。',
    lean: '改良',
    confidence: 'common-practice',
  },
  {
    id: 'expectation_gap',
    group: 'review_themes',
    signal: '差评集中在"和图片/描述不符"',
    trigger: (c) =>
      (c.reviewThemes ?? []).some((t) => /not as (pictured|described|shown)|smaller than|cheap looking/i.test(t)),
    reading: '买家期望被 listing 抬太高了。这不是产品问题，是文案和图片的问题。',
    verify: '看主图是否过度美化。修图 + 加实际尺寸图，通常能把退货拉下来。',
    lean: '改良',
    confidence: 'common-practice',
  },
  {
    id: 'durability_complaint',
    group: 'review_themes',
    signal: '差评集中在"很快就坏/用几次就废"',
    trigger: (c) =>
      (c.reviewThemes ?? []).some((t) => /broke|stopped working|fell apart|cheaply made|poor quality/i.test(t)),
    reading: '供应链问题。这个能靠换供应商解决，但也是**最难长期守住**的改良——你能改，别人也能改。',
    verify: '看差评比例。少量是个案，15% 以上是系统性问题，那就说明现有供应普遍不行。',
    lean: '改良',
    confidence: 'common-practice',
  },
]);

/** 同组信号：命中任一，全组解释都要列出来，防止"只挑一种说" */
export function explainPatterns(context = {}) {
  const ctx = context ?? {};
  const hitIds = new Set();
  const hits = [];
  for (const p of PATTERNS) {
    let ok;
    try {
      ok = Boolean(p.trigger(ctx));
    } catch {
      ok = false; // 数据残缺时触发器抛错 = 不命中，不当成命中
    }
    if (!ok) continue;
    hitIds.add(p.id);
    hits.push({...p, trigger: undefined});
  }
  // 补齐同组：把没命中的同组解释也带上（标注 asAlternative）
  const groups = new Set(hits.map((h) => h.group));
  const alternatives = PATTERNS.filter((p) => groups.has(p.group) && !hitIds.has(p.id)).map((p) => ({
    ...p,
    trigger: undefined,
    asAlternative: true,
  }));
  return {hits, alternatives};
}
/** 分组的中文名：报告里不许出现 sales_review_gap 这种 id，运营看不懂 */
export const GROUP_LABELS = Object.freeze({
  sales_review_gap: '销量与评论倒挂',
  sales_shift: '销量突变',
  price_structure: '价格带结构',
  competition: '竞争结构',
  demand: '需求真实性',
  ads: '广告经济性',
  fulfillment: '履约与物理属性',
  review_themes: '差评主题',
});
/**
 * 把 explainPatterns 的结果压成几条人能读的句子。
 * 纪律：每条都带 confidence 与"要验什么"，不许只给结论。
 */
export function renderPatternNotes({hits = [], alternatives = []} = {}) {
  const lines = [];
  for (const h of hits) {
    const conf =
      h.confidence === 'data-logic' ? '逻辑必然' : h.confidence === 'common-practice' ? '行业经验' : '仅假设';
    lines.push(`【${h.signal}】${h.reading}（${conf}）→ 要验：${h.verify}`);
    if (h.caveat) lines.push(`   ↳ 注意：${h.caveat}`);
  }
  // 同组其他"现象"也要点出来。注意语义：这不是"同一个信号的其他解释"，
  // 而是"这个类目里还有别的现象值得一起排除"——2026-11-27 改过一次措辞，
  // 原来写"其他可能"会被读成同一信号的多解，是错的。
  const byGroup = new Map();
  for (const a of alternatives) {
    if (!byGroup.has(a.group)) byGroup.set(a.group, []);
    byGroup.get(a.group).push(a.signal);
  }
  for (const [group, signals] of byGroup) {
    lines.push(`【${GROUP_LABELS[group] ?? group}·同组其他现象，一起排除】${signals.join('；')}`);
  }
  return lines;
}
/** 审计入口：测试用它保证每条规则都齐活，且"逻辑必然"级不会被滥用。 */
export function failurePatternAudit() {
  return {
    version: FAILURE_PATTERNS_VERSION,
    count: PATTERNS.length,
    groups: [...new Set(PATTERNS.map((p) => p.group))],
    byConfidence: {
      'data-logic': PATTERNS.filter((p) => p.confidence === 'data-logic').length,
      'common-practice': PATTERNS.filter((p) => p.confidence === 'common-practice').length,
      hypothesis: PATTERNS.filter((p) => p.confidence === 'hypothesis').length,
    },
    patterns: PATTERNS.map((p) => ({id: p.id, group: p.group, lean: p.lean, confidence: p.confidence})),
  };
}
