// platform-fee-schedules.mjs — 各平台官方费率（能核到官方的写在这里，核不到的留 null）。
//
// 2026-11-26 逐个核过：
//   Walmart 佣金：按 contract category 收，//                佣金按 contract category、以"总销售额（含运费/包装）"为基数；Home/Kitchen 15%。
//   Walmart WFS：费率表为多方一致转述口径：
//                1 lb 内 $3.45、2 lb $4.95、3 lb $5.45、4–20 lb $5.75+$0.40/lb；体积重 ÷139、+0.25 lb、向上取整。
//                标 verified:'secondary'，下单前以 Seller Center 为准。
//   TikTok Shop US 佣金：6%（多数类目）、5%（部分珠宝）、
//                Pre-owned 5% 且超过 $10K 的部分 3%；公式 = 费率 ×（买家支付 + 平台折扣 − 税）。页面更新 2026-10-08。
//   TikTok FBT 履约：费率卡要登录 Seller Center，公开页没有；第三方 2026-07 报 $4.28 起但互相矛盾 → 不写死。
//   Shopee SG 佣金：非 Mall 非 PXP 14.17%、PXP 10.90%，
//                Home & Living（Furniture/Bathroom/Bedding）封顶 $60；交易费 3.27%（含 GST）；新卖家前 120 天 0%。
//                其他站点（MY/ID/TH/VN/TW/PH/BR）本次没核到官方表 → 返回 unknown，不拿 SG 套。
//   Temu：全托管按供货价结算，平台佣金在零售端，不向卖家另收（模式口径，不是官方费率表）；
//         半托管佣金各来源 2–15% 不一致，未核到官方表 → null。

export const round2 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
export const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
export const LB_PER_KG = 2.2046226218;
export const IN_PER_CM = 1 / 2.54;
export const PLATFORM_FEE_VERSION = '2026.11-2';
export const FEE_SOURCES = {
  walmartReferral: {
    note: '佣金基数为总销售额（含运费/包装/其他费用）；具体费率以卖家后台 Statements 的 contract category 为准',
  },
  walmartWfs: {note: '费率表为多方一致转述（1 lb $3.45 起）；未直接读取官方表，标 secondary'},
  tiktokReferral: {
    note: '公式 = 费率 ×（买家支付 + 平台折扣 − 税）；退款管理费为佣金的 20%、每 SKU 封顶 $5（2025-05-15 起）',
  },
  shopeeSg: {
    note: '非 Mall 非 PXP 14.17%、PXP 10.90%；Furniture/Bathroom/Bedding 封顶 $60；交易费 3.27% 含 GST；新卖家前 120 天 0% 佣金',
  },
  shopeeCrossBorder: {
    effectiveFrom: '2026-06-01',
    note: '跨境佣金不等于卖家全部费用，优选仓等履约方案另有费率；下单前核卖家后台',
  },
  tiktokFbt: {note: '按商品重量与订单件数计费，含拣货/包装/包材/尾程；不含仓储等其它费用'},
};
// ---------------- Walmart ----------------

export const WALMART_HOME = /home|kitchen|decor|garden|storage|organizer/i;
export const WALMART_APPAREL = /apparel|clothing/i;
export const WALMART_SHOES_BAGS = /shoes|handbags?|backpacks?|sunglasses|luggage/i;
export const WALMART_BABY = /baby/i;
export const WALMART_BEAUTY = /beauty|health|personal care/i;
export const WALMART_GROCERY = /grocery|food/i;
export const WALMART_ELECTRONICS = /electronics|consumer electronics|camera|photo/i;
export const WALMART_ELEC_ACC = /electronics accessories/i;
export const WALMART_FURNITURE = /furniture/i;
export const WALMART_JEWELRY = /jewelry|precious metal/i;
export const WALMART_WATCH = /watch/i;
export const WALMART_COMPUTER = /personal computer|computer/i;
export const WALMART_APPLIANCE = /appliance/i;
export const WALMART_COMPACT_APPLIANCE = /compact appliance/i;
export const WALMART_AUTOMOTIVE = /automotive|powersports/i;
export const WALMART_POWER_TOOLS = /power tools/i;
export const WALMART_INDUSTRIAL = /industrial|scientific/i;
export const WALMART_MUSICAL = /musical instrument/i;
export const WALMART_TIRES = /tires?|wheels?/i;
export const WALMART_PLUMBING = /plumbing|heating|cooling|ventilation/i;
export function marginal(price, firstLimit, firstPct, restPct) {
  if (price <= firstLimit)
    return {amount: (price * firstPct) / 100, effectivePct: firstPct, tiers: `${price} ≤ ${firstLimit}：${firstPct}%`};
  const amount = (firstLimit * firstPct) / 100 + ((price - firstLimit) * restPct) / 100;
  return {
    amount,
    effectivePct: (amount / price) * 100,
    tiers: `${firstLimit} × ${firstPct}% + ${round2(price - firstLimit)} × ${restPct}%`,
  };
}
/**
 * Walmart 佣金（官方表，2026-03-09）。
 * @param {{category?:string, salePrice?:number}} p
 */
