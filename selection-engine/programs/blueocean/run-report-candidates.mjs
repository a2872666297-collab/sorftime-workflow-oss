// run-report-candidates.mjs — 蓝海运行报告里的“候选品”一节（2026-12-18 从 blueocean.mjs 拆出，行为不变）
//
// 只做渲染：输入是运行期上下文，输出是 Markdown 行数组；不读写文件、不改候选、不花积分。
import {emptyCandidateLines} from './funnel.mjs';
import {adBillLabel, patentImageEffective, productRiskCount} from './report.mjs';
import {patentKeywordConclusionText} from './patent-conclusion.mjs';
import {gradeGapSummary} from './grade-summary.mjs';
import {revenueCell, variantDistributionLines, keywordRankingLines} from './revenue-view.mjs';
import {salesHistoryLines} from './sales-history.mjs';
import {qualificationLines} from './qualification-states.mjs';
import {stage34ReportLines} from './stage34-report.mjs';
import {
  CANDIDATE_TABLE_HEADER_LINES,
  candidateDetailLines,
  multiChildSectionLines,
  sameGoodsSectionLines,
} from './candidate-table-parts.mjs';
import {freshFaceStatsLine, freshFaceStatsOf} from './markdown-sections.mjs';

/** @param {object} ctx @returns {string[]} */
export function candidateSectionLines(ctx) {
  const {
    SITE,
    CUR,
    AD_GATE_ON,
    PATENT_CHECK,
    PATENT_DENSE_MAX,
    PATENT_IMAGE_GATE,
    picks,
    referenceRanking,
    FUNNEL_C,
    POLICY,
    DROP_LOG,
    EARLY_PENDING,
    stage34 = null,
  } = ctx;
  const anySoftGate = Object.values(POLICY?.entryGateModes ?? {}).includes('soft');
  const L = [];
  L.push('', '## 候选品', '');
  L.push(
    anySoftGate
      ? '`#` 是参考先后：本地模型按数据强弱排序；模型没跑成时按统一程序参考分兜底（先扣软门槛风险，再看月销/月销额/BSR/价差与阶段 3 竞争结构等统一参考项）。这里只给进货参考，不是收益预测。能在这里的都是过了硬门槛的候选；软门槛命中只打标签和排序靠后提醒，不淘汰。'
      : '`#` 是参考先后：本地模型按数据强弱排序；模型没跑成时按统一程序参考分兜底（先扣软门槛风险，再看月销/月销额/BSR/价差与阶段 3 竞争结构等统一参考项）。这里只给进货参考，不是收益预测。能在这里的都是已过硬门的候选；提醒不会让未达线的品留在这里。',
    '',
  );
  // 新面孔门的三态（2026-12-22 评审）：必须写清"触发/待核/未判"，不能让人以为每条都判过。
  // 统计与文案都走 markdown-sections 的同一个函数，两套渲染不再各写一遍。
  L.push(
    freshFaceStatsLine(freshFaceStatsOf({drops: DROP_LOG, evidencePending: EARLY_PENDING}, picks), SITE ?? 'US'),
    '',
  );
  L.push(...densePatentLines(picks, PATENT_DENSE_MAX));
  if (!picks.length) L.push(...emptyCandidateLines(FUNNEL_C), '');
  else {
    L.push(...CANDIDATE_TABLE_HEADER_LINES);
    let n = 0;
    for (const p of picks) {
      n += 1;
      L.push(candidateRowLine(p, n, {CUR, AD_GATE_ON, PATENT_CHECK, PATENT_IMAGE_GATE}));
    }
    L.push(...candidateDetailLines(picks));
    L.push(
      ...multiChildSectionLines(
        picks,
        '**多子体候选的代表子体**（月销取子体 ASIN 查到的最高月销；单候选最多查 8 个子体，父体 ASIN / 对不上的 ASIN / 空月点不放行）：',
      ),
    );
    L.push(...variantDistributionLines(picks));
    L.push(...salesHistoryLines(picks));
    L.push(...keywordRankingLines(picks));
    L.push(...qualificationLines(picks));
    L.push(...stage34ReportLines({stage34, picks}));
    L.push(...rankingReasonLines(picks, referenceRanking));
    if (picks.some((p) => p.adBasis && /ACOS/.test(p.adBasis))) {
      L.push('', '> 广告占比里标了"理论 ACOS"的，是平台按类目均价算的，不是本品价——只能当参考。');
    }
    // 出钱前核过的两件事（2026-12-10）：同款焊不焊、专利有没有在权
    L.push(
      ...sameGoodsSectionLines(picks, {
        patentText: (p) => (!PATENT_CHECK ? '没查' : patentKeywordConclusionText(p)),
        note: '> 同款是拿这个品的主词搜回来的，自己不算；"近一年卖得动的同款"= 上架 ≤12 个月且月销 ≥200 的同款数。专利按已核实结论写：“本轮未发现相关专利”仍可能有漏检；没核完的才写证据缺口，不等于已过期。',
      }),
    );
  }
  return L;
}

