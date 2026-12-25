// rules-viability-checks.mjs — 品级判定的分组检查（从 rules-viability.mjs 拆出，行为不变）
import {EARLY_GUARDRAILS, brandInTitle} from './rules-product.mjs';
import {AD_HEAVY_HINT, FEE_HEAVY_HINT, PREMIUM_HINT} from './rules-history.mjs';
import {ALWAYS_VETO_PRODUCT} from './rules-categories.mjs';
import {isMissing, nameRelevance, nameTokens, round} from './rules-data.mjs';
import {isKnownBrand} from '../../knowledge/known-brands.mjs';
import {
  designPatentRiskCue,
  giftSeasonalCue,
  looksAccessory,
  looksMultipack,
  lowReviewHighSales,
  petCategoryOf,
  vehicleFitCue,
} from './product-rules.mjs';

export function applyBasicChecks(row, {veto, narrow, regulated, reviewMax, sym}, {hard, pending, notes}) {
  if (veto.length) {
    // regulated 由卖家画像决定（seller-profile.mjs 的 selectionPolicyOf）：
    //   'block'   新手/小卖家盲扫：带电、儿童、食品、服装、大件、日抛整个不做（只找无认证轻小件）
    //   'pending' 卖家点名了这个品类，或中卖家没工厂：看得见，但只算待核，不算可做
    //   'note'    有工厂/自有品牌/授权：可以进推荐，要办认证的行业属性随品列出
    // IP 侵权与品牌型号品三种模式下都拦——这不是资质问题，是侵权问题。
    const hardVeto = veto.filter((v) => ALWAYS_VETO_PRODUCT.has(v));
    const softVeto = veto.filter((v) => !ALWAYS_VETO_PRODUCT.has(v));
    if (hardVeto.length) hard.push(`共识不能做：${hardVeto.join('、')}`);
    if (softVeto.length && regulated === 'block') hard.push(`共识不能做：${softVeto.join('、')}`);
    else if (softVeto.length && regulated === 'pending')
      pending.push(`当前画像下不推荐（${softVeto.join('、')}）：需要资质或不适合小卖家，有工厂/认证可声明后放开`);
    else if (softVeto.length) notes.push(`行业合规/运营提醒（需核资质与成本）：${softVeto.join('、')}`);
  }
  // 白牌不碰大牌（2026-12-02）：只排"已知大牌"，不是"有品牌就排"。
  // 一刀切会把通款也杀掉——实测 91 条全灭，连 KAMANINA 这种壳牌窗帘杆都没了。
  // 名单在 knowledge/known-brands.mjs，显式知识、可维护；不在名单的壳品牌照常进，报告里把品牌标出来。
  if (narrow.excludeBranded && isKnownBrand(row.brand)) {
    hard.push(`大牌（${String(row.brand).trim()}）：白牌不碰（商标风险）`);
  }
  const revMax = reviewMax ?? narrow.reviewMax;
  if (isMissing(row.salesMonthly)) pending.push('月销没采到');
  else if (row.salesMonthly < narrow.salesMin) hard.push(`月销 ${row.salesMonthly} 低于 ${narrow.salesMin}`);
  // 月销售额 = 售价 × 月销：跨价格带唯一能比的"这个品一个月做多少钱"
  // revenueMin 为 null = 不设月销售额线（非美元站点没有可比的口径）
  if (
    !isMissing(narrow.revenueMin) &&
    !isMissing(row.salesMonthly) &&
    !isMissing(row.price) &&
    row.salesMonthly * row.price < narrow.revenueMin
  ) {
    hard.push(`月销售额 ${sym}${Math.round(row.salesMonthly * row.price)} 低于 ${sym}${narrow.revenueMin}`);
  }
  if (isMissing(row.price)) pending.push('售价没采到');
  else if (
    (narrow.priceMin !== null && row.price < narrow.priceMin) ||
    (narrow.priceMax !== null && row.price > narrow.priceMax)
  ) {
    hard.push(`售价 ${sym}${round(row.price, 2)} 不在 ${narrow.priceMin ?? 0}–${narrow.priceMax ?? '不限'}`);
  }
  if (isMissing(row.reviewCount)) pending.push('评论数没采到');
  else if (row.reviewCount > revMax) hard.push(`评论 ${row.reviewCount} 超过 ${revMax}`);
  if (isMissing(row.star)) pending.push('评分没采到');
  else if (row.star < narrow.starMin) hard.push(`评分 ${row.star} 低于 ${narrow.starMin}`);
}

