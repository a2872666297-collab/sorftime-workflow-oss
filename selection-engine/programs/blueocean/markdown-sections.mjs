// markdown-sections.mjs — blueocean.md 的分节渲染（硬门说明/候选品表/专利·广告·算账节）
// （2026-12-18 从 markdown.mjs 拆出；逐字搬移，渲染口径与拆分前一致）
import {emptyCandidateLines} from './funnel.mjs';
import {adBillLabel, patentImageEffective, productRiskCount} from './report.mjs';
import {patentKeywordConclusionText} from './patent-conclusion.mjs';
export {supplyLeadsMarkdownLines} from './supply-leads-report.mjs';
export {indexFilterReportLine, indexFilterReportLines} from './index-filters.mjs';
import {sellerConcentrationMdLines} from './insight-notes.mjs';
export {sellerConcentrationMdLines};
export {closureCardMdLines, closureAndLines} from './closure-report.mjs';
import {patentImageLines, adBillReportLines, accountLines} from './report.mjs';
import {gradeGapSummary} from './grade-summary.mjs';
import {revenueCell, variantDistributionLines, keywordRankingLines} from './revenue-view.mjs';
import {salesHistoryLines} from './sales-history.mjs';
import {qualificationLines} from './qualification-states.mjs';
import {stage34ReportLines} from './stage34-report.mjs';
import {patentLookupLimitLabel} from './patent-lookup-limit.mjs';
import {
  CANDIDATE_TABLE_HEADER_LINES,
  candidateDetailLines,
  multiChildSectionLines,
  sameGoodsSectionLines,
} from './candidate-table-parts.mjs';
import {MARKET_SIGNAL_LINES, PRODUCT_SIGNAL_LINES, patentCountriesFor} from './signals.mjs';

/** 月销带文案（2026-12-23：max 为 null = 不设上限时的展示口径） */
export function salesLimitText(min, max) {
  return max === null || max === undefined ? `≥ ${min}` : `${min}–${max}`;
}

/** 逆势类目小配额：在「过闸的类目」节里单独点出来（不是正常过闸，同比为负；单列来源）。 */
export function contrarianReportLines(passed = []) {
  const list = (Array.isArray(passed) ? passed : []).filter((m) => m?.contrarian === true);
  if (!list.length) return [];
  const detail = list.map((m) => `${m.name}（同比 ${m.trend?.yoy ?? '缺'}%）`).join('、');
  return [
    `**逆势类目小配额**：本次有 ${list.length} 个类目走这条通道——${detail}。只因为类目同比一项没过、其它类目闸都过，按便宜条件（价格/月销/上架/评分/评论）能过线行数最多的先放；它们是风险标签不是正常过闸，类目内候选照旧过全部品级/入口硬门。`,
    '',
  ];
}

