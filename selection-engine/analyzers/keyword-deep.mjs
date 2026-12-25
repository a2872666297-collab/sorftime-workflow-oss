// keyword-deep.mjs — 关键词侧深读（Amazon）：CPC 走势 / 季节峰值 / 长尾机会 / 竞品广告结构
//
// 为什么补这四个数（2026-12-01）：
//   选品现在只用 `programs/select/rules.mjs` 的 adGate：每单广告费 = 主词 CPC ÷ 购买转化率。
//   那是一个**当下**的单点，回答不了四个真实问题：
//     1) 这个词今年在涨价还是降价？（CPC 走势）——涨价意味着入场后的广告费比账上算的更贵；
//     2) 哪几个月是旺季？（季节峰值）——备货、进场、清货的时点都靠它；
//     3) 除了主词，还有没有便宜的词可切？（长尾机会）——主词太红时，这是第二条路；
//     4) 对手在投多少活动、多少词？（竞品广告结构）——密度越高，新人抢词越贵。
//
// 分工：
//   - 四个纯函数（cpcTrend / seasonality / longTail / adDensity）+ keywordVerdict：不联网、可离线喂夹具；
//   - analyzeKeywordDeep(raws)：把四个接口的**原始回包**合成一份判断，夹具直接能喂；
//   - keywordDeep({keyword, asin})：唯一联网的入口，四个接口全走 guardedCall（记账 + 重试 + 调用上限）。
//
// 纪律（沿用本仓库的取数与口径习惯）：
//   - 每个接口独立 try/catch：一个失败只记一条 note，不许拖垮其余三项；额度用尽 / 达到调用上限是账号级停机，照旧抛出去；
//   - 缺数据一律 null，不补 0、不拿默认值糊住；"-1 哨兵"（无数据）在 num/positive 这层就挡掉；
//   - 下面的阈值全是**我们自己定的可改线**（不是平台定义），改判断口径只改常量，别改算数；
//   - 平台自带的 peak_season 标注只用来交叉验证本地按趋势算出来的旺季，冲突时两边都摆出来，不静默取一个。
//
// 依赖的平台事实（来自本仓库 2026-11 的真实调用验证，见 platforms/amazon/keyword.mjs 文件头）：
//   - keyword_trend 的 cpc_trend 是**二元组**扁平数组、单位**美元**（doc 说 cent 是错的）；
//   - 趋势数组里的 -1 表示那个月没数据；
//   - keyword_extends 只给推荐出价（字符串 "0.80"），没有点击/转化；
//   - product_sp_ad_structure 的数据窗口 US 站 90 天、其他站 30 天，且是**变体族**的活动，不只是这一个 ASIN。

import {num} from '../platforms/core/schema.mjs';
import {parseFlatTrend} from '../platforms/amazon/keyword.mjs';
import {guardedCall, BudgetExceeded} from '../platforms/core/budget.mjs';
import {
  CPC_WINDOW_MONTHS,
  CPC_FLAT_BAND_PCT,
  CPC_BAD_RISE_PCT,
  SEASON_PEAK_FACTOR,
  SEASON_MAX_PEAKS,
} from './keyword-deep-primitives.mjs';
import {
  SEASON_EXTREME_RATIO,
  LONGTAIL_MIN_VOLUME,
  LONGTAIL_MAX_VOLUME,
  LONGTAIL_TOP_N,
  LONGTAIL_MIN_COUNT,
} from './keyword-deep-primitives.mjs';
import {
  AD_MEDIUM_KEYWORDS,
  AD_HEAVY_KEYWORDS,
  AD_MEDIUM_CAMPAIGNS,
  AD_HEAVY_CAMPAIGNS,
  AD_WINDOW_NOTE,
  round,
} from './keyword-deep-primitives.mjs';
import {positive, median, mean, msg, toPoint, slopeOf} from './keyword-deep-primitives.mjs';
export * from './keyword-deep-primitives.mjs';

// =====================================================================================
// 纯函数 1：CPC 走势
// =====================================================================================

/**
 * CPC 月度走势。
 * @param {Array<{period:string,value:number}>} points 月度点，period = 'YYYYMM'（keyword_trend.cpc_trend 经 parseFlatTrend）
 * @param {{windowMonths?:number, flatBandPct?:number}} [opts]
 * @returns {{months:number, first:number|null, last:number|null, changePct:number|null, slope:number|null,
 *            direction:'up'|'down'|'flat'|'unknown', windowMonths:number, periods:{from:string,to:string}|null, note:string}}
 *
 * 判读顺序：先按 period 升序取**最近 windowMonths 个月**的**有效点**（-1 / 0 / 空 一律剔除），
 * 有效点不足 4 个 → direction='unknown'、changePct=null（3 个点算不出走势，硬算会得出假的"涨跌"）。
 * direction 只看首尾（changePct 与 ±flatBandPct 比）；slope 是旁证——首尾持平但中间冲高时，
 * changePct=0 而 slope>0，报告里要同时写出来，别只看一个数就说"稳定"。
 */
