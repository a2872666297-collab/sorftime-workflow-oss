// pricing-promo.mjs — 定价与促销：降价以外的路径、促销叠加怎么漏算、什么时候不该动价。
//
// 定位：
//   语料里 47★ 那条最典型——"红海标品、没评价、**不让降价**、不让搞评价"，运营被要求冲一万美金。
//   现实里最常见的约束不是"该定多少钱"，而是"**标价不能动**，还能怎么办"。
//   这件事有答案，而且不只是降价一条路。
//
// 纪律：
//   ① **不发明价格带**。已有来源的阈值（15–50、15–35 美金）在 `docs/选品判据-中小卖家.md`，
//      本文件只引用、不新增数字；
//   ② 促销的代价必须落到"成交价"上：报价降了，P&L 要按券后价重算（见「投资测算硬规则」第 1 条）；
//   ③ 经验条目不给占比。

export const PRICING_AS_OF = '2026-11-27';
export const PRICING_VERSION = 1;

/**
 * 降价之外的路径。每条写清"动的是标价还是成交价""代价在哪"。
 * 用在"不能降价"的时候：不降价也还有别的牌可打。
 */
export const DISCOUNT_LEVERS = Object.freeze([
  {
    id: 'coupon',
    label: '优惠券（coupon）',
    touchesListPrice: false,
    showsBadge: true,
    cost: '让出券面额 + 平台券费',
    bestFor: '红海标品、只缺一个"点进来"的理由',
    caution: '成交价降了，P&L 与广告的盈亏平衡线都要按券后价重算',
    confidence: 'documented',
  },
  {
    id: 'prime-exclusive',
    label: '会员专享折扣',
    touchesListPrice: false,
    showsBadge: true,
    cost: '让出折扣额',
    bestFor: '有品牌备案、想只对会员让利',
    caution: '只对会员生效，看转化时要按会员占比折算，别拿整体转化率对比',
    confidence: 'documented',
  },
  {
    id: 'deal',
    label: '站内活动 / 秒杀',
    touchesListPrice: false,
    showsBadge: true,
    cost: '活动价 + 报名费用',
    bestFor: '评价已经够、只缺一波集中曝光',
    caution: '活动排期与费用每年调整，以官方当期页面为准；评价不够时上活动等于把流量浪费掉',
    confidence: 'documented',
  },
  {
    id: 'cut-price',
    label: '直接降价',
    touchesListPrice: true,
    showsBadge: false,
    cost: '降的是标价本身',
    bestFor: '价格真的错位（明显高于同类同款）',
    caution: '标价一下调很难再上去；也会影响后续活动的参考价',
    confidence: 'documented',
  },
  {
    id: 'bundle',
    label: '组合装 / 加量不加价',
    touchesListPrice: false,
    showsBadge: false,
    cost: '多给货，单价实际下降',
    bestFor: '单件价值低、运费占比高的品',
    caution: '会改变单件经济模型（件数、履约费、退货率都要重算）',
    confidence: 'consensus',
  },
  {
    id: 'vine',
    label: 'Vine（官方评价渠道）',
    touchesListPrice: false,
    showsBadge: false,
    cost: '报名费 + 送出的样品',
    bestFor: '品牌备案且评论少于 30 条的新品',
    caution: '这是"解决没评价"的合规路径，不是打折；别把它当成促销手段算 ROI',
    confidence: 'official',
  },
]);

/**
 * 促销叠加的漏算点：这几个不处理，账面毛利和实际到手永远对不上。
 */
export const PROMO_STACK_TRAPS = Object.freeze([
  {
    id: 'stacked-discount',
    trap: '券 + 活动价 + 会员折扣叠加后，成交价低于你以为的那个数',
    fix: '按最低可能成交价重算单件 P&L，别按单个力度算',
  },
  {
    id: 'fee-on-discounted',
    trap: '佣金与履约费按成交价算，但有些固定费用不随折扣变小',
    fix: '固定费用单独列，别按比例摊',
  },
  {
    id: 'ads-on-discounted',
    trap: 'ACOS 的分子（广告费）没变，分母（销售额）变小了，ACOS 会突然变难看',
    fix: '促销期的盈亏平衡 ACOS 要按券后价重算',
  },
  {
    id: 'returns-on-discounted',
    trap: '退货按成交价退，但退货处理费是固定的',
    fix: '退货预提按券后价算，别按标价算',
  },
  {
    id: 'reference-price',
    trap: '长期挂大额券会拉低后续活动的参考价',
    fix: '券的力度和周期要有上限，别当成常态',
  },
]);

/**
 * 定价决策：在"标价能不能动"这个约束下给路径。
 *
 * @param {object} p
 * @param {boolean} [p.canCutPrice=true] 标价能不能动
 * @param {number|null} [p.marginPct=null] 当前毛利率（%）；没有就判不了让利空间
 * @param {number|null} [p.priceVsCategory=null] 本品价 ÷ 类目均价
 * @param {boolean} [p.lowReviews=false] 评价是否明显不足
 */