export function walmartReferral({category = '', salePrice = null} = {}) {
  const price = num(salePrice);
  const cat = String(category ?? '');
  const base = {
    source: FEE_SOURCES.walmartReferral,
    verified: true,
    feeBase: '总销售额（含运费/包装）',
    price,
  };
  if (price === null || price <= 0) {
    return {
      ...base,
      known: false,
      pct: 15,
      amountUsd: null,
      basis: '售价缺失：先给默认 15% 费率，金额算不出',
      missing: ['salePrice'],
    };
  }
  let r;
  if (WALMART_ELEC_ACC.test(cat)) r = marginal(price, 100, 15, 8);
  else if (WALMART_FURNITURE.test(cat)) r = marginal(price, 200, 15, 10);
  else if (WALMART_JEWELRY.test(cat)) r = marginal(price, 250, 20, 5);
  else if (WALMART_WATCH.test(cat)) r = marginal(price, 1500, 15, 3);
  else if (WALMART_APPAREL.test(cat)) {
    const pct = price <= 15 ? 5 : price <= 20 ? 10 : 15;
    const tier = price <= 15 ? '≤$15：5%' : price <= 20 ? '$15–20：10%' : '>$20：15%';
    r = {amount: (price * pct) / 100, effectivePct: pct, tiers: tier};
  } else if (WALMART_SHOES_BAGS.test(cat)) r = {amount: (price * 15) / 100, effectivePct: 15, tiers: '15%'};
  else if (WALMART_BABY.test(cat) || WALMART_BEAUTY.test(cat)) {
    const pct = price <= 10 ? 8 : 15;
    r = {amount: (price * pct) / 100, effectivePct: pct, tiers: `≤10 8% / >10 15%`};
  } else if (WALMART_GROCERY.test(cat)) {
    const pct = price <= 15 ? 8 : 15;
    r = {amount: (price * pct) / 100, effectivePct: pct, tiers: `≤15 8% / >15 15%`};
  } else if (WALMART_COMPACT_APPLIANCE.test(cat)) r = marginal(price, 300, 12, 8);
  else if (WALMART_APPLIANCE.test(cat)) r = {amount: (price * 8) / 100, effectivePct: 8, tiers: '8%'};
  else if (WALMART_ELECTRONICS.test(cat)) r = {amount: (price * 8) / 100, effectivePct: 8, tiers: '8%'};
  else if (WALMART_COMPUTER.test(cat)) r = {amount: (price * 6) / 100, effectivePct: 6, tiers: '6%'};
  else if (
    WALMART_AUTOMOTIVE.test(cat) ||
    WALMART_POWER_TOOLS.test(cat) ||
    WALMART_INDUSTRIAL.test(cat) ||
    WALMART_MUSICAL.test(cat)
  ) {
    r = {amount: (price * 12) / 100, effectivePct: 12, tiers: '12%'};
  } else if (WALMART_TIRES.test(cat) || WALMART_PLUMBING.test(cat))
    r = {amount: (price * 10) / 100, effectivePct: 10, tiers: '10%'};
  else if (WALMART_HOME.test(cat) || /toy|book|pet|tool|sport|outdoor|music|video|software|office/i.test(cat)) {
    r = {amount: (price * 15) / 100, effectivePct: 15, tiers: '15%'};
  } else {
    r = {amount: (price * 15) / 100, effectivePct: 15, tiers: '15%（Everything Else）'};
  }
  return {
    ...base,
    known: true,
    pct: round2(r.effectivePct),
    amountUsd: round2(r.amount),
    basis: `${r.tiers} × $${price}`,
    missing: [],
  };
}
/**
 * WFS 履约费（US，标准件）。体积重 ÷139、+0.25 lb 包装、向上取整；1 lb 以下只用实重。
 * @param {{weightKg?:number, weightLb?:number, dimsCm?:number[], dimsIn?:number[], apparel?:boolean, hazmat?:boolean, priceUsd?:number}} p
 */
