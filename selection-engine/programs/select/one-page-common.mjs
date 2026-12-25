// programs/select/one-page-common.mjs — 一页结论版公共格式化与专利文案
import {CURRENCY_SYMBOL} from '../../platforms/core/schema.mjs';

// num 必须先挡 null/undefined/''：Number(null) === 0，会让"没采到月销"变成"月销 0"（假数据）
export const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
export const cell = (v, suffix = '') => (v === null || v === undefined || v === '' ? '缺' : `${v}${suffix}`);
export const money = (currency, v) =>
  num(v) === null ? '缺' : `${CURRENCY_SYMBOL[currency] ?? ''}${Math.round(num(v) * 100) / 100}`;
// 专利词面筛查的轻重（compliance/patent-screen.mjs 的 riskLevelForHits）：词面筛查最高只到"中等"
const PATENT_HIT_LABEL = {medium: '中等', low: '低'};

/**
 * 头名品的专利词面命中那一句；没命中 / 没查成 / 没查 → null。
 * 一页结论与完整报告的"积分少就先看这一个"共用，两处说法一致。
 * 2026-12-04 真跑：头名主词命中 15 件、中等，两处都只写"可做，没有待核项"，专利汇总又只写"命中 8 个"。
 */
export function patentHitNote(patentScreen) {
  if (patentScreen?.ok !== true || !(Number(patentScreen.total) > 0)) return null;
  const level = PATENT_HIT_LABEL[patentScreen.riskLevel] ?? null;
  return `这个品的主词「${patentScreen.keyword ?? '缺'}」在专利库词面命中 **${num(patentScreen.total) ?? 0} 件**${level ? `（${level}）` : ''}：命中≠侵权，但开模 / 下单前先细查外观与发明专利`;
}

/** 专利汇总行里命中的轻重（"中等 4、低 4"）；汇总没记轻重 → '' */
export function patentRiskSplit(riskCounts) {
  const rc = riskCounts ?? {};
  return ['medium', 'low']
    .filter((k) => Number(rc[k]) > 0)
    .map((k) => `${PATENT_HIT_LABEL[k]} ${num(rc[k]) ?? 0}`)
    .join('、');
}
