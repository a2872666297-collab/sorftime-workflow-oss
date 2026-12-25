// claim-evidence.mjs — 把 Listing 的属性、变体接口和买家评论放在一起对账。
//
// 为什么要有这份：2026-12-16 的 B0FJW9RFT4 深挖里，标题/主图写 4 件，属性却写
// Number of Items=2；我们只在报告里留了一句“冲突、待样本”，没有读买家评论。Sorftime
// Agent 查了同父体价格、FBA 和评论原文，发现实收 4 件、属性值是父体共享残留，并发现
// 标题写 Leather 而属性是 Faux Leather。本模块只做证据归并，不下法律或材质结论。

const COUNT_ATTR_NAMES = new Set([
  'number of items',
  'unit count',
  'item package quantity',
  'package quantity',
  'number of pieces',
  'piece count',
]);

const MATERIAL_ATTR_NAMES = new Set(['material', 'material type', 'fabric type', 'outer material', 'leather type']);

const WORD_NUMBER = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

const lower = (v) =>
  String(v ?? '')
    .trim()
    .toLowerCase();
/**
 * 变体行有没有可用的规格属性（如 Color:Black）。
 * 2026-12-17 收紧：空/纯空白之外，'[]'、'{}' 这类空容器文本、'0' / '0.00' 这类零值文本
 * （含小数点前后缺省与科学计数写法：'.0'、'0.'、'0e0'、'0.0e5'、'-0' 等），
 * 以及 'null' / 'undefined' / 'none' / 'n/a' / 'na' / 'nan' / '-' 等占位文本都不算规格属性；
 * 父体/无规格行不是可确认的具体子体（dive 与蓝海主筛选共用这一条判断）。
 */