export function cpcTrend(points, {windowMonths = CPC_WINDOW_MONTHS, flatBandPct = CPC_FLAT_BAND_PCT} = {}) {
  const base = {
    months: 0,
    first: null,
    last: null,
    changePct: null,
    slope: null,
    direction: 'unknown',
    windowMonths,
    periods: null,
    note: '',
  };
  const win = Number.isFinite(windowMonths) && windowMonths > 0 ? Math.round(windowMonths) : CPC_WINDOW_MONTHS;

  // 同一个 period 只留最后一个值；period 不是 6 位年月、值不是正数的点直接丢
  const byPeriod = new Map();
  for (const raw of Array.isArray(points) ? points : []) {
    const {period, value} = toPoint(raw);
    const v = positive(value);
    if (!/^\d{6}$/.test(period) || v === null) continue;
    byPeriod.set(period, v);
  }
  const all = [...byPeriod.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([period, value]) => ({period, value}));
  if (!all.length) return {...base, note: '没有可用的 CPC 月点（全是 -1 / 空 / 0）：走势判不了'};

  const slice = all.slice(-win);
  const months = slice.length;
  const first = slice[0].value;
  const last = slice[months - 1].value;
  const periods = {from: slice[0].period, to: slice[months - 1].period};

  if (months < 4) {
    return {
      ...base,
      months,
      first: round(first, 3),
      last: round(last, 3),
      periods,
      note: `只有 ${months} 个月有效点（<4）：不给涨跌结论；首尾 ${round(first, 3)} → ${round(last, 3)} 仅供参考`,
    };
  }

  const changePct = round(((last - first) / first) * 100, 1);
  const slope = round(slopeOf(slice.map((p) => p.value)), 4);
  const direction = changePct >= flatBandPct ? 'up' : changePct <= -flatBandPct ? 'down' : 'flat';
  const dirCn = {up: '在涨', down: '在跌', flat: '基本持平'}[direction];
  return {
    months,
    first: round(first, 3),
    last: round(last, 3),
    changePct,
    slope,
    direction,
    windowMonths: win,
    periods,
    note: `近 ${months} 个月 CPC ${round(first, 3)} → ${round(last, 3)}（${changePct > 0 ? '+' : ''}${changePct}%），${dirCn}；斜率 ${slope}/月（首尾与斜率不同向时以首尾定方向，斜率只作旁证）`,
  };
}
// =====================================================================================
// 纯函数 2：季节峰值
// =====================================================================================

/**
 * 按月历月聚合搜索量，找旺季。
 * @param {Array<{period:string,value:number}>} points 月度搜索量点（keyword_trend.search_volume_trend）
 * @param {{peakFactor?:number, maxPeaks?:number}} [opts]
 * @returns {{peakMonths:number[], peakToAvgRatio:number, monthsWithData:number, overallAvg:number,
 *            monthlyAvg:Array<{month:number,avg:number,ratio:number}>, note:string}|null}
 *
 * 返回 null 的两种情况（都是"判不了"，不是"没有旺季"）：
 *   - 没有数据；
 *   - 有效月点不足 12 个，或覆盖不满 12 个日历月——不足一整年，按月均比会得出假的旺季。
 * 旺季定义：该月月均搜索量 ≥ 全年月均 × peakFactor（默认 1.2，我们的线），按倍数从高到低取前 maxPeaks 个。
 * 注意这是"历史月历月均"，不是"今年哪个月会爆"：它是季节性形状，不是预测。
 */
export function seasonality(points, {peakFactor = SEASON_PEAK_FACTOR, maxPeaks = SEASON_MAX_PEAKS} = {}) {
  const byMonth = new Map();
  for (const raw of Array.isArray(points) ? points : []) {
    const {period, value} = toPoint(raw);
    const v = positive(value);
    if (!/^\d{6}$/.test(period) || v === null) continue;
    const month = Number(period.slice(4, 6));
    if (!Number.isInteger(month) || month < 1 || month > 12) continue;
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month).push(v);
  }
  const allValues = [...byMonth.values()].flat();
  // 不足一整年就判不了季节：12 个有效点 + 12 个日历月都覆盖到
  if (allValues.length < 12 || byMonth.size < 12) return null;

  const overallAvg = mean(allValues);
  if (!overallAvg) return null;
  const monthlyAvg = [...byMonth.entries()]
    .map(([month, values]) => {
      const avg = mean(values);
      return {month, avg: Math.round(avg), ratio: round(avg / overallAvg, 2)};
    })
    .sort((a, b) => a.month - b.month);

  const factor = Number.isFinite(peakFactor) && peakFactor > 0 ? peakFactor : SEASON_PEAK_FACTOR;
  const top = Number.isFinite(maxPeaks) && maxPeaks > 0 ? Math.round(maxPeaks) : SEASON_MAX_PEAKS;
  const peaks = [...monthlyAvg]
    .filter((m) => m.avg >= overallAvg * factor)
    .sort((a, b) => b.avg - a.avg)
    .slice(0, top)
    .map((m) => m.month);
  const maxRatio = Math.max(...monthlyAvg.map((m) => m.ratio));
  const lowest = [...monthlyAvg].sort((a, b) => a.avg - b.avg)[0] ?? null;

  return {
    peakMonths: peaks,
    peakToAvgRatio: maxRatio,
    monthsWithData: allValues.length,
    overallAvg: Math.round(overallAvg),
    monthlyAvg,
    note: peaks.length
      ? `旺季 ${peaks.join('/')} 月：峰值月均 ${Math.round(Math.max(...monthlyAvg.map((m) => m.avg)))}，是全年月均的 ${maxRatio} 倍；最淡 ${lowest?.month} 月（${lowest?.ratio} 倍）`
      : `没有月份达到全年月均的 ${factor} 倍（最高 ${maxRatio} 倍）：全年平销，没有明显旺季`,
  };
}
// =====================================================================================
// 纯函数 3：长尾词机会
// =====================================================================================

