// run-entry-helpers.mjs — 蓝海入口候选的付费前硬门/详情重量/子体销量与流量词/广告同款/季节趋势子步骤（从 run-entry-candidate.mjs 拆出，行为不变）
import {resolveEntryChildSales} from './run-entry-child-sales.mjs';
import {econPrecheck} from './econ-precheck.mjs';
import {recordBudgetStop, resolveAdShareFallback} from './entry-fallbacks.mjs';
import {applyEntryWeightGate} from './run-entry-weight.mjs';
import {applyFreshFaceGateCtx} from './run-entry-freshface.mjs';

export async function prePaidEntryChecks(ctx, es, m, p, st, {perMarketCap, expensiveCap, senseById}) {
  const {SITE, CREDIT_BUDGET, P_REVIEW_MAX, P_SALES_MIN, P_SALES_MAX, P_PRICE_MIN, P_PRICE_MAX} = ctx;
  const {P_AGE_MAX_MONTHS, P_RATING_MIN, NEW_FACE_GATE, NEW_FACE_MONTHS, MARKET_LINES, POLICY, PROFILE, num} = ctx;
  const {refreshBalanceIfSpent, actualCredits, gateProduct, isKnownBrand, sellerTabooReasons, tabooHits} = ctx;
  const {productRowSignals, variationLimitReason, certificationFor} = ctx;
  const {recordDrop, hasFiniteNumber} = es;
  const {dropped} = st;
  const gateModes = POLICY?.entryGateModes ?? {};
  const ageHard = gateModes.ageMaxMonths !== 'soft';
  const variationHard = gateModes.maxVariationCount !== 'soft';
  const priceHard = gateModes.priceBand !== 'soft';
  const salesHard = gateModes.salesBand !== 'soft';
  const isExplore = Boolean(p.__explore);
  if (!isExplore && st.kept >= perMarketCap) return 'continue';
  // 自定积分预算在入口候选循环里也逐候选查（2026-12-17 评审补）：多子体解析一个候选最多 8×10=80 积分，
  // 只在类目边界查会小额越线。2026-12-18：按实际余额差算（内部估算带 1.5 倍余量，会把 8000 预算提前用光）；
  // 余额取不到时 actualCredits 退回内部估算，仍能保守停。
  if (CREDIT_BUDGET > 0) {
    await refreshBalanceIfSpent();
    const usedCredits = actualCredits();
    if (usedCredits >= CREDIT_BUDGET) {
      es.budgetStop = `自定积分预算到线（实际已用约 ${Math.round(usedCredits)} ≥ 预算 ${CREDIT_BUDGET}），停止入口候选检查`;
      return 'stop';
    }
  }
  // 多子体候选（2026-12-17）：榜单变体数未知（要到详情才知道）或已知 >1 时，榜单月销可能是父体合计，
  // 品级闸的月销带先不判，等详情后（子体月销或详情认到单规格后）再判；查不到不放行。
  const rowVarCount = num(p.variation_count);
  const deferSalesBand = rowVarCount === null || rowVarCount > 1;
  const g = gateProduct(
    {
      reviews: p.rating_count,
      sales: p.monthly_sales_volume,
      star: p.ratings,
      price: p.price,
      brand: p.brand,
      onlineDate: p.online_date,
      title: p.title,
    },
    {
      reviewMax: P_REVIEW_MAX,
      salesMin: salesHard ? P_SALES_MIN : null,
      salesMax: salesHard ? P_SALES_MAX : null,
      priceMin: priceHard ? P_PRICE_MIN : null,
      priceMax: priceHard ? P_PRICE_MAX : null,
      ageMaxMonths: ageHard ? P_AGE_MAX_MONTHS : null,
      ratingMin: P_RATING_MIN,
      isKnownBrand,
      deferSales: deferSalesBand,
    },
  );
  // 品级线恢复硬淘汰：不通过就记 drop 并停止，不再用 softWarnings 放它进候选池。
  if (!g.pass) {
    if (g.why.some((w) => /爆款/.test(w))) dropped.big += 1;
    else if (g.why.some((w) => /大牌/.test(w))) dropped.brand += 1;
    else if (g.why.some((w) => /上架/.test(w))) dropped.old += 1;
    else if (g.why.some((w) => /节日/.test(w))) dropped.festival = (dropped.festival ?? 0) + 1;
    else dropped.other += 1;
    recordDrop(p, m, '品级', g.why);
    return 'continue';
  }
  st.gatePassed += 1;
  const softWarnings = [];
  // 关键词地板（2026-12-10 接回）：枪械弹药 / 防身警械 / 烟具电子烟 / 二手翻新回收，任何画像都拦
  const taboo = sellerTabooReasons(p.title);
  if (taboo.length) {
    dropped.taboo += 1;
    recordDrop(p, m, '禁忌', taboo);
    return 'continue';
  }
  // 画像默认禁区：没说可以做就先不做；卖家明确解锁的类别才会从 PROFILE.taboos 里移除。
  const hitTaboos = tabooHits(PROFILE, p.title);
  if (hitTaboos.length) {
    dropped.profileTaboo = (dropped.profileTaboo ?? 0) + 1;
    recordDrop(p, m, '画像禁忌', hitTaboos);
    return 'continue';
  }
  // 常识闸（2026-12-17 阶段 1）：模型只能提示，不能删候选、改数字或改硬门。
  const sense = senseById.get(String(p.asin));
  if (sense?.verdict === 'veto' || sense?.verdict === 'check') {
    const note = `模型常识闸（${sense.verdict === 'veto' ? '建议不做' : '建议人工核'}）：${String(sense.reason ?? sense.code ?? '').slice(0, 120)}`;
    softWarnings.push(note);
    dropped.senseFlagged += 1;
    es.sellerSenseWarnings.push({
      asin: String(p.asin),
      title: String(p.title ?? '').slice(0, 70),
      verdict: sense.verdict,
      code: sense.code ?? null,
      reason: String(sense.reason ?? '').slice(0, 120),
      category: m.name,
    });
  }
  // 商品行自带的便宜信号（2026-12-11 补）：buybox / 跟卖 / 变体 / 券 / 原价 / 均价差 / BSR / 动销。
  // 这些字段榜上本来就有，不额外花调用；先算出来，后面详情和走势的字段再补进去。
  const rowSig = productRowSignals(p, {categoryAvgPrice: m.avgPrice});
  // 已知超过上限的在这里先拦；缺数不拦，去查详情补证，补不到再留待核实。
  const earlyVariationReason = variationLimitReason({
    limit: POLICY.maxVariationCount,
    variationCount: rowSig.variationCount,
  });
  if (variationHard && earlyVariationReason && hasFiniteNumber(rowSig.variationCount)) {
    dropped.profileVariation = (dropped.profileVariation ?? 0) + 1;
    recordDrop(p, m, '变体数', [earlyVariationReason]);
    return 'continue';
  }
  // 认证判断是本地知识、0 积分，先用它筛掉，再花 1 积分查详情。
  const cert = certificationFor({title: p.title, category: m.name, site: SITE});
  if (POLICY.dropCertRequired && cert.hard.length) {
    dropped.profileCert = (dropped.profileCert ?? 0) + 1;
    recordDrop(p, m, '认证', cert.hard);
    return 'continue';
  }
  // 新面孔硬门（2026-12-22）：只用"类目新品占比 + 榜单上架日期"，0 积分，必须排在 1 积分详情之前。
  // 触发线跟 --new-product-min 走（复评：以前漏传，门永远按 5% 触发）；只美国站硬砍。
  const freshOutcome = applyFreshFaceGateCtx({p, m, es, st, SITE, NEW_FACE_GATE, NEW_FACE_MONTHS, MARKET_LINES});
  if (freshOutcome) return freshOutcome;
  // 成本闸（2026-12-10 真跑补）：植物架 $18.99 算完账毛利只剩 9%——履约费占 35.4%、
  // 每单广告 $12.93，完全打不平。品级线不带"履约费占售价"，选出来的还是算不过账的货。
  // 2026-12-16：重量/变体是硬门，详情只要 1 积分。本地模型排完序后先查它，
  // 再花流量词、同款、广告的钱；不合格的在这里就停。
  if (!isExplore && st.expensive >= expensiveCap) {
    st.capHit = true;
    return 'continue';
  }
  return {isExplore, variationHard, sense, softWarnings, rowSig, deferSalesBand, cert};
}

