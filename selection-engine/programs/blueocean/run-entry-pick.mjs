// run-entry-pick.mjs — 蓝海入口：单品候选生成 pick（信号/余量/凭证转移/入池；从 blueocean.mjs 拆出，行为不变）
import {entrySoftGateHits, ageRankLimit} from './entry-policy.mjs';
import {extractMainKeywordShare} from './insight-notes.mjs';

export function finishEntryCandidate(ctx, es, m, p, st, env) {
  const {
    SITE,
    PATENT_COUNTRY,
    AD_GATE_ON,
    AD_SHARE_MAX,
    FEE_SHARE_MAX,
    P_REVIEW_MAX,
    P_SALES_MIN,
    P_SALES_MAX,
    P_AGE_MAX_MONTHS,
    P_PRICE_MIN,
    P_PRICE_MAX,
    P_RATING_MIN,
    POLICY,
    seenBefore,
    productRiskOf,
    PRODUCT_SIGNAL_LINES,
    headWords,
    patentCountriesFor,
    ageMonthsOf,
    marginUnder,
    marginBand,
    marginOver,
    rankOf,
    weakestOf,
    transferEntryGate,
    log,
    num,
  } = ctx;
  const {isExplore, rowSig, detailSig, effectiveSales} = env;
  const {salesChild, costPct, cert, sense} = env;
  const {softWarnings, sameGoods, adSharePct, adKeyword} = env;
  const {adBasis, season, trendSig, trendPoints = null} = env;
  const {lifeAvg, econ, weightSource = null, productFacts = p.productFacts ?? null} = env;
  const {adShareSource = null} = env;
  // 单品风险标签（2026-12-11 补）：buybox 是亚马逊、跟卖多、变体多、原价虚高、卖得比均价贵太多。
  // 全部是自定线；只做"沉底 + 贴标签"，不硬砍。详情字段比榜上行更准，覆盖榜上那一份。
  const mergedSignals = {...rowSig, ...(detailSig ?? {}), monthlyPerLifeMonth: lifeAvg};
  const signalCheck = productRiskOf(mergedSignals, PRODUCT_SIGNAL_LINES);
  // 2026-12-19：软门槛只打标签（画像入口策略允许放宽时），进 softWarnings / 排序扣分，不淘汰
  const softGateHits = entrySoftGateHits(
    {
      price: num(p.price),
      ageMonths: ageMonthsOf(p.online_date),
      sales: effectiveSales,
      variationCount: mergedSignals.variationCount,
      certification: cert,
    },
    POLICY ?? {},
  );
  if (softGateHits.length) softWarnings.push(...softGateHits);
  // 2026-12-23 用户确认：月销 >3000 不再自动淘汰，只打标签交竞争结构分析（阶段 3）；排序等级：≥300 优先、100–299 有效需求
  const salesNumTier =
    effectiveSales === null || effectiveSales === undefined || effectiveSales === '' ? NaN : Number(effectiveSales);
  const salesOverHot = Number.isFinite(salesNumTier) && salesNumTier > 3000;
  if (salesOverHot) softWarnings.push(`月销 ${salesNumTier} > 3000：超常见爆款线（不再自动淘汰，待竞争结构分析）`);
  const salesTier = !Number.isFinite(salesNumTier)
    ? null
    : salesNumTier >= 300
      ? 'priority'
      : salesNumTier >= 100
        ? 'watch'
        : 'low';
  // 专利（2026-12-10 用户定调，采纳"命中数不等于风险"）：只当独立风险维度，**不砍、不混进最弱项**。
  // 命中多说明这个词搜出来的资料多，不说明有覆盖本品的有效专利；命中少也不代表干净。
  // 所以：≥ --patent-dense-max 的**沉底**并标"专利待核"，其余照常；一条都不砍。
  // 关键词专利不在这里查（2026-12-11 第二阶段移出）：检索 60 + 3 件状态 450，
  // 扫 100 多个品会把预算吃光；挪到候选池的批次阶段，只给进池的品花钱。
  const patentWord = headWords(String(p.title ?? ''), {brand: p.brand ?? null, maxWords: 5}).join(' ');
  const patentCountries = PATENT_COUNTRY.length ? PATENT_COUNTRY : patentCountriesFor(SITE);
  // 这几个字段留给报告；批次阶段查到后再覆盖
  const patentHits = null;
  const patentDense = false;
  const patentRelevant = false;
  const patentFlagged = false;
  const patentSample = null;
  const patentRisk = null;
  // 每个品的"离每道线的余量"（2026-12-10 用户定调）：排序用，不改变谁进谁出
  const pickMargins = [
    {name: '评论', value: marginUnder(p.rating_count, P_REVIEW_MAX)},
    {
      name: '月销带',
      // 2026-12-23：月销不设上限（P_SALES_MAX=null）时只看下限余量，不再整条判不了
      value:
        P_SALES_MAX === null || P_SALES_MAX === undefined
          ? marginOver(effectiveSales, P_SALES_MIN)
          : marginBand(effectiveSales, P_SALES_MIN, P_SALES_MAX),
    },
    {name: '售价带', value: marginBand(p.price, P_PRICE_MIN, P_PRICE_MAX)},
    {name: '上架', value: marginUnder(ageMonthsOf(p.online_date), ageRankLimit(P_AGE_MAX_MONTHS))},
    {name: '评分', value: marginOver(p.ratings, P_RATING_MIN)},
    {name: '运费', value: marginUnder(costPct, FEE_SHARE_MAX)},
    {name: '广告', value: AD_GATE_ON ? marginUnder(adSharePct, AD_SHARE_MAX) : null},
    {name: '单品季节', value: season?.ok && season.ratio ? marginUnder(season.ratio, 5) : null},
  ];
  // 月销额双轨（2026-12-23 阶段 1，用户确认）：接口原值（revenueRaw）与推算值（revenueDerived = 实际月销 × 售价）分开存，
  // 推算值不得覆盖原值；多子体改判后 sales 已是代表子体月销，推算值随之重算，不再沿用榜行旧值。
  const priceNum = num(p.price);
  // 缺月销（软门槛路径可为 null）不能 Number(null)→0  pretending 真零
  const salesNum =
    effectiveSales === null || effectiveSales === undefined || effectiveSales === '' ? null : num(effectiveSales);
  const revenueRaw = num(p.monthly_sales_amount);
  const revenueDerived =
    Number.isFinite(salesNum) && Number.isFinite(priceNum) && priceNum > 0
      ? Math.round(salesNum * priceNum * 100) / 100
      : null;
  const revenue = revenueDerived !== null ? revenueDerived : revenueRaw;
  const revenueBasis = revenueDerived !== null ? 'sales_x_price' : revenueRaw !== null ? 'listing_row' : null;
  const revenueDiffPct =
    revenueDerived !== null && revenueRaw !== null && revenueRaw > 0
      ? Math.round((Math.abs(revenueDerived - revenueRaw) / revenueRaw) * 1000) / 10
      : null;
  const pick = {
    asin: p.asin,
    title: p.title,
    brand: p.brand,
    price: priceNum,
    // 多子体候选的 sales 是代表子体（最高月销）的月销，salesChild 记来源；单子体仍是榜单行月销
    sales: effectiveSales,
    salesChild,
    salesFrom: salesChild ? 'variation_sales_trend' : 'listing_row',
    revenue,
    revenueRaw,
    revenueDerived,
    revenueBasis,
    revenueDiffPct,
    salesTier,
    salesOverHot,
    reviews: num(p.rating_count),
    star: num(p.ratings),
    onlineDate: p.online_date,
    ageMonths: ageMonthsOf(p.online_date),
    market: m.name,
    direction: p.__dir ?? null,
    marketNodeId: m.nodeId,
    trendYoy: m.trend?.yoy,
    top3Share: m.top3ProductShare,
    headroomPct: m.headroomPct,
    headroomTier: m.headroomTier,
    seasonRatio: season?.ok ? season.ratio : null,
    costPct,
    econPrecheck: econ ?? null,
    rank: rankOf(pickMargins),
    weakest: weakestOf(pickMargins),
    margins: pickMargins,
    adSharePct,
    adKeyword,
    adBasis,
    // 主力词前 3 点击/转化份额（仅报告展示，2026-12-24 用户定调：不筛选、不排序、不打分）
    mainKeywordShare: extractMainKeywordShare(es.trafficByAsin?.get(String(p.asin)), adKeyword),
    weightSource: weightSource ?? null,
    // 入口计费重（2026-12-22）：实重 + 包装三围 → 体积重，计费重取大；报告要把三个数都摆出来。
    weightKg: p.weightGate?.actualWeightKg ?? null,
    dimsCm: p.weightGate?.dimsCm ?? null,
    dimWeightKg: p.weightGate?.dimWeightKg ?? null,
    chargeableWeightKg: p.weightGate?.chargeableWeightKg ?? null,
    bulkyLight: p.weightGate?.bulkyLight ?? null,
    // 新面孔门判定结果（2026-12-22 评审）：没触发也要写，报告才分得清"判过没触发"和"没判"。
    freshFace: p.freshFace ?? null,
    productFacts: productFacts ?? null,
    adShareSource: adShareSource ?? null,
    patentHits,
    patentDense,
    patentRelevant,
    patentFlagged,
    patentSample,
    // 专利检索用的词（深挖要拿同一个词去核，两边结论才一致）
    patentKeyword: patentWord || null,
    patentCountries,
    // 看货信号（2026-12-11 补）：榜上行 + 详情 + 单品走势，能判的都判了
    signals: mergedSignals,
    signalRisks: signalCheck.risks,
    signalNotes: signalCheck.notes,
    softWarnings,
    softGateHits,
    // 单品走势：同比优先、没同比用近 3 个月环比（详情/季节同一份序列）；月点序列落盘复用，不再丢（阶段 1）
    trend: trendSig,
    trendPoints: Array.isArray(trendPoints) ? trendPoints : [],
    declining: Boolean(trendSig?.declining),
    // 类目信号与风险：退货率 / 自营 / 品牌 / 新品占比
    marketSignals: m.marketSignals ?? null,
    marketRisks: m.marketRisks ?? [],
    marketRiskCount: (m.marketRisks ?? []).length,
    // 认证 / 类目审核（本地知识，只提示）
    certification: cert,
    categoryGating: m.gating ?? [],
    // 出钱前核过的两件事（2026-12-10）：同款局面、专利法律状态
    sameGoods: sameGoods
      ? {
          n: sameGoods.stats.n,
          maxReviews: sameGoods.stats.maxReviews,
          fresh: sameGoods.stats.fresh,
          freshSelling: sameGoods.stats.freshSelling,
          kind: sameGoods.kind?.kind ?? null,
        }
      : null,
    patentRisk: patentRisk
      ? {
          level: patentRisk.riskLevel,
          hits: patentRisk.hits,
          verified: patentRisk.verified,
          failures: patentRisk.failures,
        }
      : null,
    image: p.main_image ?? null,
    senseCheck: sense && sense.verdict !== 'pass' ? String(sense.reason ?? '').slice(0, 120) : null,
    senseVerdict: sense?.verdict ?? null,
    seenBefore: seenBefore.get(String(p.asin)) ?? null,
    exploration: isExplore ? {sampled: true, originalRank: p.__marketRank ?? null, selection: 'low_rank'} : null,
    originalRank: p.__marketRank ?? null,
  };
  // 凭证记在对象身份上，{...row} 不会自动继承——必须从原始榜上行显式移到真正进后续流程的 pick。
  transferEntryGate(p, pick);
  es.picks.push(pick);
  if (!isExplore) st.kept += 1;
  if (signalCheck.risks.length || trendSig?.declining || cert.hard.length) {
    const labels = [
      ...(trendSig?.declining ? [`在掉量（${trendSig.basis} ${trendSig.value}%）`] : []),
      ...signalCheck.risks,
    ];
    log(
      `   信号：${p.asin}${labels.length ? ` ${labels.join('；')}` : ''}${cert.hard.length ? `｜认证：${cert.text}` : ''}`,
    );
  }
}
