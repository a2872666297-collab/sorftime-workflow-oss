// 多品小批量组合（2026-12-08 用户定调：预算档之外，再给小卖一个"多品、小批"的打法）。
//
// 解决的问题：单品首单上限管住了"一个品压多少钱"，但小卖真正的打法是
// 把总预算拆成几份，每份只拿 20–50 件测款，两周看数据，能跑再补。
//
// 口径与限制：
//   · 单件现金按报告里的 capital.components.unitCost（到岸成本+头程）算；没有就按售价 × 30% 粗估，并标"估"。
//   · 每品拿的件数 = floor(每品预算 ÷ 单件现金)，且不少于 minUnits（默认 20）；不够 20 件的品进 skipped，不硬凑。
//   · 选品顺序沿用报告里的顺序（蓝海分/名次都没验证过，这里只是分预算，不是推荐强度）。
//   · "两周测款、卖到多少加单"是自定线，报告里标出来，不当作平台规则。
//   · 总花费只算货+头程的现金占用，不含广告、平台佣金、退货；广告预算另给上限（tier.adBudgetUsdPerMonth）。
export const BASKET_DEFAULTS = Object.freeze({size: 5, minUnits: 20, fallbackCogsShare: 0.3});

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * @param {object[]} rows 报告 picklist（按报告顺序）
 * @param {{budgetUsd?:number, size?:number, minUnits?:number, fallbackCogsShare?:number}} opts
 */
export function buildBasket(rows = [], opts = {}) {
  const size = Math.max(1, Math.trunc(Number(opts.size ?? BASKET_DEFAULTS.size)));
  const budgetUsd = num(opts.budgetUsd) ?? 500;
  const minUnits = Math.max(1, Math.trunc(Number(opts.minUnits ?? BASKET_DEFAULTS.minUnits)));
  const fallbackCogsShare = num(opts.fallbackCogsShare) ?? BASKET_DEFAULTS.fallbackCogsShare;
  const fxNote = opts.fxNote ? String(opts.fxNote) : null;
  const perItemUsd = Math.round((budgetUsd / size) * 100) / 100;
  const items = [];
  const skipped = [];
  for (const row of rows) {
    if (!row || row.verdict === '不做') continue;
    if (items.length >= size) break;
    const id = String(row.id ?? '');
    const unitCost = num(row?.capital?.components?.unitCost) ?? num(row?.capital?.unitCost);
    const price = num(row.priceUsd) ?? num(row.price);
    let unitCash = unitCost;
    let estimated = false;
    if (!(unitCash > 0) && price > 0) {
      unitCash = Math.round(price * fallbackCogsShare * 100) / 100;
      estimated = true;
    }
    if (!(unitCash > 0)) {
      skipped.push({id, market: row.market ?? null, reason: '单件现金算不出（没成本也没售价）'});
      continue;
    }
    const units = Math.floor(perItemUsd / unitCash);
    if (units < minUnits) {
      skipped.push({
        id,
        market: row.market ?? null,
        reason: `每品预算 $${perItemUsd} 只够 ${units} 件（少于 ${minUnits} 件）`,
      });
      continue;
    }
    items.push({
      id,
      market: row.market ?? null,
      verdict: row.verdict ?? null,
      unitCashUsd: Math.round(unitCash * 100) / 100,
      estimated,
      units,
      spendUsd: Math.round(units * unitCash * 100) / 100,
      sharePct: Math.round(((units * unitCash) / budgetUsd) * 1000) / 10,
      // 测款与加单建议（自定线，报告里同样标注）
      testWeeks: 2,
      addOnHint: '两周内自然出单稳定、广告 ACOS 可控再补第二批',
    });
  }
  const totalSpendUsd = Math.round(items.reduce((s, x) => s + x.spendUsd, 0) * 100) / 100;
  return {
    budgetUsd,
    size,
    perItemUsd,
    minUnits,
    fallbackCogsShare,
    fxNote,
    sourceRows: rows.length,
    items,
    skipped,
    totalSpendUsd,
    leftoverUsd: Math.round((budgetUsd - totalSpendUsd) * 100) / 100,
    shortfall: Math.max(0, size - items.length),
    notes: [
      '件数按"每品预算 ÷ 单件现金"向下取整，单件现金优先用报告里的到岸成本；没有的按售价×30%粗估，标「估」。',
      '花费只算货+头程的现金占用，不含广告、佣金、退货；广告预算看预算档的建议上限。',
      '两周测款、加单条件是自定线，不是平台规则；选品顺序沿用报告顺序，名次没验证过，不代表推荐强度。',
    ],
  };
}

/** 报告用：一张表 + 说明，缺数据照实写 */
export function renderBasket(plan, {labels = {id: 'ASIN'}, currency = '$'} = {}) {
  const L = ['# 多品小批量组合', ''];
  L.push(
    `- 总预算 ${currency}${plan.budgetUsd}；分 ${plan.size} 个品；每品约 ${currency}${plan.perItemUsd}；每品至少 ${plan.minUnits} 件`,
  );
  L.push(
    `- 实际选中 ${plan.items.length} 个，货+头程合计 ${currency}${plan.totalSpendUsd}，剩 ${currency}${plan.leftoverUsd}`,
  );
  if (plan.fxNote) L.push(`- 汇率：${plan.fxNote}`);
  if (plan.shortfall) {
    const why =
      plan.items.length === 0 && (plan.sourceRows ?? 0) === 0
        ? '这轮没有可做/待核的品进组合（是没选出来，不是预算问题）'
        : plan.items.length === 0 && plan.skipped.length === 0
          ? '这轮 picklist 里没有可用行'
          : '不是没品，是每品预算不够最小件数，或单件现金算不出（见下表）';
    L.push(`- 还差 ${plan.shortfall} 个：${why}`);
  }
  L.push(
    '',
    `| ${labels.id} | 类目 | 判定 | 单件现金 | 拿几件 | 占用 | 占预算 |`,
    '| --- | --- | --- | ---: | ---: | ---: | ---: |',
  );
  for (const x of plan.items) {
    L.push(
      `| ${x.id} | ${x.market ?? '—'} | ${x.verdict ?? '—'} | ${currency}${x.unitCashUsd}${x.estimated ? '（估）' : ''} | ${x.units} | ${currency}${x.spendUsd} | ${x.sharePct}% |`,
    );
  }
  if (plan.skipped.length) {
    L.push('', '**没排进来的**：', '');
    for (const s of plan.skipped) L.push(`- ${s.id}：${s.reason}`);
  }
  L.push('', '**口径与建议**：', '');
  for (const n of plan.notes) L.push(`- ${n}`);
  L.push(`- 每个品建议测 ${plan.items[0]?.testWeeks ?? 2} 周，加单前看自然出单和广告 ACOS；这是自定线。`);
  return `${L.join('\n')}\n`;
}