export function hardGateLines({gates, policy, SITE, SITE_LABEL, CUR, imageGate}) {
  const L = [];
  const modes = policy?.entryGateModes ?? {};
  const softLabels = [
    modes.ageMaxMonths === 'soft' ? '上架月数' : null,
    modes.maxVariationCount === 'soft' ? '变体数' : null,
    modes.priceBand === 'soft' ? '售价带' : null,
    modes.salesBand === 'soft' ? '月销带' : null,
    modes.certification === 'soft' ? '认证' : null,
  ].filter(Boolean);
  const anySoft = softLabels.length > 0;
  L.push(
    anySoft
      ? '## 门槛（画像策略：硬门槛不达线淘汰，软门槛只打标签+排序靠后，不淘汰）'
      : '## 硬门（不达线就淘汰，不进候选）',
    '',
  );
  L.push(
    anySoft
      ? `> 2026-12-19 起入口门槛随画像策略走：带「软门槛」标记的条目不淘汰（只打标签进提醒、排序靠后），其余硬门不通过就淘汰。本轮软门槛：${softLabels.join('、')}。排序模型只改先后，不改谁合格。**本轮专利核查通过，不代表不存在任何专利风险。**`
      : '> 下面的类目/品级/费用/广告/同款/季节线是入口硬门，不通过就淘汰，不再当软提醒留在候选里。排序模型只对已过硬门的候选排先后，不改谁合格。**本轮专利核查通过，不代表不存在任何专利风险。**',
    '',
  );
  L.push(`- 类目在涨：最近完整月 vs 去年同月 > ${gates.trendMin ?? 0}%（同比，避开季节性）`);
  L.push(`- 前三产品份额 < ${gates.top3Max ?? 50}%`);
  L.push(`- 进入余量 ≥ ${gates.headroomMin ?? 10}%（评论 ≤500 的品占类目月销的比例）`);
  // 这两行必须用运行期阈值：writeback 重渲染时若退回 MARKET_SIGNAL_LINES，用户改过的线会显示成默认值
  // （2026-12-22 复评遗留项，见评审记录延期项 1）。
  const liveLines = {
    returnRateMaxPct: gates.returnRateMax ?? MARKET_SIGNAL_LINES.returnRateMaxPct,
    amazonOwnedMaxPct: gates.amazonOwnedMax ?? MARKET_SIGNAL_LINES.amazonOwnedMaxPct,
    top3BrandMaxPct: gates.top3BrandMax ?? MARKET_SIGNAL_LINES.top3BrandMaxPct,
    newProductMinPct: gates.newProductMin ?? MARKET_SIGNAL_LINES.newProductMinPct,
    deadWaterAvgReviews: gates.deadWaterAvgReviews ?? MARKET_SIGNAL_LINES.deadWaterAvgReviews,
    deadWaterNewSharePct: gates.deadWaterNewSharePct ?? MARKET_SIGNAL_LINES.deadWaterNewSharePct,
  };
  L.push(newFaceGateLine(SITE, SITE_LABEL, liveLines, gates.newFaceMonths ?? 12, gates.newFaceGate !== false));
  L.push('- 不是季节脉冲：峰值/淡季 ≥ 5 倍、或一年 ≥5 个月休眠的不要');
  L.push(`- 运费算得过来：履约费占售价 ≤ ${gates.feeShareMax ?? policy.feeShareMax ?? 30}%`);
  if (SITE === 'US')
    L.push(
      `- 广告（入口软标签）：主词广告占比 > ${gates.adShareMax ?? policy.adShareMax ?? 35}% 只打标签、不淘汰；经济预检和完整广告账硬判（广告账没达线就淘汰）`,
    );
  else
    L.push(
      `- 广告：**${SITE_LABEL}广告盈利能力未验证**——数据源没有这站转化率，不硬判不合格；缺口写进候选等级继续，不冒充已验证。`,
    );
  if ((gates.adAuditPicks ?? 100) > 0)
    L.push(
      `- 广告账：候选排出来以后，给前 ${gates.adAuditPicks ?? 100} 个各查一遍流量词、每个词的点击价和转化率，算每单广告费、全广告占售价、估算 TACOS；广告账没达线就淘汰`,
    );
  else
    L.push(
      '- 广告账：这一轮 `--ad-audit=0`，完整广告账没查；缺口写进候选 A/B/C/D 等级继续，不转人工；**主词广告估算不能冒充完整广告验证**',
    );
  const gradeSoft = [];
  if (modes.salesBand === 'soft')
    gradeSoft.push(`月销 ${salesLimitText(gates.salesMin ?? policy.salesMin, gates.salesMax ?? policy.salesMax)}`);
  if (modes.priceBand === 'soft')
    gradeSoft.push(`售价 ${CUR}${gates.priceMin ?? policy.priceMin}–${CUR}${gates.priceMax ?? policy.priceMax}`);
  if (modes.ageMaxMonths === 'soft') {
    const ageMax = gates.ageMaxMonths ?? policy.ageMaxMonths;
    gradeSoft.push(ageMax === null || ageMax === undefined ? '上架不限（越老排序越靠后）' : `上架 ≤ ${ageMax} 个月`);
  }
  if (!gradeSoft.length) {
    L.push(
      `- 品级：评论 ≤ ${gates.reviewMax ?? policy.reviewMax}、月销 ${salesLimitText(gates.salesMin ?? policy.salesMin, gates.salesMax ?? policy.salesMax)}、评分 ≥ ${gates.ratingMin ?? policy.ratingMin}、售价 ${CUR}${gates.priceMin ?? policy.priceMin}–${CUR}${gates.priceMax ?? policy.priceMax}（当地货币）${(gates.ageMaxMonths ?? policy.ageMaxMonths) == null ? '' : `、上架 ≤ ${gates.ageMaxMonths ?? policy.ageMaxMonths} 个月`}、排除已知大牌`,
      '',
    );
  } else {
    L.push(
      `- 品级硬门：评论 ≤ ${gates.reviewMax ?? policy.reviewMax}、评分 ≥ ${gates.ratingMin ?? policy.ratingMin}、排除已知大牌${modes.salesBand !== 'soft' ? `、月销 ${salesLimitText(gates.salesMin ?? policy.salesMin, gates.salesMax ?? policy.salesMax)}` : ''}${modes.priceBand !== 'soft' ? `、售价 ${CUR}${gates.priceMin ?? policy.priceMin}–${CUR}${gates.priceMax ?? policy.priceMax}` : ''}${modes.ageMaxMonths !== 'soft' ? ((gates.ageMaxMonths ?? policy.ageMaxMonths) == null ? '' : `、上架 ≤ ${gates.ageMaxMonths ?? policy.ageMaxMonths} 个月`) : ''}`,
      '',
      `- 品级软门槛（只打标签+排序靠后，不淘汰）：${gradeSoft.join('、')}`,
      '',
    );
  }
  L.push('- 卖家禁忌：枪械弹药 / 防身警械 / 烟具电子烟 / 二手翻新回收，标题命中就拦（不看画像）');
  L.push('- 常识闸：本地模型用“1688 进货、发 FBA、贴自己牌”的眼光过一遍标题，判“别做”的拦（没开模型时这一层不存在）');
  L.push(
    `- 专利（关键词级）：用货名查官方专利库——命中 ≥ 50 条的沉底并标“待核”；0 条写“未检出”，不等于没有专利；相关命中自动核法律状态，核验范围：${patentLookupLimitLabel(gates.patentLegalLookups)}（每件约 150 积分；到预算线才停）。AI 判无关的不再抽查（法律在权也不代表与本商品相关）并给“本轮未发现相关专利、可能有漏检”的结论。强相关在权发明自动第二遍读权利要求：无对应特征是通过结论、明确有对应特征才淘汰，只有复核无结论才写证据缺口`,
  );
  L.push(
    `- 同款没焊死：同款最高评论 ≥ ${gates.sameGoodsMaxReviews ?? 1000}、近一年卖得动（月销 ≥ 200）的新面孔 < ${gates.sameGoodsMinFreshSelling ?? 3} 个、且类目进入余量 < 20% 的不要`,
  );
  L.push(marketSignalLine(SITE, liveLines));
  L.push(
    `- 单品信号（自定线，只提醒/沉底）：buybox 是亚马逊、跟卖 ≥ ${PRODUCT_SIGNAL_LINES.sellerCountMax}、变体 > ${PRODUCT_SIGNAL_LINES.variationCountMax}、原价虚高 ≥ ${PRODUCT_SIGNAL_LINES.listPriceGapMaxPct}%、比类目均价贵 ≥ ${PRODUCT_SIGNAL_LINES.priceVsMarketMaxPct}%、单品走势低于 ${gates.productTrendMin ?? 0}%`,
  );
  L.push(
    policy.dropCertRequired
      ? '- 认证：画像里没有认证能力，需要认证的品直接不进候选'
      : '- 认证 / 类目审核：本地知识给提示，**不否决**；认证是成本不是禁区',
  );
  const countries =
    Array.isArray(gates.patentCountries) && gates.patentCountries.length
      ? gates.patentCountries
      : patentCountriesFor(SITE);
  L.push(`- 专利受理局：${countries.join(' / ')}（跟站点走；--patent-country 可改）`);
  L.push(
    imageGate > 0
      ? `- 外观专利：默认查前 ${imageGate} 个（每个约 450 积分 + 核 ${gates.patentImageLookups ?? 5} 件状态）；有在权命中先核状态、看图复核，A/B/C 风险是已核实结论、单列展示；只有视觉没核完才记证据缺口继续，不转人工；--patent-image-gate=0 关`
      : '- 外观专利：这一轮没查——**没查 ≠ 安全**',
  );
  return L;
}

