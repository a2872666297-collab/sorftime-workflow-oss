// 从 flow.mjs 拆出的子模块（F-008 文件规模治理）：market-rules.mjs
import {parsePeakMonths, peakFeasibility} from '../../../knowledge/planning-lead-times.mjs';
import {EARLY_GUARDRAILS, excludeCategory, isBalancedPeakText, isMissing, NARROW, round} from '../rules.mjs';
import {productVetoReasons} from '../product-rules.mjs';

/** 孤立模糊单词类目名（盲扫脱离上级类目根本不知道卖什么，如 Stands/Strands/Tips/Liners；2026-12-03 补纯性别名 Women/Men/Girls/Boys——运动户外前 20 里一半是它，全是服装大类） */
export const VAGUE_SOLO_CAT =
  /^(stands?|strands?|tips?|holders?|rings?|pads?|clips?|covers?|cases?|liners?|parts?|attachments?|mounts?|caps?|plugs?|bands?|straps?|women|men|girls?|boys?|unisex|youth|adults?)$/i;

/** 判品里的"物理硬线"原因：单件超重 / 履约费占售价超线。整批判据全栽在这两条上 = 类目形态偏大，补抽也没用 */
export const PHYSICAL_FAIL_RE = /单件\s+[\d.]+kg\s+不在|履约费占售价/;

/** "月销没采到"这条待核原因（2026-12-08）：榜单月销是哨兵时 viabilityOf 记的就是这几个字，详情补查按它认行 */
export const MONTHLY_PENDING_RE = /月销没采到/;

/**
 * 标题级大件/重货/超大套装信号（2026-12-03）：
 * 用于 product_detail 取样前排序降权（不删除品，只在挑前 N 个查详情时把明显大箱子/带轮子/多磅/大套组排到后面），
 * 避免有限的 detail 额度全打在 3kg 大箱子上导致整类目因超重或重量没采到暴毙。
 */
export function looksHeavyOrBulkyTitle(title) {
  const text = String(title ?? '');
  const soft = SOFT_GOODS_RE.test(text);
  // 标题里直接写了重量（2 lbs / 3 kg 以上）：软垫也躲不过
  const weightMention = text.match(/\b(\d+(?:\.\d+)?)\s*(lbs?|pounds?|kg)\b/i);
  if (weightMention && Number(weightMention[1]) >= (weightMention[2].toLowerCase() === 'kg' ? 2 : 4)) return true;
  // 结构性大件线索：带轮 / 多层 / 推拉 / 水槽下架 / 立式壁挂 / 大号超大批量。软垫类（硅胶水槽下垫、可洗尿垫）不算
  if (!soft && STRUCT_BULKY_RE.test(text)) return true;
  // 尺寸线索（2026-12-03 实证：公告板 48"×36" / 水槽下 3 层架全是 1.2–5.3kg）：最长边 ≥ 48 英寸算大件；
  // 24–48 英寸只有硬质件算——布艺软垫 36"×36" 实测 0.95kg
  const longest = maxTitleDimensionInches(text);
  if (longest >= 48) return true;
  if (longest >= 24) return !soft;
  return false;
}

