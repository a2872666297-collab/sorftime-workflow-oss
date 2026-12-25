// 从 flow.mjs 拆出的子模块（F-008 文件规模治理）：capital.mjs
import {round} from '../rules.mjs';
import {normalizeStage} from '../selected-ledger.mjs';
import {planAction} from '../lifecycle.mjs';
import {candidateSignals} from '../signals.mjs';
import {capitalCycle} from '../../../economics/capital-cycle.mjs';
import * as LIFECYCLE_RULES from '../../../knowledge/lifecycle-rules.mjs';

export const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * 首单资金占用：只喂手上真有的数，缺的让 capital-cycle 自己写"算不出 / 未计"。
 *
 * ⚠️ 单位（2026-11-30 与 capital-cycle 对齐）：econ.landedCost 是**整包价**（itemsPerPackage 件一包），
 * 而 settings.qty 是 1688 散件数。两者直接相乘会把首单占用放大 itemsPerPackage 倍（静默错）。
 * 所以首批数量传**整包数**（econ.packagesWanted，或 floor(qty ÷ itemsPerPackage)），与到岸成本同单位。
 *
 * 单件净利口径同 economics/unit-economics.mjs：净利 = 毛利 − 广告费；
 * 广告费是按主词 CPC ÷ 购买转化率推的每单花费，不是本品实测 ACOS。缺一个就不给（不拿毛利顶净利）。
 * 非美元站不出 netProfitPerUnit：capital-cycle 全按 USD 出数，币种错位比缺数更糟。
 */
export function capitalOf(c, {settings, cycle = capitalCycle, currency = null} = {}) {
  if (typeof cycle !== 'function') return null;
  const gross = numOrNull(c?.econ?.grossProfit);
  const ad = numOrNull(c?.econ?.adCostPerOrder);
  // 币种已知且不是美元 → 不给净利，让回本周期写"算不出"，而不是拿本地币种数字当美元
  // 2026-12-01：以前没传币种时 fail-open 当美元用（typeof undefined !== 'string' 直接放行），
  // 少传一个参数就能静默算出一个"像真的"净利。现在只有明确的 USD 才算。
  // 同一天补：非美元站只要把售价折成美元（priceUsd），就回到同一单位，可以算——折算口径写在报告里。
  const priceUsd = numOrNull(c?.priceUsd);
  const currencyOk = currency === 'USD' || priceUsd !== null;
  const netProfitPerUnit = currencyOk && gross !== null && ad !== null ? round(gross - ad, 2) : null;
  const qty = Number.isInteger(settings?.qty) ? settings.qty : null;
  const perPackage = Number.isInteger(c?.itemsPerPackage) && c.itemsPerPackage > 0 ? c.itemsPerPackage : null;
  const packages =
    Number.isInteger(c?.packagesWanted) && c.packagesWanted > 0
      ? c.packagesWanted
      : perPackage !== null && qty !== null
        ? Math.max(1, Math.floor(qty / perPackage))
        : null;
  // 月销口径：mercado 给的是"上架以来累计销量"、ali1688 没有月销概念——这两个平台不给月销
  const platform = String(settings?.platform ?? '').toLowerCase();
  const monthlyUnits = ['mercado', 'ali1688'].includes(platform) ? null : numOrNull(c?.salesMonthly);
  try {
    return cycle({
      unitCost: numOrNull(c?.econ?.landedCost),
      firstOrderQty:
        packages === null
          ? null
          : {
              value: packages,
              source: c?.packagesWanted > 0 ? 'select.econ.packagesWanted' : 'select.settings.qty ÷ itemsPerPackage',
              basis: '整包数（与到岸成本同单位）：floor(--qty ÷ 每包件数)',
            },
      price: priceUsd ?? numOrNull(c?.price),
      netProfitPerUnit,
      monthlyUnits,
    });
  } catch {
    // capitalCycle 是纯函数，正常不抛；真抛了也不能拖垮整轮——capital 写 null，报告照样出
    return null;
  }
}