/** 新面孔门三态：从落盘 JSON 现算（淘汰在 drops、待核在 evidencePending、通过的在 picks）。 */
export function freshFaceStatsOf(doc = {}, picks = []) {
  const dropped = (doc.drops ?? []).filter((d) => d?.gate === '新面孔').length;
  const pending = (doc.evidencePending ?? []).filter((x) => (x.reasonCodes ?? []).includes('AGE_UNKNOWN')).length;
  const passed = picks.filter((p) => p.freshFace?.status === 'pass' && p.freshFace?.triggered).length;
  // 待核也算"触发过"：门判了，只是判不了结论。分开写清通过/淘汰/待核，才不会被读成"门没管"。
  return {triggered: dropped + passed + pending, passed, dropped, pending};
}

/**
 * "新人挤不进去"两道门（死水 / 新面孔）的说明。两套渲染共用；只对美国站生效，
 * 非美国站照实写"不判"——不能让客户以为那个站的老链接/老品已经筛过（2026-12-22 复评）。
 */
export function newFaceGateLine(
  site = 'US',
  siteLabel = null,
  lines = MARKET_SIGNAL_LINES,
  newFaceMonths = 12,
  on = true,
  offHint = '（--no-new-face-gate 可关）',
) {
  const dead = `类目死水（平均评论 ≥ ${lines.deadWaterAvgReviews} 且近 3 个月新品 = ${lines.deadWaterNewSharePct}%）`;
  const face = `类目新品占比 < ${lines.newProductMinPct}% 时候选自己须上架 ≤ ${newFaceMonths} 个月，缺上架月数转待核`;
  // 关门时不能先写"须上架 N 个月"再说"已关"，读着像要求还在——先给结论再给原规则（2026-12-22 遗留项 2）。
  if (site === 'US')
    return on
      ? `- 新人挤不进去就拦（2026-12-22）：${dead}淘汰；${face}${offHint}`
      : `- 新人挤不进去就拦（2026-12-22）：${dead}淘汰；新面孔门本轮已关、不判（开着时会要求「${face}」）——本轮只剩死水门`;
  return `- **新人挤不进去的两道门（死水 / 新面孔）只对美国站生效**（${siteLabel ?? site}未校准）：${dead} 与「${face}」本轮**不判**——记未判，不当判过，也不代表这个站的老链接/老品已经筛过`;
}

