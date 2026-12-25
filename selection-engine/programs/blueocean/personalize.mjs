// personalize.mjs — 画像 × 候选：匹配理由、个性化排序、三情景、方向建议（2026-12-12）
//
// 只做纯计算，不调接口、不花积分；所有结论都带"为什么"，不做 100 分假精确。
// 硬约束（预算/重量/MOQ/认证/禁忌/毛利线）先过滤，再排序；风险证据不参与加分补偿。

import {TABOO_RE} from './profile.mjs';
import {stressScenarios} from '../../economics/stress-test.mjs';
import {seedDisposition, wordBankWeight, isBulkyPhrase, WIDE_WORD_CATS} from './seed-pick.mjs';
import {pickDiverseGroupWords, wordClusterOf} from './direction-diversity.mjs';

export {TABOO_RE};

const num = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

/**
 * 候选和画像配不配。
 * @param {{profile:object, policy?:object, candidate:object}} input
 * @returns {{verdict:'fit'|'conditional'|'mismatch', reasons:string[], gaps:string[], tags:string[]}}
 */
export function tabooHits(profile = {}, title = '') {
  return (profile.taboos ?? []).filter((t) => TABOO_RE[t]?.test(String(title ?? '')));
}

/**
 * 变体数硬筛：默认上限 4；上限写 null 才是卖家已明确不限。
 * 缺数也不放行（不能证明没超过）。返回 null 表示通过，返回文字表示为什么拦。
 */
export function variationLimitReason({limit = null, variationCount = null} = {}) {
  if (limit === null || limit === undefined) return null;
  const max = Number(limit);
  if (!Number.isFinite(max)) return null;
  const n =
    variationCount === null || variationCount === undefined || variationCount === '' ? null : Number(variationCount);
  if (!Number.isFinite(n)) return `变体数缺失/判不了，不能确认不超过上限 ${max} 个`;
  if (n > max) return `变体 ${n} 个超过上限 ${max} 个`;
  return null;
}

