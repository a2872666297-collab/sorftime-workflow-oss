// programs/dive/finalize.mjs — 深挖档案后处理（口径/证据检查/认证/退货归因/备货/playbook）
import {buildPlaybook, pricingNext} from '../../economics/dossier-playbook.mjs';
import {planRestock} from '../../economics/restock-plan.mjs';
import {assessCertification} from '../../knowledge/certification-matrix.mjs';
import {diagnoseReturnCauses} from '../../knowledge/return-reasons.mjs';
import {num} from './helpers.mjs';

export function finalizeDossier(state, analysis) {
  const {
    platform,
    id,
    product,
    facts,
    variants,
    listingContent,
    adapter,
    options,
    marketRec,
    supply,
    lines,
    canQuote,
    htsUsed,
    htsBasis,
    htsRes,
    liveDuty,
    errors,
    categoryReport,
    realtimeRefresh,
  } = state;
  const {
    dossier,
    demand,
    salesAttribution,
    monthlyPublished,
    childTrendRejected,
    listingClaimEvidence,
    officialSales,
    imageSimilar,
    buyerQuestions,
    brandProfile,
    aiReport,
    financialInstructions,
    reviewThemes,
    patent,
  } = analysis;
  applyOfficialSalesContext(dossier, {id, officialSales, monthlyPublished, childTrendRejected});
  applyDossierBaseFields(dossier, {
    categoryReport,
    imageSimilar,
    buyerQuestions,
    brandProfile,
    aiReport,
    financialInstructions,
    realtimeRefresh,
    variants,
    demand,
    salesAttribution,
    listingContent,
    listingClaimEvidence,
  });
  applyEvidenceChecks(dossier, {salesAttribution, listingClaimEvidence});
  applyCertificationAndBaselineCaveats(dossier, {product, options, reviewThemes, platform, officialSales});
  // 图找同款 / 买家会问什么（2026-12-09）：要了却没出结果的，原因写进口径，别让人把空着的一节读成"没有"
  pushImageSimilarCaveat(dossier, {options, platform, errors, imageSimilar});
  pushBuyerQuestionsCaveat(dossier, {options, platform, errors, buyerQuestions});
  pushRefreshCaveat(dossier, {options, platform, errors, realtimeRefresh});
  pushBrandProfileCaveat(dossier, {options, platform, errors, brandProfile});
  pushAiReportCaveat(dossier, {options, platform, errors, aiReport});
  pushFinancialInstructionsCaveat(dossier, {options, platform, errors, financialInstructions});
  // 高溢价 / 网红品牌早筛提醒（2026-12-02）：跳过选品直接跑深挖时，同样在档案里亮红灯
  const marketAvgPrice = num(marketRec?.demand?.avgPrice);
  const prodPrice = num(product?.price);
  pushHighPremiumWarning(dossier, {product, marketAvgPrice, prodPrice});
  pushSupplyMatchCaveat(dossier, supply);
  pushDutyCaveat(dossier, {canQuote, lines, htsUsed, htsBasis, htsRes, liveDuty});
  const demandSeason = demand?.seasonality?.ok ? demand.seasonality : null;
  pushPeakSeasonCaveat(dossier, {salesAttribution, demand, demandSeason});
  const seasonal =
    Boolean(marketRec?.platformPeakSeason) || demandSeason?.level === 'pulse' || demandSeason?.level === 'seasonal';
  const {priceVsCategory, promo, promoDelta} = resolveOfferPromo({
    dossier,
    marketAvgPrice,
    prodPrice,
    product,
    facts,
    options,
  });
  dossier.restock = buildDossierRestock({
    dossier,
    adapter,
    salesAttribution,
    demand,
    supply,
    options,
    promoDelta,
    promo,
    seasonal,
    marketRec,
  });
  // "所以下一步干什么"四块：只用上面已经算出来的数 + 卖家手工给的约束（库龄 / 售罄率 / 离上架天数），不发请求
  dossier.playbook = buildDossierPlaybook({dossier, patent, promo, options, priceVsCategory, adapter});
}

function stepErrorOf(errors, step) {
  return errors.find((e) => e.step === step)?.error ?? null;
}

