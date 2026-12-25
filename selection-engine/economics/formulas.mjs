// formulas.mjs — 经济学层的纯公式（无副作用），供 unit-economics / inputs 共用。
//
// 单独成文件的原因：inputs.mjs 需要 ACOS/转化率公式，而 unit-economics.mjs 又要支持
// "直接传 {market, keyword} 记录"的简写（内部调用 inputs.buildOfferInputs）。
// 把公式抽出来才不会有循环依赖。
import {num} from '../platforms/core/schema.mjs';

const round = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);

/**
 * 购买转化率（%）= 销量 / 点击 × 100。
 * clicks 缺失或 ≤0 返回 null（不拿 0 当分母）。
 * 实测：591/16607 = 3.559%，与 search_conversion_rate_90d=3.56 是恒等式。
 */
export function derivePurchaseCvrPct({sales, clicks} = {}) {
  const s = num(sales);
  const c = num(clicks);
  if (s === null || c === null || c <= 0) return null;
  return (s / c) * 100;
}

/**
 * ACOS(%) = CPC / (购买转化率/100 × 客单价) × 100 —— 与 platforms/amazon/keyword.mjs deriveAcos 同式。
 * 反例：storage organizer 的 click_conversion_rate_90d=0.38 不是购买转化率，
 * 拿它算会得到 243%（结论"广告永远打不起"）；真实 CVR=3.5587% 得 25.98%。
 */
export function deriveAcosPct({cpc, purchaseCvrPct, price} = {}) {
  const c = num(cpc);
  const cvr = num(purchaseCvrPct);
  const p = num(price);
  if (c === null || cvr === null || p === null || c < 0 || cvr <= 0 || p <= 0) return null;
  return round((c / ((cvr / 100) * p)) * 100, 2);
}