export function applyAdAndFeeChecks(input, {hard, pending, notes}) {
  const {adShareMax, adShareSoft, requireAdShare, marketAvgPrice} = input;
  const {marketMedianPrice, adCostPerOrder, mainKeyword, row} = input;
  const {narrow, adShare} = input;
  // requireAdShare=false：平台没有 CPC/转化率数据，广告费本来就判不了，不算「待核」
  // adShareSoft=true（默认；2026-12-02 修、2026-12-04 用户定调）：adShare 用的是整个类目搜索量最大的大词 CPC÷CVR 估算，
  // 对 $15–20 的轻小件大词广告费动辄占售价 80%+，当硬线一票判死会与低价预设形成数学无解（交集为空）。
  // 这条线只贴提醒、不拦路：品照常查详情、照常判可做，notes 里写"大词广告打不动，要靠长尾词或自然流"，adHeavy=true 供报告标出。
  // 12-02 到 12-04 之间是标"待核"：可待核的原因详情救不了，盲扫时这些品连详情都轮不到，新类目整批出货为 0。
  // 需要硬卡时显式传 adShareSoft: false。
  const refPrice =
    !isMissing(marketAvgPrice) && marketAvgPrice > 0
      ? marketAvgPrice
      : !isMissing(marketMedianPrice) && marketMedianPrice > 0
        ? marketMedianPrice
        : null;
  const refLabel = !isMissing(marketAvgPrice) && marketAvgPrice > 0 ? '类目均价' : '榜内中位价';
  // 类目泛大词判别（2026-12-03）：像 storage box（$20.91/单 > 均价 $19.74）或大词核心名词与本品标题零重合时，
  // 泛大词广告费不代表该细分品自己的长尾词成本，不能拿它一棍子把整个类目的细分好品全压死成待核。
  const keywordInflated = Boolean(refPrice && !isMissing(adCostPerOrder) && adCostPerOrder > refPrice * 0.65);
  const keywordUnrelated = Boolean(
    mainKeyword && nameTokens(mainKeyword).length > 0 && nameRelevance(mainKeyword, row.title).shared === 0,
  );
  const genericBroadAdTerm = keywordInflated || keywordUnrelated;

  // 大词广告费超线（自定线 adShareMax）：只记提醒，不进 pending、不进 hard
  let adHeavy = false;
  if (isMissing(adShare)) {
    if (requireAdShare) pending.push('广告费占售价比算不出');
  } else if (adShare > adShareMax) {
    adHeavy = true;
    if (adShareSoft === false) {
      hard.push(`每单广告费占售价 ${round(adShare * 100)}%，超过 ${round(adShareMax * 100)}%`);
    } else if (genericBroadAdTerm) {
      notes.push(
        `类目泛大词广告费偏高（占售价 ${round(adShare * 100)}%），本品属细分款，${AD_HEAVY_HINT}；深挖时按本品细分长尾词重算广告`,
      );
    } else {
      notes.push(`大词广告费占售价 ${round(adShare * 100)}%（超 ${round(adShareMax * 100)}%），${AD_HEAVY_HINT}`);
    }
  }
  // 履约费占售价（亚马逊是 FBA 配送费；别的平台由适配器给 fulfillmentFee）：数据来自单品详情
  // 只贴提醒、不当硬线（2026-12-04 用户定调）：小件的配送费有地板价，$20 左右的货占比天生到三成，
  // 以前当硬线一票否决，验证轮里又轻、在价格带内、评论少的品有一批全死在这一条（多数只超一点）。
  // 它该进"算账"（扣完成本还剩多少，以深挖的整账为准），不该在初筛拦路；预设的 fulfillmentShareMax 现在是提醒线
  const fulfillmentMax = narrow.fulfillmentShareMax ?? null;
  let feeHeavy = false;
  if (!isMissing(row.fulfillmentShare) && !isMissing(fulfillmentMax)) {
    if (row.fulfillmentShare > fulfillmentMax) {
      feeHeavy = true;
      notes.push(
        `履约费占售价 ${round(row.fulfillmentShare * 100)}%，超过 ${round(fulfillmentMax * 100)}%（${FEE_HEAVY_HINT}）`,
      );
    }
  } else if (row.detailLookedUp && row.platformFulfilled === false) {
    // 自发货没有平台履约费：白牌走平台履约要另算，算不出占比就照实写"没核"
    notes.push('不走平台履约（卖家自发），履约费没核，算不出占售价多少');
  } else if (row.detailLookedUp && isMissing(row.fulfillmentFee)) {
    notes.push('履约费没采到，算不出占售价多少');
  }
  return {adHeavy, feeHeavy, refPrice, refLabel, genericBroadAdTerm};
}