function applyOfficialSalesContext(dossier, {id, officialSales, monthlyPublished, childTrendRejected}) {
  // 官方披露序列单独挂在档案上（不是成本/判定的一部分，写错口径会误导需求判断）
  dossier.officialSales = officialSales;
  dossier.monthlyPublished = childTrendRejected ? null : monthlyPublished;
  dossier.rejectedChildSalesTrend = null;
  if (childTrendRejected) {
    const mismatch =
      String(monthlyPublished?.asin ?? '')
        .trim()
        .toLowerCase() !== String(id).trim().toLowerCase();
    const why = mismatch
      ? `ASIN ${monthlyPublished?.asin ?? '缺'} 对不上当前 ASIN ${id}`
      : '没有合法月点，或当前 ASIN 不是变体表里的具体子体';
    dossier.rejectedChildSalesTrend = {asin: monthlyPublished?.asin ?? null, reason: why};
    dossier.caveats.unshift(`⚠️ variation_sales_trend 已拒绝用作本子体月销：${why}。`);
  }
}

function applyDossierBaseFields(
  dossier,
  {
    categoryReport,
    imageSimilar,
    buyerQuestions,
    brandProfile,
    aiReport,
    financialInstructions,
    realtimeRefresh,
    variants,
    demand,
    salesAttribution,
    listingContent,
    listingClaimEvidence,
  },
) {
  dossier.categoryReport = categoryReport;
  dossier.imageSimilar = imageSimilar;
  dossier.buyerQuestions = buyerQuestions;
  dossier.brandProfile = brandProfile;
  dossier.aiReport = aiReport;
  dossier.financialInstructions = financialInstructions;
  dossier.realtimeRefresh = realtimeRefresh;
  dossier.variants = variants;
  // 保留原始 ASIN 级序列用于人读；月利润/备货已按有效的可归因子体销量算（防呆时为 null）。
  dossier.demand = {...demand, styleTrend: dossier.demand?.styleTrend ?? null};
  dossier.salesAttribution = salesAttribution;
  if (salesAttribution?.blocked) {
    dossier.caveats.unshift(
      `⚠️ ${salesAttribution.reason} 月利润、月目标、备货都不得按 ASIN 级月销乘单件利润；先拿到子体销量或放弃按这一口径算。`,
    );
  }
  dossier.listingContent = listingContent;
  if (listingClaimEvidence) {
    dossier.listingClaimEvidence = listingClaimEvidence;
    dossier.caveats.unshift(...listingClaimEvidence.warnings.map((w) => `⚠️ ${w}`));
  }
}

function applyEvidenceChecks(dossier, {salesAttribution, listingClaimEvidence}) {
  // 0 积分也要把“判定”改对：数据归因/件数/材质没验清时，gate 不能是 pass。
  const evidenceChecks = [];
  if (salesAttribution?.blocked) {
    evidenceChecks.push({
      id: 'sku-sales-attribution',
      label: '月销能归到本 SKU',
      status: 'unknown',
      detail: salesAttribution.reason,
    });
  }
  if (listingClaimEvidence?.packCount?.conflict) {
    evidenceChecks.push({
      id: 'claim-pack-count',
      label: '件数与属性/FBA 一致',
      status: 'unknown',
      detail: listingClaimEvidence.warnings.find((w) => w.startsWith('件数冲突')) ?? '标题/属性件数冲突，待核',
    });
  }
  if (listingClaimEvidence?.material?.conflict) {
    evidenceChecks.push({
      id: 'claim-material',
      label: '标题/属性材质一致',
      status: 'unknown',
      detail: listingClaimEvidence.warnings.find((w) => w.startsWith('标题/属性材质冲突')) ?? '标题/属性材质冲突，待核',
    });
  }
  if (evidenceChecks.length) {
    dossier.checks.push(...evidenceChecks);
    if (dossier.gate === 'pass') dossier.gate = 'review';
  }
}

