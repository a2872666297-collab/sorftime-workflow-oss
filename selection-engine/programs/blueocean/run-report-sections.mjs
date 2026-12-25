// run-report-sections.mjs — 蓝海运行报告门槛/漏斗/候选状态/页脚分节（从 run-report.mjs 拆出，逐字搬移）
import {funnelLines} from './funnel.mjs';
import {queueLines, patentSplitLines} from './queue.mjs';
import {adPendingLines, econPrecheckLine} from './report.mjs';
import {patentCountriesFor} from './signals.mjs';
import {ftoTriageLines} from './fto-run.mjs';
import {autoPatentDeepLines} from './auto-patent-deep-render.mjs';
import {candidateSectionLines} from './run-report-candidates.mjs';
import {reportDetailLines} from './run-report-details.mjs';
import {hasAccountEvidence} from './account-evidence.mjs';
import {patentLookupLimitLabel} from './patent-lookup-limit.mjs';
import * as sections from './markdown-sections.mjs';

export function reportGateLines(ctx) {
  const {
    MODE,
    SITE,
    SITE_LABEL,
    CUR,
    POLICY,
    NEW_FACE_MONTHS,
    NEW_FACE_GATE,
    TREND_MIN,
    TOP3_MAX,
    HEADROOM_MIN,
    FEE_SHARE_MAX,
    AD_GATE_ON,
    AD_SHARE_MAX,
    AD_AUDIT_N,
    P_REVIEW_MAX,
    P_SALES_MIN,
    P_SALES_MAX,
    P_RATING_MIN,
    P_AGE_MAX_MONTHS,
    P_PRICE_MIN,
    P_PRICE_MAX,
    MARKET_LINES,
    DROP_LOG,
  } = ctx;
  const L = [];
  // 2026-12-19 复核补：硬门说明按画像入口策略动态写——有软门槛时不能再说“不达线就淘汰”
  const entryModes = POLICY.entryGateModes ?? {};
  const softGateLabels = [
    entryModes.ageMaxMonths === 'soft' ? '上架月数' : null,
    entryModes.maxVariationCount === 'soft' ? '变体数' : null,
    entryModes.priceBand === 'soft' ? '售价带' : null,
    entryModes.salesBand === 'soft' ? '月销带' : null,
    entryModes.certification === 'soft' ? '认证' : null,
  ].filter(Boolean);
  const anySoftGate = softGateLabels.length > 0;
  L.push(
    anySoftGate
      ? '## 门槛（画像策略：硬门槛不达线淘汰，软门槛只打标签+排序靠后，不淘汰）'
      : '## 硬门（不达线就淘汰，不进候选）',
    '',
  );
  L.push(
    anySoftGate
      ? `> 2026-12-19 起入口门槛随画像策略走：带「软门槛」标记的条目不淘汰（只打标签进提醒、排序靠后），其余硬门不通过就淘汰。本轮软门槛：${softGateLabels.join('、')}。排序模型只改先后，不改谁合格。**本轮专利核查通过，不代表不存在任何专利风险。**`
      : '> 2026-12-17 复盘改正：下面的类目/品级/费用/广告/同款/季节线是入口硬门，不通过就淘汰，不再当软提醒留在候选里。排序模型只对已过硬门的候选排先后，不改谁合格。**本轮专利核查通过，不代表不存在任何专利风险。**',
    '',
  );
  L.push(`- 类目在涨：最近完整月 vs 去年同月 > ${TREND_MIN}%（同比，避开季节性；比上个月会被旺季骗）`);
  L.push(
    `- 前三产品份额 < ${TOP3_MAX}%`,
    `- 进入余量 ≥ ${HEADROOM_MIN}%（评论 ≤500 的品占类目月销的比例；低 = 被老品焊死，新人只能捡渣）`,
    `- 不是季节脉冲：峰值/淡季 ≥ 5 倍、或一年 ≥5 个月休眠的不要（季节爆款的货到仓正好撞淡季；--no-season-gate 可关）`,
    // 两道"新人挤不进去"的门只对美国站生效（2026-12-22 复评）：非美国站照实写"不判"。
    sections.newFaceGateLine(SITE, SITE_LABEL, MARKET_LINES, NEW_FACE_MONTHS ?? 12, NEW_FACE_GATE),
  );
  L.push(
    `- 运费算得过来：履约费占售价 ≤ ${FEE_SHARE_MAX}%（超了算不过账；2026-12-10 植物架实测占 35.4%、毛利只剩 9%）`,
  );
  L.push(econPrecheckLine({dropped: (DROP_LOG ?? []).filter((d) => d?.gate === '经济预检').length}));
  L.push(
    AD_GATE_ON
      ? `- 广告（入口软标签）：主词广告占比 > ${AD_SHARE_MAX}% 只打标签、不淘汰（用**这个品自己的反查词**算：点击占比最高的那个词的推荐点击价 ÷ 转化率 ÷ 本品售价；算不出标"判不了"）；经济预检和完整广告账硬判（广告账没达线就淘汰，最终还有扣广告后每单 >0）`
      : `- 广告：**${SITE_LABEL}广告盈利能力未验证**——数据源没有这站转化率，不硬判不合格；缺口写进候选等级继续，不冒充已验证。`,
  );
  if (!AD_GATE_ON) {
    L.push(
      `  - ${SITE_LABEL}能算的只有：类目涨没涨、运费压不压得住、品级够不够、单品季节。广告盈利能力是未核实的等级缺口，本轮不会把它叫做完整经营合格候选`,
    );
  } else if (AD_AUDIT_N > 0) {
    L.push(
      `- 广告账：候选排出来以后，给前 ${AD_AUDIT_N} 个各查一遍流量词、每个词的点击价和转化率，算每单广告费、全广告占售价、估算 TACOS；广告账没达线就淘汰。最终还算“扣广告后每单 >0”（明细见下面"广告账"一节）`,
    );
  } else {
    L.push(
      '- 广告账：这一轮 `--ad-audit=0`，完整广告账没查。缺口写进候选 A/B/C/D 等级继续，不转人工；**主词广告估算不能冒充完整广告验证**',
    );
  }
  const gradeSoft = [];
  if (entryModes.salesBand === 'soft') gradeSoft.push(`月销 ${sections.salesLimitText(P_SALES_MIN, P_SALES_MAX)}`);
  if (entryModes.priceBand === 'soft') gradeSoft.push(`售价 ${CUR}${P_PRICE_MIN}–${CUR}${P_PRICE_MAX}`);
  if (entryModes.ageMaxMonths === 'soft')
    gradeSoft.push(P_AGE_MAX_MONTHS == null ? '上架不限（越老排序越靠后）' : `上架 ≤ ${P_AGE_MAX_MONTHS} 个月`);
  if (!gradeSoft.length) {
    L.push(
      `- 品级：评论 ≤ ${P_REVIEW_MAX}、月销 ${sections.salesLimitText(P_SALES_MIN, P_SALES_MAX)}（多子体候选按子体最高月销判；${P_SALES_MAX == null ? '不设上限，>3000 只打标签交竞争结构分析、不再自动淘汰' : `超过上限${MODE === '精品' || MODE === '品牌化' ? '是头部，这一档要吃的是入场位置、不是头部' : '是爆款，不是蓝海'}`}）、评分 ≥ ${P_RATING_MIN}、售价 ${CUR}${P_PRICE_MIN}–${CUR}${P_PRICE_MAX}（当地货币）、${P_AGE_MAX_MONTHS == null ? '上架不限' : `上架 ≤ ${P_AGE_MAX_MONTHS} 个月`}、排除已知大牌`,
      '',
    );
  } else {
    const gradeHard = [`评论 ≤ ${P_REVIEW_MAX}`];
    if (entryModes.salesBand !== 'soft')
      gradeHard.push(
        `月销 ${P_SALES_MIN}–${P_SALES_MAX}（多子体候选按子体最高月销判；超过上限${MODE === '精品' || MODE === '品牌化' ? '是头部，这一档要吃的是入场位置、不是头部' : '是爆款，不是蓝海'}）`,
      );
    gradeHard.push(`评分 ≥ ${P_RATING_MIN}`);
    if (entryModes.priceBand !== 'soft') gradeHard.push(`售价 ${CUR}${P_PRICE_MIN}–${CUR}${P_PRICE_MAX}（当地货币）`);
    if (entryModes.ageMaxMonths !== 'soft' && P_AGE_MAX_MONTHS != null)
      gradeHard.push(`上架 ≤ ${P_AGE_MAX_MONTHS} 个月`);
    gradeHard.push('排除已知大牌');
    L.push(
      `- 品级硬门：${gradeHard.join('、')}`,
      '',
      `- 品级软门槛（只打标签+排序靠后，不淘汰）：${gradeSoft.join('、')}`,
      '',
    );
  }
  return L;
}

