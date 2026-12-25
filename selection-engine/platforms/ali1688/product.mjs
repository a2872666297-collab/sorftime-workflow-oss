// ali1688/product.mjs — 1688 offer → productRecord（含供应链扩展）
//
// 两个必须分清的坑（都有真实调用证据）：
//   1. **相似品挂牌价 ≠ 同款报价**。`product_search` / `similar_product` / 图搜返回的是
//      "别的供应商挂出来的同类商品价格"，可以比价、估成本区间，但**不是**你这款商品的确定报价。
//      只有 `product_request` / `product_variations` 拿到的才是这个 offer 自己的报价。
//      所以字段名分开：`similarListingPriceCny` vs `ownOfferPriceCny`，
//      并且用 `isSameProductQuote` 布尔值让下游一眼能判。
//   2. **1688 的销量是批发件数**（sales_of_30d），不是 Amazon 零售月销。
//      写进 marketRecord/productRecord 时必须在 notes 里写清口径，禁止与零售月销混用、相加或直接对比。
//
// 另外：price=0 是"没采到"（实测 similar_product 20 条里 17 条 price=0 且 store_name=null），
// 一律归一化 null，绝不落成 0 元报价。
import {int, num, money, productRecord, provenance} from '../core/schema.mjs';
import {starOf} from '../../knowledge/data-caliber.mjs';
import {parseWholesaleTiers} from './price-tiers.mjs';

/** 销量口径说明：每条 1688 记录都带，避免下游当零售月销用 */
export const WHOLESALE_SALES_NOTE =
  'sales_of_30d 是 1688 近 30 天批发件数（按订单件计），口径 ≠ Amazon 零售月销：不可与零售月销相加、不可当市场容量、不可反推零售动销';

/** 阶梯价说明 */
export const TIERED_PRICE_NOTE =
  '1688 报价是随起订量变化的阶梯价，本记录不做中位数/均值；需要单价时按给定采购量取对应层';

/** 相似品说明 */
export const SIMILAR_LISTING_NOTE =
  '相似品挂牌价：同类商品的供应商挂牌价，不是同款报价；可用于估采购成本区间，不能当确定进价';

const TOOL_BASIS = {
  ali1688_product_request: 'own-offer',
  ali1688_product_variations: 'own-offer',
  ali1688_product_search: 'similar-listing',
  ali1688_product_search_from_image: 'similar-listing',
  ali1688_similar_product: 'similar-listing',
};

/**
 * 报价口径：由工具决定，不由调用方"希望"决定。
 * @returns {{priceBasis:'own-offer'|'similar-listing', isSameProductQuote:boolean, sourceTool:string}}
 */
export function offerBasis(tool) {
  const priceBasis = TOOL_BASIS[tool] ?? 'similar-listing';
  return {priceBasis, isSameProductQuote: priceBasis === 'own-offer', sourceTool: tool};
}

/** 0/负数/缺失 → null：1688 用 0 表示没采到 */
const positiveMoney = (v) => {
  const n = money(v);
  return n === null || n <= 0 ? null : n;
};

/**
 * 单条 1688 offer 归一化。
 * @param {object} item 原始 offer（来自 product_search / product_request / similar_product / 图搜）
 * @param {{tool:string}} opts tool 决定 priceBasis
 */
