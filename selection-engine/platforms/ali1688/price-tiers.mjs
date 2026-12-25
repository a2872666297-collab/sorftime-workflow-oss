// ali1688/price-tiers.mjs — 1688 报价解析：阶梯价、起订量、以及"不许取中位数"
//
// 实测事实（2026-11-16 / 2026-11-24 真实调用，见 fixtures/README.md）：
//   1. `wholesale_price_range` 是数组，每层 {price, purchase_quantity}，price 是**字符串**。
//      真实形态："5000~499999张" + "0.03"、"≥500000张" + "0.02"、"≥1" + "77"。
//   2. `min_order_quantity` 是"第一层的起订量"，等价于最小起订量；
//      它不代表"任意采购量都能拿到的价格"。
//   3. 同一层内的 price 也可能是区间字符串（如 "2.5-3.8"），必须保留上下界。
//   4. price=0 表示**没采到**：相似品检索 20 条里 17 条 price=0 且 store_name=null（同批真实调用实测）。
//      0 绝不能当"免费"或"0 元成本"。
//   5. 部分工具（产品图搜）根本不返回 `wholesale_price_range` 字段，只给单一 `price`。
//
// 因此本模块的硬约束：
//   - 解析结果里没有"代表价"字段。要报价只能用 unitPriceAtQty(采购量) 取对应层。
//   - 从不计算中位数/均值；区间就是区间（priceMinCny / priceMaxCny / isRange）。
import {num} from '../core/schema.mjs';

/**
 * 解析起订量表达式。
 * 实测形态："≥1"、"≥1000个"、"5000~499999张"、"3000~9999PCS"、"1个起批"。
 * 认不出的形态（如"面议"）返回 minQty:null，绝不猜成 1。
 * @returns {{raw:string, minQty:number|null, maxQty:number|null, unit:string|null}}
 */
export function parseQuantityRule(raw) {
  const s = String(raw ?? '').trim();
  const out = {raw: s, minQty: null, maxQty: null, unit: null};
  if (!s) return out;

  // 区间形态：5000~499999张 / 500-999PCS / 1至10件
  const range = s.match(/([\d,]+(?:\.\d+)?)\s*[~～\-—至]\s*([\d,]+(?:\.\d+)?)\s*(.*)$/);
  if (range) {
    out.minQty = num(range[1].replace(/,/g, ''));
    out.maxQty = num(range[2].replace(/,/g, ''));
    out.unit = cleanQtyUnit(range[3]);
    return out;
  }

  // 单边形态：≥1000个 / 1000pcs / 1个起批
  const single = s.match(/([\d,]+(?:\.\d+)?)\s*(.*)$/);
  if (single) {
    out.minQty = num(single[1].replace(/,/g, ''));
    out.unit = cleanQtyUnit(single[2]);
    return out;
  }

  return out; // "面议" 之类：不知道就是不知道
}

/** 从数量表达式尾部抽出单位：'个' / '张' / 'PCS'；'起批' 这类修饰词去掉 */
function cleanQtyUnit(tail) {
  let u = String(tail ?? '').trim();
  u = u.replace(/^[≥＞><=\s]+/, '');
  u = u.replace(/(起批|起订|以上|以下|左右)$/g, '');
  u = u.replace(/^[\s,，]+|[\s,，]+$/g, '');
  return u || null;
}

/**
 * 解析单层价格。'2.5-3.8' → 区间；'￥2.50' → 2.5；'0'/'' → null（没采到）。
 * @returns {{lowCny:number|null, highCny:number|null, isRange:boolean, raw:string}}
 */
export function parseTierPrice(raw) {
  const s = String(raw ?? '')
    .trim()
    .replace(/[￥¥,，\s]/g, '');
  const out = {lowCny: null, highCny: null, isRange: false, raw: String(raw ?? '')};
  if (!s) return out;

  const range = s.match(/^([\d.]+)\s*[~～\-—至]\s*([\d.]+)$/);
  if (range) {
    const low = positive(range[1]);
    const high = positive(range[2]);
    if (low === null && high === null) return out;
    out.lowCny = low ?? high;
    out.highCny = high ?? low;
    out.isRange = out.lowCny !== out.highCny;
    return out;
  }

  const v = positive(s);
  if (v === null) return out;
  out.lowCny = v;
  out.highCny = v;
  return out;
}

/** 0 / 负数 / 非数字 → null：0 是"没采到"的哨兵，不是价格 */
function positive(v) {
  const n = num(v);
  return n === null || n <= 0 ? null : n;
}

/**
 * 把 wholesale_price_range 归一化成阶梯结构。
 * 关键：返回对象里 **没有 unitPriceCny**（没有确定报价），要报价必须给采购量。
 *
 * @param {Array<{price?:string, purchase_quantity?:string}>|null|undefined} rawTiers
 * @param {{fallbackMoq?:number|string|null}} [opts] 工具没给 tiers 时用 min_order_quantity 兜底
 * @returns {{
 *   tiers: Array<{index:number, minQty:number|null, maxQty:number|null, unit:string|null,
 *     unitLowCny:number|null, unitHighCny:number|null, priceIsRange:boolean,
 *     quantityRaw:string, raw:{price:*, purchaseQuantity:*}}>,
 *   tierCount:number, minOrderQty:number|null, priceMinCny:number|null, priceMaxCny:number|null,
 *   isRange:boolean, quantityBasis:'tiered'|'single-tier'|'none', unitPriceCny:null, note:string
 * }}
 */
