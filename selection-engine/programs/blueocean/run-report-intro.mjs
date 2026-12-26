// run-report-intro.mjs — 蓝海运行报告开头/口径与画像卡分节（从 run-report-sections.mjs 拆出）
import {modeBanner, MODE_META} from './playbooks.mjs';
import {decisionCardLines, profileLines} from './report.mjs';
import {entryPolicyLines} from './entry-policy.mjs';
import {linesSentence} from '../../knowledge/thresholds.mjs';
import {resumedFromNote} from './resume-note.mjs';
import {hasAccountEvidence} from './account-evidence.mjs';
import * as sections from './markdown-sections.mjs';
import {quoteGradeSummaryLine} from './quote-summary.mjs';

export function reportHeaderLines(ctx) {
  const {
    resumedFrom,
    actualCredits,
    day,
    MODE,
    SITE_LABEL,
    directions,
    byMarket,
    candidates,
    passed,
    picks,
    weightRanking,
    referenceRanking,
    entryRankings,
  } = ctx;
  const L = [];
  L.push(`# 蓝海候选${MODE ? ` · ${MODE}变体` : ''}（${day} · ${SITE_LABEL}）`, '');
  L.push(
    `方向词 ${directions.length} 个 → 类目候选 ${byMarket.size} 个 → 验 ${candidates.length} 个 → 进入排序 ${passed.length} 个 → 合格候选 ${picks.length} 个（算过账 ${picks.filter(hasAccountEvidence).length} 个）`,
    '',
  );
  const quoteLine = quoteGradeSummaryLine(picks);
  if (quoteLine) L.push(quoteLine, '');
  if (resumedFrom) {
    const cur = typeof actualCredits === 'function' ? Number(actualCredits()) : null;
    const note = resumedFromNote(resumedFrom, cur);
    if (note) L.push(note, '');
  }
  const structSkippedN = (ctx.structSkipped ?? []).length;
  L.push(...sections.categoryPoolLines({total: byMarket.size, paid: candidates.length, structSkipped: structSkippedN}));
  if (weightRanking.attempted)
    L.push(
      weightRanking.ok
        ? `**重量后顺序**：本地模型 ${weightRanking.model ?? 'qwen4'} 在补完重量后、账之前给 ${weightRanking.ranked} 个候选择先算谁（只看已核过的字段；理由在候选数据 weightRankReason 字段）。`
        : `**重量后顺序**：本地模型没排成（${String(weightRanking.errors?.[0] ?? '未知原因').slice(0, 100)}），按统一程序参考分兜底排序。`,
      '',
    );
  if (referenceRanking.attempted)
    L.push(
      referenceRanking.ok
        ? `**参考顺序**：本地模型 ${referenceRanking.model ?? 'qwen4'} 对 ${picks.length} 个过硬门的候选排了先后，理由见候选品表下方。`
        : `**参考顺序**：本地模型没排成（${String(referenceRanking.errors?.[0] ?? '未知原因').slice(0, 100)}），按统一程序参考分兜底排序。`,
      '',
    );
  if (entryRankings.some((x) => x.attempted))
    L.push(
      `**入口顺序**：本地模型先给 ${entryRankings.filter((x) => x.ok).length} 个类目的榜单候选排了先查谁（${entryRankings.filter((x) => x.attempted && !x.ok).length} 个类目模型没排成，按原顺序）。入口排序只看榜单已有的标题/价格/月销/评论/评分/上架月数，看不到后面的成本、库存和专利。`,
      '',
    );
  return L;
}

export function reportRuleProfileLines(ctx) {
  const {
    MODE,
    SITE_LABEL,
    CUR,
    RESOLVED,
    PROFILE,
    PROFILE_ASSUMPTIONS,
    POLICY,
    ENTRY_POLICY,
    categoryCache,
    CAPITAL_CAP,
    MARGIN_PCT,
    FEE_SHARE_MAX,
    AD_SHARE_MAX,
    picks,
    account,
  } = ctx;
  const L = [];
  // 规则版本 + 本轮实际用的线（2026-12-10）：不写这行，历史报告没法横比，也看不出哪套口径
  L.push(`**${linesSentence({fulfillmentShareMaxPct: FEE_SHARE_MAX, adShareMaxPct: AD_SHARE_MAX})}**`, '');
  // 卖家约束（2026-12-17 统一）：商业预算和毛利目标都是“成本齐全后”的硬门；缺数待核，不提前误淘汰
  if (CAPITAL_CAP !== null || MARGIN_PCT !== null) {
    L.push(
      `**卖家约束**：${CAPITAL_CAP !== null ? `商业预算 $${CAPITAL_CAP}` : '商业预算没显式给'}${MARGIN_PCT !== null ? `、目标毛利 ${MARGIN_PCT}%` : ''}。商业预算在首单到岸成本、广告账和扣广告后利润都算清后，按「首单到岸成本 + 测试广告预算」核对；缺数待核，不提前淘汰。目标毛利未单独指定 --min-margin 时，直接作为本轮毛利率硬门；仍会带进深挖。`,
      '',
    );
  }
  // 画像卡 + 新手决策卡（2026-12-11）：先告诉用户"我按什么条件选"，再给 3 张能执行的卡（前置本轮质量与完整度卡）
  L.push(...sections.closureAndLines(ctx, profileLines({profile: PROFILE, assumptions: PROFILE_ASSUMPTIONS})));
  if (ENTRY_POLICY) L.push(...entryPolicyLines({entryPolicy: ENTRY_POLICY, policy: POLICY}));
  if (categoryCache && (categoryCache.reportHits || categoryCache.trendHits || categoryCache.trendSkipped))
    L.push(
      `**类目验证省钱**：报告当日缓存命中 ${categoryCache.reportHits} 个｜走势缓存命中 ${categoryCache.trendHits} 个｜报告粗筛跳过走势 ${categoryCache.trendSkipped} 个（没花 25 积分/个）。`,
      '',
    );
  if (POLICY.outputMode === 'card')
    L.push('', ...decisionCardLines({picks, profile: PROFILE, policy: POLICY, dropped: account.dropped}), '');
  // 打了档：说清是哪一档、改了哪几条、这档做不到什么（2026-12-10 用户定调）
  if (MODE) {
    L.push(modeBanner(MODE, RESOLVED), '');
    const meta = MODE_META[MODE] ?? {};
    if (meta.watch) L.push(`> 这一档的坑：${meta.watch}`, '');
  }
  L.push(
    `**品来源：隐赚指数（${SITE_LABEL}）。** 候选品是过闸类目在隐赚榜回包里的那几行，不回类目列表另拉货（2026-12-10 用户定调）。 ${sections.indexFilterReportLine({priceMin: ctx.INDEX_PRICE_MIN, priceMax: ctx.INDEX_PRICE_MAX, salesMin: ctx.INDEX_SALES_MIN, salesMax: ctx.INDEX_SALES_MAX}, CUR) ?? ''}`,
    '',
  );
  return L;
}