function densePatentLines(picks, PATENT_DENSE_MAX) {
  const lines = [];
  // 专利密集的：把命中的前几条公告号列出来，人可以直接拿去看"这些是不是冲着我这品来的"
  const dense = picks.filter((p) => p.patentFlagged ?? p.patentDense);
  if (dense.length) {
    lines.push('**专利命中密集（只作风险提示）**：', '');
    lines.push(
      '| ASIN | 命中条数 | 为什么沉 | 公告号 | 专利标题 | 公告日 | 受理局 | 检索词 | 深挖状态 |',
      '| --- | ---: | --- | --- | --- | --- | --- | --- | --- |',
    );
    for (const p of dense) {
      const why = p.patentDense
        ? `命中 ${p.patentHits} 条（≥ ${PATENT_DENSE_MAX}）`
        : `只命中 ${p.patentHits} 条，但标题里有本品核心词（词面线索，不当结论）`;
      const sampleRows = (p.patentSample ?? []).filter((x) => x.wordHit || p.patentDense).slice(0, 3);
      if (!sampleRows.length) {
        lines.push(`| ${p.asin} | ${p.patentHits} | ${why} | — | — | — | — | — | 未核实 |`);
        continue;
      }
      for (const x of sampleRows) {
        lines.push(
          `| ${p.asin} | ${p.patentHits} | ${why} | ${x.no ?? '?'} | ${String(x.title ?? '').slice(0, 40)} | ${x.date ?? '?'} | ${x.office ?? '?'} | ${x.keyword ?? '?'} | ${x.diveStatus ?? '未核实'} |`,
        );
      }
    }
    lines.push(
      '',
      '> 命中多不等于侵权：它只说明这个词搜出来的资料多。**0 条只写"未检出"，不等于没有专利**。完整状态和权利要求还要深挖，没核到的缺口按等级披露。',
      '',
    );
  }
  return lines;
}

function candidateRowLine(p, n, {CUR, AD_GATE_ON, PATENT_CHECK, PATENT_IMAGE_GATE}) {
  const seen = p.seenBefore ? `看过（${p.seenBefore.day ?? '?'}）` : '新';
  const weak = p.weakest ? `${p.weakest.name} 余 ${Math.round(p.weakest.value * 100) / 100}` : '判不了';
  return `| ${n} | ${p.grade?.letter ?? '—'} 级 | ${gradeGapSummary(p)} | ${weak} | ${p.asin} | ${String(p.title ?? '').slice(0, 26)} | ${p.market} | ${CUR}${p.price} | ${p.sales}${p.salesChild ? `（子体 ${p.salesChild.asin}）` : ''} | ${revenueCell(p, CUR)} | ${p.reviews} | ${p.star} | ${p.ageMonths ?? '缺'} | ${p.brand ?? '缺'} | ${p.trendYoy ?? '无'}% | ${p.costPct == null ? '判不了' : `${p.costPct}%`} | ${p.adSharePct == null ? (AD_GATE_ON ? '判不了' : '不看') : `${p.adSharePct}%（${p.adKeyword}${p.adShareSource && p.adShareSource.source === 'keyword_detail' ? '，换源 keyword_detail' : ''}）`} | ${adBillLabel(p.adBill)} | ${p.account ? (p.account.quote?.stock === 0 ? `已算（库存0，毛利 ${p.account.grossMarginPct ?? '?'}%）` : `已算（毛利 ${p.account.grossMarginPct ?? '?'}%）`) : '没算（线索）'} | ${p.ipManual?.cleared ? '已签' : '待核'} | ${productRiskCount(p) ? `${productRiskCount(p)} 条` : '—'} | ${p.patentHits === null ? (PATENT_CHECK ? '判不了' : '没查') : p.patentDense ? `${p.patentHits} 条·沉底待核` : `${p.patentHits} 条`} | ${p.patentImage ? (patentImageEffective(p)?.cell ?? p.patentImage.level) : PATENT_IMAGE_GATE > 0 ? '没查' : '不看'} | ${p.seasonRatio == null ? '判不了' : `${p.seasonRatio}倍`} | ${seen} |`;
}

function rankingReasonLines(picks, referenceRanking) {
  const lines = [];
  if (picks.some((p) => p.rankingReason || p.softWarnings?.length)) {
    lines.push('', '**参考顺序的理由和提醒**（提醒不改变硬门结果）', '');
    for (const p of picks) {
      lines.push(
        `- ${p.referenceRank ?? '?'}. ${p.asin}：${p.rankingReason ?? (referenceRanking.fallbackUsed ? '本地模型未排成（已按统一程序参考分兜底）' : referenceRanking.attempted ? '本地模型没给这一条理由' : '未调用本地模型排序')}${p.softWarnings?.length ? `｜软提醒：${p.softWarnings.join('；')}` : ''}`,
      );
    }
  }
  return lines;
}