function applyCertificationAndBaselineCaveats(dossier, {product, options, reviewThemes, platform, officialSales}) {
  // 合规提示（2026-11-27 接 knowledge 层）：认证是成本不是禁区，命中只提示要办什么、卡在哪。
  // 单品档案拿不到类目名，只按标题判——判不出来的渲染时会明说"没认出不等于不需要"。
  dossier.certification = assessCertification({title: product.title ?? ''});
  // 明确说了不查专利：档案里如实写"这次没查"，别让人把空着的一节读成"没风险"
  if (options.noPatent) dossier.caveats.push('专利这次没查（--no-patent）：专利一节空着是"没查"，不是"没风险"');
  // 退货/差评归因（2026-11-27 接）：dive 拿不到类目退货率，但拿得到差评主题——
  // 从主题反推"最可能是哪几类问题、能不能救"，比只说"差评率高"有用得多。
  if (reviewThemes.length) {
    dossier.reviewDiagnosis = diagnoseReturnCauses({reviewThemes, category: options.category ?? ''});
  }
  if (options.salesHistory && platform !== 'amazon' && officialSales === null) {
    dossier.caveats.push(
      platform === 'walmart'
        ? '这个商品没取到平台披露的日销序列（子体商品可能没有）'
        : '官方披露销量序列只有亚马逊有（CLI AsinSalesVolume），这个平台没取',
    );
  }
}

function pushImageSimilarCaveat(dossier, {options, platform, errors, imageSimilar}) {
  if (options.imageSimilar) {
    if (platform !== 'amazon') dossier.caveats.push('图找同款只有亚马逊做得了（命令行通道的图搜），这个平台没查');
    else if (stepErrorOf(errors, 'imageSimilar'))
      dossier.caveats.push(`图找同款没跑成：${stepErrorOf(errors, 'imageSimilar')}`);
    else if (!imageSimilar) dossier.caveats.push('图找同款没跑：适配器没有这个取数');
    else if (!imageSimilar.ok) dossier.caveats.push(`图找同款没出结果：${imageSimilar.reason}`);
  }
}

function pushBuyerQuestionsCaveat(dossier, {options, platform, errors, buyerQuestions}) {
  if (options.buyerQuestions) {
    if (platform !== 'amazon') dossier.caveats.push('买家会问什么只有亚马逊有（命令行通道），这个平台没查');
    else if (stepErrorOf(errors, 'buyerQuestions'))
      dossier.caveats.push(`买家会问什么没采到：${stepErrorOf(errors, 'buyerQuestions')}`);
    else if (!buyerQuestions) dossier.caveats.push('买家会问什么没采到：适配器没有这个取数');
    else if (!buyerQuestions.ok) dossier.caveats.push(`买家会问什么没采到：${buyerQuestions.reason}`);
  }
}

function pushRefreshCaveat(dossier, {options, platform, errors, realtimeRefresh}) {
  // 实时刷新 / 品牌画像 / 平台 AI 解读（2026-12-09）：同上，要了却没出结果的，原因写进口径
  if (options.refresh) {
    if (platform !== 'amazon') dossier.caveats.push('实时刷新只有亚马逊有（命令行通道），这个平台没做');
    else if (stepErrorOf(errors, 'refreshDetail'))
      dossier.caveats.push(`实时刷新没做成：${stepErrorOf(errors, 'refreshDetail')}`);
    else if (!realtimeRefresh) dossier.caveats.push('实时刷新没做：适配器没有这个取数');
    else if (!realtimeRefresh.ok) dossier.caveats.push(`实时刷新没成：${realtimeRefresh.reason}`);
    else if (realtimeRefresh.triggered && realtimeRefresh.cacheCleared === false) {
      dossier.caveats.push('实时刷新采完了，但当天缓存的旧详情没作废掉：档案里的详情可能还是刷新前的');
    }
  }
}

function pushBrandProfileCaveat(dossier, {options, platform, errors, brandProfile}) {
  if (options.brandProfile) {
    if (platform !== 'amazon') dossier.caveats.push('品牌画像只有亚马逊有（命令行通道），这个平台没查');
    else if (stepErrorOf(errors, 'brandProfile'))
      dossier.caveats.push(`品牌画像没查成：${stepErrorOf(errors, 'brandProfile')}`);
    else if (!brandProfile) dossier.caveats.push('品牌画像没查：适配器没有这个取数');
    else if (!brandProfile.ok) dossier.caveats.push(`品牌画像没出结果：${brandProfile.reason}`);
  }
}

