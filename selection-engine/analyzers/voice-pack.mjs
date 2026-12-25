// voice-pack.mjs — 阶段 4：客户之声清洗 / 卖点覆盖对照 / 买家问答归类（纯函数，0 接口调用）
// 差评原文痛点归类在同目录 review-pain.mjs，本文件统一再导出，方便调用方只引一个入口。
//
// 纪律：
//   · customers_say 的 mention/positive/negative 实测是条数（89 行中 86 行 positive+negative=mention），
//     但存在个别 mention=6, negative=65 的脏行：凡 negative>mention 或 positive>mention 判矛盾剔除并单列披露；
//   · 卖点「标题未提及」只按标题英文字面匹配，不代表商品本身没有该卖点；
//   · 买家问答答案是亚马逊 AI 生成（非卖家官方回复），报告里必须写明。
import {analyzeCustomersSay} from './demand-evidence.mjs';
export {PAIN_THEMES, analyzeReviewPainPoints} from './review-pain.mjs';
export {voiceReferenceSignal} from './voice-signal.mjs';

const round1 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const nonNegNum = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const sliceText = (s, n) => {
  const str = String(s ?? '').trim();
  return str.length > n ? `${str.slice(0, n)}…` : str || null;
};

export const VOICE_DEFAULTS = Object.freeze({
  thinSampleThreshold: 30, // 知识层评论提及样本自定线
  topThemeCautionPct: 10, // 知识层 rev.topThemeShare 自定参考线（分母为平台聚合提及数）
  negShareCautionPct: 30, // 知识层 rev.negativeShare 自定参考线
  topStandardCount: 3, // 高普及卖点改按「商品数占比排名前 3」相对位置（2026-12-23 实测细粒度多标签占比普遍 5–55%，固定 60% 线全空不适用）
  maxGapCount: 5, // 差异化超配卖点最多展示条数
});

/**
 * 客户之声清洗与痛点提炼：剔除 mention/positive/negative 矛盾行，再用既有 analyzeCustomersSay 排主题。
 */
