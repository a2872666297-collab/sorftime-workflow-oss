// data-caliber.mjs — 接口口径速查：哪些 0 是"没采到"、哪几个数是同一个数、哪几项根本不能相加。
//
// 这些口径不能靠人记：人不会每次都读文档，读了也未必在写 adapter 的那一分钟想起来；
// 更糟的是**记错了不报错**——把 TikTok 的 star=0 当"0 星"，品级判定直接误杀新品。
// 所以收进代码：哨兵值给一个统一的归一化函数，统计窗口给一张表，程序自己守。
//
// 三条纪律（与铁律 3「缺数据就写缺/待核，不许补 0」同源）：
//   ① 哨兵值一律归一成 null，展示层写"缺"，绝不写 0；
//   ② 统计窗口不同的平台之间不比绝对值（细则见 comparability.mjs）；
//   ③ 本文件只记**接口行为**，不记行业判断——行业基准在别的 knowledge 文件里。
//
// 时效：接口行为由服务端决定，服务端不改它就不变；改了要在这里留痕并改 AS_OF。

// 2026-12-08 接口行为变化（demo_raw.jsonl 留痕）：Temu 畅销榜（temu_category_request）从 12 月初某天起
// 商品行不再给月销——11-27 三次回包 60 行、12-01 一百零五次回包 2100 行 monthly_sale_count 全部有数；
// 12-08 十一次回包 220 行 monthly_sale_count 全部 = 0，而同一行 cumulative_sale_count 全部 > 0（74000、111000 这类）。
// 榜单前列、几百条评论的品不可能月销真为 0，这个 0 是"没采到"。同期 temu_category_search 的**类目级**
// monthly_sale_count 照常有数（如 687415），只有商品行受影响。判读规则见 SENTINELS 里带 when 的那条。
export const DATA_CALIBER_AS_OF = '2026-12-08';
export const DATA_CALIBER_VERSION = 1;

/**
 * 哨兵值表：这些值不是"量"，是"没这个数"。
 * field 用各平台原始返回里的键名，方便照着 adapter 找。
 *
 * 带条件的哨兵：多数哨兵"字段 = 值"就够了；个别要**看同一行的另一个字段**才能判（比如 Temu 的月销 0
 * 只有在累计销量有数时才是"没给"）。这种规则在条目上写 when（条件）与 via（执行函数名），
 * 归一化走 via 指到的专用函数，normalizeSentinel 对它们不做无条件替换——只看一个值判不了。
 */
export const SENTINELS = Object.freeze([
  {
    platform: 'tiktok',
    field: 'star',
    raw: 0,
    means: '还没有评价（接口文档原话：star / review_count returns 0 when there are no reviews）',
    action: 'null',
    // 2026-11-27 实测：tiktok/product.mjs 早就按哨兵处理了，tiktok/market.mjs 的类目均分没有
    note: '商品层与类目层都要处理，别只处理一层',
  },
  {
    platform: 'walmart',
    field: 'ratings',
    raw: 0,
    means: '还没有评分',
    action: 'null',
    note: '同一份回包里 wfs_fee / weight 回 0 也是"没给"，不是免费、不是无重量',
  },
  {
    platform: 'shopee',
    field: 'ratings',
    raw: 0,
    means: '还没有评分',
    action: 'null',
    note: 'Shopee 的 sales_count 是月销、his_sales_count 是**累计**（不是年度）',
  },
  {
    platform: 'temu',
    field: 'star',
    raw: 0,
    means: '还没有评分',
    action: 'null',
    note: 'wfs_fee / weight 同 Walmart，回 0 = 没给',
  },
  {
    platform: 'temu',
    field: 'monthly_sale_count',
    raw: 0,
    // 带条件的哨兵：要**看同一行的 cumulative_sale_count**才能判，normalizeSentinel 管不了它，
    // 归一化统一走 temuProductMonthlySales（表里留条目是为了让自检与文档有个地方说清这件事）。
    // 2026-12-08 留痕：畅销榜商品行从 12 月初起月销全部回 0、累计销量照常有数（见文件头），类目级月销不受影响。
    when: '同一行的 cumulative_sale_count > 0（累计也没数的 0 是"真一件没卖"，保留 0）',
    via: 'temuProductMonthlySales',
    means: '平台这轮没给月销（12 月初之前畅销榜月销是有数的），不是"一个月卖了 0 件"',
    action: 'null',
    note: '月销当"没采到"，月销线判不了；不许拿"累计销量 ÷ 上架月数"去推月销冒充接口字段。单品详情（temu_product_request）这个字段另有数，可拿来补',
  },
  {
    platform: 'amazon',
    field: 'ratings',
    raw: 0,
    means: '还没有评分',
    action: 'null',
    note: '评论数可以真的是 0（新品），评分不行——0 分不是真实观测',
  },
  {
    platform: 'ali1688',
    field: 'score',
    raw: 0,
    means: '还没有评分',
    action: 'null',
    note: '1688 的报价是相似品挂牌，拿样前只当成本数量级',
  },
]);

