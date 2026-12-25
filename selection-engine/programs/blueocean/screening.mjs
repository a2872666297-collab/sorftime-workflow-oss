// screening.mjs — 蓝海候选的两道"出钱前"硬闸（2026-12-10 用户定调：改到能选出真能做的货为止）
//
// 为什么加在选品里：上一轮 3 个候选全是"评论少的新链接"，深挖一核全灭——
//   ① 同款早被做透（最高评论 7466 / 22499 / 13844），选品阶段一次都没盘同款；
//   ② 三个都命中在权/审中专利，选品阶段只"沉底"不拦，等于把雷留到深挖才发现。
// 这两道闸都放在深挖之前：一个品多花 2–3 次调用，比一次 550 积分的深挖便宜得多。
//
// 判定线都是自定线，参数可改：
//   · 同款焊死：同款最高评论 ≥1000，且近一年上架、月销 ≥200 的同款不到 3 个
//   · 专利在权：关键词命中里，最新几件核出有效/审中 → 拦（没核出阻断项的放行，但报告写"未核实的命中"）

import {rivalStructure, sameStyleKind, BARRIER_HIGH, SELLING_MONTHLY, FRESH_MONTHS} from '../../audit/same-style.mjs';
import {legalStatusOf} from '../../compliance/patent-legal.mjs';
import {hitsFromResponse, judgeRisk} from '../../compliance/ip-check.mjs';
import {riskBucketOf, countRiskBuckets} from '../../compliance/legal-bucket.mjs';

/** 同款壁垒的线（自定线，可改） */
export const SAME_GOODS_LINES = Object.freeze({
  maxReviews: BARRIER_HIGH, // 1000
  minFreshSelling: 3, // 近一年上架、月销过线的同款至少几个
  headroomMin: 20, // 类目进入余量低于这个数，才配合"同款老、新面孔少"一起判焊死
  sellingMonthly: SELLING_MONTHLY, // 200
  freshMonths: FRESH_MONTHS, // 12
});
/**
 * 同款壁垒：拿货名/主词搜回来的行，看老链接多高、新面孔卖不卖得动。
 * 2026-12-10 修正：只有"同款老、新面孔少、类目余量也低"三条同时成立才算焊死。
 * 只看同款里有老链接就拦，会把"类目余量 58.7%、新人明明分得到量"的市场也毙掉——
 * 那和类目闸自己的结论打架（上一轮 Yarn Storage 就这么被误杀）。
 * @param {Array} rows 搜同款回来的商品行（自己不算）
 * @param {{excludeId?:string|null, asOf?:Date, lines?:object, headroomPct?:number|null}} [opts]
 * @returns {{pass:boolean, kind:object, stats:object, why:string|null}}
 */
export function sameGoodsVerdict(
  rows,
  {excludeId = null, asOf = new Date(), lines = SAME_GOODS_LINES, headroomPct = null} = {},
) {
  const stats = rivalStructure(rows, {excludeId, asOf});
  const kind = sameStyleKind(stats);
  const headroom = headroomPct === null || headroomPct === undefined ? null : Number(headroomPct);
  // 余量取不到时按"紧"处理：没数就别假装宽
  const tight = headroom === null || !Number.isFinite(headroom) || headroom < lines.headroomMin;
  const oldRivals =
    stats.maxReviews !== null && stats.maxReviews >= lines.maxReviews && stats.freshSelling < lines.minFreshSelling;
  const welded = oldRivals && tight;
  let why = null;
  if (welded) {
    why = `同款最高评论 ${stats.maxReviews}（≥${lines.maxReviews}）、近一年卖得动的新面孔只有 ${stats.freshSelling} 个（<${lines.minFreshSelling}）、类目进入余量 ${headroom === null ? '缺' : `${headroom}%`}（<${lines.headroomMin}%）：老人焊死`;
  }
  return {pass: !welded, kind, stats, why, tight, headroom};
}
/**
 * 专利相关性（2026-12-11 审计后加）：免费能拿到的只有标题（专利检索不回摘要/权利要求，
 * 那些要调付费的 patent_request），所以只能按"专利标题 vs 本品标题"的实词重合算。
 * 口径：重合 ≥2 判强相关、=1 判弱相关、0 判不相关。
 * 强相关的在权命中才硬拦；弱相关只在报告里标"待人工"，不拦也不花钱核。
 */