export function cleanCustomersSay(rec, opts = {}) {
  const thinTh =
    Number.isFinite(Number(opts.thinSampleThreshold)) && Number(opts.thinSampleThreshold) >= 0
      ? Number(opts.thinSampleThreshold)
      : VOICE_DEFAULTS.thinSampleThreshold;
  const cleanTopics = [];
  const inconsistentTopics = [];
  let skippedMissingMention = 0;
  for (const t of Array.isArray(rec?.topics) ? rec.topics : []) {
    const m = nonNegNum(t?.mention);
    const p = nonNegNum(t?.positive);
    const n = nonNegNum(t?.negative);
    if (m !== null && ((n !== null && n > m) || (p !== null && p > m))) {
      inconsistentTopics.push({
        topic: t?.topic ?? null,
        mention: m,
        positive: p,
        negative: n,
        reason: `负向或正向条数(${Math.max(n ?? 0, p ?? 0)})超过提及条数(${m})，接口聚合异常`,
      });
      continue;
    }
    if (m === null) {
      skippedMissingMention += 1;
      continue;
    }
    cleanTopics.push({topic: t?.topic ?? null, content: t?.content ?? null, mention: m, positive: p, negative: n});
  }
  if (!cleanTopics.length) {
    return {
      state: rec?.summary ? 'pending' : 'unavailable',
      ok: false,
      partial: Boolean(rec?.summary),
      summary: rec?.summary ?? null,
      totalMentions: null, // 没给主题明细不等于提及 0 次：写缺 null 不补 0
      reason: rec?.summary
        ? '平台给了买家之声概述文本，但可用主题明细为空：展示概述原文；主题占比与提及总数判不了（写缺不补 0）'
        : (rec?.reason ??
          (inconsistentTopics.length || skippedMissingMention
            ? `主题行全部因字段矛盾或缺失被剔除（矛盾 ${inconsistentTopics.length} 行、缺提及数 ${skippedMissingMention} 行）`
            : '客户之声未返回汇总或主题明细（评论太少平台不给汇总）')),
      topNegative: [],
      topPositive: [],
      inconsistentTopics,
      inconsistentCount: inconsistentTopics.length,
      skippedMissingMention,
    };
  }
  const sumMention = cleanTopics.reduce((s, t) => s + t.mention, 0);
  const allNegKnown = cleanTopics.every((t) => t.negative !== null);
  const sumNeg = allNegKnown ? cleanTopics.reduce((s, t) => s + t.negative, 0) : null;
  const allPosKnown = cleanTopics.every((t) => t.positive !== null);
  const sumPos = allPosKnown ? cleanTopics.reduce((s, t) => s + t.positive, 0) : null;
  const base = analyzeCustomersSay(
    {
      summary: rec.summary ?? null,
      topics: cleanTopics,
      totals: {
        mention: sumMention,
        positive: sumPos,
        negative: sumNeg,
        negativeShare: sumNeg !== null && sumMention > 0 ? round1((sumNeg / sumMention) * 100) : null,
      },
    },
    {thinSampleThreshold: thinTh},
  );
  const negativeSharePct = sumNeg !== null && sumMention > 0 ? round1((sumNeg / sumMention) * 100) : null;
  const thinSample = sumMention < thinTh;
  const maxNegTop = base.topNegative.length ? Math.max(...base.topNegative.map((t) => nonNegNum(t.negative) ?? 0)) : 0;
  // 与 stage/values-more.mjs 的 reviewTopThemeShare 同公式：最大负向主题 negative / totalMentions；样本薄判不了
  const topThemeSharePct = !thinSample && sumMention > 0 ? round1((maxNegTop / sumMention) * 100) : null;
  const refs = [];
  if (topThemeSharePct !== null && topThemeSharePct > VOICE_DEFAULTS.topThemeCautionPct) {
    refs.push(
      `最大负向主题占聚合提及 ${topThemeSharePct}%（>${VOICE_DEFAULTS.topThemeCautionPct}% 自定参考线）：单一痛点集中，改款优先看它`,
    );
  }
  if (negativeSharePct !== null && negativeSharePct > VOICE_DEFAULTS.negShareCautionPct) {
    refs.push(
      `聚合负向提及占比 ${negativeSharePct}%（>${VOICE_DEFAULTS.negShareCautionPct}% 自定参考线）：产品体验问题需重点排查`,
    );
  }
  return {
    state: 'passed',
    ok: true,
    summary: base.summary ?? null,
    totalMentions: sumMention,
    thinSample,
    negativeSharePct,
    topThemeSharePct,
    topNegative: base.topNegative.slice(0, 5).map((t) => ({
      topic: t.topic,
      mention: t.mention,
      positive: t.positive,
      negative: t.negative,
      content: sliceText(t.content ?? null, 180),
    })),
    topPositive: base.topPositive
      .slice(0, 5)
      .map((t) => ({topic: t.topic, mention: t.mention, positive: t.positive, negative: t.negative})),
    inconsistentTopics,
    inconsistentCount: inconsistentTopics.length,
    skippedMissingMention,
    refs,
    note:
      `主题与正负向为平台聚合（非我们逐条打标），分母为平台聚合提及数 ${sumMention}（不是全量评论条数）；${thinSample ? `提及数少于 ${thinTh} 条，主题排名不稳只作线索；` : ''}` +
      (inconsistentTopics.length
        ? `另剔除 ${inconsistentTopics.length} 行数值矛盾主题（负/正向数大于提及数），未参与排名与占比；`
        : '') +
      (skippedMissingMention ? `另有 ${skippedMissingMention} 行提及数缺失未计入；` : '') +
      '（数据可用状态非选品结论）',
  };
}

const FEATURE_STOP_WORDS = new Set([
  'and',
  'or',
  'for',
  'with',
  'the',
  'of',
  'a',
  'an',
  'in',
  'to',
  'on',
  'by',
  'from',
  'that',
  'this',
  'your',
  'its',
  'as',
  'design',
  'designs',
  'type',
  'feature',
  'features',
  'function',
  'functions',
  'material',
  'style',
  'use',
  'using',
  'used',
]);

/** 标题是否字面提及某卖点：拆出卖点名里的实义词，命中 ≥2 个（只有 1 个词时要求命中它）即算提及 */
export function titleMentionsFeature(title = '', featureName = '') {
  const words = String(featureName ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !FEATURE_STOP_WORDS.has(w));
  const uniq = [...new Set(words)];
  if (!uniq.length) return false;
  const t = String(title ?? '').toLowerCase();
  const hits = uniq.filter((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(t)).length;
  return uniq.length === 1 ? hits >= 1 : hits >= 2;
}

/** similar_product_feature 卖点分布与候选标题覆盖对照（share 已是百分数点数）。
 *  2026-12-23 实测：特征是细粒度多标签，商品数占比普遍 5–55%（固定 ≥60% 标配线全空），不同查询词水位差异也大；
 *  故高频卖点改按商品数占比取 Top 相对位次；差异化用「超配差值 = 月销占比 − 商品数占比 > 0」（相对更能卖）且标题未提及。 */
/** 提取卖点/查询词的英文词根（小写、去常见虚词、简单去复数 s；仅做字面重合检查，不做语义臆断） */
function featureTokens(text) {
  const stop = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'set', 'kit']);
  return String(text ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !stop.has(w))
    .map((w) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w));
}

