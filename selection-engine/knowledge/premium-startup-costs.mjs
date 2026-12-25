// knowledge/premium-startup-costs.mjs — 精品三档的启动成本区间（2026-12-01）
//
// 为什么需要它：卖家往往**不知道自己有多少钱可投**，逼他填数字就是逼他编。
// 正确做法是反过来——把"这个品要多少钱、多久、要什么资质"算出来给他看，
// 他只回答一个问题：这个数我扛不扛得住。
//
// 三档的定义：
//   轻档（现货改造）  贴牌 / 改包装 / 组合装 / 加配件——不开模、不认证，几千块就能试
//   中档（小改款）    改颜色/尺寸/结构，用工厂现成模或小修模
//   重档（真私模）    开模 + 认证 + 品牌，最贵最慢，也最像"精品"
//
// 参考区间（均为区间不是报价）：
//   注塑模具 ¥5,000–50,000 按复杂度；简易模 ¥1,500–2,500；小批量试产 1,000 件起、单件比现货贵约 20%
//   FCC（美区，按型号）：SDoC $500–2,500（1–3 周）；带射频 FCC ID $3,000–10,000（3–8 周）
//   CPC（12 岁以下儿童品）¥3,500–7,000/款；基础测试项 ¥800–1,500
//
// ⚠️ 纪律：这些是**区间**，不是报价；品类/复杂度/工厂不同，差一倍很正常。
//    报告里必须写成区间，不许写成一个确定数字。

// 汇率（2026-12-11 起必须联网）：不给 cnyPerUsd 时用实时汇率；没有实时汇率就折不出开模费，算不出
import {cnyPerUsdNow} from '../economics/config.mjs';

/** 三档：门槛与成本都用同一套键，方便报告逐档比对 */
export const PREMIUM_TIERS = Object.freeze({
  light: Object.freeze({
    key: 'light',
    name: '轻档（现货改造）',
    what: '贴牌 / 改包装 / 组合装 / 加配件：不开模、不做认证',
    moldCny: [0, 0],
    certUsd: [0, 0],
    batchUnits: [100, 500],
    unitPremiumPct: 0,
    leadDays: [7, 21],
    // 轻档其实就是在卖现货，毛利线按标品 30–40% 的中位取 35%
    marginMinPct: 35,
  }),
  mid: Object.freeze({
    key: 'mid',
    name: '中档（小改款）',
    what: '改颜色/尺寸/结构，用工厂现成模或小修模',
    moldCny: [1500, 8000],
    certUsd: [0, 1500],
    batchUnits: [500, 1000],
    unitPremiumPct: 20,
    leadDays: [20, 45],
    marginMinPct: 45,
  }),
  heavy: Object.freeze({
    key: 'heavy',
    name: '重档（真私模）',
    what: '开模 + 认证 + 品牌：最贵最慢，也最像"精品"',
    moldCny: [5000, 50000],
    certUsd: [500, 10000],
    batchUnits: [1000, 3000],
    unitPremiumPct: 20,
    leadDays: [45, 120],
    // 非标精品毛利 ≥55%（标品 30–40%）
    marginMinPct: 55,
  }),
});

export const TIER_KEYS = Object.freeze(Object.keys(PREMIUM_TIERS));

/** 测试期广告预算：按日预算 × 测试天数估，不是实测（30–45 天是行业测试窗口） */
export const AD_TEST = Object.freeze({dailyUsd: [10, 30], days: [30, 45]});

export const COST_SOURCES = Object.freeze([]);

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * 某一档的启动成本（美元区间）。
 * @param {'light'|'mid'|'heavy'} tier
 * @param {{unitCostUsd?:number|null, cnyPerUsd?:number, monthlyProfitUsd?:number|null, needsCert?:boolean|null}} ctx
 *   monthlyProfitUsd：月毛利估算（月销 × 单件毛利），有它才能算回本月数
 * @returns {{tier:string, name:string, marginMinPct:number, moldUsd:[number,number], certUsd:[number,number],
 *            batchUsd:[number,number], adUsd:[number,number], totalUsd:[number,number],
 *            leadDays:[number,number], paybackMonths:[number,number]|null, notes:string[]}}
 */
export function startupCostFor(
  tier = 'light',
  {unitCostUsd = null, cnyPerUsd = null, monthlyProfitUsd = null, needsCert = null} = {},
) {
  const t = PREMIUM_TIERS[tier] ?? PREMIUM_TIERS.light;
  const fx = cnyPerUsdNow(num(cnyPerUsd)).value;
  // 必须联网（2026-12-11 用户定调）：开模费是人民币，没有实时汇率就折不出美元
  const moldUsd =
    fx === null ? [null, null] : [t.moldCny[0] / fx, t.moldCny[1] / fx].map((x) => Math.round(x * 100) / 100);
  // 认证：轻档不涉及；中/重档按"要不要认证"决定要不要计这笔。不知道就按要算（宁可高估）
  const certApplies = t.key !== 'light' && needsCert !== false;
  const certUsd = certApplies ? [t.certUsd[0], t.certUsd[1]] : [0, 0];
  const unit = num(unitCostUsd);
  const batchUsd =
    unit === null
      ? [0, 0]
      : [
          Math.round(t.batchUnits[0] * unit * (1 + t.unitPremiumPct / 100)),
          Math.round(t.batchUnits[1] * unit * (1 + t.unitPremiumPct / 100)),
        ];
  const adUsd = [AD_TEST.dailyUsd[0] * AD_TEST.days[0], AD_TEST.dailyUsd[1] * AD_TEST.days[1]];
  const totalUsd =
    moldUsd[0] === null
      ? [null, null]
      : [moldUsd[0] + certUsd[0] + batchUsd[0] + adUsd[0], moldUsd[1] + certUsd[1] + batchUsd[1] + adUsd[1]];
  const profit = num(monthlyProfitUsd);
  const paybackMonths =
    totalUsd[0] !== null && profit !== null && profit > 0
      ? [Math.round((totalUsd[0] / profit) * 10) / 10, Math.round((totalUsd[1] / profit) * 10) / 10]
      : null;
  const notes = [];
  if (fx === null) notes.push('没有实时汇率：开模费折不出美元，启动成本算不出（要联网重跑）');
  if (unit === null) notes.push('没有单件成本，首批货款算不出来（这一项按 0 计，实际会更高）');
  if (!certApplies && t.key !== 'light')
    notes.push('按"不需要强制认证"处理：如果品类带电/儿童/接触食品，认证这笔要加回来');
  if (paybackMonths === null) notes.push('没有月毛利估算，算不出回本月数');
  return {
    tier: t.key,
    name: t.name,
    marginMinPct: t.marginMinPct,
    moldUsd,
    certUsd,
    batchUsd,
    adUsd,
    totalUsd,
    leadDays: [...t.leadDays],
    paybackMonths,
    notes,
  };
}

/** 报告用：把区间印成一行 */
export function formatUsdRange([lo, hi]) {
  const fmt = (x) => `$${Math.round(x).toLocaleString('en-US')}`;
  if (lo === hi) return fmt(lo);
  return `${fmt(lo)}–${fmt(hi)}`;
}
