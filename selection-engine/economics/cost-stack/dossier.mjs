// economics/cost-stack/dossier.mjs — buildDossier（从 cost-stack.mjs 拆出，行为不变）
import {CURRENCY_SYMBOL} from '../../platforms/core/schema.mjs';
import {SELECTION_LINES} from '../../knowledge/thresholds.mjs';
import {COST_LABELS, dayText, num, productsAreMtd, round1, round2} from './shared.mjs';
import {buildCostLines} from './dossier-cost-lines.mjs';

function addCheck(checks, id, label, status, detail) {
  checks.push({id, label, status, detail});
}

function buildDossierBaseChecks({
  accountModel,
  costLines,
  price,
  sym,
  grossProfit,
  grossMarginPct,
  fbaSharePct,
  fulfillmentLine,
  lines,
  demand,
  competition,
  patent,
}) {
  // ---- 判定 ----
  // 关键成本行（货款 / 关税 / 头程 / 佣金 / 履约）缺任何一项，"售价 − 已知成本"就不是毛利，判定只能记待核。
  // 关税绝不能被当成 0：不找到税号不等于免税（2026-12-17 B09ZKCFTJ7 缺税仍标 complete 的反例）。
  // Temu 全托管供货价账（2026-12-09）没有履约这一行（跨境段归平台）：关键行只看货款 / 国内段运费 / 平台扣点
  const criticalKeys =
    accountModel === 'temu-supply'
      ? ['goods', 'freight', 'referral']
      : ['goods', 'duty', 'freight', 'referral', 'fulfillment'];
  const criticalMissing = criticalKeys.filter((k) => !costLines.some((l) => l.key === k));
  const complete = price !== null && criticalMissing.length === 0;
  const checks = [];
  addCheck(
    checks,
    'margin',
    '毛利为正',
    !complete ? 'unknown' : grossProfit > 0 ? 'pass' : 'fail',
    !complete
      ? `成本行不全（缺${criticalMissing.map((k) => COST_LABELS[k]).join('、')}）：售价 − 已知成本 = ${sym}${grossProfit}，不是毛利`
      : `毛利 ${sym}${grossProfit}（${grossMarginPct}%）`,
  );
  // 供货价账里没有履约费、也不该拿"占供货价几成"去卡它：这一条不判
  if (accountModel !== 'temu-supply') {
    addCheck(
      checks,
      'fba-share',
      `履约费占售价 ≤${SELECTION_LINES.fulfillmentShareMaxPct}%`,
      fbaSharePct === null ? 'unknown' : fbaSharePct <= SELECTION_LINES.fulfillmentShareMaxPct ? 'pass' : 'fail',
      fbaSharePct === null ? '缺履约费或售价' : `履约费 ${sym}${fulfillmentLine.usd} 占 ${fbaSharePct}%`,
    );
  }
  // 供货价账里卖家不出进口关税（跨境段归平台）：这一条不判
  if (accountModel !== 'temu-supply')
    addCheck(
      checks,
      'duty',
      '关税已按税号计',
      lines.duty?.usd !== undefined && lines.duty?.usd !== null ? 'pass' : 'unknown',
      lines.duty?.basis ?? '未提供税号：按未计处理（不是免税）',
    );
  addCheck(
    checks,
    'sales-caliber',
    '月销口径可当完整月',
    demand?.ok && demand.avg3FullMonths ? 'pass' : 'unknown',
    demand?.caliberLabel ?? '没有趋势数据',
  );
  addCheck(
    checks,
    'competition',
    '同款已盘',
    competition?.ok ? 'pass' : 'unknown',
    competition?.ok ? `${competition.sameStyleCount} 个同款，最高评论 ${competition.maxReviews ?? '?'}` : '未盘同款',
  );
  // 专利：有未过期命中 = 没核清之前不能做（与选品"停止条件"同一条线）；其余等级/没查到都记待核
  const patentLevel = patent?.riskLevel ?? null;
  addCheck(
    checks,
    'patent',
    '专利检索无未过期命中',
    patentLevel === 'high' ? 'fail' : patentLevel === 'low' ? 'pass' : 'unknown',
    // 没查就是没查（没给关键词，或加了 --no-patent）："无命中只代表没查到"说的是查过没查到，套不到这里
    patent
      ? (patent.reason ?? `风险等级 ${patentLevel ?? '未知'}`)
      : '没查专利（没给关键词，或加了 --no-patent）："没查"不等于"没风险"',
  );
  return {criticalMissing, complete, checks};
}

