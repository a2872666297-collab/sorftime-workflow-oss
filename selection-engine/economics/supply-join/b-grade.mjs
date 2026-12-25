// economics/supply-join/b-grade.mjs — 没有详情价时按过筛同类挂牌价中位数生成 B 级报价
import {num} from '../../platforms/core/schema.mjs';
import {currentFx, cnyPerCurrency} from '../fx-live.mjs';

export function applyBGradeQuote(ctx, initialQuote) {
  const {
    screenState,
    detailRejected,
    productForEcon,
    econPriceUsd,
    product,
    marketRec,
    itemsPerPackageEarly,
    log,
    logFn,
  } = ctx;
  let quote = initialQuote;
  let bGrade = null;
  let bGradeSkipReason = null;
  // 2026-12-18 用户定调：1688 报价等级 B（相似商品参考价，未验证同款）直接当采购报价；C（可疑单件/配件价）和 D（没价）不行。
  // 详情报价拿不到时，用过筛同类 offer 的挂牌价中位数作为 B 级采购报价，剔掉低于售价 2% 的 C 级可疑低价。
  if (!quote && screenState.screened && screenState.matchedOffers.size > 0) {
    const priced = [...screenState.matchedOffers.values()].filter((o) => {
      const p = num(o.listedPrice);
      return p !== null && p > 0 && !detailRejected.has(String(o.productId));
    });
    if (priced.length) {
      const fx = currentFx();
      const retailPrice = num(productForEcon?.price);
      const retailCurrency = econPriceUsd !== null ? 'USD' : (product?.currency ?? marketRec?.currency ?? 'USD');
      const retailCnyRate = cnyPerCurrency(fx, retailCurrency);
      const retailCny = retailPrice !== null && retailPrice > 0 && retailCnyRate ? retailPrice * retailCnyRate : null;
      if (!retailCny) {
        // 没有有效零售价或可用汇率就没法剔 C 级：宁可不生成 B 级报价，也不拿无法校验的低价当采购报价
        bGradeSkipReason = '缺有效零售价或可用汇率，无法按 2% 剔除 C 级低价';
        log.push({step: 'ali1688.b_grade_quote', ok: false, error: `${bGradeSkipReason}，不生成 B 级采购报价`});
        logFn?.(`1688 过筛同类有挂牌价，但${bGradeSkipReason}，不生成 B 级采购报价`);
      } else {
        // 2% 口径与 account.mjs 的 implausibleGoods 一致：整包货款（单价×每包件数）< 整包售价×2% 视为疑似单件/配件 C 级
        const retailUnitCny = retailCny / Math.max(1, itemsPerPackageEarly);
        const plausible = priced.filter((o) => num(o.listedPrice) >= retailUnitCny * 0.02);
        const cDropped = priced.length - plausible.length;
        if (plausible.length) {
          const xs = plausible.map((o) => num(o.listedPrice)).sort((a, b) => a - b);
          const mid = xs[Math.floor(xs.length / 2)]; // 偶数样本取上中位
          const low = xs[Math.floor(xs.length * 0.25)];
          const high = xs[Math.floor(xs.length * 0.75)];
          // 2026-12-23 用户定调：参考价要给区间（最低/中位/最高），算账仍用中位——同一品两轮抽到的同类不同，中位数会漂
          const minCny = xs[0];
          const maxCny = xs[xs.length - 1];
          const rep = plausible.find((o) => num(o.listedPrice) === mid) ?? plausible[0];
          bGrade = {
            samples: xs.length,
            midCny: mid,
            minCny,
            maxCny,
            rangeCny: [low, high],
            cDropped,
            representProductId: rep.productId ?? null,
          };
          quote = {
            productId: rep.productId ?? null,
            title: rep.title ?? '',
            url: rep.url ?? null,
            photo: rep.photo ?? null,
            storeName: rep.storeName ?? null,
            unitPriceCny: mid,
            moq: num(rep.moq),
            quantity: null,
            stockCount: null,
            sales30d: num(rep.monthlySales),
            listedPriceCny: num(rep.listedPrice),
            detailPriceCny: null,
            tierCount: 0,
            quantityBasis: 'listing',
            tiers: [],
            packMultiplier: null,
            note: `B 级：${xs.length} 条过筛同类挂牌价中位数（偶数样本取上中位）；最低 ¥${minCny} / 中位 ¥${mid} / 最高 ¥${maxCny}`,
            source: rep.sourceKind === 'image' ? 'image' : 'keyword',
            matchReason: `B 级相似商品挂牌价：${xs.length} 条过筛同类中位 ¥${mid}（未验证同款）；最低 ¥${minCny} / 最高 ¥${maxCny}`,
            verifiedBy: 'local:supply-screen',
            priceBasis: 'similar-listing',
            priceRangeCny: {min: minCny, mid, max: maxCny, samples: xs.length},
            placeholder: false,
          };
          log.push({
            step: 'ali1688.b_grade_quote',
            ok: true,
            samples: xs.length,
            midCny: mid,
            minCny,
            maxCny,
            rangeCny: [low, high],
            cDropped,
          });
          logFn?.(
            `1688 没拿到详情价，按 B 级相似商品挂牌价中位数 ¥${mid} 当采购报价（${xs.length} 条过筛同类，最低 ¥${minCny} / 最高 ¥${maxCny}${cDropped ? `，踢掉 ${cDropped} 条疑似单件/配件的 C 级低价` : ''}）`,
          );
        } else if (cDropped > 0) {
          bGradeSkipReason = '价格全低于售价 2%（疑似 C 级单件/配件价）';
          log.push({
            step: 'ali1688.b_grade_quote',
            ok: false,
            cDropped,
            error: '过筛同类的挂牌价全低于售价 2%，按 C 级剔除，不当采购报价',
          });
          logFn?.('1688 过筛同类的挂牌价全低于售价 2%，按 C 级剔除，不拿来当采购报价');
        }
      }
    }
  }
  return {quote, bGrade, bGradeSkipReason};
}