export function reportComplianceGateLines(ctx) {
  const {
    SITE,
    POLICY,
    borrowedWords,
    PATENT_CHECK,
    PATENT_DENSE_MAX,
    PATENT_LEGAL_LOOKUPS,
    IP_DEPTH,
    PATENT_COUNTRY,
    SAME_GOODS_GATE,
    SAME_GOODS_LINES,
    MARKET_LINES,
    PRODUCT_SIGNAL_LINES,
    PRODUCT_TREND_MIN,
    PATENT_IMAGE_GATE,
    PATENT_IMAGE_LOOKUPS,
    PATENT_REVIEW_HASH,
    passed,
  } = ctx;
  const L = [];
  L.push(`- 卖家禁忌：枪械弹药 / 防身警械 / 烟具电子烟 / 二手翻新回收，标题命中就拦（不看画像）`);
  if (SITE === 'DE')
    L.push('  - 德国站注意：禁忌词表是英文/中文写的，德语标题基本命中不了，这一层实际上靠下面那道常识闸兜底');
  if (borrowedWords) L.push(`- 方向词：${borrowedWords}`);
  L.push(
    `- 常识闸：本地模型用"1688 进货、发 FBA、贴自己牌"的眼光过一遍标题，判"别做"的拦（没开模型时这一层不存在，报告写清）`,
  );
  L.push(
    PATENT_CHECK
      ? `- 专利（关键词级）：用这个品的**货名**（去牌子前 5 个实词，和深挖同一个词）查官方专利库——命中 ≥ ${PATENT_DENSE_MAX} 条的沉底并标"待核"；0 条写"未检出"，不等于没有专利（一次约 60 积分）${PATENT_LEGAL_LOOKUPS > 0 ? `；相关命中自动核法律状态，核验范围：${patentLookupLimitLabel(PATENT_LEGAL_LOOKUPS)}（每件 150 积分；到预算线才停）。AI 判无关的不再抽查（法律在权也不代表与本商品相关）并给“本轮未发现相关专利、可能有漏检”的结论。强相关在权发明自动第二遍读权利要求：无对应特征是通过结论、明确有对应特征才淘汰，只有复核无结论才写证据缺口` : '；这一轮没核法律状态（--patent-legal-lookups=0），在权与否是证据缺口'}`
      : '- 专利：这一轮 `--no-patent`，没查（**没查 ≠ 没风险**）',
    '',
  );
  L.push(
    `- IP 调查深度：--ip-depth=${IP_DEPTH?.key ?? 'standard'}（${IP_DEPTH?.label ?? '标准'}）。${IP_DEPTH?.expandQueries ? `会做标题短语/申请人扩展检索（最多 ${IP_DEPTH.extraQueryCap ?? 0} 次额外调用，60 积分/次）与翻页（最多 ${IP_DEPTH.pageCap ?? 1} 页/词）；权利要求送审 ${IP_DEPTH?.independentClaims ? '全部独立权利要求' : '只权利要求 1'}；在权外观看 ${IP_DEPTH?.designPhotos === 0 ? '全套附图' : `${IP_DEPTH?.designPhotos ?? 1} 张附图`}。` : '不做扩展检索/翻页；只读最相关在权发明的权利要求 1，外观看搜索命中带回的那张图。'}仍只是 FTO 初筛，不是法律意见。`,
  );
  if (SAME_GOODS_GATE) {
    L.push(
      `- 同款没焊死：拿这个品的主词搜同款，同款最高评论 ≥ ${SAME_GOODS_LINES.maxReviews}、近一年卖得动（月销 ≥ ${SAME_GOODS_LINES.sellingMonthly}）的新面孔 < ${SAME_GOODS_LINES.minFreshSelling} 个、**且类目进入余量 < ${SAME_GOODS_LINES.headroomMin}%** 的不要（自定线；三条同时成立才算焊死——类目余量宽、新人分得到量时，同款里有老链接不算焊死）`,
    );
  }
  // 看货信号（2026-12-11 补）：这些线只贴标签、排序时沉底，不硬砍
  L.push(sections.marketSignalLine(SITE, MARKET_LINES));
  L.push(
    `- 单品信号（自定线，只提醒/沉底）：buybox 是亚马逊、跟卖 ≥ ${PRODUCT_SIGNAL_LINES.sellerCountMax}、变体 > ${PRODUCT_SIGNAL_LINES.variationCountMax}、原价虚高 ≥ ${PRODUCT_SIGNAL_LINES.listPriceGapMaxPct}%、比类目均价贵 ≥ ${PRODUCT_SIGNAL_LINES.priceVsMarketMaxPct}%、单品走势低于 ${PRODUCT_TREND_MIN}%`,
  );
  L.push(
    POLICY.dropCertRequired
      ? '- 认证（硬门）：画像里没有认证能力，需要认证的品直接不进候选'
      : '- 认证 / 类目审核（软门槛，只打标签不淘汰）：本地知识给提示，**不否决**；认证是成本不是禁区',
  );
  L.push(
    `- 专利受理局：${(PATENT_COUNTRY.length ? PATENT_COUNTRY : patentCountriesFor(SITE)).join(' / ')}（跟站点走；--patent-country 可改）`,
  );
  L.push(
    PATENT_IMAGE_GATE > 0
      ? `- 外观专利：默认查前 ${PATENT_IMAGE_GATE} 个（每个约 450 积分 + 核 ${PATENT_IMAGE_LOOKUPS} 件状态）；有在权命中先核状态、看图复核，A/B/C 风险是已核实结论、单列展示；只有视觉没核完才记证据缺口继续，不转人工；--patent-image-gate=0 关`
      : `- 外观专利：这一轮没查（${SITE === 'US' ? '--patent-image-gate=0' : '英德站不默认跑，图搜库以美国为主'}）——**没查 ≠ 安全**`,
  );
  L.push(...sections.passedMarketsLines(passed));
  L.push(
    `> 外观分级复核：${PATENT_REVIEW_HASH ? `patent-review.json（sha256 ${PATENT_REVIEW_HASH}，快照 patent-review.snapshot.json）` : '未部署（看图存疑也按等级缺口继续，不转人工、不自动暂停）'}`,
    '',
  );
  return L;
}

