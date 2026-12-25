// child-sales.mjs — 蓝海主筛选的多子体月销（2026-12-17 用户定调）
//
// 多子体候选不能拿榜单行 / product_detail 的月销判资格和算账：那可能是父体合计。
// 正确链路：product_variations 列出具体子体 ASIN → 用子体 ASIN 查 variation_sales_trend
// （每次 10 积分，单候选最多查 8 个）→ 用校验通过的子体里最高的月销代表这个候选。
// 父体 ASIN、对不上的 ASIN、空月点（含 null / 空串 / false）都不放行；
// 全零月点按已知零需求（0），不是缺数据。product_variations.sales_volume 只是近 7 天页面快照
// （-1 是没更新、不是 0），这里只拿它决定先查谁，不当月销。

import {verifiedChildSalesTrend, hasVariantProperty} from '../../economics/claim-evidence.mjs';
import {salesCaliber} from '../../economics/sales-caliber.mjs';
import {isBudgetStopError} from '../../platforms/core/budget.mjs';

/** 单个多子体候选最多查几个子体的 variation_sales_trend（2026-12-17 用户定调） */
export const MAX_CHILD_TREND_LOOKUPS = 8;

const lower = (v) =>
  String(v ?? '')
    .trim()
    .toLowerCase();
// Property 是否算规格属性只认共享校验器 economics/claim-evidence.mjs 的 hasVariantProperty（同一判断源）。

/**
 * 怎么确认“这个 ASIN 不是父体”（2026-12-17 评审延期小问题补）：
 * - detail_parent_asin：product_detail 带了 parent_asin，直接采信（parentId = 它）；
 * - query_not_in_variants_table：查询 ASIN 不在变体表里 → 当父体处理；
 * - query_row_without_property：详情没给 parent_asin，查询 ASIN 在变体表里但没有规格属性（空 Property）→ 当父体处理（不查不放行）；
 * - query_row_has_property：详情没给 parent_asin，查询 ASIN 在变体表里且带规格属性（具体子体的常见形态）→ 按子体放行，并标出依据；
 * - unknown：没有查询 ASIN。
 * 不论走哪条，具体子体都还要过 verifiedChildSalesTrend（在变体表里、带非空规格属性、趋势回包 ASIN 对得上、至少一个合法数字月点）。
 */
export function parentBasisOf({asin = null, parentAsin = null, variants = null} = {}) {
  const list = Array.isArray(variants?.variants) ? variants.variants : Array.isArray(variants) ? variants : [];
  const explicit = lower(parentAsin);
  if (explicit) return {parentId: explicit, parentCheck: 'detail_parent_asin'};
  const queryId = lower(asin);
  if (!queryId) return {parentId: null, parentCheck: 'unknown'};
  const row = list.find((v) => lower(v?.asin) === queryId);
  if (!row) return {parentId: queryId, parentCheck: 'query_not_in_variants_table'};
  if (!hasVariantProperty(row)) return {parentId: queryId, parentCheck: 'query_row_without_property'};
  return {parentId: null, parentCheck: 'query_row_has_property'};
}

/**
 * 排“先查哪几个子体”。
 * 页面快照有值（近 7 天更新过、>=0）的排前面、大的先查；快照 -1 归一成 null 的排在后面。
 * 同值 / 缺值保持接口顺序（Array.prototype.sort 稳定）。快照只决定顺序，不参与任何判定数字。
 * 父体 ASIN 不查：parentAsin（详情 parent_asin 或推断出的父体）命中就跳过；
 * 没有规格属性（空 Property）的行也不是可确认的具体子体（父体没有规格）——不管它是不是查询 ASIN 自己，一律跳过。
 * @param {object|Array} variants fromProductVariations() 的归一化回包
 * @param {{max?:number, parentAsin?:string|null}} [opts]
 * @returns {{total:number, picked:Array<{asin:string, property:string|null}>, omitted:number}}
 */