/** 扩展词行 → {keyword, volume, cpc, category}；同时吃原始 snake_case 与映射后的 camelCase */
export function normalizeExtendRow(row) {
  return {
    keyword: row?.keyword ? String(row.keyword).trim() : null,
    volume: num(row?.monthly_search_volume ?? row?.monthlySearchVolume ?? row?.search_volume ?? row?.searchVolume),
    cpc: num(row?.recommended_cpc_bid ?? row?.recommendedCpcBid ?? row?.cpc),
    category: row?.keyword_category ?? row?.keywordCategory ?? null,
  };
}
/**
 * 长尾机会：扩展词里"搜索量中等、竞争低"的有几个、哪几个。
 * @param {Array} extendsRows keyword_extends 的行（原始行或 normalizeExtendRow 结果都行）
 * @param {{minVolume?:number, maxVolume?:number, maxCpc?:number|null, topN?:number}} [opts]
 * @returns {{count:number, top:Array<{keyword:string,volume:number,cpc:number}>, scanned:number, inBand:number,
 *            lowCpcBar:number|null, judgeable:boolean, volumeBand:{min:number,max:number}, note:string}}
 *
 * "竞争低"用推荐出价代理（扩展词只有这一个竞争侧信号，没有点击/转化）：
 *   - 给了 maxCpc → 用它当上限；
 *   - 没给 → 用**本页落在搜索量区间内那些词的 CPC 中位数**当上限，即"比一半同类词还便宜"。
 *     这样做是为了不写死一个跨类目都成立的美元数（$0.8 在厨房小件算贵、在家具算便宜）。
 * judgeable=false 的两种情况（判不了，不是"没有长尾"）：搜索量区间内一条都没有 / 区间内的词全没有推荐出价。
 * 没有月度搜索量、只有周搜索量的行不进区间（两种口径不能混着比），数量记在 note 里。
 */
export function longTail(
  extendsRows,
  {minVolume = LONGTAIL_MIN_VOLUME, maxVolume = LONGTAIL_MAX_VOLUME, maxCpc = null, topN = LONGTAIL_TOP_N} = {},
) {
  const min = Number.isFinite(minVolume) ? minVolume : LONGTAIL_MIN_VOLUME;
  const max = Number.isFinite(maxVolume) ? maxVolume : LONGTAIL_MAX_VOLUME;
  const band = {min, max};

  const rows = (Array.isArray(extendsRows) ? extendsRows : []).map(normalizeExtendRow).filter((r) => r.keyword);
  // 同一个词在扩展词里可能出现多次：只留第一次出现（排序稳定，便于复现）
  const seen = new Set();
  const uniq = [];
  for (const r of rows) {
    const key = r.keyword.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(r);
  }

  const inBand = uniq.filter((r) => r.volume !== null && r.volume >= min && r.volume <= max);
  const withCpc = inBand.filter((r) => r.cpc !== null && r.cpc > 0);
  const missingVolume = uniq.filter((r) => r.volume === null).length;
  const missingVolumeNote = missingVolume ? `；另有 ${missingVolume} 条没有月度搜索量（或只有周搜索量），不进区间` : '';

  if (!uniq.length) {
    return {
      count: 0,
      top: [],
      scanned: 0,
      inBand: 0,
      lowCpcBar: null,
      judgeable: false,
      volumeBand: band,
      note: '扩展词 0 条：长尾判不了',
    };
  }
  if (!inBand.length) {
    return {
      count: 0,
      top: [],
      scanned: uniq.length,
      inBand: 0,
      lowCpcBar: null,
      judgeable: false,
      volumeBand: band,
      note: `${uniq.length} 条扩展词里没有搜索量落在 ${min}–${max} 的：长尾判不了（可能是词太泛或太窄，不是"没有长尾"）${missingVolumeNote}`,
    };
  }
  const bar = Number.isFinite(maxCpc) && maxCpc > 0 ? maxCpc : median(withCpc.map((r) => r.cpc));
  if (bar === null) {
    return {
      count: 0,
      top: [],
      scanned: uniq.length,
      inBand: inBand.length,
      lowCpcBar: null,
      judgeable: false,
      volumeBand: band,
      note: `搜索量落在 ${min}–${max} 的 ${inBand.length} 条扩展词都没有推荐出价：竞争高低判不了`,
    };
  }

  const qualified = withCpc.filter((r) => r.cpc <= bar).sort((a, b) => a.cpc - b.cpc || b.volume - a.volume);
  const topLimit = Number.isFinite(topN) && topN > 0 ? Math.round(topN) : LONGTAIL_TOP_N;
  const top = qualified.slice(0, topLimit).map((r) => ({keyword: r.keyword, volume: r.volume, cpc: round(r.cpc, 2)}));
  const barBasis = Number.isFinite(maxCpc) && maxCpc > 0 ? '给定上限' : '本页中位数';
  return {
    count: qualified.length,
    top,
    scanned: uniq.length,
    inBand: inBand.length,
    lowCpcBar: round(bar, 2),
    judgeable: true,
    volumeBand: band,
    note: `${uniq.length} 条扩展词里，月度搜索量 ${min}–${max} 的 ${inBand.length} 条；其中推荐出价 ≤ $${round(bar, 2)}（${barBasis}）的 ${qualified.length} 个${missingVolumeNote}`,
  };
}
// =====================================================================================
// 纯函数 4：竞品广告结构
// =====================================================================================