export const PATENT_RELEVANCE = Object.freeze({strong: 2, weak: 1});
// 语法词、营销词、专利套话：这些重合不算"相关"
export const TITLE_STOP = new Set([
  'with',
  'for',
  'and',
  'the',
  'set',
  'pack',
  'pcs',
  'inch',
  'inches',
  'piece',
  'pieces',
  'count',
  'size',
  'color',
  'colors',
  'updated',
  'super',
  'strong',
  'large',
  'new',
  'heavy',
  'duty',
  'multi',
  'anti',
  'scratch',
  'lbs',
  'kit',
  'use',
  'using',
  'over',
  'non',
  'black',
  'white',
  'blue',
  'red',
  'method',
  'methods',
  'system',
  'systems',
  'apparatus',
  'device',
  'devices',
  'assembly',
  'article',
  'articles',
  'thereof',
  'combination',
  'combinations',
  'improved',
  'related',
  'same',
]);
/** 标题 → 实词集合（小写、去停用词、长度 ≥3） */
export function patentTitleTokens(text) {
  return new Set(
    String(text ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !TITLE_STOP.has(w)),
  );
}
/** 专利标题与本品标题的实词重合：{score, matched} */
export function patentRelevance(productTitle, patentTitle) {
  const mine = patentTitleTokens(productTitle);
  if (!mine.size) return {score: 0, matched: []};
  const matched = [...patentTitleTokens(patentTitle)].filter((w) => mine.has(w));
  return {score: matched.length, matched};
}
import {PATENT_AI_VERDICTS} from '../../compliance/patent-relevance.mjs';
export {
  PATENT_AI_VERDICTS,
  buildPatentRelevanceInput,
  patentRelevanceMap,
  summarizePatentRelevance,
} from '../../compliance/patent-relevance.mjs';
/** 五态（2026-12-11 用户定调）：cleared / cleared_with_notes / paused / manual / unchecked */
export const PATENT_STATES = Object.freeze(['cleared', 'cleared_with_notes', 'paused', 'manual', 'unchecked']);
/**
 * 五态判定（2026-12-11 用户定调，写死在这一处）：
 *   关键词在权 / 外观 A（强匹配）→ paused
 *   外观 B/C（存疑/错配，没有视觉分级就不算 A）/ 发明专利待核 / 强相关没核完 / 0 条 / 图搜没结论 → manual
 *   只有弱相关提示 + 图搜 low → cleared_with_notes（带提示，可继续经营验证）
 *   必要检查完成且没有弱相关遗留 → cleared
 * **blocked:false 绝不等于 cleared**；`cleared_with_notes` 也不是"专利安全"，只是"未发现达到拦截条件的在权"。
 * 外观分级（2026-12-11 第十阶段后加）：A/B/C 只能来自看图复核（out/patent-review.json），
 * 标题和相似度分不出来——实测 USD948386S 标题写"Shock absorber"、相似度 75，实际是喷嘴；
 * 所以没有分级数据时，图搜 high 一律 manual（不再直接 paused），宁可人工看一眼，不误杀。
 * @param {{keywordBlocked?:boolean, strongPending?:number, weakHits?:number, noKeywordHits?:boolean,
 *          imageLevel?:'high'|'medium'|'low'|'unknown', designLevels?:Array<'A'|'B'|'C'>|null,
 *          utilityPending?:boolean}} check
 */
export function patentStateOf({
  keywordBlocked = false,
  strongPending = 0,
  weakHits = 0,
  noKeywordHits = false,
  imageLevel = 'unknown',
  designLevels = null,
  utilityPending = false,
} = {}) {
  if (keywordBlocked) return 'paused';
  const levels = Array.isArray(designLevels) ? designLevels : null;
  if (levels?.includes('A')) return 'paused';
  if (levels && (levels.includes('B') || levels.includes('C'))) return 'manual';
  if (utilityPending) return 'manual';
  if (imageLevel === 'high') return 'manual';
  if (imageLevel !== 'low') return 'manual';
  if (strongPending > 0) return 'manual';
  if (noKeywordHits) return 'manual';
  if (weakHits > 0) return 'cleared_with_notes';
  return 'cleared';
}
/** 专利态能不能继续广告/算账：只有 cleared 和 cleared_with_notes 可以 */
export function canProceedToEconomics(patentStatus) {
  return patentStatus === 'cleared' || patentStatus === 'cleared_with_notes';
}
/**
 * 关键词闸：命中经 AI 复核后 0 条相关 → 不为无关命中花法律状态的钱。
 * 结论是“本轮数据未发现相关专利”，不是“没查清”。必须保留定语：不保证无漏检、不是法律意见。
 * 没有 AI 复核时 relevantHits 等于原始命中数，不会触发这条。
 */
