// economics/cost-stack/refx.mjs — refx 按汇率重算（从 cost-stack.mjs 拆出，行为不变）
import {CURRENCY_SYMBOL} from '../../platforms/core/schema.mjs';
import {SELECTION_LINES} from '../../knowledge/thresholds.mjs';
import {num, round1, round2} from './shared.mjs';

/**
 * 按给定汇率重算一份档案的美元侧（纯函数，不改原对象）。
 *
 * 只重算**带人民币原值**（costLines[].cny）的行：货款 / 头程 / 关税才是汇率算出来的。
 * 平台佣金、履约费、售价本来就是美元口径，汇率变了它们也不该变。
 *
 * 判定（gate / checks）不重新判一遍，只把"毛利为正""履约费占售价"这类**带金额**的结论跟着改；
 * 缺项、口径文字、来源都不动——refx 是"同一份账换一种汇率算"，不是重新跑一次分析。
 *
 * @param {object} dossier buildDossier 的产物（或从 json 读回来的同形对象）
 * @param {number} rate 1 USD 兑多少人民币
 * @param {{source?:string|null, date?:string|null, appliedAt?:string|null}} [meta]
 * @returns {object} 新对象；没有可重算的行时原样返回（只补一个 fx 记录）
 */
export function refx(dossier, rate, {source = null, date = null, appliedAt = null} = {}) {
  const r = num(rate);
  if (!dossier || r === null || r <= 0) return dossier;
  const d = JSON.parse(JSON.stringify(dossier));
  const sym = CURRENCY_SYMBOL[d.product?.currency ?? 'USD'] ?? d.product?.currency ?? '$';
  const price = num(d.totals?.price);
  const lines = Array.isArray(d.costLines) ? d.costLines : [];
  let touched = 0;
  for (const l of lines) {
    const cny = num(l.cny);
    if (cny === null) continue;
    l.usd = round2(cny / r);
    if (num(l.pct) !== null && price) l.pct = round1((l.usd / price) * 100);
    touched += 1;
  }
  if (!touched) {
    d.fx = {...(d.fx ?? {}), cnyPerUsd: r, source, date, appliedAt, recalculated: false};
    return d;
  }
  const complete = Boolean(d.totals?.complete);
  const totalCost = round2(lines.reduce((s, l) => s + (num(l.usd) ?? 0), 0));
  const grossProfit = price !== null ? round2(price - totalCost) : null;
  const grossMarginPct = price && grossProfit !== null ? round1((grossProfit / price) * 100) : null;
  const fulfilment = lines.find((l) => l.key === 'fulfillment');
  const fbaSharePct =
    price && fulfilment && num(fulfilment.usd) !== null ? round1((fulfilment.usd / price) * 100) : null;
  const adInLines = lines.some((l) => l.key === 'ad');
  const adCost = adInLines ? null : num(d.ads?.adCostPerOrderUsd);
  const netProfitAfterAd =
    !complete || grossProfit === null
      ? null
      : adInLines
        ? grossProfit
        : adCost !== null
          ? round2(grossProfit - adCost)
          : null;
  const halfAdPerUnit =
    !complete || grossProfit === null ? null : adCost !== null ? round2(grossProfit - adCost * 0.5) : null;
  const mp = d.totals?.monthlyProfit ?? null;
  const monthlyProfit =
    mp && complete && grossProfit !== null && num(mp.monthlySalesUsed) !== null
      ? {
          ...mp,
          grossMonthlyUsd: round2(grossProfit * mp.monthlySalesUsed),
          fullAdUsd: netProfitAfterAd !== null ? round2(netProfitAfterAd * mp.monthlySalesUsed) : null,
          halfAdUsd: halfAdPerUnit !== null ? round2(halfAdPerUnit * mp.monthlySalesUsed) : null,
          steadyFullAdUsd:
            netProfitAfterAd !== null && num(mp.steadySalesUsed) !== null
              ? round2(netProfitAfterAd * mp.steadySalesUsed)
              : null,
          steadyHalfAdUsd:
            halfAdPerUnit !== null && num(mp.steadySalesUsed) !== null
              ? round2(halfAdPerUnit * mp.steadySalesUsed)
              : null,
          offSeasonFullAdUsd:
            netProfitAfterAd !== null && num(mp.offSeasonSalesUsed) !== null
              ? round2(netProfitAfterAd * mp.offSeasonSalesUsed)
              : null,
          offSeasonHalfAdUsd:
            halfAdPerUnit !== null && num(mp.offSeasonSalesUsed) !== null
              ? round2(halfAdPerUnit * mp.offSeasonSalesUsed)
              : null,
        }
      : mp;
  d.totals = {
    ...d.totals,
    totalCost,
    grossProfit,
    grossMarginPct,
    fbaSharePct,
    breakEvenAcosPct: grossProfit !== null && price ? round1((grossProfit / price) * 100) : null,
    netProfitAfterAd,
    monthlyProfit,
  };
  for (const c of d.checks ?? []) {
    if (c.id === 'margin' && complete && grossProfit !== null) {
      c.status = grossProfit > 0 ? 'pass' : 'fail';
      c.detail = `毛利 ${sym}${grossProfit}（${grossMarginPct}%）`;
    }
    if (c.id === 'fba-share' && fbaSharePct !== null) {
      c.status = fbaSharePct <= SELECTION_LINES.fulfillmentShareMaxPct ? 'pass' : 'fail';
      c.detail = `履约费 ${sym}${fulfilment.usd} 占 ${fbaSharePct}%`;
    }
  }
  d.fx = {
    ...(d.fx ?? {}),
    cnyPerUsd: r,
    source,
    date,
    appliedAt,
    recalculated: true,
    recalcedLines: touched,
    wasCnyPerUsd: num(dossier.fx?.cnyPerUsd),
  };
  return d;
}
