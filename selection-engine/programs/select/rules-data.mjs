// rules-data.mjs — 选品规则的数据与基础标量工具（2026-12-18 由 rules.mjs 按语义拆出，F-008 文件规模治理）。
// 纯数据/常量/命名与数值基础函数，不依赖 select 下其它规则模块。
import {americanize} from './category-rules.mjs';

/** 榜单每页条数（亚马逊隐赚榜/月销榜都是 20 条一页；别的平台由适配器自己报 pageSize） */
export const PAGE_SIZE = 20;
/**
 * 收窄条件。全部在看过全貌之后才用，每条写明出处；一条都不作为取数参数。
 * 市场级出处：《选品判据-中小卖家》售价带 15–40、月销 ≥3000、Top3 品牌 ≤45%、自营 ≤5%、退货率 ≤5%、
 *             类目平均评论 ≤500；《选品方法论》垄断系数 <30% 可进入、新品占比 >10%、排除清单"中国卖家 >90%"。
 * 品级出处：《选品判据》售价带与评论门槛 ≤500；《隐赚指数》页 月销量 300–3000、评价数量 <300 新手友好、评分 ≥4.0。
 *
 * 品级月销下限 100：300 是按《隐赚指数》页判据设的自定门槛，降到 100 只是去掉估算噪声。
 * 实测校正（2026-11-26，7 个类目、隐赚榜 2 页×3 词）：榜内月销中位 99–216，≥300 的占 4%–37% 不等，
 * 但去重后池子深（每类目 54–116 个），按硬线仍能过 100 条/7 类目——所以不能再说"隐赚榜天然是低月销池子"。
 * 月销上限 3000 只标不否决——超过 3000 是红海，不是不能做。
 */
export const NARROW = Object.freeze({
  market: Object.freeze({
    priceMin: 15,
    priceMax: 40,
    monthlySalesMin: 3000,
    top3BrandMax: 45,
    top3ProductMax: 30,
    amazonOwnedMax: 5,
    returnRateMax: 5,
    avgReviewMax: 500,
    chinaSellerMax: 90,
    newShareMin: 10,
    // 进入余量下限（%）：评论 ≤reviewCap 的品能分到多少类目月销。
    // 2026-11-27 新增，**默认 null = 不参与裁决**：档位线只在 13 个类目样本上取过，
    // 还不能拿它一票否决一个类目。预想要硬卡就设这个值。
    headroomMin: null,
  }),
  // revenueMin：月销售额下限（售价 × 月销）。件数跨价格带没法比，钱才能比——
  // 2026-11-26 加：$17 卖 100 件只有 $1,700/月，$40 卖 100 件是 $4,000/月，同一道件数门槛对前者太松、对后者太紧。
  // fulfillmentShareMax：履约费占售价上限（亚马逊是 FBA 配送费）；weightKgMin/Max、ageMonthsMin/Max 默认不设，由预设开（轻小件/重大件/新品/老品）
  product: Object.freeze({
    priceMin: 15,
    priceMax: 40,
    reviewMax: 500,
    reviewComfort: 300,
    salesMin: 100,
    salesMax: 3000,
    revenueMin: 3000,
    starMin: 4,
    fulfillmentShareMax: 0.3,
    weightKgMin: null,
    weightKgMax: null,
    ageMonthsMin: null,
    ageMonthsMax: null,
    excludeBranded: false,
  }),
});
/** 判据"法规/危险品"的可枚举集合，按类目名做规则初筛。命中只标"禁区待人工确认"，不替人下结论 */
export const REGULATED = Object.freeze([
  ['儿童用品', /\b(kids?|children|child|baby|babies|infant|toddler|toys?|nursery|teether|pacifier)\b/i],
  ['美妆外用', /\b(beauty|cosmetics?|makeup|skincare|serum|lotions?|shampoos?|soaps?|sunscreen|perfume|deodorant)\b/i],
  [
    '食品',
    /\b(food|snacks?|candy|chocolate|beverages?|coffee|tea|supplements?|vitamins?|spice(?!\s+(?:racks?|organizers?|organisers?|holders?|shelves?|shelf|stands?|caddies?|trays?)\b)|sauce|honey)\b/i,
  ],
  ['液体', /\b(liquids?|sprays?|oils?|gels?)\b/i],
  ['刃具', /\b(knife|knives|blades?|sword|dagger)\b/i],
  [
    '带电认证',
    /\b(batter(y|ies)|chargers?|heaters?|heating|lamps?|lighting|lights?|electrical|electric|adapters?|plugs?|welders?)\b/i,
  ],
  // 2026-12-03 与 category-rules.mjs 对齐：不裸拦 plant，避免把 Plant Stands / Plant Hangers 误杀成活体植物
  ['活体', /\b(live\s+plants?|live\s+animals?|houseplants?|seeds?|bulbs?)\b/i],
  ['隐私合规', /\b(cameras?|recorders?|surveillance|alarms?|detectors?)\b/i],
]);
export const isMissing = (v) => v === null || v === undefined || Number.isNaN(v);
/** "给了数"才是数：只认有限数字和非空数字串。null、空串、纯空格、布尔、数组、对象都算没给（Number(null)、Number('  ')、Number([]) 都是 0，不能拿 Number(x) 判"给没给"） */
export const givenNumber = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
export const round = (v, n = 1) => (isMissing(v) ? null : Math.round(v * 10 ** n) / 10 ** n);
/** 关键词搜索量：归一化键 searchVolume；亚马逊原始键 searchVolume30d */
export const volumeOf = (k) =>
  !isMissing(k?.searchVolume) ? k.searchVolume : !isMissing(k?.searchVolume30d) ? k.searchVolume30d : null;

