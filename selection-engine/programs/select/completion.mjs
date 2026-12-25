// programs/select/completion.mjs — 本轮"跑完没跑完"的唯一判据（2026-12-01）
import {usdOf} from '../../economics/config.mjs';
//
// 职责：这段逻辑原来写死在 select.mjs 里，只认一条原因"深挖没跑完"。
// 但分档为空的真实原因有三种，读起来差别巨大：
//   ① 撞到调用上限        → 我们的问题，换预算重跑就能有结论
//   ② 站点币种不是美元    → 仓位限制：售价、到岸成本、毛利不在同一币种，分档永远算不出
//   ③ 接口不给重量/尺寸    → 仓位限制：头程运费 → 到岸成本 → 毛利 一路断，分档永远算不出
// ②③ 被写成"深挖没跑完"时，读者会以为重跑一次就有结论——这跟"把没数据读成没问题"是同一类错。
// 所以判据分开：truncated（可重跑解决）vs blocked（重跑也一样）。

/** 算账缺字段的人话名字（只翻常用的几个，其余原样印出来，不编） */ const MISSING_LABELS = {
  fulfillmentFee: '平台履约费',
  wfsFee: 'WFS 履约费',
  cpc: '关键词 CPC',
  purchaseCvrPct: '购买转化率',
  returnRate: '类目退货率',
  targetAcosPct: '目标 ACOS',
  targetDailyProfit: '目标日利润',
  projectedDailySales: '预估日销',
  salePrice: '售价',
  weightKg: '重量',
};

/**
 * @param {object} o
 * @param {object} o.settings 运行设置（spread / mode） * @param {object} o.report   runFlow 的产出（trialPlan / candidates）
 * @param {object} o.adapter  适配器（currency）
 * @param {number} [o.calls]  已用调用
 * @param {number} [o.maxCalls] 调用上限；0 表示不限
 * @returns {{status:'complete'|'partial', reasons:string[], blocked:string[], calls:number, maxCalls:number}}
 */
export function completionOf({settings = {}, report = {}, adapter = {}, calls = 0, maxCalls = 0} = {}) {
  const reasons = [];
  const blocked = [];
  if (maxCalls > 0 && calls >= maxCalls) reasons.push(`撞到调用上限 ${maxCalls} 次，后面的步骤被截断`);

  const plan = report.trialPlan ?? {};
  const tiersEmpty =
    !(Array.isArray(plan.main) && plan.main.length) && !(Array.isArray(plan.trial) && plan.trial.length);
  if (settings.spread && tiersEmpty) {
    const currency = adapter.currency ?? null;
    const econCands = (report.candidates ?? []).filter((c) => c && c.econ);
    const noWeight = econCands.filter((c) => c.weightKg === null || c.weightKg === undefined).length;
    if (currency && currency !== 'USD' && !usdOf(1, currency).ok) {
      blocked.push(
        `站点币种是 ${currency}、汇率表里没有它：售价（${currency}）与到岸成本（美元）不在同一单位，毛利、gapPt、分档都算不出来。重跑也一样——这是仓位限制，不是"没有好品"。补汇率在 economics/config.mjs 的 fx.usdPer。`,
      );
    } else if (econCands.length > 0 && noWeight > 0) {
      blocked.push(
        `深挖的 ${econCands.length} 个品里有 ${noWeight} 个拿不到重量/尺寸：头程运费→到岸成本→毛利一路断，分档算不出来。重跑也一样——这是接口不给数据，不是"没有好品"。`,
      );
    } else if (econCands.length > 0) {
      // 有重量、币种也对，还要分清"算了但余量不够"和"根本没算出余量"。
      // 2026-12-01 实测：沃尔玛首轮就是后者（履约费回 0、没有 CPC → 毛利与 gapPt 全空），
      // 却被这句"余量不够"盖住了——把"没算出来"写成"算出来但不够格"，是另一种粉饰。
      const gapKnown = econCands.filter((c) => Number.isFinite(c?.econ?.gapPt)).length;
      if (gapKnown > 0) {
        blocked.push('毛利已算出但没有品过主力/试款线：余量不够，不是没算——明细见分层表与"为什么没进档"。');
      } else {
        const tally = new Map();
        for (const c of econCands) for (const k of c?.econ?.missing ?? []) tally.set(k, (tally.get(k) ?? 0) + 1);
        const top = [...tally.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([k]) => MISSING_LABELS[k] ?? k);
        blocked.push(
          `毛利与 gapPt 一个都没算出来（${econCands.length} 个品）${top.length ? `，最常缺的是：${top.join('、')}` : ''}。这是接口没给算账要的字段，分档自然为空——不是"没有好品"。`,
        );
      }
    } else {
      reasons.push('深挖没跑完，主力/试款还没算出来（不是"没有好品"）');
    }
  }

  return {
    status: reasons.length ? 'partial' : 'complete',
    reasons,
    blocked,
    calls,
    maxCalls,
  };
}