/** 类目信号那一行：美国站新品占比是硬门触发线，其余站只当提醒。 */
export function marketSignalLine(site = 'US', lines = MARKET_SIGNAL_LINES) {
  const base = `- 类目信号（自定线）：退货率 > ${lines.returnRateMaxPct}%（同时看知识库分档）、平台自营 ≥ ${lines.amazonOwnedMaxPct}%、前三品牌 ≥ ${lines.top3BrandMaxPct}%`;
  if (site === 'US')
    return `${base} 只提醒/沉底；近 3 个月新品 < ${lines.newProductMinPct}% 是**新面孔硬门的触发线**（见上），不是提醒`;
  return `${base}、近 3 个月新品占比 都只提醒/沉底；新品占比那条只在美国站才是硬门触发线，**本站只当提醒**`;
}

/** 三态那句话：两套渲染共用一个函数，免得文案各写一遍再漂移。非美国站写明"本站不判"。 */
export function freshFaceStatsLine(stats, site = 'US') {
  if (site !== 'US') return `> **新面孔门（2026-12-22）只对美国站生效**：${site} 未校准，本轮不判——记未判，不当判过。`;
  if (!stats) return null;
  return `> **新面孔门（2026-12-22）**：触发 ${stats.triggered} 个（通过 ${stats.passed}、淘汰 ${stats.dropped}、缺上架月数待核 ${stats.pending}）；类目新品占比缺数据的候选不触发——记为未判，不当判过。`;
}

