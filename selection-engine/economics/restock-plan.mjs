// restock-plan.mjs — 备货与资金计划（纯函数）：首批拿多少、压多少钱、几件回本、什么时候补/停。
//
// 公式来自公司已发布的推文《今年旺季，你的货备对了吗？》（摘录在 series/amazon/refs/heisui-article/formulas.md）：
//   数量下限 = 日均销量 × 备货周期 + 安全库存；数量上限 = 库存资金预算 ÷ 单件成本
//   备货周期 = 生产周期 + 头程运输（+ 清关/入仓/上架，没数据不计并写明）
//   补货量   = 日均销量 × 补货周期 + 安全库存 − 当前总库存
//   三条预警线：可售 < 14 天日均 = 断货预警；< 7 天 = 紧急断货；实际消化低于预测 20% = 滞销
// 纪律：缺输入就缺输出（null + missing），不拿 0 顶；每个默认值带来源；三情景只是乘数，不是预测。
const round = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const DAYS_PER_MONTH = 30;

/** 物流时效（天）：公司推文配图口径 */
export const LOGISTICS_DAYS = {
  海运快船: {low: 15, high: 23, note: '美森/以星，核心爆款主力库存'},
  海运普船: {low: 25, high: 45, note: '大件低货值基础库存'},
  空派专线: {low: 7, high: 15, note: '小批量紧急补货'},
  商业快递: {low: 3, high: 7, note: '断货救急，成本最高'},
};

/** 默认值：每条都写清来源，调用方可覆盖 */
export const RESTOCK_DEFAULTS = {
  daysPerMonth: DAYS_PER_MONTH,
  safetyDays: {value: 10, source: 'config', basis: '公司推文：安全天数通常按 7–15 天，这里取中位 10'},
  stockoutWarnDays: {value: 14, source: 'official', basis: '公司推文：FBA 可售库存低于 14 天日均销量'},
  urgentStockoutDays: {value: 7, source: 'official', basis: '公司推文：FBA 可售库存低于 7 天日均销量'},
  slowMoverDropPct: {value: 20, source: 'official', basis: '公司推文：实际消化低于预测 20% 启动清仓'},
  scenarios: [
    {name: '保守', multiplier: 0.5},
    {name: '基准', multiplier: 1},
    {name: '乐观', multiplier: 1.5},
  ],
  scenarioNote: '三情景是"日均销量 × 乘数"的敏感性测算（我们设的乘数），不是预测',
  horizonDays: 90,
};

/**
 * 预警线：可售库存对应多少天、落在哪一档。
 * @param {{onHand:number|null, dailySales:number|null}} p
 */
export function stockLines({onHand = null, dailySales = null, defaults = RESTOCK_DEFAULTS} = {}) {
  const d = num(dailySales);
  const stock = num(onHand);
  if (d === 0)
    return {ok: false, zeroDemand: true, dailySales: 0, missing: [], note: '月销为 0（已知零需求），不设断货预警线'};
  if (d === null || d < 0) return {ok: false, missing: ['dailySales'], note: '没有日均销量，算不出预警线'};
  const warnQty = round(d * defaults.stockoutWarnDays.value, 0);
  const urgentQty = round(d * defaults.urgentStockoutDays.value, 0);
  const base = {
    ok: true,
    dailySales: round(d, 2),
    warn: {
      days: defaults.stockoutWarnDays.value,
      qty: warnQty,
      source: defaults.stockoutWarnDays.source,
      basis: defaults.stockoutWarnDays.basis,
    },
    urgent: {
      days: defaults.urgentStockoutDays.value,
      qty: urgentQty,
      source: defaults.urgentStockoutDays.source,
      basis: defaults.urgentStockoutDays.basis,
    },
    slowMover: {
      dropPct: defaults.slowMoverDropPct.value,
      source: defaults.slowMoverDropPct.source,
      basis: defaults.slowMoverDropPct.basis,
    },
  };
  if (stock === null) return {...base, onHand: null, daysOfCover: null, status: 'unknown'};
  const days = round(stock / d, 1);
  return {
    ...base,
    onHand: stock,
    daysOfCover: days,
    status: stock < urgentQty ? 'urgent' : stock < warnQty ? 'warn' : 'ok',
  };
}