/** 广告密度分档：词数定档、活动数提档（我们的线，见文件头……但这里就是判断线本身） */
export function densityTier(campaigns, keywords) {
  if (!keywords) return 'none';
  if (keywords > AD_HEAVY_KEYWORDS || campaigns >= AD_HEAVY_CAMPAIGNS) return 'heavy';
  if (keywords > AD_MEDIUM_KEYWORDS || campaigns >= AD_MEDIUM_CAMPAIGNS) return 'medium';
  return 'light';
}

/**
 * 竞品 SP 广告结构 → 在投几个活动 / 几个广告组 / 多少个（去重）关键词 + 密集度。
 * @param {Array|object|null} adStructure product_sp_ad_structure 原始回包（{data:[...]}）、行数组，
 *        或 summarizeAdStructure 的汇总结果（{campaigns:[...], ...}）
 * @param {{queried?:boolean}} [opts] queried=false 表示这次根本没查（没给 asin），要和"查了没记录"分开
 * @returns {{campaigns:number, adGroups:number, keywords:number, rows:number, density:'none'|'light'|'medium'|'heavy',
 *            dataAvailable:boolean, queried:boolean, coverage:string, relatedAsins:string[], note:string}}
 *
 * 三种"没有活动数"的情况必须分开（这是本文件最容易写错的地方）：
 *   - coverage='no-records'：接口明确回了**空行数组** → 窗口内没有广告记录，这是有效业务信息，density='none'；
 *   - coverage='no-data'：回包是 "No relevant data." 这类字符串 → **口径不明**：可能是真的没投，也可能是这个 ASIN
 *     没被广告数据覆盖（2026-12-01 实测：月销 11550、评论 29869 的老品也回这句，不敢当"对手不投"的结论）；
 *   - coverage='not-queried' / 'no-response'：这次没查 / 接口没返回 → 数据缺口，dataAvailable=false；
 *   - coverage='unparsed'：有行但认不出活动号 / 关键词（形状变了）→ 密集度判不了，不能当"没记录"。
 * keywords 去重后计数（同一个词挂在不同广告组里只算一个）；adGroups 也按 id 去重。
 */