/** 台账只存资金摘要（给下一轮组合视图复算用），不存整份 econ */
export function capitalSummary(capital) {
  if (!capital || typeof capital !== 'object') return null;
  return {
    cashRequiredUsd: numOrNull(capital.cashRequiredUsd),
    paybackMonths: numOrNull(capital.paybackMonths),
    cashCycleDays: numOrNull(capital.cashCycleDays),
  };
}

/**
 * 一条候选 → 生命周期字段（纯函数，可单测）。
 * @param {object} row 候选行（picklist / candidates / 台账合成行）
 * @param {object|null} entry 台账里这个品的最新一行；null = 新候选
 * @param {{rules?: object, today?: string, settings?: object, currency?: string|null}} opts
 */
export function opsFields(row, entry, {rules = LIFECYCLE_RULES, today, settings, currency = null} = {}) {
  const capital = capitalOf(row, {settings, currency});
  const signals = candidateSignals(row, {today, ledgerEntry: entry});
  // 选品轮是"提案"：只有组合视图（--portfolio）真的判过试销/加注的品才沿用台账阶段；
  // 其余（含选品轮自己写的旧阶段、候选、清退）都按候选重新提，动作=上新。
  // 清退记录仍留在台账里，供审计，不被覆盖。
  const decided = entry?.source === 'portfolio';
  const entryStage = entry ? normalizeStage(entry.stage) : null;
  const staging = entry
    ? decided && (entryStage === 'trial' || entryStage === 'scale')
      ? entry
      : {...entry, stage: 'candidate'}
    : null;
  const plan = planAction({entry: staging, signals: signals.values, rules, today});
  // 没达到试水线的品，动作写"观察 + 原因"，不写"上新"——不能一边推荐一边说别碰。
  // 待核的品同理（2026-12-03 夜）：报告不能一边写"重量没采到，判不了"，一边把它算进"这周上新 12 个"。
  // 只有判定是"可做 / 擦线"的才写"上新"；没写判定的行（老调用方）照旧
  const pendingVerdict = String(row?.verdict ?? '') === '待核';
  const action =
    plan.action.kind === 'new' && row?.trial?.ready === false
      ? {kind: 'watch', reason: `没进试水：${row.trial.reason}`}
      : plan.action.kind === 'new' && pendingVerdict
        ? {kind: 'watch', reason: `待核${row?.pending?.length ? `：${row.pending[0]}` : '，核完再上'}`}
        : plan.action;
  return {
    stage: plan.stage,
    layer: plan.layer,
    action,
    exitRules: plan.exitRules,
    validUntil: plan.validUntil,
    nextReview: plan.nextReview,
    capital,
  };
}

/**
 * 能不能进"这次就试"的清单（2026-11-30）：精铺一次出 15 个，就不能把打不正、算不出账的也塞进去。
 * 条件只有三条，全是硬条件：到岸成本算出来、毛利为正、广告余量 ≥0。
 * 不满足的品不是"判死刑"，是不进这一批——单列原因，下一轮还能再看。
 * @returns {{ready: boolean, reason: string|null}}
 */
