// supply-batch.mjs — 批量「货源报价 → 单件经济」的库：逐品跑、失败隔离、按额度预判，并汇总广告可投性分布。
//
// 选品程序（programs/select/flow.mjs）的深挖段用它：一批候选逐品调 adapter.quoteSupply（亚马逊是 1688 图搜报价 →
// joinSupply），再按"隐含 ACOS 对毛利率"分三类。这里只有库，没有命令行入口——
// 2026-11-26 删掉了原来的独立 CLI 与 Markdown 报告（默认输入指向一次性的历史运行目录，早已跑不通）。
//
// 三条纪律（对应 tests/supply-batch.test.mjs 与 select 测试）：
//   1) 缺数据一律 null，绝不把"没采到"当 0：毛利率或广告费任一为 null → 只进「不可判定」，不塞进三类凑比例。
//   2) 分类边界写死（改边界必须先改任务口径）：广告有空间 impliedAcos < 上限；勉强 上限 ≤ impliedAcos < 上限+5pt；打不正 ≥ 上限+5pt。
//      上限优先用盈亏平衡 ACOS（毛利÷售价，和 ACOS 同分母）；没给才退回毛利率（毛利÷净收入，分母不同，会高估）。
//   3) 单品失败只记录、不中断整批；额度耗尽立即停，剩余品标 skipped（不是 failed），并写明未覆盖几个品。

import {CONFIG} from '../economics/config.mjs';
import {estimateLandedCost} from '../platforms/ali1688/cost.mjs';
import {num} from '../platforms/core/schema.mjs';
import {BudgetExceeded} from '../platforms/core/budget.mjs';

// ---------------------------------------------------------------- 口径常量

/** 「勉强」缓冲带：毛利率 ≤ ACOS < 毛利率 + 5pt。改它会让已有报告不可比。 */
export const AD_SPACE_GAP_PT = 5;
export const AD_CLASS_KEYS = Object.freeze(['adSpace', 'marginal', 'unprofitable', 'undetermined']);
export const AD_CLASS_LABELS = Object.freeze({
  adSpace: '广告有空间',
  marginal: '勉强',
  unprofitable: '打不正',
  undetermined: '不可判定',
});
/**
 * 毛利率分桶。左闭右开；40% 归最后一档（报告里写「>40%（含 40）」）。
 * 最后一档 max=Infinity 只是哨兵，不会真的收到 Infinity（toNum 已过滤）。
 */

/**
 * 毛利率分桶。左闭右开；40% 归最后一档（报告里写「>40%（含 40）」）。
 * 最后一档 max=Infinity 只是哨兵，不会真的收到 Infinity（toNum 已过滤）。
 */
export const MARGIN_BUCKETS = Object.freeze([
  {id: 'lt0', label: '<0%', max: 0},
  {id: '0-15', label: '0–15%', max: 15},
  {id: '15-25', label: '15–25%', max: 25},
  {id: '25-40', label: '25–40%', max: 40},
  {id: 'gt40', label: '>40%（含 40%）', max: Infinity},
]);
// ---------------------------------------------------------------- 小工具

// ---------------------------------------------------------------- 小工具

export const round1 = (v) => Math.round(v * 10) / 10;
export const fmt1 = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
export const MISSING = '缺';
export const fmt2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : MISSING);
/** 严格数值：只接受有限 number 或数字字符串；NaN/Infinity/null/'' 一律 null（不当 0） */