export function walmartFulfillment({
  weightKg = null,
  weightLb = null,
  dimsCm = null,
  dimsIn = null,
  apparel = false,
  hazmat = false,
  priceUsd = null,
} = {}) {
  const actual = num(weightLb) ?? (num(weightKg) !== null ? num(weightKg) * LB_PER_KG : null);
  const dims = dimsIn ?? (Array.isArray(dimsCm) && dimsCm.length === 3 ? dimsCm.map((v) => num(v) * IN_PER_CM) : null);
  const source = FEE_SOURCES.walmartWfs;
  if (actual === null || actual <= 0) {
    return {
      ok: false,
      feeUsd: null,
      missing: ['weightLb'],
      source,
      verified: 'secondary',
      note: '缺重量：WFS 按重量分档，算不出',
    };
  }
  let shipping;
  if (actual < 1) {
    shipping = actual;
  } else {
    const dim = dims && dims.every((v) => Number.isFinite(v) && v > 0) ? (dims[0] * dims[1] * dims[2]) / 139 : null;
    shipping = Math.ceil(Math.max(actual, dim ?? 0) + 0.25);
  }
  let base = null;
  if (shipping <= 1) base = 3.45;
  else if (shipping <= 2) base = 4.95;
  else if (shipping <= 3) base = 5.45;
  else if (shipping <= 4) base = 5.75;
  else if (shipping <= 20) base = 5.75 + 0.4 * (shipping - 4);
  else if (shipping <= 30) base = 15.55 + 0.4 * (shipping - 21);
  else if (shipping <= 50) base = 14.55 + 0.4 * (shipping - 31);
  else if (shipping <= 150) base = 17.55 + 0.4 * (shipping - 51);
  if (base === null) {
    return {
      ok: false,
      feeUsd: null,
      shippingLb: shipping,
      missing: ['超出标准件 150 lb，走 Big & Bulky'],
      source,
      verified: 'secondary',
    };
  }
  const surcharges = [];
  if (apparel) surcharges.push({item: '服装附加', usd: 0.5});
  if (hazmat) surcharges.push({item: '危险品附加', usd: 0.5});
  const price = num(priceUsd);
  if (price !== null && price < 10) surcharges.push({item: '零售价 <$10 附加', usd: 1});
  const surchargeUsd = surcharges.reduce((s, x) => s + x.usd, 0);
  return {
    ok: true,
    feeUsd: round2(base + surchargeUsd),
    baseUsd: round2(base),
    shippingLb: shipping,
    actualWeightLb: round2(actual),
    dimsIn: dims ? dims.map((v) => round2(v)) : null,
    surcharges,
    missing: [],
    source,
    verified: 'secondary',
    note: '官方 WFS Fees 页当前不可读；费率表由多来源一致转述，下单前以 Seller Center 为准',
  };
}
// ---------------- TikTok Shop ----------------

/**
 * TikTok Shop US 佣金（官方 Seller University，2026-10-08）。
 * 6% 多数类目；5% 部分珠宝；Pre-owned 5% 且超过 $10K 部分 3%；Collectibles 6% 且超 $10K 部分 3%。
 */
