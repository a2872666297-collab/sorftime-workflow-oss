// markdown.mjs — 从最终 blueocean.json 渲染 blueocean.md（2026-12-18 审计修 F-001）；回写统一走 writeback.mjs，只从同一份最终 JSON 渲染 md，关键计数不读运行期内存状态。
import {funnelLines} from './funnel.mjs';
import {autoPatentDeepMdLines} from './auto-patent-deep-render.mjs';
import {queueLines, patentSplitLines} from './queue.mjs';
import {modeBanner, MODE_META} from './playbooks.mjs';
import {linesSentence} from '../../knowledge/thresholds.mjs';
import {
  adPendingLines,
  buyerVoiceLines,
  certificationLines,
  decisionCardLines,
  ipChecklistBlock,
  profileLines,
  sameGoodsImageLines,
  senseReportLine,
  signalTableLines,
} from './report.mjs';
import * as sections from './markdown-sections.mjs';
import {entryPolicyLines} from './entry-policy.mjs';
import {resumedFromNote} from './resume-note.mjs';
import {hasAccountEvidence} from './account-evidence.mjs';
import {ftoTriageLines} from './fto-run.mjs';
import {supplyLeadsMarkdownLines} from './supply-leads-report.mjs';
import {quoteGradeSummaryLine} from './quote-summary.mjs';

const SITE_LABELS = {US: '美国站', GB: '英国站', DE: '德国站'};
const CURRENCY = {US: '$', GB: '£', DE: '€'};

/** 关键计数：md / html / 一致性检查都以它为准（全部从最终 JSON 派生） */
export function summaryOf(result) {
  const j = result ?? {};
  const picks = Array.isArray(j.picks) ? j.picks : [];
  return {
    directions: Array.isArray(j.directions) ? j.directions.length : 0,
    verifiedMarkets:
      (Array.isArray(j.passedMarkets) ? j.passedMarkets.length : 0) +
      (Array.isArray(j.blockedMarkets) ? j.blockedMarkets.length : 0),
    passedMarkets: Array.isArray(j.passedMarkets) ? j.passedMarkets.length : 0,
    qualified: picks.length,
    // 顶部问的是最终候选里有几个带算账证据；沿用上一轮的证据也算。
    accounted: picks.filter(hasAccountEvidence).length,
    calls: j.calls ?? null,
    credits: j.credits ?? null,
  };
}

/**
 * 从最终结果 JSON 渲染 Markdown。
 * @param {object} result blueocean.json 的内容
 * @param {{day?: string|null, site?: string|null}} [opts]
 * @returns {string}
 */
export function renderBlueoceanMarkdown(result, {day = null, site = null} = {}) {
  const j = result ?? {};
  const policy = j.policy ?? {};
  const gates = j.gates ?? {};
  const inputs = j.inputs ?? {};
  const profile = j.profile ?? {};
  const picks = Array.isArray(j.picks) ? j.picks : [];
  const candidates = Array.isArray(j.candidates) ? j.candidates : [];
  const passed = Array.isArray(j.passedMarkets) ? j.passedMarkets : [];
  const blocked = Array.isArray(j.blockedMarkets) ? j.blockedMarkets : [];
  const drops = Array.isArray(j.drops) ? j.drops : [];
  const SITE = String(site ?? profile.site ?? 'US').toUpperCase();
  const SITE_LABEL = SITE_LABELS[SITE] ?? SITE;
  const CUR = CURRENCY[SITE] ?? '$';
  const dayText = day ?? String(j.generatedAt ?? '').slice(0, 10);
  const mode = j.playbook?.mode ?? null;
  const s = summaryOf(j);
  const L = [];

  L.push(...markdownHeaderLines({j, s, mode, dayText, SITE_LABEL, CUR}));
  const referenceRanking = j.referenceRanking ?? {};
  L.push(...rankingNoticeLines({j, picks, gates, policy}));
  L.push(...sellerConstraintLines({inputs, policy}));
  L.push(...profilePolicyLines({j, gates, policy, profile, picks, mode}));
  const imageGate = gates.patentImageGate ?? 100;
  L.push(...gateOverviewLines({j, gates, policy, passed, SITE, SITE_LABEL, CUR, imageGate}));
  const funnel = j.funnel ?? {};
  const funnelView = {
    rows: funnel.rows ?? 0,
    gatePassed: funnel.gatePassed ?? 0,
    deepChecked: funnel.deepChecked ?? 0,
    cheapDrops: funnel.cheapDrops ?? 0,
    skipped: funnel.skipped ?? 0,
    keywordBlocked: funnel.keywordBlocked ?? 0,
    imageChecked: funnel.imageChecked ?? 0,
    imagePaused: funnel.imagePaused ?? 0,
    imageGraded: funnel.imageGraded ?? 0,
    released: funnel.released ?? picks.length,
  };
  const q = j.queue ?? {};
  L.push(...funnelQueueLines({j, picks, candidates, passed, blocked, funnelView, q}));
  L.push(...dropsAndNotFinalLines({drops, q, picks, candidates, policy}));
  L.push(
    ...pickSectionsLines({
      j,
      picks,
      CUR,
      imageGate,
      referenceRanking,
      funnelView,
      policy,
      SITE,
      SITE_LABEL,
    }),
  );
  L.push(...closingLines({j, s, blocked}));
  L.push(...senseAndDisclosureLines({j, s}));
  L.push(...ftoAndPostRunLines(j));
  return [...L, ...supplyLeadsMarkdownLines(j)].join('\n');
}