const PLACEHOLDER_PROPERTY_TEXTS = new Set([
  'null',
  'undefined',
  'none',
  'n/a',
  'na',
  'nan',
  'true',
  'false',
  '-',
  '--',
]);
export function hasVariantProperty(v) {
  const raw = v?.property;
  if (typeof raw === 'number') return Number.isFinite(raw) && raw !== 0;
  if (typeof raw !== 'string') return false;
  const text = raw.trim();
  if (!text) return false;
  if (PLACEHOLDER_PROPERTY_TEXTS.has(text.toLowerCase())) return false;
  if (/^\[\s*\]$/.test(text) || /^\{\s*\}$/.test(text)) return false;
  // 零值：整数/小数/科学计数写法都要判空（.0、0.、0e0、0.0E+5、-.0 等）；0.1、.5、1e0 等非零值不命中
  if (/^[+-]?(?:0+(?:\.0*)?|\.0+)(?:e[+-]?\d+)?$/i.test(text)) return false;
  return true;
}
const integerIn = (v) => {
  const m = String(v ?? '').match(/\b(\d{1,3})\b/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const uniq = (xs) => [...new Set(xs)];

/** 这个 ASIN 是否属于多子体家族（有声明数 >1，或变体明细里目标只是其中一个子体）。 */
export function isVariantFamily({asin, product = null, variants = null} = {}) {
  const list = Array.isArray(variants?.variants) ? variants.variants : [];
  const declared = integerIn(product?.variationCount);
  const id = lower(asin);
  const target = list.find((v) => lower(v?.asin) === id) ?? null;
  return (declared !== null && declared > 1) || (Boolean(target) && list.length > 1);
}

/**
 * 只接受“当前 ASIN 确实是变体表里的具体子体，并且这份 variation_sales_trend 的 asin 就是它、
 * 至少有一个合法数字月点”的数据。父体 ASIN、目标不在变体表、目标行没有规格属性（空/纯空白 Property，
 * 父体/无规格行不是可确认的具体子体）、别的 ASIN 的趋势、空/非数字点都返回 null。
 * 2026-12-17：Property 校验下沉到共享校验器——dive（skuSalesAttributionGuard）与蓝海主筛选共用同一个判断源，
 * 堵住 dive 在“父体 ASIN 被列进变体表且 Property 为空”时可能放行的边界。
 */
export function verifiedChildSalesTrend({asin, product = null, variants = null, childSalesTrend = null} = {}) {
  const id = lower(asin);
  if (!id || !isVariantFamily({asin, product, variants})) return null;
  const list = Array.isArray(variants?.variants) ? variants.variants : [];
  const target = list.find((v) => lower(v?.asin) === id) ?? null;
  if (!target) return null;
  if (!hasVariantProperty(target)) return null;
  if (lower(product?.parentId) === id) return null;
  if (lower(childSalesTrend?.asin) !== id) return null;
  const points = (Array.isArray(childSalesTrend?.points) ? childSalesTrend.points : []).filter(
    (p) => p && typeof p.sales === 'number' && Number.isFinite(p.sales) && p.sales >= 0,
  );
  if (!points.length) return null;
  return {asin: String(asin), points, latest: points[points.length - 1]};
}

/** 从标题、属性文案或评论里抓“数字 + pack/pcs/pieces/count”和“set/pack of N”的数量线索。 */
export function packCountsFromText(text) {
  const s = String(text ?? '');
  if (!s.trim()) return [];
  const found = [];
  for (const m of s.matchAll(/\b(\d{1,3})\s*[- ]?\s*(?:pack|pcs|pc|pieces?|count)\b/gi)) {
    found.push(Number(m[1]));
  }
  for (const m of s.matchAll(/\b(?:set|pack)\s+of\s+(\d{1,3})\b/gi)) {
    found.push(Number(m[1]));
  }
  const wordPattern = Object.keys(WORD_NUMBER).join('|');
  for (const m of s.matchAll(new RegExp(`\\b(${wordPattern})\\s*[- ]?\\s*(?:pack|pieces?|pcs)\\b`, 'gi'))) {
    found.push(WORD_NUMBER[m[1].toLowerCase()]);
  }
  for (const m of s.matchAll(new RegExp(`\\bset\\s+of\\s+(${wordPattern})\\b`, 'gi'))) {
    found.push(WORD_NUMBER[m[1].toLowerCase()]);
  }
  return uniq(found.filter((n) => Number.isInteger(n) && n > 0 && n <= 200));
}

const clip = (s, n = 150) => {
  const x = String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return x.length > n ? `${x.slice(0, n)}…` : x;
};

function materialAttrs(attributes) {
  const rows = Array.isArray(attributes) ? attributes : [];
  return rows
    .filter((a) => a && MATERIAL_ATTR_NAMES.has(lower(a.name)))
    .map((a) => ({name: String(a.name), value: String(a.value ?? '')}))
    .filter((a) => a.value.trim());
}

function syntheticLeatherWords(value) {
  return /\b(?:faux|synthetic|artificial|microfiber|microfibre|vinyl|pu|polyurethane)\b/i.test(String(value ?? ''));
}

/**
 * @param {object} p
 * @param {string|null} [p.title]
 * @param {Array<{name:string,value:string}>|null} [p.attributes] fromProductContent 的 attributes
 * @param {number|null} [p.manualItems] --items 手工填的件数
 * @param {object|null} [p.reviews] fetchProductReviews(... {reviewType:'Both'}) 的归一化回包
 */
export function analyzeListingClaims({title = null, attributes = null, manualItems = null, reviews = null} = {}) {
  const titlePack =
    /\b(?:\d{1,3}\s*[- ]?\s*(?:pack|pcs|pc|pieces?|count)|(?:set|pack)\s+of\s+\d{1,3}|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*[- ]?\s*(?:pack|pieces?|pcs))\b/i.test(
      String(title ?? ''),
    )
      ? packCountsFromText(title)
      : [];
  const attrRows = Array.isArray(attributes) ? attributes : [];
  const countAttrs = attrRows
    .filter((a) => a && COUNT_ATTR_NAMES.has(lower(a.name)))
    .map((a) => ({name: String(a.name), raw: String(a.value ?? ''), value: integerIn(a.value)}))
    // Amazon 的 "Unit Count" 有时是长度/容量（例如 6 Feet），不是件数。只认写了 Count／纯数字的；
    // 不认会把“6 Feet”读成6件，和 Number of Items=1 假冲突。
    .filter((a) => {
      if (a.value === null) return false;
      if (lower(a.name) === 'unit count' && !/\bcount\b/i.test(a.raw) && !/^\d+$/.test(a.raw.trim())) return false;
      return true;
    });

  const reviewPack = new Map(); // count -> {count, samples:Set<string>}
  const reviewMaterial = [];
  const list = Array.isArray(reviews?.reviews) ? reviews.reviews : [];
  for (const r of list) {
    const variantNums = packCountsFromText(r?.variant);
    const textBlob = [r?.title, r?.body].filter(Boolean).join(' — ');
    const textNums = packCountsFromText(textBlob);
    for (const [value, source] of [...variantNums.map((n) => [n, 'variant']), ...textNums.map((n) => [n, 'text'])]) {
      const e = reviewPack.get(value) ?? {value, reviews: new Set(), samples: []};
      e.reviews.add(r);
      if (e.samples.length < 3)
        e.samples.push(`${source}${r?.variant ? `「${clip(r.variant, 50)}」` : ''}：${clip(r?.title || r?.body, 110)}`);
      reviewPack.set(value, e);
    }
    if (/\b(?:leather|faux|synthetic|microfiber|microfibre|vinyl|polyurethane)\b/i.test(textBlob)) {
      if (reviewMaterial.length < 4) reviewMaterial.push(`${clip(r?.variant, 55)}｜${clip(r?.title || r?.body, 110)}`);
    }
  }
  const reviewedPack = [...reviewPack.values()]
    .map((x) => ({value: x.value, reviews: x.reviews.size, samples: x.samples}))
    .sort((a, b) => b.reviews - a.reviews);
  const distinct = uniq([
    ...titlePack,
    ...countAttrs.map((a) => a.value),
    ...(Number.isFinite(manualItems) && manualItems > 0 ? [manualItems] : []),
  ]).sort((a, b) => a - b);
  const packConflict = distinct.length > 1;
  const mats = materialAttrs(attributes);
  const titleLeather = /\bleather\b/i.test(String(title ?? ''));
  const syn = mats.filter((m) => syntheticLeatherWords(m.value));
  const materialConflict = titleLeather && syn.length > 0;

  const warnings = [];
  const lines = [];
  if (packConflict) {
    const attrText = countAttrs.map((a) => `${a.name}=${a.raw}`).join('、') || '无数量属性';
    const reviewText = reviewedPack.length
      ? reviewedPack.map((x) => `${x.value}件×${x.reviews}条评论线索`).join('；')
      : '评论没给数字线索';
    warnings.push(
      `件数冲突：标题 ${titlePack.join('/') || '未写'} 件，属性 ${attrText}${manualItems !== null ? `，手工 --items=${manualItems}` : ''}；${reviewText}。件数按手工/评论支持值做成本时，平台 FBA、重量可能还是按属性写的另一规格取的，必须重取该子体的费用，不能混用。`,
    );
    lines.push(
      `- 标题件数：${titlePack.join(' / ') || '未写'}；属性：${attrText}${manualItems !== null ? `；手工 --items=${manualItems}` : ''}`,
    );
    if (reviewedPack.length) {
      lines.push(`- 买家评论的件数线索：${reviewText}`);
      const best = reviewedPack.find((x) => x.samples.length)?.samples?.[0];
      if (best) lines.push(`- 评论原文例：${best}`);
    }
    lines.push(
      '- 怎么用：评论能支持“卖家实际发的件数”，但不能替代样品；更重要的是 FBA 费、重量要按最终发货的那个子体重取，不能拿 2 件装费用套 4 件装。',
    );
  }
  if (materialConflict) {
    warnings.push(
      `标题/属性材质冲突：标题含 leather，但属性材料写 ${syn.map((m) => `${m.name}=${m.value}`).join('、')}。按低成本普通款/头层牛皮做采购或专利判断前，先拿样本确认真实材质。`,
    );
    lines.push(
      `- 材质：标题含 leather；属性 ${syn.map((m) => `${m.name}=${m.value}`).join('、')}${reviewMaterial.length ? `；买家评论里也出现：${reviewMaterial[0]}` : ''}`,
    );
  }
  if (!warnings.length) return null;
  return {
    checkedAt: new Date().toISOString(),
    input: {
      title: title ?? null,
      manualItems: Number.isFinite(manualItems) ? manualItems : null,
      reviewCount: list.length,
    },
    packCount: {
      titleValues: titlePack,
      attributeValues: countAttrs.map((a) => ({name: a.name, raw: a.raw, value: a.value})),
      manualItems: Number.isFinite(manualItems) ? manualItems : null,
      distinct,
      conflict: packConflict,
      reviewClues: reviewedPack,
    },
    material: {
      titleHasLeatherWord: titleLeather,
      attributeValues: mats,
      syntheticAttributeValues: syn,
      conflict: materialConflict,
      reviewSnippets: reviewMaterial,
    },
    warnings,
    lines,
  };
}

/**
 * 父体/变体销量防呆。Amazon 多子体的 ASIN 页/序列经常回父体聚合量，不能直接当子体月销。
 * product_variations.sales_volume 是页面销售快照：近 7 天更新过才给数，超过 7 天没更新返回 -1
 * （不是 0），0 是销量 0。单子体月销要看 variation_sales_trend，且要传具体子体 ASIN；拿到了
 * childSalesTrend 才可以按该子体月销算。没拿到时，不能把 ASIN 级月销/均值乘到单 SKU 毛利上。
 *
 * @param {object} p
 * @param {string} p.asin
 * @param {object|null} p.product normalized product
 * @param {object|null} p.variants fromProductVariations() 的归一化回包
 * @param {number|null} p.reportedMonthlySales review 前的 ASIN 级月销（诊断用）
 * @param {object|null} p.childSalesTrend 用本子体 ASIN 调 variation_sales_trend 的回包（含 asin/points）
 * @returns {object} blocked=true 时，调用方必须隐藏该 SKU 的月利润并按父体聚合量对待
 */
export function skuSalesAttributionGuard({
  asin,
  product = null,
  variants = null,
  reportedMonthlySales = null,
  childSalesTrend = null,
} = {}) {
  const list = Array.isArray(variants?.variants) ? variants.variants : [];
  const declared = integerIn(product?.variationCount);
  const id = lower(asin);
  const target = list.find((v) => lower(v?.asin) === id) ?? null;
  const family = isVariantFamily({asin, product, variants});
  const known = list.filter((v) => Number.isFinite(v?.salesVolume) && v.salesVolume >= 0);
  if (!family) {
    return {
      blocked: false,
      reason: null,
      asin: asin ?? null,
      declaredVariations: declared,
      observedVariations: list.length,
      targetVariant: target,
      targetSalesVolume: target?.salesVolume ?? null,
      knownChildSales: known.map((v) => ({asin: v.asin, property: v.property, salesVolume: v.salesVolume})),
      reportedMonthlySales: reportedMonthlySales ?? null,
    };
  }
  const targetValue = Number.isFinite(target?.salesVolume) ? target.salesVolume : null;
  const childTrend = verifiedChildSalesTrend({asin, product, variants, childSalesTrend});
  if (childTrend) {
    return {
      blocked: false,
      reason: null,
      asin: asin ?? null,
      attribution: 'variation_sales_trend',
      declaredVariations: declared,
      observedVariations: list.length,
      targetFound: Boolean(target),
      targetVariant: target,
      targetSalesVolume: targetValue,
      knownChildSales: known.map((v) => ({asin: v.asin, property: v.property, salesVolume: v.salesVolume})),
      missingChildSales: list.length - known.length,
      reportedMonthlySales: reportedMonthlySales ?? null,
      childSalesTrend: {
        asin: childTrend.asin,
        months: childTrend.points.length,
        latest: childTrend.latest,
      },
    };
  }
  // 2026-12-17：blocked reason 按受阻原因分四类写清楚（blocked 判定与其他字段不变）：
  //   ① 当前 ASIN 自己就是这一族的父体（product.parentId === asin）→ 即便是它自己的趋势也不采用；
  //   ② 目标 ASIN 不在变体表里（不能确认是具体子体）；
  //   ③ 目标行在表里但没有可用规格属性（空/占位 Property，按父体/非具体子体处理）；
  //   ④ 有规格属性但趋势没拿到/没通过（未取到、ASIN 对不上或空月点）。
  const asinIsParent = Boolean(id) && lower(product?.parentId) === id;
  const targetHasProp = Boolean(target) && hasVariantProperty(target);
  const familySize = declared ?? list.length;
  const headText = asinIsParent
    ? `父体/变体销量防呆：该 ASIN 是这一族的父体 ASIN（parentId 就是它自己），不是具体子体；ASIN 级月销 ${reportedMonthlySales ?? '缺'} 不能直接当作某个子体的销量。`
    : !target
      ? `父体/变体销量防呆：目标 ASIN 不在变体表里，不能确认它是这一族（${familySize} 个变体）的具体子体；ASIN 级月销 ${reportedMonthlySales ?? '缺'} 不能直接当作这个子体的销量。`
      : !targetHasProp
        ? `父体/变体销量防呆：该 ASIN 在变体表里，但这一行没有可用的规格属性（Property 为空或占位文本），按父体/非具体子体处理（这一族共 ${familySize} 个变体）；ASIN 级月销 ${reportedMonthlySales ?? '缺'} 不能直接当作这个子体的销量。`
        : `父体/变体销量防呆：该 ASIN 是 ${familySize} 个变体之一；ASIN 级月销 ${reportedMonthlySales ?? '缺'} 不能直接当作这个子体的销量。`;
  const snapshotText = asinIsParent
    ? targetValue !== null
      ? `（该 ASIN 快照 ${targetValue}）`
      : '（该 ASIN 无快照/缺）'
    : target === null
      ? '（目标 ASIN 无快照）'
      : targetValue !== null
        ? `（本子体 ${targetValue}）`
        : '（本子体为 -1/缺）';
  const tailText = asinIsParent
    ? '即便是这个 ASIN 自己的 variation_sales_trend 月销也不采用；月利润/备货不能按父体聚合量乘单件利润。'
    : targetHasProp
      ? '没拿到这个子体 ASIN 的有效 variation_sales_trend 月销（未取到、ASIN 对不上或空月点）；月利润/备货不能按父体聚合量乘单件利润。'
      : '没有采用这个 ASIN 的 variation_sales_trend 月销；月利润/备货不能按父体聚合量乘单件利润。';
  return {
    blocked: true,
    asin: asin ?? null,
    declaredVariations: declared,
    observedVariations: list.length,
    targetFound: Boolean(target),
    targetVariant: target,
    targetSalesVolume: targetValue,
    knownChildSales: known.map((v) => ({asin: v.asin, property: v.property, salesVolume: v.salesVolume})),
    missingChildSales: list.length - known.length,
    reportedMonthlySales: reportedMonthlySales ?? null,
    reason:
      headText +
      `product_variations 的 sales_volume 是近 7 天更新过的页面快照，超过 7 天没更新是 -1（不是 0），0 是销量 0；` +
      `有快照的只有 ${known.length}/${list.length} 个子体${snapshotText}。` +
      tailText,
  };
}
