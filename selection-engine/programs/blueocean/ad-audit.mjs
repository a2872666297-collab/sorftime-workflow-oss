// ad-audit.mjs — 广告账：把一个品的广告数据查全，算成"每单广告费 / 全广告占比 / TACOS"
//
// 为什么进管线（2026-12-11 用户定调）：
//   之前蓝海结论只拿**主词**估一个广告占比，"这个品的流量有几成是买来的、哪些词打一单亏一单"
//   一个都没查，就敢说能做。现在这一步是管线的一环：候选排出来以后，给前 N 个各查一遍，
//   查不出、过不去都写进报告，不许用"蓝海"盖过去。
//
// 数据来源（全部走 guardedCall，留痕和额度都归额度守卫管）：
//   MCP：反查流量词（自然/广告位、广告流量占比、推荐出价）、对手广告结构（活动/广告组/在投词）、
//        每个词的 CPC / 转化率 / 理论 ACOS / 首页广告日预算、词下广告位、CPC 走势、曝光位走势
//   CLI：该词实时搜索结果页（只有 CLI 有；管线里默认不调）
//
// 仍然查不到的（只有卖家后台有）：实际花费、实际 TACOS、广告单占比、实际 CPC。
// 报告里写清楚，不拿估算冒充实测。
//
// 这个文件只负责"算"和"查"，怎么写进报告由 report.mjs / 调用方决定（纯函数可单测）。

import {guardedCall, stats} from '../../platforms/core/budget.mjs';
import {fromTrafficTerms, fromRankingTrend} from '../../platforms/amazon/product.mjs';
import {summarizeAdStructure} from '../../platforms/amazon/ads.mjs';
import {fromKeywordDetail, parseKeywordTrend} from '../../platforms/amazon/keyword.mjs';
import {trendRecordFromParsed} from './demand-analysis.mjs';
import {getAdapter} from '../../platforms/index.mjs';
import {callCapability} from '../../platforms/core/protocol.mjs';

export const num = (v) => {
  const n = Number(String(v ?? '').replace(/[%,$]/g, ''));
  return Number.isFinite(n) ? n : null;
};
// 判读专用：null/空串必须保持"没有"，不能变成 0（`num(null)` 会回 0，拿它判"缺"会误判成有数）
export const numOrNull = (v) => (v === null || v === undefined || v === '' ? null : num(v));
export const round2 = (v) =>
  v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100;
/** 广告账的判读线（都是自定线，用户可随时改；没有一条来自平台规则） */
export const AD_BILL_LINES = Object.freeze({
  // 这个链接的点击里 ≥ 这个比例来自广告：说明销量是买来的，新人进来也得买
  watchAdWordSharePct: 60,
  // 一个词至少要有这么多广告点击，才拿它的理论 ACOS 说"打一单亏一单"（样本太少不算数）
  minWordAdClicks: 50,
  // 每单都靠广告时，广告费一个人吃掉整个售价——任何毛利都补不上
  maxAllAdSharePct: 100,
});
/**
 * 纯计算：广告费模型（不碰网络，可单测）
 *
 * 口径（2026-12-11 修正）：`ad_traffic_ratio` 是**这个词内部**这个品的流量里广告占几成，
 * 不是全店占比（三个词都 100% 很常见，加起来 300% 就露馅了）。
 * 所以全店广告份额要这样折：
 *   词的曝光权重 = 月搜索量 × 这个品在该词的点击份额（拿不到就不算）
 *   广告点击量   = 曝光权重 × 词内广告占比
 *   全店广告份额 = Σ 广告点击量 ÷ Σ 曝光权重
 * 每单广告费按广告点击量加权。
 * @param {{trafficRows?:Array, keywordRecs?:Array, structure?:object, price?:number|null}} input
 * @returns {object}
 */