export async function fetchEntryDetailAndWeight(ctx, es, m, p, st, {rowSig, variationHard}) {
  const {SITE, P_WEIGHT_MAX, FEE_SHARE_MAX, POLICY, guardedCall, variationLimitReason, fromProductDetail} = ctx;
  const {isBudgetStopError: isBudgetStop} = ctx;
  const {recordDrop, recordEarlyPending, hasFiniteNumber} = es;
  const {dropped} = st;
  let costPct = null;
  let detailSig = null;
  let detailParentAsin = null;
  try {
    const rawDetail = await guardedCall('product_detail', {asin: p.asin, amz_site: SITE});
    const d = fromProductDetail(rawDetail);
    // 父体确认（2026-12-17 评审补）：详情带 parent_asin 时用来把父体 ASIN 挡在子体月销外；
    // 没有这个字段就照旧按“查询 ASIN 在不在变体表里”判。
    const rawDetailData = rawDetail?.data ?? rawDetail ?? {};
    detailParentAsin =
      rawDetailData && typeof rawDetailData === 'object' && rawDetailData.parent_asin
        ? String(rawDetailData.parent_asin).trim() || null
        : null;
    detailSig = {
      ...(d.platformFulfilled !== null ? {platformFulfilled: d.platformFulfilled} : {}),
      ...(d.variationCount !== null ? {variationCount: d.variationCount} : {}),
      ...(d.weightKg !== null ? {weightKg: d.weightKg} : {}),
      ...(d.dimsCm !== null ? {dimsCm: d.dimsCm} : {}),
      ...(d.sellerName !== null ? {sellerName: d.sellerName} : {}),
      ...(d.sellerCountry !== null ? {sellerCountry: d.sellerCountry} : {}),
      ...(d.imageUrl !== null ? {imageUrl: d.imageUrl} : {}),
    };
    const fee = Number(d?.fulfillmentFee);
    const price = Number(p.price);
    if (Number.isFinite(fee) && fee > 0 && Number.isFinite(price) && price > 0) {
      costPct = Math.round((fee / price) * 1000) / 10;
    }
  } catch (e) {
    if (isBudgetStop(e)) {
      es.budgetStop = String(e.message ?? '').split('\n')[0];
      return 'stop';
    }
    /* 取不到详情：下面按硬门缺重量拦，不让未知蒙过关 */
  }
  const earlyMerged = {...rowSig, ...(detailSig ?? {})};
  const detailedVariationReason = variationLimitReason({
    limit: POLICY.maxVariationCount,
    variationCount: earlyMerged.variationCount,
  });
  if (variationHard && detailedVariationReason) {
    if (hasFiniteNumber(earlyMerged.variationCount)) {
      dropped.profileVariation = (dropped.profileVariation ?? 0) + 1;
      recordDrop(p, m, '变体数', [detailedVariationReason]);
    } else {
      recordEarlyPending(p, m, 'variation', 'VARIATION_UNKNOWN', detailedVariationReason);
    }
    return 'continue';
  }
  if (P_WEIGHT_MAX) {
    // 2026-12-22 用户定调：重量门按头程计费重（实重与体积重取大，cm ÷ 6000），不再只看称重。
    const weightOutcome = await applyEntryWeightGate({
      p,
      m,
      earlyMerged,
      detailSig,
      st,
      site: SITE,
      guardedCall,
      isBudgetStop,
      es,
      maxWeightKg: P_WEIGHT_MAX,
    });
    if (weightOutcome) return weightOutcome;
  }
  if (costPct !== null && costPct > FEE_SHARE_MAX) {
    dropped.cost = (dropped.cost ?? 0) + 1;
    recordDrop(p, m, '运费', [`feeShare=${costPct}%`]);
    return 'continue';
  }
  return {costPct, detailSig, detailParentAsin, earlyMerged};
}

