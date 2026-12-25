// audit/same-style.mjs — 同款局面：从类目扫描行里挑出和这条线索同款的行，看老链接有多强、新面孔卖不卖得动。
// 纯函数为主，外加一个读缓存的函数；0 积分。
//
// 由头（2026-12-07）：批量深挖没给款式词，深挖里的"同款盘点"把整个类目销量前 160 名全算成了同款。
// "同款最高评论过万"其实是"类目头部有人评论过万"——十个类目个个过线，拿它判红海等于没判：
// 装饰假书被判红海，真同款 11 个链接最高才 401 条评论。所以同款必须按款式重新挑。
//
// 线都是我们自己的判断线，不是平台定义：
//   · 同款 = 线索的词有一半以上出现在对方标题里（词面，求全、偏宽；偏宽只会把"老链接评论多"判得更重，
//     所以同款前几名要打出来给人看）；
//   · 同款最高评论 ≥ 1000 算老链接门槛高（和 analyzers/competitor-scan.mjs 的 reviewBarrierHigh 是同一条线）；
//   · "卖得动" = 月销 ≥ 200；"新面孔" = 近 12 个月上架。
// 类目头部一个同款都没有的（大类里的小众款），真对手在榜外，这里判不了——写"判不了"，不写"不是红海"。

import {titleTokens} from './same-goods.mjs';
import fs from 'node:fs';
import path from 'node:path';

export const STYLE_MIN_CONTAINMENT = 0.5;
export const SELLING_MONTHLY = 200;
export const FRESH_MONTHS = 12;
export const BARRIER_HIGH = 1000;
export const BARRIER_LOW = 200;
export const num = (v) => {
  if (v === null || v === undefined || v === '' || v === -1 || v === '-1') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
export const median = (arr) => {
  const a = arr
    .filter((v) => v != null)
    .map(Number)
    .sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
};
/** 从 from 到 to 隔了几个月（不满一个月算 0）；日期读不了返回 null */
export const monthsBetween = (from, to = new Date()) => {
  const a = new Date(from).getTime();
  const b = new Date(to).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.round((b - a) / (30.44 * 86400000)));
};
export const idOf = (r) => String(r?.asin ?? r?.id ?? r?.product_id ?? '');
export const salesOf = (r) =>
  num(
    r?.monthly_sales_volume ??
      r?.monthly_sales_volume_of_month ??
      r?.monthly_sale_count ??
      r?.salesMonthly ??
      r?.monthlySales,
  ) ?? 0;
export const reviewsOf = (r) =>
  num(r?.rating_count ?? r?.review_count ?? r?.reviewCount ?? r?.reviews_count ?? r?.reviews);
