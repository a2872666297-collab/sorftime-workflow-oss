// rules.mjs — 选品的纯规则：不联网、不读文件、不认平台。
//
// 2026-11-26 从 analyzers/hidden-profit-screen.mjs（2493 行，亚马逊专用）里拆出来的平台无关部分：
//   方向词与收窄阈值 → 类目共识剔除 → 蓝海分 → 品级三档（可做/待核/不做）→ 可做分与排序 → 类目战绩 → 行动/停止条件。
// 平台特有的取数与解析在 programs/select/adapters/，流程在 programs/select/flow.mjs，报告在 report.mjs。
// 改这里的任何一条线都要想清楚：它对五个平台是不是都成立；只在某个平台成立的，去适配器或预设里写。
// 2026-12-18 F-008：按语义拆到同目录 rules-*.mjs；本文件保留入口、全部原导出 re-export 与最终判定 decide。
// 规则数据/基础标量由子模块提供，decide 直接使用。
import {NARROW, isMissing, round} from './rules-data.mjs';
// 行业基准知识层（2026-11-27 接入）：退货率要看类目基准，认证要给具体线。
// 这两个文件只回答"这个数在行业内算不算离谱""这条链要几张纸"，**不新增否决线**——
// 它们的作用是防止绝对阈值误杀（服装 20% 被判"退货率高"就是典型误杀）。
import {assessCertification} from '../../knowledge/certification-matrix.mjs';
import {assessReturnRate, OFFICIAL_RULES} from '../../knowledge/return-rate-benchmarks.mjs';
// 退货归因（2026-11-27 接）：退货率高不只说"高"，要能说"先查哪一类、能不能救"。
import {diagnoseReturnCauses, RETURN_REASONS} from '../../knowledge/return-reasons.mjs';
// 平台关卡（2026-11-27 接）：类目要审核的话，这是上架前的一票否决级事项，比要不要做更靠前。
import {policyChecks} from '../../knowledge/platform-policies.mjs';
// 广告策略（2026-11-27 接）：算不通账之后给"按什么顺序查"，也算得出"这局面广告救不了"。
import {diagnoseAds} from '../../knowledge/ad-strategy.mjs';
// 失败模式（2026-11-27 接入）：把"看到信号想到原因"这一步固化，避免报告只剩数字。
// 纪律：这一层只产出"怎么读这些数"，**绝不进 stop**——归因是假设，裁决权不在这儿。
import {explainPatterns, renderPatternNotes} from '../../knowledge/failure-patterns.mjs';

export {
  PAGE_SIZE,
  NARROW,
  REGULATED,
  isMissing,
  givenNumber,
  round,
  volumeOf,
  pos,
  nonNeg,
  leafName,
  singular,
  nameTokens,
  headNouns,
  pickNames,
  nameRelevance,
} from './rules-data.mjs';

export {
  DIRECTION_DOMAINS,
  DEFAULT_DIRECTIONS,
  seedNumber,
  mulberry32,
  rotateDirections,
  salesPageStartFor,
  combineRows,
} from './rules-directions.mjs';

export {
  excludeCategory,
  inCategory,
  monthsSince,
  toRow,
  withBoard,
  historySeededMarkets,
  mergeBoards,
  isBalancedPeakText,
} from './rules-categories.mjs';

export {narrowMarket, flagProduct, marketScore} from './rules-market.mjs';

export {
  chooseMainKeyword,
  applyProductDetails,
  adGate,
  normBrandText,
  brandInTitle,
  EARLY_GUARDRAILS,
  STRICT_MARKET_GATES,
  preDiveChecksOf,
} from './rules-product.mjs';

export {viabilityOf} from './rules-viability.mjs';

export {canonicalProductType, pickViable, pickNearMisses} from './rules-types.mjs';

export {
  caveatCountOf,
  caveatHintsOf,
  viabilityScore,
  orderViable,
  interleaveByMarket,
  gateFailOf,
  compareForPick,
  pickBlockKey,
  pickFirst,
  detailCanFix,
  detailUnfixable,
} from './rules-picks.mjs';