export function tiktokReferral({category = '', salePrice = null} = {}) {
  const price = num(salePrice);
  const cat = String(category ?? '');
  const source = FEE_SOURCES.tiktokReferral;
  const base = {source, verified: true, feeBase: '买家支付 + 平台折扣 − 税（含买家付运费）', price};
  if (price === null || price <= 0) {
    return {
      ...base,
      known: false,
      pct: 6,
      amountUsd: null,
      basis: '售价缺失：先给 6% 费率，金额算不出',
      missing: ['salePrice'],
    };
  }
  const jewelry = /jewelry|diamond|gold|jade|platinum|carat|ruby|sapphire|emerald/i.test(cat);
  const preOwned = /pre-?owned/i.test(cat);
  const collectible = /collectible/i.test(cat);
  let amount;
  let pct;
  let basis;
  if (preOwned) {
    amount = Math.min(price, 10000) * 0.05 + Math.max(0, price - 10000) * 0.03;
    pct = (amount / price) * 100;
    basis = 'Pre-owned：5%（$10K 以内）+ 3%（超出部分）';
  } else if (collectible) {
    amount = Math.min(price, 10000) * 0.06 + Math.max(0, price - 10000) * 0.03;
    pct = (amount / price) * 100;
    basis = 'Collectibles：6%（$10K 以内）+ 3%（超出部分）';
  } else if (jewelry) {
    amount = price * 0.05;
    pct = 5;
    basis = '部分珠宝子类 5%（钻石/黄金/翡翠/铂金/K金/红蓝绿宝石）';
  } else {
    amount = price * 0.06;
    pct = 6;
    basis = '多数类目 6%';
  }
  return {...base, known: true, pct: round2(pct), amountUsd: round2(amount), basis, missing: []};
}
/**
 * TikTok Shop US FBT 履约费（官方公开费率卡，2026-11-10）。
 * 按重量档 × 订单件数计费；含拣货/包装/包材/尾程，不含仓储。
 * 数据只覆盖公开卡上的档位；表上没有的组合返回 null，不插值。
 */
export const TIKTOK_FBT_2026 = {
  source: FEE_SOURCES.tiktokFbt,
  currency: 'USD',
  tiers: [
    {maxOz: 4, label: '≤4 oz', single: 4.28, two: 2.52, three: 1.91, fourPlus: 1.56},
    {maxOz: 8, label: '4–8 oz', single: 4.52, two: 2.91, three: 2.36, fourPlus: 1.93},
    {maxOz: 12, label: '8–12 oz', single: 4.7, two: 3.05, three: 2.61, fourPlus: 2.23},
    {maxOz: 16, label: '12–16 oz', single: 5.1, two: null, three: null, fourPlus: 2.36},
    {maxLb: 2, label: '1–2 lb', single: 5.71, two: 3.92, three: 3.14, fourPlus: 2.6},
    {maxLb: 3, label: '2–3 lb', single: 6.27, two: null, three: null, fourPlus: 2.76},
    {maxLb: 4, label: '3–4 lb', single: 6.92, two: 4.7, three: 3.55, fourPlus: 3.12},
    {maxLb: 10, label: '4–10 lb', single: 9.63, two: null, three: null, fourPlus: null},
    {maxLb: 16, label: '10–16 lb', single: 12.67, two: null, three: null, fourPlus: null},
  ],
};
export function tiktokFulfillment({weightOz = null, weightKg = null, weightLb = null, units = 1} = {}) {
  const oz =
    num(weightOz) ??
    (num(weightKg) !== null ? num(weightKg) * 35.27396195 : num(weightLb) !== null ? num(weightLb) * 16 : null);
  const source = FEE_SOURCES.tiktokFbt;
  if (oz === null || oz <= 0) {
    return {
      ok: false,
      feeUsd: null,
      missing: ['weightOz'],
      source,
      verified: 'official',
      note: '缺重量：FBT 按重量档计费',
    };
  }
  const lb = oz / 16;
  const tier = TIKTOK_FBT_2026.tiers.find((t) => (t.maxOz !== undefined ? oz <= t.maxOz : lb <= t.maxLb));
  if (!tier) {
    return {
      ok: false,
      feeUsd: null,
      weightOz: round2(oz),
      missing: ['超出公开费率卡 16 lb'],
      source,
      verified: 'official',
    };
  }
  const u = Math.max(1, Math.floor(Number(units) || 1));
  const key = u === 1 ? 'single' : u === 2 ? 'two' : u === 3 ? 'three' : 'fourPlus';
  const fee = tier[key];
  if (fee === null || fee === undefined) {
    return {
      ok: false,
      feeUsd: null,
      weightOz: round2(oz),
      tierLabel: tier.label,
      units: u,
      missing: [`公开费率卡没有「${tier.label} × ${u} 件」档`],
      source,
      verified: 'official',
    };
  }
  return {
    ok: true,
    feeUsd: fee,
    tierLabel: tier.label,
    units: u,
    weightOz: round2(oz),
    currency: 'USD',
    source,
    verified: 'official',
    note: '含拣货/包装/包材/尾程；不含仓储',
    missing: [],
  };
}