export const STRUCT_BULKY_RE =
  /\b(wheels?|wheel(?:ed)?|rolling|casters?|heavy[- ]?duty|cast\s+iron|solid\s+wood|steel\s+frame|towers?|tiers?|pull[- ]?out|under\s+(?:sink|cabinet|counter|bed)|stackable|stacking|commercial|industrial|standing|wall[- ]?mounted|tall|large|oversize[d]?|jumbo|giant|xxl|xxxl|extra\s+large|xl|(\d{2,}|[6-9])\s*[-]?\s*(?:pack|pcs|pieces|tier|tiers|drawer|drawers|shelf|shelves)|\d+(?:\.\d+)?\s*(?:feet|ft|quarts?|qt|gallons?|gal)\b|\d+(?:\.\d+)?\s*(?:inch(?:es)?|in\.?|["”“])\s*tall)\b/i;

/** 布艺/软垫类词：尺寸写着 36"×36" 也多半折得起来、压不到 1kg（实测尿垫 3 条） */
export const SOFT_GOODS_RE =
  /\b(pads?|mats?|liners?|blankets?|towels?|sheets?|fabric|cloth|quilted|fleece|plush|washable)\b/i;

/** 标题里的"长 x 宽"尺寸，换算成英寸取最长边；没写尺寸返回 0。只认成对的数字（48' x 36' / 17.5“x13.5“ / 4×15ft / 60x90cm） */
export function maxTitleDimensionInches(title) {
  let max = 0;
  const toInches = (n, unit) =>
    unit === 'mm' ? n / 25.4 : unit === 'cm' ? n / 2.54 : /^(?:ft|feet|foot)$/.test(unit) ? n * 12 : n;
  for (const m of String(title ?? '').matchAll(DIM_PAIR_RE)) {
    const a = Number(m[1]);
    const b = Number(m[3]);
    if (!(Number.isFinite(a) && Number.isFinite(b))) continue;
    const unitA = String(m[2] ?? '').toLowerCase();
    const unitB = String(m[4] ?? '').toLowerCase();
    // 单位只写在一边时（4×15ft / 60x90cm）两边按同一个单位算
    max = Math.max(max, toInches(a, unitA || unitB), toInches(b, unitB || unitA));
  }
  return max;
}
export const DIM_PAIR_RE =
  /(\d{1,3}(?:\.\d+)?)\s*(cm|mm|["”“’'″′])?\s*[x×*]\s*(\d{1,3}(?:\.\d+)?)\s*(mm|cm|ft|feet|foot|in\.?|inch(?:es)?|["”“’'″′'])?/gi;

/** 标题里的轻小线索（只影响查详情的先后）：迷你/小巧/可折叠/轻薄/便携，或本身就是垫/衬/托盘/钩/夹这类薄小件，或桌面/抽屉尺度 */
export function looksLightSmallTitle(title) {
  const text = String(title ?? '');
  return /\b(mini|small|compact|portable|foldable|folding|folded|lightweight|light-weight|thin|slim|handheld|desk|desktop|drawer|makeup|vanity|pads?|mats?|liners?|trays?|coasters?|hooks?|clips?|dividers?)\b/i.test(
    text,
  );
}

/**
 * 合并类目大盘与发现层种子字段（2026-12-03 修丢字段 bug）：
 * category_report 不返回 chinaSellerShare / newProduct3mShare / avgReviewCount，
 * 以前直接拿 getMarket() 的 null 盖掉了 search_categories_broadly / category_search 已返回的真值，
 * 导致报告显示“没取到”且中国卖家/红海硬线静默失效。只补 null/undefined，绝不覆盖 full 已有真值。
 */
export function mergeMarketSeed(full, seed) {
  if (!full) return full;
  if (!seed || typeof seed !== 'object') return full;
  const fill = (dst = {}, src = {}) => {
    const out = {...dst};
    for (const [k, v] of Object.entries(src ?? {})) {
      if ((out[k] === null || out[k] === undefined) && v !== null && v !== undefined) out[k] = v;
    }
    return out;
  };
  const platformPeakSeason =
    full.platformPeakSeason ??
    seed.platformPeakSeason ??
    full.peakSeason ??
    seed.peakSeason ??
    seed.raw?.peak_season ??
    null;
  return {
    ...full,
    name: full.name ?? seed.name ?? null,
    direction: full.direction ?? seed.direction ?? null,
    platformPeakSeason,
    demand: fill(full.demand, seed.demand),
    competition: fill(full.competition, seed.competition),
    quality: fill(full.quality, seed.quality),
  };
}

/**
 * 跨方向/跨行业交错选市场（2026-12-03）：
 * 同一个方向词（如收纳）常一次性带出 5 个相近细分类目，全按蓝海分排会导致一整批全挤在同一个大类里。
 * 按 direction 分桶后轮询取样（每桶保持原排序），确保首批进入先验市场的类目天然分散在不同行业。
 */
export function interleaveMarketsByDirection(list = []) {
  if (!Array.isArray(list) || list.length <= 2) return list ?? [];
  const buckets = new Map();
  for (const item of list) {
    const key = String(item?.rec?.direction ?? item?.direction ?? '_default').toLowerCase();
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(item);
  }
  if (buckets.size <= 1) return list;
  const lists = [...buckets.values()];
  const out = [];
  for (let turn = 0; ; turn += 1) {
    let added = false;
    for (const arr of lists) {
      if (turn < arr.length) {
        out.push(arr[turn]);
        added = true;
      }
    }
    if (!added) break;
  }
  return out;
}

/**
 * 按行业交错排布（2026-12-03 升级：先按优先级分层，层内再按行业交错）。
 * 排序层已把"轻小日用品形态"类目排在前面，如果直接把整份名单按行业轮询，
 * 没有形态类目的行业（运动户外只剩 Cricket 这种）会靠轮询在第一圈就挤回前排——所以先分层，层内才交错。
 * list 的每一行带 tier（0 = 日用品形态，数字越大越靠后），没有 tier 的当 0。
 */
export function interleaveByTierThenDirection(list = []) {
  if (!Array.isArray(list) || list.length <= 2) return list ?? [];
  const tiers = new Map();
  for (const item of list) {
    const key = Number(item?.tier ?? 0) || 0;
    if (!tiers.has(key)) tiers.set(key, []);
    tiers.get(key).push(item);
  }
  return [...tiers.keys()].sort((a, b) => a - b).flatMap((t) => interleaveMarketsByDirection(tiers.get(t)));
}

/**
 * 行业轮询优先的排布（2026-12-03 第三轮复盘）：卖家要的是"有得挑"，上一版"垫类优先"把出货类目全压到了宠物
 * （薄小形态几乎只剩宠物有）。现在每个行业内部先按 tier / weight 排好，再按行业轮询：
 * 宠物#1 → 办公#1 → 手工#1 → 厨卫#1 → 宠物#2 …… 第一圈把每个行业最像轻小件的类目各摆一个出来。
 * list 每行带 tier（越小越靠前）与 weight（同 tier 内越大越靠前）。
 */
export function interleaveByDirectionThenTier(list = []) {
  if (!Array.isArray(list) || list.length <= 2) return list ?? [];
  const dirOf = (x) => String(x?.rec?.direction ?? x?.direction ?? '_default').toLowerCase();
  const weightOf = (x) => Number(x?.weight ?? 0) || 0;
  const byTier = (a, b) => (Number(a?.tier ?? 0) || 0) - (Number(b?.tier ?? 0) || 0) || weightOf(b) - weightOf(a);
  // 行业先后按"本行业最强候选的权重"排，不按谁的第一个类目层级更低排——否则又是哪个行业垫类多哪个行业先
  const order = [];
  const buckets = new Map();
  for (const item of list) {
    const key = dirOf(item);
    if (!buckets.has(key)) {
      buckets.set(key, []);
      order.push(key);
    }
    buckets.get(key).push(item);
  }
  if (buckets.size <= 1) return [...list].sort(byTier);
  const lists = order
    .map((key, index) => ({key, index, best: Math.max(...buckets.get(key).map(weightOf))}))
    .sort((a, b) => b.best - a.best || a.index - b.index)
    .map(({key}) => [...buckets.get(key)].sort(byTier));
  const out = [];
  for (let turn = 0; ; turn += 1) {
    let added = false;
    for (const arr of lists) {
      if (turn < arr.length) {
        out.push(arr[turn]);
        added = true;
      }
    }
    if (!added) break;
  }
  return out;
}

/** 盲扫默认的出货类目目标（2026-12-04 从 3 放到 10）：用户要一轮出 8–10 个；以前一出够 3 个就收手，250 次调用只用了 65 次。--categories=N 可改 */
export const DEFAULT_TARGET_MARKETS = 10;

/**
 * 行业出货上限（2026-12-03）：目标是 N 个类目、跨 K 个行业时，一个行业最多先出 ceil(N/K) 个——
 * 超过的行业剩余类目排到最后，先把别的行业轮一遍。只影响补批时的先后，不删类目。
 */
export function perIndustryCap(targetMarkets, minIndustries) {
  if (!(Number(targetMarkets) > 0)) return Infinity;
  return Math.max(1, Math.ceil(Number(targetMarkets) / Math.max(1, Number(minIndustries) || 1)));
}

/** 按行业出货进度给剩余类目排序：没出过货的行业在前，出过但没到上限的居中，已到上限的排最后；同档保持原顺序 */
export function sortByIndustryProgress(rest = [], allMarkets = [], {targetMarkets = null, minIndustries = 1} = {}) {
  const cap = perIndustryCap(targetMarkets, minIndustries);
  const yielded = new Map();
  for (const m of allMarkets) {
    if (!(m.picks ?? []).some((p) => p?.verdict === '可做' || p?.verdict === '擦线')) continue;
    const key = String(m.rec?.direction ?? '').toLowerCase();
    yielded.set(key, (yielded.get(key) ?? 0) + 1);
  }
  const rankOf = (x) => {
    const n = yielded.get(String(x?.rec?.direction ?? '').toLowerCase()) ?? 0;
    return n >= cap ? 2 : n > 0 ? 1 : 0;
  };
  return [...rest].sort((a, b) => rankOf(a) - rankOf(b));
}

/**
 * 发现层 0 积分 8 道硬门禁（2026-12-03）：
 * 仅对发现层接口（category_search_from_top_node / search_categories_broadly / category_search_from_product_name）
 * 已经免费带回的非空字段做前置拦截，缺字段不误杀，避免给明显禁区/红海/垄断/过季类目白花 getMarket 积分。
 */
export function discoveryPreFilter(
  c,
  {
    marketNarrow = NARROW.market,
    productNarrow = null,
    excludeWords = [],
    allowRegulated = false,
    strictChinaSeller = false,
    today = new Date(),
  } = {},
) {
  const reasons = [];
  const name = String(c?.name ?? '').trim();
  // 1. 孤立泛名 + 共识禁区黑名单
  if (!allowRegulated && VAGUE_SOLO_CAT.test(name)) {
    reasons.push('孤立泛名类目（脱离大类无明确品类形态）');
  }
  const ex = excludeCategory(c, excludeWords, {allowRegulated});
  if (ex.reasons.length) reasons.push(...ex.reasons);

  const comp = c?.competition ?? {};
  const dem = c?.demand ?? {};
  // 2. 中国卖家占比 > 90%（新手严格避卷）
  if (strictChinaSeller && !isMissing(comp.chinaSellerShare) && comp.chinaSellerShare > 90) {
    reasons.push(`中国卖家 ${round(comp.chinaSellerShare)}% 超过 90%（发现层提前拦截）`);
  }
  // 3. 平台自营垄断
  if (!isMissing(comp.amazonOwnedShare) && comp.amazonOwnedShare >= EARLY_GUARDRAILS.amazonOwnedExcludePct) {
    reasons.push(
      `平台自营 ${round(comp.amazonOwnedShare)}%（≥${EARLY_GUARDRAILS.amazonOwnedExcludePct}%，发现层提前拦截）`,
    );
  }
  // 4. Top3 品牌高度垄断
  if (!isMissing(comp.top3BrandShare) && comp.top3BrandShare >= EARLY_GUARDRAILS.top3BrandExcludePct) {
    reasons.push(
      `前三品牌 ${round(comp.top3BrandShare)}%（≥${EARLY_GUARDRAILS.top3BrandExcludePct}%，发现层提前拦截）`,
    );
  }
  // 5. 评论红海（拉齐品级线：平均评论 ≥4500 超级红海，或 ≥2500 且 3 月新品占比为 0% 的死水类目，发现层直接拦截）
  const newSh = comp.newProduct3mShare;
  if (!isMissing(comp.avgReviewCount) && comp.avgReviewCount >= EARLY_GUARDRAILS.redOceanAvgReviews) {
    reasons.push(
      `类目平均评论 ${round(comp.avgReviewCount, 0)} 条（≥${EARLY_GUARDRAILS.redOceanAvgReviews} 超级红海线，发现层提前拦截）`,
    );
  } else if (
    !isMissing(comp.avgReviewCount) &&
    comp.avgReviewCount >= EARLY_GUARDRAILS.deadWaterAvgReviews &&
    !isMissing(newSh) &&
    newSh <= EARLY_GUARDRAILS.extremeLowNewSharePct
  ) {
    reasons.push(
      `类目平均评论 ${round(comp.avgReviewCount, 0)} 条且近 3 月新品占比 ${round(newSh, 1)}%（老链接固化，发现层提前拦截）`,
    );
  }
  // 6. 类目均价远超/远低于预算带
  const avgP = dem.avgPrice;
  const pMin = productNarrow?.priceMin ?? marketNarrow?.priceMin ?? null;
  const pMax = productNarrow?.priceMax ?? marketNarrow?.priceMax ?? null;
  if (!isMissing(avgP)) {
    if (!isMissing(pMax) && avgP > pMax * EARLY_GUARDRAILS.priceBandExcludeRatio) {
      reasons.push(
        `类目均价 ${round(avgP, 2)} 超过售价上限 ${pMax} 的 ${EARLY_GUARDRAILS.priceBandExcludeRatio} 倍（发现层提前拦截）`,
      );
    } else if (!isMissing(pMin) && avgP < pMin * 0.6) {
      reasons.push(`类目均价 ${round(avgP, 2)} 远低于售价下限 ${pMin}（发现层提前拦截）`);
    }
  }
  // 7. 明显过季/来不及备货的短旺季类目（平台标“均衡”为全年品，放行）
  const peakText = c?.platformPeakSeason ?? c?.raw?.peak_season ?? null;
  if (peakText && !isBalancedPeakText(peakText) && marketNarrow?.seasonal !== 'only') {
    if (marketNarrow?.seasonal === 'none') {
      reasons.push(`类目有明显旺季（${peakText}），不符合全年款要求（发现层提前拦截）`);
    } else {
      const months = parsePeakMonths(peakText);
      // 仅 1–2 个旺季月且按海运周期已来不及（如 12 月初看到只卖 12月/1月 的纯节日款）直接拦截
      if (months.length > 0 && months.length <= 2) {
        const now = today instanceof Date ? today : new Date(today);
        const curM = now.getMonth() + 1;
        const nextPeak = months.find((m) => m >= curM) ?? months[0];
        const feas = peakFeasibility({peakMonth: nextPeak, today: now});
        if (feas.ok && feas.status === 'late') {
          reasons.push(`短旺季类目（仅 ${peakText}）按当前日期已赶不上备货（发现层提前拦截）`);
        }
      }
    }
  }
  // 8. 类目名本身命中品级否决（2026-12-03）：Doormats（抛货）/ Christmas Décor（季节品）/ Glass Jars（易碎）这类，
  //    类目里的品标题一定带同一个词，进了也是整类"不做"——发现层直接拦，省下体检/关键词/拉榜/详情 8–11 次调用
  const selfVeto = !allowRegulated ? productVetoReasons(name) : [];
  if (selfVeto.length)
    reasons.push(`类目名命中品级否决（${[...new Set(selfVeto)].join('、')}）：里面的品标题都会带同一个词`);
  return {pass: reasons.length === 0, reasons, warnings: ex.warnings ?? []};
}

/** discoveryPreFilter 的对象参数包装：调用点选项集中在一个对象里 */
export function preFilterCategory(c, opts = {}) {
  const {marketNarrow, productNarrow, excludeWords, allowRegulated, strictChinaSeller, today} = opts;
  return discoveryPreFilter(c, {marketNarrow, productNarrow, excludeWords, allowRegulated, strictChinaSeller, today});
}
