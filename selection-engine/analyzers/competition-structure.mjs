// competition-structure.mjs — 阶段 3：类目竞争结构与新进入者指标（纯函数，0 接口调用）
//
// 数据源：category_products（BestSeller Top100，一次一页 100 条原始行）。
// 纪律：
//   · 所有份额都写明样本窗口与分母（Top100 样本内 ≠ 整类目口径，不与 category_report 混比）；
//   · -1 / -9999 / 负数是哨兵或异常值，不当 0；0 月销是真零；价格必须 >0；
//   · 缺 online_date 的商品不进新品占比分母（防把「没日期」算成「非新品」稀释占比），另报已知日期基数；
//   · 参考提示（signals）只是自定线/知识层经验线提示，不是硬门、不改候选去留。
import {
  round1,
  nonNeg,
  posNum,
  monthOfAsOf,
  median,
  quantileSorted,
  normalizeCategoryRows,
  buildNewWindow,
} from './competition-normalize.mjs';

export {normalizeCategoryRows} from './competition-normalize.mjs';

export const COMPETITION_DEFAULTS = Object.freeze({
  newWindowsMonths: [3, 6, 12],
  lowReviewMax: 200, // 沿用 market/scanCompetitors 既有自定线（≤200 低评论）
  lowReviewHighSales: 300, // 沿用 market 报告「低评高销」既有自定线（评论 ≤200 且月销 ≥300）
  brandHighPct: 60, // 自定参考线（借用知识层 failure-patterns 经验框架，窗口为 Top100 样本）
  brandFragMaxPct: 30,
  brandFragMinCount: 30,
  amazonOwnedCautionPct: 5,
  chinaDominantPct: 90,
  newLowPct: 5,
  newHighPct: 30,
  rankTailMinCount: 50, // 第 50–100 名中位月销至少要有 50 个有销量商品
});

/**
 * 类目竞争结构分析（纯函数）
 * @param {Array} rows category_products 的原始行数组
 * @param {{nodeId?:string, categoryName?:string, site?:string, currency?:string, asOf?:string|Date|null, candidates?:Array, lowReviewMax?:number}} [opts]
 */
function resolveCompetitionBase(rows, opts) {
  const cfg = {
    ...COMPETITION_DEFAULTS,
    lowReviewMax: Number.isFinite(Number(opts.lowReviewMax))
      ? Number(opts.lowReviewMax)
      : COMPETITION_DEFAULTS.lowReviewMax,
  };
  const site = String(opts.site ?? 'US');
  const currency = String(opts.currency ?? (site === 'GB' ? 'GBP' : site === 'DE' ? 'EUR' : 'USD'));
  const curMonth = monthOfAsOf(opts.asOf ?? new Date());
  const norm = normalizeCategoryRows(rows);
  const sampleSize = norm.length;
  const raw0 = Array.isArray(rows) && rows.length ? (rows[0]?.raw ?? rows[0]) : null;
  const rowSubCat =
    Array.isArray(raw0?.sub_category) && Array.isArray(raw0.sub_category[0]) ? raw0.sub_category[0][0] : null;
  const rowCat = Array.isArray(raw0?.category) ? raw0.category[0] : null;
  const resolvedCatName = opts.categoryName ?? (rowSubCat ? String(rowSubCat) : rowCat ? String(rowCat) : null);
  const baseInfo = {
    ok: false,
    dataState: 'unavailable',
    dataStateLabel: '数据不可得',
    nodeId: opts.nodeId !== null && opts.nodeId !== undefined ? String(opts.nodeId) : null,
    categoryName: resolvedCatName,
    site,
    currency,
    sampleSize,
  };
  return {cfg, site, currency, curMonth, norm, sampleSize, resolvedCatName, baseInfo};
}

