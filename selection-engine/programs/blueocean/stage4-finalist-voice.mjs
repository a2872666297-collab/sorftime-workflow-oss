// stage4-finalist-voice.mjs — blueocean 最终入围候选的阶段 4 口碑补充（默认前 N 名差评页 + 客户之声）
//
// 2026-12-23 用户确认接入：
//   · 只对最终 picks 前 N 名（--voice-top 默认 3，0 或 --no-voice-pack 关）自动补：
//     差评页 1 页（product_reviews 实测 25 积分）+ 客户之声（product_customers_say 实测 1 积分）；
//     若该候选已由 --buyer-voice 查过客户之声，不重复调接口（也不拿仅 5 条切片硬算总提及占比）。
//   · 卖点分布默认不自动查（--voice-features 开，5 积分/词，按词去重共享；结果带矛盾行清洗与查询词重合提示）；
//     买家问答 QA 默认不自动建任务（--voice-qa 显式开，reuseExisting=true 复用已有任务不重复扣建任务费）。
//   · 产出 p.voicePack（含自定口碑参考信号 signal），作为参考分与风险标签写进 JSON/报告；不硬淘汰、不改 referenceRank 顺序；
//     必须在 writePreCandidateFiles 前挂载，并同步到 candidateData（防 candidates.jsonl 与 blueocean.json 不一致）。

import {getAdapter} from '../../platforms/index.mjs';
import {callCapability} from '../../platforms/core/protocol.mjs';
import {CREDIT_PER_TOOL} from '../../platforms/core/budget.mjs';
import {
  cleanCustomersSay,
  analyzeReviewPainPoints,
  analyzeFeaturesCoverage,
  summarizeBuyerQuestions,
} from '../../analyzers/voice-pack.mjs';
import {voiceReferenceSignal} from '../../analyzers/voice-signal.mjs';
import {STAGE34_DEFAULTS} from './stage34-config.mjs';
import {
  isBudgetStopLike,
  stage34BudgetGuard,
  enterStageCallSegment,
  exitStageCallSegment,
  syncStage34ToCandidateData,
} from './stage34-competition.mjs';

const reviewCost = () => CREDIT_PER_TOOL.product_reviews ?? STAGE34_DEFAULTS.reviewsUnitCredits;
const csCost = () => CREDIT_PER_TOOL.product_customers_say ?? STAGE34_DEFAULTS.customersSayUnitCredits;
const featCost = () => CREDIT_PER_TOOL.similar_product_feature ?? STAGE34_DEFAULTS.featuresUnitCredits;
const qaCost = () => CREDIT_PER_TOOL['cli:AlexaQuestionsCollection'] ?? STAGE34_DEFAULTS.qaSubmitUnitCredits;

function featureWordFor(p) {
  const w = String(p.direction ?? p.adKeyword ?? p.market ?? '').trim();
  if (w) return w;
  return (
    String(p.title ?? '')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 3)
      .join(' ') || null
  );
}

function defaultVoiceFetchers(ctx, opts) {
  // 默认全部走平台注册表能力（callCapability → adapter capability → 内部 guardedCall 记账留痕），不静态直连 amazon/*.mjs
  let adapterRef = null;
  const getCapAdapter = async () => {
    if (!adapterRef) adapterRef = opts.adapter ?? ctx.amazonAdapter ?? (await getAdapter('amazon'));
    return adapterRef;
  };
  const fetchReviewsFn =
    opts.fetchReviewsFn ?? (async (asin, o) => callCapability(await getCapAdapter(), 'product.reviews', asin, o));
  const fetchCsFn =
    opts.fetchCsFn ?? (async (asin, o) => callCapability(await getCapAdapter(), 'product.customersSay', asin, o));
  const fetchFeaturesFn =
    opts.fetchFeaturesFn ??
    (async (word, o) => callCapability(await getCapAdapter(), 'product.similarFeatures', word, o));
  const fetchQaFn = opts.fetchQaFn ?? (async (o) => callCapability(await getCapAdapter(), 'cli.buyerQuestions', o));
  return {fetchReviewsFn, fetchCsFn, fetchFeaturesFn, fetchQaFn};
}

function buildVoiceSummary(enabled, topN, doFeatures, doQa, picks) {
  return {
    enabled,
    topN,
    voiceFeaturesEnabled: doFeatures,
    qaEnabled: doQa,
    candidateCount: Array.isArray(picks) ? picks.length : 0,
    targetCount: enabled ? Math.min(topN, Array.isArray(picks) ? picks.length : 0) : 0,
    checkedCount: 0,
    creditsEstimate: 0,
    qaSubmittedNew: 0,
    qaReused: 0,
    priceBasis:
      'creditsEstimate 为按 2026-12-23 实测单价（差评页 25、客户之声 1、卖点按唯一词 5、QA 新建约 5 复用 0）预估口径；实际扣费以调用台账与后台余额差为准',
    stoppedByBudget: null,
    reason: enabled ? null : '已通过 --no-voice-pack（或 --voice-pack=0）关闭入围口碑补充',
    notes: [
      '口碑信号为自定参考标签（非平台规则、非硬门）：不淘汰候选、不二次改动 referenceRank 顺序；写进候选 JSON 与报告供人工把关。',
      '评论痛点为英文关键词规则归类，差评页低星样本少时结论薄；客户之声已剔除 mention/positive/negative 矛盾行，有概述无明细时提及占比写缺。',
    ],
    targets: [],
  };
}