export function keywordPatentNoRelevantReason(risk) {
  const hits = Number(risk?.hits ?? 0);
  const relevant = Number(risk?.relevantHits ?? hits);
  if (hits > 0 && relevant === 0) {
    const verified = Number(risk?.verified ?? 0);
    const legacyUnrelated = Number(risk?.unrelatedLookups ?? 0);
    const legacyBlocking = Number(risk?.unrelatedBlocking ?? 0);
    if (legacyUnrelated > 0) {
      return `关键词命中 ${hits} 条，AI 读标题复核后无相关命中；本轮数据未发现相关专利（旧规则曾抽核无关命中 ${legacyUnrelated} 件${legacyBlocking ? `，其中法律在权 ${legacyBlocking} 件` : ''}，按现行规则不采信、不扣级，费用已发生）。不保证没有漏检（检索或标题复核仍可能漏），不是法律意见`;
    }
    return `关键词命中 ${hits} 条，AI 读标题复核后无相关命中；本轮数据未发现相关专利${verified ? `（已核无关命中 ${verified} 件法律状态，不计入本品风险）` : ''}。不保证没有漏检（检索或标题复核仍可能漏），不是法律意见`;
  }
  return null;
}

/**
 * 专利在权：先按关键词命中，再核**强相关**的几件法律状态；有有效/审中 → 拦。
 * 2026-12-11 审计后改了两处：
 *   ① 桶名走 legal-bucket 统一（active 也算 blocking），否则核出来也不拦；
 *   ② 挑件从"最新 3 件"改成"相关度优先、日期只做同分排序"——以前 12 件里 9 件跟产品无关
 *      （给磁吸挂钩核手术器械专利）。没有强相关命中就一分不花，标人工复核。
 * 取不到法律状态不算"干净"：failures 记下来，报告照实写。
 * @param {*} raw patent_search_from_keyword 的原始回包
 * @param {{maxLookups?:number, tool?:string, statusOf?:Function, productTitle?:string|null}} [opts]
 * @returns {Promise<{blocked:boolean, riskLevel:string, hits:number, verified:number, failures:number,
 *   reason:string, judgement:object, relevanceApplied:boolean, lookedUp:object[], bucketCounts:object}>}
 */