function markdownHeaderLines({j, s, mode, dayText, SITE_LABEL, CUR}) {
  const L = [];
  L.push(`# 蓝海候选${mode ? ` · ${mode}变体` : ''}（${dayText} · ${SITE_LABEL}）`, '');
  L.push(
    `方向词 ${s.directions} 个 → 验 ${s.verifiedMarkets} 个 → 进入排序 ${s.passedMarkets} 个 → 合格候选 ${s.qualified} 个（算过账 ${s.accounted} 个）`,
    '',
  );
  const quoteLine = quoteGradeSummaryLine(j.picks ?? []);
  if (quoteLine) L.push(quoteLine, '');
  L.push(...sections.indexFilterReportLines(j.indexFilters, CUR), ...sections.closureCardMdLines(j));
  if (j.resumedFrom) {
    const note = resumedFromNote(j.resumedFrom, j.credits, {rewrite: true});
    if (note) L.push(note, '');
  }
  const catRank = j.categoryRanking ?? {};
  const marketTotal = Number(catRank.total ?? 0);
  const marketPaid = Number(catRank.paid ?? s.verifiedMarkets ?? 0);
  L.push(
    ...sections.categoryPoolLines({
      total: marketTotal,
      paid: marketPaid,
      structSkipped: Number(catRank.structPrefilter?.skipped ?? 0) || 0,
    }),
  );
  return L;
}

function rankingNoticeLines({j, picks, gates, policy}) {
  const L = [];
  const weightRanking = j.weightRanking ?? {};
  if (weightRanking.attempted)
    L.push(
      weightRanking.ok
        ? `**重量后顺序**：本地模型 ${weightRanking.model ?? 'qwen4'} 在补完重量后、账之前给 ${weightRanking.ranked} 个候选择先算谁（只看已核过的字段；理由在候选数据 weightRankReason 字段）。`
        : `**重量后顺序**：本地模型没排成（${String(weightRanking.errors?.[0] ?? '未知原因').slice(0, 100)}），按统一程序参考分兜底排序。`,
      '',
    );
  const referenceRanking = j.referenceRanking ?? {};
  if (referenceRanking.attempted)
    L.push(
      referenceRanking.ok
        ? `**参考顺序**：本地模型 ${referenceRanking.model ?? 'qwen4'} 对 ${picks.length} 个过硬门的候选排了先后，理由见候选品表下方。`
        : `**参考顺序**：本地模型没排成（${String(referenceRanking.errors?.[0] ?? '未知原因').slice(0, 100)}），按统一程序参考分兜底排序。`,
      '',
    );
  const entryRankings = Array.isArray(j.entryRankings) ? j.entryRankings : [];
  if (entryRankings.some((x) => x.attempted))
    L.push(
      `**入口顺序**：本地模型先给 ${entryRankings.filter((x) => x.ok).length} 个类目的榜单候选排了先查谁（${entryRankings.filter((x) => x.attempted && !x.ok).length} 个类目模型没排成，按原顺序）。入口排序只看榜单已有的标题/价格/月销/评论/评分/上架月数，看不到后面的成本、库存和专利。`,
      '',
    );
  L.push(
    `**${linesSentence({fulfillmentShareMaxPct: gates.feeShareMax ?? policy.feeShareMax, adShareMaxPct: gates.adShareMax ?? policy.adShareMax})}**`,
    '',
  );
  return L;
}