export function analyzeFeaturesCoverage(rec, {title = '', asin = null, queryWord = null} = {}) {
  const qw = String(queryWord ?? rec?.productName ?? '').trim() || null;
  if (!rec || !Array.isArray(rec.features) || !rec.features.length) {
    return {
      state: 'unavailable',
      ok: false,
      asin,
      queryWord: qw,
      reason: rec?.reason ?? 'similar_product_feature 未返回卖点项',
      features: [],
      inconsistentFeatures: [],
      inconsistentCount: 0,
    };
  }
  const mapped = rec.features
    .map((f) => {
      const pcs = nonNegNum(f.productCountShare);
      const mss = nonNegNum(f.monthlySalesShare);
      return {
        feature: f.feature ?? null,
        productCountShare: pcs,
        monthlySalesShare: mss,
        overIndexPt: pcs !== null && mss !== null ? round1(mss - pcs) : null,
        titleMentioned: titleMentionsFeature(title, f.feature ?? ''),
        description: sliceText(f.description, 140),
      };
    })
    .filter((f) => f.feature);
  // 平台侧自相矛盾行：0% 商品占比却声称占正销量（2026-12-23 实测 quilling tools 出现 pcs=0, mss=51.8）→ 剔除并披露，不进超配排序
  const inconsistentFeatures = mapped
    .filter((f) => f.productCountShare === 0 && f.monthlySalesShare !== null && f.monthlySalesShare > 0)
    .map((f) => ({
      feature: f.feature,
      productCountShare: f.productCountShare,
      monthlySalesShare: f.monthlySalesShare,
      reason: '商品数占比为 0% 但月销占比为正，数学上自相矛盾（平台原始返回如此），已剔除',
    }));
  const incSet = new Set(inconsistentFeatures.map((f) => f.feature));
  const features = mapped.filter((f) => !incSet.has(f.feature));

  const topFeaturesByCount = features
    .filter((f) => f.productCountShare !== null)
    .slice()
    .sort((a, b) => b.productCountShare - a.productCountShare)
    .slice(0, VOICE_DEFAULTS.topStandardCount)
    .map((f) => ({feature: f.feature, productCountShare: f.productCountShare, monthlySalesShare: f.monthlySalesShare}));
  const coverageGaps = features
    .filter((f) => f.overIndexPt !== null && f.overIndexPt > 0 && !f.titleMentioned)
    .sort((a, b) => b.overIndexPt - a.overIndexPt || b.monthlySalesShare - a.monthlySalesShare)
    .slice(0, VOICE_DEFAULTS.maxGapCount);

  const qTokens = new Set(featureTokens(qw));
  const unmatchedFeatures = topFeaturesByCount
    .filter((f) => {
      const fTokens = featureTokens(f.feature);
      return !fTokens.some((t) => qTokens.has(t));
    })
    .map((f) => f.feature);
  const topFeatureQueryOverlap = {
    queryWord: qw,
    topCount: topFeaturesByCount.length,
    matchedCount: topFeaturesByCount.length - unmatchedFeatures.length,
    unmatchedFeatures,
    overlapWeak: Boolean(qw) && topFeaturesByCount.length > 0 && unmatchedFeatures.length === topFeaturesByCount.length,
  };

  const cleanNote = inconsistentFeatures.length
    ? `已剔除平台侧「商品占比 0% 却有销量占比」矛盾行 ${inconsistentFeatures.length} 行。`
    : '';
  const overlapNote = topFeatureQueryOverlap.overlapWeak
    ? `⚠ 查询词「${qw}」与商品数占比前 3 卖点（${topFeaturesByCount.map((f) => f.feature).join('、')}）字面词根重合为 0，提示查询词可能偏宽或发生漂移；`
    : `查询词「${qw ?? '未注明'}」与 Top3 卖点字面词根重合 ${topFeatureQueryOverlap.matchedCount}/${topFeatureQueryOverlap.topCount}（仅字面参考）；`;
  return {
    state: features.length ? 'passed' : 'unavailable',
    ok: features.length > 0,
    asin,
    queryWord: qw,
    sample: rec.sample ?? null,
    reason: features.length
      ? null
      : mapped.length > 0 && inconsistentFeatures.length === mapped.length
        ? '平台返回的卖点行全部因「商品占比 0% 却有销量占比」自相矛盾被剔除（明细见 inconsistentFeatures）'
        : '卖点行清洗后无可用项',
    features: features.slice(0, 10),
    topFeaturesByCount,
    coverageGaps,
    inconsistentFeatures,
    inconsistentCount: inconsistentFeatures.length,
    topFeatureQueryOverlap,
    basis:
      `样本为平台同类畅销品统计（原文：${rec.sample ?? '接口未给样本说明'}）；productCountShare=带该卖点商品占比%、monthlySalesShare=这些商品月销占比%，二者分母不同不可相加。${cleanNote}` +
      `高频卖点按商品占比取前 ${VOICE_DEFAULTS.topStandardCount} 名（相对位次）；差异化线索用「超配差值 = 月销占比 − 商品数占比 > 0 且标题未提及」（相关性线索不是因果已证结论）。` +
      overlapNote +
      '注意：同一查询词平台两次返回的卖点分布可能变化（2026-12-23 实测）；宽查询词可能混入相邻品类工具或纸品（如 book binding 出现 Spiral Binding 仍可能是笔记本而非装订单元），字面重合≠语义同类，须人工看图把关；「标题未提及」只按英文字面匹配，不代表商品本身没有这个卖点，须看图片/A+ 与实物确认。',
  };
}