/** 严格数值：只接受有限 number 或数字字符串；NaN/Infinity/null/'' 一律 null（不当 0） */
export function toNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '' && v.trim() !== '-1') {
    const n = Number(v.trim().replace(/[,，\s$]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
// ---------------------------------------------------------------- 分类（纯函数）

/**
 * 广告可投性三分类 + 不可判定。
 * @param {{marginPct?:*, impliedAcosPct?:*, breakEvenAcosPct?:*}} input
 *   impliedAcosPct = 每单广告费 ÷ 售价（%），分母是售价；
 *   breakEvenAcosPct = 毛利 ÷ 售价（%），和 ACOS 同分母，给了就用它当上限；
 *   marginPct = 毛利 ÷ 净收入（%），分母不同（退货率 10% 时会高估约 11%），只在没给 breakEvenAcosPct 时兜底。
 * @returns {{key:string,label:string,reason:string|null,gapPt:number|null,thresholdPt:number}}
 */

// ---------------------------------------------------------------- 分类（纯函数）

/**
 * 广告可投性三分类 + 不可判定。
 * @param {{marginPct?:*, impliedAcosPct?:*, breakEvenAcosPct?:*}} input
 *   impliedAcosPct = 每单广告费 ÷ 售价（%），分母是售价；
 *   breakEvenAcosPct = 毛利 ÷ 售价（%），和 ACOS 同分母，给了就用它当上限；
 *   marginPct = 毛利 ÷ 净收入（%），分母不同（退货率 10% 时会高估约 11%），只在没给 breakEvenAcosPct 时兜底。
 * @returns {{key:string,label:string,reason:string|null,gapPt:number|null,thresholdPt:number}}
 */
export function classifyAdViability({marginPct, impliedAcosPct, breakEvenAcosPct} = {}) {
  const marginIn = toNum(breakEvenAcosPct);
  const margin = marginIn ?? toNum(marginPct);
  const acos = toNum(impliedAcosPct);
  const missing = [];
  if (margin === null) missing.push('毛利率');
  if (acos === null) missing.push('广告费');
  if (missing.length) {
    const reason =
      missing.length === 2
        ? '毛利率与广告费都缺'
        : missing[0] === '毛利率'
          ? '缺毛利率'
          : '缺广告费（CPC / 购买转化率 / 售价至少缺一项）';
    return {
      key: 'undetermined',
      label: AD_CLASS_LABELS.undetermined,
      reason,
      gapPt: null,
      thresholdPt: AD_SPACE_GAP_PT,
    };
  }
  const ceilingName = marginIn !== null ? '盈亏平衡 ACOS' : '毛利率';

  const gapPt = round1(margin - acos);
  if (acos < margin) {
    return {
      key: 'adSpace',
      label: AD_CLASS_LABELS.adSpace,
      reason: `隐含 ACOS ${fmt2(acos)}% < ${ceilingName} ${fmt2(margin)}%，每单还有 ${fmt1(round1(margin - acos))}pt 广告空间`,
      gapPt,
      thresholdPt: AD_SPACE_GAP_PT,
    };
  }
  if (acos < margin + AD_SPACE_GAP_PT) {
    return {
      key: 'marginal',
      label: AD_CLASS_LABELS.marginal,
      reason: `${ceilingName} ${fmt2(margin)}% ≤ 隐含 ACOS ${fmt2(acos)}% < ${ceilingName}+${AD_SPACE_GAP_PT}pt，缺口 ${fmt1(round1(acos - margin))}pt`,
      gapPt,
      thresholdPt: AD_SPACE_GAP_PT,
    };
  }
  return {
    key: 'unprofitable',
    label: AD_CLASS_LABELS.unprofitable,
    reason: `隐含 ACOS ${fmt2(acos)}% ≥ ${ceilingName}+${AD_SPACE_GAP_PT}pt（${ceilingName} ${fmt2(margin)}%），缺口 ${fmt1(round1(acos - margin))}pt`,
    gapPt,
    thresholdPt: AD_SPACE_GAP_PT,
  };
}
/** 毛利率分桶；null 进 unknown（单独一栏，不混进任何真实桶）。 */

/** 毛利率分桶；null 进 unknown（单独一栏，不混进任何真实桶）。 */
export function marginBucket(grossMarginPct) {
  const v = toNum(grossMarginPct);
  if (v === null) return {id: 'unknown', label: '毛利率缺'};
  const hit = MARGIN_BUCKETS.find((b) => v < b.max);
  return hit ? {id: hit.id, label: hit.label} : {id: 'gt40', label: MARGIN_BUCKETS.at(-1).label};
}
/**
 * 预算自适应：剩多少额度决定每品还敢取几个 1688 候选。
 * 每品固定成本 = 1 次 product_content + 1 次图搜 = 2 次，再加 maxOffers 次报价。
 * 所以 < 3 次/品就不该开跑；3–3.5 次/品只取 1 个候选；≥3.5 次/品才允许 preferred 个。
 */

/**
 * 预算自适应：剩多少额度决定每品还敢取几个 1688 候选。
 * 每品固定成本 = 1 次 product_content + 1 次图搜 = 2 次，再加 maxOffers 次报价。
 * 所以 < 3 次/品就不该开跑；3–3.5 次/品只取 1 个候选；≥3.5 次/品才允许 preferred 个。
 */
export function chooseMaxOffers({remainingCalls, remainingProducts, preferred = 2} = {}) {
  const rem = toNum(remainingCalls);
  const n = toNum(remainingProducts);
  if (n === null || n <= 0) return 0;
  if (rem === null) return preferred;
  if (rem >= n * 3.5) return Math.max(1, preferred);
  if (rem >= n * 3) return 1;
  return 0;
}
/**
 * 采购量敏感性：qty=60 件对多件套 listing 只折合 1–7 整包，350 元/票的最低海运收费摊到单件后
 * 会吃掉毛利。这里把同一个品放到 `packages` 整包/票重算头程（只调头程；1688 单价按不变，保守），
 * 看"打不正"是不是采购量口径造成的。
 *
 * 口径：毛利率 − Δ头程 × (1 + 退货率 × (1−可再售率)) ÷ 净收入 × 100。
 * 多乘的那一项来自 unit-economics 的退货成本：退货成本里也含 freight。
 * 这是本地纯计算（estimateLandedCost 不联网），不是第二次真实调用。
 *
 * @returns {null|object} 数据不足（缺重量/报价/毛利率等）返回 null，不猜
 */

/**
 * 采购量敏感性：qty=60 件对多件套 listing 只折合 1–7 整包，350 元/票的最低海运收费摊到单件后
 * 会吃掉毛利。这里把同一个品放到 `packages` 整包/票重算头程（只调头程；1688 单价按不变，保守），
 * 看"打不正"是不是采购量口径造成的。
 *
 * 口径：毛利率 − Δ头程 × (1 + 退货率 × (1−可再售率)) ÷ 净收入 × 100。
 * 多乘的那一项来自 unit-economics 的退货成本：退货成本里也含 freight。
 * 这是本地纯计算（estimateLandedCost 不联网），不是第二次真实调用。
 *
 * @returns {null|object} 数据不足（缺重量/报价/毛利率等）返回 null，不猜
 */
export function purchaseScaleSensitivity(
  row = {},
  {qty = 60, packages = 10, returnRatePct = null, resellableRate = CONFIG.returns.resellableRate.value} = {},
) {
  const itemsPerPackage = toNum(row.itemsPerPackage);
  const cogsCny = toNum(row.cogsCny);
  const weightKg = toNum(row.weightKg);
  const marginPct = toNum(row.marginPct);
  const netRevenueUsd = toNum(row.netRevenueUsd);
  const freightUsd = toNum(row.freightUsd);
  const impliedAcosPct = toNum(row.impliedAcosPct);
  const priceUsd = toNum(row.priceUsd);
  const r = toNum(returnRatePct);
  const need = [itemsPerPackage, cogsCny, weightKg, marginPct, netRevenueUsd, freightUsd];
  if (need.some((v) => v === null) || r === null) return null;

  const packagesAtQty60 = Math.max(1, Math.floor(qty / itemsPerPackage));
  // 只对"qty=60 连 10 整包都不到"的品做放大测算；本来就 ≥10 包的，放大采购不会改善头程
  if (packagesAtQty60 >= packages) return null;

  const alt = estimateLandedCost({
    unitPriceCny: cogsCny * itemsPerPackage,
    moq: 1,
    weightKg,
    quantity: packages,
    channel: '海运普船',
  });
  const freightAltUsd = num(alt?.freight?.perUnitUsd);
  if (freightAltUsd === null || netRevenueUsd <= 0) return null;

  const damp = 1 + (r / 100) * (1 - resellableRate);
  const marginAtPackages = round1(marginPct - (((freightAltUsd - freightUsd) * damp) / netRevenueUsd) * 100);
  return {
    asin: row.asin,
    packagesAtQty60,
    packages,
    marginAtQty60: marginPct,
    marginAtPackages,
    freightAtQty60Usd: freightUsd,
    freightAtPackagesUsd: freightAltUsd,
    freightPctAtQty60: priceUsd ? round1((freightUsd / priceUsd) * 100) : null,
    freightPctAtPackages: priceUsd ? round1((freightAltUsd / priceUsd) * 100) : null,
    classificationAtQty60: classifyAdViability({marginPct, impliedAcosPct}),
    classificationAtPackages: classifyAdViability({marginPct: marginAtPackages, impliedAcosPct}),
  };
}
// ---------------------------------------------------------------- 行/汇总（纯函数）

/** 给一行补上分类与分桶；失败/跳过行不做分类（避免把失败伪装成"不可判定"）。 */

// ---------------------------------------------------------------- 行/汇总（纯函数）

/** 给一行补上分类与分桶；失败/跳过行不做分类（避免把失败伪装成"不可判定"）。 */
export function enrichRow(row = {}) {
  const status = row.status === 'failed' ? 'failed' : row.status === 'skipped' ? 'skipped' : 'ok';
  const marginPct = toNum(row.marginPct);
  const impliedAcosPct = toNum(row.impliedAcosPct);
  const cls =
    status === 'ok'
      ? classifyAdViability({
          marginPct: row.marginPct,
          impliedAcosPct: row.impliedAcosPct,
          breakEvenAcosPct: row.breakEvenAcosPct,
        })
      : null;
  const bucket = marginBucket(row.marginPct);
  return {
    ...row,
    status,
    marginPct,
    impliedAcosPct,
    gapPt: cls?.gapPt ?? null,
    adClass: cls?.key ?? null,
    adLabel: cls?.label ?? null,
    adReason: cls?.reason ?? null,
    marginBucket: bucket,
  };
}
export const pickItem = (r) => ({
  asin: r.asin,
  marginPct: r.marginPct,
  impliedAcosPct: r.impliedAcosPct,
  gapPt: r.gapPt,
  adReason: r.adReason,
});
/** 内部：对已 enrich 的行做分布统计 */
export function summarizeItems(items) {
  const requested = items.length;
  const ran = items.filter((r) => r.status === 'ok');
  const failedRows = items.filter((r) => r.status === 'failed');
  const skippedRows = items.filter((r) => r.status === 'skipped');
  const covered = ran.length;

  const distribution = {};
  for (const key of AD_CLASS_KEYS) {
    distribution[key] = {key, label: AD_CLASS_LABELS[key], count: 0, pctOfCovered: null, asins: [], items: []};
  }
  for (const r of ran) {
    const d = distribution[r.adClass];
    d.count += 1;
    d.asins.push(r.asin);
    d.items.push(pickItem(r));
  }
  for (const key of AD_CLASS_KEYS) {
    const d = distribution[key];
    d.pctOfCovered = covered ? round1((d.count / covered) * 100) : null;
  }

  const determinable = distribution.adSpace.count + distribution.marginal.count + distribution.unprofitable.count;
  const undetermined = distribution.undetermined.count;
  const bad = distribution.unprofitable.count;

  const buckets = [
    ...MARGIN_BUCKETS.map((b) => ({id: b.id, label: b.label, count: 0, asins: []})),
    {id: 'unknown', label: '毛利率缺', count: 0, asins: []},
  ];
  for (const r of ran) {
    const b = buckets.find((x) => x.id === r.marginBucket.id) ?? buckets.at(-1);
    b.count += 1;
    b.asins.push(r.asin);
  }

  return {
    requested,
    covered,
    failed: failedRows.length,
    skipped: skippedRows.length,
    determinable,
    undetermined,
    badCount: bad,
    badShareOfDeterminable: determinable ? round1((bad / determinable) * 100) : null,
    distribution,
    marginBuckets: buckets,
    failures: failedRows.map((r) => ({asin: r.asin, title: r.title ?? null, error: r.error ?? '未知错误'})),
    skippedRows: skippedRows.map((r) => ({asin: r.asin, title: r.title ?? null, reason: r.reason ?? '未说明原因'})),
  };
}
/** 汇总一批行：三类 + 不可判定 + 毛利率分桶 + 失败留档。 */

/** 汇总一批行：三类 + 不可判定 + 毛利率分桶 + 失败留档。 */
export function summarize(rows = []) {
  return summarizeItems((Array.isArray(rows) ? rows : []).map(enrichRow));
}
/**
 * 组装可落盘的完整报告。
 * @param {Array} rows runBatch 产出的行（或手工构造）
 * @param {object} meta 运行元信息（数据源路径、调用次数、经济模型版本等）
 */

// ---------------------------------------------------------------- 批量执行

/** 把一次 joinSupply 的返回压成报告行。缺什么留 null，不补 0。 */
export function rowFromSupply({asin, product, res}) {
  const values = res?.economics?.values ?? {};
  const priceUsd = num(product?.price);
  const freightUsd = num(res?.landed?.freight?.perPackageUsd);
  return {
    asin,
    title: product?.title ?? null,
    status: 'ok',
    priceUsd,
    marginPct: num(values.grossMarginPct),
    impliedAcosPct: num(values.impliedAcosPct),
    breakEvenAcosPct: num(values.breakEvenAcosPct),
    grossProfitUsd: num(values.grossProfit),
    adCostPerOrderUsd: num(values.adCostPerOrder),
    netRevenueUsd: num(values.netRevenue),
    referralFeeUsd: num(values.referralFee),
    fulfillmentFeeUsd: num(values.fulfillmentFee),
    freightUsd,
    freightPctOfPrice: priceUsd && freightUsd !== null ? round1((freightUsd / priceUsd) * 100) : null,
    landedCostUsd: num(res?.landed?.landedCostPerPackage?.lowUsd),
    weightKg: num(res?.weight?.packageWeightKg),
    itemsPerPackage: num(res?.unitBasis?.itemsPerPackage),
    packagesWanted: num(res?.unitBasis?.packagesWanted),
    freightSensitivity: Array.isArray(res?.freightSensitivity) ? res.freightSensitivity : [],
    cogsCny: num(res?.quote?.unitPriceCny),
    // 起订量（1688 的 min_order_quantity，supply-join 已接到 quote.moq）：没有就是 null，
    // 不默认 1 件——"1 件起订"和"报价没给起订量"是两回事，下游 assessSupplyFit 靠 null 判 unknown。
    // 兼容旧形状的 res（只有 quote.minOrderQty、没有 quote.moq 的夹具/调用方）；
    // 采购量低于起订量时 quote 为 null，起订量在 res.moq 上（supply-join 单独带出来的）。
    moq: num(res?.quote?.moq ?? res?.moq ?? res?.quote?.minOrderQty),
    offerId: res?.quote?.productId ?? null,
    offerTitle: res?.quote?.title ?? null,
    offerUrl: res?.quote?.url ?? null,
    priceBasis: res?.quote?.priceBasis ?? null,
    supplyMatch: res?.supplyMatch ?? null,
    missing: Array.isArray(res?.missing) ? res.missing : [],
    // costCaveats：调用方塞在 product 上的"这笔账用了哪些人工假设"（重量 / 履约费 / 退货率），要跟着行走到报告里
    caveats: [
      ...(Array.isArray(res?.caveats) ? res.caveats : []),
      ...(Array.isArray(product?.costCaveats) ? product.costCaveats : []),
    ],
    log: Array.isArray(res?.log) ? res.log : [],
  };
}

/**
 * 跑一批：逐品调 join，单品失败隔离，额度耗尽立即停。
 * join 由调用方注入（生产 = joinSupply，测试 = 构造的假函数），所以本函数不发请求。
 *
 * @param {object} opts
 * @param {Array} opts.products 归一化 productRecord 数组
 * @param {Function} opts.join  ({asin, marketRec, keywordRec, product, quantity, maxOffers}) => Promise
 * @param {number} [opts.qty=60] 采购量
 * @param {number} [opts.maxOffers=2] 每品最多试几个 1688 候选（会被预算自适应下调）
 * @param {number|null} [opts.maxCalls=null] 本次额度上限（用于预判，不负责拦截——拦截在 budget.mjs）
 * @param {Function|null} [opts.getCalls=null] 返回已用调用次数的探针（生产 = () => budgetStats().calls）
 * @param {Function} [opts.onProgress] 进度回调
 */

/**
 * 跑一批：逐品调 join，单品失败隔离，额度耗尽立即停。
 * join 由调用方注入（生产 = joinSupply，测试 = 构造的假函数），所以本函数不发请求。
 *
 * @param {object} opts
 * @param {Array} opts.products 归一化 productRecord 数组
 * @param {Function} opts.join  ({asin, marketRec, keywordRec, product, quantity, maxOffers}) => Promise
 * @param {number} [opts.qty=60] 采购量
 * @param {number} [opts.maxOffers=2] 每品最多试几个 1688 候选（会被预算自适应下调）
 * @param {number|null} [opts.maxCalls=null] 本次额度上限（用于预判，不负责拦截——拦截在 budget.mjs）
 * @param {Function|null} [opts.getCalls=null] 返回已用调用次数的探针（生产 = () => budgetStats().calls）
 * @param {Function} [opts.onProgress] 进度回调
 */
export async function runBatch({
  products = [],
  join,
  marketRec = null,
  keywordRec = null,
  qty = 60,
  maxOffers = 2,
  maxCalls = null,
  getCalls = null,
  onProgress = () => {},
} = {}) {
  if (typeof join !== 'function') throw new Error('runBatch 需要注入 join（生产环境用 joinSupply）');
  const rows = [];
  let stoppedBy = null;
  const list = Array.isArray(products) ? products : [];

  for (let i = 0; i < list.length; i++) {
    const product = list[i] ?? {};
    const asin = String(product.id ?? product.asin ?? '').trim();
    const title = product.title ?? null;
    const remainingProducts = list.length - i;
    const callsUsed = typeof getCalls === 'function' ? toNum(getCalls()) : null;
    const remainingCalls = maxCalls !== null && callsUsed !== null ? Math.max(0, toNum(maxCalls) - callsUsed) : null;
    const offerBudget =
      remainingCalls === null ? maxOffers : chooseMaxOffers({remainingCalls, remainingProducts, preferred: maxOffers});

    if (!asin) {
      rows.push({asin: '(缺少 ASIN)', title, status: 'failed', error: '产品记录缺 ASIN，无法串联供应链'});
      continue;
    }
    if (remainingCalls !== null && remainingCalls < 3) {
      rows.push({
        asin,
        title,
        status: 'skipped',
        reason: `额度只剩 ${remainingCalls} 次，不足 3 次/品（content+图搜+1 次报价）`,
      });
      onProgress({index: i, total: list.length, asin, action: 'skipped-budget', remainingCalls});
      continue;
    }
    if (offerBudget === 0) {
      rows.push({
        asin,
        title,
        status: 'skipped',
        reason: `额度不足以覆盖 3 次/品（剩 ${remainingCalls ?? '?'} 次 / ${remainingProducts} 品），未开跑`,
      });
      onProgress({index: i, total: list.length, asin, action: 'skipped-budget', remainingCalls});
      continue;
    }

    onProgress({index: i, total: list.length, asin, action: 'start', maxOffers: offerBudget, remainingCalls});
    try {
      const res = await join({
        asin,
        marketRec,
        keywordRec,
        product,
        quantity: qty,
        maxOffers: offerBudget,
        // 单品实测重量（product_detail 的 weight_g）优先：1688 报价常缺重量，缺了就核不出到岸成本
        ...(product?.weightKg ? {weightKg: product.weightKg} : {}),
        // 包装尺寸：头程按计费重、FBA 按体积重都靠它
        ...(product?.dimsCm ? {dimsCm: product.dimsCm} : {}),
        // 税号分层关税（调用方显式给才传，避免默认 0 被当免税）
        ...(product?.duty ? {duty: product.duty} : {}),
        // 退货率（2026-12-01）：非亚马逊平台不给退货率，调用方显式给才传，且带来源说明
        ...(product?.returnRate !== undefined && product?.returnRate !== null
          ? {returnRate: product.returnRate, returnRateSource: product.returnRateSource ?? null}
          : {}),
        // 履约费的人工假设（2026-12-08）：平台没有核实过的履约费率时，卖家给的一个数（美元/单，整包口径）
        ...(product?.fulfillmentUsd !== undefined && product?.fulfillmentUsd !== null
          ? {fulfillmentUsd: product.fulfillmentUsd}
          : {}),
      });
      const row = rowFromSupply({asin, product, res});
      rows.push(row);
      onProgress({
        index: i,
        total: list.length,
        asin,
        action: 'done',
        marginPct: row.marginPct,
        impliedAcosPct: row.impliedAcosPct,
      });
    } catch (err) {
      const isBudget = err instanceof BudgetExceeded || err?.name === 'BudgetExceeded';
      if (isBudget) {
        stoppedBy = 'budget';
        rows.push({asin, title, status: 'skipped', reason: `额度上限触发：${String(err?.message ?? err)}`});
        for (let j = i + 1; j < list.length; j++) {
          const p = list[j] ?? {};
          rows.push({
            asin: String(p.id ?? p.asin ?? '(缺少 ASIN)'),
            title: p.title ?? null,
            status: 'skipped',
            reason: '预算已耗尽，未开跑（不是失败，不许算进三类分母）',
          });
        }
        onProgress({index: i, total: list.length, asin, action: 'budget-stop'});
        break;
      }
      rows.push({asin, title, status: 'failed', error: String(err?.message ?? err)});
      onProgress({index: i, total: list.length, asin, action: 'failed', error: String(err?.message ?? err)});
    }
  }

  return {
    rows,
    stoppedBy,
    failures: rows
      .filter((r) => r.status === 'failed')
      .map((r) => ({asin: r.asin, title: r.title ?? null, error: r.error ?? '未知错误'})),
    skipped: rows
      .filter((r) => r.status === 'skipped')
      .map((r) => ({asin: r.asin, title: r.title ?? null, reason: r.reason ?? '未说明原因'})),
  };
}