export function trialReadiness(c, {strictTrend = false, adsKnown = true} = {}) {
  // 2026-12-02 面向千万卖家校准：
  // 以前要求"近 3 个月必须正增长 >0 且基数 ≥30"，结果把全年常青稳销品（波动 -10%~+5%）
  // 和新起量黑马（上架不足 4 个月）全毙了，旺季只剩圣诞饰品。
  // 现在只拦截明确塌方式暴跌（≤-30% 且基数 ≥30）或类目腰斩退潮；
  // 稳销微调、新品基数小、走势未取到的品，只要到岸成本/毛利/广告过线照常放行，把风险写进 caution。
  // --trend-gate=strict 恢复 2026-12-01 的"在涨才做"老规则（要追趋势款的卖家可以选它）。
  const cautions = [];
  const t = c?.trend;
  const growth = Number(t?.growthPct);
  const prior = Number(t?.priorAvg);
  if (!t || t.growthPct === null || t.growthPct === undefined || !Number.isFinite(growth)) {
    if (strictTrend)
      return {ready: false, reason: t?.note ? `走势判不了（${String(t.note).slice(0, 40)}）` : '走势没取到，判不了'};
    cautions.push(t?.note ? `走势待核（${String(t.note).slice(0, 32)}）` : '走势未取到，建议小批先测');
  } else if (Number.isFinite(prior) && prior >= 30 && growth <= -30) {
    return {ready: false, reason: `近 3 个月大幅下滑（${round(growth, 1)}%，前 3 月均 ${Math.round(prior)} 件）`};
  } else if (!Number.isFinite(prior) || prior < 30) {
    if (strictTrend)
      return {
        ready: false,
        reason: `基数太小判不了（前 3 个月月均 ${Number.isFinite(prior) ? Math.round(prior) : '缺'} 件）`,
      };
    cautions.push(`基数较小（前 3 月均 ${Number.isFinite(prior) ? Math.round(prior) : '缺'} 件），建议小批测款`);
  } else if (growth <= 0) {
    if (strictTrend) return {ready: false, reason: `近 3 个月在走平/下滑（${round(growth, 1)}%）`};
    cautions.push(`近 3 个月平稳/微调（${round(growth, 1)}%），属稳销款而非高增长趋势款`);
  }
  // 类目整体在腰斩退潮时，个别品逆势上涨多半是清货/刷单，不进主力
  const mt = c?.marketTrend;
  if (mt && mt.severe) return {ready: false, reason: `类目在退潮（3 个月 ${round(mt.pct, 1)}%）`};
  const e = c?.econ;
  // Temu 全托管供货价账（2026-12-09）：账没算成时说清缺什么，别写成笼统的"到岸成本算不出"；负佣金的品不进这一批
  if (e?.temu && !e.temu.ok) return {ready: false, reason: `供货价账算不出（缺${(e.temu.missing ?? []).join('、')}）`};
  if (e?.temu?.negativeSettlement) return {ready: false, reason: '负佣金：平台扣点比供货价高，卖一单倒贴'};
  if (!e || e.status !== 'ok' || e.landedCost === null || e.landedCost === undefined)
    return {ready: false, reason: '到岸成本算不出'};
  if (e.marginPct === null || e.marginPct === undefined) return {ready: false, reason: '毛利算不出'};
  if (e.marginPct <= 0) return {ready: false, reason: `毛利为负（${round(e.marginPct, 1)}%）`};
  if (e.gapPt === null || e.gapPt === undefined) {
    // 2026-12-08：沃尔玛 / TikTok / Shopee / Temu 的接口不给点击价与购买转化率，广告余量永远算不出来。
    // 以前因此整批判不了进不了"这次就试"——可这是平台没数据，不是品不行。现在改成放行 + 提醒：
    // 这份账没扣广告费，广告要靠上架后实测（想先估，加 --assume-ad-share 给个占比）。
    // 全托管没有广告（流量由平台分配）：不提醒"上架后实测广告"
    if (c?.econ?.temu) {
      cautions.push('全托管没有广告：流量由平台分配，这份账不扣广告费');
      return {ready: true, caution: cautions.length ? cautions.join('；') : null};
    }
    if (!adsKnown) {
      cautions.push('广告余量判不了（这个平台不给点击价 / 转化率）：账里没扣广告费，广告要靠上架后实测');
      return {ready: true, caution: cautions.length ? cautions.join('；') : null};
    }
    return {ready: false, reason: '广告可投性判不了'};
  }
  // 余量 ≤ -5pt 才是"打不正"（与分析器 classifyAdViability 同一条线）；-5~0 属"勉强"，
  // 可以小试但要盯 ACOS，不能直接踢出这一批。
  if (e.gapPt <= -5) return {ready: false, reason: `广告打不正（余量 ${round(e.gapPt, 1)}pt）`};
  if (e.gapPt < 0) cautions.push(`广告勉强打平（余量 ${round(e.gapPt, 1)}pt），试的时候盯紧 ACOS`);
  return {ready: true, caution: cautions.length ? cautions.join('；') : null};
}