export function applyWeightAgeChecks(row, narrow, {hard, pending, notes}) {
  // 重量与最长边：默认只做"待核"（头程/仓储要单独算，不直接判死）；预设给了重量档就按档判硬线
  const weightKg = row.weightKg;
  const hasWeightBand = !isMissing(narrow.weightKgMin) || !isMissing(narrow.weightKgMax);
  if (hasWeightBand) {
    if (isMissing(weightKg)) pending.push('重量没采到，判不了轻小件/重大件');
    else if (
      (!isMissing(narrow.weightKgMin) && weightKg < narrow.weightKgMin) ||
      (!isMissing(narrow.weightKgMax) && weightKg > narrow.weightKgMax)
    ) {
      hard.push(`单件 ${round(weightKg, 2)}kg 不在 ${narrow.weightKgMin ?? 0}–${narrow.weightKgMax ?? '∞'}kg`);
    }
  } else if (!isMissing(weightKg) && weightKg > 2) pending.push(`单件 ${round(weightKg, 1)}kg，头程要单独核`);
  // 重量哨兵（2026-12-03）：慢食碗 0.018kg、碗类 18 克这种明显是解析错了；按"没采到"处理，别拿错数算轻小件
  if (!isMissing(weightKg) && weightKg > 0 && weightKg < 0.05) {
    pending.push(`重量 ${round(weightKg, 3)}kg 明显偏轻（像解析错），按没采到处理`);
  }
  if (!isMissing(row.maxSideCm) && row.maxSideCm > 50)
    pending.push(`最长边 ${round(row.maxSideCm)}cm，属大件，运费要单独核`);
  // 上架时长：默认只判"需求有没有被验证"（不足 3 个月是风险，超过 12 个月只记"不是新品"）；
  // 预设给了上架月数区间就按区间判硬线（跟卖要老品、趋势要新品）。
  // 2026-11-25 第三轮真跑校准：15–16 个月、评论 60 条、月销 220 的品被判"待核"太苛刻——老品 + 评论少 + 月销稳，恰恰是能进的品。
  const hasAgeBand = !isMissing(narrow.ageMonthsMin) || !isMissing(narrow.ageMonthsMax);
  if (!isMissing(row.ageMonths)) {
    if (hasAgeBand) {
      if (
        (!isMissing(narrow.ageMonthsMin) && row.ageMonths < narrow.ageMonthsMin) ||
        (!isMissing(narrow.ageMonthsMax) && row.ageMonths > narrow.ageMonthsMax)
      ) {
        hard.push(
          `上架 ${round(row.ageMonths)} 个月不在 ${narrow.ageMonthsMin ?? 0}–${narrow.ageMonthsMax ?? '∞'} 个月`,
        );
      }
    } else if (row.ageMonths < 2) pending.push(`上架 ${round(row.ageMonths)} 个月，需求还没验证`);
    else if (row.ageMonths < 3) {
      // 2–3 个月但已跑出 200+ 月销的强动销新品不再硬压待核，改为温和提示、留待深挖看走势
      if (!isMissing(row.salesMonthly) && row.salesMonthly >= 200) {
        notes.push(
          `上架 ${round(row.ageMonths)} 个月（新品期强动销 ${row.salesMonthly} 件/月），深挖时盯紧近两月稳定性`,
        );
      } else {
        pending.push(`上架 ${round(row.ageMonths)} 个月，需求还没验证`);
      }
    } else if (row.ageMonths > 12) notes.push(`上架 ${round(row.ageMonths)} 个月，不是新品（评论少说明还没被卷起来）`);
  } else if (hasAgeBand) pending.push('上架日期没采到，判不了新品/老品');
}