export async function patentLegalVerdict(
  raw,
  {
    maxLookups = 3,
    tool = 'patent_search_from_keyword',
    statusOf = legalStatusOf,
    productTitle = null,
    relevanceByNo = null,
    knownLookups = [],
  } = {},
) {
  const {hits, dataAvailable, error} = hitsFromResponse(raw, {tool});
  if (!dataAvailable) return unavailablePatentVerdict(error);

  const withTitle = Boolean(String(productTitle ?? '').trim());
  applyPatentTitleReview(hits, productTitle, withTitle, relevanceByNo);
  const aiApplied = withTitle && hits.some((h) => h.aiRelevance);
  const considered = aiApplied ? hits.filter((h) => patentTierOf(h, withTitle) !== 'none') : hits;
  // 续跑补核时复用已付费的法律状态，不把核过的公告号再调一次 patent_request。
  const reusedLookedUp = reuseKnownPatentLookups(considered, knownLookups);
  const pool = buildPatentLookupPool({considered, withTitle, aiApplied});
  const {verified, failures, lookedUp, budget} = await runPatentLookups({pool, statusOf, maxLookups, reusedLookedUp});

  const {
    buckets,
    blocking,
    strongBlocking,
    weakBlocking,
    strongPending,
    weakPendingHits,
    weakHits,
    weakSamples,
    blocked,
    strongBlockingDesign,
    strongBlockingUtility,
    judgement,
  } = summarizePatentFindings({considered, withTitle});
  const aiCounts = countPatentAiVerdicts(hits, aiApplied);
  const unrelatedLookedUp = lookedUp.filter((x) => x.lookupBasis === 'ai_unrelated_fallback');
  const unrelatedBlocking = unrelatedLookedUp.filter((x) => x.status === 'blocking').length;
  const unrelatedExpired = unrelatedLookedUp.filter((x) => x.status === 'expired').length;
  let riskLevel = judgement.riskLevel;
  if (blocked) riskLevel = 'high';
  else if (blocking.length) riskLevel = 'medium'; // 只有弱相关在权：已核实结论，不硬拦

  const reason = buildPatentReasonText({
    hitsCount: hits.length,
    verified,
    buckets,
    strongBlocking,
    weakBlocking,
    weakPendingHits,
    aiCounts,
    withTitle,
    pool,
    aiApplied,
    strongPending,
    budget,
    failures,
  });

  return {
    blocked,
    riskLevel,
    hits: hits.length,
    verified,
    failures,
    reason,
    judgement,
    relevanceApplied: withTitle,
    aiRelevance: aiCounts,
    relevantHits: considered.length,
    lookedUp,
    bucketCounts: buckets,
    strongPending,
    weakHits,
    weakPending: weakPendingHits.length,
    weakSamples,
    // 2026-12-24 自动深审用：完整弱相关在权公告号（不截断，区别于展示用前 5 条 weakSamples）
    weakBlockingNos: weakBlocking.map((h) => h.publicationNo).filter(Boolean),
    strongBlockingDesign,
    strongBlockingUtility,
    unrelatedLookups: unrelatedLookedUp.length,
    unrelatedChecked: unrelatedLookedUp.map((x) => x.no),
    unrelatedBlocking,
    unrelatedExpired,
    unrelatedRows: unrelatedLookedUp.map((x) => ({no: x.no, status: x.status})),
  };
}

function unavailablePatentVerdict(error) {
  return {
    blocked: false,
    riskLevel: 'unknown',
    hits: 0,
    verified: 0,
    failures: 0,
    reason: `专利检索没拿到可用数据（${error ?? '接口报错'}）：这品按"没核"处理，不当作干净`,
    judgement: null,
    relevanceApplied: false,
    lookedUp: [],
    bucketCounts: {total: 0, blocking: 0, expired: 0, undetermined: 0},
  };
}

function applyPatentTitleReview(hits, productTitle, withTitle, relevanceByNo) {
  const aiLookup = (h) => {
    if (!relevanceByNo) return null;
    const v =
      typeof relevanceByNo.get === 'function' ? relevanceByNo.get(h.publicationNo) : relevanceByNo[h.publicationNo];
    const verdict = String(v?.verdict ?? '').toLowerCase();
    return PATENT_AI_VERDICTS.includes(verdict) ? {verdict, reason: String(v?.reason ?? '').slice(0, 80)} : null;
  };
  if (withTitle) {
    for (const h of hits) {
      h.relevance = patentRelevance(productTitle, h.title);
      const ai = aiLookup(h);
      if (ai) h.aiRelevance = ai;
    }
  }
}

// 2026-12-18：AI 判过标题的命中按 AI 口径分层（same=强相关、related=弱相关但也要核、unrelated=排除）；
// 没判到的退回原标题实词口径，不把"没判到"当成"无关"。
function patentTierOf(h, withTitle) {
  if (!withTitle) return 'strong';
  if (h.aiRelevance) {
    return h.aiRelevance.verdict === 'same' ? 'strong' : h.aiRelevance.verdict === 'related' ? 'weak' : 'none';
  }
  const s = h.relevance?.score ?? 0;
  return s >= PATENT_RELEVANCE.strong ? 'strong' : s === PATENT_RELEVANCE.weak ? 'weak' : 'none';
}

function reuseKnownPatentLookups(considered, knownLookups) {
  const priorByNo = new Map(
    (Array.isArray(knownLookups) ? knownLookups : [])
      .filter((x) => x?.no && x?.legalStatus)
      .map((x) => [String(x.no), x]),
  );
  const reusedLookedUp = [];
  for (const h of considered) {
    const old = priorByNo.get(String(h.publicationNo ?? ''));
    if (!old) continue;
    h.legalStatus = old.legalStatus;
    if (old.patentType) h.patentType = old.patentType;
    reusedLookedUp.push({...old, lookupBasis: old.lookupBasis ?? 'reused', reused: true});
  }
  return reusedLookedUp;
}