export function parseWholesaleTiers(rawTiers, {fallbackMoq = null} = {}) {
  const list = Array.isArray(rawTiers) ? rawTiers : [];
  const tiers = [];

  for (const t of list) {
    const q = parseQuantityRule(t?.purchase_quantity);
    const p = parseTierPrice(t?.price);
    // 半层（有量没价或没量有价）也保留，缺什么标记什么；两层都空的整层丢掉
    if (q.minQty === null && p.lowCny === null) continue;
    tiers.push({
      minQty: q.minQty,
      maxQty: q.maxQty,
      unit: q.unit,
      unitLowCny: p.lowCny,
      unitHighCny: p.highCny,
      priceIsRange: p.isRange,
      quantityRaw: q.raw,
      raw: {price: t?.price ?? null, purchaseQuantity: t?.purchase_quantity ?? null},
    });
  }

  // 按起订量升序：接口给的顺序不保证是阶梯顺序
  tiers.sort((a, b) => (a.minQty ?? Number.POSITIVE_INFINITY) - (b.minQty ?? Number.POSITIVE_INFINITY));
  tiers.forEach((t, i) => {
    t.index = i;
  });

  const prices = tiers.flatMap((t) => [t.unitLowCny, t.unitHighCny]).filter((v) => v !== null);
  const priceMinCny = prices.length ? Math.min(...prices) : null;
  const priceMaxCny = prices.length ? Math.max(...prices) : null;
  const isRange = priceMinCny !== null && priceMaxCny !== null && priceMinCny !== priceMaxCny;

  const fallback = num(fallbackMoq);
  const minOrderQty =
    tiers.length && tiers[0].minQty !== null ? tiers[0].minQty : fallback !== null && fallback > 0 ? fallback : null;

  const quantityBasis = tiers.length > 1 ? 'tiered' : tiers.length === 1 ? 'single-tier' : 'none';
  const note =
    quantityBasis === 'tiered'
      ? `阶梯价 ${tiers.length} 层，报价随采购量变化（${priceMinCny}~${priceMaxCny} 元/件），没有确定单价，必须给采购量`
      : quantityBasis === 'single-tier'
        ? `单层价 ${priceMinCny} 元/件，仅对应起订量 ${minOrderQty ?? '未知'} 起`
        : '该响应没有阶梯价字段（实测产品图搜不返回 wholesale_price_range），只有单一挂牌价或没有价格';

  return {
    tiers,
    tierCount: tiers.length,
    minOrderQty,
    priceMinCny,
    priceMaxCny,
    isRange,
    quantityBasis,
    unitPriceCny: null,
    note,
  };
}

/**
 * 按采购量取对应层的价格。
 * - 量级落到某层且该层价格非区间 → 给确定单价 unitPriceCny
 * - 该层价格本身是区间 → 只给 unitPriceRangeCny，不给单值
 * - 量低于起订量 → 明说不够，不硬套第一层价
 * @returns {{unitPriceCny:number|null, unitPriceRangeCny?:{low:number,high:number}, tierIndex:number|null, reason?:string, requiredMoq?:number, note:string}}
 */
export function unitPriceAtQty(parsed, quantity) {
  const tiers = parsed?.tiers ?? [];
  const qty = num(quantity);

  if (!tiers.length)
    return {unitPriceCny: null, tierIndex: null, reason: 'no-tier', note: '没有阶梯价数据，无法按量报价'};
  if (qty === null || qty <= 0)
    return {unitPriceCny: null, tierIndex: null, reason: 'no-quantity', note: '没有给采购量，1688 阶梯价无法确定单价'};

  const first = tiers[0];
  if (first.minQty !== null && qty < first.minQty) {
    return {
      unitPriceCny: null,
      tierIndex: null,
      reason: 'below-moq',
      requiredMoq: first.minQty,
      note: `采购量 ${qty} 低于起订量 ${first.minQty}`,
    };
  }

  // 阶梯升序：取"起订量门槛已满足"的最后一层（maxQty=null 视为 +∞）
  let chosen = null;
  for (const t of tiers) {
    if (t.minQty !== null && qty >= t.minQty) chosen = t;
  }
  if (!chosen) chosen = tiers[0];

  if (chosen.priceIsRange) {
    return {
      unitPriceCny: null,
      unitPriceRangeCny: {low: chosen.unitLowCny, high: chosen.unitHighCny},
      tierIndex: chosen.index,
      reason: 'tier-price-is-range',
      note: `第 ${chosen.index + 1} 层价格本身是区间 ${chosen.unitLowCny}~${chosen.unitHighCny}，不取中间值`,
    };
  }
  if (chosen.unitLowCny === null) {
    return {
      unitPriceCny: null,
      tierIndex: chosen.index,
      reason: 'tier-price-missing',
      note: `第 ${chosen.index + 1} 层没有价格数据`,
    };
  }
  return {
    unitPriceCny: chosen.unitLowCny,
    tierIndex: chosen.index,
    note: `采购量 ${qty} 落在第 ${chosen.index + 1} 层（${chosen.quantityRaw}），单价 ${chosen.unitLowCny} 元/件`,
  };
}