export function applyAccessoryHiddenChecks(row, narrow, rankKnown, {pending, notes}) {
  const vehCue = vehicleFitCue(row.title);
  if (vehCue) {
    pending.push(vehCue.reason);
  } else {
    if (row.tag?.isPartOrAccessory === true) pending.push('本地模型判断是配件');
    if (looksAccessory(row.title)) pending.push('标题像配件/替换件');
  }
  // 多件装只影响"整包价 vs 单件价"的算法，不影响能不能做（杯垫本来就是 4 件一套卖的）
  if (row.tag?.isMultipack === true || looksMultipack(row.title)) notes.push('多件装，整包价不能直接跟单件比');
  // 往轮已选只影响排序和信息，不降级判定：能做就是能做，只是这一轮排在没选过的后面
  if (row.seenBefore)
    notes.push(`往轮已选（${row.seenBefore.firstDay ?? '未知日期'}，第 ${row.seenBefore.times ?? 1} 次）`);
  // rankKnown=false：平台不给子类目名次，"未进 Top100"这一半判不了，只按评论数判
  const hidden = lowReviewHighSales(row, {requireRank: narrow.requireRank !== false && rankKnown});
  if (hidden.pass === true)
    notes.push(
      rankKnown && narrow.requireRank !== false
        ? '低评高销（评论少、未进 Top100）'
        : '评论少（平台不给子类目名次，"未进 Top100"没判）',
    );
  else if (hidden.reason) notes.push(hidden.reason);
  return hidden;
}

export function applyPremiumChecks(
  {row, refPrice, refLabel, adCostPerOrder, marketReferralPct, siteCountry, sym},
  {notes},
) {
  // ── 0 积分早筛防坑（2026-12-02，不删品，均为自定预警线）──
  // 1) 高溢价：只贴提醒、不降待核（2026-12-04 用户定调）。演变：最早"售价 ≥ 类目正常价 ×1.6"直接降待核，
  //    隐赚榜的品（天生卖得比同行贵）全被标成待核；2026-12-03 放宽成"先算白牌退路，还剩钱才算加分"；
  //    验证轮里又轻、在价格带内、评论少的品还是有一批被"先核靠什么卖高价"压成待核，所以现在一律只提醒。
  //    白牌退路照样算给用户看（扣佣金 + 实测履约 + 主词广告后还剩多少），算不出就照实写算不出。
  const premiumRatio = refPrice && !isMissing(row.price) && row.price > 0 ? round(row.price / refPrice, 2) : null;
  let whiteLabelHardLeft = null;
  const canCheckFallback =
    refPrice &&
    premiumRatio !== null &&
    premiumRatio >= EARLY_GUARDRAILS.fallbackCheckRatio &&
    !isMissing(adCostPerOrder) &&
    !isMissing(row.fulfillmentFee);
  if (canCheckFallback) {
    const refPct = !isMissing(marketReferralPct) ? marketReferralPct : 15;
    whiteLabelHardLeft = round(refPrice - refPrice * (refPct / 100) - row.fulfillmentFee - adCostPerOrder, 2);
  }
  // premium = 这个品"卖得比同类贵一截"或"按类目正常价卖会倒贴"：只提醒，行上带标记供排序和报告用
  let premium = false;
  if (premiumRatio !== null && premiumRatio >= EARLY_GUARDRAILS.premiumPriceRatio) {
    premium = true;
    const brand = String(row.brand ?? '').trim();
    const isLocal = Boolean(
      siteCountry && row.sellerCountry && String(row.sellerCountry).toUpperCase() === String(siteCountry).toUpperCase(),
    );
    const brandCue =
      brand && (isLocal || brandInTitle(brand, row.title))
        ? `（${isLocal ? '本土店' : '标题带品牌'}「${brand}」，深挖前先搜是不是网红/独立站品牌）`
        : '';
    const head = `售价 ${sym}${round(row.price, 2)} 是${refLabel} ${sym}${round(refPrice, 2)} 的 ${round(premiumRatio, 1)} 倍`;
    if (whiteLabelHardLeft !== null && whiteLabelHardLeft > 0) {
      notes.push(
        `${head}；按${refLabel}算白牌退路还剩 ${sym}${whiteLabelHardLeft}（扣佣金/履约/主词广告后），溢价算加分，来源仍要核${brandCue}`,
      );
    } else {
      notes.push(`${head}：${PREMIUM_HINT}（网红/品牌/套装？），白牌可能卖不到这个价${brandCue}`);
    }
  }
  return {premiumRatio, whiteLabelHardLeft, premium};
}

