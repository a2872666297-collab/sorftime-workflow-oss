// supply-compare.mjs — 同一个品取 2–3 家 1688 报价，摊开比价（多源比价）
//
// 为什么需要它：在此之前，一个品只取**第一家**带价的 1688 offer（supply-join 的 quoteFrom 拿到第一条就 return）。
// 1688 同一个品背后有几十家供货，报价差 50%–100% 是常态：那一家可能是个位数起订的贸易商，
// 也可能是 500 件起订的工厂，还可能只是相似品里最贵的一档。只取一家，报告里的"成本"看着确定，
// 实际是一次抽样；最低价被当成成本，毛利就虚高。
//
// 本模块只做两件事：
//   ① 纯函数（不联网）：compareOffers / pickRepresentative / compareVerdict ——
//      按试水采购量把各家报价摆在一起，算价格区间与离散度，标出最便宜、阶梯最厚、最有代表性的一家；
//   ② 取数封装（联网）：collectOffers —— 按标题（前 8 词）在 1688 找货，图搜兜底，
//      对前 limit 家逐家查详情拿阶梯价，按 qty 取单价；缺价如实记，失败的跳过并计数。
//
// 三条纪律（与 price-tiers / supply-join / supply-fit 同一口径）：
//   1) 缺价就是缺价：unitPriceCny=null 不补 0，也不拿 1688 列表挂牌价冒充详情报价
//      （实测相似品列表 price=0 是"没采到"）；阶梯价本身是区间时也不取中值，只记区间。
//   2) 采购量低于起订量不算"这家有价"：那个单价在你的试水件数上根本拿不到（below-moq），
//      要单独列出来，不能混进价格区间把最低价拉低。
//   3) 比价只说明"这一小撮相似品的报价差多少"，不证明同款：1688 相似品 ≠ 同一个产品。
//      结论必须带"拿样对款"，不许把最低价直接写成成本。
//   4) 联网调用只走 guardedCall（额度上限 / 逐次记账 / 抖动重试）；调用方必须先 startRun。
//      额度耗尽（BudgetExceeded）与账号欠费（QuotaExceeded）必须炸出来——那不是"没货"。

import {num} from '../platforms/core/schema.mjs';
import {guardedCall, BudgetExceeded} from '../platforms/core/budget.mjs';
import {parseWholesaleTiers, unitPriceAtQty} from '../platforms/ali1688/price-tiers.mjs';
import {pickCandidateOffers} from './supply-join.mjs';

/** 一次比价最多查几家：详情每次 1 个调用，3 家已经是"看得到价差"的最小样本。改它先改限流口径。 */
export const MAX_OFFERS = 3;
/** 离散度红线：pctDiff ≤ 60% 算报价收敛；> 60% 说明货源不是同一个东西，别拿最低价当成本。改线先改任务口径。 */
export const MAX_SPREAD_PCT = 60;
/** "价格中位附近"的定义：中位价 ±10% 之内。挑代表时先看这个带里谁阶梯最厚。 */
export const NEAR_MEDIAN_PCT = 10;
/** 候选池：一次搜索取回的最大条数（只是本地筛选，不多花调用；pickCandidateOffers 默认只回 3 条）。 */
export const CANDIDATE_POOL = 20;
/** 结论标签：报告里直接用，别让下游各自翻译 */
export const VERDICT_LABELS = Object.freeze({
  stable: '价差可接受',
  volatile: '货源差异大',
  insufficient: '证据不足',
});
export const round1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
/**
 * 严格正数：只接受有限数字或数字字符串（num 会挡掉 -1 / -9999 / 空串这类哨兵）。
 * 0 / 负数 → null：1688 用 0 表示"没采到"，不是"0 元"也不是"一件起订"。
 */