const byDateDesc = (a, b) => String(b.publicationDate ?? '').localeCompare(String(a.publicationDate ?? ''));

function buildPatentLookupPool({considered, withTitle, aiApplied}) {
  const pending = considered.filter((h) => riskBucketOf(h.legalStatus) === 'undetermined' && h.publicationNo);
  // 没给品名时退回老口径（最新优先），兼容没有标题的调用方与旧测试。
  // 给了品名：老口径只核强相关；AI 复核后强相关与"相关（related）"都算相关命中，都核，
  // 同类优先、再按公告日期新→旧（老专利多半已过期，先核新的更可能核出在权）。
  // 送核验的只有"确定相关"的命中：AI 判了 same/related 的才送；没判到的按旧口径只送实词强相关
  // （未判到的实词弱相关只留备注，不花钱；避免 AI 漏答时白花额度或挤掉真正相关的件数）。
  return withTitle
    ? pending
        .filter((h) =>
          h.aiRelevance
            ? h.aiRelevance.verdict === 'same' || h.aiRelevance.verdict === 'related'
            : (h.relevance?.score ?? 0) >= PATENT_RELEVANCE.strong,
        )
        .sort((a, b) => {
          if (aiApplied) {
            const r =
              (patentTierOf(a, withTitle) === 'strong' ? 0 : 1) - (patentTierOf(b, withTitle) === 'strong' ? 0 : 1);
            if (r !== 0) return r;
          }
          return byDateDesc(a, b);
        })
    : pending.sort(byDateDesc);
}

async function runPatentLookups({pool, statusOf, maxLookups, reusedLookedUp}) {
  // 2026-12-21 复核更正：AI 已经按标题判无关的命中，不再花 150/件去查法律状态。
  // 法律上有效只说明这项专利还在，不能说明它和本品有关；拿它当风险会误扣等级。
  // 实跑抽到的“在权”分别是虚拟会议、摄像头、遥控器和数据传输专利，和收纳用品无关。
  // 仍保留“标题筛可能漏检”的证据缺口（keywordPatentNoRelevantReason），但不碰无关命中。
  const lookupPlan = pool.map((h) => ({h, lookupBasis: 'relevant'}));

  let verified = reusedLookedUp.length;
  let failures = 0;
  const budget = Math.max(0, Number(maxLookups) || 0);
  const lookedUp = [...reusedLookedUp];
  for (const {h, lookupBasis} of lookupPlan) {
    if (verified >= budget || failures > 0) break;
    let detail;
    try {
      detail = await statusOf(h.publicationNo);
    } catch {
      detail = null;
    }
    // 一次失败就停：工具已经证明不可用时继续烧额度没有意义
    if (!detail?.ok || !detail?.legalStatus || detail.legalStatus.bucket === undefined) {
      failures += 1;
      break;
    }
    h.legalStatus = detail.legalStatus;
    verified += 1;
    lookedUp.push({
      no: h.publicationNo,
      title: String(h.title ?? '').slice(0, 80),
      relevance: h.relevance?.score ?? null,
      aiVerdict: h.aiRelevance?.verdict ?? null,
      status: riskBucketOf(h.legalStatus),
      patentType: detail.patentType ?? h.patentType ?? null,
      pdfUrl: detail.pdfUrl ?? null,
      legalStatus: h.legalStatus,
      // 2026-12-22 深度：预估到期日（状态矛盾复核要用）与原始状态文本；
      // 外观另带全套附图 URL（上限 24），供 deep/max 逐张比对。
      expiryDate: detail.expiryDate ?? null,
      legalRaw: detail.legalRaw ?? null,
      ...(String(detail.patentType ?? h.patentType) === 'design' && Array.isArray(detail.photos)
        ? {photos: detail.photos.slice(0, 24)}
        : {}),
      lookupBasis,
    });
  }
  return {verified, failures, lookedUp, budget};
}