/** 主词 / 流量词（5 积分）：广告占比、经济预检、同款焊死都用同一个主词，只查一次。 */
export async function fetchEntryTrafficTerms(ctx, es, m, p) {
  const {SITE, callCapability, amazonAdapter, pickMainTerm} = ctx;
  const {isBudgetStopError: isBudgetStop} = ctx;
  let mainTerm = null;
  let adKeyword = null;
  let trafficTerms = [];
  try {
    const tt = await callCapability(amazonAdapter, 'product.trafficTerms', p.asin, {site: SITE});
    trafficTerms = Array.isArray(tt?.rows) ? tt.rows : [];
    es.trafficByAsin.set(String(p.asin), trafficTerms);
    mainTerm = pickMainTerm(trafficTerms);
    if (mainTerm?.keyword) adKeyword = String(mainTerm.keyword);
  } catch (e) {
    if (isBudgetStop(e)) {
      es.budgetStop = String(e.message ?? '').split('\n')[0];
      return 'stop';
    }
    /* 取不到不拦：同款闸用标题词兜底，广告费标"判不了" */
  }
  return {mainTerm, adKeyword, trafficTerms};
}

/** 子体月销（10 积分/子体，2026-12-26 后移到经济预检 / 同款焊死之后：更便宜的硬门先淘汰，再花这笔钱）。 */
export async function fetchEntryChildSales(ctx, es, m, p, st, {detailParentAsin, earlyMerged, deferSalesBand}) {
  const childResult = await resolveEntryChildSales(ctx, es, p, m, st, detailParentAsin, earlyMerged, deferSalesBand);
  if (childResult.stop) return 'stop';
  if (childResult.cont) return 'continue';
  const {effectiveSales, salesChild} = childResult;
  return {effectiveSales, salesChild};
}