export function buildAdBillModel({trafficRows = [], keywordRecs = [], structure = null, price = null} = {}) {
  const recByWord = new Map(keywordRecs.map((r) => [String(r.name ?? r.id ?? ''), r]));
  const costOf = ({cpc, cvr}) => (num(cpc) > 0 && num(cvr) > 0 ? round2(num(cpc) / (num(cvr) / 100)) : null);
  const words = [];
  const seen = new Set();
  for (const t of trafficRows) {
    const key = String(t.keyword ?? '');
    if (!key) continue;
    const rec = recByWord.get(key);
    const cpc = numOrNull(rec?.keywords?.cpc) ?? numOrNull(t.recommendedBid);
    // 转化率优先用关键词接口现算的；样本不够时退回 traffic_terms 自己返回的
    // click_conversion_rate_d90（接口真实字段，实测与 sales/clicks 现算值一致）。
    const cvr =
      numOrNull(rec?.keywords?.purchaseCvr) ??
      (t.derivedCvrReliable ? numOrNull(t.derivedCvr) : null) ??
      ((numOrNull(t.clickConversionRate90d) ?? 0) > 0 ? numOrNull(t.clickConversionRate90d) : null);
    const adRatio = num(t.adTrafficRatio) ?? 0; // 词内广告占比
    const volume = numOrNull(t.monthlySearchVolume) ?? numOrNull(rec?.keywords?.monthlySearchVolume);
    const clickShare = num(t.shareClickRate);
    // 曝光权重：月搜索量 × 点击份额。缺任何一个就不参与（不拿 0 顶）
    const weight = volume !== null && volume > 0 && clickShare !== null && clickShare > 0 ? volume * clickShare : 0;
    words.push({
      keyword: key,
      hasAd: Boolean(t.hasAd),
      adRatioPct: adRatio,
      organicRatioPct: num(t.organicTrafficRatio) ?? 0,
      exposureWeight: Math.round(weight),
      adClicks: Math.round(weight * (adRatio / 100)),
      cpc,
      cvrPct: cvr,
      costPerOrder: costOf({cpc, cvr}),
      monthlySearchVolume: volume,
      clickSharePct: clickShare,
      page1AdBudgetDaily: num(rec?.keywords?.page1AdBudgetDaily),
      acosDerived: num(rec?.keywords?.acosDerived),
      from: 'traffic',
    });
    seen.add(key);
  }
  // 广告结构里有、但反查词没覆盖的词：只补 CPC/CVR，权重未知（0）
  for (const c of structure?.campaigns ?? []) {
    for (const g of c.adGroups ?? []) {
      for (const k of g.keywords ?? []) {
        const key = String(k);
        if (seen.has(key)) continue;
        const rec = recByWord.get(key);
        if (!rec) continue;
        const cpc = num(rec.keywords?.cpc);
        const cvr = num(rec.keywords?.purchaseCvr);
        words.push({
          keyword: key,
          hasAd: true,
          adRatioPct: 100,
          organicRatioPct: 0,
          exposureWeight: 0,
          adClicks: 0,
          cpc,
          cvrPct: cvr,
          costPerOrder: costOf({cpc, cvr}),
          monthlySearchVolume: num(rec.keywords?.monthlySearchVolume),
          clickSharePct: null,
          page1AdBudgetDaily: num(rec.keywords?.page1AdBudgetDaily),
          acosDerived: num(rec.keywords?.acosDerived),
          from: 'structure',
        });
        seen.add(key);
      }
    }
  }
  const totalWeight = words.reduce((s, w) => s + (w.exposureWeight || 0), 0);
  const totalAdClicks = words.reduce((s, w) => s + (w.adClicks || 0), 0);
  const costed = words.filter((w) => w.costPerOrder !== null && w.adClicks > 0);
  const costedClicks = costed.reduce((s, w) => s + w.adClicks, 0);
  const blended =
    costedClicks > 0 ? round2(costed.reduce((s, w) => s + w.adClicks * w.costPerOrder, 0) / costedClicks) : null;
  const adWordSharePct = totalWeight > 0 ? round2((totalAdClicks / totalWeight) * 100) : null;
  const priceN = num(price);
  const allAdPct = blended !== null && priceN > 0 ? round2((blended / priceN) * 100) : null;
  const tacosPct =
    blended !== null && priceN > 0 && adWordSharePct > 0
      ? round2((Math.min(100, adWordSharePct) / 100) * (blended / priceN) * 100)
      : null;
  return {
    price: priceN,
    words,
    pricedWordCount: costed.length,
    blendedCostPerAdOrder: blended,
    adWordSharePct,
    allAdSharePct: allAdPct,
    tacosPct,
    totalExposureWeight: totalWeight,
    totalAdClicks,
    notes: [
      totalWeight > 0 ? null : '所有词都缺"月搜索量×点击份额"，折算不了全店广告份额',
      totalAdClicks > 0 && costedClicks < totalAdClicks
        ? `${totalAdClicks - costedClicks} 个广告点击缺转化率，没进加权`
        : null,
    ].filter(Boolean),
  };
}
/**
 * 广告账判读（纯函数）：把模型折成"能不能做"的一句话。
 *
 * 只拿接口算得出来的三件事下判断：
 *   ① 每单广告费 ≥ 售价：广告单自己就不赚钱，任何毛利都补不上；
 *   ② 估算 TACOS 超过广告线（默认 35%，和主词广告闸同一条自定线）；
 *   ③ 广告点击占比 ≥60%：这个链接的销量是买来的，不算判死刑，但要明说。
 * 算不出就返回 unknown——"没查"不等于"广告打得动"。
 *
 * @param {object} model buildAdBillModel 的产出
 * @param {{price?:number|null, adShareMaxPct?:number, lines?:object}} [opts]
 * @returns {{level:'ok'|'watch'|'bad'|'unknown', reasons:string[], riskyWords:Array, numbers:object}}
 */