export {
  EXCLUSION_RULES_VERSION,
  exclusionSig,
  PRODUCT_RULES_VERSION,
  HEAVY_FORM_STATUS,
  AD_EXCLUDE_STATUS,
  AD_HEAVY_HINT,
  FEE_HEAVY_HINT,
  PREMIUM_HINT,
  FORM_EXCLUSION_VERSION,
  exclusionFormSig,
  rankMarkets,
  isRecentFlop,
  mergeMarketHistory,
} from './rules-history.mjs';

/** 行动条件与停止条件：每条对应一个已算出的数；取不到的写进"待核"，不替它下结论 */
function pushAdGapCheck(c, go, stop, check) {
  const gap = c.econ?.gapPt;
  if (!isMissing(gap)) {
    if (gap >= 0) go.push(`按主词算，毛利率比隐含 ACOS 高 ${round(gap)} 个点，广告费付得起`);
    else stop.push(`隐含 ACOS 比毛利率高 ${round(-gap)} 个点，广告吃掉毛利`);
  } else {
    check.push(
      c.econ?.temu
        ? '全托管没有广告，不判广告可投性'
        : c.econ
          ? '毛利或广告费缺数据，算不出广告可投性'
          : '没有算账，广告可投性未知',
    );
  }
}

function pushReturnRateChecks(c, marketNarrow, go, stop, check) {
  // 退货率（2026-11-27 接类目基准）：
  //   以前是死判——超 5% 就进 stop。问题是服装常态 15–30%，5% 这条线对服装毫无意义，
  //   等于把整个服装类目按"退货率高"毙掉，而不是按"我们不做服装"这个真实理由。
  //   现在的规则：只有"极高"（超类目基准上限）才 stop；其余超线一律 check，把基准摆出来让人自己判。
  //   没有类目基准时退回原逻辑，但必须写明"无基准，可能误杀"——不许装作判得很准。
  if (!isMissing(c.returnRate)) {
    const rr = assessReturnRate({ratePct: c.returnRate, category: c.market ?? ''});
    const pct = round(c.returnRate);
    if (rr.band === '极高') {
      stop.push(
        `类目退货率 ${pct}%，超 ${rr.benchmark.label} 基准上限 ${rr.benchmark.high}%（${rr.benchmark.sources} 源）`,
      );
    } else if (c.returnRate > marketNarrow.returnRateMax) {
      const bench = rr.benchmark
        ? `属 ${rr.benchmark.label} 常态 ${rr.benchmark.low}–${rr.benchmark.high}%${rr.level === 'coarse' ? '（基准分歧大，只当数量级）' : ''}`
        : '本库无该类目基准';
      check.push(
        `类目退货率 ${pct}%，超公司线 ${marketNarrow.returnRateMax}% 但${bench} → 不按"退货率高"否决，退货成本照算`,
      );
    } else {
      go.push(
        `类目退货率 ${pct}%，不超过 ${marketNarrow.returnRateMax}%${rr.band === '常态' ? `（${rr.benchmark.label}常态）` : ''}`,
      );
    }
    // 超 10% 是**成本**规则，不是否决规则：超出已发货件数 10% 的部分要收退货处理费。
    if (c.returnRate > OFFICIAL_RULES.returnProcessingFee.thresholdPct) {
      check.push(
        `退货率 ${pct}% 已超退货处理费阈值 ${OFFICIAL_RULES.returnProcessingFee.thresholdPct}%，` +
          '超出部分按件计费（成本项，见 economics 的退货预提）',
      );
    }
    // 退货归因（2026-11-27 接）：高退货率要能回答"高在哪、能不能救"。
    // 只在高过公司线时提示，最高两类，每类带可改性——那才是卖家要看的。
    if (c.returnRate > marketNarrow.returnRateMax) {
      const diag = diagnoseReturnCauses({returnRatePct: c.returnRate, category: c.market ?? ''});
      const fixLabel = {
        listing: '改图文可救',
        packaging: '改包装可救',
        supplier: '要动供应链',
        partial: '只能缓解',
        none: '基本无解',
      };
      const top = diag.reasons.filter((r) => r.priority > 0).slice(0, 2);
      if (top.length) {
        check.push(
          `退货先查：${top.map((r) => `${r.label}（${fixLabel[r.fixable] ?? r.fixable}）`).join('、')}——占比未测，要拉差评样本落实`,
        );
      } else if (RETURN_REASONS.length) {
        check.push('退货率偏高但类目认不出，退货原因判不了——先拉差评主题再定');
      }
    }
  } else {
    check.push('类目退货率没取到');
  }
}

