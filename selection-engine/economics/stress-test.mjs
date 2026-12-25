// stress-test.mjs — 三情景压力测算（纯函数，2026-12-17 阶段 3）
//
// 从基础成本重新算：售价、货款、退货、佣金随售价、广告各自变化；
// 关税/头程/履约等固定项保持不变。乘数是压力假设（自定线），不是预测。

export const STRESS_SCENARIO_SPECS = Object.freeze({
  conservative: Object.freeze({name: '保守', priceMult: 0.95, goodsMult: 1.15, adMult: 1.3, returnsMult: 1.3}),
  base: Object.freeze({name: '基准', priceMult: 1, goodsMult: 1, adMult: 1, returnsMult: 1}),
  optimistic: Object.freeze({name: '乐观', priceMult: 1.05, goodsMult: 0.95, adMult: 0.7, returnsMult: 0.8}),
});

const num = (v) => {
  if (v === null || v === undefined) return null;
  const text = String(v).replace(/[%,$]/g, '').trim();
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
};
const round2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100;
const roundPct = (v) => Math.round((v + Number.EPSILON) * 100) / 100;

/**
 * @param {object} candidate `p`（含 account）或 account 本身
 * @returns {Array<object>|null} 缺任一必需成本项时返回 null，不补 0 造情景
 */
export function stressScenarios(candidate = {}) {
  const account = candidate?.account ?? candidate ?? {};
  const price = num(candidate?.price ?? account.priceUsd ?? account.price);
  const grossProfit = num(account.grossProfit ?? candidate?.grossProfit);
  const adCost = num(account.adCostPerOrder ?? candidate?.adCostPerOrder);
  const goods = num(account.goods?.usd);
  const returns = num(account.returns?.usd);
  const referral = num(account.referral?.usd);
  if ([price, grossProfit, adCost, goods, returns, referral].some((x) => x === null) || price <= 0) return null;
  if (goods < 0 || returns < 0 || referral < 0 || adCost < 0) return null;

  // 固定项 = 基准总成本去掉随情景调整的三项；四项之和与基准毛利对得上才允许外推。
  const baseTotalCost = round2(price - grossProfit);
  const otherCost = round2(baseTotalCost - goods - returns - referral);
  if (otherCost < -0.011) return null;

  return Object.values(STRESS_SCENARIO_SPECS).map((spec) => {
    const p = round2(price * spec.priceMult);
    const g = round2(goods * spec.goodsMult);
    const r = round2(returns * spec.returnsMult);
    const ref = round2(referral * spec.priceMult);
    const ad = round2(adCost * spec.adMult);
    const other = round2(Math.max(0, otherCost));
    const gp = round2(p - g - r - ref - other);
    const net = round2(gp - ad);
    const marginPct = roundPct((gp / p) * 100);
    return {
      name: spec.name,
      price: p,
      goods: g,
      returns: r,
      referral: ref,
      otherCost: other,
      grossProfit: gp,
      marginPct,
      breakEvenAcosPct: marginPct,
      adCost: ad,
      netAfterAd: net,
      note: `售价×${spec.priceMult}、货款×${spec.goodsMult}、广告×${spec.adMult}、退货×${spec.returnsMult}`,
    };
  });
}