export const launchedOf = (r) => r?.online_date ?? r?.onlineDate ?? r?.launchedAt ?? r?.exposure_time ?? null;
/** 类目扫描行里和这条线索同款的（线索自己不算） */
export function sameStyleRows(rows, title, {minContainment = STYLE_MIN_CONTAINMENT, excludeId = null} = {}) {
  const lead = new Set(titleTokens(title));
  if (!lead.size) return [];
  return (Array.isArray(rows) ? rows : []).filter((r) => {
    const id = idOf(r);
    if (!id || (excludeId && id === String(excludeId))) return false;
    const tok = new Set(titleTokens(r?.title ?? r?.name ?? ''));
    let hit = 0;
    for (const w of lead) if (tok.has(w)) hit += 1;
    return lead.size > 0 && hit / lead.size >= minContainment;
  });
}
/** 一批已经认定是同款的行 → 局面 */
export function structureOf(same, {asOf = new Date()} = {}) {
  const selling = (list) => list.filter((r) => salesOf(r) >= SELLING_MONTHLY).length;
  const low = same.filter((r) => (reviewsOf(r) ?? Infinity) < BARRIER_LOW);
  const fresh = same.filter((r) => {
    const m = monthsBetween(launchedOf(r), asOf);
    return m !== null && m <= FRESH_MONTHS;
  });
  const reviews = same.map(reviewsOf);
  const known = reviews.filter((v) => v !== null);
  return {
    n: same.length,
    maxReviews: known.length ? Math.max(...known) : null,
    medianReviews: median(reviews),
    salesSum: Math.round(same.reduce((s, r) => s + salesOf(r), 0)),
    lowReview: low.length,
    lowReviewSelling: selling(low),
    fresh: fresh.length,
    freshSelling: selling(fresh),
    top: [...same]
      .sort((a, b) => salesOf(b) - salesOf(a))
      .slice(0, 5)
      .map((r) => ({
        id: idOf(r),
        title: String(r.title ?? '').slice(0, 80),
        price: num(r.price),
        monthlySales: salesOf(r),
        reviews: reviewsOf(r),
        launchedAt: launchedOf(r),
      })),
  };
}
/** 同款局面（词面：线索的词有一半以上出现在对方标题里） */
export function sameStyleStructure(rows, title, {asOf = new Date(), excludeId = null} = {}) {
  return structureOf(sameStyleRows(rows, title, {excludeId}), {asOf});
}
/** 同款局面怎么读：red = 同款里有评论过千的老链接；settled = 有老链接但不到千；fresh = 最高不到 200；niche = 类目头部没有同款；unknown = 没盘 */
export function sameStyleKind(s) {
  if (!s) return {kind: 'unknown', label: '没盘', why: '同款局面没盘：手里没有类目扫描的数据'};
  if (!s.n)
    return {
      kind: 'niche',
      label: '判不了',
      why: '扫到的类目头部里没有同款：多半是大类里的小众款，真对手在榜外，判不了',
    };
  if (s.maxReviews != null && s.maxReviews >= BARRIER_HIGH)
    return {kind: 'red', label: '老链接门槛高', why: `同款里有评论 ${s.maxReviews} 条的老链接`};
  if (s.maxReviews != null && s.maxReviews < BARRIER_LOW)
    return {kind: 'fresh', label: '款式还新', why: `同款最高才 ${s.maxReviews} 条评论`};
  return {kind: 'settled', label: '有老链接', why: `同款最高 ${s.maxReviews} 条评论，没到千`};
}
/**
 * 挑哪几个词去找对手：买家搜什么词找到它（反查词），词里说的还得是它这种货——
 * 词的实词有一半以上出现在它的标题里才算（"silicone freezer molds" 算，只带着牌子名的不算）。
 * 至少三个词的词组优先（越具体越像同款，"silicone molds" 这种两三个词的会搜进做糖果的），按搜索量从高到低，取前 n 个。
 */
export function pickRivalWords(title, terms, {brand = null, n = 2, minTokens = 3} = {}) {
  const brandWords = new Set(
    String(brand ?? '')
      .toLowerCase()
      .match(/[a-z]+/g) ?? [],
  );
  const lead = new Set(titleTokens(String(title ?? '').replace(/-/g, ' ')));
  const seen = new Set();
  const ok = [];
  for (const t of Array.isArray(terms) ? terms : []) {
    const word = String(t?.keyword ?? t?.word ?? '')
      .trim()
      .toLowerCase();
    if (!word || seen.has(word)) continue;
    const toks = titleTokens(word.replace(/-/g, ' ')).filter((w) => !brandWords.has(w));
    if (toks.length < 2 || !lead.size) continue;
    if (toks.filter((w) => lead.has(w)).length / toks.length < 0.5) continue;
    seen.add(word);
    ok.push({
      word,
      volume: num(t?.volume ?? t?.monthly_search_volume ?? t?.monthlySearchVolume) ?? 0,
      tokens: toks.length,
    });
  }
  const specific = ok.filter((t) => t.tokens >= minTokens);
  const pool = specific.length >= n ? specific : [...specific, ...ok.filter((t) => t.tokens < minTokens)];
  return pool
    .sort((a, b) => b.volume - a.volume)
    .slice(0, n)
    .map(({word, volume}) => ({word, volume}));
}
/**
 * 按词找的对手的局面：rows 是拿它的词搜出来的品（搜这个词出来的就是它的对手，不再按标题筛），几个词搜到同一个品只算一次，它自己不算。
 */