export function normalizeOffer(item, {tool = 'ali1688_product_search'} = {}) {
  const basis = offerBasis(tool);
  const missing = [];
  if (!item || typeof item !== 'object') throw new Error(`offer 不是对象: ${JSON.stringify(item)}`);

  const tiers = parseWholesaleTiers(item.wholesale_price_range, {fallbackMoq: item.min_order_quantity});

  // 单层且非区间 → 有确定单价；多层/区间 → 不给单值
  let priceCny = null;
  if (tiers.tierCount === 1 && !tiers.isRange) priceCny = tiers.priceMinCny;
  else if (tiers.tierCount === 0) priceCny = positiveMoney(item.price); // 图搜等只给单一挂牌价
  if (priceCny === null) missing.push('price');

  const minOrderQty = tiers.minOrderQty ?? (num(item.min_order_quantity) > 0 ? int(item.min_order_quantity) : null);
  if (minOrderQty === null) missing.push('minOrderQty');
  const stockCount = int(item.stock_count);
  const skuCount = int(item.sku_count);
  // 2026-12-18 审计修 F-014：1688 详情大面积返回“全零占位”（价格/阶梯/起订/库存/规格/近30天销量全 0 或空）。
  // 这是没采到数据，不是“0 元/没货”；标 placeholder，下游按 unknown 处理，不把 0 当数值。
  const placeholder =
    priceCny === null &&
    tiers.tierCount === 0 &&
    minOrderQty === null &&
    !(stockCount > 0) &&
    !(skuCount > 0) &&
    !(int(item.sales_of_30d) > 0);
  if (placeholder) missing.push('placeholder');

  const onlineDate = item.online_date ? String(item.online_date).slice(0, 10) || null : null;

  const base = {
    platform: 'ali1688',
    productId: item.product_id ? String(item.product_id) : null,
    title: item.title ?? null,
    url: item.url ?? null,
    photo: item.photo ?? null,

    priceBasis: basis.priceBasis,
    isSameProductQuote: basis.isSameProductQuote,
    sourceTool: basis.sourceTool,

    priceCny,
    priceRangeCny: {
      min: tiers.priceMinCny,
      max: tiers.priceMaxCny,
      isRange: tiers.isRange,
      currency: 'CNY',
    },
    quantityBasis: tiers.quantityBasis,
    tierCount: tiers.tierCount,
    minOrderQty,
    tiers,
    tierNote: tiers.note,

    sales30: int(item.sales_of_30d),
    salesBasis: 'wholesale-units',
    salesWindowDays: 30,

    storeName: item.store_name ?? null,
    serviceScore: num(item.service_score),
    score: num(item.score),
    reviewCount: int(item.review_count),
    skuCount,
    stockCount,
    repurchaseRate: num(item.repurchase_rate),
    shippingOrigin: item.shipping_origin ?? null,
    shippingTime: item.shipping_time ?? null,
    sellerIdentities: Array.isArray(item.seller_identities) ? item.seller_identities : null,
    offerIdentities: Array.isArray(item.offer_identities) ? item.offer_identities : null,
    isDropShipping: typeof item.is_drop_shipping === 'boolean' ? item.is_drop_shipping : null,
    onlineDate,

    missing,
    placeholder,
    placeholderReason: placeholder
      ? '1688 详情全零占位：价格/阶梯/起订/库存/规格/近30天销量都没返回（没采到数据，不是 0 元/没货）'
      : null,
    dataState: placeholder ? 'unknown' : missing.length ? 'partial' : 'ok',
    raw: item,
  };

  // 口径分离：同款报价放 ownOffer*，相似品放 similarListing* —— 两个字段互斥，另一侧不存在
  // 注意语义边界：own-offer 指"这个 1688 offer 自己的报价"（不是别家挂牌价），
  // 它**不**代表该 offer 与目标商品（如某个 Amazon ASIN）是同款——那需要拿样/图比对另行确认。
  if (basis.isSameProductQuote) {
    base.ownOfferPriceCny = priceCny;
    if (tiers.tierCount) base.ownOfferTiers = tiers.tiers;
    base.comparabilityNote =
      '同款报价：该 1688 offer 自己的阶梯报价，可直接作为这个 offer 的采购价；与目标商品是否同款需另行比对';
  } else {
    base.similarListingPriceCny = priceCny;
    if (tiers.tierCount) base.similarListingTiers = tiers.tiers;
    base.comparabilityNote = `${SIMILAR_LISTING_NOTE}（来源：${tool}）`;
  }

  return base;
}

/** 按记录口径给出 notes */
function notesFor(n, {tool}) {
  const notes = [WHOLESALE_SALES_NOTE, TIERED_PRICE_NOTE];
  if (n.isSameProductQuote) notes.push('本记录价格是同款报价（product_request/variations）');
  else notes.push(`${SIMILAR_LISTING_NOTE}（来源：${tool}）`);
  if (n.quantityBasis === 'tiered') {
    notes.push(
      `本记录阶梯价 ${n.tierCount} 层：${n.priceRangeCny.min}~${n.priceRangeCny.max} 元/件，随采购量变化，price 留空`,
    );
  }
  if (n.tierCount === 0) notes.push('该响应不含阶梯价字段（实测图搜不返回 wholesale_price_range），只有单一挂牌价');
  return notes;
}