/**
 * 备货计划。
 * @param {object} p
 * @param {number} [p.monthlySales]        日均销量的来源：完整月均值（不是本月至今）
 * @param {number} [p.targetDailySales]    显式给目标日均（新手测款常见），给了就不看 monthlySales
 * @param {number} [p.unitLandedCost]      单件到岸成本（采购+头程+关税等把货送到仓的全部费用），币种同 currency
 * @param {number} [p.budget]              库存资金预算（同币种）
 * @param {number} [p.productionDays=0]    生产周期（现货采购按 0）
 * @param {keyof LOGISTICS_DAYS} [p.logistics='海运普船']
 * @param {number} [p.safetyDays]          覆盖默认安全天数
 * @param {number} [p.grossProfitPerUnit]  单件毛利（同币种），给了才算三情景
 * @param {number} [p.upfrontCost]         一次性投入（样品/拍摄/认证）
 * @param {'year-round'|'seasonal-traffic'|'seasonal-demand'|null} [p.nature] 常规品 / 流量型季节品 / 需求型季节品
 * @param {number} [p.onHand]              当前可售库存
 * @param {number} [p.inTransit]           在途库存
 * @param {boolean} [p.firstBatch]         首次下单。不给时：没给 onHand / inTransit 就当首批 → 往下限靠（卖不动压钱比断货伤）
 * @param {string} [p.profitBasis='毛利']   三情景里每件挣多少的口径名（调用方传"扣广告后"时要跟着改标签）
 */
export function planRestock(p = {}) {
  const d = RESTOCK_DEFAULTS;
  const missing = [];
  const warnings = [];
  const currency = p.currency ?? 'CNY';

  const {
    daily,
    zeroDemand,
    unitCost,
    logistics,
    productionDays,
    cycle,
    safetyDays,
    safetySource,
    firstBatch,
    safetyStock,
    qtyFloor,
    qtyCeiling,
  } = computeRestockDemand(p, d, missing, warnings);

  // ---- 建议量：常规品往上限靠，季节品往下限靠；下限超上限 = 按目标跑不通 ----
  const {feasible, recommend} = buildRestockRecommend({p, qtyFloor, qtyCeiling, zeroDemand, firstBatch});

  const qty = recommend?.qty ?? null;
  const capital =
    qty !== null && unitCost !== null
      ? {goods: round(qty * unitCost, 0), currency, note: '这批货全部滞销时压住的钱（库存资金预算的真正含义）'}
      : null;
  const daysOfCover = qty !== null && daily !== null && daily > 0 ? round(qty / daily, 0) : null;

  // ---- 补货点 ----
  const reorderPoint =
    daily !== null && daily > 0
      ? {
          low: round(daily * cycle.low, 0),
          high: round(daily * cycle.high, 0),
          safetyStock,
          basis: `补货量 = 日均 × 补货周期 + 安全库存 − 当前总库存；补货周期按备货周期（${cycle.low}–${cycle.high} 天）`,
        }
      : null;

  // ---- 三情景（90 天敏感性） ----
  const gross = num(p.grossProfitPerUnit);
  const upfront = num(p.upfrontCost) ?? 0;
  const scenarios = buildRestockScenarios({qty, daily, gross, upfront, unitCost, d});
  if (gross === null) missing.push('grossProfitPerUnit');
  // 三情景里"每件挣多少"用的是什么数：毛利，还是扣广告后（调用方给了 netProfitAfterAd 时）——标签跟着数走，不许混叫
  const profitBasis = String(p.profitBasis ?? '毛利');

  const lines = stockLines({onHand: p.onHand, dailySales: daily});

  const ok = qty !== null;
  return {
    ok,
    currency,
    dailySales: round(daily, 2),
    dailySalesBasis:
      num(p.targetDailySales) !== null
        ? '调用方给的目标日均'
        : num(p.monthlySales) !== null
          ? `完整月均值 ÷ ${d.daysPerMonth} 天`
          : null,
    cycle,
    logistics: {name: p.logistics ?? '海运普船', ...logistics, productionDays},
    safety: {
      days: safetyDays,
      stock: safetyStock,
      source: safetySource,
      basis: num(p.safetyDays) !== null ? '调用方指定' : d.safetyDays.basis,
    },
    qtyFloor,
    qtyCeiling,
    feasible,
    recommend,
    firstBatch,
    qty,
    capital,
    daysOfCover,
    reorderPoint,
    scenarios: scenarios ? {horizonDays: d.horizonDays, note: d.scenarioNote, profitBasis, rows: scenarios} : null,
    lines,
    missing,
    warnings,
    note: '数量下限/上限、预警线是公司推文口径；三情景乘数与 90 天窗口是我们设的参数，不是预测',
  };
}

