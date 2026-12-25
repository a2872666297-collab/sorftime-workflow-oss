// report-brief.mjs — 报告精简对象、类目摘要与候选映射
import {isMissing, round} from './rules.mjs';
import {trendLine} from './trends.mjs';
import {classifyAdViability} from '../../analyzers/supply-batch.mjs';
import {mainImageOf} from './adapters/common.mjs';
import {num} from './report-common.mjs';

export const briefProduct = (x) => ({
  rankInBoard: x.row.rank,
  bestRank: x.row.bestRank,
  salesRank: x.row.salesRank ?? null,
  sources: x.row.sources ?? [],
  rankInMarket: x.index + 1,
  id: x.row.id,
  title: x.row.title,
  // 品牌（2026-12-02）：以前不透传，准入四问的"牌"那关等于没开——
  // 实跑把 3M Command 的品牌货判成了"可做"。这一行必须留。
  brand: x.row.brand ?? null,
  // 主图（2026-12-07）：榜上的行回包里就带图，以前清单行不带 → 合并清单、报告里全是标题，谁也没看过货长什么样。
  // 只透传地址，不取图、不花调用。
  image: mainImageOf(x.row.product) ?? x.row.imageUrl ?? null,
  productType: x.row.tag?.productType ?? null,
  price: x.row.price,
  salesMonthly: x.row.salesMonthly,
  revenueMonthly:
    !isMissing(x.row.price) && !isMissing(x.row.salesMonthly) ? Math.round(x.row.price * x.row.salesMonthly) : null,
  fulfillmentFee: x.row.fulfillmentFee ?? null,
  fulfillmentShare: x.row.fulfillmentShare ?? null,
  weightKg: x.row.weightKg ?? null,
  sellerCountry: x.row.sellerCountry ?? null,
  reviewCount: x.row.reviewCount,
  star: x.row.star,
  ageMonths: x.row.ageMonths,
  boards: x.row.boards,
  verdict: x.verdict,
  score: x.score,
  adShare: x.adShare,
  // 主词广告费占售价超线（2026-12-04）：只是提醒、不改判定；报告的"原因"栏和一页结论靠它把提醒贴出来
  adHeavy: x.adHeavy === true,
  // 履约费占售价超线 / 卖得比同类贵：同样只是提醒
  feeHeavy: x.feeHeavy === true,
  premium: x.premium === true,
  hidden: x.hidden ?? null,
  seenBefore: x.row.seenBefore ?? null,
  hard: x.hard ?? [],
  pending: x.pending ?? [],
  signal: x.notes ?? [],
  // 对手侧信号（2026-12-01）：深挖阶段或"内容证据"阶段采到的达人/视频/广告结构，
  // 这层不透传，卡片的情报段就永远是空的（以前只有 finalists 那一段看得见）。
  signals: x.row.signals ?? null,
  meet: x.flags.meet,
  miss: x.flags.miss,
  unknown: x.flags.unknown,
  notes: x.flags.notes,
  // 时间轴事实（2026-11-30）：日销快照走势；trendDowngrade 非空表示因"疑似补货"被降级
  salesTrend: x.salesTrend ?? null,
  trendDowngrade: x.trendDowngrade ?? null,
  trendLine: trendLine(x.salesTrend ?? null),
  // 侦察事实（2026-12-01，--recon=N 才采）：以前只写在内层行上，映射这层没透传 = 采了也用不上。
  serpSlots: x.row.serpSlots ?? null,
  shopProfile: x.row.shopProfile ?? null,
});

