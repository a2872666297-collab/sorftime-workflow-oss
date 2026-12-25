// economics/supply-join/result.mjs — joinSupply 返回对象与口径说明（同 supply-join.mjs 原逻辑抽出）
import {collectSupplyLeads, resolveBGradeSkipReason} from './manual-leads.mjs';

export function buildJoinResult(ctx, computed) {
  const {
    productId,
    platform,
    weight,
    imageUrl,
    currencyOk,
    itemsPerPackage,
    quoteBasis,
    dimsCm,
    product,
    purchase,
    seen,
    screenState,
    channel,
    log,
  } = ctx;
  const {
    quote,
    quoteGrade,
    supplyMatch,
    supplyEstimate,
    bGrade,
    bGradeSkipReason: rawBGradeSkipReason,
    landed,
    missing,
    freightSensitivity,
    packagesWanted,
    packageWeightKg,
    economics,
  } = computed;
  // 同款筛出过同类（送进查详情的去重集合）但没拿到报价时，按实际回包写清是哪种没拿到，不写成“全判不同款”。
  const matchedNote = (() => {
    const n = screenState.matchedIds.size;
    if (quote || !n) return null;
    const issues = [];
    if (seen.detailNoData) issues.push(`${seen.detailNoData} 条回"暂无相关数据"`);
    if (seen.detailEmpty) issues.push(`${seen.detailEmpty} 条无价格/库存/销量`);
    if (seen.detailBadReply) issues.push(`${seen.detailBadReply} 条返回异常文本`);
    if (seen.detailCallError) issues.push(`${seen.detailCallError} 条详情请求失败`);
    if (issues.length) {
      return `1688 同款初筛留了 ${n} 条同类，但查详情没拿到报价（${issues.join('、')}）：是详情接口没正常返回（链接失效或接口报错），不是没同款、不是没货。`;
    }
    if (seen.detailAttempted > 0) {
      return `1688 同款初筛留了 ${n} 条同类，但查详情核规格后没拿到可用报价（件数/材质不符或低于起订量等），不是没同款。`;
    }
    return `1688 同款初筛留了 ${n} 条同类，但本轮没轮到查详情报价，不是没同款。`;
  })();

  const bGradeSkipReasonResolved = resolveBGradeSkipReason(ctx, rawBGradeSkipReason, quote);
  const supplyLeads = collectSupplyLeads(ctx, quote);

  return {
    id: productId,
    asin: productId,
    platform,
    weight,
    imageUrl,
    quote,
    quoteGrade,
    supplyMatch,
    // 没拿到 B 级参考价的明确原因（拿不到报价时不再留 null）与人工核价线索（仅供参考，不进成本、不改硬拒）
    bGradeSkipReason: bGradeSkipReasonResolved,
    supplyLeads,
    // 同款报价拿不到时的参考数（不进成本表、不改判定，只让人知道"大概几块钱"）
    supplyEstimate,
    // 起订量（2026-11-30）：有报价就用报价那条的；采购量低于起订量时报价为 null，
    // 但"见过的起订量"仍要带出去，否则供应商能不能接小单永远判不了。
    moq: quote?.moq ?? seen.moq,
    unitBasis: {
      itemsPerPackage,
      itemCountSource: weight.itemCountSource ?? null,
      itemCountBasis: weight.itemCountBasis ?? null,
      itemCountWarnings: weight.itemCountWarnings ?? [],
      quoteBasis,
      packageWeightKg,
      dimsCm: Array.isArray(dimsCm) ? dimsCm : null,
      packagesWanted,
      packagesBasis: purchase.basis,
      quoteQty: purchase.quoteQty,
      retailPackagePrice: product?.price ?? null,
      note: `按整包口径：售价为整包价，采购价 = ${quoteBasis === 'package' ? '一组报价' : `单件价 × ${itemsPerPackage}`}，履约按整包 ${packageWeightKg ?? '?'}kg 挑档；整票头程按采购 ${packagesWanted} 组分摊（${purchase.basis}）`,
    },
    duty: landed?.duty
      ? {
          hts: landed.duty.hts,
          totalPct: landed.duty.totalPct,
          calculated: landed.duty.calculated,
          layers: landed.duty.layers,
          perPackageCny: landed.duty.perUnitCny,
          warnings: landed.duty.warnings,
        }
      : null,
    landed: landed
      ? {
          ok: landed.ok,
          landedCostPerPackage: landed.landedCostPerUnit,
          freight: {
            channel: landed.freight?.channel ?? null,
            rangeUsd: landed.freight?.rangeUsd ?? null,
            rangeCny: landed.freight?.rangeCny ?? null,
            perPackageUsd: landed.freight?.perUnitUsd ?? null,
            perPackageCny: landed.freight?.perUnitCny ?? null,
            chargeableWeightKg: landed.freight?.chargeableWeightKg ?? null,
            actualWeightKg: landed.freight?.actualWeightKg ?? null,
            dimWeightKg: landed.freight?.dimWeightKg ?? null,
            bulkyLight: landed.freight?.bulkyLight ?? false,
            weightBasis: landed.freight?.weightBasis ?? null,
            transitDays: landed.freight?.transitDays ?? null,
            source: landed.freight?.source ?? null,
          },
          exchangeRate: landed.exchangeRate,
          moqCapital: landed.moqCapital,
          assumptions: landed.assumptions ?? null,
          missing: landed.missing ?? [],
        }
      : null,
    freightSensitivity,
    economics,
    missing: [...missing, ...(economics?.missing ?? [])],
    caveats: [
      currencyOk
        ? null
        : '非美元站点：售价是站点币种、到岸成本只算到美元，币种换算没接入，毛利与广告可投性都没有计算。',
      !quote && seen.moq
        ? `1688 报价的起订量是 ${seen.moq} 件，当前采购量低于它，算账拿不到单价（不是没货，是要么加量要么谈小单）。`
        : null,
      matchedNote,
      bGrade
        ? `1688 报价为 B 级（相似商品挂牌价参考）：${bGrade.samples} 条过筛同类挂牌价中位 ¥${bGrade.midCny}（最低 ¥${bGrade.minCny ?? '?'} / 最高 ¥${bGrade.maxCny ?? '?'}${bGrade.cDropped ? `，已剔除 ${bGrade.cDropped} 条疑似单件/配件的 C 级低价` : ''}）；按口径直接当采购报价算账，未验证同款和规格，下单前要拿样/问厂核实。`
        : rawBGradeSkipReason
          ? `1688 过筛同类有挂牌价，但${rawBGradeSkipReason}，未生成 B 级采购报价。`
          : bGradeSkipReasonResolved
            ? `未生成 B 级参考价的原因：${bGradeSkipReasonResolved}。`
            : null,
      quote?.placeholder === true
        ? `1688 详情全零占位（价格/阶梯/库存/起订都没返回）：按 unknown 处理，不是 0 元/没货。${quote.placeholderReason ?? ''}`
        : null,
      !quote && screenState.matchedIds.size === 0 && seen.detailEmpty
        ? `1688 搜到 ${seen.detailEmpty} 个链接详情是空的（无价格/库存/销量）：链接失效或接口没返回，不等于没货。`
        : null,
      !quote && screenState.matchedIds.size === 0 && seen.detailNoData
        ? `1688 详情接口回"暂无相关数据" ${seen.detailNoData} 条：没返回报价，不等于没货。`
        : null,
      supplyMatch?.same === false
        ? `1688 自动找货被拒收：${supplyMatch.why}${supplyMatch.queries?.length ? `（已搜中文词：${supplyMatch.queries.join(' / ')}）` : ''}——请用中文关键词或实图人工核价。`
        : null,
      '1688 报价是"相似品挂牌/该 offer 自身报价"，不等于与目标 ASIN 同款，需拿样比对后才可当确定成本。',
      landed
        ? `头程单价与汇率来自 config 假设（${channel}，未核实，区间见 freight.rangeUsd），非平台实测。`
        : '未拿到完整到岸成本：缺报价或重量。',
      '头程按整票最低收费摊到单件，采购量越小单件越贵（见 freightSensitivity）。',
      landed?.duty?.calculated
        ? `关税按税号 ${landed.duty.hts} 分层相加 ${landed.duty.totalPct}%；归类以报关行为准。`
        : '未传税号：关税按 0 计，毛利未扣关税（不是免税）。',
      packageWeightKg && !dimsCm ? '缺包装尺寸：头程只按实重算，泡货会低报；FBA 也退回近似档位表。' : null,
      itemsPerPackage > 1
        ? `该 listing 是 ${itemsPerPackage} 件套：全部按"整包"为单位计算，采购价已乘 ${itemsPerPackage}；若实际单件零售，请改用单件口径重算。`
        : null,
    ].filter(Boolean),
    log,
  };
}