function pushAiReportCaveat(dossier, {options, platform, errors, aiReport}) {
  if (options.aiReport) {
    if (platform !== 'amazon') dossier.caveats.push('AI 解读只有亚马逊有（命令行通道），这个平台没做');
    else if (stepErrorOf(errors, 'aiReport')) dossier.caveats.push(`AI 解读没拿到：${stepErrorOf(errors, 'aiReport')}`);
    else if (!aiReport) dossier.caveats.push('AI 解读没做：适配器没有这个取数');
    else if (!aiReport.ok) dossier.caveats.push(`AI 解读没出结果：${aiReport.reason}`);
  }
}

function pushFinancialInstructionsCaveat(dossier, {options, platform, errors, financialInstructions}) {
  if (options.financialInstructions) {
    if (platform !== 'amazon') dossier.caveats.push('产品财务测算指令（product_financial_analysis）只有亚马逊有');
    else if (stepErrorOf(errors, 'financialInstructions'))
      dossier.caveats.push(`财务测算指令没拿到：${stepErrorOf(errors, 'financialInstructions')}`);
    else if (!financialInstructions) dossier.caveats.push('财务测算指令没拿到：接口没回内容');
  }
}

function pushHighPremiumWarning(dossier, {product, marketAvgPrice, prodPrice}) {
  if (marketAvgPrice && prodPrice && prodPrice / marketAvgPrice >= 1.6) {
    const ratio = Math.round((prodPrice / marketAvgPrice) * 10) / 10;
    const brandName = String(product?.brand ?? product?.buyboxSeller ?? '').trim();
    dossier.caveats.push(
      `⚠️ 高溢价预警：售价 $${prodPrice} 是类目均价 $${marketAvgPrice} 的 ${ratio} 倍${brandName ? `（品牌/卖家「${brandName}」）` : ''}——先核是不是网红/站外品牌或高配套装，白牌未必卖得到这个价`,
    );
  }
}

function pushSupplyMatchCaveat(dossier, supply) {
  // 1688 自动找货全被本地模型判为不同款时，明说已拒收假低价（宁缺货款、不报假毛利）
  if (supply?.supplyMatch?.same === false) {
    const qHint = supply.supplyMatch.queries?.length ? `（已搜中文词：${supply.supplyMatch.queries.join(' / ')}）` : '';
    const sampleHint = supply.supplyMatch.rejectedSamples?.length
      ? `；例如踢掉了「${supply.supplyMatch.rejectedSamples.map((s) => s.title.slice(0, 18)).join('」「')}」`
      : '';
    dossier.caveats.push(
      `⚠️ 1688 找货已拒收错误报价：${supply.supplyMatch.why}${qHint}${sampleHint}——已主动空出货款避免算出假毛利，请用 dive --source-keyword="<中文品名>" 查真厂价后再用 --cogs-usd 重算`,
    );
  }
}

function pushDutyCaveat(dossier, {canQuote, lines, htsUsed, htsBasis, htsRes, liveDuty}) {
  // 税号/关税没算进表时如实记下具体原因（如复合税率、本机没开本地模型），别让用户只看到一句"未提供"一头雾水
  if (canQuote && !lines?.duty) {
    if (htsUsed && liveDuty?.baseError) {
      dossier.caveats.push(
        `关税未进表：候选税号 ${htsUsed}${htsBasis === 'live-candidate' && htsRes.reason ? `（${htsRes.reason}）` : ''} 没算成（${liveDuty.baseError}），下单前找报关行核`,
      );
    } else if (!htsUsed && htsRes.reason) {
      dossier.caveats.push(`关税未进表：没自动找到候选税号（${htsRes.reason}），可用 --hts=<税号> 指定`);
    }
  }
}