export function reportQueueDropLines(ctx) {
  const {
    passed,
    blocked,
    FUNNEL_C,
    pipeline,
    poolSizeTotal,
    poolOverflow,
    CREDIT_BUDGET,
    adPendingCandidates,
    exploration,
    EARLY_PENDING,
    DROP_LOG,
    scanStopped,
  } = ctx;
  const L = [];
  L.push('', '## 这一轮的漏斗', '');
  L.push(...funnelLines(FUNNEL_C), '');
  L.push('', '## 候选池与递补', '');
  L.push(...queueLines(pipeline, {poolSize: poolSizeTotal, overflow: poolOverflow, budget: CREDIT_BUDGET}), '');
  if (adPendingCandidates.length) {
    L.push(...adPendingLines({candidates: adPendingCandidates}), '');
  }
  if (exploration.enabled) {
    const d = exploration.decisions ?? {};
    L.push(
      `探索抽查：抽样框 ${exploration.frame.length} 个，抽中 ${exploration.sampled.length} 个，核查 ${exploration.attempted} 个，通过 ${exploration.qualified} 个（待核实 ${d.pending ?? 0}、已淘汰 ${d.rejected ?? 0}、尚未判定 ${d.undecided ?? 0}）；花费 ${exploration.calls} 次调用、${exploration.credits} 积分。探索通过者不占主队列 \`want\` 名额，但同样进入候选并按同一标准排序。`,
      '',
    );
  }
  if (EARLY_PENDING.length) {
    const sample = EARLY_PENDING.slice(0, 5)
      .map((x) => x.asin)
      .join('、');
    L.push(
      `> 入口证据待核 ${EARLY_PENDING.length} 条（缺变体数、重量、包装尺寸或上架月数）：${sample}${EARLY_PENDING.length > 5 ? '…' : ''}。状态是 pending，不是已淘汰；补证后可复核。`,
      '',
    );
  }
  L.push(...sections.siblingCategoriesLines(passed, blocked));
  if (DROP_LOG.length) {
    const byGate = {};
    for (const d of DROP_LOG) byGate[d.gate] = (byGate[d.gate] ?? 0) + 1;
    L.push('', '## 扫描淘汰留痕', '');
    L.push(
      `按 ASIN 记了 **${DROP_LOG.length}** 条（首个淘汰原因 + 已知命中条件 + 方向词），完整明细在 \`drops.jsonl\` 和 json 的 \`drops\`。`,
      '',
    );
    L.push('| 闸门 | 条数 |', '| --- | ---: |');
    for (const [g, n] of Object.entries(byGate).sort((a, b) => b[1] - a[1])) L.push(`| ${g} | ${n} |`);
    L.push('');
  }
  if (scanStopped) L.push(`> 扫描提前停：${scanStopped}`, '');
  return L;
}

