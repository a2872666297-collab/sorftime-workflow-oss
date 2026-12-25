// rules-categories.mjs — 类目级规则：画像/黑名单剔除、行归一、类目战绩与旺季文本（2026-12-18 由 rules.mjs 拆出，F-008）。
import {PET, blacklistReasons} from './category-rules.mjs';
import {SELLER_TABOO_ALWAYS} from './seller-taboos.mjs';
import {REGULATED, headNouns, nonNeg, pos, round, singular} from './rules-data.mjs';

// 任何画像都拦的：纯泛词、IP 侵权，加上中国卖家禁忌里"平台禁售 + 国内禁售禁运"的那几组（seller-taboos.mjs，2026-12-06）。
// 涉枪周边、成人用品不在这里：卖家点名要做这个行业时只提醒，不替他删成 0
const ALWAYS_EXCLUDE_CATEGORY = new Set(['类目名太泛', '品牌IP风险', ...SELLER_TABOO_ALWAYS]);
export const ALWAYS_VETO_PRODUCT = new Set(['品牌IP风险', '音像出版物/IP周边', '品牌型号品', ...SELLER_TABOO_ALWAYS]);

export function excludeCategory(rec, extraWords = [], {allowRegulated = false} = {}) {
  const name = String(rec?.name ?? '');
  const rawReasons = [...blacklistReasons(name)];
  // 方向性排除（2026-12-01）：季节性（圣诞/万圣）和抛货（床品/抱枕）这两类，
  // 不是"不能做"，而是"这一轮不划算"——季节品过季就没量，抛货算不出到岸成本。
  // 用 --exclude-words 显式传，不在代码里写死，报告里会写明排除了哪些。
  const hits = (Array.isArray(extraWords) ? extraWords : []).filter((w) => {
    const word = String(w ?? '')
      .trim()
      .toLowerCase();
    return word && name.toLowerCase().includes(word);
  });
  const explicitReasons = hits.map((w) => `按方向排除（${String(w).trim()}）`);
  // 宠物豁免：REGULATED 的儿童用品规则用的是 toys? 这类词，会把 Chew Toys 这类宠物玩具误伤。
  const isPet = PET.test(name);
  const regulated = REGULATED.find(([label, re]) => re.test(name) && !(isPet && label === '儿童用品'));
  if (regulated && !rawReasons.includes(`属${regulated[0]}`)) rawReasons.push(`属${regulated[0]}`);

  // 2026-12-02 面向千万卖家：卖家点名要选某个行业（或显式 --allow-regulated）时，
  // 绝不能拿新手黑名单替卖家把他要做的行业删成 0；只拦截纯泛词、显式排除词与 IP 侵权，
  // 其余合规/物流属性转成 warnings 提示给卖家看。
  if (allowRegulated) {
    const kept = [...explicitReasons, ...rawReasons.filter((r) => ALWAYS_EXCLUDE_CATEGORY.has(r))];
    const warnings = rawReasons.filter((r) => !ALWAYS_EXCLUDE_CATEGORY.has(r));
    return {excluded: kept.length > 0, reasons: kept, warnings};
  }
  const reasons = [...rawReasons, ...explicitReasons];
  return {excluded: reasons.length > 0, reasons, warnings: []};
}