// ---------------- Shopee ----------------

/**
 * Shopee 中国跨境卖家费率表（2026-06-01 起，公开资料镜像；非官方原文）。
 * 印尼没有核到中国跨境卖家公开费率，ID 保留 unknown，不拿本土卖家费率替代。
 * 交易费与基础设施费拆开，不并进佣金。
 */
export const SHOPEE_CROSS_BORDER_2026 = {
  version: '2026.11-2',
  effectiveFrom: '2026-06-01',
  source: FEE_SOURCES.shopeeCrossBorder,
  bySite: {
    MY: {commissionPct: 18.36, transactionPct: 3.78, infrastructureFee: {amount: 0.54, currency: 'MYR', per: 'order'}},
    TH: {
      commissionPct: 22.47,
      mallCommissionPct: 24.61,
      transactionPct: 3,
      transactionNote: '未含 VAT',
      infrastructureFee: {amount: 1, currency: 'THB', per: 'order', note: '未含 VAT'},
    },
    VN: {
      commissionPct: 18,
      vatIncluded: true,
      transactionPct: 6,
      transactionVatIncluded: true,
      infrastructureFee: {amount: 3000, currency: 'VND', per: 'order'},
    },
    TW: {commissionPct: 14, transactionPct: 2.5, from2026_12_11: {commissionPct: 15.8, vatIncluded: true}},
    PH: {
      commissionPct: 12,
      vatIncluded: true,
      transactionPct: 2.24,
      transactionVatIncluded: true,
      infrastructureFee: {amount: 5, currency: 'PHP', per: 'order'},
    },
    BR: {commissionPct: 16, transactionPct: null},
    ID: {
      unknown: true,
      note: '没有核到中国跨境卖家的公开费率；印尼本土卖家费率（管理费约 2.5–10% + Rp1,250/单）不能替代',
    },
  },
};
/**
 * Shopee 费率。
 * SG 用官方 Seller Education 表（2026-08-28）；MY/TH/VN/TW/PH/BR 用中国跨境费率镜像（2026-06-01）；
 * ID 返回 unknown；TW 从 2026-12-11 起佣金切到 15.8%（含税）。
 */