export function adBillVerdict(model, {price = null, adShareMaxPct = 35, lines = AD_BILL_LINES} = {}) {
  const priceN = numOrNull(price) ?? numOrNull(model?.price);
  const blended = numOrNull(model?.blendedCostPerAdOrder);
  const adShare = numOrNull(model?.adWordSharePct);
  const allAd = numOrNull(model?.allAdSharePct);
  const tacos = numOrNull(model?.tacosPct);
  const words = Array.isArray(model?.words) ? model.words : [];
  const riskyWords = words.filter(
    (w) =>
      (numOrNull(w.adClicks) ?? 0) >= lines.minWordAdClicks &&
      ((numOrNull(w.acosDerived) !== null && numOrNull(w.acosDerived) > 100) ||
        (priceN !== null && priceN > 0 && numOrNull(w.costPerOrder) !== null && numOrNull(w.costPerOrder) >= priceN)),
  );
  const numbers = {
    price: priceN,
    blendedCostPerAdOrder: blended,
    adWordSharePct: adShare,
    allAdSharePct: allAd,
    tacosPct: tacos,
    pricedWordCount: numOrNull(model?.pricedWordCount) ?? 0,
    totalAdClicks: numOrNull(model?.totalAdClicks) ?? 0,
  };
  const reasons = [];
  const watch = [];
  if (adShare !== null && adShare >= lines.watchAdWordSharePct) {
    watch.push(`这个链接 ${adShare}% 的点击来自广告：销量是买来的，新人进来也得买`);
  }
  if (riskyWords.length) {
    const list = riskyWords
      .slice(0, 3)
      .map((w) => `${w.keyword} $${w.costPerOrder ?? '缺'}/单`)
      .join('、');
    watch.push(`${riskyWords.length} 个词打一单亏一单：${list}${riskyWords.length > 3 ? ' 等' : ''}`);
  }
  if (blended === null) {
    reasons.push(
      adShare === null
        ? '广告账算不出：缺"月搜索量×点击份额"或转化率'
        : `每单广告费算不出：广告点击占比 ${adShare}%，但缺转化率`,
    );
    return {level: 'unknown', reasons, riskyWords, numbers};
  }
  const tooExpensive = allAd !== null ? allAd >= lines.maxAllAdSharePct : priceN > 0 && blended >= priceN;
  const tacosHigh = tacos !== null && tacos > adShareMaxPct;
  if (tooExpensive) reasons.push(`每单广告费 $${blended} ≥ 售价 $${priceN}：广告单本身就不赚钱`);
  if (tacosHigh) reasons.push(`估算广告花费占销售额 ${tacos}% > 广告线 ${adShareMaxPct}%`);
  if (tooExpensive || tacosHigh) return {level: 'bad', reasons, riskyWords, numbers};
  if (watch.length) return {level: 'watch', reasons: watch, riskyWords, numbers};
  reasons.push(`每单广告费 $${blended}（占售价 ${allAd ?? '缺'}%），估算 TACOS ${tacos ?? '缺'}%`);
  return {level: 'ok', reasons, riskyWords, numbers};
}

/**
 * 真查一个品的广告账（网络调用全走 guardedCall）。
 *
 * 查什么：
 *   ① 反查流量词（调用方已经取过就传 trafficRows，不重复花钱）
 *   ② 对手广告结构
 *   ③ 每个要看的词：CPC / 转化率 / 理论 ACOS / 首页广告日预算
 *   ④ 可选：词下广告位（serpWords 个）
 *   ⑤ 可选：CPC 走势 + 本品曝光位走势（trendWords 个，每个词 2 次调用）
 *   ⑥ 可选：CLI 实时搜索页（withCli，只有 CLI 有）
 *
 * 额度到线（BudgetExceeded）直接往上抛，由调用方决定停整轮还是标"没查完"。
 *
 * @param {{asin:string, price?:number|null, site?:string, pages?:number, maxWords?:number,
 *   serpWords?:number, trendWords?:number, withCli?:boolean, trafficRows?:Array|null, log?:Function}} opts
 * @returns {Promise<object>} 明细 + model + 本次调用数与积分（callsUsed / creditUsed）
 */