export function rivalStructure(rows, {asOf = new Date(), excludeId = null} = {}) {
  const seen = new Set();
  const uniq = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const id = idOf(r);
    if (!id || id === String(excludeId ?? '') || seen.has(id)) continue;
    seen.add(id);
    uniq.push(r);
  }
  return structureOf(uniq, {asOf});
}
/**
 * 按图找的对手的局面（2026-12-09）：rows 是拿本品主图在平台上图搜出来的相似品——搜出来的就当对手看，不再按标题筛，
 * 它自己不算、同一个编号只算一次。局面那句话和按词找的对手同一套线（sameStyleKind），只是证据从"词对口"换成了"看着相似"：
 * 是不是同一种货要人看图定。
 * 图搜不回月销和上架日期：卖不卖得动、新面孔这些盘不出来，留空，不当 0；前几名按评论数排。
 */
export function imageRivalStructure(rows, {asOf = new Date(), excludeId = null} = {}) {
  const seen = new Set();
  const uniq = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const id = idOf(r);
    if (!id || id === String(excludeId ?? '') || seen.has(id)) continue;
    seen.add(id);
    uniq.push(r);
  }
  const top = [...uniq]
    .filter((r) => reviewsOf(r) !== null)
    .sort((a, b) => reviewsOf(b) - reviewsOf(a))
    .slice(0, 5)
    .map((r) => ({
      id: idOf(r),
      title: String(r.title ?? '').slice(0, 80),
      brand: r.brand ?? null,
      price: num(r.price),
      reviews: reviewsOf(r),
      star: num(r.star),
      image: r.image ?? null,
    }));
  const prices = uniq
    .map((r) => num(r.price))
    .filter((v) => v !== null && v > 0)
    .sort((a, b) => a - b);
  return {
    ...structureOf(uniq, {asOf}),
    salesSum: null,
    lowReviewSelling: null,
    fresh: null,
    freshSelling: null,
    top,
    topByReviews: top,
    price: prices.length
      ? {
          min: prices[0],
          max: prices[prices.length - 1],
          median: Math.round(median(prices) * 100) / 100,
          count: prices.length,
        }
      : null,
    brandCount: new Set(uniq.map((r) => r.brand).filter(Boolean)).size,
    noReviews: uniq.filter((r) => reviewsOf(r) === null).length,
    lines: {barrierLow: BARRIER_LOW, barrierHigh: BARRIER_HIGH},
    byImage: true,
  };
}
/**
 * 读某次类目扫描的缓存行（深挖盘同款时按节点翻页存下来的原始回包：out/cache/search/<日期>/<节点>/p*.json）。
 * 往前找几天：清单是哪天的和扫描是哪天的可以不是同一天。只读文件，不发请求。
 * @returns {{day:string, rows:Array}|null}
 */
export function loadNodeScan({cacheRoot, node, asOf = new Date(), days = 7} = {}) {
  if (!cacheRoot || node == null || String(node) === '') return null;
  let daysList;
  try {
    daysList = fs
      .readdirSync(cacheRoot)
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort()
      .reverse();
  } catch {
    return null;
  }
  const to = new Date(asOf).getTime();
  const from = to - days * 86400000;
  for (const day of daysList) {
    const t = new Date(`${day}T00:00:00Z`).getTime();
    if (t > to + 86400000 || t < from) continue;
    const dir = path.join(cacheRoot, day, String(node));
    let files;
    try {
      files = fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort();
    } catch {
      continue;
    }
    const rows = [];
    for (const f of files) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        const data = j?.payload?.data;
        if (Array.isArray(data)) rows.push(...data);
        else if (Array.isArray(j?.payload?.doc?.products)) rows.push(...j.payload.doc.products);
      } catch {
        // 坏文件跳过
      }
    }
    if (rows.length) return {day, rows};
  }
  return null;
}
/**
 * 标题里说了它是什么货的那几个词（取过词干）：牌子和泛词、虚词（the / for / free）都跳过，取前几个
 * （"BOF Heavy Duty Over The Door Hooks" → over / door / hook）。maxWords 给 Infinity 就是全部。
 */