/** 这个品是否落在这个细分类目下：先认节点，节点对不上再看子类目名里有没有核心名词 */
export function inCategory(row, category) {
  const subs = Array.isArray(row?.subCategories) ? row.subCategories : [];
  if (subs.some((s) => String(s?.nodeId) === String(category?.id))) return {in: true, how: 'node'};
  const heads = headNouns(category?.name);
  if (!heads.length) return {in: false, how: null};
  const hit = subs.some((s) => {
    const toks = String(s?.name ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .map(singular);
    return toks.some((t) => heads.includes(t));
  });
  return hit ? {in: true, how: 'name'} : {in: false, how: null};
}

/** 上架至今多少个月；日期缺失或异常返回 null */
export function monthsSince(dateStr, now = new Date()) {
  const t = Date.parse(String(dateStr ?? '').slice(0, 10));
  if (!Number.isFinite(t)) return null;
  // 2000 年以前的上架日期是哨兵值（实测有 1969-12-31/1970-01-01 → 算出 682.8 个月）
  if (t < Date.UTC(2000, 0, 1)) return null;
  return (now.getTime() - t) / (30.4375 * 86400000);
}

/** 一条榜单记录 → 统一的行。哨兵值（0 价格、-1 销量）统一成 null，不当成真实的 0 */
export function toRow(p, rank, now = new Date()) {
  const raw = p?.raw ?? {};
  // 子类目：适配器给了归一化的 subCategories 就用它（跨平台），没有再读亚马逊原始字段
  const subs = Array.isArray(p?.subCategories)
    ? p.subCategories.map((x) => [x?.name, x?.nodeId, x?.rankInSub])
    : Array.isArray(raw.sub_category)
      ? raw.sub_category
      : [];
  const onlineDate = p?.onlineDate ?? raw.online_date ?? null;
  return {
    id: String(p?.id ?? raw.asin ?? raw.product_id ?? ''),
    rank,
    title: p?.title ?? raw.title ?? null,
    brand: p?.brand ?? raw.brand ?? null,
    price: pos(p?.price ?? raw.price),
    salesMonthly: nonNeg(p?.salesMonthly ?? raw.monthly_sales_volume),
    salesYearly: pos(p?.salesYearly ?? raw.yearly_sales_volume),
    peakSeason: p?.peakSeason ?? raw.peak_season ?? null,
    reviewCount: nonNeg(p?.reviewCount ?? raw.rating_count),
    star: pos(p?.star ?? raw.ratings),
    onlineDate,
    ageMonths: round(monthsSince(onlineDate, now), 1),
    category: p?.categoryName ?? (Array.isArray(raw.category) && raw.category[0] ? String(raw.category[0]) : null),
    subCategories: subs
      .map((s) => ({name: String(s?.[0] ?? ''), nodeId: String(s?.[1] ?? ''), rankInSub: nonNeg(s?.[2])}))
      .filter((s) => s.nodeId && s.nodeId !== 'undefined'),
    badges: Array.isArray(p?.badges) ? p.badges.map(String) : Array.isArray(raw.badges) ? raw.badges.map(String) : [],
    // 店铺 id（2026-12-01）：侦察要拿它查店铺画像。以前只留在 p（productRecord）里，
    // 行上没有 → 侦察按行找卖家，永远找不到。往上提一层，跟 schema 的口径一致。
    shopId: p?.shopId ? String(p.shopId) : raw.shop_id ? String(raw.shop_id) : null,
    product: p,
  };
}
/**
 * 给一行补齐"榜"字段（board / boards / bestRank / boardCount），和词榜行长一个样。
 * 发现层按方向词捞到的品直接下判时用它：行从哪条路来的都同一个形状，下游不用处处判空。
 * 2026-12-04 真跑：发现层的行没带 boards，和补拉的词榜行是同一个 ASIN 时合并崩了，3 个类目整类丢掉。
 */
export function withBoard(row, name, rank = row.rank) {
  const r = rank === null || rank === undefined ? null : Number(rank);
  const boards = [{name, rank: Number.isFinite(r) ? r : null}];
  return {...row, board: name, boards, bestRank: boards[0].rank, boardCount: 1};
}
/**
 * 老出货类目回锅（2026-12-04）：从类目战绩里挑"最近出过可做、现在没被排除"的类目，直接当候选类目放进池子。
 * 为什么：靠方向词撞出来的类目里，大头是从没查过的（台账复盘：出货率明显低于老出货类目，见 audit/yield-by-history.mjs）；
 * 而战绩表里躺着一堆出过货的类目，没人把它们捞回来。回锅的类目不需要方向词发现，货按节点精准捞。
 * 只挑不改判：回锅的类目照旧走先验市场 → 关键词 → 拉货 → 判品，不行照样被挡。
 *
 * 排序按"最近哪天扫的"优先，不按往轮可做数（2026-12-04 回放查出的坑）：战绩表是跨管线、跨预设累计的。
 * 旧管线留下的部门级大类标着"往轮可做 14"，按可做数排会全挤到最前面，真跑每个白花几次调用才死掉。
 * 最近几天扫过的才是现在这套管线验证过的叶子类目；同一天里再按往轮可做数、已出数排。
 *
 * 记录上带预设标记的（新写的），只在同一预设、同一平台站点下回锅——别的预设放得开的类目，这个预设未必放得开。
 * 没带标记的是老记录，认不出是哪套规则下出的货，不挡（扫过一次就会被新标记覆盖）。
 *
 * @param {object} history out/market-history.json
 * @param {{day?: string|null, count?: number, exclude?: Array, maxAgeDays?: number, preset?: string|null, platform?: string|null, site?: string|null}} o
 *   day = 这一轮的日期；maxAgeDays = 战绩多新才算数（太久以前的出货是在别的判据下出的，默认 30 天）；
 *   preset / platform / site = 这一轮的预设与站点，用来比对记录上的标记
 * @returns {Array<{rec: {id: string, name: string, direction: string, fromHistory: true}, score: null, tier: 0, weight: 0, indexRows: []}>}
 */
export function historySeededMarkets(
  history = {},
  {day = null, count = 0, exclude = [], maxAgeDays = 30, preset = null, platform = null, site = null} = {},
) {
  const n = Math.max(0, Math.trunc(Number(count)) || 0);
  if (!n || !history || typeof history !== 'object') return [];
  const skip = new Set((exclude ?? []).map((x) => String(x ?? '')).filter(Boolean));
  const ageDays = (d) => (d && day ? (Date.parse(day) - Date.parse(d)) / 86400000 : null);
  const freshEnough = (age, max) => age === null || (age >= 0 && age <= max);
  // 记录带了预设标记才比；没带的是老记录，不挡
  const sameRun = (h) => {
    if (!h.preset) return true;
    if (preset && h.preset !== preset) return false;
    if (platform && h.platform && h.platform !== platform) return false;
    if (site && h.site && h.site !== site) return false;
    return true;
  };
  return Object.entries(history)
    .filter(
      ([id, h]) =>
        id &&
        h &&
        typeof h === 'object' &&
        (h.viable ?? 0) > 0 &&
        typeof h.name === 'string' &&
        h.name.trim() &&
        !skip.has(String(id)),
    )
    .filter(([, h]) => !String(h.status ?? '').startsWith('排除'))
    .filter(([, h]) => sameRun(h))
    .filter(([, h]) => freshEnough(ageDays(h.day), maxAgeDays))
    .sort(
      (a, b) =>
        String(b[1].day ?? '').localeCompare(String(a[1].day ?? '')) ||
        (b[1].viable ?? 0) - (a[1].viable ?? 0) ||
        (b[1].picked ?? 0) - (a[1].picked ?? 0) ||
        String(a[0]).localeCompare(String(b[0])),
    )
    .slice(0, n)
    .map(([id, h]) => ({
      rec: {id: String(id), name: h.name.trim(), direction: '往轮出货', indexHits: 0, indexSales: 0, fromHistory: true},
      score: null,
      tier: 0,
      weight: 0,
      indexRows: [],
    }));
}

/**
 * 多张词榜 → 一张合并榜。
 * 每张榜内部名次 = 该词榜上的名次（接口按隐赚指数降序）；合并时同一个 ASIN 只留一条，
 * 记下它在每张榜上的名次，bestRank = 最好的那个名次。boardCount = 上了几张榜（跨词命中）。
 * 注意：名次只在同词榜内有意义；跨词比 bestRank 只用于排序展示，结论里必须写明。
 */
export function mergeBoards(boards, now = new Date()) {
  const byId = new Map();
  const order = [];
  for (const b of boards) {
    (b.products ?? []).forEach((p, i) => {
      const row = toRow(p, i + 1, now);
      const hit = byId.get(row.id);
      if (hit) {
        hit.boards.push({name: b.name, rank: row.rank});
        return;
      }
      const rec = {...row, board: b.name, boards: [{name: b.name, rank: row.rank}]};
      byId.set(row.id, rec);
      order.push(rec);
    });
  }
  return order.map((r) => ({
    ...r,
    bestRank: Math.min(...r.boards.map((x) => x.rank)),
    boardCount: r.boards.length,
  }));
}
/** 平台旺季文本是否明确表示“全年均衡、无淡旺季” */
export function isBalancedPeakText(text) {
  return (
    typeof text === 'string' &&
    /^(均衡|全年|全年均衡|平稳|无明显旺季|all[- ]?season|year[- ]?round|balanced|both)$/i.test(text.trim())
  );
}