/** 兼容旧调用方：一次取「子体月销 + 流量词」（与拆分前同一顺序、同一行为）。 */
export async function fetchChildSalesAndTraffic(ctx, es, m, p, st, opts) {
  const child = await fetchEntryChildSales(ctx, es, m, p, st, opts);
  if (typeof child === 'string') return child;
  const traffic = await fetchEntryTrafficTerms(ctx, es, m, p);
  if (typeof traffic === 'string') return traffic;
  return {...traffic, ...child};
}

export async function runAdAndSameGoodsChecks(
  ctx,
  es,
  m,
  p,
  st,
  {softWarnings, mainTerm, trafficTerms, adKeyword: initialAdKeyword, costPct},
) {
  const {SITE, AD_GATE_ON, AD_SHARE_MAX, POLICY, MIN_MARGIN_PCT, SAME_GOODS_GATE, num, guardedCall} = ctx;
  const {callCapability, amazonAdapter, headWords, sameGoodsVerdict, rows, adShareOfTerm} = ctx;
  const {isBudgetStopError: isBudgetStop} = ctx;
  const {recordDrop} = es;
  const {dropped} = st;
  let adKeyword = initialAdKeyword;
  // 广告占比 + 经济预检前移（2026-12-19）：主词已经拿到，先用“佣金 + 履约 + 主词广告保守估算 + 目标毛利”
  // 做零拿货成本的预检；装不下的品不再花同款/单品走势的钱。
  let adSharePct = null;
  let adBasis = null;
  if (AD_GATE_ON && mainTerm) {
    const share = adShareOfTerm(mainTerm, p.price);
    if (share) {
      adSharePct = share.pct;
      adKeyword = String(mainTerm.keyword);
      adBasis = share.basis;
    }
  }
  if (AD_GATE_ON && adSharePct === null && trafficTerms.length) {
    try {
      const fb = await resolveAdShareFallback({
        callCapability,
        amazonAdapter,
        site: SITE,
        terms: trafficTerms,
        price: p.price,
        num,
        isBudgetStop,
      });
      if (fb) {
        adSharePct = fb.pct;
        adKeyword = fb.keyword;
        adBasis = '换源：关键词大盘 keyword_detail 的 cpc ÷ 购买转化率 ÷ 本品售价（主词「' + fb.keyword + '」）';
        p.adShareSource = {source: fb.source, keyword: fb.keyword, cpc: fb.cpc, purchaseCvr: fb.purchaseCvr};
      }
    } catch (e) {
      if (recordBudgetStop(e, isBudgetStop, es)) return 'stop';
    }
  }
  if (adSharePct !== null && adSharePct > AD_SHARE_MAX) {
    // 2026-12-20：入口广告占比超线不淘汰，只打标签；由经济预检/广告账/扣广告后每单 >0 判
    softWarnings.push(`广告占比 ${adSharePct}% > ${AD_SHARE_MAX}%（只打标签，交给经济预检/广告账判）`);
  }
  const econ = econPrecheck({
    price: p.price,
    feePct: costPct,
    adSharePct,
    minMarginPct: MIN_MARGIN_PCT ?? POLICY.minMarginPct ?? 20,
    category: m.name,
  });
  if (econ.checked && !econ.pass) {
    dropped.econPrecheck = (dropped.econPrecheck ?? 0) + 1;
    recordDrop(p, m, '经济预检', [econ.reason]);
    return 'continue';
  }
  p.__econPrecheck = econ;
  // 同款焊死恢复为入口硬闸：用主词查同款，不过就停（到这里详情/流量词已花 2 积分，仍早于算账）。
  const styleWord = adKeyword || headWords(String(p.title ?? '')).join(' ');
  let sameGoods = null;
  if (SAME_GOODS_GATE) {
    if (st.sameGoodsChecked >= st.sameGoodsCap) return 'stop';
    if (styleWord) {
      st.sameGoodsChecked += 1;
      try {
        const sr = await guardedCall('product_search_from_name', {name: styleWord, amz_site: SITE, page: 1});
        sameGoods = sameGoodsVerdict(rows(sr), {excludeId: p.asin, headroomPct: m.headroomPct});
      } catch (e) {
        if (isBudgetStop(e)) {
          es.budgetStop = String(e.message ?? '').split('\n')[0];
          return 'stop';
        }
        /* 同款搜不到不拦，标"判不了" */
      }
    }
  }
  if (sameGoods && !sameGoods.pass) {
    dropped.welded = (dropped.welded ?? 0) + 1;
    recordDrop(p, m, '同款', [
      `maxReviews=${sameGoods.stats?.maxReviews ?? '?'}`,
      `freshSelling=${sameGoods.stats?.freshSelling ?? '?'}`,
    ]);
    return 'continue';
  }
  return {adSharePct, adBasis, adKeyword, econ, sameGoods};
}