/** 价格、评分：0 和负数是"没采到"，不是真实的 0 */
export const pos = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
/** 评论数、月销这类可以为 0 的量：负数是哨兵（-1 = 没采到） */
export const nonNeg = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
/** 取类目名里的第一段（& 或逗号前），小写 */
export function leafName(name) {
  const first = String(name ?? '').split(/&|,/)[0] ?? '';
  return first.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** 简单单数化：blowers→blower、covers→cover；以 ss 结尾的（cordless）不动 */
export function singular(word) {
  if (word.length <= 3 || /ss$/.test(word)) return word;
  if (word.endsWith('ies')) return word.slice(0, -3) + 'y';
  if (word.endsWith('sses')) return word.slice(0, -2);
  if (/(x|ch|sh|z)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s')) return word.slice(0, -1);
  return word;
}

const STOP = new Set(['and', 'for', 'the', 'with', 'of', 'to', 'in', 'on', 'a', 'an', 'or']);
/** 太泛、不能拿它认品的词 */
const GENERIC_HEADS = new Set(['set', 'accessory', 'part', 'kit', 'replacement', 'product', 'item']);

/** 一段文字里的核心名词（单数化，去停用词和泛词） */
export function nameTokens(text) {
  return String(text ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .filter((w) => !STOP.has(w))
    .map(singular)
    .map(americanize)
    .filter((w) => w.length > 2 && !GENERIC_HEADS.has(w));
}

/** 类目名第一段 → 核心名词（单数化，去停用词和泛词） */
export function headNouns(name) {
  return nameTokens(leafName(name));
}
/**
 * 从类目关键词里挑拉榜用的词。2026-11-25 实测教训：只按搜索量取前几名，
 * 会拿到 iphone / apples 这种品牌泛词，拉出来的榜混进 t-shirt 等不相干品。
 * 规则：必须含类目核心名词之一；排除纯品牌词；按"命中核心名词数 → 搜索量"排序。
 */
/**
 * 这个类目拿哪几个词去拉榜。avoid = 一个"这个词别用"的判断（新手规则下挡 kids / 带电这类词，拉回来整个是禁区品）。
 * 挡掉的词不占名额：名额让给下一个能用的词。
 */
export function pickNames(keywords, categoryName, {max = 3, brandWords = [], avoid = null} = {}) {
  const heads = new Set(headNouns(categoryName));
  const brands = new Set(brandWords.map((w) => String(w).toLowerCase()));
  const scored = [];
  for (const k of keywords ?? []) {
    const word = String(k.keyword ?? '')
      .toLowerCase()
      .trim();
    if (!word) continue;
    if (typeof avoid === 'function' && avoid(k.keyword)) continue;
    const toks = word
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .map(singular);
    if (!toks.length || toks.every((t) => brands.has(t))) continue;
    const hit = toks.filter((t) => heads.has(t)).length;
    if (!hit) continue;
    scored.push({keyword: k.keyword, hit, volume: volumeOf(k) ?? 0});
  }
  return scored
    .sort((a, b) => b.hit - a.hit || b.volume - a.volume)
    .slice(0, max)
    .map((x) => x.keyword);
}
/** 方向词与类目名沾不沾边：共有的核心名词个数（desk organizer ↔ Desk Organizers & Accessories = 2；↔ Wrenches = 0） */
export function nameRelevance(word, name) {
  // 类目名各段都看：Storage Holders & Racks 的核心名词是 storage/holder/rack，只看 & 前那段会漏掉 rack
  const w = new Set(nameTokens(word));
  const n = new Set(nameTokens(name));
  let shared = 0;
  for (const t of w) if (n.has(t)) shared += 1;
  const phrase = leafName(name).includes(
    String(word ?? '')
      .toLowerCase()
      .trim(),
  )
    ? 1
    : 0;
  return {shared, of: w.size, phrase};
}