function appendSeasonChecks(checks, season) {
  if (season) {
    if (season.level === 'pulse' && (season.arrival?.missesPeak || season.dormantMonths >= 5)) {
      addCheck(
        checks,
        'seasonality',
        '全年稳态与到仓时机',
        'fail',
        `强季节脉冲（峰值 ${season.peak.period} ${season.peak.sales} 件是淡季中位 ${season.offSeasonMedian} 件的 ${season.peakToOffRatio} 倍，一年有 ${season.dormantMonths} 个月近乎休眠${season.arrival?.missesPeak ? `；${season.arrival.note}` : ''}），不适合当全年款压货`,
      );
    } else if (season.level !== 'steady' || season.arrival?.missesPeak) {
      addCheck(
        checks,
        'seasonality',
        '全年稳态与到仓时机',
        'unknown',
        `明显季节波动（峰谷比 ${season.peakToOffRatio} 倍，旺季 ${(season.peakMonths ?? []).join('/')} 月${season.arrival?.missesPeak ? `；${season.arrival.note}` : ''}），须按淡旺季节奏备货`,
      );
    } else {
      addCheck(
        checks,
        'seasonality',
        '全年稳态与到仓时机',
        'pass',
        `全年较平稳（峰值是淡季中位的 ${season.peakToOffRatio} 倍）`,
      );
    }
  }
}

function appendProfitScaleChecks(
  checks,
  {
    complete,
    netProfitAfterAd,
    sym,
    grossProfit,
    adCostNum,
    targetMonthly,
    monthlyProfit,
    season,
    steadySalesUsed,
    monthlySalesUsed,
    offSeasonSalesUsed,
  },
) {
  if (complete && netProfitAfterAd !== null && netProfitAfterAd <= 0) {
    addCheck(
      checks,
      'profit-scale',
      '扣广告后盈利盘子',
      'fail',
      `扣广告后一件倒贴 ${sym}${round2(-netProfitAfterAd)}（毛利 ${sym}${grossProfit} − 每单广告 ${sym}${adCostNum}），广告打一单亏一单`,
    );
  } else if (targetMonthly !== null && targetMonthly > 0 && complete) {
    if (!monthlyProfit) {
      addCheck(checks, 'profit-scale', `月赚目标 ≥${sym}${targetMonthly}`, 'unknown', '缺月销数据，算不出月赚盘子');
    } else {
      const fullRef = monthlyProfit.steadyFullAdUsd;
      const halfRef = monthlyProfit.steadyHalfAdUsd ?? monthlyProfit.grossMonthlyUsd;
      const salesNote =
        season?.level === 'pulse'
          ? `按全年中位月销 ${steadySalesUsed} 件（旺季近 3 月均值 ${monthlySalesUsed} 件，淡季仅 ${offSeasonSalesUsed} 件）`
          : `按月销 ${monthlySalesUsed} 件`;
      if (halfRef !== null && halfRef < targetMonthly) {
        addCheck(
          checks,
          'profit-scale',
          `月赚目标 ≥${sym}${targetMonthly}`,
          'fail',
          `${salesNote}：全广告月赚 ${fullRef !== null ? `${sym}${fullRef}` : '缺'}，就算拉到一半自然单也仅 ${sym}${halfRef}，撑不起 ${sym}${targetMonthly}/月目标`,
        );
      } else if (fullRef !== null && fullRef < targetMonthly) {
        addCheck(
          checks,
          'profit-scale',
          `月赚目标 ≥${sym}${targetMonthly}`,
          'unknown',
          `${salesNote}：全广告月赚 ${sym}${fullRef}（低于目标 ${sym}${targetMonthly}），必须把自然单拉到一半以上（月赚 ${sym}${halfRef}）才够格`,
        );
      } else {
        addCheck(
          checks,
          'profit-scale',
          `月赚目标 ≥${sym}${targetMonthly}`,
          'pass',
          `${salesNote}：全广告月赚 ${fullRef !== null ? `${sym}${fullRef}` : `${sym}${halfRef}`}，够得着 ${sym}${targetMonthly}/月目标`,
        );
      }
    }
  }
}