export function orderChildrenForLookup(variants, {max = MAX_CHILD_TREND_LOOKUPS, parentAsin = null} = {}) {
  const list = Array.isArray(variants?.variants) ? variants.variants : Array.isArray(variants) ? variants : [];
  const seen = new Set();
  const rows = [];
  for (const v of list) {
    const asin = String(v?.asin ?? '').trim();
    const key = asin.toLowerCase();
    if (!asin || seen.has(key)) continue;
    // 详情带 parent_asin 时，父体 ASIN 不是具体子体：就算接口把父体自己也列进变体表，也不查、不放行。
    if (parentAsin && key === lower(parentAsin)) continue;
    // 2026-12-17 复评补：空 Property 行不是具体子体（父体/无规格行）。不只跳过“查询行”，
    // 查询 ASIN 是带规格的子体、变体表里同时还列着父体空 Property 行时，父体行同样不能查。
    if (!hasVariantProperty(v)) continue;
    seen.add(key);
    rows.push(v);
  }
  rows.sort((a, b) => {
    const av = Number.isFinite(a?.salesVolume) && a.salesVolume >= 0 ? a.salesVolume : -1;
    const bv = Number.isFinite(b?.salesVolume) && b.salesVolume >= 0 ? b.salesVolume : -1;
    return bv - av;
  });
  const cap = Number.isFinite(Number(max)) ? Math.max(0, Math.floor(Number(max))) : MAX_CHILD_TREND_LOOKUPS;
  return {
    total: rows.length,
    picked: rows.slice(0, cap).map((v) => ({asin: String(v.asin).trim(), property: v.property ?? null})),
    omitted: Math.max(0, rows.length - cap),
  };
}

/**
 * 从已查到的子体趋势里挑代表子体：校验通过的子体里月销最高的那个。
 * 校验复用 dive 同一套 verifiedChildSalesTrend：子体必须在变体表里、带非空规格属性、不是父体、
 * 趋势回包 ASIN 对得上、至少一个合法数字月点。
 * @param {{asin?:string|null, parentAsin?:string|null, variants?:object|null, trends?:Array<{asin:string, trend?:object|null, error?:string|null}>, asOf?:string|Date|null}} p
 */
export function selectRepresentativeChild({
  asin = null,
  parentAsin = null,
  variants = null,
  trends = [],
  asOf = null,
} = {}) {
  const list = Array.isArray(variants?.variants) ? variants.variants : Array.isArray(variants) ? variants : [];
  // verifiedChildSalesTrend 只认 {variants:[...]} 对象形状；裸数组先归一，避免“能识别但校验恒拒”的半兼容。
  const variantsNorm = Array.isArray(variants) ? {variants} : variants;
  const total = list.length;
  const basis = parentBasisOf({asin, parentAsin, variants: variantsNorm});
  const product = {variationCount: Math.max(total, 2), parentId: basis.parentId};
  const parentReason =
    basis.parentCheck === 'query_row_without_property'
      ? '父体 ASIN 不是具体子体（详情没给 parent_asin，查询行没有规格属性）'
      : '父体 ASIN 不是具体子体';
  const checked = [];
  const pointsByAsin = new Map();
  for (const t of Array.isArray(trends) ? trends : []) {
    const childAsin = String(t?.asin ?? '').trim();
    if (!childAsin) continue;
    const variant = list.find((v) => lower(v?.asin) === lower(childAsin)) ?? null;
    if (product.parentId && lower(childAsin) === product.parentId) {
      checked.push({asin: childAsin, ok: false, reason: parentReason});
      continue;
    }
    // 空 Property 行按父体/非具体子体拒绝；共享校验器 verifiedChildSalesTrend 现在也查同一条，
    // 这里保留是为了给出更具体的原因（查询 ASIN 是子体时 parentId 为 null，不靠 parentId 也能拒）。
    if (!hasVariantProperty(variant)) {
      checked.push({
        asin: childAsin,
        ok: false,
        reason: variant
          ? '不是具体子体（变体表里这一行没有规格属性，按父体/非具体子体处理）'
          : '不是变体表里的具体子体',
      });
      continue;
    }
    const verified = verifiedChildSalesTrend({
      asin: childAsin,
      product,
      variants: variantsNorm,
      childSalesTrend: t?.trend ?? null,
    });
    if (!verified) {
      const trendAsin = String(t?.trend?.asin ?? '').trim();
      const reason = t?.error
        ? `查询失败：${String(t.error).slice(0, 80)}`
        : trendAsin && lower(trendAsin) !== lower(childAsin)
          ? `趋势回包 ASIN ${trendAsin} 对不上子体 ${childAsin}`
          : '不是变体表里的具体子体，或没有合法月点（null/空串/非数字不算 0）';
      checked.push({asin: childAsin, ok: false, reason});
      continue;
    }
    const cal = salesCaliber({points: verified.points, asOf});
    if (cal.recommendedMonthlySales === null) {
      checked.push({asin: childAsin, ok: false, reason: '子体月销算不出'});
      continue;
    }
    pointsByAsin.set(childAsin, verified.points);
    checked.push({
      asin: childAsin,
      ok: true,
      property: variant?.property ?? null,
      monthlySales: cal.recommendedMonthlySales,
      caliberLabel: cal.caliberLabel,
      latestFullMonth: cal.latestFullMonth,
      months: verified.points.length,
      zeroDemand: cal.recommendedMonthlySales === 0,
    });
  }
  const valid = checked.filter((c) => c.ok && c.monthlySales !== null);
  if (!valid.length) {
    return {
      ok: false,
      monthlySales: null,
      child: null,
      checked,
      childTrend: null,
      parentCheck: basis.parentCheck,
      reason: '没有校验通过的子体月销',
    };
  }
  let best = valid[0];
  for (const c of valid) {
    if (c.monthlySales > best.monthlySales) best = c;
  }
  // 代表子体已校验过的月点序列随结果带出：算账走 dive 时直接复用，不再重复花 10 积分查同一次。
  return {
    ok: true,
    monthlySales: best.monthlySales,
    child: best,
    checked,
    childTrend: {asin: best.asin, points: pointsByAsin.get(best.asin) ?? []},
    parentCheck: basis.parentCheck,
    reason: null,
  };
}

