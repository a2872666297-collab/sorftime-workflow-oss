// economics/supply-join/economics.mjs — 接进单件经济模型（同 supply-join.mjs 原逻辑抽出）
import {num} from '../../platforms/core/schema.mjs';
import {buildOfferInputs} from '../inputs.mjs';
import {computeUnitEconomics} from '../unit-economics.mjs';

export function computeEconomics(ctx, {quote, bGrade, landed, itemsPerPackage, packageWeightKg}) {
  const {
    currencyOk,
    platform,
    site,
    marketRec,
    keywordRec,
    productForEcon,
    econPriceUsd,
    opts,
    duty,
    returnRate,
    returnRateSource,
    dimsCm,
    log,
  } = ctx;
  // ---- 5) 接进单件经济模型（全部按"整包"口径）----
  let economics = null;
  if (
    currencyOk &&
    quote &&
    quote.placeholder !== true &&
    landed?.landedCostPerUnit?.lowUsd !== undefined &&
    landed?.freight?.perUnitUsd !== undefined
  ) {
    try {
      // 先让 buildOfferInputs 合并平台费率（佣金/FBA 用整包重量挑档），再用 1688 实测头程覆盖
      const built = buildOfferInputs({
        platform, // 不传平台会拿不到佣金/履约费，毛利全 null
        site: site ?? null,
        market: marketRec,
        keyword: keywordRec,
        product: productForEcon, // 整包售价；非美元站已折成美元（priceUsd），折算说明写在 log 里
        cogs: {
          value: quote.unitPriceCny * itemsPerPackage,
          currency: 'CNY',
          source: bGrade ? 'derived' : 'mcp',
          basis: bGrade
            ? `1688 B 级相似商品挂牌价参考：${bGrade.samples} 条过筛同类挂牌价中位 ¥${bGrade.midCny}（最低 ¥${bGrade.minCny ?? '?'} / 最高 ¥${bGrade.maxCny ?? '?'}；四分位 ¥${bGrade.rangeCny[0]}–¥${bGrade.rangeCny[1]}，未验证同款）× 每包 ${itemsPerPackage} 件${quote.title ? `（代表：${quote.title.slice(0, 28)}${quote.title.length > 28 ? '…' : ''}；offer ${quote.productId}）` : ''}`
            : `1688 实测单件 ${quote.unitPriceCny} 元 × 每包 ${itemsPerPackage} 件（${quote.title ? `${quote.title.slice(0, 28)}${quote.title.length > 28 ? '…' : ''}；` : ''}offer ${quote.productId}${quote.matchReason ? `；本地模型判同款：${quote.matchReason}` : ''}）`,
          evidence: {
            productId: quote.productId,
            title: quote.title ?? null,
            url: quote.url,
            tiers: quote.tierCount,
            matchReason: quote.matchReason ?? null,
            ...(bGrade
              ? {priceGrade: 'B', samples: bGrade.samples, rangeCny: bGrade.rangeCny, cDropped: bGrade.cDropped}
              : {}),
          },
        },
        weightKg: packageWeightKg,
        dimsCm,
        ...(returnRate !== null && returnRate !== undefined ? {returnRate, returnRateSource} : {}),
        // 售价折成美元算账时，币种也要明说成美元（2026-12-08 修）：以前不传，币种跟着类目记录走（新币），
        // 结果"美元的数"被贴成"新币"，人民币采购价找不到汇率、毛利永远算不出——不是没数据，是单位贴错了
        ...(econPriceUsd !== null ? {currency: 'USD'} : {}),
        // 履约费的人工假设（2026-12-08）：平台没有核实过的履约费率时由卖家给（选品 --assume-fulfillment-usd）；美元/单（整包）
        ...(num(opts.fulfillmentUsd) !== null && num(opts.fulfillmentUsd) > 0
          ? {
              fulfillment: {
                value: num(opts.fulfillmentUsd),
                unit: 'USD/件（整包）',
                source: 'config',
                basis: '卖家给的人工假设（平台没有核实过的履约费率），不是平台费率',
              },
            }
          : {}),
        duty:
          duty && landed?.duty?.perUnitCny?.low !== null && landed?.exchangeRate?.usdCny
            ? {
                value: landed.duty.perUnitCny.low / landed.exchangeRate.usdCny,
                unit: 'USD/件（按整包口径）',
                source: 'official',
                basis: `关税 ${landed.duty.totalPct}% 分层相加（${landed.duty.layers.map((l) => `${l.label} ${l.ratePct}%`).join(' + ')}）`,
                evidence: {hts: landed.duty.hts, layers: landed.duty.layers, source: landed.duty.source},
              }
            : null,
      });
      const offer = {
        ...built.offer,
        // 带 source/basis，别让下游把它当"平台实测"或干脆丢掉来源
        freight: {
          value: landed.freight.perUnitUsd,
          unit: 'USD/件（整包）',
          source: 'config',
          basis: landed.freight.note ?? '头程（config 假设）',
          evidence: {
            chargeableWeightKg: landed.freight.chargeableWeightKg,
            channel: landed.freight.channel,
            rangeUsd: landed.freight.rangeUsd,
          },
        },
      };
      economics = computeUnitEconomics(offer);
    } catch (err) {
      log.push({step: 'computeUnitEconomics', ok: false, error: String(err.message ?? err)});
    }
  }
  return economics;
}