export const briefMarket = (m) => {
  const rec = m.rec ?? {};
  const mk = m.market ?? {};
  return {
    nodeId: String(rec.id ?? ''),
    name: rec.name ?? null,
    direction: rec.direction ?? null,
    score: m.score?.total ?? null,
    scoreParts: m.score?.parts ?? null,
    status: mk.status ?? '未取到',
    passCount: mk.passCount ?? 0,
    failCount: mk.failCount ?? 0,
    pass: mk.pass ?? [],
    fail: mk.fail ?? [],
    unknown: mk.unknown ?? [],
    // 类目级归因（怎么读这组结构），来自 knowledge/failure-patterns.mjs
    patterns: mk.patterns ?? [],
    // 季节品赶不赶得上，来自 knowledge/planning-lead-times.mjs
    seasonality: mk.seasonality ?? null,
    // 进入余量：评论不多的品能分到多少类目月销（2026-11-27 新增）。
    // 这里必须显式透传——报告只读这个映射出来的对象，不直接读 mk，漏一行就整段不出现。
    headroom: mk.headroom ?? null,
    regulated: mk.regulated ?? null,
    // 类目月走势（2026-11-30）：近 3 个月 vs 前 3 个月；severe=true 时只降级不排除（2026-12-01 改）
    categoryTrend: mk.categoryTrend ?? null,
    // 退潮降级标记（2026-12-01）：不再一票排除，排序时沉底，人能看到
    trendPenalty: mk.trendPenalty ?? false,
    trendLine: trendLine(mk.categoryTrend ?? null, {kind: 'market'}),
    // 这一类查没查过类目走势（2026-12-04）：走势 25 额度一次，默认只给缓存里有的 / 出了可做的类目查。
    // 没查的 trendLine 会是"判不了"，和"查了没数据"分不清，所以单独给一个布尔。老报告没有这个字段：按"查过"算
    trendChecked: m.trendChecked ?? Boolean(mk.categoryTrend ?? null),
    // 这个类目是不是老出货类目回锅来的（2026-12-04）：不是方向词撞回来的，是战绩表里出过货直接放进池子的
    fromHistory: rec.fromHistory === true,
    // 卖家画像（2026-12-01）：seller_search 的卖家结构，漏这一行报告就不出现
    sellerProfile: mk.sellerProfile ?? null,
    reason: mk.reason ?? null,
    keywords: m.names ?? [],
    keywordCount: m.keywords?.length ?? 0,
    rows: m.rows?.length ?? 0,
    // 扫到的行本身（2026-12-01）：以前这里只给了一个**计数**，行丢掉了 →
    // 报告里排序排不出来、名次印不出来。排序需要的是行，不是"有几行"。
    rankRows: m.rankRows ?? [],
    counts: m.counts ?? null,
    picksSkipped: m.picksSkipped ?? null,
    dropped: m.dropped ?? null,
    adGate: m.adGate ?? null,
    sales: m.sales ?? null,
    // 低价商城类目带（2026-12-01，--recon=N 才采）：写在 market 记录上，这层不透传等于白采
    lowPriceBand: mk.lowPriceBand ?? null,
    // 平台直报的类目统计（2026-12-15，非亚马逊适配器补取）：只作补充，不进原判据
    platformReport: m.recFull?.platformReport ?? null,
    platformReportError: m.recFull?.platformReportError ?? null,
    boards: (m.boards?.boards ?? []).map((b) => ({
      name: b.name,
      count: b.products.length,
      pageCount: b.pageCount,
      complete: b.complete,
    })),
    stoppedBy: m.stoppedBy ?? m.boards?.stoppedBy ?? m.sales?.stoppedBy ?? null,
  };
};

/** 平台直报的类目统计压成一行（附录用；字段缺就不写，不补 0） */
export function platformReportBrief(r) {
  if (!r) return null;
  const ex = r.platformExtras ?? {};
  const bits = [];
  const add = (label, v, suffix = '') => {
    if (v !== null && v !== undefined) bits.push(`${label} ${v}${suffix}`);
  };
  add('月销', r.demand?.monthlySalesVolume);
  add('均价', r.demand?.avgPrice);
  add('Top3 产品份额', r.competition?.top3ProductShare, '%');
  add('Top10 产品份额', r.competition?.top10ProductShare, '%');
  add('平均评论', r.competition?.avgReviewCount);
  add('平均上架', r.demand?.avgListingDays, ' 天');
  add('平台自营份额', ex.platformOwnedSalesVolumeShare, '%');
  return `平台直报 ${ex.reportTool ?? r.provenance?.tool ?? '类目报告'}（${ex.reportWindow ? `Top${ex.reportWindow}` : 'TopN'} 窗口）：${bits.join('；') || '有回包但字段为空'}`;
}

