// stage34-report.mjs — 蓝海主报告里的「阶段 3 竞争结构参考」与「阶段 4 入围口碑参考」两节（纯字符串渲染）
//
// 纪律：缺数据写「缺」或「未跑」，绝不渲染 undefined / NaN / null；所有表格单元格去掉竖线与换行防串列；
// 所有自定线写明性质，不写盈利承诺；口碑参考标签不改 referenceRank、不硬淘汰，报告里明说。

const esc = (v) => {
  if (v === null || v === undefined || v === '') return '缺';
  if (typeof v === 'number' && !Number.isFinite(v)) return '缺';
  return (
    String(v)
      .replace(/\|/g, '／')
      .replace(/\s*\r?\n\s*/g, ' ')
      .trim() || '缺'
  );
};
const pctOrDash = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v)) ? `${Number(v)}%` : '缺');
const table = (headers, rows) => [
  `| ${headers.map(esc).join(' | ')} |`,
  `| ${headers.map(() => '---').join(' | ')} |`,
  ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`),
];

function competitionSectionLines(stage34, picks) {
  const cs = stage34?.competition ?? null;
  const withComp = (picks ?? []).filter((p) => p?.competition);
  if (!cs && !withComp.length) return [];
  const L = ['', '## 阶段 3 类目竞争结构参考（Top100 样本口径，自定参考信号，不进硬门）', ''];
  if (cs) {
    L.push(
      `- 开关与范围：${cs.enabled ? `开启，单轮最多取 ${cs.maxCats} 个不同类目（按 nodeId 去重）` : esc(cs.reason ?? '已关闭')}；本次涉及 ${cs.candidatesConsidered ?? 0} 个候选、${cs.nodesTotalDistinct ?? 0} 个去重类目，实拉 ${cs.nodesChecked ?? 0} 个（成功 ${cs.nodesOk ?? 0} 个，预估约 ${cs.creditsEstimate ?? 0} 积分）。` +
        `${cs.candidatesWithoutNodeId ? `另有 ${cs.candidatesWithoutNodeId} 个候选缺 marketNodeId 未定位类目。` : ''}` +
        `${cs.nodesSkippedByLimit ? `另有 ${cs.nodesSkippedByLimit} 个去重类目受 --competition-max-cats 限制未拉取。` : ''}`,
    );
    if (cs.stoppedByBudget) L.push(`- 预算/额度提前停止说明：${esc(cs.stoppedByBudget)}`);
    L.push(`- 积分口径：${esc(cs.priceBasis)}`, '');
  }
  const nodes = cs?.nodes ?? [];
  if (nodes.length) {
    L.push(
      ...table(
        [
          '类目（nodeId）',
          '样本',
          'Top3商品份额',
          'Top3品牌份额',
          '近3月新品数占比',
          '低评论商品月销占比',
          '自营月销占比',
          '信号/异常说明',
        ],
        nodes.map((n) =>
          n.ok === false && !n.sampleSize
            ? [
                n.categoryName ? `${n.categoryName}（${n.nodeId}）` : n.nodeId,
                '未取到',
                '缺',
                '缺',
                '缺',
                '缺',
                '缺',
                n.reason ?? '未跑',
              ]
            : [
                `${n.categoryName ?? '类目名缺'}（${n.nodeId}）`,
                n.sampleSize ?? '缺',
                pctOrDash(n.top3ProductSharePct),
                pctOrDash(n.top3BrandSharePct),
                pctOrDash(n.new3mCountSharePct),
                `${pctOrDash(n.lowReviewSalesSharePct)}${n.lowReviewMax !== null && n.lowReviewMax !== undefined ? `（评论≤${n.lowReviewMax}）` : ''}`,
                pctOrDash(n.amazonOwnedSalesSharePct),
                (n.signals ?? [])
                  .filter((s) => s.level === 'caution')
                  .map((s) => s.text)
                  .join('；') ||
                  (n.reason ?? '无 caution 信号'),
              ],
        ),
      ),
      '',
    );
  }
  // >3000 爆款候选的竞争结构回应：用户要求的「断点闭环」必须在主报告里直接可见
  const hotWithComp = (picks ?? []).filter((p) => p?.salesOverHot || p?.competition?.salesOverHot);
  if (hotWithComp.length) {
    L.push('**月销 >3000 爆款候选的竞争结构回应（已自动查对应类目 Top100 做分析，不再只打标签）**：', '');
    for (const p of hotWithComp) {
      const c = p.competition ?? {};
      L.push(
        `- ${esc(p.asin)}（月销 ${esc(p.sales)}）：${c.ok ? esc(c.hotNote ?? '见上表类目指标') : `未取到类目竞争结构：${esc(c.reason)}`}；样本内按销量排第 ${c.candidateRankBySales ?? '（不在 Top100 内或缺月销）'} 名，价格偏离样本中位 ${pctOrDash(c.priceVsMedianPct)}。`,
      );
    }
    L.push('');
  }

  const candRows = (picks ?? [])
    .filter((p) => p?.competition)
    .map((p) => {
      const c = p.competition;
      return c.ok
        ? [
            p.asin,
            c.sampleSize,
            pctOrDash(c.top3BrandSharePct),
            pctOrDash(c.new3mCountSharePct),
            pctOrDash(c.lowReviewSalesSharePct),
            c.candidateInSample ? `第 ${c.candidateRankBySales ?? '缺'} 名` : '不在 Top100',
            p.referenceScore
              ? `${p.referenceScore.score}（${(p.referenceScore.factors ?? []).slice(0, 4).join('、') || '无加减分项'}）`
              : '缺',
          ]
        : [p.asin, '未取到', '缺', '缺', '缺', '缺', p.referenceScore ? String(p.referenceScore.score) : '缺'];
    });
  if (candRows.length) {
    L.push(
      '**候选维度的阶段 3 参考读数（右列为统一程序参考分，供兜底排序与透明对照；本地模型排序时也看到了上述字段）**：',
      '',
      ...table(
        [
          '候选 ASIN',
          'Top100样本数',
          '样本品牌Top3',
          '近3月新品数占比',
          '低评论月销占比',
          '本候选样本月销名次',
          '程序参考分（部分因子）',
        ],
        candRows,
      ),
      '',
      `> 口径与边界：分母为 category_products 一页 BestSeller Top100 样本（非整类目口径，不与 category_report 直接混比）；品牌份额分母含无品牌销量；近 3 月新品数是「Top100 样本中近 3 个日历月上架的商品数占比」，与平台类目报告的新品份额口径不同；统一程序参考分是自定线，用于本地模型失败时的兜底排序与展示，不设硬门。`,
      '',
    );
  }
  return L;
}

function voiceSectionLines(stage34, picks) {
  const vs = stage34?.voice ?? null;
  const enriched = (picks ?? []).filter((p) => p?.voicePack);
  if (!vs && !enriched.length) return [];
  const L = ['', '## 阶段 4 入围候选口碑与痛点补充（参考分与风险标签，不硬淘汰、不改排序）', ''];
  if (vs) {
    L.push(
      `- 开关与范围：${vs.enabled ? `开启，自动补最终前 ${vs.topN} 名` : esc(vs.reason ?? '已关闭')}；实查 ${vs.checkedCount ?? 0} 个（预估约 ${vs.creditsEstimate ?? 0} 积分）；卖点分布=${vs.voiceFeaturesEnabled ? '开' : '关（--voice-features 开）'}；买家问答 QA=${vs.qaEnabled ? `开（新建提交 ${vs.qaSubmittedNew ?? 0} 个、复用取回 ${vs.qaReused ?? 0} 个）` : '默认关（--voice-qa 开）'}。`,
    );
    if (vs.stoppedByBudget) L.push(`- 预算/额度提前停止说明：${esc(vs.stoppedByBudget)}`);
    for (const n of vs.notes ?? []) L.push(`- ${esc(n)}`);
    L.push(`- 积分口径：${esc(vs.priceBasis)}`, '');
  }

  if (!enriched.length) {
    L.push('本次没有拿到入围口碑数据的候选（无候选、开关关闭或预算不足跳过，详见上方说明）。', '');
    return L;
  }
  L.push(
    ...table(
      [
        'ASIN',
        '口碑参考信号',
        '差评页低星样本与规则首主题',
        '客户之声负面占比（提及数）',
        '头问题主题占比',
        '风险标签与查询提示',
      ],
      enriched.map((p) => {
        const v = p.voicePack;
        const pain = v.pain ?? {};
        const cs = v.customers ?? {};
        const topPain =
          Array.isArray(pain.themes) && pain.themes.length
            ? `${pain.themes[0].label}(${pain.themes[0].count}条)`
            : pain.lowStarCount === 0
              ? '无 1–3 星正文样本'
              : '未命中规则';
        const csCell = cs.ok
          ? `${pctOrDash(cs.negativeSharePct)}（提及 ${cs.totalMentions ?? '缺'}${cs.thinSample ? '，样本薄' : ''}）`
          : cs.summary
            ? `缺（仅有概述，无明细）`
            : '缺';
        const sig = v.signal ?? {};
        const notes = [...(sig.tags ?? []), ...(sig.queryHints ?? []), ...(sig.positiveNotes ?? [])]
          .slice(0, 4)
          .join('；');
        return [
          p.asin,
          `${sig.level ?? '缺'}（${sig.score ?? 0} 分）`,
          `${pain.lowStarCount ?? '缺'} 条：${topPain}`,
          csCell,
          cs.ok ? pctOrDash(cs.topThemeSharePct) : '缺',
          notes || cs.reason || '无',
        ];
      }),
    ),
    '',
  );
  // 只给客户之声有概述、或超配卖点的候选补可读细节（有界条数，防报告爆炸）
  for (const p of enriched) {
    const v = p.voicePack;
    if (v.customers && !v.customers.ok && v.customers.summary) {
      L.push(`- ${esc(p.asin)} 客户之声平台概述原文：「${esc(v.customers.summary)}」（无主题明细，占比写缺）`);
    }
    if (v.features && !v.features.ok && (v.features.inconsistentCount ?? 0) > 0) {
      L.push(
        `- ${esc(p.asin)} 卖点未采用：${esc(v.features.reason ?? '卖点行因字段矛盾被剔除')}（共剔除矛盾行 ${v.features.inconsistentCount} 行，原始明细见候选 JSON features.inconsistentFeatures）`,
      );
    }
    if (v.features?.ok && (v.features.coverageGaps?.length || v.features.inconsistentCount)) {
      const gaps = (v.features.coverageGaps ?? [])
        .slice(0, 3)
        .map((g) => `${g.feature}（超配 +${g.overIndexPt}pt）`)
        .join('、');
      if (gaps)
        L.push(
          `- ${esc(p.asin)} 卖点超配且标题字面未提及（查询词「${esc(v.features.queryWord)}」，须人工核实）：${esc(gaps)}`,
        );
    }
    if (v.pain?.unmatchedCount > 0 && (v.pain.unmatchedExamples ?? []).length) {
      L.push(
        `- ${esc(p.asin)} 规则未覆盖的差评原句示例（不硬归类）：${v.pain.unmatchedExamples
          .slice(0, 2)
          .map((e) => `「${esc(typeof e === 'string' ? e : (e.quote ?? e.title ?? JSON.stringify(e)))}」`)
          .join('；')}`,
      );
    }
  }
  L.push(
    '',
    '> 口径提醒：差评痛点是英文关键词规则归类（非互斥），低星样本少时不能当整体差评率；客户之声分母是平台聚合提及数（非全量评论），样本提及 <30 标「样本薄」不扣重分，矛盾行已剔除；卖点「超配/标题未提及」是相关性线索且受查询词漂移影响，必须人工看图与实物确认；买家问答答案是平台 AI 生成。以上均不直接淘汰候选、不改变 referenceRank 顺序。',
    '',
  );
  return L;
}

/** 两节合并入口：挂进候选品小节后面 */
export function stage34ReportLines({stage34 = null, picks = []} = {}) {
  return [...competitionSectionLines(stage34, picks), ...voiceSectionLines(stage34, picks)];
}
