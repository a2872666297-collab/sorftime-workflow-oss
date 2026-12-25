// demand-analysis.mjs — 阶段 4：把已有流量词/关键词趋势整理成候选级需求证据（纯函数）
//
// 只汇总已采集的数据；缺月搜趋势就写缺，不拿类目走势顶替单品需求，也不下“能做”的结论。

const num = (v) => {
  if (v === null || v === undefined) return null;
  const n = Number(String(v).replace(/[%,$]/g, '').trim());
  return Number.isFinite(n) ? n : null;
};
const round2 = (v) => (v === null ? null : Math.round((v + Number.EPSILON) * 100) / 100);

/** keyword_trend 解析器的输出 → 可落盘记录；不再读取解析器不返回的字段。 */
export function trendRecordFromParsed(keyword, parsed = {}) {
  return {
    keyword: keyword ?? parsed?.keyword ?? null,
    searchVolumeTrend: parsed?.searchVolumeTrend ?? null,
    rankTrend: parsed?.rankTrend ?? null,
    cpcTrend: parsed?.cpcTrend ?? null,
    latest: parsed?.latest ?? null,
  };
}

/** 扁平点列 → 方向、累计变化和波动；阈值是展示口径，不是选品硬线。 */
export function summarizeMovement(rawPoints = [], {flatPct = 5} = {}) {
  const vals = (Array.isArray(rawPoints) ? rawPoints : [])
    .map((p) => num(p?.value))
    .filter((v) => v !== null && v >= 0);
  if (!vals.length) return {direction: 'unknown', changePct: null, volatilityPct: null, points: 0};
  const first = vals[0];
  const last = vals[vals.length - 1];
  const changePct = first > 0 ? round2(((last - first) / first) * 100) : null;
  const direction =
    changePct === null ? 'unknown' : changePct > flatPct ? 'up' : changePct < -flatPct ? 'down' : 'flat';
  const mean = vals.reduce((s, x) => s + x, 0) / vals.length;
  const variance = vals.reduce((s, x) => s + (x - mean) ** 2, 0) / vals.length;
  const volatilityPct = mean > 0 ? round2((Math.sqrt(variance) / mean) * 100) : null;
  return {direction, changePct, volatilityPct, points: vals.length};
}

const DIRECTION_TEXT = {up: '上升', down: '下降', flat: '基本持平', unknown: '判不了'};

/**
 * @param {object} candidate p 或含 adBill/trend 的候选
 * @returns {{status:'partial'|'missing', topKeywords:Array, topKeywordSharePct:number|null,
 *   searchTrend:object|null, salesTrend:object|null, buyerVoice:object|null, summary:string}}
 */
export function analyzeDemand(candidate = {}) {
  const words = (Array.isArray(candidate?.adBill?.words) ? candidate.adBill.words : [])
    .filter((w) => w && w.keyword)
    .map((w) => ({
      keyword: String(w.keyword),
      monthlySearchVolume: num(w.monthlySearchVolume),
      exposureWeight: num(w.exposureWeight),
      adClicks: num(w.adClicks),
      adRatioPct: num(w.adRatioPct),
    }))
    .sort(
      (a, b) =>
        (b.exposureWeight ?? -1) - (a.exposureWeight ?? -1) ||
        (b.monthlySearchVolume ?? -1) - (a.monthlySearchVolume ?? -1),
    );
  const topKeywords = words.slice(0, 5);
  const weighted = words.filter((w) => (w.exposureWeight ?? 0) > 0);
  const totalWeight = weighted.reduce((s, w) => s + w.exposureWeight, 0);
  const topKeywordSharePct = totalWeight > 0 ? round2((weighted[0].exposureWeight / totalWeight) * 100) : null;

  const trends = (Array.isArray(candidate?.adBill?.trends) ? candidate.adBill.trends : []).filter(
    (t) => t && Array.isArray(t.searchVolumeTrend),
  );
  const preferred = trends.find((t) => t.keyword === topKeywords[0]?.keyword) ?? trends[0] ?? null;
  const movement = preferred ? summarizeMovement(preferred.searchVolumeTrend) : null;
  const latestValue = preferred
    ? (num(preferred.latest?.searchVolume?.value) ??
      [...(preferred.searchVolumeTrend ?? [])]
        .reverse()
        .map((p) => num(p?.value))
        .find((v) => v !== null) ??
      null)
    : null;
  const searchTrend =
    preferred && movement.points > 0 ? {keyword: preferred.keyword ?? null, ...movement, latestValue} : null;
  const salesTrend = candidate?.trend
    ? {
        basis: candidate.trend.basis ?? null,
        value: num(candidate.trend.value),
        declining: Boolean(candidate.trend.declining),
      }
    : null;
  const voice = candidate?.buyerVoice;
  const buyerVoice = !voice
    ? null
    : voice.none
      ? {has: false, unavailable: true, reason: voice.reason ?? null}
      : {has: true, summary: voice.summary ?? null};

  const parts = [];
  if (topKeywords.length) {
    parts.push(
      `核心词：${topKeywords
        .slice(0, 3)
        .map((w) => w.keyword)
        .join('、')}`,
    );
  } else {
    parts.push('核心搜索词没取到');
  }
  if (searchTrend) {
    parts.push(
      `${searchTrend.keyword ?? '主词'} 月搜${DIRECTION_TEXT[searchTrend.direction] ?? '判不了'}${searchTrend.changePct === null ? '' : ` ${searchTrend.changePct}%`}（${searchTrend.points} 期，波动 ${searchTrend.volatilityPct ?? '缺'}%）`,
    );
  } else {
    parts.push('月搜趋势没取到');
  }
  if (topKeywordSharePct !== null) parts.push(`首位流量词权重占 ${topKeywordSharePct}%`);
  if (salesTrend && salesTrend.value !== null)
    parts.push(`本品销量${salesTrend.basis ?? ''} ${salesTrend.value}%${salesTrend.declining ? '（在掉量）' : ''}`);
  if (!buyerVoice) parts.push('买家原声没查（--buyer-voice 可选）');
  else if (!buyerVoice.has) parts.push(`买家原声没拿到（${buyerVoice.reason ?? '平台没有返回汇总'}）`);
  else parts.push(`买家原声：${buyerVoice.summary ?? '有汇总，缺摘要'}`);

  return {
    status: topKeywords.length ? 'partial' : 'missing',
    topKeywords,
    topKeywordSharePct,
    searchTrend,
    salesTrend,
    buyerVoice,
    summary: `${parts.join('；')}。`,
  };
}

/**
 * 买家原声抓取后重算需求。picks 和 candidateData 是两组对象；
 * 不把 candidateData 里的旧 demand 留成重算前的快照。
 */
export function refreshDemandForPicks(picks = [], candidates = []) {
  const byAsin = new Map((Array.isArray(candidates) ? candidates : []).map((c) => [String(c?.asin ?? ''), c]));
  const refreshed = [];
  for (const p of Array.isArray(picks) ? picks : []) {
    if (!p) continue;
    p.demand = analyzeDemand(p);
    const cd = byAsin.get(String(p.asin ?? ''));
    if (cd) {
      cd.demand = p.demand;
      cd.buyerVoice = p.buyerVoice ?? null;
    }
    refreshed.push(String(p.asin ?? ''));
  }
  return refreshed;
}