function pushPlatformGateCheck(c, check) {
  // 平台关卡（2026-11-27 接）：类目审核比"要不要做"更靠前——先被平台拦住，做什么都白搭。
  // 只在类目命中审核时提示；账号绩效是账号级指标，不放在单个品上刷屏（见 market 的合规提示）。
  if (c.market) {
    const gate = policyChecks({category: c.market}).checks.find((x) => x.id === 'category_gating');
    if (gate) check.push(`上架关卡：${gate.label}——${String(gate.detail).slice(0, 64)}`);
  }
}

function pushAdStrategyChecks(c, check) {
  // 广告策略（2026-11-27 接）：算不通之后给排查顺序；红海+没评价+价格动不了时直接劝停。
  // 只进 check——广告是"怎么打"的建议，不是"能不能做"的裁决。
  const ad = diagnoseAds({
    cpc: c.cpc,
    purchaseCvr: c.purchaseCvr,
    price: c.price,
    reviewCount: c.reviewCount,
    star: c.star,
    canChangePrice: c.canChangePrice ?? true,
  });
  if (ad.verdict) check.push(`广告判断：${ad.verdict}`);
  const first = ad.order[0];
  if (first) check.push(`  · 先做：${first.title}——${String(first.action).slice(0, 56)}`);
}

function pushPatternChecks(c, check) {
  // 信号归因（2026-11-27 接入）：把"看到这组数想到什么原因"写出来，并强制带上"要再验什么"。
  // 只进 check，不进 stop——理由在 knowledge/failure-patterns.mjs 顶部写死了。
  // 最多列 2 条原文；**已经命中 2 条以上时不再补"其他可能"**，否则报告会被解释刷屏。
  const {hits, alternatives} = explainPatterns({
    salesMonthly: c.salesMonthly,
    reviewCount: c.reviewCount,
    star: c.star,
    price: c.price,
    weightKg: c.weightKg ?? c.econ?.weightKg ?? null,
    ageMonths: c.ageMonths,
    rankInMarket: c.rankInMarket,
    growthPct: c.trend?.growthPct,
    cpc: c.cpc,
    purchaseCvr: c.purchaseCvr,
    returnRate: c.returnRate,
  });
  const top = hits.slice(0, 2);
  if (top.length) {
    // 只命中一条时才补同组其他解释（这样"不许只挑一种说"仍然成立，又不会太长）
    const alts = hits.length <= 1 ? alternatives : [];
    check.push(...renderPatternNotes({hits: top, alternatives: alts}));
  }
}

function pushCertificationChecks(c, check) {
  // 认证（2026-11-27 接入）：命中不等于不能做，等于这条链多几张纸、多几周。
  // 所以只进 check，绝不进 stop——真正的一票否决在 category-rules 的黑名单与 product-rules 的共识否决里。
  const cert = assessCertification({title: c.title ?? '', category: c.market ?? ''});
  const certHits = cert.hits.filter((h) => h.certGate !== false);
  const labelHits = cert.hits.filter((h) => h.certGate === false);
  if (certHits.length) {
    const names = certHits.map((h) => h.label).join('、');
    const weak = certHits.find((h) => h.level !== 'official');
    check.push(
      `认证：命中 ${certHits.length} 条线——${names}` +
        `${weak ? `（「${weak.label}」依据只到 ${weak.level}，需复核）` : ''}；周期与费用要问检测机构，本库不编`,
    );
  }
  if (labelHits.length) {
    check.push(`合规标签：${labelHits.map((h) => h.label).join('、')}（标签义务，不是认证硬门）`);
  }
  const labelRequires = [...new Set(certHits.flatMap((h) => h.labelRequires ?? []))];
  if (labelRequires.length) {
    check.push(`合规标签：${labelRequires.join('；')}（标签义务，不是认证硬门）`);
  }
  if (!cert.hits.length && !cert.unknown) {
    check.push('认证：本矩阵没认出品类，需人工核——**没认出不等于不需要**');
  }
}

