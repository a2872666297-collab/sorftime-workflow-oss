// signals.mjs — 候选行 → 运营循环认的七个信号 + 三个分层输入（纯函数，不取数）。
//
// 契约见 docs/ops-loop-contract.md「信号口径」。这个文件只做**映射**，不做判断、不补数：
//   1) 有就填、没有就 null——补 0 会被清退线当成"确实 0 天没出单"误砍，猜一个会被当成真实结论；
//   2) 每个填了的信号都带口径（caliber），报告要能说清它从哪来（退货率是**类目级**，不是本品）；
//   3) 只认契约里的七个信号 + 三个分层输入（daysListed / monthlyUnits / monthlyProfitUsd），
//      别的指标不往 values 里塞——lifecycle.normalizeSignals 会把不认识的键丢掉，塞了也白塞。
//
// 职责：台账、候选、组合视图三条路都要把"手上这行数"翻译成同一套信号。
// 翻译口径只写在这里，别在 flow 里再抄一遍——抄第二遍就会和第一遍不一致。
import {excludeCategory, round} from './rules.mjs';
import {daysBetween} from './lifecycle.mjs';

/** 七个信号 + 三个分层输入，顺序固定（missing 的排列也跟着固定，测试好对） */
export const SIGNAL_KEYS = Object.freeze([
  'daysWithoutSale',
  'returnRatePct',
  'adSharePct',
  'inventoryTurnDays',
  'star',
  'salesDropPct',
  'complianceFlag',
  'daysListed',
  'monthlyUnits',
  'monthlyProfitUsd',
]);

/** 只认数字，不认数字字符串、布尔、NaN：接口回来的字符串先由各平台适配器归一，这里不替它猜 */
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * 类目禁区（危险品/需认证/儿童等）→ 禁区名；判不了返回 null。
 * 复用 rules.excludeCategory 的 REGULATED 词表（含宠物玩具豁免），只取"属XX"这一类原因——
 * 共识黑名单（黑五类）是另一个口径，不在这里当合规信号。
 */
function dangerousCategory(c) {
  if (typeof c?.regulated === 'string' && c.regulated) return c.regulated;
  const name =
    typeof c?.reportName === 'string' && c.reportName ? c.reportName : typeof c?.market === 'string' ? c.market : '';
  if (!name) return null;
  const hit = excludeCategory({name}).reasons.find((r) => r.startsWith('属'));
  return hit ? hit.slice(1) : null;
}

/**
 * 合规信号：专利/图搜高风险、停止条件含"侵权"、或本身落在禁区类目 → true；
 * 复检已查但没命中高风险 → false；**根本没查过 → null**（没查不等于没问题）。
 * @returns {{value: boolean, caliber: string}|null}
 */
function complianceSignal(c) {
  const patentHigh = c?.patent?.riskLevel === 'high';
  const imageHigh = c?.patentImage?.riskLevel === 'high';
  const stopIp = (c?.decision?.stop ?? []).some((s) => String(s).includes('侵权'));
  if (patentHigh || imageHigh || stopIp) {
    return {value: true, caliber: '复检：专利/外观图搜高风险，或停止条件含"侵权"'};
  }
  const danger = dangerousCategory(c);
  if (danger) return {value: true, caliber: `禁区类目：${danger}`};
  const checked = c?.patent != null || c?.patentImage != null;
  if (checked) return {value: false, caliber: '复检已查：专利/外观图搜未命中高风险'};
  return null;
}

/**
 * 一行候选 → {values, caliber, missing}。
 *
 * @param {object} c 候选行（report.picklist 的元素 / report.candidates 的元素 / 组合视图的台账行）
 * @param {{today?: string, ledgerEntry?: object|null}} [opts]
 *   today        'YYYY-MM-DD'（上海时区跑批日）；不传就不算 daysWithoutSale（不猜"今天"）
 *   ledgerEntry  台账里这个品的最新一行（要有 firstDay：首日决定"多久没出单"）
 * @returns {{values: Record<string, number|boolean|null>, caliber: Record<string, string>, missing: string[]}}
 */
