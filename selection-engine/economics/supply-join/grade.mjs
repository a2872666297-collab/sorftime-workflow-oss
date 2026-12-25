// economics/supply-join/grade.mjs — 报价 A/B/C/D 分级、同款结论与估算兜底（同 supply-join.mjs 原逻辑）
import {num} from '../../platforms/core/schema.mjs';
import {currentFx, cnyPerCurrency} from '../fx-live.mjs';
import {quoteGradeOf} from '../quote-grade.mjs';

export function gradeQuote(ctx, {quote: initialQuote, bGrade}) {
  const {
    placeholderSeen,
    productForEcon,
    econPriceUsd,
    product,
    marketRec,
    itemsPerPackageEarly,
    detailRejected,
    screenState,
    log,
  } = ctx;
  let quote = initialQuote;
  const fxForGrade = currentFx();
  // 没有真报价也没有 B 级参考价时，把详情全零占位当 unknown 报价带下去（D 级；不是 0 元/没货）
  if (!quote && placeholderSeen) quote = placeholderSeen;
  const retailPriceForGrade = num(productForEcon?.price);
  const retailCurrencyForGrade = econPriceUsd !== null ? 'USD' : (product?.currency ?? marketRec?.currency ?? 'USD');
  const retailRateForGrade = cnyPerCurrency(fxForGrade, retailCurrencyForGrade);
  const retailCnyForGrade =
    retailPriceForGrade !== null && retailPriceForGrade > 0 && retailRateForGrade
      ? retailPriceForGrade * retailRateForGrade
      : null;
  const retailUnitCnyForGrade =
    retailCnyForGrade !== null ? retailCnyForGrade / Math.max(1, itemsPerPackageEarly) : null;
  let quoteGrade;
  if (quote) {
    quoteGrade = quoteGradeOf(quote, {
      retailUnitCny: retailUnitCnyForGrade,
      itemsPerPackage: itemsPerPackageEarly,
      cDropped: bGrade?.cDropped ?? 0,
      detailRejected: detailRejected.size,
    });
    quote.grade = quoteGrade.grade;
    quote.gradeLabel = quoteGrade.label;
    quote.gradeReasons = quoteGrade.reasons;
  } else {
    quoteGrade = quoteGradeOf(null, {cDropped: bGrade?.cDropped ?? 0, detailRejected: detailRejected.size});
  }
  log.push({
    step: 'ali1688.quote_grade',
    ok: Boolean(quote),
    grade: quoteGrade.grade,
    label: quoteGrade.label,
    reasons: quoteGrade.reasons,
  });

  // 汇总本次 1688 同款筛选结论：过筛拿到报价 → same=true；过筛全判不同款拒绝假价 → same=false；未跑过筛 → null。
  // 2026-12-18：只要筛出过同类（matchedIds 非空），没拿到报价就不能写成"全判不同款"——
  // 真实场景是同类过了筛、详情接口回"暂无相关数据"，要按接口没返回记，不能把失败算到模型判错头上。
  const supplyMatch = quote?.matchReason
    ? {
        same: true,
        why: quote.matchReason,
        source: 'local:supply-screen',
        queries: screenState.queries,
        rejectedCount: screenState.rejectedCount,
      }
    : !quote && screenState.screened && screenState.matchedIds.size === 0 && screenState.rejectedCount > 0
      ? {
          same: false,
          why: `1688 搜到 ${screenState.rejectedCount} 条候选均被本地模型判为不同款，已拒绝采用错误货价`,
          source: 'local:supply-screen',
          queries: screenState.queries,
          rejectedCount: screenState.rejectedCount,
          rejectedSamples: screenState.rejectedSamples,
        }
      : null;

  // 估算兜底（2026-12-10 补，用户定调"人不能参与也要有数"）：
  // 同款报价拿不到时，拿 1688 列表里同类款的价格中位数给一个参考——**只当参考，不进成本表、不改判定**。
  // 实测刺绣收纳包：59 条候选全被判不同款（宁缺毋假是对的），但它们的挂牌价都是布艺收纳袋的真实报价，
  // 中位数能让人知道"这货大概几块钱"，比空白强。
  const supplyEstimate = (() => {
    if (quote) return null;
    const xs = screenState.listedPrices.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
    if (xs.length < 3) return null;
    const mid = xs[Math.floor(xs.length / 2)];
    const low = xs[Math.floor(xs.length * 0.25)];
    const high = xs[Math.floor(xs.length * 0.75)];
    return {
      cnyPerPiece: mid,
      rangeCny: [low, high],
      minCny: xs[0],
      maxCny: xs[xs.length - 1],
      samples: xs.length,
      basis: '1688 同类款挂牌价中位数（不是同款报价，只当参考）',
    };
  })();
  return {quote, quoteGrade, supplyMatch, supplyEstimate};
}
