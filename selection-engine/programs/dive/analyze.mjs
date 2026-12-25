// programs/dive/analyze.mjs — 深挖证据汇总 + 广告费 + 拼档案（从 dive/flow.mjs 拆出，行为不变）
import {buildDemandEvidence} from '../../analyzers/demand-evidence.mjs';
import {analyzeTrafficTerms, scanCompetitors} from '../../analyzers/competitor-scan.mjs';
import {
  analyzeListingClaims,
  skuSalesAttributionGuard,
  verifiedChildSalesTrend,
} from '../../economics/claim-evidence.mjs';
import {cnyPerUsdNow} from '../../economics/config.mjs';
import {buildDossier, shopSignalsOf} from '../../economics/cost-stack.mjs';
import {salesCaliber, styleTrend} from '../../economics/sales-caliber.mjs';
import {DIAGNOSIS_ORDER, renderListingNotes} from '../../knowledge/listing-optimization.mjs';
import {adGate} from '../select/rules.mjs';
import {num} from './helpers.mjs';
import {compareRivalMonthly} from './rival-monthly.mjs';

export async function analyzeEvidence(state, evJoined) {
  const {
    id,
    platform,
    nodeId,
    keyword,
    options,
    asOf,
    log,
    product,
    facts,
    variants,
    multipleVariantFamily,
    listingContent,
    adapter,
    style,
    supply,
    lines,
    temuLines,
    temuNotes,
    weightKg,
    itemsPerPackage,
    dimsCm,
    keywordRec,
  } = state;
  const trendPoints = Array.isArray(evJoined.values.getTrend) ? evJoined.values.getTrend : [];
  const monthlyPublished = evJoined.values.monthlyPublished ?? null;
  // 多子体时，单子体月销看 variation_sales_trend（必须查本子体 ASIN）；身份/点值校验通过才用。
  // 一旦采用子体序列，自身走势/同月对比/风格趋势都用同一份，不能再混用旧 ASIN 级序列。
  const verifiedChildTrend = verifiedChildSalesTrend({
    asin: id,
    product,
    variants,
    childSalesTrend: monthlyPublished,
  });
  const selfTrendPoints = verifiedChildTrend ? verifiedChildTrend.points : trendPoints;
  const demand = salesCaliber({points: selfTrendPoints, asOf});
  // 父体/变体销量防呆：多子体时 ASIN 页的月销可能是父体聚合量，不能直接乘单件利润。
  // 具体证据口径见 economics/claim-evidence.mjs。
  const salesAttribution =
    platform === 'amazon'
      ? skuSalesAttributionGuard({
          asin: id,
          product,
          variants,
          reportedMonthlySales: demand?.recommendedMonthlySales ?? null,
          childSalesTrend: verifiedChildTrend ? monthlyPublished : null,
        })
      : null;
  const demandForDossier = salesAttribution?.blocked
    ? {...demand, recommendedMonthlySales: null, latestFullMonth: null}
    : demand;
  const childTrendRejected = Boolean(multipleVariantFamily && monthlyPublished && !verifiedChildTrend);
  const buyerReviews = evJoined.values.buyerReviewText ?? null;
  const listingClaimEvidence = analyzeListingClaims({
    title: product?.title ?? null,
    attributes: listingContent?.attributes ?? null,
    manualItems: itemsPerPackage ?? null,
    reviews: buyerReviews,
  });
  const officialSales = evJoined.values.salesHistory ?? null;
  // 图找同款 / 买家会问什么（2026-12-09 接，命令行通道独有）：要了才查，结果单独挂在档案上
  const imageSimilar = evJoined.values.imageSimilar ?? null;
  const buyerQuestions = evJoined.values.buyerQuestions ?? null;
  // 品牌画像 / 平台 AI 解读（2026-12-09 接，命令行通道的端点）：同样要了才查
  const brandProfile = evJoined.values.brandProfile ?? null;
  const aiReport = evJoined.values.aiReport ?? null;
  const financialInstructions = evJoined.values.financialInstructions ?? null;
  const rows = Array.isArray(evJoined.values.searchProducts) ? evJoined.values.searchProducts : [];
  const competition = rows.length ? scanCompetitors(rows, {style, asOf, platform}) : null;

  // 同月对比（2026-12-10 补，用户定调"这本来就该是深挖的内容"）：
  // 只看它自己的销量序列，分不清"在涨"是整类目的季节/大盘还是它自己在抢量。
  // 这里补三样并排放：它自己、同款前几名、整类目。多花 1 次类目走势 + 最多 3 次单品走势。
  let rivalMonthly = null;
  if (platform === 'amazon' && !options.noRivalMonthly) {
    try {
      rivalMonthly = await compareRivalMonthly({
        asin: String(id),
        selfSeries: selfTrendPoints,
        rows,
        node: nodeId ?? null,
        asOf,
        log,
      });
    } catch (err) {
      log?.(`同月对比没跑成：${String(err?.message ?? err).slice(0, 80)}`);
    }
  }
  const signals = evJoined.values.signals ?? null;
  // 店铺画像并进对手那一组（2026-12-09）：各平台回包的字段不一样，统一成 name / shopType / rating / productCount / followers（见 shopSignalsOf）
  const shop = shopSignalsOf(evJoined.values.shopProfile ?? null);
  const signalsAll = signals || shop ? {...(signals ?? {}), ...(shop ? {shop} : {})} : null;
  const traffic = signals?.trafficRaw ? analyzeTrafficTerms(signals.trafficRaw) : null;

  let demandEvidence = null;
  let reviewThemes = [];
  if (!options.noSocial) {
    const parts = {};
    if (evJoined.values.reddit) parts.reddit = evJoined.values.reddit;
    if (evJoined.values.customersSay) {
      parts.reviews = evJoined.values.customersSay;
      reviewThemes = (parts.reviews.topNegative ?? []).map((t) => String(t.topic ?? '')).filter(Boolean);
    }
    if (parts.reddit || parts.reviews) demandEvidence = buildDemandEvidence(parts);
  }
  const patent = evJoined.values.checkPatent ?? null;
  const content =
    platform === 'tiktok' && (evJoined.values.videos || evJoined.values.creators)
      ? {
          ...(evJoined.values.videos ? {videos: evJoined.values.videos} : {}),
          ...(evJoined.values.creators ? {creators: evJoined.values.creators} : {}),
        }
      : null;

  // 9.5 每单广告费：主词的建议点击价 ÷ 购买转化率（keywordDetail 已取，不额外花调用）；缺 cpc 或转化率就算不出，如实留空
  const kwRow = keywordRec?.keywords ?? {};
  const priceForAd = num(product?.price);
  const gate = adGate({cpc: kwRow.cpc, cvr: kwRow.purchaseCvr, price: priceForAd, maxShare: 0.5});
  const adCost =
    gate.adCostPerOrder === null
      ? null
      : {
          adCostPerOrderUsd: gate.adCostPerOrder,
          shareOfPrice: gate.share,
          keyword: keyword ?? keywordRec?.name ?? null,
          cpc: kwRow.cpc ?? null,
          purchaseCvr: kwRow.purchaseCvr ?? null,
          source: 'keyword',
          basis: `主词「${keyword ?? keywordRec?.name ?? '?'}」建议点击价 $${kwRow.cpc} ÷ 购买转化率 ${Math.round(kwRow.purchaseCvr * 100) / 100}%（90 天口径）；假设每一单都靠广告带来，自然单不花这笔钱`,
        };
  if (adCost) log?.(`广告费：每单约 $${adCost.adCostPerOrderUsd}（${adCost.basis}）`);

  // 10 拼档案，再按档案里的毛利算备货（备货的三情景要单件毛利）
  // 汇率快照（2026-12-11）：这份账是按哪个汇率算的，跟着档案一起存，重渲染时才说得清
  const fxSnapshot = (() => {
    const f = cnyPerUsdNow();
    return {cnyPerUsd: f.value, source: f.source, date: f.date, live: f.live};
  })();
  const dossier = buildDossier({
    accountModel: temuLines?.lines ? 'temu-supply' : null,
    accountNote: temuNotes,
    platform,
    product: {
      id: product.id ?? id,
      title: product.title ?? null,
      // Temu 全托管供货价账：这一栏是供货价（折美元），不是榜上的零售价
      price: temuLines?.priceUsd ?? product.price ?? null,
      currency: adapter.currency,
      url: product.url ?? null,
      seller: product.buyboxSeller ?? facts?.sellerName ?? null,
      launchedAt: product.onlineDate ?? null,
    },
    unit: {
      // 件数优先用手工给的，其次用 supply 判出来的（joinSupply 会解析 Number of Packs/Pieces）
      itemsPerPackage: itemsPerPackage ?? supply?.unitBasis?.itemsPerPackage ?? null,
      packageWeightKg:
        supply?.unitBasis?.packageWeightKg ?? (weightKg && itemsPerPackage ? weightKg * itemsPerPackage : weightKg),
      dimsCm,
      quoteBasis: supply?.unitBasis?.quoteBasis ?? null,
      note: supply?.unitBasis?.note ?? null,
    },
    lines,
    fx: fxSnapshot,
    // 同款报价拿不到时的参考价（2026-12-10）：只写进档案当参考，不进成本表、不改判定
    supplyEstimate: supply?.supplyEstimate ?? null,
    // 同月对比：它自己 vs 同款 vs 整类目（2026-12-10 补）
    rivalMonthly,
    demand: {
      ...demandForDossier,
      styleTrend: selfTrendPoints.length ? styleTrend([{id, points: selfTrendPoints}], {asOf}) : null,
    },
    demandEvidence,
    // Listing 体检（2026-11-27 接，44 号工作流的落点）：标题有没有过平台新线 + 主图硬项 +
    // 卖不动时该按什么顺序归因（页面排最后）。没有标题就整块不出，不写"合规"这种没人能负责的话。
    listingCheck: product.title
      ? {
          notes: renderListingNotes({platform, title: product.title, today: asOf}),
          diagnosis: DIAGNOSIS_ORDER,
        }
      : null,
    competition,
    traffic,
    signals: signalsAll,
    patent,
    content,
    // 每单广告费（2026-12-02 补）：以前这里写死 null，报告只能写"广告费未提供"——可数据其实早取到了：
    // 主词的建议点击价（cpc）和购买转化率（purchaseCvr）就在 keywordRec 里，选品那一步一直拿它算广告闸。
    // 口径与选品的 adGate 一致：每单广告费 = 点击价 ÷ 转化率，假设每一单都靠广告带来（保守），自然单不花这笔钱。
    ads:
      traffic || adCost
        ? {
            ...(adCost ?? {adCostPerOrderUsd: null}),
            keywords: traffic?.adKeywords ?? null,
            note: traffic?.note ?? null,
          }
        : null,
    targetMonthlyProfitUsd: options.targetMonthlyProfitUsd ?? null,
    asOf,
  });
  return {
    dossier,
    demand,
    salesAttribution,
    monthlyPublished,
    childTrendRejected,
    buyerReviews,
    listingClaimEvidence,
    officialSales,
    imageSimilar,
    buyerQuestions,
    brandProfile,
    aiReport,
    financialInstructions,
    competition,
    signalsAll,
    demandEvidence,
    reviewThemes,
    patent,
    content,
    adCost,
  };
}