/**
 * 月销 / 类目口径：**同一个词在六个平台是六种统计窗口**。
 * 跨平台比绝对值 = 造数（细则见 comparability.mjs 的 demand 一项）。
 */
export const SALES_WINDOWS = Object.freeze({
  amazon: '整类目统计（category_report 是平台直供的类目口径），T-2 才有数，查当天必空',
  walmart: 'Top-100 窗口（一次回全部；没有上架日期）',
  temu: 'Top-100 窗口',
  tiktok: 'Top-300 窗口（商品来自多少个店铺 = shop_count）',
  shopee: '近 30 天滚动销量',
  ali1688: '无月销概念，只有累计成交',
  mercado: '上架以来累计销量，**不是月销**',
});

/**
 * 不能按时间相加 / 相减的量。
 * rollingLookbackDays 是每个点自身覆盖的天数；>1 就说明相邻点互相重叠。
 */
export const NOT_SUMMABLE = Object.freeze([
  {
    platform: 'shopee',
    field: 'sale_count_trend',
    rollingLookbackDays: 30,
    why: '每个点是"该日往前 30 天"的滚动销量，相邻两天重叠 29 天；按月求和会重复计数',
    doInstead: '月销量 = 累计销量（his_sales_count 的日点）在"当月最后一个点 − 上月最后一个点"',
    // 已实现：platforms/shopee/trend.mjs 的 monthlySalesFromTrend
  },
  {
    platform: 'shopee',
    field: 'sale_count_trend（拿去算同比）',
    rollingLookbackDays: 30,
    why: '滚动窗口的同比要先对齐窗口边界，直接拿两个日点比会把月末月初的错位算进增幅里',
    doInstead: '先用累计销量差算月销，再比两个整月',
  },
]);

/**
 * 同一个数被当成三个指标返回的情况：看着像三个独立证据，其实是一个。
 */
export const SHARED_FIELDS = Object.freeze([
  {
    platform: 'amazon',
    fields: ['top3_product_sales_share', 'top3_brand_sales_share', 'top3_seller_sales_share'],
    // 2026-11-27 杯垫类目实测：三个字段都回 24.41
    what: '这三项在 category_report 里会回同一个数',
    doInstead: '只当"集中度"用一个，不要写成"产品/品牌/卖家三方都高度集中"——那是同一个证据说三遍',
  },
]);