export function applyRedOceanChecks({marketAvgReviews, marketNewSharePct}, {pending, notes}) {
  // 2) 死红海类目传导：超级红海（≥4500 评）或高评死水（≥2500 评且近 3 月新品占比 0%），单品看着好也不能直接标"可做"；
  //    2026-12-03 实证校准：美站正常日常类目 Top100 近 3 月新品占比中位数仅 0.67%，≤1% 但有新品或评论未过 2500 的日常类目只记温和提示不强杀
  if (!isMissing(marketAvgReviews) && marketAvgReviews >= EARLY_GUARDRAILS.redOceanAvgReviews) {
    const newPart =
      !isMissing(marketNewSharePct) && marketNewSharePct <= EARLY_GUARDRAILS.redOceanNewSharePct
        ? `、近 3 个月新品占比仅 ${round(marketNewSharePct, 1)}%`
        : '';
    pending.push(
      `所在类目是红海（平均评论 ${round(marketAvgReviews, 0)} 条${newPart}），单品看着好也要先核它靠什么活下来`,
    );
  } else if (
    !isMissing(marketNewSharePct) &&
    marketNewSharePct <= EARLY_GUARDRAILS.extremeLowNewSharePct &&
    !isMissing(marketAvgReviews) &&
    marketAvgReviews >= EARLY_GUARDRAILS.deadWaterAvgReviews
  ) {
    pending.push(
      `所在类目平均评论 ${round(marketAvgReviews, 0)} 条且近 3 个月新品占比 ${round(marketNewSharePct, 1)}%，老链接偏固化，先核对标靠什么出单`,
    );
  } else if (!isMissing(marketNewSharePct) && marketNewSharePct <= 1) {
    notes.push(
      `类目 Top100 近 3 个月新品占比 ${round(marketNewSharePct, 1)}%（美站日常类目常态偏低，腰部新品看实测在售评论与月销）`,
    );
  }
}

export function applyWhiteLabelPressure(
  {row, refPrice, refLabel, whiteLabelHardLeft, genericBroadAdTerm, adCostPerOrder, sym},
  {notes},
) {
  // 3) 白牌退路压力测试：拿市场正常价扣掉三大必扣费（佣金 + 实测履约 + 主词广告），
  //    连拿货、头程、关税、退货都还没算就已经亏穿 → 只提醒（2026-12-04 用户定调，以前降待核），下单前先把整账算清
  if (whiteLabelHardLeft !== null) {
    if (whiteLabelHardLeft <= 0) {
      if (genericBroadAdTerm) {
        notes.push(
          `类目泛大词广告费 ${sym}${round(adCostPerOrder, 2)} 虚高，暂不拿它算白牌退路倒贴，深挖时按本品细分词重核`,
        );
      } else {
        notes.push(
          `按${refLabel} ${sym}${round(refPrice, 2)} 算白牌退路：光佣金 + 履约费 ${sym}${round(row.fulfillmentFee, 2)} + 主词广告 ${sym}${round(adCostPerOrder, 2)} 就已倒贴 ${sym}${round(-whiteLabelHardLeft, 2)}（卖不到高价会直接亏穿；${PREMIUM_HINT}，下单前先把整账算清）`,
        );
      }
    } else if (whiteLabelHardLeft < refPrice * 0.15) {
      notes.push(
        `按${refLabel} ${sym}${round(refPrice, 2)} 算白牌退路：扣佣金/履约/主词广告后仅剩 ${sym}${whiteLabelHardLeft} 覆盖货款头程利润，空间很薄`,
      );
    }
  }
  return whiteLabelHardLeft !== null && whiteLabelHardLeft <= 0;
}

