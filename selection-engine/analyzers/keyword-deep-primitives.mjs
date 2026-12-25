// keyword-deep-primitives.mjs — 关键词深读的阈值常量与小工具（从 keyword-deep.mjs 拆出）
import {num} from '../platforms/core/schema.mjs';

// =====================================================================================
// 阈值（我们的判断线，不是平台定义；改线只改这里）
// =====================================================================================

/** CPC 走势看最近多少个月（题目要求 6–12 个月，取上限 12；给更多点也只算最后 12 个） */
export const CPC_WINDOW_MONTHS = 12;
/** CPC 首尾变化在 ±10% 以内算"平"（我们的线；选品时"平"和"涨"的处理不一样） */
export const CPC_FLAT_BAND_PCT = 10;
/** CPC 涨到这个幅度才进"坏档"讨论（题目示例：CPC 涨 >20% 且长尾少 → bad） */
export const CPC_BAD_RISE_PCT = 20;
/** 某个月份的月均搜索量 ≥ 全年月均 × 1.2 才算旺季（我们的线；实测 storage organizer 用它刚好对平台标注的 1 月） */
export const SEASON_PEAK_FACTOR = 1.2;
/** 旺季最多报几个月（词太散的报告没法用；扩展词的平台标注也常是 3 个月） */
export const SEASON_MAX_PEAKS = 3;
/** 峰值 ≥ 月均 × 2 才算"极端季节品"：只能卡月份进场，当不了全年款 */
export const SEASON_EXTREME_RATIO = 2;
/** 长尾词的"搜索量中等"区间（月度搜索量，含端点） */
export const LONGTAIL_MIN_VOLUME = 500;
export const LONGTAIL_MAX_VOLUME = 20000;
/** 长尾列前几名 */
export const LONGTAIL_TOP_N = 3;
/** "长尾少"的线：少于 3 个就算少 */
export const LONGTAIL_MIN_COUNT = 3;
/** 广告密度分档（我们的线）：词数优先，活动数用来提档 */
export const AD_MEDIUM_KEYWORDS = 10;
export const AD_HEAVY_KEYWORDS = 40;
export const AD_MEDIUM_CAMPAIGNS = 5;
export const AD_HEAVY_CAMPAIGNS = 10;
/** product_sp_ad_structure 的窗口（工具文档口径），写进 note 防止把窗口内计数读成"对手全部" */
export const AD_WINDOW_NOTE =
  'product_sp_ad_structure 的数据窗口：US 站 90 天、其他站 30 天，且是变体族（同父体其他 ASIN）的活动；计数是窗口内测到的，不是对手全部';
// =====================================================================================
// 小工具
// =====================================================================================

export const round = (v, digits = 2) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};
/** 只有 >0 才算采到：CPC / 搜索量的 0 与 -1 一样是"没数据"，绝不能参与除法或当成便宜 */
export const positive = (v) => {
  const n = num(v);
  return n !== null && n > 0 ? n : null;
};
export const median = (arr) => {
  const a = arr.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
};
export const mean = (arr) => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null);
export const msg = (err) => String(err?.message ?? err).slice(0, 160);
/** 点 → {period, value}；同时吃 {period,value} 与 [period,value] 两种形状（parseFlatTrend 给的是前者） */
export function toPoint(p) {
  if (Array.isArray(p)) return {period: String(p[0] ?? '').trim(), value: p[1]};
  return {period: String(p?.period ?? '').trim(), value: p?.value};
}
/** 最小二乘斜率：单位 = 每个月的取值变化（CPC 就是 $/月） */
export function slopeOf(values) {
  const n = values.length;
  if (n < 2) return null;
  const xMean = (n - 1) / 2;
  const yMean = mean(values);
  let cov = 0;
  let varX = 0;
  values.forEach((y, i) => {
    cov += (i - xMean) * (y - yMean);
    varX += (i - xMean) ** 2;
  });
  return varX === 0 ? null : cov / varX;
}
