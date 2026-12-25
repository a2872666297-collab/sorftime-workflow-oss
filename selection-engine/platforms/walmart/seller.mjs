// walmart/seller.mjs — Walmart 商品子体（变体）销量序列
//
// 实测事实（2026-11-24 真实调用，夹具 fixtures/walmart.product_variation_sales.*.json）：
// 1. `walmart_product_variation_sales_by_product_id` 的工具说明写的是 "variation (child item) sales
//    breakdown"，但**真实回包是一个裸扁平数组 [date, value, date, value, ...]**（没有 {doc,data} 包裹），
//    和 `walmart_product_trend_by_product_id` 同构：日期 "YYYY-MM-DD"、值是**字符串数字**。
//    实测 product 19400063（类目报告里 variants 有 49 个）page=1 返回 31 个日点，**没有变体 ID、
//    没有逐子体行** → 只能当"该商品的日销序列"，不能声称拿到了逐变体拆分（不虚构）。
// 2. 顺序是**新日期在前**（2026-11-24 → 2026-10-25），与 product_trend 的升序相反，
//    所以这里按日期升序重排后再算 summary；否则 summary.latest 会变成最老的那个点。
// 3. 子体商品 5582671626 实测返回字符串 "No data available."（该 product_id 没有这条序列），
//    这必须如实标 noData，不能返回全 0 序列。
// 4. begin_date/end_date 生效：同商品显式给 2026-10-25..2026-11-22 时返回 29 个点（更短区间）。
//    不传时默认近 30 天。
// 5. 若服务端以后改成对象/多段结构，这里会因"非数组"直接抛错，不会静默错读。
import {provenance} from '../core/schema.mjs';
import {parseFlatSeries, seriesSummary} from './trend.mjs';

export const VARIATION_SALES_LIMITS =
  '实测回包是裸扁平日度数组 [date,value,...]，**没有变体 ID / 逐子体行**；' +
  '因此只能当"该商品（父体）的日销序列"，不能当逐变体拆分。子体商品可能返回 "No data available."（标 noData，不当 0）。';

const NO_DATA_SENTINEL = /^(no data available|no relevant data)\.?$/i;

/**
 * 变体销量序列 → {productId, points, summary, noData}。
 * points 已按日期升序（服务端原始顺序是倒序）。
 */
export function fromVariationSales(raw, {productId = null, platform = 'walmart'} = {}) {
  const tool = 'walmart_product_variation_sales_by_product_id';
  const base = {
    platform,
    kind: 'variation-sales',
    productId: productId == null ? null : String(productId),
    limitation: VARIATION_SALES_LIMITS,
  };
  // 实测两种形态（2026-12-07）：有数据时是裸扁平数组；没数据时是 {doc, data:{code:-1, message:"No data available."}}
  let d = raw && typeof raw === 'object' && !Array.isArray(raw) && raw.data !== undefined ? raw.data : raw;
  // 第三种形态（2026-12-08 真跑留痕）：有数据时还多套一层 {code: 0, data: [...]}，序列在再里面一层。
  // 不剥这一层就按"非数组"抛错，整个类目的走势补查跟着中断（当天两个类目就是这么报错的）。
  if (d && typeof d === 'object' && !Array.isArray(d) && Array.isArray(d.data) && Number(d.code) === 0) d = d.data;
  if (typeof d === 'string') {
    if (NO_DATA_SENTINEL.test(d)) {
      return {
        ...base,
        points: [],
        summary: null,
        noData: true,
        reason: d,
        raw,
        provenance: provenance(tool, {product_id: base.productId}),
      };
    }
    throw new Error(`${tool} 返回非预期字符串：${d.slice(0, 80)}`);
  }
  if (!Array.isArray(d)) {
    const code = d && typeof d === 'object' ? Number(d.code ?? d.Code) : null;
    const message = d && typeof d === 'object' ? String(d.message ?? d.Message ?? '') : '';
    if (code === -1 || NO_DATA_SENTINEL.test(message)) {
      return {
        ...base,
        points: [],
        summary: null,
        noData: true,
        reason: message || `code ${code}`,
        raw,
        provenance: provenance(tool, {product_id: base.productId}),
      };
    }
    throw new Error(
      `${tool} 没认出回包形状（既不是扁平数组，也不是 {code, data|message}）：${JSON.stringify(raw).slice(0, 160)}`,
    );
  }
  const points = parseFlatSeries(d);
  points.sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? '')));
  return {
    ...base,
    points,
    summary: seriesSummary(points),
    noData: points.length === 0,
    reason: points.length === 0 ? 'empty-array' : null,
    raw,
    provenance: provenance(tool, {product_id: base.productId}),
  };
}