export function applySeasonalityAndCueChecks(
  {row, allowSeasonal, productSeasonality, marketSeasonality},
  {pending, notes},
) {
  // 4) 季节脉冲与到仓撞淡季早筛（2026-12-03 补，0 额外调用）：
  //    除了 12 月类目/单品趋势，还直接用 product_search 自带的 yearly_sales_volume 做 0 积分单品年销脉冲防线
  if (!allowSeasonal) {
    if (productSeasonality?.ok && productSeasonality.level === 'pulse') {
      const arrivalPart = productSeasonality.arrival?.missesPeak ? `；${productSeasonality.arrival.note}` : '';
      pending.push(
        `单品属强季节脉冲（峰值 ${productSeasonality.peak.sales} 件是淡季中位 ${productSeasonality.offSeasonMedian} 件的 ${productSeasonality.peakToOffRatio} 倍，一年有 ${productSeasonality.dormantMonths} 个月近乎休眠${arrivalPart}），不适合当全年稳态款`,
      );
    } else if (
      !isMissing(row.ageMonths) &&
      row.ageMonths >= 10 &&
      !isMissing(row.salesYearly) &&
      row.salesYearly > 0 &&
      !isMissing(row.salesMonthly) &&
      row.salesMonthly >= 50
    ) {
      const avgMonthlyYear = row.salesYearly / 12;
      if (avgMonthlyYear > 0 && row.salesMonthly / avgMonthlyYear >= 3.5) {
        pending.push(
          `单品疑似旺季脉冲（当前月销 ${row.salesMonthly} 件是全年均值 ${round(avgMonthlyYear, 0)} 件/月的 ${round(row.salesMonthly / avgMonthlyYear, 1)} 倍），深挖前先核全年淡季月销`,
        );
      }
    }
    if (
      marketSeasonality?.ok &&
      (marketSeasonality.level === 'pulse' ||
        (marketSeasonality.level === 'seasonal' && marketSeasonality.arrival?.missesPeak))
    ) {
      const arrivalPart = marketSeasonality.arrival?.missesPeak
        ? `；现在下单预计 ${marketSeasonality.arrival.arrivalMonth} 月到仓将落入淡季（历史 ${marketSeasonality.arrival.windowMonths.join('/')} 月月均仅 ${marketSeasonality.arrival.arrivalAvg}）`
        : '';
      pending.push(
        `所在类目有明显季节波动（峰谷比 ${marketSeasonality.peakToOffRatio} 倍，旺季集中在 ${(marketSeasonality.peakMonths ?? []).join('/')} 月${arrivalPart}），先核单品淡季是否能稳出单`,
      );
    } else if (marketSeasonality?.ok && marketSeasonality.level === 'seasonal') {
      notes.push(
        `所在类目有季节波动（峰谷比 ${marketSeasonality.peakToOffRatio} 倍，旺季 ${(marketSeasonality.peakMonths ?? []).join('/')} 月），注意按旺季前 2 个月备货节奏`,
      );
    }
  }

  // 5) 造型外观专利 + 礼品向早筛（2026-12-03 补，0 额外调用）
  const shapeCue = designPatentRiskCue(row.title, {petCategory: petCategoryOf(row)});
  if (shapeCue) pending.push(shapeCue.reason);
  const giftCue = giftSeasonalCue(row.title);
  if (giftCue && !allowSeasonal) {
    if (marketSeasonality?.ok && marketSeasonality.level === 'steady') notes.push(giftCue.reason);
    else pending.push(giftCue.reason);
  }
}