function estimateVoiceTargetCredits({p, alreadyCs, doFeatures, featCache, doQa}) {
  return (
    reviewCost() +
    (alreadyCs ? 0 : csCost()) +
    (doFeatures && !featCache.has(String(featureWordFor(p) ?? '').toLowerCase()) ? featCost() : 0) +
    (doQa ? qaCost() : 0)
  );
}

async function resolveVoiceCustomers({p, alreadyCs, fetchCsFn, site, catchCall, summary}) {
  if (alreadyCs) {
    return {
      state: 'unavailable',
      ok: false,
      partial: true,
      summary: p.buyerVoice.summary ?? null,
      totalMentions: null,
      negativeSharePct: null,
      topThemeSharePct: null,
      thinSample: true,
      inconsistentCount: 0,
      topNegative: [],
      topPositive: [],
      reason:
        '本轮已通过 --buyer-voice 查询过客户之声（见其 buyerVoice 字段，仅存前 5 条主题）；为避免同一接口重复扣费此处不重查，也不拿 5 条切片重算总提及占比（写缺不补 0）',
    };
  }
  const cr = await catchCall(() => fetchCsFn(p.asin, {site}));
  let customers;
  if (cr.ok) customers = cleanCustomersSay(cr.res);
  else if (cr.code === 'NO_DATA')
    customers = cleanCustomersSay({reason: '评论太少，平台不给客户之声汇总（No relevant data.）——不是接口故障'});
  else customers = cleanCustomersSay({reason: `客户之声取数失败：${cr.reason}`});
  summary.creditsEstimate += csCost();
  return customers;
}

async function resolveVoiceFeatures({p, doFeatures, fetchFeaturesFn, site, featCache, catchCall, summary}) {
  const word = featureWordFor(p);
  if (!doFeatures) {
    return {
      state: 'not_run',
      ok: false,
      queryWord: word,
      reason: '默认不自动查卖点分布（加 --voice-features 开，实测 5 积分/词；或单独跑 market voice --feature-terms=）',
      inconsistentCount: 0,
    };
  }
  const key = String(word ?? '')
    .trim()
    .toLowerCase();
  if (!key) {
    return analyzeFeaturesCoverage({reason: '候选没有可用卖点查询词'}, {title: p.title ?? '', asin: p.asin});
  }
  if (!featCache.has(key)) {
    const fr = await catchCall(() => fetchFeaturesFn(word, {site}));
    featCache.set(key, fr.ok ? {ok: true, res: fr.res} : {ok: false, reason: fr.reason});
    summary.creditsEstimate += featCost(); // 按唯一查询词实发一次接口计入预估（同词后续候选共享不再累加）
  }
  const entry = featCache.get(key);
  return entry.ok
    ? analyzeFeaturesCoverage(entry.res, {title: p.title ?? '', asin: p.asin, queryWord: word})
    : analyzeFeaturesCoverage(
        {reason: `卖点查询词「${word}」取数失败：${entry.reason}`},
        {title: p.title ?? '', asin: p.asin, queryWord: word},
      );
}

async function resolveVoiceQa({p, doQa, cfg, fetchQaFn, site, catchCall, summary}) {
  if (!doQa) {
    return summarizeBuyerQuestions({
      reason:
        '默认不自动建买家问答采集任务（平台抓取实测常超 10–30 分钟）；显式加 --voice-qa 开启（自动接已有任务，不重复建任务扣费）',
    });
  }
  const qr = await catchCall(() =>
    fetchQaFn({
      asin: p.asin,
      site,
      updateHours: 48,
      maxPolls: cfg.voiceQaPolls ?? STAGE34_DEFAULTS.voiceQaPolls,
      pollMs: cfg.voiceQaPollMs ?? STAGE34_DEFAULTS.voiceQaPollMs,
      reuseExisting: true,
    }),
  );
  const subFlag = qr.ok ? qr.res?.submittedNew : qr.submittedNew;
  const reusedByNote = qr.ok && /复用|没重复提交/.test(String(qr.res?.note ?? ''));
  const isNewQa = typeof subFlag === 'boolean' ? subFlag : qr.ok && !reusedByNote;
  if (isNewQa) {
    summary.qaSubmittedNew += 1;
    summary.creditsEstimate += qaCost();
  } else if (qr.ok && (subFlag === false || reusedByNote)) summary.qaReused += 1; // 复用且真正取到结果才计；预算拦截/超时未取到不算复用成功
  return qr.ok
    ? summarizeBuyerQuestions(qr.res)
    : summarizeBuyerQuestions({error: qr.reason, pending: /还在采|in progress/i.test(qr.reason)});
}