function pushPeakSeasonCaveat(dossier, {salesAttribution, demand, demandSeason}) {
  if (!salesAttribution?.blocked && demandSeason?.level === 'pulse' && demandSeason.arrival?.missesPeak) {
    dossier.caveats.push(
      `⚠️ 备货时机红灯：当前近 3 月均值（${demand.recommendedMonthlySales} 件）处于旺季波峰，按海运约 ${demandSeason.arrival.leadMonths} 个月算预计 ${demandSeason.arrival.arrivalMonth} 月到仓，历史上 ${demandSeason.arrival.windowMonths.join('/')} 月月均仅 ${demandSeason.arrival.arrivalAvg} 件——按旺季日均备货会直接压仓吃仓储费`,
    );
  }
}

function resolveOfferPromo({dossier, marketAvgPrice, prodPrice, product, facts, options}) {
  // 定价与让利（2026-12-08 接）：卖家给了打算让利几个点，成交价就降了——备货三情景里"每件挣多少"要按券后算
  const priceVsCategory = marketAvgPrice && prodPrice ? prodPrice / marketAvgPrice : null;
  const promo = pricingNext({
    price: dossier.totals.price,
    costLines: dossier.costLines,
    complete: dossier.totals.complete,
    marginPct: dossier.totals.grossMarginPct,
    priceVsCategory,
    reviewCount: product.reviewCount ?? facts?.reviewCount ?? null,
    priceLocked: options.priceLocked === true,
    discountPct: options.discountPct ?? null,
  });
  const promoDelta = promo.after?.delta ?? 0;
  return {priceVsCategory, promo, promoDelta};
}

function buildDossierRestock({
  dossier,
  adapter,
  salesAttribution,
  demand,
  supply,
  options,
  promoDelta,
  promo,
  seasonal,
  marketRec,
}) {
  return planRestock({
    currency: adapter.currency,
    monthlySales: salesAttribution?.blocked
      ? null
      : (demand?.recommendedMonthlySales ?? demand?.latestFullMonth?.sales ?? null),
    targetDailySales: options.targetDailySales ?? null,
    unitLandedCost: supply?.landed?.landedCostPerPackage?.lowUsd ?? num(options.manualCost?.unitLandedCost) ?? null,
    budget: options.budget ?? null,
    // 成本行不全时没有"单件毛利"可言：不给，备货的三情景就不算
    // 三情景里"每件挣多少"：广告费算出来了就用"扣广告后"（保守：假设每单都靠广告带来），没算出来才退回毛利；
    // 标签跟着数走，不许把毛利说成净赚
    // 让了利就按券后（成交价进测算）：在"扣广告后 / 毛利"上加上券后的变化额
    grossProfitPerUnit: dossier.totals.complete
      ? (dossier.totals.netProfitAfterAd ?? dossier.totals.grossProfit) + promoDelta
      : null,
    profitBasis: [
      promo.after ? '券后' : null,
      dossier.totals.netProfitAfterAd !== null && dossier.totals.netProfitAfterAd !== undefined ? '扣广告后' : '毛利',
    ]
      .filter(Boolean)
      .join('、'),
    upfrontCost: options.upfrontCost ?? null,
    logistics: options.logistics ?? '海运普船',
    productionDays: options.productionDays ?? null,
    onHand: options.onHand ?? null,
    inTransit: options.inTransit ?? null,
    // 首批 / 补货：不给就按"有没有现有库存和在途"判（restock-plan 内部），首次下单往下限靠
    firstBatch: options.firstBatch ?? undefined,
    // 类目大盘带旺季月份或单品 12 月序列呈季节性 → 按季节品备；否则没取到大盘时不替它定性
    nature: seasonal ? 'seasonal-demand' : marketRec ? 'year-round' : null,
  });
}

function buildDossierPlaybook({dossier, patent, promo, options, priceVsCategory, adapter}) {
  return buildPlaybook({
    patent,
    restock: dossier.restock,
    promo,
    dimsCm: dossier.unit.dimsCm ?? null,
    weightKg: dossier.unit.packageWeightKg ?? null,
    launchIn: options.launchIn ?? null,
    inTransit: options.inTransit ?? null,
    stockAgeDays: options.stockAgeDays ?? null,
    sellThroughPct: options.sellThroughPct ?? null,
    priceVsCategory,
    priceUsd: dossier.totals.price,
    site: adapter.site ?? null,
  });
}