function summarizePatentFindings({considered, withTitle}) {
  const buckets = countRiskBuckets(considered);
  const blocking = considered.filter((h) => riskBucketOf(h.legalStatus) === 'blocking');
  const strongBlocking = withTitle ? blocking.filter((h) => patentTierOf(h, withTitle) === 'strong') : blocking;
  const weakBlocking = withTitle ? blocking.filter((h) => patentTierOf(h, withTitle) === 'weak') : [];
  const strongPending = withTitle
    ? considered.filter(
        (h) => patentTierOf(h, withTitle) === 'strong' && riskBucketOf(h.legalStatus) === 'undetermined',
      ).length
    : 0;
  // 2026-12-18：弱相关只算"还没了结"的——已核实过期的不再挂备注；在权/没核到的照实留作备注。
  const weakPendingHits = withTitle
    ? considered.filter((h) => patentTierOf(h, withTitle) === 'weak' && riskBucketOf(h.legalStatus) === 'undetermined')
    : [];
  const weakHits = withTitle ? weakPendingHits.length + weakBlocking.length : 0;
  const weakSamples = withTitle
    ? [...weakBlocking, ...weakPendingHits].slice(0, 5).map((h) => ({
        no: h.publicationNo ?? null,
        title: String(h.title ?? '').slice(0, 80),
        date: h.publicationDate ?? null,
        status: riskBucketOf(h.legalStatus) === 'blocking' ? 'blocking' : 'undetermined',
      }))
    : [];
  const blocked = strongBlocking.length > 0;
  const strongBlockingDesign = strongBlocking.filter((h) => h.patentType === 'design').length;
  const strongBlockingUtility = strongBlocking.length - strongBlockingDesign;
  const judgement = judgeRisk(considered, {dataAvailable: true});
  return {
    buckets,
    blocking,
    strongBlocking,
    weakBlocking,
    strongPending,
    weakPendingHits,
    weakHits,
    weakSamples,
    blocked,
    strongBlockingDesign,
    strongBlockingUtility,
    judgement,
  };
}

function countPatentAiVerdicts(hits, aiApplied) {
  return aiApplied
    ? {
        judged: hits.filter((h) => h.aiRelevance).length,
        same: hits.filter((h) => h.aiRelevance?.verdict === 'same').length,
        related: hits.filter((h) => h.aiRelevance?.verdict === 'related').length,
        unrelated: hits.filter((h) => h.aiRelevance?.verdict === 'unrelated').length,
      }
    : null;
}

function buildPatentReasonText({
  hitsCount,
  verified,
  buckets,
  strongBlocking,
  weakBlocking,
  weakPendingHits,
  aiCounts,
  withTitle,
  pool,
  aiApplied,
  strongPending,
  budget,
  failures,
}) {
  const parts = [`专利检索命中 ${hitsCount} 条，核了 ${verified} 件`];
  if (buckets.blocking) parts.push(`其中在权 ${buckets.blocking} 件`);
  if (strongBlocking.length) {
    const ids = strongBlocking
      .map((h) => h.publicationNo)
      .filter(Boolean)
      .slice(0, 3);
    parts.push(`强相关在权 ${strongBlocking.length} 件（${ids.join('、') || '公开号缺失'}）`);
  }
  if (weakBlocking.length) parts.push(`弱相关在权 ${weakBlocking.length} 件（已核实结论：不硬拦）`);
  if (aiCounts) {
    parts.push(
      `AI 读标题复核 ${aiCounts.judged} 条：同品 ${aiCounts.same} / 相关 ${aiCounts.related} / 无关 ${aiCounts.unrelated}`,
    );
  }
  if (withTitle && weakPendingHits.length)
    parts.push(`另有 ${weakPendingHits.length} 条相关命中状态未核，记证据缺口继续`);
  if (withTitle && !pool.length) parts.push(`${aiApplied ? '没有相关命中' : '没有强相关命中'}，状态核实一分没花`);
  else if (strongPending) parts.push(`还有 ${strongPending} 条强相关没轮到核（本轮限 ${budget} 件）`);
  if (failures) parts.push('状态核实失败一次即停');
  if (!buckets.blocking && !strongPending && buckets.undetermined === 0 && buckets.expired === hitsCount) {
    parts.push('命中的都已核实为过期');
  }
  return parts.join('；');
}
