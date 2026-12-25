// dossier-playbook.mjs — 单品档案的"所以下一步干什么"：把 knowledge 层四份判断框架接到档案已有的事实上。
//
// 为什么要有它（2026-12-08）：inventory-health / logistics-choice / pricing-promo / patent-risk 这四份框架
// 写好以后没有任何程序调用——档案只报"是什么"（风险等级、成本行、备货数），不报"下一步怎么办"。
// 这里把四份框架接到档案里已经算出来的数上，各归各的章节：专利处置进"专利"，头程 / 清货进"备货"，让利进"成本与毛利"。
//
// 纪律：
//   ① 不发请求、不花积分：只用档案里已经算出来的数，加卖家手工给的几个约束（库龄、售罄率、打算让利几个点）；
//   ② 没给的就说判不了，不替卖家假设"有库存""要打折"——清货一块只在卖家给了库龄或售罄率时才出；
//   ③ 阈值都是各框架自己的，这里不新发明；程序不下法律结论；
//   ④ 让利后的账（成交价、单件毛利）是四则运算，在这里算，不由模型口算。

import {RISK_LEVELS, INFRINGEMENT_PLAYBOOK, assessPatentRisk} from '../knowledge/patent-risk.mjs';
import {TRANSPORT_MODES, chargeableWeight, chooseMode} from '../knowledge/logistics-choice.mjs';
import {diagnoseOverstock, liquidationPlan} from '../knowledge/inventory-health.mjs';
import {priceDecision, promoCheck, PROMO_STACK_TRAPS} from '../knowledge/pricing-promo.mjs';