/** 平台没有的口子：写成"没有这个数据"，不许拿别的平台顶上。keys 是英文键名，供 caliberCaveats 匹配 */
export const NO_SUCH_DATA = Object.freeze([
  {
    platform: 'temu|tiktok|shopee',
    field: '关键词搜索量 / CPC',
    keys: ['searchVolume', 'cpc', 'keyword', 'search_volume'],
    what: '统一端 keyword_extends 传这三个平台的 site 会被忽略，返回逐字相同的亚马逊数字',
    doInstead: '这三个平台没有关键词口子；把亚马逊数字标成它们的 = 造假',
  },
  {
    platform: 'walmart',
    field: '上架日期 / 变体销量结构',
    keys: ['onlineDate', 'launchDate', 'variation', 'variationSales'],
    what: 'Walmart 不给上架日期；变体接口回的是日销序列，不是逐变体明细',
    doInstead: '趋势只能看当前销量；变体结构看不到，别拿日销序列冒充',
  },
  {
    platform: 'temu',
    field: '趋势接口',
    keys: ['trend', 'growth', 'takeoff'],
    what: '没有趋势口子',
    doInstead: '只看当前月销（55 号已按这个口径写）',
  },
  {
    platform: 'amazon',
    field: '复购 / 店铺漏斗',
    keys: ['repurchase', 'funnel', 'impression', 'addToCart'],
    what: '类目与商品接口没有复购字段；也没有曝光→点击→加购→下单的店铺数据',
    doInstead: '复购只能拿评论原声当线索；漏斗只能看卖家自己后台的报表',
  },
]);

const byPlatformField = new Map(SENTINELS.map((s) => [`${s.platform}|${s.field}`, s]));

/**
 * 把哨兵值归一成 null。
 * @param {string} platform
 * @param {string} field 原始返回里的键名（star / ratings / score / wfs_fee / weight …）
 * @param {any} value
 * @returns {{value: number|null, wasSentinel: boolean, note: string|null}}
 */
export function normalizeSentinel(platform, field, value) {
  const n =
    typeof value === 'number'
      ? value
      : Number.isFinite(Number(value)) && value !== '' && value !== null
        ? Number(value)
        : null;
  if (n === null) return {value: null, wasSentinel: false, note: null};
  const rule = byPlatformField.get(`${String(platform).toLowerCase()}|${field}`);
  // 带条件的哨兵（有 when 的）不能只凭一个值下判，走它 via 指到的专用函数；这里故意不替换
  if (rule && !rule.when && n === rule.raw) {
    return {value: null, wasSentinel: true, note: `${platform}.${field}=${rule.raw} 是哨兵：${rule.means}`};
  }
  return {value: n, wasSentinel: false, note: null};
}

/**
 * 评分的专用入口：**0 分不是真实观测，是"还没人评"**。
 * 评分直接进品级判定的硬线（低于 4.0 不做的），漏一个哨兵就误杀一批新品。
 *
 * 所以判定不看平台名：**任何平台的 ≤0 评分都读成"缺"**——没有哪个平台会真的给出 0 星。
 * 平台参数只用来在 note 里说清是哪条规则命中的；未知平台也照样归一。
 */
export function starOf(platform, value) {
  const n =
    typeof value === 'number'
      ? value
      : Number.isFinite(Number(value)) && value !== '' && value !== null
        ? Number(value)
        : null;
  if (n === null) return null;
  return n > 0 ? n : null;
}

/** 带条件的哨兵在这里登记执行函数，自检拿它核对 SENTINELS 条目上的 via 写没写对 */
const CONDITIONAL_SENTINEL_FNS = Object.freeze({temuProductMonthlySales: true});

/**
 * Temu 商品行月销（2026-12-08，带条件的哨兵，见 SENTINELS 里 monthly_sale_count 那条）：
 * 月销 = 0 且同一行累计销量有数 → 回 null（平台没给月销），不当真 0——
 * 真把 0 当 0，品级判定会把整榜判成"月销低于下限、不做"（12-08 日常跑 140 个品全灭就是这么来的）。
 * 累计也是 0（真一件没卖）或累计没数（判不了条件）的，月销 0 保留为 0。
 * @param {number|string|null} monthly 原始 monthly_sale_count（或映射后的 salesMonthly，旧缓存里存的 0 也能修）
 * @param {number|string|null} cumulative 同一行的 cumulative_sale_count（或映射后的 salesCumulative）
 * @returns {number|null}
 */
