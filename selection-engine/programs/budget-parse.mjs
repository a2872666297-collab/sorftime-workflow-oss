// budget-parse.mjs — 从卖家的话里认首批预算（2026-12-02）
//
// 卖家可能说"预算一万"、"预算 5000 美金"、"手里有五千块"。
// 只认带预算语义的说法，避免把销量/价格/ASIN 里的数字当预算。
// 人民币折美元：实时汇率优先（2026-12-11 接），取不到才用 7.2 这个固定假设；报告里写明用的是哪一种。

import {cnyPerUsdNow} from '../economics/config.mjs';

const CN_DIGIT = {零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9};
/** 历史兜底汇率（7.2）：2026-12-11 起**不再用于折算**，只保留导出给老调用方和测试对照；
 *  没有实时汇率时人民币预算直接算不出。 */
export const CNY_PER_USD = 7.2;

/** 中文数字 → 数值（支持到"万"级，够预算用） */
export function cnNumber(s = '') {
  const str = String(s);
  let total = 0;
  let section = 0;
  let num = 0;
  let afterWan = false;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (CN_DIGIT[ch] !== undefined) {
      num = CN_DIGIT[ch];
      // 口语简称："两万五" = 25000（万后面的单个数字是千位）
      if (
        afterWan &&
        (i === str.length - 1 || (CN_DIGIT[str[i + 1]] === undefined && !'十百千万'.includes(str[i + 1])))
      ) {
        section += num * 1000;
        num = 0;
      }
    } else if (ch === '十') {
      section += (num || 1) * 10;
      num = 0;
    } else if (ch === '百') {
      section += num * 100;
      num = 0;
    } else if (ch === '千') {
      section += num * 1000;
      num = 0;
    } else if (ch === '万') {
      total += (section + num) * 10000;
      section = 0;
      num = 0;
      afterWan = true;
    }
  }
  return total + section + num;
}

/**
 * 认预算 → {usd, raw, currencyNote}
 * @param {string} text 卖家原话
 * @returns {{usd:number, raw:string, currencyNote:string|null}|null}
 */
export function parseCapitalUsd(text = '') {
  const s = String(text ?? '');
  if (!s.trim()) return null;
  // 预算词也可以在数字后（"十万块钱人民币的预算"）：两种语序都认，但都必须带预算语义，
  // 免得把月销 / 售价 / ASIN 里的数字当预算。
  const before = s.match(
    /(?:预算|资金|首批|本钱|手里有|能拿出|最多)\s*[^\d零一二三四五六七八九十$￥]{0,6}([$￥]?\s*(?:[0-9][0-9.,]*|[零一二三四五六七八九十百千万两]+)\s*(?:万|千|w|k)?\s*(?:美金|美元|美刀|块|人民币|元)?)/i,
  );
  const afterRe =
    /([$￥]?\s*(?:[0-9][0-9.,]*|[零一二三四五六七八九十百千万两]+)\s*(?:万|千|w|k)?\s*(?:美金|美元|美刀|块钱|块|人民币|元)?)\s*(?:钱\s*)?(?:人民币\s*)?(?:的\s*)?(?:预算|资金|本钱|首批)/gi;
  let after = null;
  for (const hit of s.matchAll(afterRe)) {
    const lead = s.slice(Math.max(0, hit.index - 6), hit.index);
    // 数字前紧跟成本项的词不是卖家预算（广告投入 / 库存 / 售价 / 月销…）
    if (!/(广告|库存|售价|价格|月销|销量|采购|进货|货值|成本)\s*$/.test(lead)) {
      after = hit;
      break;
    }
  }
  const ctx = before ?? after;
  if (!ctx) return null;
  const m = ctx[1].match(
    /([$￥])?\s*([0-9][0-9.,]*|[零一二三四五六七八九十百千万两]+)\s*(万|千|w|k)?\s*(美金|美元|美刀|块|人民币|元)?/i,
  );
  if (!m) return null;
  const rawNum = m[2];
  const unit = (m[3] ?? '').toLowerCase();
  let value = /^[0-9]/.test(rawNum) ? Number(rawNum.replace(/,/g, '')) : cnNumber(rawNum);
  if (!Number.isFinite(value) || value <= 0) return null;
  if (unit === '万' || unit === 'w') value *= 10000;
  if (unit === '千' || unit === 'k') value *= 1000;
  const cny = Boolean(m[4] && /块|人民币|元/.test(m[4]));
  if (cny) {
    const f = cnyPerUsdNow();
    // 必须联网（2026-12-11 用户定调）：没有实时汇率就折不出美元，直接说算不出
    if (f.value === null)
      return {
        usd: null,
        cny: value,
        raw: ctx[1].trim(),
        currencyNote: '没有实时汇率：人民币预算折不出美元（要联网重跑）',
      };
    return {
      usd: Math.round(value / f.value),
      cny: value,
      raw: ctx[1].trim(),
      currencyNote: f.live
        ? `人民币按实时汇率 ${f.value} 折美元（${f.date ?? '当天'}，${f.source}）`
        : `人民币按调用方给的 ${f.value} 折美元`,
    };
  }
  return {usd: Math.round(value), raw: ctx[1].trim(), currencyNote: null};
}

/**
 * 从话里认目标毛利："毛利要 30%" / "至少 25 个点毛利" / "毛利率 20% 以上"。
 * @returns {number|null} 百分数（30 表示 30%）；没提或认不出返回 null
 */
export function parseTargetMarginPct(text = '') {
  const s = String(text ?? '');
  const m =
    s.match(/毛利(?:率)?\s*(?:要|做到|至少|最少|得|有)?\s*(\d{1,2}(?:\.\d)?)\s*%/) ??
    s.match(/毛利(?:率)?\s*(?:要|做到|至少|最少|得|有)?\s*(\d{1,2})\s*个点/) ??
    s.match(/(\d{1,2})\s*个点\s*(?:的)?毛利/);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) && v > 0 && v <= 90 ? v : null;
}