export function briefVerify(m) {
  const v = m.verify ?? {};
  const kw = v.keywordRec?.keywords ?? {};
  const g = v.grouping;
  return {
    main: v.main ?? null,
    by: v.by ?? null,
    cpc: kw.cpc ?? null,
    purchaseCvr: round(kw.purchaseCvr, 2),
    groups: g?.ok ? g.value.groups : [],
    unassigned: g?.ok ? g.value.unassigned : [],
    coverage: g?.ok ? g.value.coverage : null,
    groupingError: g && !g.ok ? (g.errors ?? []).join('；') : null,
    error: v.error ?? null,
  };
}
/** 一个候选产品：所在细分类目、榜上位置、品级条件、验证和算账结果都在这一条上 */
export function toCandidate(market, item, econRow) {
  const r = item.row;
  const kw = market.verify?.keywordRec?.keywords ?? {};
  // 广告余量的上限必须和 ACOS 同分母（都按售价）。
  // 2026-12-01 实测：上游 econRow 常常没有 breakEvenAcosPct，于是 classifyAdViability 退回
  // marginPct（分母是退货后净收入）——退货率 10% 时 gapPt 会虚高约 11%，分档系统性偏松。
  // 这里用 grossProfit ÷ price 现算一个同分母的上限补上，缺数据时不编。
  // 毛利率与 gapPt 必须同分母（都按售价）。非美元站用折成美元的售价（priceUsd），
  // 否则 gross（美元）÷ 本地币种售价 会算出一个离谱的比例。
  const priceNum = num(r.priceUsd ?? r.price);
  const grossNum = num(econRow?.grossProfitUsd ?? econRow?.grossProfit);
  // Temu 全托管供货价账（2026-12-09）：分母是供货价不是零售价，广告那条线不存在（全托管没有广告）。
  // 不单独分一支的话，毛利 ÷ 零售价会算出一个没意义的"上限"，广告分档也会写成"缺广告费"。
  const temuSupply = econRow?.accountModel === 'temu-supply';
  const breakEvenFromRow = temuSupply
    ? econRow.temu?.ok
      ? econRow.temu.grossMarginPct
      : null
    : (num(econRow?.breakEvenAcosPct) ??
      (priceNum && priceNum > 0 && grossNum !== null ? Math.round((grossNum / priceNum) * 1000) / 10 : null));
  const clsRaw = temuSupply
    ? {
        ...classifyAdViability({marginPct: econRow.marginPct, impliedAcosPct: null}),
        reason: '全托管没有广告：流量由平台分配，账里不扣广告费',
      }
    : classifyAdViability({
        marginPct: econRow?.marginPct,
        impliedAcosPct: econRow?.impliedAcosPct,
        breakEvenAcosPct: breakEvenFromRow,
      });
  // 广告费是人工估的（平台不给广告数据、卖家给了 --assume-ad-share）：口径写在理由最前面，别让人读成实测
  const cls =
    econRow?.adCostAssumed && clsRaw.gapPt !== null
      ? {...clsRaw, reason: `广告费按假设（每单 = 售价 × ${econRow.impliedAcosPct}%）：${clsRaw.reason}`}
      : clsRaw;
  return {
    nodeId: market.market.nodeId,
    market: market.market.name,
    score: market.score?.total ?? null,
    id: r.id,
    board: r.board,
    rankInBoard: r.rank,
    bestRank: r.bestRank,
    rankInMarket: item.index + 1,
    title: r.title,
    productType: r.tag?.productType ?? null,
    price: r.price,
    // 非美元站的美元售价（config.usdOf 折算）：算账、首单、回本都用它，展示仍用本地币种
    priceUsd: r.priceUsd ?? null,
    priceFx: r.priceFx ?? null,
    // 重量（2026-11-27 补）：失败模式里"重货低价"这条要用它。
    // 数据来自商品行实测（flow 里 1688 算账那一段已经在用 item.row.weightKg），以前只是没带出来。
    // 候选上的重量只写真数：平台不回重量、算账用了 --assume-weight-kg 的，这里照旧写 null（那是"实测重量"），
    // 用到假设的品在 econ.caveats 里有一句
    weightKg: r.weightAssumed ? null : (r.weightKg ?? null),
    // 算账用了人工重量假设时，把那个假设值单独带出来（2026-12-08）：方案卡 / 自检要说"账是按你给的 X kg 算的、拿样称重后再核"，
    // 不能一边用假设算出了运费、一边还写"重量没采到：运费算不出"
    weightAssumedKg: r.weightAssumed ? (r.weightKg ?? null) : null,
    salesMonthly: r.salesMonthly,
    reviewCount: r.reviewCount,
    star: r.star,
    ageMonths: r.ageMonths,
    // 日销快照走势（2026-11-30）：精铺清单要用它标“在涨/在跌”
    salesTrend: item.salesTrend ?? null,
    // 类目走势（2026-12-01 换思路）：类目在退潮时，个别品逆势上涨多半是清货/刷单，不进主力
    marketTrend: market.market.categoryTrend ?? null,
    // 本品的销量走势（近 3 个完整月 vs 前 3 个）：换思路后这是第一准入条件，报告必须有
    trend3m: null,
    meet: item.flags.meet,
    miss: item.flags.miss,
    unknown: item.flags.unknown,
    notes: item.flags.notes,
    mainKeyword: market.verify?.main ?? null,
    sellerName: r.sellerName ?? null,
    // 店铺 id（2026-12-01）：Shopee/Temu/TikTok 的店铺画像要它；没有就退回卖家名
    shopId: r.shopId ?? null,
    signals: null,
    cpc: kw.cpc ?? null,
    purchaseCvr: round(kw.purchaseCvr, 2),
    // 退货率在 narrowMarket 的 pass/fail/unknown 里，不在 items 里（2026-11-26 修：之前永远读不到，
    // 结论里一直写"类目退货率没取到"，其实数据早就在）
    returnRate:
      [...(market.market.pass ?? []), ...(market.market.fail ?? []), ...(market.market.unknown ?? [])].find(
        (x) => x.label === '退货率',
      )?.value ?? null,
    econ: econRow
      ? {
          status: econRow.status ?? null,
          error: econRow.error ?? econRow.reason ?? null,
          marginPct: econRow.marginPct ?? null,
          impliedAcosPct: econRow.impliedAcosPct ?? null,
          // 与 ACOS 同分母的上限（毛利 ÷ 售价）：gapPt 就是用它减出来的，必须一起存下来
          breakEvenAcosPct: breakEvenFromRow,
          gapPt: cls.gapPt,
          adKey: cls.key,
          adLabel: cls.label,
          adReason: cls.reason,
          adCostPerOrder: econRow.adCostPerOrderUsd ?? econRow.adCostPerOrder ?? null,
          grossProfit: econRow.grossProfitUsd ?? econRow.grossProfit ?? null,
          landedCost: econRow.landedCostUsd ?? econRow.landedCost ?? null,
          // 成本口径：same-offer=同款报价；similar-estimate=相似品估算（精铺专用）
          costBasis: econRow.costBasis ?? null,
          offerTitle: econRow.offerTitle ?? null,
          supplyMatch: econRow.supplyMatch ?? null,
          missing: econRow.missing ?? [],
          caveats: econRow.caveats ?? [],
          // Temu 全托管供货价账（2026-12-09）：账本身挂在这里，报告的方案卡读它
          temu: econRow.temu ?? null,
        }
      : null,
    trend: null,
    patent: null,
    decision: null,
  };
}
