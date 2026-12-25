// fto-triage-render.mjs — FTO triage Markdown 渲染与写盘（从 fto-triage.mjs 拆出，行为不变）
import fs from 'node:fs';
import path from 'node:path';
import {buildFtoTriage} from './fto-triage-build.mjs';

const cell = (v) =>
  String(v ?? '—')
    .replace(/\|/g, '/')
    .replace(/\r?\n/g, ' ');

/** 渲染 Markdown（FTO Triage — First Pass，NOT AN OPINION） */
export function renderFtoTriageMarkdown(t) {
  const L = [];
  pushFtoOverview(L, t);
  pushFtoUtility(L, t);
  pushFtoDesign(L, t);
  pushFtoClaimCharts(L, t);
  pushFtoTro(L, t);
  pushFtoDesignGaps(L, t);
  pushFtoTrademark(L, t);
  pushFtoClosing(L, t);
  return L.join('\n');
}

function pushFtoOverview(L, t) {
  L.push(`# FTO Triage — First Pass（NOT AN OPINION）· ${t.asin || '未知 ASIN'}`, '');
  L.push(`> **${t.disclaimer.short}**`, '>');
  L.push(`> **${t.disclaimer.long}**`, '');
  L.push(`**Triage result: ${t.result.level} — ${t.result.reason}**`, '');
  L.push('## Subject', '');
  L.push(`- **Product / process / feature:** ${cell(t.subject.product)}`);
  L.push(`- **Technical detail relied on:** ${cell(t.subject.technicalDetailReliedOn)}`);
  L.push(`- **Jurisdictions in scope:** ${cell(t.subject.jurisdictions)}`);
  L.push(`- **Timing:** ${cell(t.subject.timing)}`);
  L.push(
    `- **列表品牌 / 拟用自有品牌:** 列表品牌 ${t.brand ?? '缺'}（竞品，不复用）；拟用自有品牌 ${t.trademark.ownBrands.length ? t.trademark.ownBrands.map((b) => b.brand ?? '?').join('、') : '未提供'}`,
  );
  L.push('', '## Search scope', '');
  L.push(`- **Databases / tools:** ${cell(t.searchScope.tools)}`);
  L.push(`- **检索词:** ${t.searchScope.keyword ? `\`${t.searchScope.keyword}\`` : '未检索或未记录'}`);
  L.push(`- **Search date:** ${t.searchScope.searchDate}`);
  if (t.searchScope.depth) L.push(`- **IP 深度档位:** ${t.searchScope.depth}`);
  if (Array.isArray(t.searchScope.expanded) && t.searchScope.expanded.length) {
    L.push(
      `- **扩展检索实际跑过:** ${t.searchScope.expanded
        .map((x) =>
          x.error
            ? `${x.kind}「${x.keyword ?? '?'}」${x.page > 1 ? ` 第 ${x.page} 页` : ''}（调用失败：${x.error}）`
            : `${x.kind}「${x.keyword ?? '?'}」${x.page > 1 ? ` 第 ${x.page} 页` : ''}（命中 ${x.hits ?? '?'}、新增 ${x.added ?? '?'}）`,
        )
        .join('；')}`,
    );
  }
  L.push(`- **Not searched / 覆盖缺口:**`);
  for (const x of t.searchScope.notSearched) L.push(`  - ${x}`);
  L.push(`- ${t.searchScope.note}`, '');
}

function pushFtoUtility(L, t) {
  L.push('## Patents identified', '');
  L.push('### 实用 / 发明专利（关键词检索）', '');
  L.push(
    `- 检索命中 ${t.utility.hitsTotal ?? '未记录'} 条；AI 读标题判了 ${t.utility.judged} 条（同品 ${t.utility.same} / 相关 ${t.utility.related} / 无关 ${t.utility.unrelated}）；关键词风险级 ${t.utility.keywordLevel ?? '未知'}；专利状态 ${t.utility.patentStatus ?? '未知'}`,
  );
  if (t.utility.relatedRows.length) {
    L.push('', '| 公告号 | 标题 | 相关性 | 法律状态 | AI 理由 |', '| --- | --- | --- | --- | --- |');
    for (const r of t.utility.relatedRows) {
      L.push(`| ${cell(r.no)} | ${cell(r.title)} | ${cell(r.verdict)} | ${cell(r.status)} | ${cell(r.reason)} |`);
    }
  } else {
    L.push('- 没有 AI 判为同品/相关的命中记录（缺记录或 0 条）。');
  }
}

function pushFtoDesign(L, t) {
  L.push('', '### 外观设计专利（D 专利，另走整体视觉比对）', '');
  if (t.design.hits !== null || t.design.level !== null) {
    L.push(
      `- ${t.design.hits === null ? '外观命中数未记录' : `图搜命中 ${t.design.hits} 条`}；核法律状态 ${t.design.statusLookedUp ?? 0} 条（风险级 ${t.design.level ?? '未知'}）；在权命中 ${t.design.blocking ?? '未记录'} 件；已看图复核 ${t.design.reviewedBlocking} 件（C ${t.design.visionC} / A ${t.design.visionA} / B ${t.design.visionB}）`,
    );
    if (t.design.blockingRows.length) {
      L.push('', '| 公告号 | 标题 | 公开日 | 相似度 | 法律状态 |', '| --- | --- | --- | --- | --- |');
      for (const h of t.design.blockingRows) {
        L.push(`| ${cell(h.no)} | ${cell(h.title)} | ${cell(h.date)} | ${cell(h.similarity)} | ${cell(h.status)} |`);
      }
    }
    if (t.design.visionRows.length) {
      L.push('', '| 公告号 | 视觉判定 | 置信度 | 说明 |', '| --- | --- | --- | --- |');
      for (const v of t.design.visionRows) {
        L.push(`| ${cell(v.no)} | ${cell(v.verdict)} | ${cell(v.confidence)} | ${cell(v.notes)} |`);
      }
    }
  } else {
    L.push(`- 没有外观图搜记录（没查 ≠ 没风险）${t.design.unsearchedReason ? `：${t.design.unsearchedReason}` : ''}。`);
  }
  if (t.design.independentReview && t.design.independentReviewNote) {
    L.push('', `> ${t.design.independentReviewNote}。`);
  }
}

function pushFtoClaimCharts(L, t) {
  L.push('', '## Claim charts — first pass', '');
  L.push(`- ${t.utility.claimChartNote}`);
  if (!t.utility.activeRelated.length) {
    L.push('- 没有在权实用/发明专利进入逐特征表；**不制作词面重合百分比式的伪 claim chart**。');
    if (t.utility.expiredRelated.length) {
      L.push(
        `- 相关但已过期：${t.utility.expiredRelated
          .map((r) => r.no)
          .filter(Boolean)
          .join('、')}（过期状态仍需律师以官方记录确认；同族/继续申请未查）。`,
      );
    }
  } else {
    L.push(
      '- 有在权相关命中：本轮未取到独立权利要求全文，**必须由律师/legal-review 取全文后逐特征填表**；不得用标题相似度代替。',
    );
  }
}

function pushFtoTro(L, t) {
  L.push('', '## TRO / 临时禁令风险证据表', '');
  L.push('> 只列已核证据与缺口，不预测 TRO 概率；没有诉讼/TRO 数据源就不写已查。', '');
  L.push('| 项目 | 日期 | 事实 / 状态 | 来源 | 对 TRO 判断的含义 / 缺口 |', '| --- | --- | --- | --- | --- |');
  for (const row of t.troEvidence) {
    L.push(
      `| ${cell(row.item)} | ${cell(row.date)} | ${cell(row.fact)} | ${cell(row.source)} | ${cell(row.meaning)} |`,
    );
  }
}

function pushFtoDesignGaps(L, t) {
  L.push('', '## 外观覆盖缺口', '');
  const designGaps = t.gaps.filter((g) => g.includes('外观'));
  if (designGaps.length) for (const g of designGaps) L.push(`- ${g}`);
  else L.push('- 未发现外观覆盖缺口记录（仍以证据明细为准）。');
  L.push(
    `- 外观设计是独立工作流（不得放进实用专利 claim chart）；第二遍独立确认：${t.design.secondPassIndependent ? '已做' : '未做'}；全套附图：${t.design.allFiguresReviewed ? '已看' : '未看'}；未核命中与其余缺口都写在上面。`,
  );
}

function pushFtoTrademark(L, t) {
  L.push('', '## 商标排查', '');
  L.push(`- 列表品牌：${t.brand ?? '缺'}（竞品品牌；只提醒不要复用名称/logo/跟卖，不是产品风险）。`);
  if (t.trademark.ownBrands.length) {
    L.push('', '| 拟用自有品牌 | 检索结果 | 在册命中 | 同名在册 | 说明 |', '| --- | --- | --- | --- | --- |');
    for (const b of t.trademark.ownBrands) {
      L.push(
        `| ${cell(b.brand)} | ${b.ok ? '已查（公开库）' : b.conflict ? '同名冲突，未查' : '没查成'} | ${cell(b.liveCount)} | ${cell(b.exactLive.join('、') || '无')} | ${cell(b.note)} |`,
      );
    }
  } else {
    L.push('- 拟用自有品牌：**未提供** → 自有品牌商标排查未做（不能拿竞品列表品牌代替）；提供后跑公开库 knockout。');
  }
  L.push(`- ${t.trademark.notClearance}`);
}

function pushFtoClosing(L, t) {
  L.push('', '## Open questions（待律师问题清单）', '');
  t.openQuestions.forEach((q, i) => L.push(`${i + 1}. ${q}`));
  L.push('', '## Recommended next steps', '');
  for (const x of t.nextSteps) L.push(`- ${x}`);
  L.push('', '## Willfulness note', '', t.willfulnessNote, '');
  L.push('## 证据与声明', '');
  L.push('- 证据口径：Sorftime 接口返回 + 流程落盘的候选快照/视觉复核/商标检索记录；未接入外部专利/诉讼数据库。');
  L.push(
    '- 本文件是给卖家与律师的初筛底稿，不是律师法律意见、不是 clearance、不是“不侵权/安全”证明；高风险或争议事项请咨询执业律师。',
  );
  const pending = [];
  if (t.gaps.some((g) => g.includes('没有外观图搜记录'))) pending.push('外观图搜');
  if ((t.design.unverifiedHits ?? 0) > 0) pending.push(`外观 ${t.design.unverifiedHits} 条未核状态的命中`);
  if ((t.design.blocking ?? 0) > 0 && !t.design.allFiguresReviewed) pending.push('外观全套附图逐张核对');
  if ((t.design.blocking ?? 0) > 0 && !t.design.secondPassIndependent) pending.push('外观第二遍独立复核');
  if (t.gaps.some((g) => g.includes('未拆实物'))) pending.push('未拆实物结构确认');
  if (!t.trademark.ownBrands.length) pending.push('自有品牌名称（未提供）');
  else if (t.trademark.ownBrands.some((b) => !b.ok)) pending.push('自有品牌商标没查成/冲突');
  pending.push('诉讼/TRO/执法历史检索');
  L.push(`- 待补证据：${pending.join('、')}。`);
  L.push('');
}

/** 写 run 目录下 fto-triage/<ASIN>.md 与 .json；返回快照用的摘要 */
export function writeFtoTriage({outDir, candidate, generatedAt, ownBrands, artifacts} = {}) {
  const t = buildFtoTriage(candidate, {generatedAt, ownBrands, artifacts});
  const asin = t.asin;
  if (!asin) throw new Error('FTO triage 需要 ASIN');
  const dir = path.join(outDir, 'fto-triage');
  fs.mkdirSync(dir, {recursive: true});
  const mdFile = path.join(dir, `${asin}.md`);
  const jsonFile = path.join(dir, `${asin}.json`);
  const markdown = renderFtoTriageMarkdown(t);
  fs.writeFileSync(mdFile, markdown);
  fs.writeFileSync(jsonFile, `${JSON.stringify({...t, markdown}, null, 1)}\n`);
  const summary = {
    result: t.result.level,
    reason: t.result.reason,
    gapCount: t.gaps.length,
    gaps: t.gaps.slice(0, 8),
    file: `fto-triage/${asin}.md`,
    jsonFile: `fto-triage/${asin}.json`,
    generatedAt: t.generatedAt,
    notLegalOpinion: true,
  };
  return {triage: t, markdown, summary, mdFile, jsonFile};
}