function buildDossierCaveats({unit, demand, lines, accountModel, accountNote, platform, warnings, caveats}) {
  if (!unit?.itemsPerPackage || unit.itemsPerPackage === 1) {
    warnings.push('按一件/组算；如果 listing 是多件装，采购成本会低算，需用商品属性确认件数');
  }
  if (productsAreMtd(demand)) caveats.push('月销用的是平台"本月至今"字段，不能当完整月；结论里要写清口径');
  if (!lines.duty && accountModel !== 'temu-supply') caveats.push('关税未计：毛利是税前口径，不能直接当到手利润');
  // 账的口径句（Temu 全托管供货价账，2026-12-09）：表里的"售价"是供货价，没扣的项原样列出
  for (const n of [].concat(accountNote ?? [])) caveats.push(n);
  if (lines.fulfillment?.source !== 'official' && platform === 'amazon')
    caveats.push('FBA 配送费不是按官方体积重规则算的（缺包装尺寸或走了近似表）');
  caveats.push('平台费率/头程单价里标 config 的是我们的假设，不是平台实测；标 unknown 的是没查到');
}

/**
 * 拼装单品档案（纯函数）。
 *
 * @param {object} p
 * @param {string} p.platform amazon|tiktok|shopee|walmart|temu
 * @param {object} p.product {id|asin, title, price, currency, url, seller, launchedAt}
 * @param {object} [p.unit] {itemsPerPackage, packageWeightKg, dimsCm, quoteBasis, note}
 * @param {object} p.lines 成本行：{goods|duty|freight|returns|ad:{usd,source,basis}, referral|affiliate:{pct,source,basis}}
 * @param {object} [p.demand] sales-caliber 输出（salesCaliber(...)）+ 可选 reviews/rating
 * @param {object} [p.competition] scanCompetitors 输出
 * @param {object} [p.traffic] analyzeTrafficTerms 输出
 * @param {object} [p.ads] 广告证据 {adCostPerOrderUsd, keywords, note}
 * @param {string|Date} [p.asOf]
 */