export function pickSectionLines({
  picks,
  CUR,
  imageGate,
  referenceRanking,
  funnelView,
  policy = null,
  freshFaceStats = null,
  site = 'US',
  stage34 = null,
}) {
  const anySoft = Object.values(policy?.entryGateModes ?? {}).includes('soft');
  const L = [];
  L.push('', '## 候选品', '');
  // 新面孔门三态（2026-12-22）：初始 md 与回写 md 用同一句文案，不让人以为每条都判过。
  const freshLine = freshFaceStatsLine(freshFaceStats, site);
  if (freshLine) L.push(freshLine, '');
  L.push(
    anySoft
      ? '`#` 是参考先后：本地模型按数据强弱排序；模型没跑成时按统一程序参考分兜底（先扣软门槛风险，再看月销/月销额/BSR/价差与阶段 3 竞争结构等统一参考项）。这里只给进货参考，不是收益预测。能在这里的都是过了硬门槛的候选；软门槛命中只打标签和排序靠后提醒，不淘汰。'
      : '`#` 是参考先后：本地模型按数据强弱排序；模型没跑成时按统一程序参考分兜底（先扣软门槛风险，再看月销/月销额/BSR/价差与阶段 3 竞争结构等统一参考项）。这里只给进货参考，不是收益预测。能在这里的都是已过硬门的候选；提醒不会让未达线的品留在这里。',
    '',
  );
  if (!picks.length) {
    L.push(...emptyCandidateLines(funnelView), '');
  } else {
    L.push(...CANDIDATE_TABLE_HEADER_LINES);
    let n = 0;
    for (const p of picks) {
      n += 1;
      const seen = p.seenBefore ? `看过（${p.seenBefore.day ?? '?'}）` : '新';
      const weak = p.weakest ? `${p.weakest.name} 余 ${Math.round(p.weakest.value * 100) / 100}` : '判不了';
      L.push(
        `| ${n} | ${p.grade?.letter ?? '—'} 级 | ${gradeGapSummary(p)} | ${weak} | ${p.asin} | ${String(p.title ?? '').slice(0, 26)} | ${p.market} | ${CUR}${p.price} | ${p.sales}${p.salesChild ? `（子体 ${p.salesChild.asin}）` : ''} | ${revenueCell(p, CUR)} | ${p.reviews ?? '缺'} | ${p.star ?? '缺'} | ${p.ageMonths ?? '缺'} | ${p.brand ?? '缺'} | ${p.trendYoy == null ? '缺' : `${p.trendYoy}%`} | ${p.costPct == null ? '判不了' : `${p.costPct}%`} | ${p.adSharePct == null ? '判不了' : `${p.adSharePct}%（${p.adKeyword}${p.adShareSource && p.adShareSource.source === 'keyword_detail' ? '，换源 keyword_detail' : ''}）`} | ${adBillLabel(p.adBill)} | ${p.account ? (p.account.quote?.stock === 0 ? `已算（库存0，毛利 ${p.account.grossMarginPct ?? '?'}%）` : `已算（毛利 ${p.account.grossMarginPct ?? '?'}%）`) : '没算（线索）'} | ${p.ipManual?.cleared ? '已签' : '待核'} | ${productRiskCount(p) ? `${productRiskCount(p)} 条` : '—'} | ${p.patentHits === null || p.patentHits === undefined ? '没查' : `${p.patentHits} 条`} | ${p.patentImage ? (patentImageEffective(p)?.cell ?? p.patentImage.level) : imageGate > 0 ? '没查' : '不看'} | ${p.seasonRatio == null ? '判不了' : `${p.seasonRatio}倍`} | ${seen} |`,
      );
    }
    L.push(...candidateDetailLines(picks));
    L.push(...multiChildSectionLines(picks, '**多子体候选的代表子体**：'));
    L.push(...variantDistributionLines(picks));
    L.push(...salesHistoryLines(picks));
    L.push(...keywordRankingLines(picks));
    L.push(...qualificationLines(picks));
    L.push(...stage34ReportLines({stage34, picks}));
    if (picks.some((p) => p.rankingReason || p.softWarnings?.length)) {
      L.push('', '**参考顺序的理由和提醒**（提醒不改变硬门结果）', '');
      let ri = 0;
      for (const p of picks) {
        ri += 1;
        L.push(
          `- ${p.referenceRank ?? ri}. ${p.asin}：${p.rankingReason ?? (referenceRanking.fallbackUsed ? '本地模型未排成（已按统一程序参考分兜底）' : referenceRanking.attempted ? '本地模型没给这一条理由' : '未调用本地模型排序')}${p.softWarnings?.length ? `｜软提醒：${p.softWarnings.join('；')}` : ''}`,
        );
      }
    }
    L.push(
      ...sameGoodsSectionLines(picks, {
        patentText: (p) => patentKeywordConclusionText(p),
        note: '> 同款是拿这个品的主词搜回来的，自己不算。专利按已核实结论写：“本轮未发现相关专利”仍可能有漏检；没核完的才写证据缺口，不等于已过期。',
      }),
    );
  }
  return L;
}