export function candidateSignals(c, {today, ledgerEntry} = {}) {
  const row = c ?? {};
  const entry = ledgerEntry ?? row.ledgerEntry ?? null;
  const values = Object.fromEntries(SIGNAL_KEYS.map((k) => [k, null]));
  const caliber = {};
  const set = (key, value, why) => {
    values[key] = value;
    if (why) caliber[key] = why;
  };

  // 评分：商品行原值
  const star = num(row.star);
  if (star !== null) set('star', star, '商品行评分');

  // 广告费占售价（%）：每单广告费 ÷ 售价 × 100。
  // 深挖算账行上有 adCostPerOrder；没深挖的清单行上只有品级判定算出的 adShare（同一条公式，
  // 已四舍五入到千分位），两种都认——不拿其中一个去猜另一个。
  const price = num(row.price);
  const adCost = num(row.econ?.adCostPerOrder);
  const adShare = num(row.adShare);
  if (price !== null && price > 0 && adCost !== null) {
    set('adSharePct', round((adCost / price) * 100, 2), '算账：每单广告费 ÷ 售价 × 100');
  } else if (price !== null && price > 0 && adShare !== null) {
    set('adSharePct', round(adShare * 100, 2), '品级判定：每单广告费 ÷ 售价（已四舍五入到千分位）× 100');
  }

  // 退货率（%）：这是**类目级**退货率（类目大盘），不是本品实测；caliber 里必须写清
  const rr = num(row.returnRate);
  if (rr !== null) set('returnRatePct', rr, '类目');

  // 销量跌幅（%）：负 = 跌。优先日销快照（月销快照变化，窗口 14 天），没有就退月序列（近 3 月 vs 前 3 月）
  const snapPct = num(row.salesTrend?.pct);
  const growthPct = num(row.trend?.growthPct);
  if (snapPct !== null) set('salesDropPct', snapPct, '日销快照：月销快照窗口期变化（负 = 跌），不是当天销量');
  else if (growthPct !== null) set('salesDropPct', growthPct, '月序列：近 3 个完整月 vs 前 3 个完整月（负 = 跌）');

  // 多久没出单：有销量的品本月一定出过单，按 0 天记（否则"60 天无销量"这类清退线会一直处于
  // "缺数据"，把所有在卖的品都卡成观察）；月销确实是 0 且知道台账首日时，按首日到今天算。
  const units = num(row.salesMonthly);
  if (units !== null) set('monthlyUnits', units, '商品行月销（完整月口径）');
  if (units !== null && units > 0) {
    set('daysWithoutSale', 0, '本月有销量：不可能处于"长期无单"，按 0 天记');
  } else if (units === 0 && typeof today === 'string' && today) {
    const days = typeof entry?.firstDay === 'string' && entry.firstDay ? daysBetween(entry.firstDay, today) : null;
    if (days !== null && days >= 0)
      set('daysWithoutSale', days, `台账首日 ${String(entry.firstDay).slice(0, 10)} → ${today}`);
  }

  // 库存周转天数：要等补货计划（economics/restock-plan.mjs）算，这里不编，保持 null
  // （values.inventoryTurnDays 默认就是 null，不写任何值）

  // 合规：见 complianceSignal（没查过 = null）
  const compliance = complianceSignal(row);
  if (compliance) set('complianceFlag', compliance.value, compliance.caliber);

  // 分层输入：上架天数按"上架月数 × 30"折算（是折算，不是实际在架天数，caliber 要写出来）
  const ageMonths = num(row.ageMonths);
  if (ageMonths !== null && ageMonths >= 0)
    set('daysListed', Math.round(ageMonths * 30), '上架月数 × 30（折算值，不是实际在架天数）');

  // 月利润（USD）：单件毛利 × 月销；两个都要有，缺一个就 null
  const grossProfit = num(row.econ?.grossProfit);
  if (grossProfit !== null && units !== null) {
    set('monthlyProfitUsd', round(grossProfit * units, 2), '算账：单件毛利 × 月销（毛利，不是净利）');
  }

  const missing = SIGNAL_KEYS.filter((k) => values[k] === null);
  return {values, caliber, missing};
}

/**
 * 台账行 → 信号（组合视图用）。
 * 台账只存结论不存原始指标，所以这里只认台账里真有的字段：走势由调用方现取（adapter.getTrend），
 * 别的指标给不出就是 null——不拿"上一轮判定"反推信号。
 *
 * @param {object} entry 台账里这个品的最新一行
 * @param {{today?: string, firstDay?: string|null, trend?: object|null}} [opts]
 */
export function ledgerSignals(entry, {today, firstDay, trend} = {}) {
  const row = {
    id: entry?.id,
    title: entry?.title,
    market: entry?.market,
    star: entry?.star ?? null,
    price: entry?.price ?? null,
    returnRate: entry?.returnRate ?? null,
    salesMonthly: entry?.salesMonthly ?? null,
    adShare: entry?.adShare ?? null,
    ageMonths: entry?.ageMonths ?? null,
    trend: trend ?? null,
    econ: entry?.econ ?? null,
    patent: entry?.patent ?? null,
    patentImage: entry?.patentImage ?? null,
    decision: entry?.decision ?? null,
  };
  return candidateSignals(row, {today, ledgerEntry: {firstDay: firstDay ?? entry?.day ?? null}});
}