function computeRestockDemand(p, d, missing, warnings) {
  const daily = num(p.targetDailySales) ?? (num(p.monthlySales) !== null ? num(p.monthlySales) / d.daysPerMonth : null);
  const zeroDemand = daily === 0;
  if (daily === null || daily < 0) missing.push('dailySales');

  const unitCost = num(p.unitLandedCost);
  if (unitCost === null || unitCost <= 0) missing.push('unitLandedCost');

  const logistics = LOGISTICS_DAYS[p.logistics ?? '海运普船'];
  if (!logistics) throw new Error(`logistics 只支持 ${Object.keys(LOGISTICS_DAYS).join(' / ')}，收到 ${p.logistics}`);
  const productionDays = num(p.productionDays) ?? 0;
  if (num(p.productionDays) === null) warnings.push('没给生产周期，按现货采购（0 天）算');
  const cycle = {low: productionDays + logistics.low, high: productionDays + logistics.high};
  const safetyDays = num(p.safetyDays) ?? d.safetyDays.value;
  const safetySource = num(p.safetyDays) !== null ? 'caller' : d.safetyDays.source;

  const budget = num(p.budget);
  const budgetOk = budget !== null && budget > 0;

  // ---- 首批还是补货（2026-12-02）：没给可售库存、也没给在途，就是这条链接第一次下单 ----
  // 这时的日均销量是照对标链接估的、不是自己卖出来的，首批压仓比断货伤（判据台账：青铜段位首批 100–200 件）。
  // 公司推文《备货公式》里"常规品往上限靠"说的是已经在卖、全年动销稳定的品补货，不适用于首批。
  // 2026-12-02 真跑踩到的：给了一条弹力带 $1,400 预算，程序建议首批 725 组、压 $1,398——新手链接还没卖过一件。
  const firstBatch =
    p.firstBatch === true || (p.firstBatch !== false && num(p.onHand) === null && num(p.inTransit) === null);

  // ---- 数量下限 / 上限 ----
  const safetyStock = daily !== null ? round(daily * safetyDays, 0) : null;
  const qtyFloor =
    daily !== null
      ? {low: round(daily * cycle.low + safetyStock, 0), high: round(daily * cycle.high + safetyStock, 0)}
      : null;
  const qtyCeiling = unitCost !== null && budgetOk ? Math.floor(budget / unitCost) : null;
  if (!budgetOk) missing.push('budget');
  if (daily === null) warnings.push('没有日均销量：下限算不出，只能按预算定上限');
  if (zeroDemand) warnings.push('月销为 0（已知零需求）：不按销量备货');

  return {
    daily,
    zeroDemand,
    unitCost,
    logistics,
    productionDays,
    cycle,
    safetyDays,
    safetySource,
    firstBatch,
    safetyStock,
    qtyFloor,
    qtyCeiling,
  };
}

function buildRestockRecommend({p, qtyFloor, qtyCeiling, zeroDemand, firstBatch}) {
  let feasible = null;
  let recommend = null;
  if (qtyFloor && qtyCeiling !== null) {
    feasible = qtyFloor.low <= qtyCeiling;
    const nature = p.nature ?? null;
    let side;
    if (zeroDemand) side = 'zero-demand';
    else if (!feasible) side = 'infeasible';
    else if (firstBatch) side = 'lower';
    else if (nature === 'seasonal-traffic') side = 'lower';
    else if (nature === 'seasonal-demand' || nature === 'year-round') side = 'upper';
    else side = 'budget-first';
    const pick = {
      'zero-demand': 0,
      infeasible: qtyCeiling,
      // 往下限靠：够覆盖最短备货周期 + 安全库存即可（能进这个分支说明下限 ≤ 上限）
      lower: Math.min(qtyFloor.low, qtyCeiling),
      upper: qtyCeiling,
      'budget-first': Math.min(Math.max(qtyFloor.low, 1), qtyCeiling),
    }[side];
    recommend = {
      qty: pick,
      side,
      firstBatch,
      basis:
        side === 'zero-demand'
          ? '月销为 0（已知零需求）：不按销量备货'
          : side === 'infeasible'
            ? `下限 ${qtyFloor.low} 件超过预算上限 ${qtyCeiling} 件：按这个日均目标跑不通，要降目标、换更快的物流或加预算`
            : side === 'lower' && firstBatch
              ? '首批往下限靠：你的链接还没卖过，日均是照对标链接估的，卖不动压钱比断货更伤；卖起来了再按"常规品往上限靠"补货'
              : side === 'lower'
                ? '流量型季节品往下限靠：窗口一过需求断崖，宁可断货不压仓'
                : side === 'upper'
                  ? `${nature === 'year-round' ? '常规品' : '需求型季节品'}往上限靠：断货的代价大于多备一点的成本`
                  : '没给品的性质：在预算内至少够覆盖一个备货周期下限',
    };
  } else if (qtyCeiling !== null) {
    recommend = {qty: qtyCeiling, side: 'budget-only', basis: '只能按预算定上限'};
  }
  return {feasible, recommend};
}

function buildRestockScenarios({qty, daily, gross, upfront, unitCost, d}) {
  return qty !== null && daily !== null && daily > 0 && gross !== null
    ? d.scenarios.map((s) => {
        const sold = Math.min(qty, Math.round(daily * s.multiplier * d.horizonDays));
        const leftover = qty - sold;
        return {
          name: s.name,
          multiplier: s.multiplier,
          dailySales: round(daily * s.multiplier, 2),
          sold,
          leftover,
          grossProfit: round(sold * gross, 0),
          netAfterUpfront: round(sold * gross - upfront, 0),
          leftoverCostLocked: round(leftover * unitCost, 0),
        };
      })
    : null;
}