function sellerConstraintLines({inputs, policy}) {
  const L = [];
  const budgetText =
    inputs.capitalCapUsd != null
      ? `商业预算 $${inputs.capitalCapUsd}`
      : inputs.commercialBudgetCny != null
        ? `商业预算 ¥${inputs.commercialBudgetCny}`
        : '商业预算没显式给';
  if (inputs.capitalCapUsd != null || inputs.commercialBudgetCny != null || policy.minMarginPct != null) {
    L.push(
      `**卖家约束**：${budgetText}${policy.minMarginPct != null ? `、目标毛利 ${policy.minMarginPct}%` : ''}。商业预算在首单到岸成本、广告账和扣广告后利润都算清后，按「首单到岸成本 + 测试广告预算」核对；缺数待核，不提前淘汰。目标毛利未单独指定 --min-margin 时，直接作为本轮毛利率硬门。`,
      '',
    );
  }
  return L;
}

function profilePolicyLines({j, gates, policy, profile, picks, mode}) {
  const L = [];
  L.push(
    '',
    ...profileLines({profile, assumptions: Array.isArray(j.profileAssumptions) ? j.profileAssumptions : []}),
    '',
  );
  if (policy.outputMode === 'card')
    L.push('', ...decisionCardLines({picks, profile, policy, dropped: j.account?.dropped ?? []}), '');
  if (j.entryPolicy) L.push(...entryPolicyLines({entryPolicy: j.entryPolicy, policy}));
  if (mode) {
    const resolved = {lines: gates, changed: j.playbook?.changed ?? [], overridden: j.playbook?.overridden ?? []};
    L.push(modeBanner(mode, resolved), '');
    const meta = MODE_META?.[mode] ?? {};
    if (meta.watch) L.push(`> 这一档的坑：${meta.watch}`, '');
  }
  return L;
}

function gateOverviewLines({j, gates, policy, passed, SITE, SITE_LABEL, CUR, imageGate}) {
  const L = [];
  L.push(`**品来源：隐赚指数（${SITE_LABEL}）。** 候选品是过闸类目在隐赚榜回包里的那几行，不回类目列表另拉货。`, '');
  L.push(...sections.hardGateLines({gates, policy, SITE, SITE_LABEL, CUR, imageGate}));
  L.push(...sections.passedMarketsLines(passed));
  const prHash = j.patentReview?.hash;
  const prText = prHash ? `patent-review.json（sha256 ${prHash}，快照 patent-review.snapshot.json）` : '未部署';
  L.push(`> 外观分级复核：${prText}`, '');
  return L;
}