export function patentAdAccountLines({j, picks, SITE, SITE_LABEL, policy}) {
  const L = [];
  const patentImage = j.patentImage ?? {};
  L.push(
    '',
    ...patentImageLines({
      picks,
      dropped: patentImage.dropped ?? [],
      checked: patentImage.checked,
      limit: patentImage.limit,
      stopped: patentImage.stopped,
      site: SITE,
    }),
    '',
  );
  const adAudit = j.adAudit ?? {};
  L.push('', ...adBillSectionLines(picks, adAudit, SITE, SITE_LABEL), '');
  const account = j.account ?? {};
  L.push(
    '',
    ...accountLines({
      picks,
      dropped: account.dropped ?? [],
      accounted: account.accounted ?? 0,
      limit: account.limit ?? 0,
      stopped: account.stopped ?? null,
      minMarginPct: account.minMarginPct ?? policy.minMarginPct ?? 20,
    }),
    '',
  );
  return {lines: L, account};
}

/**
 * 类目池说明（2026-12-25）：结构预筛跳过的类目单列；没跳过时沿用旧文案。没有未验类目返回 []。
 */
export function categoryPoolLines({total = 0, paid = 0, structSkipped = 0} = {}) {
  const t = Number(total) || 0;
  const p = Number(paid) || 0;
  if (t <= p) return [];
  const s = Math.max(0, Number(structSkipped) || 0);
  const rest = Math.max(0, t - p - s);
  return [
    s
      ? `**类目池**：类目候选 ${t} 个里只验了 ${p} 个；没验的 ${t - p} 个里 ${s} 个是结构预筛跳过（可过「变体不超限且上架不超龄」结构线的榜上行不够门槛，验了也不会有候选，不花验证积分），其余 ${rest} 个受 --markets 上限、类目验证最多占预算 40% 截断（不是它们不合格）。`
      : `**类目池**：类目候选 ${t} 个里只验了 ${p} 个；没验的 ${t - p} 个不进本轮判断（受 --markets 上限、类目验证最多占预算 40% 截断，不是它们不合格）。`,
    '',
  ];
}

/** 过闸类目一节：逆势配额提示 + 类目表 + 卖家集中度附注（live 报告与 JSON 回写共用） */
export function passedMarketsLines(passed = []) {
  const list = Array.isArray(passed) ? passed : [];
  const L = ['', '## 过闸的类目', '', ...contrarianReportLines(list)];
  if (!list.length) {
    L.push('没有类目过闸。', '');
    return L;
  }
  L.push(
    '| 类目 | 月销 | 前三份额 | 进入余量 | 同比 | 季节 | 退货率 | 自营 | 新品占比 | 类目风险 | 隐赚榜命中（去重商品） | 涉及方向词 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |',
  );
  for (const m of list) {
    const ms = m.marketSignals ?? {};
    L.push(
      `| ${m.name}${m.contrarian === true ? '（逆势配额）' : ''} | ${m.monthlySales ?? '缺'} | ${m.top3ProductShare ?? '缺'}% | ${m.headroomPct === null || m.headroomPct === undefined ? '缺' : `${m.headroomPct}%`} | ${m.trend?.yoy ?? '无'}% | ${m.seasonal?.ok ? `${m.seasonal.ratio}倍` : '判不了'} | ${ms.returnRate == null ? '缺' : `${ms.returnRate}%（${ms.returnBand ?? '无基准'}）`} | ${ms.amazonOwnedShare == null ? '缺' : `${ms.amazonOwnedShare}%`} | ${ms.newProduct3mShare == null ? '缺' : `${ms.newProduct3mShare}%`} | ${(m.marketRisks ?? []).join('；') || '—'} | ${m.hits} | ${m.wordCount ?? '缺'} |`,
    );
  }
  L.push(...sellerConcentrationMdLines(list));
  return L;
}