/**
 * 列子体 + 逐个查子体趋势 + 挑代表子体。取数函数由调用方注入，方便离线测试。
 * 额度 / 调用上限 / 连续失败熔断 / 账号额度停机必须往上抛，让主流程停整轮，不能吞成“子体没数据”。
 * @param {{asin:string, parentAsin?:string|null, variants:object|null, fetchTrend:Function, asOf?:string|Date|null, maxLookups?:number}} p
 */
export async function resolveBlueoceanChildSales({
  asin,
  parentAsin = null,
  variants = null,
  fetchTrend = null,
  asOf = null,
  maxLookups = MAX_CHILD_TREND_LOOKUPS,
} = {}) {
  const basis = parentBasisOf({asin, parentAsin, variants});
  const {total, picked, omitted} = orderChildrenForLookup(variants, {
    max: maxLookups,
    parentAsin: basis.parentId,
  });
  const base = {
    asin: asin ?? null,
    parentCheck: basis.parentCheck,
    total,
    checkedCount: 0,
    withTrend: 0,
    omitted,
    maxLookups,
  };
  if (!total) {
    return {
      ...base,
      ok: false,
      monthlySales: null,
      child: null,
      checked: [],
      reason: '变体表里没有子体 ASIN（父体 ASIN 不是具体子体，不能当子体月销）',
    };
  }
  if (typeof fetchTrend !== 'function') {
    return {...base, ok: false, monthlySales: null, child: null, checked: [], reason: '没有可用的子体月销趋势查询'};
  }
  const trends = [];
  for (const child of picked) {
    try {
      const trend = await fetchTrend(child.asin);
      trends.push({asin: child.asin, trend});
    } catch (err) {
      // 预算 / 熔断 / 账号额度停机（CircuitOpenError、QuotaExceeded 也算）必须往上抛，让主流程停整轮。
      if (isBudgetStopError(err)) throw err;
      trends.push({asin: child.asin, trend: null, error: String(err?.message ?? err).slice(0, 80)});
    }
  }
  const rep = selectRepresentativeChild({asin, parentAsin, variants, trends, asOf});
  const withTrend = rep.checked.filter((c) => c.ok).length;
  return {
    ...base,
    ok: rep.ok,
    monthlySales: rep.monthlySales,
    child: rep.child,
    checked: rep.checked,
    childTrend: rep.childTrend ?? null,
    parentCheck: rep.parentCheck ?? basis.parentCheck,
    checkedCount: picked.length,
    withTrend,
    reason: rep.ok
      ? null
      : `多子体共 ${total} 个子体，查了 ${picked.length} 个趋势，没拿到一个可用的子体月销（父体 ASIN、对不上的 ASIN、空月点都不放行）`,
  };
}