export async function fetchEntryTrendAndSeason(ctx, es, m, p, st) {
  const {SITE, PRODUCT_TREND_MIN, callCapability, amazonAdapter, parseCategoryTrend, trendSignalOf} = ctx;
  const {lifeMonthlyAvg, seasonalityOf} = ctx;
  const {isBudgetStopError: isBudgetStop} = ctx;
  const {recordDrop} = es;
  const {dropped} = st;
  // 单品季节硬闸（12-16 之前的口径）：类目看不出单个品的峰谷，用单品走势判。
  let season = null;
  let trendSig = null;
  let trendPoints = null;
  let lifeAvg = null;
  try {
    const t = await callCapability(amazonAdapter, 'product.trend', p.asin, {site: SITE, type: 'SalesVolume'});
    const arr = Array.isArray(t) ? t : Array.isArray(t?.data) ? t.data : [];
    const parsed = parseCategoryTrend({data: arr});
    trendPoints = Array.isArray(parsed.seriesPoints) ? parsed.seriesPoints : null;
    trendSig = trendSignalOf(parsed, {min: PRODUCT_TREND_MIN});
    lifeAvg = lifeMonthlyAvg(parsed.seriesPoints ?? [], {onlineDate: p.online_date});
    season = seasonalityOf(parsed.seriesPoints ?? []);
  } catch (e) {
    if (isBudgetStop(e)) {
      es.budgetStop = String(e.message ?? '').split('\n')[0];
      return 'stop';
    }
    /* 取不到不拦，报告里标"季节判不了" */
  }
  if (season?.ok && season.strong) {
    dropped.seasonal = (dropped.seasonal ?? 0) + 1;
    recordDrop(p, m, '季节', [season.text ?? '季节脉冲']);
    return 'continue';
  }
  return {season, trendSig, trendPoints, lifeAvg};
}