export function adDensity(adStructure, {queried = adStructure !== null && adStructure !== undefined} = {}) {
  const empty = {
    campaigns: 0,
    adGroups: 0,
    keywords: 0,
    rows: 0,
    density: 'none',
    dataAvailable: false,
    queried,
    coverage: 'unknown',
    relatedAsins: [],
    note: '',
  };

  if (!queried) return {...empty, coverage: 'not-queried', note: '竞品广告结构没查（没给 asin）：不是"没投广告"的证据'};
  if (adStructure === null || adStructure === undefined) {
    return {
      ...empty,
      coverage: 'no-response',
      note: '竞品广告结构接口没返回（失败或空）：按"没查到"处理，不能当"没投广告"',
    };
  }

  const rows = Array.isArray(adStructure) ? adStructure : Array.isArray(adStructure?.data) ? adStructure.data : null;
  if (rows) {
    if (!rows.length) {
      return {
        ...empty,
        dataAvailable: true,
        coverage: 'no-records',
        note: `接口回了空数组：这个 ASIN 及其变体族在窗口内没有广告记录（有效信息，不是接口失败）；${AD_WINDOW_NOTE}`,
      };
    }
    const campaigns = new Set();
    const adGroups = new Set();
    const keywords = new Set();
    const asins = new Set();
    for (const r of rows) {
      if (!r || typeof r !== 'object') continue;
      if (r.campaign_id) campaigns.add(String(r.campaign_id));
      if (r.ad_group_id) adGroups.add(String(r.ad_group_id));
      if (r.keyword) keywords.add(String(r.keyword).toLowerCase());
      if (r.asin) asins.add(String(r.asin));
    }
    const keywordCount = keywords.size;
    const density = densityTier(campaigns.size, keywordCount);
    if (!campaigns.size && !keywordCount) {
      return {
        ...empty,
        rows: rows.length,
        dataAvailable: true,
        coverage: 'unparsed',
        relatedAsins: [...asins],
        note: `有 ${rows.length} 行广告结构但没有活动号/关键词字段（形状变了？）：密集度判不了`,
      };
    }
    return {
      campaigns: campaigns.size,
      adGroups: adGroups.size,
      keywords: keywordCount,
      rows: rows.length,
      density,
      dataAvailable: true,
      queried,
      coverage: 'rows',
      relatedAsins: [...asins],
      note: `${campaigns.size} 个活动 / ${adGroups.size} 个广告组 / ${keywordCount} 个去重关键词，密集度 ${density}（档位是我们定的：≤${AD_MEDIUM_KEYWORDS} 词为 light、≤${AD_HEAVY_KEYWORDS} 词为 medium、更多或 ≥${AD_HEAVY_CAMPAIGNS} 个活动为 heavy）；${AD_WINDOW_NOTE}${asins.size > 1 ? `；这 ${asins.size} 个 ASIN 同属一个变体族，计数不只属于一个子体` : ''}`,
    };
  }

  // summarizeAdStructure 的汇总形状：campaigns 是数组，另带 adGroupCount / keywordCount
  if (Array.isArray(adStructure.campaigns)) {
    const campaigns = adStructure.campaigns.length;
    const adGroups = Number.isFinite(adStructure.adGroupCount)
      ? adStructure.adGroupCount
      : adStructure.campaigns.reduce((s, c) => s + (Number(c?.adGroupCount) || 0), 0);
    const keywords = Number.isFinite(adStructure.keywordCount) ? adStructure.keywordCount : 0;
    const density = densityTier(campaigns, keywords);
    return {
      campaigns,
      adGroups,
      keywords,
      rows: 0,
      density,
      dataAvailable: true,
      queried,
      coverage: 'summary',
      relatedAsins: Array.isArray(adStructure.relatedAsins) ? adStructure.relatedAsins : [],
      note: `${campaigns} 个活动 / ${adGroups} 个广告组 / ${keywords} 个词（汇总形状），密集度 ${density}；${AD_WINDOW_NOTE}`,
    };
  }

  // 字符串（实测可能是 "No relevant data."）或其他形状：查过了，但没拿到可用行——口径不明，不许当"没投"
  const reason = typeof adStructure === 'string' ? adStructure.slice(0, 60) : '回包形状认不出';
  return {
    ...empty,
    dataAvailable: true,
    coverage: 'no-data',
    note: `广告结构回包里没有可用行（原文：${reason}）：可能是该 ASIN 在窗口内没投 SP，也可能是这个 ASIN 没被广告数据覆盖——两种都可能，不能拿它当"对手不投广告"的结论；${AD_WINDOW_NOTE}`,
  };
}
// =====================================================================================
// 合并判断
// =====================================================================================

/**
 * 四个数 → 一个词级结论。
 * @param {{cpcTrend?:object|null, seasonality?:object|null, longTail?:object|null, adDensity?:object|null}} parts
 * @returns {{level:'good'|'watch'|'bad'|'unknown', reasons:string[]}}
 *
 * 规则写死如下（都是我们的线，阈值见文件头常量）：
 *   坏档 bad（任一成立）：
 *     b1. CPC 涨 ≥20% 且"便宜长尾" < 3 个 → 贵词在涨、还没有便宜词可切；
 *     b2. CPC 涨 ≥20% 且广告密度 heavy → 抢词成本只会更高；
 *   判不了 unknown：CPC 走势、季节、长尾、广告（有记录）四项**全部**没拿到可用数据；
 *   观察档 watch（任一成立）：
 *     w1. CPC 在涨（10%–20%）；
 *     w2. CPC 走势判不了（有效点 <4）；
 *     w3. 便宜长尾 <3 个（b1 已覆盖"涨价+少"的组合，这里只抓其它组合）；
 *     w4. 长尾判不了；
 *     w5. 广告密度 heavy；
 *     w6. 广告结构没查 / 没查到 / 回包是 "No relevant data." 这类空结果（口径不明，不能当"没投广告"）；
 *     w7. 季节判不了，或峰值 ≥ 月均 2 倍（极端季节品，进场必须卡月份）；
 *   其余 good（CPC 平或跌 + 长尾 ≥3 + 广告不 heavy + 季节不极端）。
 * 理由数组先放四个数的事实，再放命中的规则，报告可以直接抄。
 */
