// economics/cost-stack/shared.mjs — 单品档案的共用小工具/标签/店铺信号（从 cost-stack.mjs 拆出）
/** 口径日期：Date / ISO 串 / yyyy-MM-dd 都归成 yyyy-MM-dd */
export const dayText = (v) => {
  if (!v) return new Date().toISOString().slice(0, 10);
  const s = v instanceof Date ? v.toISOString() : String(v);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : s;
};
export const round2 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
export const round1 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
export const num = (v) => {
  // Number(null)=0、Number('')=0 —— 不先判空会把"没给"算成 0（例如佣金 0%）
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export const COST_LABELS = {
  goods: '货款',
  duty: '关税',
  freight: '头程',
  referral: '平台佣金',
  fulfillment: '履约/配送费',
  affiliate: '额外佣金/交易费',
  returns: '退货预提',
  ad: '广告费（每单）',
  other: '其他',
};

export function productsAreMtd(demand) {
  return Boolean(demand?.mtd && !demand?.avg3FullMonths);
}

/** 备货计划里"算不出"的各项，中文叫法 */
export const RESTOCK_MISSING = {
  dailySales: '日均销量（没有走势数据，也没给目标日均）',
  unitLandedCost: '单件到岸成本（没有 1688 报价或手工成本）',
  budget: '库存资金预算（--budget）',
  grossProfitPerUnit: '单件毛利（成本行不全）',
};

/**
 * 各平台的店铺档案回包字段不一样，统一成档案能写的一行（2026-12-09）。全空返回 null（这家店什么都没采到就不出这一行）。
 * 只做取数和四则运算：0 照实保留（0 个粉丝是真的 0），不拿 null 冒充、也不拿 0 冒充。
 */
export function shopSignalsOf(rec) {
  if (!rec || typeof rec !== 'object') return null;
  const pick = (o, ...keys) => {
    for (const k of keys) {
      const v = o?.[k];
      if (v !== undefined && v !== null && v !== '') return v;
    }
    return null;
  };
  const numOf = (v) => {
    if (v === null || v === undefined || v === '') return null;
    return typeof v === 'number' ? (Number.isFinite(v) ? v : null) : Number.isFinite(Number(v)) ? Number(v) : null;
  };
  const text = (v) => (v === null ? null : String(v));
  const shop = {
    id: text(pick(rec, 'id', 'shopId', 'shop_id')),
    name: text(pick(rec, 'name', 'shopName', 'shop_name', 'sellerName')),
    shopType: text(pick(rec, 'shopType', 'shop_type', 'managedType')),
    rating: numOf(pick(rec, 'shopStar', 'rating', 'shop_star', 'star', 'score')),
    productCount: numOf(pick(rec, 'productCount', 'product_count', 'itemCount', 'item_count')),
    followers: numOf(pick(rec, 'fansCount', 'followerCount', 'followers', 'fans_count', 'follower_count')),
    reviewCount: numOf(pick(rec, 'reviewCount', 'seller_review_count')),
    location: text(pick(rec, 'location', 'country', 'address')),
  };
  return Object.values(shop).some((v) => v !== null) ? shop : null;
}

/** 对手侧有没有能写的内容（各平台有什么给什么，全空就不出这一节） */
export function hasSignals(sg) {
  return Boolean(
    sg &&
    (sg.ads?.keywordCount || sg.traffic?.top?.length || (sg.rank && sg.rank.min !== null) || sg.seller || sg.shop),
  );
}

export const gateLabel = (g) => (g === 'pass' ? '通过' : g === 'fail' ? '不通过' : '待核');
export const statusLabel = (s) => (s === 'pass' ? '通过' : s === 'fail' ? '不通过' : '待核');
export const patentLabel = (l) =>
  ({
    high: '高（有未过期命中）',
    medium: '中（有命中，法律状态核不了）',
    low: '低',
    unknown: '未知（无命中只代表没查到）',
  })[l] ?? '未知';
export const barrierLabel = (l) => (l === 'low' ? '低' : l === 'medium' ? '中' : l === 'high' ? '高' : '未知');
