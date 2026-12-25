// economics/temu-supply-account.mjs — Temu 全托管供货价账（2026-12-09 建，联网核实后定口径）
//
// 全托管里卖家是供货商：报一个供货价，零售价由平台定。卖家的收入是供货价，不是榜上的零售价；
// 亚马逊那套"零售价 − 佣金 − 履约 − 头程 − 关税"套不上（跨境段归平台，卖家不出海运费和进口关税）。
//
// 口径（2026-12-09 联网核实：行业报道与服务商口径一致；平台没有公开的统一费率表，准数只在卖家后台）：
//   卖家到手   = 供货价 − 平台扣点
//   平台扣点   = (零售价 − 平台运费) × 扣点率      —— 按扣运费后的售价算，不按供货价算；扣点率看品类和单价
//   毛利（件） = 卖家到手 − 拿货价 − 国内段运费      —— 国内段 = 卖家仓到平台国内集运仓，卖家出
//   毛利率     = 毛利 ÷ 供货价
//   保本拿货价 = 供货价 − 平台扣点 − 国内段运费      —— 毛利为 0 时最多能花多少拿货
//   "负佣金"   = 平台扣点比供货价还高，卖一单倒贴（行业报道有这条、没有公开的公式，这里只按"到手为负"提醒）
//
// 纪律：
//   1. 一个数都不写死：供货价、扣点率、平台运费、国内段单价全由卖家给（后台 / 快递报价）。
//      缺哪个就"算不出、缺什么"，不拿行业区间顶上。
//   2. 没扣的照实列出来：包材、售后扣款、滞销清退的损失、质检退回的运费、保证金占用的资金成本。
//   3. 只做四则运算：不联网、不读文件、缺输入不抛错。
import {cnyPerUsdNow} from './config.mjs';

const num = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') return Number.isFinite(Number(v)) ? Number(v) : null;
  return null;
};
const round = (v, d) => (v === null || v === undefined ? null : Math.round(v * 10 ** d) / 10 ** d);
const fmt = (v, d = 2) => (v === null || v === undefined ? '缺' : String(round(v, d)));

/** 这份账没扣的项：报告里原样带出去，别让人把毛利读成净利 */
export const TEMU_NOT_DEDUCTED = Object.freeze([
  '包材',
  '售后扣款（质量 / 信息不符的退款、罚款）',
  '滞销清退、退供的损失',
  '质检不合格退回的运费',
  '保证金占用的资金成本（账期常见 30–45 天）',
]);

/**
 * 算一件货的全托管供货价账。
 * @param {object} p
 * @param {number|null} [p.supplyPriceCny] 供货价（元/件）：卖家报给平台的价
 * @param {number|null} [p.retailPriceUsd] 零售价（美元/件）：榜上的价，平台定的
 * @param {number|null} [p.shippingFeeUsd] 平台运费（美元/件）：扣点基数里要扣的那笔，后台有数；没给按零售价全额算（偏高估）
 * @param {number|null} [p.commissionPct] 后台扣点率（%）
 * @param {number|null} [p.purchasePriceCny] 拿货价（元/件）：1688 报价
 * @param {number|null} [p.weightKg] 单件重量（kg）：算国内段运费用
 * @param {number|null} [p.domesticFreightPerKgCny] 国内段到集运仓的运费单价（元/kg）
 * @param {number|null} [p.cnyPerUsd] 汇率；没给用实时快照，没有实时汇率这本账就算不出（2026-12-11 起不兜底）
 * @returns {object} ok = 毛利算得成；costsKnown = 扣点和国内段运费算得成（保本拿货价有了）；missing = 缺什么
 */
