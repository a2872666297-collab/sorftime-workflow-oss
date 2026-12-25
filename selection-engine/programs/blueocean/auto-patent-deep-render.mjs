// auto-patent-deep-render.mjs — 自动专利深审的审查单 Markdown、报告小节与落盘（2026-12-24）
// 纯渲染/只写本轮输出目录（patent-deep-review/<ASIN>.md），不调接口、不写全局复核账本。
import fs from 'node:fs';
import path from 'node:path';
import {PATENT_DEEP_DISCLAIMER} from './auto-patent-deep.mjs';

const esc = (s) =>
  String(s ?? '')
    .replace(/\|/g, '／')
    .replace(/\s+/g, ' ')
    .trim();

const listText = (arr, fallback = '—') => (Array.isArray(arr) && arr.length ? arr.map(esc).join('；') : fallback);

const picksRowsOf = (picks = []) => {
  const seen = new Set();
  const out = [];
  for (const p of picks) {
    const id = String(p?.asin ?? '');
    if (!id || seen.has(id) || !p.patentDeepReview?.conclusion) continue;
    seen.add(id);
    const c = p.patentDeepReview.conclusion;
    out.push({
      asin: id,
      code: c.code,
      label: c.label,
      rule: c.rule,
      riskLevel: c.riskLevel,
      reason: c.reason,
      flipAction: c.flipAction,
    });
  }
  return out;
};

/** 用最新 picks（可选 candidateData）刷新汇总对象，保证 writeback 重渲染时汇总表与当前候选一致。 */
export function freshAutoPatentDeepSummary(baseSummary = null, picks = [], candidateData = null) {
  const base = baseSummary ?? {enabled: true, dir: 'patent-deep-review'};
  const src = Array.isArray(candidateData) && candidateData.length ? candidateData : Array.isArray(picks) ? picks : [];
  const withDeep = src.filter((c) => c?.asin && c.patentDeepReview);
  return {
    maxPerRun: 8,
    maxTargetsPerAsin: 5,
    detailCalls: 0,
    detailCredits: 0,
    ...base,
    dir: base.dir ?? 'patent-deep-review',
    written: withDeep.length,
    triggeredAsins: withDeep.filter((c) => c.patentDeepReview.triggeredUtility).length,
    picksRows: picksRowsOf(picks),
  };
}