export function keywordVerdict({
  cpcTrend: cpcT = null,
  seasonality: season = null,
  longTail: tail = null,
  adDensity: ads = null,
} = {}) {
  const reasons = [];

  // ---- 事实层：四个数各自长什么样（不管结论都要摆出来） ----
  if (cpcT && cpcT.direction !== 'unknown') {
    reasons.push(
      `CPC 走势：近 ${cpcT.months} 个月 ${cpcT.first} → ${cpcT.last}（${cpcT.changePct > 0 ? '+' : ''}${cpcT.changePct}%），${{up: '在涨', down: '在跌', flat: '基本持平'}[cpcT.direction]}`,
    );
  } else {
    reasons.push(`CPC 走势：判不了（${cpcT?.months ?? 0} 个有效月点，不足 4 个月）`);
  }
  if (season) {
    reasons.push(
      season.peakMonths.length
        ? `季节：旺季 ${season.peakMonths.join('/')} 月，峰值是全年月均的 ${season.peakToAvgRatio} 倍`
        : `季节：全年平销，没有明显旺季（最高 ${season.peakToAvgRatio} 倍）`,
    );
  } else {
    reasons.push('季节：判不了（趋势点不足一整年）');
  }
  const tailJudge = tail?.judgeable === true;
  const tailCount = tailJudge ? tail.count : null;
  if (tailJudge) {
    reasons.push(
      `长尾：搜索量 ${tail.volumeBand.min}–${tail.volumeBand.max} 且出价 ≤ $${tail.lowCpcBar} 的词 ${tailCount} 个${tail.top.length ? `（最便宜：${tail.top.map((t) => `${t.keyword} $${t.cpc}`).join('、')}）` : ''}`,
    );
  } else {
    reasons.push(`长尾：判不了（${tail?.note ?? '没有扩展词数据'}）`);
  }
  const adsKnown = ads?.dataAvailable === true;
  // coverage='unparsed'（有行但认不出活动号/关键词）算"判不了"，不算"没记录"，更不算"没投"
  const adsUsable = adsKnown && ads.coverage !== 'unparsed';
  const adLevel = adsUsable ? ads.density : null;
  if (adsKnown && !adsUsable) {
    reasons.push('竞品广告：回包有行但没有活动号/关键词字段（形状变了），密集度判不了');
  } else if (adsKnown) {
    const noneText =
      ads.coverage === 'no-data' ? '回包没有可用行（口径不明：可能没投、也可能没覆盖）' : '窗口内没有 SP 广告记录';
    reasons.push(
      `竞品广告：${adLevel === 'none' ? noneText : `${ads.campaigns} 个活动 / ${ads.adGroups} 个广告组 / ${ads.keywords} 个词，密集度 ${adLevel}`}`,
    );
  } else {
    reasons.push('竞品广告：没查或没查到（不能当"没投广告"）');
  }

  // ---- 坏档：先判，命中就不再降级 ----
  const rise = cpcT?.changePct ?? null;
  if (rise !== null && rise >= CPC_BAD_RISE_PCT && tailJudge && tailCount < LONGTAIL_MIN_COUNT) {
    return {
      level: 'bad',
      reasons: [
        ...reasons,
        `判坏：CPC 涨 ${rise}%（>${CPC_BAD_RISE_PCT}%）且便宜长尾只有 ${tailCount} 个（<${LONGTAIL_MIN_COUNT}）——贵词在涨，又没有便宜词可切`,
      ],
    };
  }
  if (rise !== null && rise >= CPC_BAD_RISE_PCT && adLevel === 'heavy') {
    return {
      level: 'bad',
      reasons: [
        ...reasons,
        `判坏：CPC 涨 ${rise}%（>${CPC_BAD_RISE_PCT}%）且竞品广告密集（${ads.keywords} 个词 / ${ads.campaigns} 个活动）——抢词只会更贵`,
      ],
    };
  }

  // ---- 四项全缺：不硬下结论 ----
  if ((cpcT?.direction ?? 'unknown') === 'unknown' && !season && !tailJudge && adLevel === null) {
    return {level: 'unknown', reasons: [...reasons, '四项里没有一项拿到可用数据：不判，缺数据别当没风险']};
  }

  // ---- 观察档 ----
  const watch = [];
  if (cpcT?.direction === 'up')
    watch.push(
      `CPC 在涨（+${rise}%）：每单广告费要按涨后的 CPC 重算，别用当前的数；涨到 ${CPC_BAD_RISE_PCT}% 以上且便宜长尾不足 ${LONGTAIL_MIN_COUNT} 个就是坏档`,
    );
  if (cpcT?.direction === 'unknown') watch.push('CPC 走势判不了（有效点 <4）：广告费只能按当前值算，涨价风险未知');
  if (tailJudge && tailCount < LONGTAIL_MIN_COUNT)
    watch.push(`便宜长尾只有 ${tailCount} 个（<${LONGTAIL_MIN_COUNT}）：主词打不动时没有第二条路`);
  if (!tailJudge) watch.push('长尾判不了：有没有便宜词可切还不知道');
  if (adLevel === 'heavy')
    watch.push(`竞品广告密度 heavy（${ads.keywords} 个词 / ${ads.campaigns} 个活动）：新人抢词成本高`);
  if (adLevel === null) watch.push('竞品广告结构没查到或判不了：对手投多少不知道');
  if (adLevel === 'none' && ads.coverage === 'no-data')
    watch.push(
      '广告结构回包是 "No relevant data." 这类空结果：口径不明（可能没投，也可能没覆盖），别当"对手不投"的证据',
    );
  if (!season) watch.push('季节判不了：旺季时点不能靠猜');
  else if (season.peakToAvgRatio >= SEASON_EXTREME_RATIO)
    watch.push(
      `峰值是月均的 ${season.peakToAvgRatio} 倍：极端季节品，只能卡 ${season.peakMonths.join('/')} 月进场，当不了全年款`,
    );

  if (watch.length) return {level: 'watch', reasons: [...reasons, ...watch]};
  return {
    level: 'good',
    reasons: [...reasons, `判定：CPC 没在涨、长尾 ${tailCount} 个够切、广告不密集、季节不极端——四个数都不拦`],
  };
}
// =====================================================================================
// 合并：原始回包 → 一份判断（离线夹具直接能喂）
// =====================================================================================