/** 被拦掉的类目一节（live 报告与 JSON 回写共用） */
export function blockedMarketsLines(blocked = []) {
  const list = Array.isArray(blocked) ? blocked : [];
  const L = ['', '## 被拦掉的类目', ''];
  if (!list.length) L.push('无。', '');
  else {
    L.push('| 类目 | 卡在哪 |', '| --- | --- |');
    for (const b of list) L.push(`| ${b.name} | ${(b.why ?? []).join('；')} |`);
  }
  return L;
}

/** 广告账一节（live 报告与 JSON 回写共用） */
export function adBillSectionLines(picks, adAudit = {}, site, siteLabel, dropped = adAudit.dropped ?? []) {
  return adBillReportLines({
    picks,
    dropped,
    audited: adAudit.audited,
    limit: adAudit.limit,
    stopped: adAudit.stopped,
    site,
    siteLabel,
  });
}

/** 模型常识闸多批结果合并（live 报告与 JSON 回写共用） */
export function summarizeSenseBlocks(senseBlocks = []) {
  return senseBlocks.reduce(
    (a, b) => {
      a.judged += Number(b.judged) || 0;
      a.veto += Number(b.veto) || 0;
      a.check += Number(b.check) || 0;
      a.tokens += Number(b.tokens) || 0;
      for (const [k, n] of Object.entries(b.transports ?? {})) a.transports[k] = (a.transports[k] ?? 0) + n;
      a.model = a.model ?? b.model ?? null;
      return a;
    },
    {judged: 0, veto: 0, check: 0, tokens: 0, transports: {}, model: null},
  );
}

/** 兄弟类目匹配一节（live 报告与 JSON 回写共用） */
export function siblingCategoriesLines(passed = [], blocked = []) {
  const sibRows = [...(Array.isArray(passed) ? passed : []), ...(Array.isArray(blocked) ? blocked : [])].filter(
    (m) => Array.isArray(m.trendSiblings) && m.trendSiblings.length,
  );
  if (!sibRows.length) return [];
  const L = ['', '## 兄弟类目匹配（趋势二次判断用）', ''];
  L.push('| 类目 | 同比 | 兄弟类目 | 兄弟同比 | 共享词 | 趋势闸 |', '| --- | ---: | --- | ---: | --- | --- |');
  for (const m of sibRows) {
    L.push(
      `| ${m.name} | ${m.trend?.yoy ?? '—'}% | ${m.trendSiblings.map((x) => x.name).join('；')} | ${m.trendSiblings.map((x) => x.yoy).join('；')} | ${[...new Set(m.trendSiblings.flatMap((x) => x.shared ?? []))].join('、')} | ${(m.why?.length ?? 0) ? '拦' : '过'} |`,
    );
  }
  L.push('');
  return L;
}

/** 带风险定语的候选说明与弱相关命中表（live 报告与 JSON 回写共用） */
export function patentWeakNotesLines(picks = []) {
  const notes = (Array.isArray(picks) ? picks : []).filter((p) => p.patentStatus === 'cleared_with_notes');
  if (!notes.length) return [];
  const L = [
    '> 带风险定语的候选**不是“专利安全”**：外观 B/C、弱相关在权等是已核实风险结论；采购和上架前要做针对性法律核查。',
    '',
    '| ASIN | 弱相关命中数 | 提示（公告号 / 标题，前 5 条） |',
    '| --- | ---: | --- |',
  ];
  for (const p of notes) {
    const hits = (p.patentWeakSamples ?? [])
      .map((h) => `${h.no ?? '?'} ${String(h.title ?? '').slice(0, 30)}`)
      .join('；');
    L.push(`| ${p.asin} | ${p.patentWeakHits ?? 0} | ${hits || '—'} |`);
  }
  return L;
}

/** 没进最终候选的单行表格（live 报告与 JSON 回写共用） */
export function notFinalCandidateRow(c) {
  return `| ${c.asin} | ${c.queueStatus ?? '—'} | ${c.queueStage ?? '—'} | ${String(c.queueReason ?? '')
    .replace(/\|/g, '／')
    .slice(0, 90)} |`;
}