function funnelQueueLines({j, picks, candidates, passed, blocked, funnelView, q}) {
  const L = [];
  L.push('', '## 这一轮的漏斗', '');
  L.push(...funnelLines(funnelView), '');
  const qc = q.counts ?? {};
  const queueView = {
    stop: q.stop,
    batches: Array.isArray(q.batches) ? q.batches : [],
    decisions: qc.decisions ?? null,
    qualified: picks,
    paused: new Array(qc.paused ?? 0),
    manual: new Array(qc.manual ?? 0),
    rejected: new Array(qc.rejected ?? 0),
    unchecked: new Array(qc.unchecked ?? 0),
  };
  L.push('', '## 候选池与递补', '');
  L.push(
    ...queueLines(queueView, {
      poolSize: q.poolSize ?? 0,
      overflow: q.poolOverflow ?? 0,
      budget: q.creditBudget ?? null,
    }),
    '',
  );
  const adPending = candidates.filter((p) => p?.adValidation?.status === 'pending');
  if (adPending.length) L.push(...adPendingLines({candidates: adPending}), '');
  const exploration = j.exploration ?? {};
  if (exploration.enabled) {
    const d = exploration.decisions ?? {};
    L.push(
      `探索抽查：抽样框 ${exploration.frame?.length ?? 0} 个，抽中 ${exploration.sampled?.length ?? 0} 个，核查 ${exploration.attempted ?? 0} 个，通过 ${exploration.qualified ?? 0} 个（待核实 ${d.pending ?? 0}、已淘汰 ${d.rejected ?? 0}、尚未判定 ${d.undecided ?? 0}）；花费 ${exploration.calls ?? 0} 次调用、${exploration.credits ?? 0} 积分。`,
      '',
    );
  }
  const early = Array.isArray(j.evidencePending) ? j.evidencePending : [];
  if (early.length) {
    const sample = early
      .slice(0, 5)
      .map((x) => x.asin)
      .join('、');
    L.push(
      `> 入口证据待核 ${early.length} 条（缺变体数、重量、包装尺寸或上架月数）：${sample}${early.length > 5 ? '…' : ''}。状态是 pending，不是已淘汰；补证后可复核。`,
      '',
    );
  }
  L.push(...sections.siblingCategoriesLines(passed, blocked));
  return L;
}

function dropsAndNotFinalLines({drops, q, picks, candidates, policy}) {
  const L = [];
  if (drops.length) {
    const byGate = {};
    for (const d of drops) byGate[d.gate] = (byGate[d.gate] ?? 0) + 1;
    L.push('', '## 扫描淘汰留痕', '');
    L.push(
      `按 ASIN 记了 **${drops.length}** 条（首个淘汰原因 + 已知命中条件 + 方向词），完整明细在 \`drops.jsonl\` 和 json 的 \`drops\`。`,
      '',
    );
    L.push('| 闸门 | 条数 |', '| --- | ---: |');
    for (const [g, n] of Object.entries(byGate).sort((a, b) => b[1] - a[1])) L.push(`| ${g} | ${n} |`);
    L.push('');
  }
  if (q.scanStopped) L.push(`> 扫描提前停：${q.scanStopped}`, '');
  if (picks.length) {
    L.push(...patentSplitLines(picks, {want: policy.want ?? null}), '');
    L.push(...sections.patentWeakNotesLines(picks));
  }
  const pickAsins = new Set(picks.map((p) => String(p.asin)));
  const notFinal = candidates.filter(
    (c) => !pickAsins.has(String(c.asin)) && ['paused', 'manual', 'unchecked', 'rejected'].includes(c.queueStatus),
  );
  if (notFinal.length) {
    L.push('', '**没进最终候选的（逐条写原因）**：', '');
    L.push('| ASIN | 状态 | 卡在哪一步 | 原因 |', '| --- | --- | --- | --- |');
    for (const c of notFinal) L.push(sections.notFinalCandidateRow(c));
    L.push(
      '',
      '> rejected＝已核实硬失败（例如亏钱、独立复核确认在权专利有对应特征、1688 无可用报价）；paused＝旧流程的强相关在权自动拦截；unchecked＝预算用完或旧规则误淘汰后还没补查；manual＝旧流程遗留状态，本轮缺证据按等级继续，正常应为 0。',
      '',
    );
  }
  return L;
}

function pickSectionsLines({j, picks, CUR, imageGate, referenceRanking, funnelView, policy, SITE, SITE_LABEL}) {
  const L = [];
  const freshFaceStats = sections.freshFaceStatsOf(j, picks);
  const baseSec = {picks, CUR, imageGate, referenceRanking, funnelView, policy, freshFaceStats, site: SITE};
  L.push(...sections.pickSectionLines({...baseSec, stage34: j.stage34 ?? null}));

  const patentAdAccount = sections.patentAdAccountLines({j, picks, SITE, SITE_LABEL, policy});
  L.push(...patentAdAccount.lines);

  if (picks.length) {
    L.push(...signalTableLines(picks), '');
    L.push(...certificationLines(picks, {site: SITE, siteLabel: SITE_LABEL}), '');
    const bv = buyerVoiceLines(picks);
    if (bv.length) L.push(...bv, '');
    if (j.buyerVoice?.stopped) L.push(`> 买家原声没查完：${j.buyerVoice.stopped}`, '');
    const img = sameGoodsImageLines(picks);
    if (img.length) L.push(...img, '');
    if (j.sameGoodsImage?.stopped) L.push(`> 图搜同款没查完：${j.sameGoodsImage.stopped}`, '');
    L.push(...ipChecklistBlock(SITE), '');
  }
  return L;
}