export function matchCandidate({profile = {}, candidate = {}} = {}) {
  const reasons = [];
  const gaps = [];
  let hardFail = false;
  const caps = profile.capabilities ?? {};
  const cons = profile.constraints ?? {};
  const goals = profile.goals ?? {};
  const prefs = profile.preferences ?? {};
  const price = num(candidate.price);
  const margin = num(candidate.grossMarginPct ?? candidate.account?.grossMarginPct);
  const net = num(candidate.netAfterAd ?? candidate.account?.netAfterAd);
  const weight = num(candidate.weightKg ?? candidate.packageWeightKg ?? candidate.signals?.weightKg);
  const variationCount = num(candidate.variationCount ?? candidate.signals?.variationCount);
  const moq = num(candidate.moq ?? candidate.account?.quote?.moq ?? candidate.signals?.moq);
  const quote = candidate.account?.quote ?? null;
  const quotePlaceholder = quote?.placeholder === true;
  const stock = num(candidate.stock ?? quote?.stock);
  const certRequired = Boolean(candidate.certificationRequired ?? candidate.certification?.hard?.length);
  const patentLevel = candidate.patentImage?.level ?? null;
  const ipCleared = Boolean(
    candidate.ipManual?.cleared ||
    candidate.workflowStatus === 'ready' ||
    candidate.patentImage?.independentReview ||
    (candidate.evidenceStatus === 'complete' && candidate.aiReviewStatus === 'low_risk'),
  );
  const title = String(candidate.title ?? '');

  // 硬约束
  if (margin !== null && goals.minMarginPct !== undefined && margin < goals.minMarginPct) {
    hardFail = true;
    gaps.push(`毛利 ${margin}% 低于你的目标 ${goals.minMarginPct}%`);
  }
  if (moq !== null && cons.moqMax !== undefined && moq > cons.moqMax) {
    hardFail = true;
    gaps.push(`起订 ${moq} 件超过你的上限 ${cons.moqMax} 件`);
  }
  if (weight !== null && cons.maxWeightKg !== undefined && weight > cons.maxWeightKg) {
    hardFail = true;
    gaps.push(`重量 ${weight}kg 超过你的上限 ${cons.maxWeightKg}kg`);
  }
  const variationReason = variationLimitReason({limit: cons.maxVariationCount, variationCount});
  if (variationReason) {
    hardFail = true;
    gaps.push(variationReason);
  }
  if (certRequired && !caps.certification) {
    hardFail = true;
    gaps.push('这个品要认证，你没有认证能力');
  }
  const hitTaboos = tabooHits(profile, title);
  if (hitTaboos.length) {
    hardFail = true;
    gaps.push(`碰到你的禁忌：${hitTaboos.join('、')}`);
  }
  if (hardFail) return {verdict: 'mismatch', reasons, gaps, tags: hitTaboos};

  // 条件项（不淘汰，但不能叫"合适"）
  if (quotePlaceholder) gaps.push('1688 详情全零占位（unknown），要问供应商');
  else if (stock === 0) gaps.push('1688 库存 0，要问供应商');
  if (patentLevel === 'high' && !ipCleared) gaps.push('外观专利有在权命中，没确认错配前不能做');
  if (net !== null && net < 0) gaps.push(`扣广告后每单 ${net.toFixed(2)}，广告一停就亏`);
  if (margin === null) gaps.push('毛利还没算');

  // 匹配理由
  if (!caps.design) reasons.push('不用改款、不用开模，白牌现货就能做');
  if (!caps.supplyChain && moq !== null && moq <= 10) reasons.push(`起订 ${moq} 件，没工厂也能拿样`);
  if (price !== null && prefs.priceMin !== undefined && price >= prefs.priceMin)
    reasons.push(`售价 $${price} 在你的价格带里`);
  if (weight !== null && cons.maxWeightKg !== undefined && weight <= cons.maxWeightKg)
    reasons.push('轻小件，头程和仓储压力低');
  if (margin !== null && margin >= (goals.minMarginPct ?? 0) + 10) reasons.push(`毛利 ${margin}% 比你的目标高出一截`);
  if (net !== null && net > 3) reasons.push(`扣广告后每单还能剩 $${net.toFixed(2)}`);

  const verdict = gaps.length ? 'conditional' : 'fit';
  return {verdict, reasons, gaps, tags: hitTaboos};
}

/**
 * 个性化排序：硬淘汰先剔除，再按匹配档位 → 每单净利 → 毛利排。
 * 不用加权总分（利润不能抵消风险）。
 * @returns {{ranked:Array, dropped:Array}}
 */
export function rankCandidates({profile = {}, policy = {}, candidates = []} = {}) {
  const ranked = [];
  const dropped = [];
  for (const c of candidates) {
    const m = matchCandidate({profile, policy, candidate: c});
    const row = {...c, personalization: m};
    if (m.verdict === 'mismatch') {
      dropped.push({asin: c.asin, reasons: m.gaps});
      continue;
    }
    ranked.push(row);
  }
  const tier = {fit: 0, conditional: 1};
  ranked.sort((a, b) => {
    const ta = tier[a.personalization.verdict] ?? 2;
    const tb = tier[b.personalization.verdict] ?? 2;
    if (ta !== tb) return ta - tb;
    const na = num(a.netAfterAd ?? a.account?.netAfterAd) ?? -Infinity;
    const nb = num(b.netAfterAd ?? b.account?.netAfterAd) ?? -Infinity;
    if (nb !== na) return nb - na;
    const ma = num(a.grossMarginPct ?? a.account?.grossMarginPct) ?? -Infinity;
    const mb = num(b.grossMarginPct ?? b.account?.grossMarginPct) ?? -Infinity;
    return mb - ma;
  });
  return {ranked, dropped};
}

export function scenarios({candidate = {}} = {}) {
  return stressScenarios(candidate);
}