function brandConcentrationOf(norm, salesSum, pctOf) {
  // 品牌集中度：只在具名品牌上聚合；无品牌商品单列 unbrandedSalesSharePct 不混进假品牌
  const byBrand = new Map();
  for (const r of norm) {
    if (!r.brand || r.sales === null) continue;
    byBrand.set(r.brand, (byBrand.get(r.brand) ?? 0) + r.sales);
  }
  const brandEntries = [...byBrand.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const brandCount = brandEntries.length;
  const top3BrandSales = brandEntries.slice(0, 3).reduce((s, e) => s + e[1], 0);
  const top3BrandSharePct = pctOf(top3BrandSales, salesSum);
  const unbrandedSales = norm.filter((r) => !r.brand && r.sales !== null).reduce((s, r) => s + r.sales, 0);
  return {brandEntries, brandCount, top3BrandSharePct, unbrandedSales};
}

function dateStatsOf(norm, curMonth, cfg) {
  // 上架日期与新进入者（分母只含有有效非未来上架日期的商品）
  const dateKnownRows = [];
  let futureOnlineDateCount = 0;
  for (const r of norm) {
    if (!r.onlineDate) continue;
    const period = r.onlineDate.slice(0, 7);
    if (period > curMonth) {
      futureOnlineDateCount += 1;
      continue;
    }
    const [oy, om] = [Number(r.onlineDate.slice(0, 4)), Number(r.onlineDate.slice(5, 7))];
    const [cy, cm] = [Number(curMonth.slice(0, 4)), Number(curMonth.slice(5, 7))];
    dateKnownRows.push({...r, period, ageMonths: (cy - oy) * 12 + (cm - om)});
  }
  const newWindows = {};
  for (const m of cfg.newWindowsMonths) newWindows[`m${m}`] = buildNewWindow(curMonth, m, dateKnownRows);
  const medianAgeMonths = dateKnownRows.length ? round1(median(dateKnownRows.map((r) => r.ageMonths))) : null;
  return {dateKnownRows, futureOnlineDateCount, newWindows, medianAgeMonths};
}

function lowReviewOf(norm, cfg, pctOf) {
  // 评论门槛余量（分母为评论数已知商品）
  const revKnown = norm.filter((r) => r.reviews !== null);
  const lowRows = revKnown.filter((r) => r.reviews <= cfg.lowReviewMax);
  const lowBaseSales = round1(revKnown.reduce((s, r) => s + (r.sales ?? 0), 0));
  const lowSales = round1(lowRows.reduce((s, r) => s + (r.sales ?? 0), 0));
  const lowReviewHighSalesCount = lowRows.filter((r) => r.sales !== null && r.sales >= cfg.lowReviewHighSales).length;
  const lowReview = {
    maxReviewsLine: cfg.lowReviewMax,
    highSalesLine: cfg.lowReviewHighSales,
    count: lowRows.length,
    countSharePct: revKnown.length ? round1((lowRows.length / revKnown.length) * 100) : null,
    salesSharePct: pctOf(lowSales, lowBaseSales),
    lowReviewHighSalesCount,
    baseCount: revKnown.length,
    baseSales: lowBaseSales,
  };
  return {revKnown, lowReview};
}

function sellerStructureOf(norm) {
  // 卖家结构
  const amzCount = norm.filter((r) => r.amazonOwned).length;
  const amzSales = round1(norm.filter((r) => r.amazonOwned && r.sales !== null).reduce((s, r) => s + r.sales, 0));
  const sellerKnown = norm.filter((r) => r.sellerKnown);
  const sellerKnownSales = round1(sellerKnown.reduce((s, r) => s + (r.sales ?? 0), 0));
  const cnRows = sellerKnown.filter((r) => r.chineseSeller);
  const cnSales = round1(cnRows.reduce((s, r) => s + (r.sales ?? 0), 0));
  return {amzCount, amzSales, sellerKnown, sellerKnownSales, cnRows, cnSales};
}

function priceStructureOf(norm, pctOf) {
  // 价格四分位与三档（三档互斥，商品数之和恒等于有效价格商品数）
  const priceRows = norm.filter((r) => r.price !== null);
  const pricesAsc = priceRows.map((r) => r.price).sort((a, b) => a - b);
  const p25 = quantileSorted(pricesAsc, 0.25);
  const medPrice = quantileSorted(pricesAsc, 0.5);
  const p75 = quantileSorted(pricesAsc, 0.75);
  const priceSalesBase = round1(priceRows.reduce((s, r) => s + (r.sales ?? 0), 0));
  const round2 = (v) => Math.round(v * 100) / 100;
  const priceBandOf = (label, pred, minPrice, maxPrice) => {
    const rowsIn = priceRows.filter(pred);
    const s = round1(rowsIn.reduce((sum, r) => sum + (r.sales ?? 0), 0));
    return {
      label,
      minPrice: round2(minPrice),
      maxPrice: round2(maxPrice),
      count: rowsIn.length,
      salesSharePct: pctOf(s, priceSalesBase),
    };
  };
  const priceBands =
    p25 !== null && p75 !== null
      ? [
          priceBandOf(`≤P25（≤${p25}）`, (r) => r.price <= p25, pricesAsc[0], p25),
          priceBandOf(`P25–P75（${p25}–${p75}）`, (r) => r.price > p25 && r.price <= p75, p25, p75),
          priceBandOf(`≥P75（>${p75}）`, (r) => r.price > p75, p75, pricesAsc[pricesAsc.length - 1]),
        ]
      : [];
  return {priceRows, p25, medPrice, p75, priceBands};
}

function tailRankOf(bySalesDesc, cfg) {
  // 第 50–100 名中位月销（样本不足 50 个有销量商品写缺）
  let tailRankMedian = null;
  let tailRankRange = null;
  if (bySalesDesc.length >= cfg.rankTailMinCount) {
    const tail = bySalesDesc.slice(49, 100);
    tailRankMedian = round1(median(tail.map((r) => r.sales)));
    tailRankRange = `第 50–${Math.min(100, bySalesDesc.length)} 名`;
  }
  return {tailRankMedian, tailRankRange};
}

function signalsOf(cfg, stats) {
  const {top3BrandSharePct, brandCount, amzSales, salesSum, cnSales, sellerKnownSales, newWindows, pctOf} = stats;
  const signals = [];
  const pushSignal = (code, level, text) =>
    signals.push({code, level, text, lineType: '自定参考线（非平台规则、非硬门）'});
  if (top3BrandSharePct !== null && top3BrandSharePct >= cfg.brandHighPct)
    pushSignal(
      'top3_brand_high',
      'caution',
      `具名 Top3 品牌占样本月销 ${top3BrandSharePct}%（≥${cfg.brandHighPct}%）：品牌集中偏高`,
    );
  if (top3BrandSharePct !== null && top3BrandSharePct < cfg.brandFragMaxPct && brandCount >= cfg.brandFragMinCount)
    pushSignal(
      'fragmented_brands',
      'info',
      `具名 Top3 品牌份额 ${top3BrandSharePct}%（<${cfg.brandFragMaxPct}%）且具名品牌 ${brandCount} 个：较分散，留意同质化价格竞争`,
    );
  if (pctOf(amzSales, salesSum) !== null && pctOf(amzSales, salesSum) >= cfg.amazonOwnedCautionPct)
    pushSignal(
      'amazon_owned_share',
      'caution',
      `亚马逊自营占样本月销 ${pctOf(amzSales, salesSum)}%（≥${cfg.amazonOwnedCautionPct}%）：自营位小卖家难抢`,
    );
  const cnSalesShare = pctOf(cnSales, sellerKnownSales);
  if (cnSalesShare !== null && cnSalesShare >= cfg.chinaDominantPct)
    pushSignal(
      'china_seller_dominant',
      'caution',
      `中国卖家占样本月销 ${cnSalesShare}%（≥${cfg.chinaDominantPct}%）：同质化与价格竞争通常较强`,
    );
  else if (cnSalesShare !== null && cnSalesShare >= 30 && cnSalesShare <= 70)
    pushSignal('seller_mix_balanced', 'info', `中国卖家占样本月销 ${cnSalesShare}%（30–70%）：中外卖家较混合`);
  const n12 = newWindows.m12 ?? null;
  if (n12 && n12.countSharePct !== null && n12.countSharePct < cfg.newLowPct)
    pushSignal(
      'new12m_low',
      'caution',
      `近 12 个月上架商品占已知上架日期样本 ${n12.countSharePct}%（<${cfg.newLowPct}%）：新人进入少，需结合老链接份额判断是壁垒还是市场冷清`,
    );
  if (n12 && n12.countSharePct !== null && n12.countSharePct >= cfg.newHighPct)
    pushSignal(
      'new12m_high',
      'info',
      `近 12 个月上架商品占已知上架日期样本 ${n12.countSharePct}%（≥${cfg.newHighPct}%）：进入活跃，但也说明后来者同样容易进`,
    );
  return {signals, cnSalesShare};
}

function candidatePositionsOf(norm, opts, stats) {
  const {bySalesDesc, lowReview, cfg, top3ProductSharePct, medPrice} = stats;
  return (Array.isArray(opts.candidates) ? opts.candidates : []).map((c) => {
    const asin = String(c?.asin ?? '');
    const inRow = norm.find((r) => r.asin === asin) ?? null;
    const rankIdx = inRow && inRow.sales !== null ? bySalesDesc.findIndex((r) => r.asin === asin) : -1;
    const cSales = nonNeg(c?.sales) ?? inRow?.sales ?? null;
    const cPrice = posNum(c?.price) ?? inRow?.price ?? null;
    const isHot = c?.salesOverHot === true || (cSales !== null && cSales > 3000);
    let hotNote = null;
    if (isHot) {
      const lowTxt =
        lowReview.salesSharePct !== null
          ? `低评论（≤${cfg.lowReviewMax}）商品占已知评论商品月销 ${lowReview.salesSharePct}%`
          : '低评论商品销量占比缺';
      const topTxt = top3ProductSharePct !== null ? `样本前 3 商品份额 ${top3ProductSharePct}%` : '前 3 份额缺';
      hotNote = `月销 >3000（${cSales}）竞争结构回应（仅展示参考、不改硬门）：${lowTxt}，${topTxt}；请结合差异化与品牌份额人工判断`;
    }
    return {
      asin,
      inSample: Boolean(inRow),
      sampleRankBySales: rankIdx >= 0 ? rankIdx + 1 : null,
      candidateSales: cSales,
      salesSource: nonNeg(c?.sales) !== null ? '候选记录' : inRow?.sales != null ? 'category_products 样本行' : null,
      candidatePrice: cPrice,
      priceVsMedianPct: cPrice !== null && medPrice ? round1(((cPrice - medPrice) / medPrice) * 100) : null,
      salesOverHot: isHot,
      hotNote,
    };
  });
}

export function analyzeCategoryCompetition(rows = [], opts = {}) {
  const {cfg, site, currency, curMonth, norm, sampleSize, resolvedCatName, baseInfo} = resolveCompetitionBase(
    rows,
    opts,
  );
  if (!sampleSize || !curMonth) {
    return {
      ...baseInfo,
      reason: !sampleSize
        ? 'category_products 未返回商品行（写缺，不按 0 算）'
        : `观察日期 asOf 无法解析月份：${String(opts.asOf)}`,
      missing: ['rows', ...(!curMonth ? ['asOf'] : [])],
    };
  }

  const withSales = norm.filter((r) => r.sales !== null);
  const salesSum = round1(withSales.reduce((s, r) => s + r.sales, 0));
  const bySalesDesc = [...withSales].sort(
    (a, b) => b.sales - a.sales || String(a.asin ?? '').localeCompare(String(b.asin ?? '')),
  );
  const topSum = (n) => bySalesDesc.slice(0, n).reduce((s, r) => s + r.sales, 0);
  const pctOf = (part, base) => (base > 0 ? round1((part / base) * 100) : null);
  const {brandEntries, brandCount, top3BrandSharePct, unbrandedSales} = brandConcentrationOf(norm, salesSum, pctOf);
  const {dateKnownRows, futureOnlineDateCount, newWindows, medianAgeMonths} = dateStatsOf(norm, curMonth, cfg);
  const {revKnown, lowReview} = lowReviewOf(norm, cfg, pctOf);
  const {amzCount, amzSales, sellerKnown, sellerKnownSales, cnRows, cnSales} = sellerStructureOf(norm);
  const {priceRows, p25, medPrice, p75, priceBands} = priceStructureOf(norm, pctOf);
  const {tailRankMedian, tailRankRange} = tailRankOf(bySalesDesc, cfg);

  const top3ProductSharePct = pctOf(topSum(3), salesSum);
  const top10ProductSharePct = pctOf(topSum(10), salesSum);
  const {signals, cnSalesShare} = signalsOf(cfg, {
    top3BrandSharePct,
    brandCount,
    amzSales,
    salesSum,
    cnSales,
    sellerKnownSales,
    newWindows,
    pctOf,
  });

  const candidatePositions = candidatePositionsOf(norm, opts, {
    bySalesDesc,
    lowReview,
    cfg,
    top3ProductSharePct,
    medPrice,
  });

  const missing = [];
  if (!withSales.length) missing.push('monthly_sales_volume');
  if (!dateKnownRows.length) missing.push('online_date');
  if (!revKnown.length) missing.push('rating_count');
  const dataState = missing.length ? 'pending' : 'passed';
  return {
    ok: true,
    dataState,
    dataStateLabel:
      dataState === 'passed' ? '数据可用（仅指数据完整，非选品合格结论）' : '部分字段缺失（见缺失项，不按 0 处理）',
    nodeId: baseInfo.nodeId,
    categoryName: resolvedCatName,
    site,
    currency,
    sampleSize,
    salesKnownCount: withSales.length,
    salesSum,
    top3ProductSharePct,
    top10ProductSharePct,
    brandCount,
    top3BrandSharePct,
    topBrand: brandEntries.length
      ? {name: brandEntries[0][0], salesSharePct: pctOf(brandEntries[0][1], salesSum)}
      : null,
    unbrandedSalesSharePct: pctOf(unbrandedSales, salesSum),
    medianAgeMonths,
    onlineDateKnownCount: dateKnownRows.length,
    futureOnlineDateCount,
    newWindows,
    medianReviewCount: revKnown.length ? round1(median(revKnown.map((r) => r.reviews))) : null,
    lowReview,
    amazonOwned: {count: amzCount, salesSharePct: pctOf(amzSales, salesSum), baseSales: salesSum},
    chinaSeller: {
      count: cnRows.length,
      countSharePct: sellerKnown.length ? round1((cnRows.length / sellerKnown.length) * 100) : null,
      salesSharePct: cnSalesShare,
      baseCount: sellerKnown.length,
      baseSales: sellerKnownSales,
    },
    priceQuartiles: {p25, median: medPrice, p75, currency},
    priceBands,
    priceValidCount: priceRows.length,
    tailRank: {label: tailRankRange, medianSales: tailRankMedian},
    signals,
    candidatePositions,
    missing,
    basis:
      `窗口：category_products BestSeller Top100 一页实得 ${sampleSize} 条（非整类目分母，不与 category_report 混比）；` +
      '负值/-1/-9999 哨兵不当 0，月销合计只加已知月销；新品窗口按上架日历月（近 N 月=观察月往前 N 个日历月含观察月），分母只含有效非未来上架日期的商品；' +
      '具名 Top3 品牌份额分母含无品牌销量（无品牌份额单列）；低评论与卖家国别份额分母分别为「该字段已知商品子集」；' +
      '参考提示均为自定线（借用知识层经验框架但窗口为 Top100 样本），只作展示与复核提示，不进硬门、不自动淘汰。',
  };
}

/**
 * 从 analyzeCategoryCompetition 结果提取挂到单个候选上的精简摘要（供排序参考与报告读取）。
 * 只读已有字段、不写接口；comp 为 null 或 ok:false 时返回带原因的空摘要，各数值保持 null 不补 0。
 */
export function competitionSummaryOf(comp, {asin = null} = {}) {
  if (!comp || comp.ok !== true) {
    return {
      ok: false,
      dataState: comp?.dataState ?? 'not_run',
      nodeId: comp?.nodeId ?? null,
      categoryName: comp?.categoryName ?? null,
      reason: comp?.reason ?? '本候选所属类目未做 Top100 竞争结构分析',
      sampleSize: 0,
      top3ProductSharePct: null,
      top3BrandSharePct: null,
      brandCount: null,
      new3mCountSharePct: null,
      new12mCountSharePct: null,
      lowReviewSalesSharePct: null,
      lowReviewMax: null,
      amazonOwnedSalesSharePct: null,
      chinaSellerSalesSharePct: null,
      candidateInSample: false,
      candidateRankBySales: null,
      priceVsMedianPct: null,
      salesOverHot: false,
      hotNote: null,
      cautionSignals: [],
    };
  }
  const pos = (comp.candidatePositions ?? []).find((x) => String(x.asin) === String(asin ?? '')) ?? null;
  const cautions = (comp.signals ?? [])
    .filter((s) => s && s.level === 'caution')
    .map((s) => ({code: s.code, text: s.text}));
  return {
    ok: true,
    dataState: comp.dataState ?? 'passed',
    nodeId: comp.nodeId ?? null,
    categoryName: comp.categoryName ?? null,
    sampleSize: comp.sampleSize ?? 0,
    top3ProductSharePct: comp.top3ProductSharePct ?? null,
    top3BrandSharePct: comp.top3BrandSharePct ?? null,
    brandCount: comp.brandCount ?? null,
    new3mCountSharePct: comp.newWindows?.m3?.countSharePct ?? null,
    new12mCountSharePct: comp.newWindows?.m12?.countSharePct ?? null,
    lowReviewSalesSharePct: comp.lowReview?.salesSharePct ?? null,
    lowReviewMax: comp.lowReview?.maxReviewsLine ?? null,
    amazonOwnedSalesSharePct: comp.amazonOwned?.salesSharePct ?? null,
    chinaSellerSalesSharePct: comp.chinaSeller?.salesSharePct ?? null,
    candidateInSample: pos?.inSample ?? false,
    candidateRankBySales: pos?.sampleRankBySales ?? null,
    priceVsMedianPct: pos?.priceVsMedianPct ?? null,
    salesOverHot: pos?.salesOverHot === true,
    hotNote: pos?.hotNote ?? null,
    cautionSignals: cautions,
  };
}