/** 从平台标注里抠月份（"1月" / "11月, 12月, 1月" / "均衡"） */
export function monthsFromLabel(label) {
  if (label === null || label === undefined) return null;
  const hits = String(label).match(/\d{1,2}/g);
  if (!hits) return [];
  return [...new Set(hits.map(Number).filter((m) => m >= 1 && m <= 12))];
}

/**
 * 四个接口的原始回包 → 一份关键词侧深读。
 * @param {{detail?:any, trend?:any, extends?:any, adStructure?:any, attempts?:object, errors?:object}} raws
 *        detail = keyword_detail 回包；trend = keyword_trend（type=2）；extends = keyword_extends；adStructure = product_sp_ad_structure
 *        attempts：哪些接口**试过**（没试过 ≠ 试过没数据），默认按"给了回包就算试过"推断
 *        errors：{detail, trend, extends, ads} 的失败原因（keywordDeep 填）
 * @param {{site?:string, asin?:string|null, keyword?:string|null}} [meta]
 * @returns {object} {ok, keyword, site, asin, reference, cpcTrend, seasonality, longTail, adDensity, verdict, missing, notes}
 *
 * 每一节都独立 try/catch：某一块回包形状变了，只在 notes 里写一条，其余三块照算。
 * 旺季以**本地按趋势月均算出来的**为准；平台自报的 keyword_detail.peak_season 只做交叉验证，冲突时两边都写进 notes。
 */
export function analyzeKeywordDeep(
  {detail = null, trend = null, extends: extendsRaw = null, adStructure = null, attempts = null, errors = null} = {},
  {site = 'US', asin = null, keyword = null} = {},
) {
  const notes = [];
  const missing = [];
  const tried = attempts ?? {
    detail: detail !== null && detail !== undefined,
    trend: trend !== null && trend !== undefined,
    extends: extendsRaw !== null && extendsRaw !== undefined,
    ads: adStructure !== null && adStructure !== undefined,
  };
  if (errors?.detail) notes.push(`keyword_detail 调用失败：${msg(errors.detail)}`);
  if (errors?.trend) notes.push(`keyword_trend 调用失败：${msg(errors.trend)}`);
  if (errors?.extends) notes.push(`keyword_extends 调用失败：${msg(errors.extends)}`);
  if (errors?.ads) notes.push(`product_sp_ad_structure 调用失败：${msg(errors.ads)}`);

  // 1) keyword_detail：当前 CPC / 搜索量 / 平台自报旺季
  const d = (() => {
    try {
      const body = detail?.data ?? detail;
      if (!body || typeof body !== 'object' || !body.keyword) throw new Error('回包里没有 data.keyword');
      return body;
    } catch (err) {
      if (detail !== null && detail !== undefined) notes.push(`keyword_detail 回包用不了：${msg(err)}`);
      return null;
    }
  })();
  // missing 记的是"这次没拿到可用数据"的项，跟有没有试过无关（试过失败、没试都算缺）
  if (!d) missing.push('keyword_detail');
  const kw = d?.keyword ? String(d.keyword) : keyword ? String(keyword) : null;
  const reference = {
    cpc: d ? positive(d.cpc) : null,
    monthlySearchVolume: d ? num(d.monthly_search_volume) : null,
    peakSeasonLabel: d?.peak_season ?? null,
  };

  // 2) keyword_trend：CPC 月度点 + 搜索量月度点（-1 哨兵由 parseFlatTrend/metric 挡掉）
  const t = (() => {
    try {
      const body = trend?.data ?? trend;
      if (!body || typeof body !== 'object') throw new Error('回包不是对象');
      return body;
    } catch (err) {
      if (trend !== null && trend !== undefined) notes.push(`keyword_trend 回包用不了：${msg(err)}`);
      return null;
    }
  })();
  let cpcPoints = [];
  let volumePoints = [];
  if (t) {
    try {
      cpcPoints = parseFlatTrend(t.cpc_trend) ?? [];
    } catch (err) {
      notes.push(`CPC 趋势数组解析失败：${msg(err)}`);
    }
    try {
      volumePoints = parseFlatTrend(t.search_volume_trend) ?? [];
    } catch (err) {
      notes.push(`搜索量趋势数组解析失败：${msg(err)}`);
    }
    if (!cpcPoints.length) notes.push('CPC 趋势是空的：走势判不了');
    if (!volumePoints.length) notes.push('搜索量趋势是空的：季节判不了');
  }
  if (!t) missing.push('keyword_trend');

  const cpc = cpcTrend(cpcPoints);
  const season = seasonality(volumePoints);

  // 3) 平台自报旺季 vs 本地按月均算出来的旺季：两边都摆出来，不静默取一个
  const labelMonths = monthsFromLabel(reference.peakSeasonLabel);
  if (labelMonths && labelMonths.length) {
    if (!season) {
      notes.push(
        `平台标注旺季 ${labelMonths.join('/')} 月；本地趋势点不足一整年，没法交叉验证，旺季时点以平台标注为参考、不作结论`,
      );
    } else if (season.peakMonths.length) {
      const same =
        season.peakMonths.length === labelMonths.length && season.peakMonths.every((m) => labelMonths.includes(m));
      notes.push(
        same
          ? `平台标注旺季 ${labelMonths.join('/')} 月，与本地按月均算出来的一致`
          : `平台标注旺季 ${labelMonths.join('/')} 月，本地按月均算出来是 ${season.peakMonths.join('/')} 月：两个口径不一致，进场时点按两边的交集再人工确认`,
      );
    } else {
      notes.push(
        `平台标注旺季 ${labelMonths.join('/')} 月，但本地算出来全年没有明显峰：可能是平台按别的指标（点击/转化）标的，别只当月均读`,
      );
    }
  }

  // 4) keyword_extends：长尾（剔除主词本身——主词不是"长尾机会"）
  let tail;
  const ext = (() => {
    try {
      const body = extendsRaw?.data ?? extendsRaw;
      return Array.isArray(body) ? body : null;
    } catch {
      return null;
    }
  })();
  if (!ext) {
    missing.push('keyword_extends');
    if (tried.extends && extendsRaw !== null && extendsRaw !== undefined)
      notes.push('keyword_extends 回包不是数组：长尾判不了');
    tail = longTail([]);
  } else {
    const seed = String(kw ?? '')
      .trim()
      .toLowerCase();
    const rows = ext.filter((r) => r?.keyword && String(r.keyword).trim().toLowerCase() !== seed);
    const dropped = ext.length - rows.length;
    if (dropped > 0) notes.push(`扩展词里剔除主词本身 ${dropped} 条：主词不是长尾机会`);
    tail = longTail(rows);
    if (!rows.length) notes.push('扩展词里除主词外没有别的词：长尾判不了');
  }

  // 5) 竞品广告结构：没给 asin / 没查到要和"查了没投"分开
  const ads = adDensity(adStructure, {queried: Boolean(tried.ads)});
  if (!ads.dataAvailable) missing.push('product_sp_ad_structure');
  if (!tried.ads) notes.push('这次没查竞品广告结构（没给 asin）：广告密集度未知');

  const verdict = keywordVerdict({cpcTrend: cpc, seasonality: season, longTail: tail, adDensity: ads});

  const ok = cpc.direction !== 'unknown' || Boolean(season) || tail.judgeable || ads.dataAvailable;
  return {
    ok,
    keyword: kw,
    site,
    asin: asin ? String(asin) : null,
    reference,
    cpcTrend: cpc,
    seasonality: season,
    longTail: tail,
    adDensity: ads,
    verdict,
    missing,
    notes,
  };
}
// =====================================================================================
// 取数（唯一联网的地方）
// =====================================================================================