export function temuSupplyAccount({
  supplyPriceCny = null,
  retailPriceUsd = null,
  shippingFeeUsd = null,
  commissionPct = null,
  purchasePriceCny = null,
  weightKg = null,
  domesticFreightPerKgCny = null,
  cnyPerUsd = null,
} = {}) {
  const fxRes = cnyPerUsdNow(num(cnyPerUsd));
  const fx = fxRes.value;
  const supply = num(supplyPriceCny);
  const retail = num(retailPriceUsd);
  const ship = num(shippingFeeUsd);
  const pct = num(commissionPct);
  const purchase = num(purchasePriceCny);
  const w = num(weightKg);
  const perKg = num(domesticFreightPerKgCny);

  const missing = [];
  if (supply === null || supply <= 0) missing.push('供货价');
  if (retail === null || retail <= 0) missing.push('零售价');
  if (pct === null || pct < 0 || pct > 100) missing.push('后台扣点率');
  if (perKg === null || perKg < 0) missing.push('国内段运费单价');
  else if (w === null || w <= 0) missing.push('单件重量');
  if (purchase === null || purchase < 0) missing.push('拿货价');
  // 必须联网（2026-12-11 用户定调）：扣点基数是美元，没有实时汇率就折不出人民币，这本账算不出
  if (fx === null) missing.push('实时汇率');

  const supplyKnown = supply !== null && supply > 0;
  const commissionKnown =
    supplyKnown && retail !== null && retail > 0 && pct !== null && pct >= 0 && pct <= 100 && fx !== null;
  const freightKnown = perKg !== null && perKg >= 0 && w !== null && w > 0;
  const costsKnown = commissionKnown && freightKnown;

  // 平台运费没给：基数按零售价全额（扣点偏高估，对卖家是保守方向）
  const commissionBaseUsd = commissionKnown ? Math.max(0, retail - (ship !== null && ship >= 0 ? ship : 0)) : null;
  const commissionCny = commissionKnown ? commissionBaseUsd * (pct / 100) * fx : null;
  const settlementCny = commissionKnown ? supply - commissionCny : null;
  const domesticFreightCny = freightKnown ? perKg * w : null;
  const maxPurchasePriceCny = costsKnown ? settlementCny - domesticFreightCny : null;
  const grossProfitCny =
    costsKnown && purchase !== null && purchase >= 0 ? settlementCny - domesticFreightCny - purchase : null;
  const grossMarginPct = grossProfitCny !== null ? round((grossProfitCny / supply) * 100, 1) : null;
  const negativeSettlement = settlementCny !== null && settlementCny < 0;
  const ok = grossProfitCny !== null;

  const notes = [];
  if (commissionKnown) {
    notes.push(
      `全托管供货价账：到手 = 供货价 ¥${fmt(supply)} − 平台扣点 ¥${fmt(commissionCny)}（(零售价 $${fmt(retail)}${ship !== null && ship >= 0 ? ` − 运费 $${fmt(ship)}` : ''}) × 你填的后台扣点率 ${fmt(pct, 1)}%）；再扣拿货价、国内段运费`,
    );
  }
  if (!ok) notes.push(`账没算成：缺${missing.join('、')}。这些数平台接口不给，要你按卖家后台 / 快递报价填`);
  // 平台运费没给就提醒，不管账算不算得成：给的数越全，下一轮越不用再补
  if (!(ship !== null && ship >= 0)) {
    notes.push('平台运费没给：扣点按零售价全额算，偏高估（后台有数就加 --temu-shipping-fee）');
  }
  if (negativeSettlement) {
    notes.push(
      `负佣金：平台扣点（¥${fmt(commissionCny)}）比供货价（¥${fmt(supply)}）还高，卖一单倒贴 ¥${fmt(-settlementCny)}——这个供货价报不得`,
    );
  } else if (maxPurchasePriceCny !== null && maxPurchasePriceCny < 0) {
    notes.push(
      `供货价连扣点和国内段运费都不够（差 ¥${fmt(-maxPurchasePriceCny)}）：拿货价再低也是亏，这个供货价报不得`,
    );
  } else if (maxPurchasePriceCny !== null) {
    notes.push(`保本拿货价 ¥${fmt(maxPurchasePriceCny)}/件：1688 报价超过它就是亏的`);
  }
  notes.push(`没扣：${TEMU_NOT_DEDUCTED.join('、')}`);
  notes.push(
    fx === null
      ? '没有实时汇率：扣点基数是美元，折不出人民币，这本账算不出（要联网重跑）'
      : fxRes.live && fxRes.source !== 'input'
        ? `汇率按实时 1 美元 = ${fx} 元（${fxRes.date ?? '当天'}，${fxRes.source}${fxRes.stale ? '，旧缓存' : ''}）`
        : `汇率用调用方给的 ${fx} 元/美元（不是实时汇率）`,
  );

  return {
    model: 'temu-supply',
    currency: 'CNY',
    cnyPerUsd: fx,
    ok,
    costsKnown,
    negativeSettlement,
    missing,
    supplyPriceCny: supply,
    retailPriceUsd: retail,
    shippingFeeUsd: ship,
    commissionBaseUsd: round(commissionBaseUsd, 2),
    commissionPct: pct,
    commissionCny: round(commissionCny, 2),
    settlementCny: round(settlementCny, 2),
    purchasePriceCny: purchase,
    weightKg: w,
    domesticFreightPerKgCny: perKg,
    domesticFreightCny: round(domesticFreightCny, 2),
    grossProfitCny: round(grossProfitCny, 2),
    grossMarginPct,
    maxPurchasePriceCny: round(maxPurchasePriceCny, 2),
    notDeducted: [...TEMU_NOT_DEDUCTED],
    notes,
  };
}