export const round2 = (v) => Math.round(v * 100) / 100;
export const round1 = (v) => Math.round(v * 10) / 10;
export const num = (v) => {
  // Number(null)=0、Number('')=0——不先判空会把"没给"算成 0
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
/** 评价少于多少条算"评价不足"：定价框架自己的口径（评论 <30 条可报 Vine），这里不另定 */
export const LOW_REVIEWS = 30;
/** 知识库的文案是写给内部看的：带 ** 和"见 xxx.mjs"，进档案前去掉 */
export function plain(s) {
  return String(s ?? '')
    .replace(/\*\*/g, '')
    .replace(/[（(]\s*见\s*[a-z0-9-]+\.mjs\s*[）)]/g, '')
    .replace(/见\s*[a-z0-9-]+\.mjs\s*[：:]\s*/g, '')
    .replace(/按\s+[a-z0-9-]+\.mjs\s+的/g, '按')
    .replace(/按\s+[a-z0-9-]+\.mjs\s+/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
// ---------------------------------------------------------------- 专利

/**
 * 专利这一块"所以下一步干什么"。
 * 等级沿用检索那边的判定（compliance/ip-check：无命中也只能是"未知"，不许判安全）；
 * 这里只借框架补两样——每个等级的处置动作，以及"有有效命中 / 已被投诉下架"时的处置顺序。程序不下法律结论。
 * @param {null|{riskLevel:string|null, reason?:string, counts?:{totalCount:number, blockingCount:number, expiredCount:number}|null, error?:string|null, dataAvailable?:boolean}} patent
 */
export function patentNext(patent) {
  const level = (key) => RISK_LEVELS.find((x) => x.key === key);
  if (!patent) {
    return {
      key: 'unsearched',
      label: level('unsearched').label,
      action:
        '这一轮没跑专利检索（没给关键词、加了 --no-patent、这个平台没有专利接口，或调用上限用完了）：先查，再谈这个品能不能做',
      steps: [],
    };
  }
  if (patent.error || patent.dataAvailable === false) {
    return {
      key: 'unsearched',
      label: level('unsearched').label,
      action: `检索没拿到可用结果${patent.error ? `（${patent.error}）` : ''}：重试或改人工检索，不能当安全放行`,
      steps: [],
    };
  }
  const c = patent.counts ?? {};
  const hits = num(c.totalCount);
  const expired = num(c.expiredCount) ?? 0;
  if (patent.riskLevel === 'high') {
    const r = assessPatentRisk({
      searchDone: true,
      hits: hits ?? 0,
      activeHits: num(c.blockingCount) ?? 1,
      expiredHits: expired,
    });
    return {
      key: 'risk',
      label: r.label,
      action: r.note,
      steps: INFRINGEMENT_PLAYBOOK.map((s) => ({step: s.step, move: s.move, why: s.why})),
    };
  }
  if (patent.riskLevel === 'low') {
    const r = assessPatentRisk({
      searchDone: true,
      hits: hits ?? 0,
      activeHits: 0,
      expiredHits: Math.max(expired, hits ?? 1),
    });
    return {key: 'watch', label: r.label, action: r.note, steps: []};
  }
  if (patent.riskLevel === 'medium') {
    return {
      key: 'watch',
      label: '有命中、法律状态没核清',
      action: '先人工核实命中项的法律状态（或找专利律师读权利要求），或者改设计；核实前不能当安全放行，命中项留档备查',
      steps: [],
    };
  }
  // 关键词命中都被标题相关性判为无关：不是"检索无命中"，也不能说"按本次检索未见命中"
  if (hits === 0 && (num(c.unrelatedCount) ?? 0) > 0) {
    return {
      key: 'unsearched',
      label: level('unsearched').label,
      action: `关键词命中的相关专利筛完没有剩余（${num(c.unrelatedCount)} 条无关命中未核状态）：不能当安全，请人工复核或换关键词再查`,
      steps: [],
    };
  }
  // 其余是"未知"：检索无命中。本项目口径：无命中 ≠ 安全
  return {
    key: hits === 0 ? 'clear' : 'unsearched',
    label: hits === 0 ? `${level('clear').label}（不等于没有专利）` : level('unsearched').label,
    action:
      hits === 0
        ? '换个词、换张图再搜一次，人工复核后再放行；结论里写"按本次检索未见命中"'
        : '这次没有可信的检索结论：重试或改人工检索，不能当安全放行',
    steps: [],
  };
}
export function patentLines(x) {
  const L = [`**所以下一步**：${plain(x.action)}`];
  if (x.steps.length) {
    L.push('已经有货、或者上架后被投诉下架时，按这个顺序处理：');
    for (const s of x.steps) L.push(`  ${s.step}. ${plain(s.move)}——${s.why}`);
  }
  L.push('处置顺序是框架，不是法律结论：能不能绕开、算不算侵权，要找专利律师。');
  return L;
}
// ---------------------------------------------------------------- 头程

/** 铁路欧洲线只对欧洲站点有意义（运输方式框架自己写的适用范围是"欧洲站"）；别的站点不列它，免得美国站的档案里出现一条用不上的路 */
export const RAIL_SITES = new Set(['UK', 'IE', 'DE', 'FR', 'IT', 'ES', 'NL', 'PL', 'SE', 'BE', 'AT', 'EU']);
/**
 * 头程怎么走。计费重看"实重 vs 体积重"；运输方式按"离上架还有几天"倒推。
 * 补货场景（给了可售库存）里"离上架还有几天"= 当前可售按日均可撑的天数；首批要卖家自己给。
 * @param {object} p
 * @param {number[]|null} [p.dimsCm] 长、宽、高（厘米）
 * @param {number|null} [p.weightKg] 实重
 * @param {object|null} [p.restock] 备货计划（planRestock 的输出）
 * @param {number|null} [p.launchIn] 离计划上架还有几天（卖家给）
 * @param {number|null} [p.inTransit] 在途库存
 * @param {string|null} [p.site] 站点代码；非欧洲站点不列铁路欧洲线
 */
export function logisticsNext({
  dimsCm = null,
  weightKg = null,
  restock = null,
  launchIn = null,
  inTransit = null,
  site = null,
} = {}) {
  const dims = Array.isArray(dimsCm) && dimsCm.length === 3 ? dimsCm.map(num) : null;
  const kg = num(weightKg);
  const weight =
    dims && dims.every((x) => x !== null && x > 0) && kg !== null && kg > 0
      ? chargeableWeight({lengthCm: dims[0], widthCm: dims[1], heightCm: dims[2], actualWeightKg: kg})
      : {ok: false, note: '缺长宽高或实重，抛重判不了'};
  const isRestock = restock?.firstBatch === false && num(restock?.lines?.onHand) !== null;
  const cover = isRestock && restock.lines?.ok ? num(restock.lines.daysOfCover) : null;
  const given = num(launchIn);
  const days = cover ?? given;
  const basis = cover !== null ? '按当前可售能撑的天数算' : given !== null ? '按你给的"离计划上架还有几天"算' : null;
  const mode =
    days !== null
      ? chooseMode({daysUntilOnShelf: days, weightKg: kg, isRestock})
      : {ok: false, options: [], note: null, buffer: null, usableDays: null};
  if (mode.ok && site && !RAIL_SITES.has(String(site).toUpperCase()))
    mode.options = mode.options.filter((o) => o.id !== 'rail-eu');
  // 补货接不上的时候，最快的那条路能把断货缩到多短——给两个口径：只算到货 / 算上入仓与上架缓冲（框架留的那几天）。
  // 首批没有"断货"可言（是赶不赶得上），所以只在补货场景算。
  const fastest = TRANSPORT_MODES.reduce((a, b) => (a.transitDays[1] <= b.transitDays[1] ? a : b));
  const gap = (ds) => ({from: round1(Math.max(0, ds[0] - cover)), to: round1(Math.max(0, ds[1] - cover))});
  const fastestOut =
    isRestock && cover !== null && !mode.ok && mode.buffer !== null && mode.buffer !== undefined
      ? {
          label: fastest.label,
          fit: fastest.fit,
          transitDays: fastest.transitDays,
          beforeArrival: gap(fastest.transitDays),
          onShelf: gap(fastest.transitDays.map((d) => d + mode.buffer)),
        }
      : null;
  // 备货计划默认走的那条线来不来得及：只比档案自己的两个数（备货周期 × 能撑的天数），不借第二张时效表。
  // 有在途库存时到货时间会变，这里判不了。
  const cycle = restock?.cycle ?? null;
  const tooSlow = cover !== null && cycle && cycle.high > cover;
  return {
    weight,
    mode,
    days,
    basis,
    isRestock,
    cover,
    cycle,
    launchInGiven: given,
    fastestOut,
    logisticsName: restock?.logistics?.name ?? null,
    // {from, to}：到货前会断货多少天（按备货周期的下限 / 上限各算一次）
    late: tooSlow && !(num(inTransit) > 0) ? {from: Math.max(0, cycle.low - cover), to: cycle.high - cover} : null,
    inTransitPending: Boolean(tooSlow && num(inTransit) > 0),
  };
}
/** 断货区间的人话：两头一样写"约 N 天"，下限是 0 写"最多 N 天" */
export const span = (r) =>
  r.from === r.to ? `约 ${r.to} 天` : r.from === 0 ? `最多 ${r.to} 天` : `约 ${r.from}–${r.to} 天`;
export function logisticsLines(x) {
  const L = [
    x.isRestock
      ? '**头程怎么走**（补货：按"离断货还有几天"倒推，不按"哪种便宜"）'
      : '**头程怎么走**（按"离上架还有几天"倒推，不按"哪种便宜"）',
  ];
  L.push(
    x.weight.ok
      ? `- 计费重 ${x.weight.chargeableKg}kg：${x.weight.note}`
      : `- 抛重判不了：${x.weight.note}（按实重与体积重的较大者计费）`,
  );
  // 两个输入都给了：说清用的是哪一个，不悄悄扔掉另一个
  if (x.isRestock && x.launchInGiven !== null)
    L.push(
      `- 你同时给了"离计划上架还有 ${x.launchInGiven} 天"和可售库存：这是在补货，按库存能撑的天数算，离上架那个数没用上`,
    );
  if (x.mode.ok) {
    const opts = x.mode.options.map((o) => `${o.label} ${o.transitDays[0]}–${o.transitDays[1]} 天`).join('、');
    L.push(
      `- ${x.basis}（${x.days} 天），扣掉 ${x.mode.buffer} 天入仓与上架缓冲还剩 ${x.mode.usableDays} 天：来得及的有 ${opts}`,
    );
    L.push(`- ${x.mode.note}`);
    L.push(
      '- 时效口径：这里的运输天数来自行业文章与卖家语料，上面备货周期用的是公司口径，两张表不完全一致；下单前以货代报价的时效为准',
    );
  } else if (x.mode.note && x.fastestOut) {
    // 补货接不上：不说"推迟上架"（那是首批上新才有的事），说断货躲不躲得掉、最快的路能缩到多短
    const f = x.fastestOut;
    L.push(
      `- ${x.basis}（${x.days} 天）：哪种运输方式都接不上了，最快的${f.label}也要 ${f.transitDays[0]}–${f.transitDays[1]} 天`,
    );
    L.push(
      `- 改走最快的${f.label}（${plain(f.fit)}）：只算到货，到货前${span(f.beforeArrival)}断货；算上 ${x.mode.buffer} 天入仓与上架缓冲，能开卖前${span(f.onShelf)}断货。运费差多少，拿货代报价算`,
    );
  } else if (x.mode.note) {
    L.push(`- ${x.basis}（${x.days} 天）：${x.mode.note}`);
  } else {
    L.push('- 运输方式判不了：没给"离上架还有几天"（首批用 --launch-in=N；补货给了可售库存会按能撑的天数算）');
  }
  if (x.late) {
    L.push(
      `- ⚠️ 按「${x.logisticsName}」补货，到货要 ${x.cycle.low}–${x.cycle.high} 天，当前可售只能撑 ${x.cover} 天：到货前会断货${span(x.late)}`,
    );
  } else if (x.inTransitPending) {
    L.push(
      `- 按「${x.logisticsName}」补货，到货要 ${x.cycle.low}–${x.cycle.high} 天，比当前可售能撑的 ${x.cover} 天长；有在途库存，会不会断货要看在途哪天到，这里判不了`,
    );
  }
  return L;
}
// ---------------------------------------------------------------- 库存

/**
 * 压货了怎么办：先归因（能救的先救），再给处置顺序。不预测能清掉多少。
 * 只在卖家给了库龄或售罄率时才算——没给就说明手上看不出有压货，不替他假设。
 */
export function inventoryNext({
  stockAgeDays = null,
  sellThroughPct = null,
  priceVsCategory = null,
  priceUsd = null,
} = {}) {
  const age = num(stockAgeDays);
  const sellThrough = num(sellThroughPct);
  if (age === null && sellThrough === null) return {show: false};
  const diagnosis = diagnoseOverstock({
    daysOnHand: age,
    sellThroughPct: sellThrough,
    priceVsCategory: num(priceVsCategory),
  });
  const plan = liquidationPlan({diagnosis, canStillSell: true, unitValueUsd: num(priceUsd)});
  return {show: true, ageDays: age, diagnosis, plan};
}
export function inventoryLines(x) {
  const L = ['**压货了怎么办**（先判能不能救，再选清货的路；不预测能清掉多少）'];
  const dg = x.diagnosis;
  if (dg.tier) L.push(`- 库龄 ${x.ageDays} 天，落在「${dg.tier.label}」档：${dg.tier.reading}`);
  const fixLabel = {true: '能救', false: '救不了', partial: '只能缓解'};
  for (const h of dg.hits)
    L.push(`- 可能是「${h.label}」（${fixLabel[h.fixable] ?? '待核'}）：${h.why} → 第一步：${plain(h.firstMove)}`);
  if (!dg.hits.length) L.push(`- ${dg.note}`);
  if (x.plan.ok) {
    L.push('- 处置顺序：');
    for (const s of x.plan.steps) {
      // "先试能救的那几项"上面已经逐条列过（每条都带了第一步），这里不重复一遍
      if (dg.hits.length && /^先试能救的那几项：/.test(s)) continue;
      L.push(`  - ${plain(s)}`);
    }
    L.push(`- ${x.plan.note}`);
  }
  L.push('- 库龄附加费的分段与费率年年调整，这里不含金额：要算钱去官方仓储费页面现查');
  return L;
}
// ---------------------------------------------------------------- 定价与让利

/**
 * 让利之后的单件账（「投资测算硬规则」第 1 条：成交价进测算）。
 * 成交价 = 售价 × (1 − 折扣%)；按成交价百分比收的行（佣金 / 额外佣金）跟着缩小，
 * 其余行（货款、关税、头程、履约、退货预提）按不变算——偏保守。券的兑换费不在知识库里，不编，只在口径里点名没算。
 * @param {{price:number|null, costLines:Array<{key:string, usd:number, pct?:number|null}>, discountPct:number|null}} p
 * @returns {{dealPrice:number, profit:number, marginPct:number, delta:number, basis:string}|null} delta = 相对不让利少赚多少
 */
export function discountedProfit({price = null, costLines = [], discountPct = null} = {}) {
  const p = num(price);
  const d = num(discountPct);
  if (p === null || p <= 0 || d === null || d < 0 || d >= 100) return null;
  const dealPrice = round2(p * (1 - d / 100));
  const listProfit = round2(p - costLines.reduce((s, l) => s + l.usd, 0));
  let total = 0;
  let scaled = 0;
  for (const l of costLines) {
    // 只缩小"按售价百分比收"的行；平台按净收入算出来的佣金行没带 pct，按不变算（保守）
    const byPrice = (l.key === 'referral' || l.key === 'affiliate') && num(l.pct) !== null;
    if (byPrice) {
      scaled += 1;
      total += (l.usd * dealPrice) / p;
    } else {
      total += l.usd;
    }
  }
  const profit = round2(dealPrice - total);
  return {
    dealPrice,
    profit,
    marginPct: round1((profit / dealPrice) * 100),
    delta: round2(profit - listProfit),
    basis: scaled
      ? '佣金随成交价缩小；货款、关税、头程、履约、退货预提按不变算（偏保守）；券的兑换费没算（以平台当期为准）'
      : '这张表里没有按比例收的佣金行，所有费用都按不变算（偏保守）；券的兑换费没算（以平台当期为准）',
  };
}
/**
 * 定价与让利：标价能不能动 → 有哪几条路；打算让利几个点 → 券后的账和叠加漏算点。
 * `show` = 这一块有没有针对本品的话可说；没有就不出（不给每份档案都灌一遍通用建议）。
 */
export function pricingNext({
  price = null,
  costLines = [],
  complete = false,
  marginPct = null,
  priceVsCategory = null,
  reviewCount = null,
  priceLocked = false,
  discountPct = null,
} = {}) {
  const ratio = num(priceVsCategory);
  const reviews = num(reviewCount);
  const lowReviews = reviews !== null && reviews < LOW_REVIEWS;
  const margin = complete ? num(marginPct) : null;
  const decision = priceDecision({canCutPrice: !priceLocked, marginPct: margin, priceVsCategory: ratio, lowReviews});
  const d = num(discountPct);
  const after = d !== null && complete ? discountedProfit({price, costLines, discountPct: d}) : null;
  const check = d !== null ? promoCheck({discountPct: d, marginPct: margin, hasFixedFees: complete}) : null;
  // "价格和类目一个水平"不算针对本品的话（谁都能套），只有明显偏贵 / 偏便宜才算
  const show =
    d !== null ||
    priceLocked ||
    lowReviews ||
    decision.overpriced ||
    decision.underpriced ||
    (margin !== null && margin < 10);
  // 这张券要不亏，销量得涨多少：券后的总毛利要追平不让利时的总毛利。四则运算，在这里算。
  //   追平 ⇔ 销量 ×（1 + 涨幅）× 券后单件 = 销量 × 不让利单件 ⇒ 涨幅 = 每件少赚的 ÷ 券后单件
  //   券后单件 ≤ 0 时怎么涨都亏，记 null
  const liftPct = after && after.profit > 0 && after.delta < 0 ? Math.round((-after.delta / after.profit) * 100) : null;
  return {show, decision, after, check, liftPct, discountPct: d, lossAfterDiscount: Boolean(after && after.profit < 0)};
}

export function pricingLines(x, money) {
  const L = ['**定价与让利**（路径建议，不是定价结论）'];
  if (x.after) {
    L.push(
      `- 让利 ${x.discountPct}% 后：成交价约 ${money(x.after.dealPrice)}，单件毛利约 ${money(x.after.profit)}（占成交价 ${x.after.marginPct}%，也就是券后的盈亏平衡 ACOS）`,
    );
    L.push(`- 怎么算的：${x.after.basis}`);
    // 建议用券的同时把代价摆出来：不然"优先用券"会被读成"打折没事"
    if (x.after.profit <= 0) {
      L.push(`- 读法：券后每件就亏 ${money(Math.abs(x.after.profit))}——卖得越多亏得越多，只有目的是清库存才考虑`);
    } else if (x.liftPct !== null) {
      L.push(
        `- 读法：本来会买的人也用券，每件少赚 ${money(-x.after.delta)}；要多卖出来的件把它补回来，销量得涨约 ${x.liftPct}%（卖到原来的 ${(1 + x.liftPct / 100).toFixed(1)} 倍）这张券才不亏`,
      );
    }
  } else if (x.discountPct !== null) {
    L.push(`- 让利 ${x.discountPct}% 后的账算不出：成本行不全，先把成本补齐再决定让不让利`);
  }
  for (const w of x.check?.warnings ?? []) {
    // 已经按券后算过了，"要按最低成交价重算"这句通用提醒不再重复
    if (x.after && /按最低可能成交价/.test(w)) continue;
    L.push(`- 注意：${w}`);
  }
  if (x.after) {
    const stack = PROMO_STACK_TRAPS.find((t) => t.id === 'stacked-discount');
    L.push(`- 上面只算了你给的这一个折扣：${stack.trap}，${stack.fix}`);
  }
  for (const s of x.decision.steps) L.push(`- ${plain(s)}`);
  return L;
}
// ---------------------------------------------------------------- 拼装

/**
 * 拼出档案里的"下一步"四块。patent / restock / promo 由调用方先算好传进来。
 * @returns {{patent:object, logistics:object, inventory:object, pricing:object|null}}
 */
export function buildPlaybook({
  patent = null,
  restock = null,
  promo = null,
  dimsCm = null,
  weightKg = null,
  launchIn = null,
  inTransit = null,
  stockAgeDays = null,
  sellThroughPct = null,
  priceVsCategory = null,
  priceUsd = null,
  site = null,
} = {}) {
  return {
    patent: patentNext(patent),
    logistics: logisticsNext({dimsCm, weightKg, restock, launchIn, inTransit, site}),
    inventory: inventoryNext({stockAgeDays, sellThroughPct, priceVsCategory, priceUsd}),
    pricing: promo,
  };
}