export function headWords(title, {brand = null, maxWords = 4} = {}) {
  const brandWords = new Set(
    String(brand ?? '')
      .toLowerCase()
      .match(/[a-z]+/g) ?? [],
  );
  const out = [];
  for (const raw of String(title ?? '')
    .toLowerCase()
    .match(/[a-z][a-z]+/g) ?? []) {
    if (brandWords.has(raw)) continue;
    const [w] = titleTokens(raw);
    if (!w || GENERIC_WORDS.has(w) || out.includes(w)) continue;
    out.push(w);
    if (out.length >= maxWords) break;
  }
  return out;
}
/**
 * 它的货名：标题开头那一段（到第一个逗号、with / for 之前）的最后两个实词
 * （"Twinkltoast Cornflower-Inspired Resin Trinket Box with Lid" → trinket box）。拿它当搜对手的兜底词，也拿它认对手。
 */
export function productPair(title, {brand = null} = {}) {
  const opening = String(title ?? '').split(/,|\s+with\s+|\s+for\s+/i)[0];
  return headWords(opening, {brand, maxWords: Infinity}).slice(-2);
}
/** 给深挖的 --style 用：标题里前几个实词两两相邻组成正则（"over the door hooks" → over…door|door…hooks?），词和词之间允许夹着 the / with / for 这类连接词 */
export const GENERIC_WORDS = new Set([
  'heavy',
  'duty',
  'upgraded',
  'updated',
  'new',
  'large',
  'small',
  'mini',
  'set',
  'pack',
  'packs',
  'piece',
  'pieces',
  'pcs',
  'inch',
  'inches',
  'ft',
  'durable',
  'portable',
  'adjustable',
  'anti',
  'scratch',
  'high',
  'quality',
  'home',
  'decor',
  'easy',
  'modern',
  'stylish',
  'luxury',
  'non',
  'slip',
  // 材质词单独说明不了是什么货（"epdm rubber" 门封条和填缝棒都有），配词组时跳过
  'rubber',
  'foam',
  'silicone',
  'epdm',
  'steel',
  'stainless',
  'mesh',
  'metal',
  'plastic',
  'cotton',
  'wooden',
  'glass',
  'ceramic',
  'nylon',
  'polyester',
  'pu',
]);
export const CONNECTOR = `(?:[\\s\\-]+(?:the|a|an|for|with|of|and|to|in|on|or|\\d+))*`;
export function styleRegexOf(title, {brand = null, maxWords = 4} = {}) {
  const brandWords = new Set(
    String(brand ?? '')
      .toLowerCase()
      .match(/[a-z]+/g) ?? [],
  );
  const words = (
    String(title ?? '')
      .toLowerCase()
      .match(/[a-z][a-z]+/g) ?? []
  )
    .filter((w) => !brandWords.has(w) && !GENERIC_WORDS.has(w) && !GENERIC_WORDS.has(w.replace(/s$/, '')))
    .slice(0, maxWords);
  if (!words.length) return '';
  const one = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/s$/, '') + 's?';
  if (words.length === 1) return one(words[0]);
  const pairs = [];
  for (let i = 0; i < words.length - 1; i += 1) pairs.push(`${one(words[i])}${CONNECTOR}[\\s\\-]+${one(words[i + 1])}`);
  return pairs.join('|');
}

/** 同款局面（词组：标题里带着线索的某两个相邻的词，"over the door" / "door hooks"）。比词面准一些，仍然会配进近似的品，所以只拿来给人看 */
export function sameStyleByPhrase(rows, title, {brand = null, asOf = new Date(), excludeId = null} = {}) {
  const re = styleRegexOf(title, {brand});
  if (!re) return structureOf([], {asOf});
  let test;
  try {
    test = new RegExp(re, 'i');
  } catch {
    return structureOf([], {asOf});
  }
  return structureOf(
    (Array.isArray(rows) ? rows : []).filter(
      (r) => idOf(r) && idOf(r) !== String(excludeId ?? '') && test.test(String(r?.title ?? '')),
    ),
    {asOf},
  );
}