export function temuProductMonthlySales(monthly, cumulative) {
  const toNum = (v) =>
    typeof v === 'number'
      ? Number.isFinite(v)
        ? v
        : null
      : Number.isFinite(Number(v)) && v !== '' && v !== null
        ? Number(v)
        : null;
  const m = toNum(monthly);
  if (m === null) return null;
  if (m !== 0) return m;
  const c = toNum(cumulative);
  return c !== null && c > 0 ? null : 0;
}

/** 这个平台的月销是什么口径（写进报告的"口径说明"用） */
export const salesCaliberOf = (platform) => SALES_WINDOWS[String(platform).toLowerCase()] ?? null;

/** 这一项能不能按月相加；能就返回 true，不能返回规则本身（调用方要把 doInstead 带进结论） */
export function summableByMonth(platform, field) {
  const hit = NOT_SUMMABLE.find(
    (r) => r.platform === String(platform).toLowerCase() && String(field).startsWith(r.field.split('（')[0]),
  );
  return hit ? {ok: false, ...hit} : {ok: true};
}

/** 写结论前要带上的口径提醒：平台没有口子 / 同一个数被当三个用 */
export function caliberCaveats(platform, fields = []) {
  const p = String(platform ?? '').toLowerCase();
  const keys = fields.map((f) => String(f).toLowerCase());
  const hit = (tokens) => keys.some((k) => tokens.some((t) => k.includes(String(t).toLowerCase())));
  const out = [];
  const window = salesCaliberOf(p);
  if (window) out.push(`月销口径：${window}`);
  for (const r of NO_SUCH_DATA) {
    if (r.platform.split('|').includes(p) && hit(r.keys)) out.push(`${r.field}：${r.what}。${r.doInstead}`);
  }
  for (const r of SHARED_FIELDS) {
    if (r.platform === p && hit(r.fields)) out.push(`${r.what}。${r.doInstead}`);
  }
  return out;
}

/** 自检：结构完整、平台名不自造、哨兵规则有出处 */
export function dataCaliberAudit() {
  const problems = [];
  const platforms = new Set(Object.keys(SALES_WINDOWS));
  for (const s of SENTINELS) {
    if (!platforms.has(s.platform)) problems.push(`哨兵规则指向未知平台：${s.platform}`);
    if (!s.means) problems.push(`${s.platform}.${s.field} 没写"这个值是什么意思"`);
    if (s.action !== 'null') problems.push(`${s.platform}.${s.field} 的处置不是 null（本文件只支持归一成 null）`);
    // 带条件的哨兵：条件、执行函数一个都不能少；normalizeSentinel 对它们不做无条件替换
    if (s.when && !CONDITIONAL_SENTINEL_FNS[s.via])
      problems.push(`${s.platform}.${s.field} 是带条件的哨兵，但 via 没指到已登记的执行函数`);
    if (!s.when && s.via) problems.push(`${s.platform}.${s.field} 写了 via 却没写 when（无条件的哨兵不需要专用函数）`);
  }
  for (const r of NOT_SUMMABLE) {
    if (!platforms.has(r.platform)) problems.push(`不可相加规则指向未知平台：${r.platform}`);
    if (!(r.rollingLookbackDays > 1)) problems.push(`${r.platform}.${r.field} 的滚动窗口不是多天，那它其实可以相加`);
    if (!r.doInstead) problems.push(`${r.platform}.${r.field} 只说不能干什么，没说该干什么`);
  }
  for (const r of SHARED_FIELDS) {
    if (!platforms.has(r.platform)) problems.push(`同值字段规则指向未知平台：${r.platform}`);
  }
  return {
    ok: problems.length === 0,
    problems,
    asOf: DATA_CALIBER_AS_OF,
    count: SENTINELS.length + NOT_SUMMABLE.length + SHARED_FIELDS.length + NO_SUCH_DATA.length,
  };
}