export function reportStatusLines(ctx) {
  const {WANT, picks, pipeline} = ctx;
  const L = [];
  // 五态里的前两档分开统计（2026-12-11 用户定调）：cleared 优先，cleared_with_notes 单列披露
  if (picks.length) {
    L.push(...patentSplitLines(picks, {want: WANT}), '');
    L.push(...sections.patentWeakNotesLines(picks));
  }
  if (pipeline.paused.length || pipeline.manual.length || pipeline.unchecked.length || pipeline.rejected.length) {
    L.push('', '**没进最终候选的（逐条写卡在哪）**：', '');
    L.push('| ASIN | 状态 | 卡在哪一步 | 原因 |', '| --- | --- | --- | --- |');
    for (const c of [...pipeline.paused, ...pipeline.manual, ...pipeline.unchecked, ...pipeline.rejected])
      L.push(sections.notFinalCandidateRow(c));
    L.push(
      '',
      '> rejected＝已核实硬失败（亏钱、独立复核确认在权专利有对应特征、1688 无可用报价）；paused＝旧流程的强相关在权自动拦截；unchecked＝预算用完或旧规则误淘汰后还没补查；manual＝旧流程状态，本轮正常应为 0，缺证据按等级继续。',
      '',
    );
  }
  return L;
}

export function reportDetailFooterLines(ctx) {
  const {PATENT_CHECK, picks, FUNNEL, patentImage, ipManual, ftoTriages, account} = ctx;
  const L = [];
  // 候选品一节（写法与拆分前逐字一致）交给 run-report-candidates.mjs
  L.push(...candidateSectionLines(ctx));
  // 外观/广告账/算账/信号/被拦类目/页脚交给 run-report-details.mjs
  L.push(...reportDetailLines(ctx));
  // FTO triage 底稿汇总交给 fto-run.mjs
  L.push(...ftoTriageLines(ftoTriages), ...autoPatentDeepLines(ctx.autoPatentDeep));
  const patentNote = !PATENT_CHECK
    ? '专利没查（--no-patent）'
    : patentImage.checked > 0
      ? `关键词专利查了 ${FUNNEL.patentKeywordChecked} 个、外观图搜查了 ${patentImage.checked} 个（其中 ${picks.filter((p) => p.patentStatus === 'graded' && p.patentImage).length} 个按等级缺口继续）`
      : `关键词专利查了 ${FUNNEL.patentKeywordChecked} 个，外观图搜没跑`;
  L.push(
    picks.some(hasAccountEvidence)
      ? '> 最终候选按 A/B/C/D 证据等级放行；缺成本、缺广告、缺专利结论都写等级缺口，不代表已验证或保证盈利。账来自深挖同一套表，1688 显示库存 0 只作提醒（下单前问供应商，不计等级），库存没返回才记缺口；商标 / 版权没有接口，仍只给核对清单。'
      : `> 候选按 A/B/C/D 证据等级放行：这一轮最终候选里没有算账证据（${patentNote}）；拿货价、关税、毛利都没算，只是带缺口的候选，不是已验证或"值得做"。`,
    '',
  );
  if (ipManual.pending > 0) {
    L.push(
      `> 商标 / 版权：签收 ${ipManual.cleared} 个、待核 ${ipManual.pending} 个（**待核不算可做**）。签收文件放 \`${ipManual.dir}/<ASIN>.json\`，格式 \`{"trademark":true,"copyright":true,"by":"谁","date":"YYYY-MM-DD"}\`；没有接口，只能人工核完再签。`,
      '',
    );
  }
  return [...L, ...sections.supplyLeadsMarkdownLines({candidates: ctx.candidateData ?? [], picks, account})];
}