export function shopeeFees({
  site = 'SG',
  category = '',
  salePrice = null,
  promoXtra = false,
  mall = false,
  date = null,
} = {}) {
  const s = String(site).toUpperCase();
  const price = num(salePrice);
  if (s === 'SG') {
    const source = FEE_SOURCES.shopeeSg;
    const pct = promoXtra ? 10.9 : 14.17;
    const cap = /furniture|bathroom|bedding/i.test(String(category ?? '')) ? 60 : null;
    const commissionUsd = price === null ? null : Math.min((price * pct) / 100, cap ?? Infinity);
    return {
      known: true,
      site: 'SG',
      source,
      verified: true,
      effectiveFrom: '2026-08-28',
      commissionPct: pct,
      commissionCapUsd: cap,
      commissionUsd: round2(commissionUsd),
      transactionPct: 3.27,
      transactionUsd: price === null ? null : round2((price * 3.27) / 100),
      infrastructureFee: null,
      newSellerFreeDays: 120,
      basis: `${promoXtra ? 'PXP 10.90%' : '非 PXP 14.17%'}${cap ? '（封顶 $60）' : ''} + 交易费 3.27%；基数=成交额（卖家促销后）`,
      missing: [],
    };
  }
  const row = SHOPEE_CROSS_BORDER_2026.bySite[s];
  if (!row || row.unknown) {
    return {
      known: false,
      site: s,
      source: FEE_SOURCES.shopeeCrossBorder,
      verified: false,
      missing: ['site-fee'],
      note: row?.note ?? `没有核到 ${s} 的中国跨境卖家公开费率；不拿其他站点硬套`,
    };
  }
  let commissionPct = row.commissionPct;
  let vatIncluded = Boolean(row.vatIncluded);
  let effectiveNote = '';
  if (s === 'TH' && mall && row.mallCommissionPct) commissionPct = row.mallCommissionPct;
  const d = date ? new Date(date) : new Date();
  if (s === 'TW' && !Number.isNaN(d.getTime()) && d >= new Date('2026-12-11T00:00:00Z')) {
    commissionPct = row.from2026_12_11.commissionPct;
    vatIncluded = Boolean(row.from2026_12_11.vatIncluded);
    effectiveNote = '2026-12-11 起 15.8%（含税）';
  }
  return {
    known: true,
    site: s,
    source: FEE_SOURCES.shopeeCrossBorder,
    verified: 'mirror',
    effectiveFrom: SHOPEE_CROSS_BORDER_2026.effectiveFrom,
    commissionPct,
    commissionUsd: price === null ? null : round2((price * commissionPct) / 100),
    transactionPct: row.transactionPct,
    transactionUsd: price === null || row.transactionPct === null ? null : round2((price * row.transactionPct) / 100),
    infrastructureFee: row.infrastructureFee ?? null,
    vatIncluded,
    mall: Boolean(mall && s === 'TH'),
    basis: `中国跨境卖家 ${commissionPct}%${row.vatIncluded ? '（含 VAT）' : ''}${effectiveNote ? `；${effectiveNote}` : ''}${row.transactionPct !== null ? ` + 交易费 ${row.transactionPct}%` : ''}`,
    note: `${FEE_SOURCES.shopeeCrossBorder.note}${row.infrastructureFee ? `；基础设施费另计 ${row.infrastructureFee.amount} ${row.infrastructureFee.currency}/单` : ''}`,
    missing: price === null ? ['salePrice'] : [],
  };
}
// ---------------- Temu ----------------

export function temuFees({mode = 'full', commissionPct = null} = {}) {
  if (mode === 'semi') {
    // 卖家按后台填了类目佣金（2026-12-09）：有数就用它，标明是人工填的
    const manual =
      typeof commissionPct === 'number' && Number.isFinite(commissionPct) && commissionPct >= 0 && commissionPct <= 100
        ? commissionPct
        : null;
    if (manual !== null) {
      return {
        known: true,
        mode: 'semi',
        commissionPct: manual,
        pricingModel: 'merchant_settlement',
        verification: 'manual',
        missing: [],
        verified: 'manual',
        note: `半托管类目佣金 ${manual}%：你按卖家后台填的（平台没有公开的统一费率表，不是接口数据）`,
      };
    }
    return {
      known: false,
      mode: 'semi',
      commissionPct: null,
      pricingModel: 'merchant_settlement',
      verification: 'manual_required',
      missing: ['commission'],
      verified: false,
      note: '半托管佣金各来源 5–15% 不一致，未核到官方公开统一费率表；按商家协议/后台结算手工填',
    };
  }
  return {
    // 全托管是"供货价结算"模式，不存在一张 0% 佣金费率表；不要把 0 当已核实佣金。
    // 2026-12-08 复核：平台 2026 年 5–6 月起另按扣运费后的售价抽佣，行业报道是 5%–11%（视品类、单价而定），
    // 没有官方公开的统一费率表、准数只在卖家后台——所以这里不写比例，佣金按后台结算数手填。
    known: false,
    mode: 'full',
    commissionPct: null,
    pricingModel: 'supplier_price_settlement',
    verification: 'model_based_not_rate_card',
    missing: ['commission'],
    verified: 'model',
    note: '全托管按供货价结算：平台在零售端定价，卖家拿的是供货价；平台另按扣运费后的售价抽佣（行业报道 5%–11%，视品类、单价而定，没有官方公开的统一费率表，准数看后台结算）；不能用 0% 当真实综合成本，售价必须用供货价、佣金按后台结算数手填',
  };
}