/**
 * 画像 → 探索方向建议（只是方向，供给要另验，不能当推荐）。
 *
 * 2026-12-24 重做：原来这里是写死的 20 个手作/收纳辅料词——19 个一模一样，不看词库战绩，
 * 还推荐了会被「无认证能力→需要认证的品硬淘汰」砍掉的手工材料方向。
 * 2026-12-24 防窄与防抛货修正（用户定调"上游开宽水源，不在下游修堤坝、也别把抛货放回来"）：
 *   · 只从本站词库**有战绩**（yieldCats>0）且非停用/禁忌的词里取；抛货形态词（储物箱/架/柜、猫爬架、狗窝等）不进画像建议候选；
 *   · 打分只认词库战绩与宽窄（wordBankWeight）× 清理因子，**去掉轻小形态 ×1.6 偏置**（轻小由重量/运费硬门把关，源头不推）；
 *   · 按 topCat 分组后，**组内按形态簇去重各取 1 个最高词、最多 5 个**（宁少不拿 5 种垫凑数）；组排序看组内可选形态词数量。
 * 没有认证能力时不推 Arts/Crafts、Toys & Games、Baby 等大概率要认证的 topCat。没有传词库就没有建议（不硬造）。
 * @param {object} profile
 * @param {{site?:string, words?:Array<object>, isTaboo?:(word:string)=>boolean}} [opts]
 * @returns {Array<{direction:string, why:string, seedWords:string[]}>}
 */
export function suggestDirections(profile = {}, {site = profile.site ?? 'US', words = [], isTaboo = null} = {}) {
  const noCert = !profile.capabilities?.certification;
  const CERT_RISK_TOPCAT = /(arts\s*,\s*crafts|toys\s*&\s*games|baby|baby\s*&\s*toddler)/i;
  const groups = new Map();
  for (const item of Array.isArray(words) ? words : []) {
    const word = String(item?.word ?? item ?? '').trim();
    if (!word || isBulkyPhrase(word)) continue; // 抛货形态源头不推（重量/运费硬门照旧不变）
    const yielded = Math.max(0, Number(item?.yieldCats) || 0);
    if (yielded <= 0) continue; // 只推有战绩的；没产出记录的不叫「建议」
    // 2026-12-24 晚：宽词（带出过 ≥10 个类目，与 wordNarrowFactor 同一口径）不进画像建议——
    // 本轮 16 个有战绩建议词里最宽的两个 kitchen appliances（cats 11）、office organization（cats 12）只是大路货入口；
    // 不硬删，加权抽样/探索位仍可能抽到。
    if (Math.max(0, Number(item?.cats) || 0) >= WIDE_WORD_CATS) continue;
    const disp = seedDisposition(word, item, {site});
    if (disp.action === 'stop') continue;
    if (typeof isTaboo === 'function' && isTaboo(word)) continue;
    const topCat = String(item?.topCat ?? '').trim() || '其他';
    if (noCert && CERT_RISK_TOPCAT.test(topCat)) continue;
    if (!groups.has(topCat)) groups.set(topCat, []);
    groups.get(topCat).push({word, score: wordBankWeight(item) * disp.factor, yielded, cluster: wordClusterOf(word)});
  }
  const ranked = [...groups.entries()]
    .map(([topCat, list]) => {
      list.sort((a, b) => b.score - a.score || a.word.localeCompare(b.word));
      return {topCat, list, topScore: list[0].score};
    })
    .sort((a, b) => b.list.length - a.list.length || b.topScore - a.topScore || a.topCat.localeCompare(b.topCat));
  return ranked.slice(0, 4).map((g) => {
    const picked = pickDiverseGroupWords(g.list, 5);
    return {
      direction: `词库有战绩·${g.topCat}`,
      why: `词库实测带出过 ${g.list.reduce((s, x) => Math.max(s, x.yielded), 0)} 个产出类目（历史战绩，本轮还要重新验；覆盖 ${picked.length} 种非抛货形态）`,
      seedWords: picked.map((x) => x.word),
    };
  });
}