function pushStarAndGrowthChecks(c, productNarrow, go, stop, check) {
  if (!isMissing(c.star) && c.star >= productNarrow.starMin) go.push(`评分 ${c.star}，不低于 ${productNarrow.starMin}`);
  const growth = c.trend?.growthPct;
  if (!isMissing(growth)) {
    if (growth >= 0) go.push(`近 3 个月销量比前 3 个月${growth === 0 ? '持平' : `涨 ${growth}%`}`);
    else stop.push(`近 3 个月销量比前 3 个月跌 ${round(-growth)}%，不是稳定需求`);
  } else if (c.trend) {
    check.push(c.trend.note ?? '销量走势没取到');
  }
}

function pushPatentAndSupplyChecks(c, stop, check) {
  const level = c.patent?.riskLevel ?? null;
  if (level === 'high') stop.push('专利检索有未过期命中，做之前必须人工核清');
  else if (level === 'medium') check.push('专利检索有命中但法律状态核不了，上镜前人工核对');
  else if (level === 'unknown') check.push('专利检索无命中只代表没查到，不等于没专利');
  else check.push('专利未查');
  if (c.econ?.supplyMatch?.same === false) check.push('1688 报价判为不同款，成本不可用');
  else if (c.econ?.costBasis === 'similar-estimate')
    check.push(
      `1688 报价为 B 级相似品挂牌价（未验证同款），成本按相似品估算，仍需拿样比对（${c.econ?.supplyMatch?.why ?? '无理由'}）`,
    );
  else if (c.econ?.supplyMatch?.same === true)
    check.push(`1688 报价判为同款（本地模型：${c.econ.supplyMatch.why ?? '无理由'}），仍需拿样比对`);
  check.push('1688 报价是相似品挂牌，拿样比对前只能当成本数量级');
}

function pushSignalChecks(c, check) {
  // 对手侧：广告投多少词、自然排名稳不稳、最大流量词和出价、卖家画像——决定"怎么打"
  const sg = c.signals ?? {};
  if (sg.ads?.keywordCount) {
    check.push(
      `竞品在投 ${sg.ads.keywordCount} 个词、${sg.ads.campaignCount ?? '?'} 个广告活动${sg.ads.keywordCount >= 30 ? '，这个词靠广告位打' : ''}`,
    );
  }
  if (sg.rank && !isMissing(sg.rank.swing) && sg.rank.swing > 15) {
    check.push(`自然排名在 ${sg.rank.min}–${sg.rank.max} 摆动，靠广告撑位`);
  }
  const topTerm = sg.traffic?.top?.[0];
  if (topTerm) {
    // bid 只有亚马逊有；ad 字段只有 Walmart 的反向查词带（null = 该词下没有广告位曝光）
    const where =
      topTerm.ad === undefined
        ? ''
        : topTerm.ad
          ? '，自然位与广告位都有曝光'
          : topTerm.organic
            ? '，只在自然位曝光'
            : '，位次没采到';
    check.push(
      `最大流量词「${topTerm.keyword}」月搜 ${topTerm.volume ?? '?'}${topTerm.bid != null ? `，建议出价 $${topTerm.bid}` : ''}${where}`,
    );
  }
  if (sg.seller) {
    check.push(
      `对手：${sg.seller.nationality ?? '未知'}卖家，${sg.seller.productCount ?? '?'} 个 SKU，店铺反馈 ${sg.seller.feedback ?? '?'}`,
    );
  }
}

function pushMiscChecks(c, check) {
  check.push(...(c.notes ?? []));
  if (c.seasonal) check.push('类目有旺季月份，不是全年款');
  if (!isMissing(c.score)) check.push(`细分类目蓝海分 ${c.score}（只用于排序，不是否定条件）`);
}

/** 行动条件与停止条件：每条对应一个已算出的数；取不到的写进"待核"，不替它下结论 */
export function decide(c, productNarrow = NARROW.product, marketNarrow = NARROW.market) {
  const go = [];
  const stop = [];
  const check = [];
  pushAdGapCheck(c, go, stop, check);
  pushReturnRateChecks(c, marketNarrow, go, stop, check);
  pushPlatformGateCheck(c, check);
  pushAdStrategyChecks(c, check);
  pushPatternChecks(c, check);
  pushCertificationChecks(c, check);
  pushStarAndGrowthChecks(c, productNarrow, go, stop, check);
  pushPatentAndSupplyChecks(c, stop, check);
  pushSignalChecks(c, check);
  pushMiscChecks(c, check);
  return {go, stop, check};
}