export function positive(v) {
  const n = num(v);
  return n === null || n <= 0 ? null : n;
}
/** 中位数：偶数个取中间两个的平均；空数组 → null（不补 0） */
export function medianOf(sorted) {
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
/**
 * 多源报价对比（纯函数，不联网）。
 *
 * 输入 offers 每项：{productId, title, store, unitPriceCny, moq, tierCount, url, unitPriceRangeCny?, priceReason?}
 *   - unitPriceCny 是"按本次采购量 qty 算好的单价"（collectOffers 已经用 unitPriceAtQty 算过）；
 *     本函数再复核一遍数量够不够起订量：qty < moq 的那家不算有价（below-moq），单独列。
 *   - 缺价（unitPriceCny=null / 0）的剔除并计数，绝不补 0。
 *
 * @param {Array<object>} offers
 * @param {{qty?:number|string|null}} [opts] qty = 本次试水采购量；给了才判 below-moq
 * @returns {{
 *   qty:number|null,
 *   priced:Array<object>, unpriced:Array<object>,
 *   counts:{total:number,priced:number,unpriced:number,missingPrice:number,belowMoq:number,invalid:number},
 *   spread:{min:number|null,max:number|null,median:number|null,pctDiff:number|null},
 *   cheapestId:string|null, mostTieredId:string|null,
 *   storeCount:number|null, storeNames:string[], note:string
 * }}
 *   pctDiff = (max - min) ÷ median × 100，保留一位小数；只有 1 家时是 0，0 家时是 null。
 */
export function compareOffers(offers, {qty = null} = {}) {
  const list = Array.isArray(offers) ? offers : [];
  const qtyN = positive(qty);
  const priced = [];
  const unpriced = [];
  const counts = {total: list.length, priced: 0, unpriced: 0, missingPrice: 0, belowMoq: 0, invalid: 0};

  for (const raw of list) {
    const productId = raw?.productId !== null && raw?.productId !== undefined ? String(raw.productId) : null;
    // 没有编号的报价无法追溯是哪一家，留着只会污染区间：直接剔，并计入 invalid
    if (!productId) {
      counts.invalid += 1;
      continue;
    }
    const moq = positive(raw.moq);
    const tierCount = num(raw.tierCount);
    const price = positive(raw.unitPriceCny);
    const base = {
      productId,
      title: raw.title ?? null,
      store: raw.store ?? null,
      moq,
      tierCount: tierCount === null ? null : Math.max(0, Math.round(tierCount)),
      url: raw.url ?? null,
    };

    // ① 数量不够起订量：这个价在你的试水件数上拿不到。算进价格区间会把"最低价"变成假的。
    if (price !== null && qtyN !== null && moq !== null && qtyN < moq) {
      unpriced.push({
        ...base,
        unitPriceCny: price,
        reason: 'below-moq',
        note: `起订量 ${moq} 件 > 本次采购量 ${qtyN} 件：这个价拿不到，要加量或谈小单`,
      });
      counts.belowMoq += 1;
      continue;
    }

    // ② 没有单价：缺价如实记（阶梯价是区间时也不取中值，见 price-tiers.mjs）
    if (price === null) {
      const range = raw.unitPriceRangeCny && typeof raw.unitPriceRangeCny === 'object' ? raw.unitPriceRangeCny : null;
      const reason = raw.priceReason ?? (range ? 'tier-price-is-range' : 'missing-price');
      unpriced.push({
        ...base,
        unitPriceCny: null,
        unitPriceRangeCny: range,
        reason,
        note:
          reason === 'below-moq'
            ? `采购量低于起订量${moq !== null ? ` ${moq} 件` : ''}，拿不到单价`
            : reason === 'tier-price-is-range' && range
              ? `该层价格本身是区间 ${range.low}~${range.high} 元/件，不取中间值`
              : '详情没给可用单价（不是免费，也不是 0 元成本）',
      });
      // 量不够是"拿不到价"的一种，但和"没采到价"要分开数：前者加量/谈小单能救，后者得重采
      if (reason === 'below-moq') counts.belowMoq += 1;
      else counts.missingPrice += 1;
      continue;
    }

    // ③ 有价：进区间
    priced.push({...base, unitPriceCny: price});
  }

  // 价格升序；同价时阶梯多的排前面（更可能拿得到低价），再按编号保证输出稳定
  priced.sort(
    (a, b) =>
      a.unitPriceCny - b.unitPriceCny ||
      (b.tierCount ?? 0) - (a.tierCount ?? 0) ||
      a.productId.localeCompare(b.productId),
  );
  priced.forEach((o, i) => {
    o.priceRank = i + 1;
  });

  const prices = priced.map((o) => o.unitPriceCny);
  const min = prices.length ? prices[0] : null;
  const max = prices.length ? prices[prices.length - 1] : null;
  const median = medianOf(prices);
  const pctDiff =
    median === null || min === null || max === null
      ? null
      : prices.length === 1
        ? 0
        : round1(((max - min) / median) * 100);

  const cheapestId = priced.length ? priced[0].productId : null;
  // 店铺去重（2026-12-01 实测）：1688 一家店常挂多个相似链接，图搜前 3 家可能全是一家店。
  // 那不是"2–3 家比价"，是一个卖家报了两次价：价格区间会假性收窄，所以必须在结论里点出来。
  const storeNames = [
    ...new Set(priced.map((o) => o.store).filter((s) => s !== null && s !== undefined && String(s).trim() !== '')),
  ];
  const storeCount = storeNames.length || null;
  // 阶梯厚度：tierCount 未知（null）的不能冒充 0 层，只在已知阶梯数的家里比；
  // 全都没给阶梯数 → null（判不了谁最厚，不猜）
  const tiered = priced.filter((o) => o.tierCount !== null);
  const mostTiered = tiered.length
    ? [...tiered].sort(
        (a, b) =>
          b.tierCount - a.tierCount || a.unitPriceCny - b.unitPriceCny || a.productId.localeCompare(b.productId),
      )[0]
    : null;
  const mostTieredId = mostTiered ? mostTiered.productId : null;

  counts.priced = priced.length;
  counts.unpriced = unpriced.length;

  let note;
  if (!priced.length) {
    const bits = [];
    if (counts.missingPrice) bits.push(`${counts.missingPrice} 家没采到单价`);
    if (counts.belowMoq) bits.push(`${counts.belowMoq} 家起订量高于 ${qtyN} 件`);
    note = `没有可用报价（${bits.length ? bits.join('、') : '没有传入可用报价'}）：这不是"没货"，是这一轮没采到能在该采购量上成交的价`;
  } else if (priced.length === 1) {
    note = `只有 1 家有价（${min} 元/件），比不出区间：这个价格可能只是抽样运气，别当成本锚`;
  } else {
    note = `${priced.length} 家报价 ${min}~${max} 元/件，中位 ${median} 元；离散度 ${pctDiff}%（(最高-最低)÷中位）`;
    // 同店多链接：价格区间会假性收窄，必须说明，别让报告把"一家店两个链接"写成"两家货源"
    if (storeCount !== null && storeCount < priced.length) {
      note += `；注意：${priced.length} 家有价只来自 ${storeCount} 个店铺（同店不同链接不算多家货源）`;
    }
  }

  return {
    qty: qtyN,
    priced,
    unpriced,
    counts,
    spread: {min, max, median, pctDiff},
    cheapestId,
    mostTieredId,
    // 有价里的去重店铺数：null = 店铺名全缺（判不了有几家），不是"0 家"
    storeCount,
    storeNames,
    note,
  };
}
/**
 * 挑"最有代表性的一家"：先在价格中位 ±10% 带里找，带内取阶梯数最多的一家；
 * 带内没有就退回全部有价里阶梯最多的。选它去当成本锚，比选最低价稳。
 * 全缺价 → null（没有报价就没有代表，绝不拿挂牌价凑一个）。
 *
 * @param {ReturnType<typeof compareOffers>} compared
 * @returns {null|object} 选中那家的报价 + distanceFromMedianPct（离中位多远）+ basis（为什么选它）
 */
export function pickRepresentative(compared) {
  const priced = Array.isArray(compared?.priced) ? compared.priced : [];
  if (!priced.length) return null;

  const median = num(compared?.spread?.median);
  const distancePct = (o) =>
    median === null || median <= 0 ? null : (Math.abs(o.unitPriceCny - median) / median) * 100;
  const band =
    median === null
      ? []
      : priced.filter((o) => {
          const d = distancePct(o);
          return d !== null && d <= NEAR_MEDIAN_PCT;
        });
  const pool = band.length ? band : priced;

  // 阶梯数优先（null 视为未知、排最后），再离中位近，再便宜，最后按编号稳定排序
  const chosen = [...pool].sort(
    (a, b) =>
      (b.tierCount ?? -1) - (a.tierCount ?? -1) ||
      (distancePct(a) ?? Number.POSITIVE_INFINITY) - (distancePct(b) ?? Number.POSITIVE_INFINITY) ||
      a.unitPriceCny - b.unitPriceCny ||
      a.productId.localeCompare(b.productId),
  )[0];

  const chosenDistance = distancePct(chosen);
  const basis = band.length
    ? `价格落在中位 ±${NEAR_MEDIAN_PCT}% 内，其中阶梯数最多（${chosen.tierCount === null ? '阶梯数未知' : `${chosen.tierCount} 层`}）`
    : `没有报价落在中位 ±${NEAR_MEDIAN_PCT}% 内，退回阶梯数最多的一家（${chosen.tierCount === null ? '阶梯数未知' : `${chosen.tierCount} 层`}）`;

  return {
    ...chosen,
    distanceFromMedianPct: chosenDistance === null ? null : round1(chosenDistance),
    basis,
  };
}
/**
 * 比价结论三档（判定线写死，改它会让已有报告不可比）：
 *   insufficient 有价 < 2 家 —— 一家报价比不出区间，这个价是抽样不是市场
 *   stable       pctDiff ≤ 60% —— 报价收敛，可以拿中位附近那家当成本锚（仍要拿样对款）
 *   volatile     pctDiff > 60% —— 货源差异大（不同档次/不同规格/不同起订量），**别拿最低价当成本**
 *
 * @param {ReturnType<typeof compareOffers>} compared
 * @param {{maxSpreadPct?:number}} [opts]
 * @returns {{verdict:'stable'|'volatile'|'insufficient', label:string, note:string,
 *   pctDiff:number|null, priced:number, maxSpreadPct:number}}
 */
export function compareVerdict(compared, {maxSpreadPct = MAX_SPREAD_PCT} = {}) {
  const priced = Array.isArray(compared?.priced) ? compared.priced : [];
  const pctDiff = num(compared?.spread?.pctDiff);
  const threshold = positive(maxSpreadPct) ?? MAX_SPREAD_PCT;
  const base = {pctDiff, priced: priced.length, maxSpreadPct: threshold};

  if (priced.length < 2) {
    return {
      ...base,
      verdict: 'insufficient',
      label: VERDICT_LABELS.insufficient,
      note:
        priced.length === 1
          ? '只有 1 家有价：比不出价格区间，这个价可能只是抽样运气，不能当成本锚'
          : '一家有价的都没有：先补采，别用挂牌价或别家的价凑成本',
    };
  }

  // 2 家以上一定有 pctDiff；真为 null 说明调用方传了残缺的 compared，不能当"稳定"
  if (pctDiff === null) {
    return {
      ...base,
      verdict: 'insufficient',
      label: VERDICT_LABELS.insufficient,
      note: '有价的家数够，但离散度没算出来：不能判稳定，先检查 spread 是不是被手工改过',
    };
  }

  if (pctDiff <= threshold) {
    return {
      ...base,
      verdict: 'stable',
      label: VERDICT_LABELS.stable,
      note: `${priced.length} 家离散度 ${pctDiff}% ≤ ${threshold}%：报价口径收敛，可以拿中位附近那家当成本锚（下单前仍要拿样对款）`,
    };
  }

  return {
    ...base,
    verdict: 'volatile',
    label: VERDICT_LABELS.volatile,
    note: `离散度 ${pctDiff}% > ${threshold}%：货源差异大（不同档次/规格/起订量，或候选跑偏）——别拿最低价当成本，先拿样对款再报价`,
  };
}
// ---------------------------------------------------------------- 取数封装（联网）

/** 1688 列表里把 store_name / url 带上：详情缺字段时兜底（实测部分详情不返回店铺名） */
export function indexOfferMeta(searchRaw, metaMap) {
  const list = Array.isArray(searchRaw?.data) ? searchRaw.data : Array.isArray(searchRaw) ? searchRaw : [];
  for (const it of list) {
    if (it?.product_id === null || it?.product_id === undefined) continue;
    metaMap.set(String(it.product_id), {
      storeName: it.store_name ?? null,
      url: it.url ?? null,
    });
  }
}
/**
 * 优先试"列表里有挂牌价"的候选：实测 1688 相似品列表混着大量死链（只有标题和图，
 * store/起订量/价格全空），全按销量顺序试很容易 3 家都是空壳。这里只调整尝试顺序，
 * 仍是 pickCandidateOffers 选出的那一池，仍然只查 limit 家，不多花调用。
 */
export function preferPricedListings(cands) {
  const hasListing = (c) => c.listedPrice !== null && c.listedPrice !== undefined && c.listedPrice > 0;
  return [...cands.filter(hasListing), ...cands.filter((c) => !hasListing(c))];
}

/**
 * 同一个品多源取价（联网，调用次数上限 = 1 次标题搜 + 1 次图搜兜底 + 每家详情最多 limit 次）。
 *
 * 流程（与 supply-join 的顺序一致，改成"取多家"）：
 *   ① 中文产品词（或标题前 8 词）→ ali1688_similar_product；
 *   ② 一家有价都没有（或标题搜失败）→ 有主图就 ali1688_product_search_from_image 兜底；
 *   ③ pickCandidateOffers 取候选 → 优先有挂牌价的 → 前 limit 家调 ali1688_product_request；
 *   ④ parseWholesaleTiers + unitPriceAtQty(tiers, qty) 算本次采购量下的单价；缺价如实记。
 *
 * 搜词口径（2026-12-01 实测）：ali1688_similar_product **只认中文产品词**。
 * 传英文 "garlic press" 回来的是字符串"未找到相关类目"（不是空数组，也不抛错），
 * 所以英文标题要么传 keyword（中文品名），要么给 imageUrl 走图搜；否则这一轮就是 0 家候选。
 *
 * 额度与失败：只查 limit（≤3）家，不跑满整页；单家失败跳过并计数，不拖垮整轮；
 * 额度耗尽 / 账号欠费直接抛出（调用方要停，不许读成"没货"）。
 *
 * @param {object} opts
 * @param {string} [opts.title] 商品标题（取前 8 词当搜索词；英文标题建议同时给 keyword）
 * @param {string} [opts.keyword] 1688 搜索用的中文产品词（优先于 title；如"压蒜器 手动 蒜泥器"）
 * @param {string} [opts.imageUrl] 商品主图（标题搜不到价时的兜底；也可只给图）
 * @param {number} [opts.qty] 试水采购量；不给就按每家自己的起订量取价（quantityBasis 会标出来）
 * @param {number} [opts.limit=3] 最多查几家详情，硬上限 3
 * @returns {Promise<{
 *   title:string|null, keyword:string|null, qty:number|null, offers:Array<object>,
 *   counts:{candidates:number, attempted:number, priced:number, unpriced:number, failed:number, skipped:number, searchCalls:number, detailCalls:number},
 *   sources:Array<object>, log:Array<object>, notes:string[]
 * }>}
 */
export async function collectOffers({
  title = null,
  keyword: keywordHint = null,
  imageUrl = null,
  qty = null,
  limit = MAX_OFFERS,
} = {}) {
  // 搜索词：显式中文词优先；没有就拿标题前 8 词（英文标题直搜 1688 大概率搜不到，见上方实测）
  const keyword = keywordHint
    ? String(keywordHint).trim()
    : title
      ? String(title).trim().split(/\s+/).filter(Boolean).slice(0, 8).join(' ')
      : null;
  const image = imageUrl ? String(imageUrl).trim() : null;
  if (!keyword && !image) throw new Error('collectOffers 需要 title / keyword / imageUrl（没有搜索词也搜不到货）');

  const qtyN = positive(qty);
  const limitN = Math.max(1, Math.min(MAX_OFFERS, Math.trunc(num(limit) ?? MAX_OFFERS)));
  const log = [];
  const offers = [];
  const sources = [];
  const offerMeta = new Map();
  const seen = new Set(); // 候选池里见过的 offer（两条搜索线可能有重复）
  const attempted = new Set(); // 实际查过详情的 offer
  const counts = {
    candidates: 0,
    attempted: 0,
    priced: 0,
    unpriced: 0,
    failed: 0,
    skipped: 0,
    searchCalls: 0,
    detailCalls: 0,
  };

  // 逐家查详情 → 算 qty 下的单价。只查前 limit 家，失败计数不中断。
  const tryCandidates = async (cands, source) => {
    const fresh = preferPricedListings(cands)
      .filter((c) => !attempted.has(c.productId))
      .slice(0, limitN);
    sources.push({source, candidates: cands.length, attempted: fresh.length});
    for (const cand of fresh) {
      attempted.add(cand.productId);
      counts.detailCalls += 1;
      try {
        const detail = await guardedCall('ali1688_product_request', {product_id: cand.productId});
        const d = detail?.data ?? detail ?? {};
        // 服务端有时把错误当正文返回（与 supply-join 同一个坑）
        if (typeof d === 'string') {
          counts.failed += 1;
          log.push({step: `ali1688.product_request:${cand.productId}`, ok: false, error: d.slice(0, 80)});
          continue;
        }
        const tiers = parseWholesaleTiers(d.wholesale_price_range, {
          fallbackMoq: d.min_order_quantity ?? cand.moq,
        });
        const moq = positive(tiers.minOrderQty ?? num(d.min_order_quantity) ?? cand.moq);
        // 采购量：调用方给了就按它算；没给就按这家自己的起订量算（并标明口径，不冒充"试水价"）
        const qtyForOffer = qtyN ?? moq;
        const unit = qtyForOffer
          ? unitPriceAtQty(tiers, qtyForOffer)
          : {unitPriceCny: null, reason: 'no-quantity', note: '没有采购量，取不了阶梯价'};
        const meta = offerMeta.get(cand.productId) ?? {};
        const offer = {
          productId: cand.productId,
          title: String(d.title ?? cand.title ?? '').slice(0, 120) || null,
          store: d.store_name ?? meta.storeName ?? null,
          url: d.url ?? meta.url ?? null,
          unitPriceCny: positive(unit.unitPriceCny),
          unitPriceRangeCny: unit.unitPriceRangeCny ?? null,
          priceReason: positive(unit.unitPriceCny) ? null : (unit.reason ?? 'missing-price'),
          priceNote: unit.note ?? null,
          moq,
          tierCount: tiers.tierCount,
          quantity: qtyForOffer,
          quantityBasis: qtyN ? 'trial-qty' : moq ? 'offer-moq' : 'missing-qty',
          source,
        };
        offers.push(offer);
        log.push({
          step: `ali1688.product_request:${cand.productId}`,
          ok: true,
          source,
          priced: offer.unitPriceCny !== null,
          tierCount: tiers.tierCount,
          moq,
          quantity: qtyForOffer,
        });
      } catch (err) {
        // 额度/欠费是账号级停机，不是"这家没货"：必须炸出去让调用方停
        if (
          err instanceof BudgetExceeded ||
          err?.name === 'BudgetExceeded' ||
          err?.name === 'QuotaExceeded' ||
          err?.quota
        )
          throw err;
        counts.failed += 1;
        log.push({step: `ali1688.product_request:${cand.productId}`, ok: false, error: String(err?.message ?? err)});
      }
    }
  };

  const runSearch = async (tool, args, source) => {
    counts.searchCalls += 1;
    const search = await guardedCall(tool, args);
    // 实测 1688 搜不到时返回的是字符串（"未找到相关类目"），不是空数组：
    // 当空数组读会让报告写成"没货/没采到"，其实只是搜词不对（英文词尤其常见）
    if (typeof search === 'string') {
      log.push({step: tool, ok: false, source, keyword: args.search_name ?? null, error: search.slice(0, 80)});
      return [];
    }
    indexOfferMeta(search, offerMeta);
    const cands = pickCandidateOffers(search, {limit: CANDIDATE_POOL});
    for (const c of cands) seen.add(c.productId);
    log.push({step: tool, ok: true, source, candidates: cands.length});
    return cands;
  };

  // ① 中文产品词（或标题前 8 词）搜货
  if (keyword) {
    try {
      const cands = await runSearch('ali1688_similar_product', {search_name: keyword, page: 1}, 'keyword');
      await tryCandidates(cands, 'keyword');
    } catch (err) {
      if (
        err instanceof BudgetExceeded ||
        err?.name === 'BudgetExceeded' ||
        err?.name === 'QuotaExceeded' ||
        err?.quota
      )
        throw err;
      log.push({step: 'ali1688_similar_product', ok: false, error: String(err?.message ?? err)});
    }
  }

  // ② 兜底：标题搜没拿到任何单价（或没给标题）→ 有主图就图搜
  const pricedCount = () => offers.filter((o) => o.unitPriceCny !== null).length;
  if (!pricedCount()) {
    if (image) {
      try {
        const cands = await runSearch('ali1688_product_search_from_image', {image_url: image, page: 1}, 'image');
        await tryCandidates(cands, 'image');
      } catch (err) {
        if (
          err instanceof BudgetExceeded ||
          err?.name === 'BudgetExceeded' ||
          err?.name === 'QuotaExceeded' ||
          err?.quota
        )
          throw err;
        log.push({step: 'ali1688_product_search_from_image', ok: false, error: String(err?.message ?? err)});
      }
    } else {
      log.push({step: 'ali1688_product_search_from_image', ok: false, error: '没有主图，无法图搜兜底'});
    }
  }

  counts.candidates = seen.size;
  counts.attempted = attempted.size;
  counts.priced = pricedCount();
  counts.unpriced = offers.length - counts.priced;
  counts.skipped = Math.max(0, counts.candidates - counts.attempted);

  return {
    title: keyword ? String(title) : null,
    keyword,
    qty: qtyN,
    offers,
    counts,
    sources,
    log,
    notes: [
      '1688 相似品 ≠ 同款：这里的价格区间说明"同一品类不同供应商的报价差多少"，不是确定成本；下单前拿样对款。',
      '标题搜回的相似品可能跑偏（实测英文标题会搜回服装辅料/胶带这类无关配件，"价格离散度大"其实是候选不是同一个品）：要比同款优先用 imageUrl 图搜，再人工对款。',
      `只查了前 ${limitN} 家候选（上限 ${MAX_OFFERS} 家），不是 1688 上全部货源；候选池按 30 天销量排序。`,
      qtyN
        ? `单价按试水采购量 ${qtyN} 件取阶梯价；采购量低于起订量的会标 priceReason=below-moq，不进价格区间。`
        : '没给采购量：每家按自己的起订量取价（quantityBasis=offer-moq），各家价格对应的量不同，不能直接横向比。',
      '列表挂牌价只用来判断是不是死链，不当报价：报价一律来自 ali1688_product_request 的阶梯价。',
      'ali1688_similar_product 只认中文产品词：英文标题直搜常返回"未找到相关类目"（2026-12-01 实测 garlic press），英文标题请传 keyword 或走 imageUrl 图搜。',
    ],
  };
}