/** 单候选审查单 Markdown（给卖家看的完整依据：结论 + 逐件权利要求对照 + 外观复核 + 没查什么）。 */
export function renderPatentDeepReviewMarkdown(p = {}) {
  const dr = p.patentDeepReview ?? {};
  const c = dr.conclusion ?? {};
  const u = dr.utility ?? {};
  const L = [];
  L.push(`# 自动专利深审查（amazon-ip-review 口径）· ${p.asin}`);
  L.push('');
  L.push(`> ${PATENT_DEEP_DISCLAIMER}`);
  L.push('');
  const queueStatus = String(p.queueStatus ?? '');
  if (queueStatus && queueStatus !== 'passed') {
    L.push(
      `> **候选未进入最终入选名单**：当前队列状态 \`${esc(queueStatus)}\`${p.queueReason ? `（${esc(String(p.queueReason)).slice(0, 160)}）` : ''}。本审查单只记录该候选已核到的专利证据，**不代表可做或推荐**。`,
      '',
    );
  }
  L.push(`**结论：${c.label ?? '未生成'}**`);
  L.push('');
  L.push(`- 触发规则：优先级 ${c.rule ?? '—'}（四选一规则见 skills/amazon-ip-review）`);
  L.push(`- 风险等级：${c.riskLevel ?? '—'}`);
  L.push(`- 一句话原因：${c.reason ?? '—'}`);
  L.push(`- 能翻案的最小动作：${c.flipAction ?? '—'}`);
  L.push(
    `- 商品：${String(p.title ?? '').slice(0, 160)}｜品牌（竞品列表品牌，勿复用）：${p.brand ?? '—'}｜售价：${p.price ?? '—'}`,
  );
  L.push(`- 深审执行说明：${u.note ?? '—'}`);
  L.push(`- 本轮是否触发新的权利要求深审：${dr.triggeredUtility ? '是' : '否（无疑点已闭合，或超名额/未触发）'}`);
  if (u.initialWeakHits !== undefined && u.initialWeakHits !== null && u.remainingWeakHits !== undefined) {
    L.push(
      `- 弱相关计数变化（含状态未核件）：深审前 ${u.initialWeakHits} → 深审后 ${u.remainingWeakHits}；其中仍**在权/审中未排除** ${u.remainingWeakBlocking ?? u.remainingWeakHits} 条`,
    );
  }
  L.push('');

  L.push('## 发明 / 实用新型权利要求对照明细（本地模型全独立权利要求对照）');
  L.push('');
  const claims = Array.isArray(p.patentUtilityClaims) ? p.patentUtilityClaims : [];
  if (!claims.length) {
    const why = u.capped
      ? `未逐件抽取：本轮自动深审名额已满（${u.note}）`
      : u.note && /预算|上限不够|失败|未触发新的/.test(u.note) && (p.patentWeakHits || p.patentUtilityPending)
        ? `未抽取出权利要求（${u.note}）`
        : '关键词检索/法律状态核查中未留下已抽取的在权发明/实用新型权利要求记录（若上方写有未核状态件，见未查边界，不等于无在权专利）。';
    L.push(`- ${esc(why)}`);
  } else {
    L.push(
      '| 公告号 | 对照方式 | 送审独立项编号（送审/独立总数） | 截断 | 自动对照结论（置信度） | 对应特征 | 缺失/不对应特征 | 理由或失败原因 |',
    );
    L.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const r of claims) {
      const a = r.autoReview ?? {};
      L.push(
        `| ${esc(r.no)} | ${r.claimsMode === 'all_independent' ? '全部独立权利要求' : '仅权利要求 1（未全闭合）'} | ${listText(
          r.reviewedClaimNos,
          r.claimsMode === 'all_independent' ? '—' : 'claim 1',
        )}（${r.claimsReviewed ?? '?'}/${r.independentCount ?? '?'}） | ${r.claimsTruncated ? `是（漏 ${r.claimsOmitted ?? '?'} 项）` : '否'} | ${
          r.resolvedVerdict !== undefined && r.resolvedVerdict !== null
            ? `${esc(r.resolvedVerdict)}${r.resolvedVerdict !== a.verdict ? '（人工/覆盖）' : `（${a.confidence ?? '—'}）`}`
            : a.verdict
              ? `${esc(a.verdict)}（${a.confidence}）`
              : '未得出'
        } | ${listText(a.matchingFeatures)} | ${listText(a.missingFeatures)} | ${esc(r.reason ?? a.reason ?? '—')} |`,
      );
    }
    L.push('');
    L.push(
      '> 口径说明（上游方法 + 本地实测）：权利要求原文取自官方 patent_request 返回的 PDF（免费解析抽取）；对照由本机 qwen4 按 `fto-triage` first pass 思路做全独立权利要求三档判定（strong / no_corresponding_features / weak，0 Sorftime 积分），结论栏为合并人工覆盖后的有效结论。它不是逐句人工 claim chart，不做等同原则或法律侵权判定；没有商品属性/描述时不送模型猜"没有"。',
    );
  }
  L.push('');

  L.push('## 外观设计专利（整体视觉比对）');
  L.push('');
  const pi = p.patentImage ?? {};
  const vr = Array.isArray(pi.visionReview) ? pi.visionReview : [];
  const blockingText =
    pi.blocking !== null && pi.blocking !== undefined && Number.isFinite(Number(pi.blocking))
      ? `${pi.blocking} 件`
      : '未查询/无可用命中数（不等于 0）';
  L.push(`- 图搜在权命中：${blockingText}｜逐件有效确认为错配 C 的件数详见下表（未全部 C 视为未排除）。`);
  if (vr.length) {
    L.push('| 公告号 | 看图分级 | 置信度 | 看图理由 |');
    L.push('| --- | --- | ---: | --- |');
    for (const r of vr)
      L.push(`| ${esc(r.no)} | ${esc(r.verdict)} | ${r.confidence ?? '—'} | ${esc(r.notes ?? r.reason)} |`);
  }
  L.push('');

  L.push('## 本次没查 / 仍需另行核的边界');
  L.push('');
  L.push(
    '- 法律状态口径：本报告所用 `blocking` 桶按 Sorftime 状态分桶，包含已授权在权与申请中/审中专利，不细分授权与未授权。',
  );
  L.push(
    '- 只按 Sorftime 关键词检索与图搜当前覆盖范围核查；未接入诉讼/TRO 历史、审查历史禁反言、同族/分案完整链与非美国法域排查。',
  );
  L.push('- 未拆实物、无材料检测；商品结构以接口属性/描述与主图为依据，拿样后若结构不同需重审。');
  L.push('- 自有品牌商标：需卖家提供拟用品牌名后另行排查（本次四选一不含自有品牌 clearance）。');
  L.push('- 商标 / 版权人工签收：仍走 `out/ip-cleared/<ASIN>.json` 人工闸，未签收不算“可做”。');
  L.push('');
  return L.join('\n');
}