export async function collectAdBill({
  asin,
  price = null,
  site = 'US',
  pages = 1,
  maxWords = 8,
  serpWords = 0,
  trendWords = 0,
  withCli = false,
  trafficRows = null,
  log = () => {},
} = {}) {
  const ASIN = String(asin ?? '').trim();
  if (!ASIN) throw new Error('collectAdBill: 缺 asin');
  const SITE = String(site ?? 'US').toUpperCase();
  const before = stats();
  const out = {
    asin: ASIN,
    site: SITE,
    price: num(price),
    at: new Date().toISOString(),
    calls: [],
    traffic: null,
    structure: null,
    keywords: [],
    serpAds: [],
    trends: [],
    ranking: [],
    cliSerp: null,
    model: null,
  };

  const call = async (tool, args, note) => {
    const raw = await guardedCall(tool, args);
    out.calls.push({tool, args, note});
    return raw;
  };

  // ① 反查流量词（自然位 / 广告位 / 广告流量占比 / 推荐出价 / 理论 ACOS）
  const normTraffic = [];
  let startPage = 1;
  if (Array.isArray(trafficRows) && trafficRows.length) {
    // 选品阶段判广告闸时已经取过第 1 页，不再重查；要第 2 页照样补上
    normTraffic.push(...trafficRows);
    startPage = 2;
  }
  for (let page = startPage; page <= pages; page += 1) {
    const raw = await call('product_traffic_terms', {asin: ASIN, amz_site: SITE, page}, `流量词第 ${page} 页`);
    const t = fromTrafficTerms(raw, {asin: ASIN, site: SITE});
    normTraffic.push(...t.rows);
    if (t.rows.length < 20) break;
  }
  out.traffic = normTraffic.map((r) => ({
    keyword: r.keyword,
    hasAd: r.hasAd,
    hasOrganic: r.hasOrganic,
    adSharePct: num(r.adTrafficRatio),
    organicSharePct: num(r.organicTrafficRatio),
    clickConversionRate90d: num(r.clickConversionRate90d),
    clickSharePct: num(r.shareClickRate),
    bid: num(r.recommendedBid),
    monthlySearchVolume: num(r.monthlySearchVolume),
    theoreticalAcos: num(r.theoreticalAcos),
    adPosition: r.ad?.position ?? null,
    organicPosition: r.organic?.position ?? null,
  }));

  // ② 对手广告结构（活动 / 广告组 / 在投词）
  const adRaw = await call('product_sp_ad_structure', {asin: ASIN, site: SITE, page: 1}, '广告结构');
  let structure = {campaigns: [], campaignCount: 0, adGroupCount: 0, keywordCount: 0, asins: [], dataAvailable: false};
  try {
    structure = summarizeAdStructure(adRaw?.data ?? [], {asin: ASIN, site: SITE});
  } catch {
    // 这个品没有广告记录（回包不是数组）：是有效信息，不是故障
  }
  out.structure = structure;

  // ③ 要查的词：有广告位的流量词优先，再补结构里的在投词
  const adTraffic = out.traffic
    .filter((t) => t.hasAd || (t.adSharePct ?? 0) > 0)
    .sort((a, b) => (b.adSharePct ?? 0) - (a.adSharePct ?? 0));
  const structureWords = [];
  for (const c of structure.campaigns ?? [])
    for (const g of c.adGroups ?? [])
      for (const k of g.keywords ?? []) if (!structureWords.includes(k)) structureWords.push(k);
  const targets = [...new Set([...adTraffic.map((t) => t.keyword), ...structureWords])]
    .filter(Boolean)
    .slice(0, Math.max(1, maxWords));

  // ④ 每个词的 CPC / 转化率 / 理论 ACOS / 首页广告日预算 / 广告位占比
  for (const kw of targets) {
    try {
      const raw = await call('keyword_detail', {keyword: kw, keyword_support_site: SITE}, `关键词 ${kw}`);
      const rec = fromKeywordDetail(raw, {platform: 'amazon', keyword: kw});
      out.keywords.push({
        keyword: kw,
        cpc: rec.keywords.cpc,
        cpcMin: rec.keywords.cpcMin,
        cpcMax: rec.keywords.cpcMax,
        purchaseCvr: rec.keywords.purchaseCvr,
        acosDerived: rec.keywords.acosDerived,
        theoreticalAcos: rec.keywords.theoreticalAcos90d,
        monthlySearchVolume: rec.keywords.monthlySearchVolume,
        page1AdBudgetDaily: rec.keywords.page1AdBudgetDaily,
        adRatio: rec.keywords.adRatio,
        purchasesPerClick: rec.keywords.purchaseCvrSource ?? null,
      });
    } catch (e) {
      if (e?.name === 'BudgetExceeded') throw e;
      out.keywords.push({keyword: kw, error: String(e?.message ?? e).slice(0, 100)});
    }
  }

  // ⑤ 词下广告位（现在谁在投、这个品在不在广告位里）
  for (const t of adTraffic.slice(0, Math.max(0, serpWords))) {
    try {
      const raw = await call(
        'keyword_search_results',
        {keyword: t.keyword, keyword_support_site: SITE, position_type: 2, page: 1},
        `广告位 ${t.keyword}`,
      );
      const rows = Array.isArray(raw?.data) ? raw.data : [];
      out.serpAds.push({
        keyword: t.keyword,
        adCount: rows.length,
        asinInAds: rows.some((r) => String(r?.asin ?? r?.ASIN ?? '') === ASIN),
        top: rows
          .slice(0, 5)
          .map((r) => ({asin: r?.asin ?? r?.ASIN ?? null, title: String(r?.title ?? '').slice(0, 40)})),
      });
    } catch (e) {
      if (e?.name === 'BudgetExceeded') throw e;
      out.serpAds.push({keyword: t.keyword, error: String(e?.message ?? e).slice(0, 100)});
    }
  }

  // ⑥ 词 CPC 走势 + 这个品在该词下的曝光位走势
  for (const t of adTraffic.slice(0, Math.max(0, trendWords))) {
    try {
      const raw = await call(
        'keyword_trend',
        {keyword: t.keyword, keyword_support_site: SITE, type: 2},
        `CPC 走势 ${t.keyword}`,
      );
      const tr = parseKeywordTrend(raw, {keyword: t.keyword, site: SITE});
      out.trends.push(trendRecordFromParsed(t.keyword, tr));
    } catch (e) {
      if (e?.name === 'BudgetExceeded') throw e;
      out.trends.push({keyword: t.keyword, error: String(e?.message ?? e).slice(0, 100)});
    }
    try {
      const raw = await call(
        'product_ranking_trend_by_keyword',
        {asin: ASIN, keyword: t.keyword, amz_site: SITE, page: 1},
        `曝光位走势 ${t.keyword}`,
      );
      const r = fromRankingTrend(raw, {asin: ASIN, keyword: t.keyword, site: SITE});
      out.ranking.push({
        keyword: t.keyword,
        summary: r.summary,
        newest: r.rows.slice(0, 3).map((x) => ({type: x.type, page: x.page, position: x.position, time: x.time})),
      });
    } catch (e) {
      if (e?.name === 'BudgetExceeded') throw e;
      out.ranking.push({keyword: t.keyword, error: String(e?.message ?? e).slice(0, 100)});
    }
  }

  // ⑦ CLI 实时搜索结果页（只有 CLI 有）：看这个词此刻第一页有没有这个品的广告位
  if (withCli && adTraffic[0]?.keyword) {
    try {
      const amazonAdapter = await getAdapter('amazon');
      const r = await callCapability(amazonAdapter, 'cli.realtimeSerp', {
        keyword: adTraffic[0].keyword,
        site: SITE,
        maxPolls: 3,
        pollMs: 15000,
      });
      const rows = r?.rows ?? [];
      const mine = rows.filter((x) => String(x?.asin ?? '') === ASIN);
      out.cliSerp = {
        keyword: adTraffic[0].keyword,
        ok: Boolean(r?.ok),
        reason: r?.reason ?? null,
        items: rows.length,
        asinFound: mine.length > 0,
        asinRows: mine.map((x) => ({positionText: x.positionText ?? null})),
      };
    } catch (e) {
      out.cliSerp = {keyword: adTraffic[0].keyword, ok: false, error: String(e?.message ?? e).slice(0, 120)};
    }
  }

  // ⑧ 算账
  const keywordRecs = out.keywords.filter((k) => !k.error).map((k) => ({name: k.keyword, keywords: k}));
  out.model = buildAdBillModel({trafficRows: normTraffic, keywordRecs, structure, price: out.price});
  const after = stats();
  out.callsUsed = Math.max(0, after.calls - before.calls);
  out.creditUsed = Math.max(0, after.creditUsed - before.creditUsed);
  log(
    `广告账 ${ASIN}：查了 ${out.callsUsed} 次，每单广告费 ${out.model.blendedCostPerAdOrder === null ? '算不出' : `$${out.model.blendedCostPerAdOrder}`}`,
  );
  return out;
}
