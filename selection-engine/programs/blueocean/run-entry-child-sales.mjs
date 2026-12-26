// run-entry-child-sales.mjs — 蓝海入口：多子体候选列子体查子体月销、按代表子体月销补判品级月销带
// （2026-12-18 从 blueocean.mjs 的入口候选循环拆出；行为不变）
export async function resolveEntryChildSales(ctx, es, p, m, st, detailParentAsin, earlyMerged, deferSalesBand) {
  const {
    SITE,
    P_SALES_MIN,
    P_SALES_MAX,
    salesBandReason,
    num,
    log,
    callCapability,
    amazonAdapter,
    resolveBlueoceanChildSales,
    MAX_CHILD_TREND_LOOKUPS,
    isBudgetStopError: isBudgetStop,
  } = ctx;
  const {recordDrop} = es;
  // 2026-12-19：画像入口策略把月销带设成软门槛时不在这里淘汰
  const salesBandHard = (ctx.POLICY?.entryGateModes?.salesBand ?? 'hard') !== 'soft';
  const {dropped} = st;
  // 多子体候选月销（2026-12-17 用户定调）：榜单/详情上的月销可能是父体合计，不能直接判品级和算账。
  // 先 product_variations 列具体子体，再用子体 ASIN 查 variation_sales_trend（10 积分/次，单候选最多 8 个），
  // 取校验通过的子体里最高月销代表这个候选；父体 ASIN、对不上的 ASIN、空月点都不放行；全零是已知零需求（0）。
  // 2026-12-26 后移（积分审计 T3）：排在 流量词 → 广告占比/经济预检/同款焊死 之后（更便宜的硬门先淘汰），月销带在这里补判。
  let effectiveSales = num(p.monthly_sales_volume);
  let salesChild = null;
  const variationCountKnown = es.hasFiniteNumber(earlyMerged.variationCount)
    ? Number(earlyMerged.variationCount)
    : null;
  const multiVariant = variationCountKnown !== null && variationCountKnown > 1;
  if (multiVariant) {
    let childRes;
    try {
      const variantsRes = await callCapability(amazonAdapter, 'product.variations', p.asin, {site: SITE});
      if (!variantsRes || variantsRes.error) {
        throw new Error(String(variantsRes?.error ?? 'product_variations 没返回'));
      }
      childRes = await resolveBlueoceanChildSales({
        asin: p.asin,
        parentAsin: detailParentAsin,
        variants: variantsRes,
        asOf: new Date(),
        maxLookups: MAX_CHILD_TREND_LOOKUPS,
        fetchTrend: (childAsin) =>
          callCapability(amazonAdapter, 'product.variationSalesTrend', childAsin, {site: SITE}),
      });
    } catch (e) {
      if (isBudgetStop(e)) {
        es.budgetStop = String(e.message ?? '').split('\n')[0];
        return {stop: true, cont: false, effectiveSales, salesChild};
      }
      childRes = {
        ok: false,
        reason: `子体月销没拿到：${String(e?.message ?? e).slice(0, 100)}`,
        checked: [],
      };
    }
    if (!childRes?.ok) {
      dropped.multiSales = (dropped.multiSales ?? 0) + 1;
      recordDrop(p, m, '子体月销', [childRes?.reason ?? '多子体没拿到子体月销，不能放行']);
      return {stop: false, cont: true, effectiveSales, salesChild};
    }
    effectiveSales = childRes.monthlySales;
    salesChild = {
      asin: childRes.child.asin,
      property: childRes.child.property ?? null,
      monthlySales: childRes.child.monthlySales,
      caliberLabel: childRes.child.caliberLabel ?? null,
      latestFullMonth: childRes.child.latestFullMonth ?? null,
      zeroDemand: Boolean(childRes.child.zeroDemand),
      // 父/子判定依据（2026-12-17）：detail_parent_asin / query_row_has_property 等，写清凭什么认定它不是父体
      parentCheck: childRes.parentCheck ?? null,
      childrenTotal: childRes.total ?? null,
      childrenChecked: childRes.checkedCount ?? null,
      childrenWithTrend: childRes.withTrend ?? null,
      childrenOmitted: childRes.omitted ?? 0,
      checked: (childRes.checked ?? []).slice(0, 8).map((c) => ({
        asin: c.asin,
        ok: Boolean(c.ok),
        ...(c.ok
          ? {monthlySales: c.monthlySales, property: c.property ?? null, latestFullMonth: c.latestFullMonth ?? null}
          : {reason: c.reason ?? null}),
      })),
      // 已校验过的代表子体月点：算账 dive 直接复用，不再重复调一次 variation_sales_trend
      trend: childRes.childTrend ?? null,
      source: 'variation_sales_trend',
    };
    log(
      `   多子体月销：${p.asin} → 子体 ${salesChild.asin}${salesChild.property ? `（${salesChild.property}）` : ''} ` +
        `月销 ${effectiveSales}（查了 ${salesChild.childrenChecked}/${salesChild.childrenTotal} 个子体，` +
        `有效趋势 ${salesChild.childrenWithTrend} 个，父体判定 ${salesChild.parentCheck ?? '未知'}）`,
    );
  }
  // 月销带（品级线）：多子体按代表子体最高月销判；榜单变体数已知 >1 但详情只认到单规格时，
  // 入口延后过的月销带在这里补判，不能漏。
  if ((multiVariant || deferSalesBand) && salesBandHard) {
    const bandIssue = salesBandReason(effectiveSales, {salesMin: P_SALES_MIN, salesMax: P_SALES_MAX});
    if (bandIssue) {
      dropped.other += 1;
      recordDrop(p, m, '品级', [
        `${multiVariant ? '子体最高月销' : '月销'}：${bandIssue}` +
          (salesChild?.zeroDemand ? '（已知零需求，0 是销量 0）' : ''),
      ]);
      return {stop: false, cont: true, effectiveSales, salesChild};
    }
  }
  return {stop: false, cont: false, effectiveSales, salesChild};
}