/**
 * 深挖档案用：把供货价账换成档案认的成本行（2026-12-09）。
 * 收入 = 供货价折美元（档案里"售价"那一栏）；行 = 拿货价 / 国内段运费 / 平台扣点（折成占供货价的比例，金额也给出来）。
 * 账没算成时 lines 为 null，缺什么在 account.missing 里——这时档案照旧用它原来的成本行，并写明那本账对全托管不成立。
 */
export function temuSupplyLines({
  supplyPriceCny = null,
  commissionPct = null,
  shippingFeeUsd = null,
  domesticFreightPerKgCny = null,
  purchasePriceCny = null,
  weightKg = null,
  retailPriceUsd = null,
  cnyPerUsd = null,
  purchaseSource = 'config',
  purchaseBasis = null,
} = {}) {
  const account = temuSupplyAccount({
    supplyPriceCny,
    commissionPct,
    shippingFeeUsd,
    domesticFreightPerKgCny,
    purchasePriceCny,
    weightKg,
    retailPriceUsd,
    cnyPerUsd,
  });
  if (!account.ok) return {account, priceUsd: null, lines: null, note: null};
  const usd = (cny) => round(cny / account.cnyPerUsd, 2);
  return {
    account,
    priceUsd: usd(account.supplyPriceCny),
    lines: {
      goods: {
        usd: usd(account.purchasePriceCny),
        source: purchaseSource,
        basis: purchaseBasis ?? `拿货价 ¥${fmt(account.purchasePriceCny)}/件`,
      },
      freight: {
        usd: usd(account.domesticFreightCny),
        source: 'config',
        basis: `国内段到集运仓 ¥${fmt(account.domesticFreightPerKgCny)}/kg × ${fmt(account.weightKg, 3)}kg（你给的数，不是平台费率）`,
      },
      referral: {
        pct: round((account.commissionCny / account.supplyPriceCny) * 100, 1),
        usd: usd(account.commissionCny),
        source: 'config',
        basis: `平台扣点 ¥${fmt(account.commissionCny)} = (零售价 $${fmt(account.retailPriceUsd)}${
          account.shippingFeeUsd !== null ? ` − 运费 $${fmt(account.shippingFeeUsd)}` : ''
        }) × 你填的后台扣点率 ${fmt(account.commissionPct, 1)}%，折成占供货价的比例（平台没有公开的统一费率表）`,
      },
    },
    note: 'Temu 全托管供货价账：表里的"售价"是你报的供货价（零售价由平台定，不是你的收入）；跨境段归平台，没有关税 / 海运头程 / 履约 / 广告 / 退货这几行',
  };
}

/**
 * 报告口径段用：这一轮 Temu 的账是怎么算的、还缺什么（全托管 / 半托管各说各的）。
 * 平台规则只写核实过的本体；美国站新卖家只能做半托管这条是行业报道口径，要带"以后台为准"。
 * @param {object} p mode：full（全托管，默认）/ semi（半托管）；其余是卖家给的数；site：站点，美国站以外的不给美国站那句
 * @returns {string[]}
 */