function closingLines({j, s, blocked}) {
  const L = [];
  L.push(...sections.blockedMarketsLines(blocked));
  L.push('', `调用 ${s.calls ?? '缺'} 次，积分约 ${s.credits ?? '缺'}（记账口径）。`, '');
  const sb = j.scoreboard;
  if (sb?.registered) {
    L.push(
      `> 已登记观察名单 ${sb.registered} 个（名单共 ${sb.total} 个）；2–3 周后跑 \`${sb.recheckCommand}\` 看涨跌。**验证要等时间**，不是说这些品已经涨。`,
      '',
    );
  } else if (sb?.error) L.push(`> 观察名单没登记成：${sb.error}`, '');
  if (j.budgetStop)
    L.push(`> ⚠️ 这一轮**没跑完**：${j.budgetStop}。停在这里之后没查到的品没有进候选——别把“没查”当成“过了关”。`, '');
  return L;
}

function senseAndDisclosureLines({j, s}) {
  const L = [];
  const sense = Array.isArray(j.sellerSense) ? j.sellerSense : [];
  const warnings = Array.isArray(j.sellerSenseWarnings) ? j.sellerSenseWarnings : [];
  if (sense.length) {
    const agg = sections.summarizeSenseBlocks(sense);
    L.push(senseReportLine(agg), '');
    if (warnings.length) {
      L.push('**模型常识闸提示（只作风险提示，不删候选；请人工复核）**：', '');
      L.push('| ASIN | 类目 | 标题 | 模型结论 | 模型给的理由 |', '| --- | --- | --- | --- | --- |');
      for (const x of warnings.slice(0, 12))
        L.push(
          `| ${x.asin} | ${x.category} | ${x.title} | ${x.verdict === 'veto' ? '建议不做' : '建议核'} | ${x.reason || x.code || '—'} |`,
        );
      if (warnings.length > 12) L.push(`| … | 其余 ${warnings.length - 12} 条略 | | | |`);
      L.push('');
    }
  } else {
    L.push('常识闸：这一轮本地模型不在、也没配云端 AI，**这一层没跑**——只靠关键词地板兜底。', '');
  }

  L.push(
    s.accounted > 0
      ? '> 候选按 A/B/C/D 证据等级放行：有算账证据也带缺口，缺成本、广告或专利结论都按等级披露，不代表已验证或保证盈利。账来自深挖同一套表，1688 库存 0 要问供应商；商标 / 版权仍是人工核。'
      : '> 候选按 A/B/C/D 证据等级放行：这一轮最终候选里没有算账证据，拿货价、关税、毛利都没算，只是带缺口的候选，不是已验证或“值得做”。',
    '',
  );
  if ((j.ipManual?.pending ?? 0) > 0) {
    L.push(`> 商标 / 版权：签收 ${j.ipManual.cleared} 个、待核 ${j.ipManual.pending} 个（**待核不算可做**）。`, '');
  }
  return L;
}

function ftoAndPostRunLines(j) {
  const L = [];
  const ftoItems = Array.isArray(j.ftoTriage?.items) ? j.ftoTriage.items : [];
  L.push(...ftoTriageLines(ftoItems, {curlyQuotes: true}), ...autoPatentDeepMdLines(j));

  if (j.postRunWriteback) {
    const w = j.postRunWriteback;
    L.push(
      '## 写回补录（postRunWriteback，可复现：node selection-engine/audit/blueocean-writeback.mjs --run=<本目录>）',
      '',
    );
    L.push(`- 时间：${w.at ?? '缺'}｜内容：${w.kind ?? '缺'}`);
    if (w.reason) L.push(`- 说明：${w.reason}`);
    if (w.creditsThisAction != null) L.push(`- 本次动作积分：${w.creditsThisAction}`);
    L.push('');
  }
  return L;
}