export function buildDossier({
  accountModel = null,
  accountNote = null,
  platform = 'amazon',
  product = {},
  unit = {},
  lines = {},
  demand = null,
  demandEvidence = null,
  listingCheck = null,
  competition = null,
  traffic = null,
  ads = null,
  signals = null,
  patent = null,
  content = null,
  targetMonthlyProfitUsd = null,
  supplyEstimate = null,
  rivalMonthly = null,
  asOf = null,
  fx = null,
} = {}) {
  const currency = product.currency ?? 'USD';
  const sym = CURRENCY_SYMBOL[currency] ?? currency ?? '$';
  const price = num(product.price);
  const unknowns = [];
  const warnings = [];
  const caveats = [];

  const costLines = buildCostLines({lines, price, ads, unknowns});

  const totalCost = round2(costLines.reduce((s, l) => s + l.usd, 0));
  const grossProfit = price !== null ? round2(price - totalCost) : null;
  const grossMarginPct = price ? round1((grossProfit / price) * 100) : null;
  const fulfillmentLine = costLines.find((l) => l.key === 'fulfillment');
  const fbaSharePct = price && fulfillmentLine ? round1((fulfillmentLine.usd / price) * 100) : null;

  const {criticalMissing, complete, checks} = buildDossierBaseChecks({
    accountModel,
    costLines,
    price,
    sym,
    grossProfit,
    grossMarginPct,
    fbaSharePct,
    fulfillmentLine,
    lines,
    demand,
    competition,
    patent,
  });

  // 扣广告后净利 + 月赚盘子（2026-12-03 补：不能只看"毛利>0"，要看扣广告后一件剩多少、乘稳态月销够不够撑起目标）
  const adCostInLines = costLines.some((l) => l.key === 'ad');
  const adCostNum = adCostInLines ? null : num(ads?.adCostPerOrderUsd);
  const netProfitAfterAd =
    !complete || grossProfit === null
      ? null
      : adCostInLines
        ? grossProfit
        : adCostNum !== null
          ? round2(grossProfit - adCostNum)
          : null;
  const halfAdPerUnit =
    !complete || grossProfit === null ? null : adCostNum !== null ? round2(grossProfit - adCostNum * 0.5) : null;
  const season = demand?.seasonality?.ok ? demand.seasonality : null;
  const monthlySalesUsed = num(demand?.recommendedMonthlySales) ?? num(demand?.latestFullMonth?.sales);
  const steadySalesUsed = season?.level === 'pulse' ? num(season.yearMedian) : monthlySalesUsed;
  const offSeasonSalesUsed = season?.level === 'pulse' ? num(season.offSeasonMedian) : null;
  const monthlyProfit =
    complete && monthlySalesUsed !== null && grossProfit !== null
      ? {
          monthlySalesUsed,
          steadySalesUsed,
          offSeasonSalesUsed,
          grossMonthlyUsd: round2(grossProfit * monthlySalesUsed),
          fullAdUsd: netProfitAfterAd !== null ? round2(netProfitAfterAd * monthlySalesUsed) : null,
          halfAdUsd: halfAdPerUnit !== null ? round2(halfAdPerUnit * monthlySalesUsed) : null,
          steadyFullAdUsd:
            netProfitAfterAd !== null && steadySalesUsed !== null ? round2(netProfitAfterAd * steadySalesUsed) : null,
          steadyHalfAdUsd:
            halfAdPerUnit !== null && steadySalesUsed !== null ? round2(halfAdPerUnit * steadySalesUsed) : null,
          offSeasonFullAdUsd:
            netProfitAfterAd !== null && offSeasonSalesUsed !== null
              ? round2(netProfitAfterAd * offSeasonSalesUsed)
              : null,
          offSeasonHalfAdUsd:
            halfAdPerUnit !== null && offSeasonSalesUsed !== null ? round2(halfAdPerUnit * offSeasonSalesUsed) : null,
          targetUsd: num(targetMonthlyProfitUsd),
        }
      : null;

  // 季节脉冲与到仓时机判定（只有完整月 ≥9 个时才入表，缺数据不瞎判）
  appendSeasonChecks(checks, season);

  // 扣广告后净利 / 月赚盘子门槛
  const targetMonthly = num(targetMonthlyProfitUsd);

  appendProfitScaleChecks(checks, {
    complete,
    netProfitAfterAd,
    sym,
    grossProfit,
    adCostNum,
    targetMonthly,
    monthlyProfit,
    season,
    steadySalesUsed,
    monthlySalesUsed,
    offSeasonSalesUsed,
  });

  const gate = checks.some((c) => c.status === 'fail')
    ? 'fail'
    : checks.some((c) => c.status === 'unknown')
      ? 'review'
      : 'pass';

  buildDossierCaveats({unit, demand, lines, accountModel, accountNote, platform, warnings, caveats});

  return {
    ok: complete,
    missing: criticalMissing,
    platform,
    asOf: dayText(asOf),
    accountModel,
    product: {
      id: product.id ?? product.asin ?? null,
      title: product.title ?? null,
      url: product.url ?? null,
      seller: product.seller ?? null,
      launchedAt: product.launchedAt ?? null,
      currency,
      price,
    },
    unit: {
      itemsPerPackage: unit?.itemsPerPackage ?? null,
      pricePerPiece: price !== null && unit?.itemsPerPackage ? round2(price / unit.itemsPerPackage) : null,
      packageWeightKg: unit?.packageWeightKg ?? null,
      dimsCm: unit?.dimsCm ?? null,
      quoteBasis: unit?.quoteBasis ?? null,
      note: unit?.note ?? null,
    },
    costLines,
    // 这份账算的时候用的汇率（2026-12-11）：{cnyPerUsd, source, date, live}。
    // 存它不是为了写"历史口径"，是为了让"按今天的汇率重渲染"有据可查（refx）。
    fx: fx ?? null,
    // 同月对比（2026-12-10 补）：它自己 vs 同款 vs 整类目
    rivalMonthly,
    // 同款报价拿不到时的参考价（2026-12-10）：只渲染一行提示，不参与合计、不影响判定
    supplyEstimate,
    totals: {
      price,
      // 成本行是否齐全：不齐全时 grossProfit 只是"售价 − 已知成本"，报告里不能叫毛利
      complete,
      totalCost,
      grossProfit,
      grossMarginPct,
      fbaSharePct,
      breakEvenAcosPct: grossProfit !== null && price ? round1((grossProfit / price) * 100) : null,
      // 扣广告后：广告费没算出来就是 null（不能拿毛利顶替——2026-12-02 以前 null 被当成 0，"扣广告后"等于毛利）。
      // lines.ad 已经进了成本行的，毛利本身就扣过广告，直接沿用。
      netProfitAfterAd,
      monthlyProfit,
    },
    demand,
    demandEvidence,
    listingCheck,
    competition,
    traffic,
    signals,
    patent,
    content,
    ads,
    checks,
    gate,
    unknowns: [...new Set(unknowns)],
    warnings,
    caveats,
  };
}