export function temuAccountNotes({
  mode = 'full',
  supplyPriceCny = null,
  commissionPct = null,
  shippingFeeUsd = null,
  domesticFreightPerKgCny = null,
  site = null,
} = {}) {
  const out = [];
  const usSite = site === null || site === undefined || /us|美/i.test(String(site));
  if (mode === 'semi') {
    out.push(
      'Temu 半托管的账：收入按零售价（你定的价，要过核价），扣类目佣金、头程、关税、海外仓与尾程（按你给的履约费假设）、拿货价、退货。',
    );
    out.push(
      commissionPct === null
        ? '半托管的类目佣金没填（--temu-commission-pct，按卖家后台的类目费率）：平台没有公开的统一费率表，不写死，所以毛利算不出。'
        : `半托管类目佣金按你填的后台费率 ${commissionPct}% 算（人工填的，不是平台接口数据）。`,
    );
    if (usSite)
      out.push('行业报道口径（2026-12-09 核实，没核到官方公告）：美国站 2026 年新卖家只开半托管，以后台为准。');
    return out;
  }
  const miss = [];
  if (supplyPriceCny === null) miss.push('供货价（--temu-supply-price：你报给平台的价）');
  if (commissionPct === null) miss.push('后台扣点率（--temu-commission-pct）');
  if (domesticFreightPerKgCny === null) miss.push('国内段到集运仓的运费单价（--temu-domestic-freight）');
  out.push(
    'Temu 全托管走供货价账：收入是你报的供货价、不是榜上的零售价（零售价平台定）；平台扣点 = (零售价 − 平台运费) × 后台扣点率；再扣拿货价、国内段运费。跨境段归平台，不扣海运、关税、履约、广告。',
  );
  if (miss.length) {
    out.push(
      `供货价账没算成，缺：${miss.join('、')}。平台没有公开的统一费率表，这些数不写死，缺了毛利就是算不出——别拿跨境模板的数判 Temu 的品值不值得做。`,
    );
  } else {
    out.push(
      `四个数都按你给的算：供货价 ¥${supplyPriceCny}/件、后台扣点率 ${commissionPct}%、国内段 ¥${domesticFreightPerKgCny}/kg${
        shippingFeeUsd === null
          ? '；平台运费没给（--temu-shipping-fee），扣点按零售价全额算、偏高估'
          : `；平台运费 $${shippingFeeUsd}/件`
      }。`,
    );
  }
  out.push(`这份账没扣：${TEMU_NOT_DEDUCTED.join('、')}。`);
  if (usSite) {
    out.push(
      '行业报道口径（2026-12-09 核实，没核到官方公告）：美国站 2026 年新卖家只开半托管，全托管这条账主要用在美国站以外，以后台为准。',
    );
  }
  return out;
}

/**
 * 把跨境模板算出来的算账行换成供货价账的数（选品流程里 Temu 全托管用它）。
 * 行上通用的那些字段（毛利 / 毛利率 / 到岸成本 / 头程）全部按供货价账重写，下游的首单、回本、试水照常读得到；
 * 账本身挂在 row.temu 上。只保留跟 1688 报价有关的提醒，跨境模板自己的口径句（海运、关税、履约、广告）不带出去。
 * @param {object|null} row 跨境模板的算账行（status 要是 ok）
 * @param {object} inputs 卖家给的数：supplyPriceCny / commissionPct / shippingFeeUsd / domesticFreightPerKgCny
 */
export function applyTemuSupplyAccount(row, inputs = {}) {
  if (!row || row.status !== 'ok') return row;
  const acc = temuSupplyAccount({
    supplyPriceCny: inputs.supplyPriceCny ?? null,
    retailPriceUsd: row.priceUsd ?? null,
    shippingFeeUsd: inputs.shippingFeeUsd ?? null,
    commissionPct: inputs.commissionPct ?? null,
    purchasePriceCny: row.cogsCny ?? null,
    weightKg: row.weightKg ?? null,
    domesticFreightPerKgCny: inputs.domesticFreightPerKgCny ?? null,
    cnyPerUsd: inputs.cnyPerUsd ?? null,
  });
  const usd = (cny) => (cny === null ? null : round(cny / acc.cnyPerUsd, 2));
  const kept = (row.caveats ?? []).filter((c) => /1688 报价|同款|起订量/.test(String(c)));
  return {
    ...row,
    accountModel: 'temu-supply',
    temu: acc,
    marginPct: acc.ok ? acc.grossMarginPct : null,
    grossProfitUsd: acc.ok ? usd(acc.grossProfitCny) : null,
    netRevenueUsd: acc.costsKnown ? usd(acc.settlementCny) : null,
    referralFeeUsd: acc.costsKnown ? usd(acc.commissionCny) : null,
    fulfillmentFeeUsd: null,
    freightUsd: acc.costsKnown ? usd(acc.domesticFreightCny) : null,
    freightPctOfPrice: null,
    // 到岸成本在这里 = 拿货价 + 国内段运费（卖家实际压在货上的钱）
    landedCostUsd: acc.ok ? usd((acc.purchasePriceCny ?? 0) + (acc.domesticFreightCny ?? 0)) : null,
    // 全托管没有广告
    impliedAcosPct: null,
    breakEvenAcosPct: null,
    adCostPerOrderUsd: null,
    adCostAssumed: false,
    adCostBasis: null,
    missing: acc.ok ? [] : acc.missing,
    caveats: [...kept, ...acc.notes],
  };
}