export async function attachFinalistVoicePack(ctx, {picks = [], candidateData = []} = {}, opts = {}) {
  const cfg = opts.cfg ?? {};
  const enabled = cfg.voiceEnabled !== false;
  const topN = Number.isFinite(Number(cfg.voiceTop)) ? Math.max(0, Number(cfg.voiceTop)) : STAGE34_DEFAULTS.voiceTop;
  const doFeatures = cfg.voiceFeatures === true;
  const doQa = cfg.voiceQa === true;
  const site = ctx.SITE ?? 'US';
  const log = ctx.log ?? (() => {});
  const nowIso = opts.nowIso ?? new Date().toISOString();
  const {fetchReviewsFn, fetchCsFn, fetchFeaturesFn, fetchQaFn} = defaultVoiceFetchers(ctx, opts);

  const summary = buildVoiceSummary(enabled, topN, doFeatures, doQa, picks);
  if (!enabled || topN === 0 || !Array.isArray(picks) || !picks.length) {
    if (enabled && topN === 0) summary.reason = '本次 --voice-top=0，未自动补入围口碑';
    return summary;
  }

  const targets = picks.slice(0, Math.min(topN, picks.length));
  const featCache = new Map();
  const seg = enterStageCallSegment(opts.segmentReserveCalls ?? 24, ctx.log);
  try {
    for (let idx = 0; idx < targets.length; idx++) {
      const p = targets[idx];
      const alreadyCs = Boolean(p.buyerVoice);
      const est = estimateVoiceTargetCredits({p, alreadyCs, doFeatures, featCache, doQa});
      const guard = await stage34BudgetGuard(ctx, est, doQa ? 8 : 6);
      if (!guard.ok) {
        summary.stoppedByBudget = guard.reason;
        for (const rest of targets.slice(idx)) {
          summary.targets.push({asin: rest.asin, state: 'skipped_budget', reason: guard.reason});
        }
        log(`   阶段 4 入围口碑：因预算/调用额度停止后续候选（已补 ${summary.checkedCount} 个）：${guard.reason}`);
        break;
      }

      summary.checkedCount += 1;
      let budgetHit = false;
      const catchCall = async (fn) => {
        try {
          return {ok: true, res: await fn()};
        } catch (e) {
          const msg = String(e?.message ?? e).slice(0, 200);
          if (isBudgetStopLike(e, ctx)) {
            budgetHit = true;
            summary.stoppedByBudget = summary.stoppedByBudget ?? `守卫预算线触发：${msg}`;
          }
          return {ok: false, reason: msg, code: e?.code ?? null, submittedNew: e?.submittedNew};
        }
      };

      const rr = await catchCall(() => fetchReviewsFn(p.asin, {site, reviewType: 'Negative', page: 1}));
      const pain = rr.ok
        ? analyzeReviewPainPoints(rr.res)
        : analyzeReviewPainPoints({reason: `差评页取数失败：${rr.reason}`});
      summary.creditsEstimate += reviewCost();

      const customers = await resolveVoiceCustomers({p, alreadyCs, fetchCsFn, site, catchCall, summary});
      const features = await resolveVoiceFeatures({
        p,
        doFeatures,
        fetchFeaturesFn,
        site,
        featCache,
        catchCall,
        summary,
      });
      const qa = await resolveVoiceQa({p, doQa, cfg, fetchQaFn, site, catchCall, summary});

      const signal = voiceReferenceSignal({pain, customers, features, qa});
      p.voicePack = {checkedAt: nowIso, source: 'blueocean-finalist', pain, customers, features, qa, signal};
      summary.targets.push({
        asin: p.asin,
        state: 'checked',
        signalLevel: signal.level,
        signalScore: signal.score,
        tags: signal.tags,
      });
      log(
        `   入围口碑 ${p.asin}：参考信号 ${signal.level}（${signal.score} 分）${signal.tags.length ? '｜' + signal.tags[0].slice(0, 60) : ''}`,
      );

      if (budgetHit) {
        summary.stoppedByBudget = summary.stoppedByBudget ?? '调用过程中触发守卫预算线';
        for (const rest of targets.slice(idx + 1)) {
          summary.targets.push({
            asin: rest.asin,
            state: 'skipped_budget',
            reason: `前置候选触发预算守卫，停止后续付费调用：${summary.stoppedByBudget}`,
          });
        }
        break;
      }
    }
  } finally {
    exitStageCallSegment(seg);
  }

  syncStage34ToCandidateData(picks, candidateData);
  return summary;
}