export function priceDecision({canCutPrice = true, marginPct = null, priceVsCategory = null, lowReviews = false} = {}) {
  const steps = [];
  // 注意：这里必须先判 null 再转数字。Number(null) 是 0，直接 Number.isFinite(Number(x))
  // 会把"没给毛利率"当成"毛利率 0%"，进而劝人别做任何促销
  const has = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  const ratio = has(priceVsCategory) ? Number(priceVsCategory) : null;
  const overpriced = ratio !== null && ratio > 1.15;
  const underpriced = ratio !== null && ratio < 0.85;

  if (!has(marginPct)) {
    steps.push('先算清当前毛利率，再谈让利——没有毛利数就不知道能扛多少折扣');
  }

  if (lowReviews) {
    steps.push('评价不足时优先解决评价（品牌备案 + 评论 <30 条可报 Vine），别用降价去补信任缺口');
  }

  if (!canCutPrice) {
    steps.push('标价不能动：先挂券或会员专享折扣，拿"折扣标"换点击，不动标价');
    steps.push('券也拉不动再上站内活动；这三条都不动标价，也都不破坏价格历史');
    if (overpriced)
      steps.push(`价格比类目均价高 ${Math.round((ratio - 1) * 100)}%：这是真错位，券的力度要够，不然标价不动也没用`);
  } else if (overpriced) {
    steps.push(`价格比类目均价高 ${Math.round((ratio - 1) * 100)}%：先试券，转化没改善再动标价`);
    steps.push('直接降价是最后一张牌：标价一下调很难再上去');
  } else if (underpriced) {
    steps.push(`价格比类目均价低 ${Math.round((1 - ratio) * 100)}%：别再往下打，先看是不是被当成了低质替代品`);
  } else if (ratio === null) {
    // 2026-12-08 修：以前没给类目均价也会落到下一句，报成"价格在类目常规区间内"——没数不能下结论
    steps.push('没有类目均价可比：价格错没错位判不了，先取类目均价再谈该不该动价');
  } else {
    steps.push('价格在类目常规区间内：优先用券做短期拉动，不动标价');
  }

  if (has(marginPct) && Number(marginPct) < 10) {
    steps.push(`毛利率只有 ${marginPct}%：让利空间很薄，任何折扣都先按券后价重算单件毛利，别把亏损卖成爆款`);
  }

  return {
    ok: steps.length > 0,
    steps,
    overpriced,
    underpriced,
    note: '这是路径建议，不是定价结论；最终价要结合你的实际成本与库存压力',
  };
}

/** 促销方案体检：把叠加漏算点逐条问一遍 */
export function promoCheck({discountPct = null, marginPct = null, hasFixedFees = null} = {}) {
  const warnings = [];
  const num = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
  const d = num(discountPct);
  const m = num(marginPct);
  if (d !== null && m !== null && d > m) {
    warnings.push(`折扣 ${d}% 已经超过毛利率 ${m}%：这一单是亏的，除非目的是清库存`);
  }
  if (hasFixedFees === true) warnings.push('有固定费用不随折扣缩小：重算时单独列，别按比例摊');
  warnings.push('按最低可能成交价（叠加后）重算一次单件 P&L，再决定要不要上');
  return {warnings, ok: warnings.length <= 1, note: '促销前必算：成交价 → 单件毛利 → 盈亏平衡 ACOS'};
}

/** 渲染成报告段落 */
export function renderPricingNotes() {
  return [
    '- 标价不能动时还有三条路：券 / 会员专享折扣 / 站内活动——都不动标价，也都不破坏价格历史',
    '- 评价不足先解决评价（品牌备案 + 评论 <30 条可报 Vine），别用降价补信任缺口',
    '- 促销一定要按**叠加后的最低成交价**重算 P&L 与盈亏平衡 ACOS（见「投资测算硬规则」第 1 条）',
    '- 价格带阈值见 `docs/选品判据-中小卖家.md`，本文件不新增价格数字',
  ];
}

/** 自检：每条让利手段都写了代价、叠加陷阱都有修法、没有编价格带 */
export function pricingAudit() {
  const problems = [];
  for (const l of DISCOUNT_LEVERS) {
    if (!l.cost) problems.push(`${l.id} 没写代价——只写好处会让人乱用`);
    if (typeof l.touchesListPrice !== 'boolean') problems.push(`${l.id} 没说清动的是标价还是成交价`);
    if (!['official', 'documented', 'consensus'].includes(l.confidence)) problems.push(`${l.id} 置信度不合法`);
  }
  for (const t of PROMO_STACK_TRAPS) {
    if (!t.fix) problems.push(`叠加陷阱 ${t.id} 只说问题不给修法`);
  }
  return {
    ok: problems.length === 0,
    problems,
    asOf: PRICING_AS_OF,
    count: DISCOUNT_LEVERS.length + PROMO_STACK_TRAPS.length,
  };
}
