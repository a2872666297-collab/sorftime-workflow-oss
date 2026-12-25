// economics/cost-stack/dossier-cost-lines.mjs — 单品档案成本行拼装（从 dossier.mjs 拆出）
import {COST_LABELS, num, round2} from './shared.mjs';

export function buildCostLines({lines, price, ads, unknowns}) {
  // ---- 成本行 ----
  const costLines = [];
  const addAmount = (key, line) => {
    if (!line) {
      unknowns.push(`${COST_LABELS[key]}未提供`);
      return;
    }
    const usd = num(line.usd);
    if (usd === null) {
      unknowns.push(`${COST_LABELS[key]}没有金额`);
      return;
    }
    costLines.push({
      key,
      label: COST_LABELS[key],
      usd: round2(usd),
      // 人民币原值（2026-12-11）：留着它，以后换汇率能重算，不用靠 basis 里的文字猜
      ...(num(line.cny) !== null ? {cny: num(line.cny)} : {}),
      source: line.source ?? 'unknown',
      basis: line.basis ?? null,
    });
  };
  const addPct = (key, line) => {
    if (!line) {
      unknowns.push(`${COST_LABELS[key]}未提供`);
      return null;
    }
    // 有金额就直接用（平台模型按"退货后净收入×费率"算的，和"售价×费率"不是一回事）
    const explicit = num(line.usd);
    if (explicit !== null) {
      costLines.push({
        key,
        label: COST_LABELS[key],
        usd: round2(explicit),
        pct: num(line.pct),
        ...(num(line.cny) !== null ? {cny: num(line.cny)} : {}),
        source: line.source ?? 'unknown',
        basis: line.basis ?? null,
      });
      return explicit;
    }
    const pct = num(line.pct);
    if (pct === null || price === null) {
      unknowns.push(`${COST_LABELS[key]}没有费率或售价`);
      return null;
    }
    const usd = (price * pct) / 100;
    costLines.push({
      key,
      label: COST_LABELS[key],
      usd: round2(usd),
      pct,
      source: line.source ?? 'unknown',
      basis: line.basis ?? `${pct}% × 售价`,
    });
    return usd;
  };

  addAmount('goods', lines.goods);
  addAmount('duty', lines.duty);
  addAmount('freight', lines.freight);
  addPct('referral', lines.referral);
  addAmount('fulfillment', lines.fulfillment);
  addPct('affiliate', lines.affiliate);
  addAmount('returns', lines.returns);
  // 广告费：调用方在 lines.ad 里给了就照旧进成本行；只在 ads 里给了（深挖按主词点击价 ÷ 转化率算出来的）
  // 就不进"合计 / 毛利"（毛利只扣货款、头程、平台费），报告里单列"扣广告后"，也不再挂"广告费未提供"
  const adKnownFromEvidence = !lines.ad && num(ads?.adCostPerOrderUsd) !== null;
  if (!adKnownFromEvidence) addAmount('ad', lines.ad);
  addAmount('other', lines.other);
  return costLines;
}