/**
 * 取齐四个数并出一份判断。
 * @param {{keyword:string, asin?:string|null, site?:string}} p
 * @returns {Promise<object>} analyzeKeywordDeep 的结果 + {asin, site, calls:[{tool,ok}], runErrors}
 *
 * 调用方**必须先 startRun**（platforms/core/budget.mjs）：本模块不重置 run 状态，只负责按上限花额度。
 * 四个接口逐个调、逐个兜错：一个失败只写 note，其余照算。
 * 额度用尽（QuotaExceeded）与达到调用上限（BudgetExceeded）是账号级停机，原样抛出去，不许吞成 note。
 * 调用次数：3 次（不给 asin）/ 4 次（给 asin）。
 */
export async function keywordDeep({keyword, asin = null, site = 'US'} = {}) {
  const kw = String(keyword ?? '').trim();
  if (!kw) throw new Error('keywordDeep 需要 keyword（主词）：没有词就取不了 CPC 走势/长尾/广告结构');
  const asinArg = asin ? String(asin) : null;
  const errors = {};
  const calls = [];

  const run = async (tool, args) => {
    try {
      const res = await guardedCall(tool, args);
      calls.push({tool, ok: true});
      return res;
    } catch (err) {
      // 账号级停机：整轮都得停，不能记一笔 note 继续跑
      if (err instanceof BudgetExceeded || err?.name === 'QuotaExceeded' || err?.quota === true) throw err;
      errors[tool] = err;
      calls.push({tool, ok: false});
      return null;
    }
  };

  const detail = await run('keyword_detail', {keyword: kw, keyword_support_site: site});
  const trend = await run('keyword_trend', {keyword: kw, keyword_support_site: site, type: 2});
  const extendsRaw = await run('keyword_extends', {keyword: kw, keyword_support_site: site, page: 1});
  const adStructure = asinArg ? await run('product_sp_ad_structure', {asin: asinArg, site, page: 1}) : null;

  const analysis = analyzeKeywordDeep(
    {
      detail,
      trend,
      extends: extendsRaw,
      adStructure,
      attempts: {detail: true, trend: true, extends: true, ads: Boolean(asinArg)},
      errors: {
        detail: errors.keyword_detail,
        trend: errors.keyword_trend,
        extends: errors.keyword_extends,
        ads: errors.product_sp_ad_structure,
      },
    },
    {site, asin: asinArg, keyword: kw},
  );

  return {
    ...analysis,
    asin: asinArg,
    site,
    // 报告要能写清"调了几次、哪次失败"
    calls,
    callCount: calls.length,
    runErrors: Object.fromEntries(Object.entries(errors).map(([tool, err]) => [tool, msg(err)])),
  };
}
