// rules-types.mjs — 品型归一与候选挑选（可做/擦线/近失）（2026-12-18 由 rules.mjs 拆出，F-008）。
import {isMissing, singular} from './rules-data.mjs';

/**
 * 品型词干归一化（2026-12-03 防同款换词绕过 maxPerType）：
 * 同一款帕金森防抖勺子常被模型标成 "adaptive utensils" / "weighted utensils" / "adaptive utensil set"，
 * 按字面相等计数会被当成 3 种不同产品全塞进前 5 名。去掉常见修饰词/材质/套装词并单数化排序后统一归为 "utensil"。
 */
const TYPE_NOISE_WORDS = new Set([
  'set',
  'sets',
  'kit',
  'kits',
  'pack',
  'packs',
  'pcs',
  'pc',
  'piece',
  'pieces',
  'adaptive',
  'weighted',
  'upgraded',
  'upgrade',
  'new',
  'portable',
  'mini',
  'large',
  'small',
  'extra',
  'heavy',
  'duty',
  'lightweight',
  'stainless',
  'steel',
  'silicone',
  'plastic',
  'wooden',
  'wood',
  'bamboo',
  'metal',
  'acrylic',
  'clear',
  'black',
  'white',
  'grey',
  'gray',
  'adjustable',
  'foldable',
  'collapsible',
  'magnetic',
  'wall',
  'mounted',
  'multi',
  'purpose',
  'universal',
  'pro',
  'deluxe',
  'premium',
  'elderly',
  'with',
  'for',
  'and',
  'the',
  'of',
  'in',
  'on',
  'to',
  'a',
  'an',
]);

export function canonicalProductType(type) {
  const raw = String(type ?? '')
    .toLowerCase()
    .trim();
  if (!raw) return null;
  const tokens = raw
    .split(/[^a-z0-9\u4e00-\u9fa5]+/)
    .filter((w) => w && !/^\d+$/.test(w))
    .map((w) => (/^[a-z]+$/.test(w) ? singular(w) : w));
  const core = tokens.filter((w) => !TYPE_NOISE_WORDS.has(w));
  const picked = core.length ? core : tokens;
  if (!picked.length) return raw;
  return [...new Set(picked)].sort().join(' ');
}

/** 取一批：跳过"不做"，同一品型（含近义换词）最多 maxPerType 个，避免一屏都是同一种东西 */
export function pickViable(list, {count = 5, maxPerType = 2} = {}) {
  const out = [];
  const byType = new Map();
  for (const x of list ?? []) {
    if (out.length >= count) break;
    if (x.verdict === '不做') continue;
    const type = canonicalProductType(x.row?.tag?.productType ?? null);
    if (type) {
      const n = byType.get(type) ?? 0;
      if (n >= maxPerType) continue;
      byType.set(type, n + 1);
    }
    out.push(x);
  }
  return out;
}

/**
 * 最接近的候选（2026-12-02）：当全部硬线叠在一起筛出空池或不够数时，
 * 从没有踩真红线（无共识黑名单、无已知大牌、有售价、有基本动销）的"不做"品里，
 * 挑出只差 1–2 条自定硬线的品，按「差得越少 → 可做分越高」排，把短板摆在桌面上供人工拍板。
 * 绝不放行带电/儿童/食品/IP 等共识否决或已知大牌商标；也不放行大件/贵货——
 * "只差一点"差不应该是"只差钱多、仓大"，那对小卖家不是差一点（2026-12-02 用户指正）。
 */
export function pickNearMisses(
  list,
  {count = 10, maxPerType = 3, maxPerMarket = 2, maxHard = 2, minSales = 30, maxPrice = 50, excludeIds = null} = {},
) {
  const excluded = excludeIds instanceof Set ? excludeIds : new Set(excludeIds ?? []);
  const isRedline = (x) => {
    if (Array.isArray(x?.veto) && x.veto.length > 0) return true;
    const hard = Array.isArray(x?.hard) ? x.hard : [];
    return hard.some((h) => /^共识不能做|^大牌（/.test(String(h ?? '')));
  };
  const isBulkyOrPricey = (x) => {
    const price = x.row?.price ?? x.price;
    const weight = x.row?.weightKg ?? x.weightKg;
    const side = x.row?.maxSideCm ?? x.maxSideCm;
    if (!isMissing(price) && price > maxPrice) return true;
    if (!isMissing(weight) && weight > 2) return true;
    return !isMissing(side) && side > 50;
  };
  const pool = (list ?? []).filter((x) => {
    if (!x || x.verdict !== '不做') return false;
    const id = String(x.row?.id ?? x.id ?? '');
    if (id && excluded.has(id.toUpperCase())) return false;
    if (isRedline(x) || isBulkyOrPricey(x)) return false;
    const hard = Array.isArray(x.hard) ? x.hard : [];
    if (!hard.length || hard.length > maxHard) return false;
    const price = x.row?.price ?? x.price;
    const sales = x.row?.salesMonthly ?? x.salesMonthly;
    if (isMissing(price) || price <= 0) return false;
    if (isMissing(sales) || sales < minSales) return false;
    return true;
  });
  pool.sort(
    (a, b) =>
      (a.hard?.length ?? 99) - (b.hard?.length ?? 99) ||
      (a.row?.seenBefore ? 1 : 0) - (b.row?.seenBefore ? 1 : 0) ||
      (b.score ?? 0) - (a.score ?? 0) ||
      (b.row?.salesMonthly ?? 0) - (a.row?.salesMonthly ?? 0),
  );
  const out = [];
  const byType = new Map();
  const byMarket = new Map();
  for (const x of pool) {
    if (out.length >= count) break;
    const mkt = x._marketLabel ?? x.market ?? null;
    if (mkt && maxPerMarket > 0) {
      const mn = byMarket.get(mkt) ?? 0;
      if (mn >= maxPerMarket) continue;
    }
    const type = canonicalProductType(x.row?.tag?.productType ?? x.productType ?? null);
    if (type) {
      const n = byType.get(type) ?? 0;
      if (n >= maxPerType) continue;
      byType.set(type, n + 1);
    }
    if (mkt && maxPerMarket > 0) byMarket.set(mkt, (byMarket.get(mkt) ?? 0) + 1);
    out.push(x);
  }
  return out;
}