/** 报告汇总小节（blueocean.md 首报与 writeback 回写渲染共用同一函数）。 */
export function autoPatentDeepLines(summary = null) {
  const L = ['## 自动专利深审（按 amazon-ip-review 口径，不用卖家挑，不是法律意见）', ''];
  if (!summary || !summary.enabled) {
    L.push('本轮已关闭自动专利深审（`--auto-patent-deep=off`），只保留原有关键词/外观初筛结论。', '');
    return L;
  }
  L.push(
    `规则：对进入专利核查、且还有未闭合在权专利疑点的候选自动做权利要求全文对照（全部独立权利要求 + 本地模型比对）；无疑点的品不花额外调用。四选一结论逐品落在 \`${summary.dir}/<ASIN>.md\` 与候选 \`patentDeepReview\` 字段。`,
    '',
  );
  L.push(
    `- 本轮自动触发权利要求深审 **${summary.triggeredAsins}** 个品（名额自定上限 ${summary.maxPerRun} 个/轮，参数 \`--auto-patent-deep-max\` 可改；已深审占名额 ${summary.utilityQuotaUsed ?? '—'} 个）；累计自动补拉专利详情调用 ${summary.detailCalls} 次（预估约 ${summary.detailCredits} 积分，实扣以余额差为准；PDF 解析与本地模型对照 0 Sorftime 积分）。`,
    `- 单候选超过每品 ${summary.maxTargetsPerAsin} 件自定上限未逐件新查、或超整轮名额未新查的品：按原证据缺口继续，四选一照实归「暂缓待补证」或原有风险档。`,
    '',
  );
  const rows = Array.isArray(summary.picksRows) ? summary.picksRows : [];
  if (!rows.length) {
    L.push('本轮最终候选为 0 个，没有可汇总的四选一结论。', '');
    return L;
  }
  L.push('最终入选候选的专利四选一操作结论（卖家动作建议，不是法律不侵权结论）：', '');
  L.push('| ASIN | 四选一结论 | 风险等级 | 一句话原因 | 下一步最小动作 |');
  L.push('| --- | --- | --- | --- | --- |');
  for (const r of rows) {
    L.push(`| ${esc(r.asin)} | ${esc(r.label)} | ${esc(r.riskLevel)} | ${esc(r.reason)} | ${esc(r.flipAction)} |`);
  }
  L.push(
    '',
    '> 注：上述法律状态 `blocking` 桶含已授权在权与申请中/审中专利；「可推进」仅限本次检索范围内未发现专利阻断信号，仍需另过商标/版权人工签收闸。',
    `> ${PATENT_DEEP_DISCLAIMER}`,
    '',
  );
  return L;
}

/** 落盘本轮审查单与汇总对象（供 blueocean.json 与 run-report 同源使用）。 */
export function writePatentDeepReviewFiles({
  picks = [],
  candidateData = [],
  outDir,
  enabled = true,
  maxPerRun = 8,
  maxTargetsPerAsin = 5,
  detailCalls = 0,
  detailCredits = 0,
  quotaUsed = 0,
} = {}) {
  const rowsSource = candidateData.length ? candidateData : picks;
  const withDeep = rowsSource.filter((c) => c?.asin && c.patentDeepReview);
  const dir = 'patent-deep-review';
  const fullDir = path.join(String(outDir), dir);
  fs.mkdirSync(fullDir, {recursive: true});
  for (const c of withDeep) {
    fs.writeFileSync(path.join(fullDir, `${String(c.asin)}.md`), `${renderPatentDeepReviewMarkdown(c)}\n`, 'utf8');
  }
  return {
    enabled: Boolean(enabled),
    dir,
    written: withDeep.length,
    triggeredAsins: withDeep.filter((c) => c.patentDeepReview.triggeredUtility).length,
    maxPerRun,
    maxTargetsPerAsin,
    utilityQuotaUsed: quotaUsed,
    detailCalls,
    detailCredits,
    picksRows: picksRowsOf(picks),
  };
}

/** 供 writeback 的 renderBlueoceanMarkdown 直接展开：j.autoPatentDeep 不存在（旧轮）返回空数组，不强写“已关闭”。 */
export const autoPatentDeepMdLines = (j = {}) =>
  j?.autoPatentDeep ? autoPatentDeepLines(freshAutoPatentDeepSummary(j.autoPatentDeep, j.picks, j.candidates)) : [];