const QA_BUCKETS = Object.freeze([
  {
    key: 'size_fit',
    label: '尺寸规格/兼容适配',
    re: /\b(size|dimension|measure|length|width|height|fit|fits|fitment|compatible|inch|inches|cm|mm)\b/i,
  },
  {
    key: 'package_qty',
    label: '包装数量/包含配件',
    re: /\b(how many|pack|pieces?|included|include|comes with|come with|set of|quantity)\b/i,
  },
  {
    key: 'install_usage',
    label: '安装使用/适用场景',
    re: /\b(how (?:to|do)|install\w*|assembl\w*|use it|used for|work (?:for|with|on)|can i use|outdoor|indoor)\b/i,
  },
  {
    key: 'material_care',
    label: '材质/清洁保养',
    re: /\b(material|stainless|steel|plastic|clean|wash|rust|waterproof|dishwasher|wood)\b/i,
  },
  {
    key: 'durability_quality',
    label: '质量耐用/承重',
    re: /\b(durable|quality|sturdy|strong|hold|weight|heavy|last|support)\b/i,
  },
]);

/** 买家问答（AlexaQuestions）归类：互斥首命中分桶，桶内条数相加 = 取回提问总数 */
export function summarizeBuyerQuestions(qa) {
  if (!qa || qa.error) {
    const msg = qa?.error ? String(qa.error) : '未查询买家问答';
    const pending = Boolean(qa?.pending) || /还在采|in progress|仍在采集|task.*running/i.test(msg);
    return {state: pending ? 'pending' : 'unavailable', ok: false, pending, reason: msg.slice(0, 220), buckets: []};
  }
  const qs = Array.isArray(qa.questions) ? qa.questions : [];
  if (!qa.ok || !qs.length) {
    return {
      state: 'unavailable',
      ok: false,
      taskId: qa.taskId ?? null,
      reason: qa.reason ?? '该品没有采集到买家提问（或问答为空）',
      boilerplateRemoved: Array.isArray(qa.boilerplate) ? qa.boilerplate.length : 0,
      buckets: [],
    };
  }
  const map = new Map(QA_BUCKETS.map((b) => [b.key, {b, own: []}]));
  const other = [];
  for (const q of qs) {
    const text = String(q.question ?? '');
    const hit = QA_BUCKETS.find((b) => b.re.test(text));
    if (hit) map.get(hit.key).own.push(q);
    else other.push(q);
  }
  const total = qs.length;
  const outBuckets = QA_BUCKETS.map((b) => {
    const own = map.get(b.key).own;
    return {
      key: b.key,
      label: b.label,
      count: own.length,
      sharePct: total ? round1((own.length / total) * 100) : null,
      examples: own.slice(0, 3).map((q) => ({question: sliceText(q.question, 150), answer: sliceText(q.answer, 200)})),
    };
  });
  outBuckets.push({
    key: 'other',
    label: '其它提问（规则未归入上类）',
    count: other.length,
    sharePct: total ? round1((other.length / total) * 100) : null,
    examples: other.slice(0, 5).map((q) => ({question: sliceText(q.question, 150), answer: sliceText(q.answer, 200)})),
  });
  const boilerplateN = Array.isArray(qa.boilerplate) ? qa.boilerplate.length : 0;
  return {
    state: 'passed',
    ok: true,
    taskId: qa.taskId ?? null,
    platformReportedTotal: qa.total ?? null,
    returnedCount: total,
    boilerplateRemoved: boilerplateN,
    buckets: outBuckets,
    note:
      `取回非固定栏目的买家提问 ${total} 条（接口报总量 ${qa.total ?? '缺'} 条；接口未说明翻页方式，不足总量时不假装全量）；已剔除页面固定栏目 ${boilerplateN} 条；` +
      '提问来自买家，答案是亚马逊 AI 生成（非卖家官方回复，未逐条核实）；分桶按首个命中规则互斥归类，各桶相加等于取回提问数。' +
      (qa.note ? ` 补充：${qa.note}` : ''),
  };
}