/** normalizeOffer → productRecord（+ supply 扩展 + notes） */
export function toProductRecord(n, {tool} = {}) {
  const rec = productRecord({
    platform: 'ali1688',
    id: n.productId,
    parentId: null,
    title: n.title,
    brand: null,
    price: n.priceCny,
    listPrice: null,
    salesMonthly: n.sales30,
    salesMonthlyAmount: null,
    salesYearly: null,
    // score=0 是"还没有评分"的哨兵（见 knowledge/data-caliber.mjs），不是 0 分
    star: starOf('ali1688', n.score),
    reviewCount: n.reviewCount,
    hasAPlus: null,
    hasVideo: null,
    hasBrandStore: null,
    badges: n.offerIdentities,
    variationCount: n.skuCount,
    sellerCount: null,
    buyboxSeller: null, // 1688 没有 buybox 概念，供应商名放 supply.storeName
    onlineDate: n.onlineDate,
    rank: null,
    taxonomy: null,
    peakSeason: null,
    raw: n.raw,
    provenance: provenance(tool ?? n.sourceTool, {}),
  });

  // 契约外的供应链扩展：schema.mjs 的 productRecord 没有这些字段（见 UPGRADE-SPEC 缺口说明）
  rec.supply = {
    salesBasis: n.salesBasis,
    salesWindowDays: n.salesWindowDays,
    salesVolumeMeaning: '近30天批发件数',
    priceBasis: n.priceBasis,
    isSameProductQuote: n.isSameProductQuote,
    sourceTool: n.sourceTool,
    priceCny: n.priceCny,
    priceRangeCny: n.priceRangeCny,
    quantityBasis: n.quantityBasis,
    tierCount: n.tierCount,
    minOrderQty: n.minOrderQty,
    wholesalePriceTiers: n.tiers.tiers,
    similarListingPriceCny: n.similarListingPriceCny,
    ownOfferPriceCny: n.ownOfferPriceCny,
    comparabilityNote: n.comparabilityNote,
    storeName: n.storeName,
    serviceScore: n.serviceScore,
    repurchaseRate: n.repurchaseRate,
    shippingOrigin: n.shippingOrigin,
    shippingTime: n.shippingTime,
    sellerIdentities: n.sellerIdentities,
    offerIdentities: n.offerIdentities,
    isDropShipping: n.isDropShipping,
    stockCount: n.stockCount,
    skuCount: n.skuCount,
    onlineDate: n.onlineDate,
    missing: n.missing,
  };
  rec.notes = notesFor(n, {tool: tool ?? n.sourceTool});
  return rec;
}

/** 从原始响应里取 data；非数组/字符串都算"没有可用数据"，不伪装成空结果 */
function dataOf(raw) {
  if (raw == null) return {items: null, dataAvailable: false, error: '空响应'};
  if (typeof raw === 'string') return {items: null, dataAvailable: false, error: raw};
  const d = raw.data;
  if (d === undefined || d === null) return {items: null, dataAvailable: false, error: '响应缺 data 字段'};
  if (typeof d === 'string') return {items: null, dataAvailable: false, error: d};
  if (Array.isArray(d)) return {items: d, dataAvailable: true, error: null};
  return {items: [d], dataAvailable: true, error: null};
}

/** ali1688_product_search 整页 → {products, notes, ...} */
export function fromProductSearch(raw, {tool = 'ali1688_product_search', page = null} = {}) {
  const {items, dataAvailable, error} = dataOf(raw);
  const products = (items ?? []).map((it) => toProductRecord(normalizeOffer(it, {tool}), {tool}));
  return {
    products,
    page: page ?? raw?.page ?? null,
    pageCount: raw?.page_count ?? null,
    dataAvailable,
    error,
    notes: [WHOLESALE_SALES_NOTE, TIERED_PRICE_NOTE, SIMILAR_LISTING_NOTE],
    provenance: provenance(tool, page ? {page} : {}),
  };
}

/** 图搜 → 同 fromProductSearch，但额外写清"图搜不返回阶梯价" */
export function fromImageSearch(raw, {page = null} = {}) {
  const out = fromProductSearch(raw, {tool: 'ali1688_product_search_from_image', page});
  out.notes = [
    ...out.notes,
    '图搜用于找同类货源，不返回 wholesale_price_range（实测），MOQ 与价格需再用 detail/搜索确认',
  ];
  return out;
}

/** 相似品检索 → 同 fromProductSearch */
export function fromSimilarProduct(raw, {page = null} = {}) {
  return fromProductSearch(raw, {tool: 'ali1688_similar_product', page});
}

/** 单个 offer 详情（product_request）→ {product, notes, ...} */
export function fromProductRequest(raw) {
  const {items, dataAvailable, error} = dataOf(raw);
  if (!dataAvailable || !items?.length) {
    return {
      product: null,
      dataAvailable: false,
      error,
      notes: ['product_request 没有返回可用数据，无法作为采购价输入'],
      provenance: provenance('ali1688_product_request', {}),
    };
  }
  const n = normalizeOffer(items[0], {tool: 'ali1688_product_request'});
  return {
    product: toProductRecord(n, {tool: 'ali1688_product_request'}),
    dataAvailable: true,
    error: null,
    notes: notesFor(n, {tool: 'ali1688_product_request'}),
    provenance: provenance('ali1688_product_request', {product_id: n.productId}),
  };
}

/**
 * 变体（product_variations）。实测该工具可能直接返回字符串"暂无相关数据"，
 * 那时 dataAvailable=false —— 不能当成"这个品没有变体"，只能是"没拿到"。
 */
export function fromVariations(raw) {
  const {items, dataAvailable, error} = dataOf(raw);
  return {
    items: (items ?? []).map((it) => normalizeOffer(it, {tool: 'ali1688_product_variations'})),
    dataAvailable,
    error,
    provenance: provenance('ali1688_product_variations', {}),
  };
}
