// voice-signal.mjs — 阶段 4 口碑/痛点/卖点信号的参考分与风险标签（纯函数，0 接口调用）
//
// 纪律：
//   · 所有阈值均为自定参考线（非平台规则、非硬门），不直接淘汰候选；
//   · 样本薄（thinSample）只提示「样本薄」，不按比例扣重分；
//   · 卖点查询词字面重合弱记「查询词待核」提示、给 0 分——查询词没选好是查询侧问题，不能罚到候选头上。

// 与 voice-pack.mjs 的 VOICE_DEFAULTS 同值（此处不反向 import，避免模块循环依赖）：
// 知识层评论提及样本自定线 30、头主题占比参考线 10%、负面占比参考线 30%
const THIN_SAMPLE_THRESHOLD = 30;
const TOP_THEME_CAUTION_PCT = 10;
const NEG_SHARE_CAUTION_PCT = 30;

const numOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function voiceReferenceSignal({pain = null, customers = null, features = null, qa = null} = {}) {
  let rawScore = 0;
  const tags = [];
  const positiveNotes = [];
  const queryHints = [];

  let usableCount = 0;
  if (pain && pain.state !== 'unavailable') usableCount += 1;
  if (customers && (customers.ok || customers.summary)) usableCount += 1;
  if (features && features.ok) usableCount += 1;

  if (!usableCount) {
    const why = [pain?.reason, customers?.reason, features?.reason].filter(Boolean).slice(0, 3).join('；');
    return {
      level: 'unavailable',
      score: 0,
      tags: [`评论、客户之声与卖点均未取到可用数据，口碑维度判不了（不等于口碑差）${why ? '：' + why : ''}`],
      positiveNotes: [],
      queryHints: [],
      basis: '自定参考标签：缺数据写判不了，不补 0 不硬淘汰；口碑信号不改 referenceRank 顺序。',
    };
  }

  // 1) 客户之声（平台聚合主题，已剔除矛盾行）
  const negShare = numOrNull(customers?.negativeSharePct);
  const topTheme = numOrNull(customers?.topThemeSharePct);
  const thin = customers?.thinSample === true;
  if (customers?.ok) {
    if (thin) {
      tags.push(
        `客户之声提及样本偏薄（${customers.totalMentions ?? '缺'} < ${THIN_SAMPLE_THRESHOLD}），比例只作参考不扣重分`,
      );
    } else {
      if (negShare !== null && negShare >= NEG_SHARE_CAUTION_PCT) {
        rawScore -= 2;
        tags.push(`客户之声负面提及占比 ${negShare}%（≥${NEG_SHARE_CAUTION_PCT}% 自定参考线）`);
      } else if (negShare !== null && negShare >= 20) {
        rawScore -= 1;
        tags.push(`客户之声负面提及占比 ${negShare}%（20–${NEG_SHARE_CAUTION_PCT}% 偏中段自定线）`);
      }
      if (topTheme !== null && topTheme >= TOP_THEME_CAUTION_PCT) {
        rawScore -= 1;
        tags.push(`头部负面主题占提及 ${topTheme}%（≥${TOP_THEME_CAUTION_PCT}% 自定参考线）`);
      }
      if (negShare !== null && negShare < 10 && topTheme !== null && topTheme < TOP_THEME_CAUTION_PCT) {
        rawScore += 1;
        positiveNotes.push(`客户之声负面占比 ${negShare}%、头主题 ${topTheme}% 均较低（自定参考线）`);
      }
    }
    if (customers.inconsistentCount > 0)
      tags.push(`客户之声原始数据有 ${customers.inconsistentCount} 行正负数与提及数矛盾，已剔除未计入`);
  } else if (customers?.summary) {
    tags.push('客户之声仅返回概述文本、无主题明细，提及占比写缺');
  }

  // 2) 评论原文痛点规则归类（样本通常很少，权重压低，且写明规则归类口径）
  const lowStar = numOrNull(pain?.lowStarCount);
  const topPain = Array.isArray(pain?.themes) ? pain.themes[0] : null;
  if (pain?.ok !== false && pain && lowStar !== null) {
    if (lowStar === 0) {
      tags.push('该差评页未取到 1–3 星正文样本，痛点规则未命中不代表无痛点');
    } else {
      const topLabel = topPain ? topPain.label : null;
      tags.push(
        `差评页低星样本 ${lowStar} 条，规则归类首主题：${topLabel ?? '未命中规则'}（小样本关键词归类，需看原句）`,
      );
      if (lowStar >= 5 && topPain && topPain.shareOfLowStarPct >= 50) {
        rawScore -= 1;
        tags.push(`低星样本中「${topLabel}」占 ${topPain.shareOfLowStarPct}%（≥5 条且 ≥50% 自定参考线）`);
      }
    }
  }

  // 3) 卖点（只有显式 --voice-features 开启才有）：超配未提及只做提示，查询词重合弱 0 分
  if (features?.ok) {
    const gaps = (features.coverageGaps ?? []).slice(0, 3).map((g) => g.feature);
    if (gaps.length)
      queryHints.push(`卖点超配且标题字面未提及线索：${gaps.join('、')}（须人工看实物/A+核实，不代表商品缺此卖点）`);
    if (features.topFeatureQueryOverlap?.overlapWeak)
      queryHints.push(
        `卖点查询词「${features.queryWord ?? '缺'}」与 Top3 卖点字面重合为 0：查询词可能偏宽/漂移，卖点参考慎用`,
      );
    if (features.inconsistentCount > 0)
      tags.push(`卖点原始数据有 ${features.inconsistentCount} 行「商品占比 0% 却有销量占比」矛盾，已剔除未参与计算`);
  }

  // 4) QA 状态（默认不自动建任务，不建时只作说明）
  if (qa && qa.state === 'passed' && (qa.returnedCount ?? 0) > 0) {
    positiveNotes.push(`买家问答取回 ${qa.returnedCount} 条真实买家提问（答案是平台 AI 生成）`);
  } else if (qa && qa.state === 'pending') {
    tags.push('买家问答仍在平台采集（pending），本次未拿到问答内容，稍后可用 --voice-qa 接原任务（不重复建任务）');
  }

  const score = clamp(rawScore, -4, 1);
  const level = tags.some(
    (t) =>
      t.includes('自定参考线）') ||
      t.includes('偏低') ||
      t.startsWith('客户之声负面提及占比') ||
      t.startsWith('头部负面主题'),
  )
    ? 'caution'
    : usableCount > 0 && score > 0
      ? 'positive'
      : score < 0
        ? 'caution'
        : 'neutral';

  return {
    level,
    score,
    tags,
    positiveNotes,
    queryHints,
    basis:
      '自定口碑参考信号（非平台规则、非硬门，不直接淘汰，也不二次改 referenceRank 顺序）：' +
      '负面提及占比线与头主题线借用知识层评论参考线（30% / 10%，样本提及 <30 不按比例扣重分），' +
      '差评原文为小样本关键词规则归类；卖点未提及只按标题字面判断。',
  };
}
