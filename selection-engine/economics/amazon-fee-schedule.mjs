// amazon-fee-schedule.mjs — Amazon US 佣金费率表（2026 版，带置信度）
//
// 为什么这个文件：
//   佣金是利润模型里最响的假设之一（占比动辄 3–4 美元/单），必须按类目真实费率取。
//
// 费率要点（2026-11 核对）：
//   - 佣金（referral fee）自 2024-01 起未变，**2025、2026 两年冻结**
//   - 计费基数是**含运费与礼品包装的总价**，不含税 —— 不是"商品价"
//   - 有 **$0.30/件最低收费**
//   - 多数类目 15%；电子/电脑 8%；汽配/工业 12%；服装 >$20 为 17%
//   - 阶梯类目：服装 5%(≤$15)/10%($15–20)/17%(>$20)；杂货 8%(≤$15) 后 15%；健康个护 8%(≤$10) 后 15%
//
// 这里只有佣金。FBA 配送费不在这个文件：
//   2026-11-26 删掉了原来的"按实重查的近似表"（比官方规则少算 $1.3–1.9/件，洗衣篮实测 5.61 vs 6.51），
//   现在只认 economics/amazon-fulfillment-2026.mjs 的官方规则（尺寸分段 + 体积重 + 旺季 + 附加费）。
//
// 置信度：'documented' = 有公开资料明确写出、多方一致（佣金主体费率）。
// 没有一条标 'official'：我们**没有** Seller Central 登录权限，拿不到后台实时费率。
import {num} from '../platforms/core/schema.mjs';

export const AMAZON_FEES_2026 = Object.freeze({
  version: '2026.1',
  asOf: '2026-11-24',
  effectiveFrom: '2026-01-15',
  referralFrozenSince: '2024-01-01',
  referralBasis: '总销售价（商品价 + 运费 + 礼品包装），不含税',
  minimumReferralPerItemUsd: 0.3,

  // 来源台账已移除（只保留费率本体）
  sources: [],

  /**
   * 固定百分比类目。命中后按总价 × 费率，并受最低 $0.30 约束。
   * key 用归一化后的英文类目小写（见 normalizeCategory）。
   */
  categories: Object.freeze({
    home_kitchen: {pct: 15, confidence: 'documented', note: 'Home & Kitchen（含收纳整理）'},
    furniture: {pct: 15, confidence: 'documented', note: 'Furniture'},
    toys: {pct: 15, confidence: 'documented', note: 'Toys & Games'},
    sports: {pct: 15, confidence: 'documented', note: 'Sports & Outdoors'},
    office: {pct: 15, confidence: 'documented', note: 'Office Products'},
    beauty: {pct: 15, confidence: 'documented', note: 'Beauty & Personal Care'},
    pet: {pct: 15, confidence: 'documented', note: 'Pet Products'},
    electronics: {pct: 8, confidence: 'documented', note: 'Electronics / Computers'},
    automotive: {pct: 12, confidence: 'documented', note: 'Automotive & Industrial'},
    default: {pct: 15, confidence: 'documented', note: '多数类目默认 15%'},
  }),

  /**
   * 阶梯类目：按总价分段，命中段即费率（不是累进）。
   * 数组按 maxPrice 升序，最后一段用 pct 无上限。
   */
  tiered: Object.freeze({
    apparel: {
      note: 'Clothing & Accessories：5%(≤$15) / 10%($15–20) / 17%(>$20)',
      confidence: 'documented',
      tiers: [{maxPrice: 15, pct: 5}, {maxPrice: 20, pct: 10}, {pct: 17}],
    },
    grocery: {
      note: 'Grocery & Gourmet：8%(≤$15) 后 15%',
      confidence: 'documented',
      tiers: [{maxPrice: 15, pct: 8}, {pct: 15}],
    },
    health_household: {
      note: 'Health & Household：8%(≤$10) 后 15%',
      confidence: 'documented',
      tiers: [{maxPrice: 10, pct: 8}, {pct: 15}],
    },
  }),
});

/** 把各种类目写法归一（"Home & Kitchen" / "home-garden" / "kitchen" → home_kitchen） */
export function normalizeCategory(category) {
  if (category === null || category === undefined) return null;
  const s = String(category).trim().toLowerCase();
  if (!s) return null;
  const map = [
    [/home|kitchen|home-garden|home-garden-tools|storage|organiz/, 'home_kitchen'],
    [/furniture/, 'furniture'],
    [/toy/, 'toys'],
    [/sport|outdoor/, 'sports'],
    [/office/, 'office'],
    [/beauty|personal/, 'beauty'],
    [/pet/, 'pet'],
    [/electronic|computer|pc/, 'electronics'],
    [/automotive|industrial/, 'automotive'],
    [/apparel|clothing|fashion/, 'apparel'],
    [/grocery|gourmet|food/, 'grocery'],
    [/health|household/, 'health_household'],
  ];
  for (const [re, key] of map) if (re.test(s)) return key;
  return 'default';
}

/**
 * 佣金：按类目 + 阶梯 + 最低 $0.30。
 * @param {{category?:string, salePrice?:number}} input salePrice 为**总销售价**（含运费），无运费时等于商品价
 * @returns {{pct:number, feeUsd:number|null, basis:string, confidence:string, note:string, minimumApplied:boolean, needsSalePrice:boolean}}
 */
export function referralFor(input = {}) {
  const key = normalizeCategory(input.category);
  const price = num(input.salePrice);

  // 阶梯类目优先
  if (key && AMAZON_FEES_2026.tiered[key]) {
    const t = AMAZON_FEES_2026.tiered[key];
    if (price === null) {
      return {
        pct: null,
        feeUsd: null,
        basis: `阶梯类目 ${key}：缺售价无法定档（${t.note}）`,
        confidence: t.confidence,
        note: t.note,
        minimumApplied: false,
        needsSalePrice: true,
      };
    }
    const seg = t.tiers.find((s) => s.maxPrice === undefined || price <= s.maxPrice) ?? t.tiers.at(-1);
    const raw = (price * seg.pct) / 100;
    const min = AMAZON_FEES_2026.minimumReferralPerItemUsd;
    const minimumApplied = raw < min;
    return {
      pct: seg.pct,
      feeUsd: round2(Math.max(raw, min)),
      basis: `${t.note}；售价 $${price} → ${seg.pct}%`,
      confidence: t.confidence,
      note: t.note,
      minimumApplied,
      needsSalePrice: false,
    };
  }

  const cat = AMAZON_FEES_2026.categories[key ?? 'default'] ?? AMAZON_FEES_2026.categories.default;
  const min = AMAZON_FEES_2026.minimumReferralPerItemUsd;
  const raw = price === null ? null : (price * cat.pct) / 100;
  return {
    pct: cat.pct,
    feeUsd: raw === null ? null : round2(Math.max(raw, min)),
    basis: `${cat.note}（类目 ${key ?? 'default'}）→ ${cat.pct}%${price === null ? '；缺售价，只有费率' : `；售价 $${price}`}`,
    confidence: cat.confidence,
    note: cat.note,
    minimumApplied: raw !== null && raw < min,
    needsSalePrice: false,
  };
}

function round2(v) {
  return Math.round(v * 100) / 100;
}
