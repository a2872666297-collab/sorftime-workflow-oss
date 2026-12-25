// programs/select/card.mjs — 方案卡：四种选品策略 × 三个组合维度
//
// 维度划分：精铺/精品只是**选品策略**这一个维度，供应链/品牌/履约是另外三个独立维度。
//
// 所以一张卡 = 「按这个选品策略，能不能做」+「这个品的四维组合建议」+「你去核什么」。
//
// 三条纪律（本文件是唯一实现处）：
//   ① 结论必须明确：verdict 只有「能做 / 不做」两种。证据不足不是第三种结论——
//      照样给「能做」，但缺口必须写进核对清单（带阈值和核不过怎么办）。
//   ② 每条结论挂证据：{判据, 数值, 线, 口径, 来源}，口径只能是 实测/估算/推算。
//   ③ 缺数据不许静默通过：既不算 pass 也不算 fail，进 verify。

import {PREMIUM_TIERS} from '../../knowledge/premium-startup-costs.mjs';

export const MISSING = (v) =>
  v === null || v === undefined || v === '' || (typeof v === 'number' && !Number.isFinite(v));
export const NUM = (v) => {
  if (MISSING(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
export const r2 = (v) => (MISSING(v) ? null : Math.round(Number(v) * 100) / 100);
/** 阈值里的占位符：从本轮设置里取，不在策略文件里写死 */
export function resolveThreshold(line, ctx) {
  if (line.value === 'tier') {
    const tier = String(ctx.settings?.premiumTier ?? 'light');
    const info = PREMIUM_TIERS[tier] ?? PREMIUM_TIERS.light;
    return {value: info.marginMinPct, note: `${tier} 档`};
  }
  if (line.value === 'gapLine') {
    const g = NUM(ctx.meta?.gapThresholds?.main);
    return {value: g ?? 15, note: g === null ? '默认 15pt' : '本轮主力档线'};
  }
  return {value: line.value, note: null};
}
/**
 * 按 read 描述取数。拿不到返回 null——**绝不返回 0 或默认值**。
 * @returns {{value:number|boolean|null, note:string|null}}
 */
export function readValue(read, ctx) {
  const c = ctx.candidate ?? {};
  const r = read ?? {};
  if (r.from === 'candidate') return readCandidateValue(c, r, ctx);
  if (r.from === 'econ')
    return {value: NUM(c.econ?.[r.path]), note: c.econ?.costBasis ? `成本口径 ${c.econ.costBasis}` : null};
  if (r.from === 'derived' && r.id === 'revenueUsd') return readDerivedValue(c, r, ctx);
  if (r.from === 'capital') return {value: NUM(c.capital?.cashRequiredUsd), note: null};
  if (r.from === 'market') return readMarketValue(ctx.market ?? {}, r);
  if (r.from === 'supply') return readSupplyValue(c);
  if (r.from === 'patent') return readPatentValue(c);
  if (r.from === 'signals') return readSignalsValue(c, r);
  if (r.from === 'recon') return readReconValue(c, r, ctx);
  if (r.from === 'variations') return readVariationsValue(c);
  // variations / 任何还没接的取数：一律当"没拿到"，进核对清单。接上以后在这里加分支。
  return {value: null, note: null};
}

function readCandidateValue(c, r, ctx) {
  // 价格：priceUsd 是折算后的美元价。本位就是美元时 priceUsd 常常为空，
  // 这时才能拿 price 当美元用；非美元站拿 price 会比错价格带，宁缺勿错。
  if (r.path === 'priceUsd') {
    const usd = NUM(c.priceUsd);
    // 0 元不是价格，是"没采到"的哨兵：历史快照里 price 回 0，
    // 会让售价下限判 100% 不通过，把真爆款判成"不做"。
    if (usd !== null && usd > 0) return {value: usd, note: '折美元'};
    const cur = String(ctx.meta?.currency ?? '').toUpperCase();
    if (cur === 'USD') {
      const p = NUM(c.price);
      return {value: p !== null && p > 0 ? p : null, note: p > 0 ? '本位美元' : null};
    }
    return {value: null, note: null};
  }
  return {value: NUM(c[r.path]), note: null};
}

function readDerivedValue(c, r, ctx) {
  const sales = NUM(c.salesMonthly);
  if (sales === null) return {value: null, note: null};
  const usd = NUM(c.priceUsd);
  const cur = String(ctx.meta?.currency ?? '').toUpperCase();
  // 2026-12-01 实测（Shopee）：这条线的阈值是美元（≥3000美元），可这里以前是
  // `priceUsd ?? price` —— 非美元站没有折算价时会拿新币当美元比，S$291 直接跟 $3000 比。
  // 折不出美元就算不出来，判 unknown，不拿本币顶（同上一条 priceUsd 的纪律）。
  const price = usd !== null && usd > 0 ? usd : cur === 'USD' ? NUM(c.price) : null;
  if (price === null || price <= 0) {
    return {value: null, note: cur && cur !== 'USD' ? `售价是 ${cur}、没折成美元，算不出美元月销额` : null};
  }
  return {value: sales * price, note: usd !== null && usd > 0 ? '月销 × 折美元售价' : '月销 × 售价'};
}

function readMarketValue(m, r) {
  if (r.path === 'headroom') return {value: NUM(m.headroom?.pct), note: null};
  if (r.path === 'returnRate') return {value: NUM(m.returnRate), note: null};
  if (r.path === 'newShare') return {value: NUM(m.newProduct3mShare), note: null};
  return {value: NUM(m[r.path]), note: null};
}

function readSupplyValue(c) {
  // "有没有拿到报价"：只看有没有成本数，不看是哪种口径（口径在证据行的 note 里标出来）
  const landed = NUM(c.econ?.landedCost);
  const basis = c.econ?.costBasis ?? null;
  if (landed === null && !basis) return {value: null, note: null};
  return {value: Boolean(basis ?? landed !== null), note: basis ? `口径 ${basis}` : null};
}

function readPatentValue(c) {
  const p = c.patent;
  if (!p) return {value: null, note: null};
  const level = String(p.riskLevel ?? '').toLowerCase();
  if (!level)
    return {value: null, note: p.error ? `专利源报错：${String(p.error).slice(0, 40)}` : '查了但没返回风险等级'};
  return {value: !['medium', 'high'].includes(level), note: `风险等级 ${level}`};
}

function readSignalsValue(c, r) {
  // 深挖阶段已经采到的对手侧信号（c.signals）。只判断"有没有采到"，不做数值裁决。
  const v = c.signals?.[r.path];
  if (!v) return {value: null, note: c.signals?.error ? `信号采集中断：${c.signals.error}` : null};
  if (r.path === 'ads') {
    const has = Number(v.keywordCount) > 0 || Number(v.records) > 0;
    return {value: has ? true : null, note: `${v.keywordCount ?? 0} 个词 / ${v.campaignCount ?? 0} 个广告组`};
  }
  if (r.path === 'traffic') return {value: Number(v.count) > 0 ? true : null, note: `${v.count ?? 0} 个词有曝光`};
  if (r.path === 'seller')
    return {
      value: v.productCount !== null || v.nationality ? true : null,
      note: [v.nationality, v.productCount].filter((x) => x !== null && x !== undefined).join(' / '),
    };
  return {value: null, note: null};
}

function readReconValue(c, r, ctx) {
  // 侦察事实（2026-12-01 补）：以前采到了只贴在"情报"段，不参与判断。
  // 现在按亚马逊官方卖家博客「选品八大指标」的原话口径，把 SERP 数据算成两条可判的线：
  //   指标六：首页 25% 的产品评论 <100 → 这个类目能接受新面孔（阈值 25% 出自原文，不自己编）；
  //   指标七：首页存在「评论 <100 且月销额 >$5,000」的品 → 新面孔真赚得到钱（存在性，≥1 个）。
  if (r.path === 'serpNewFaceShare' || r.path === 'serpLowReviewRevenue') {
    const s = c.serpSlots;
    if (!s || s.error)
      return {value: null, note: s?.error ? `搜索结果取数失败：${s.error}` : '本轮没跑 --recon，搜索结果没采'};
    const organic = Number(s.organic);
    if (!Number.isFinite(organic) || organic <= 0) return {value: null, note: '搜索结果为空或格式没认出'};
    const low100 = Number(s.lowReview100);
    if (!Number.isFinite(low100)) return {value: null, note: '这条搜索结果没有评论数字段'};
    if (r.path === 'serpNewFaceShare') {
      return {value: Math.round((low100 / organic) * 1000) / 10, note: `前 ${organic} 位里 ${low100} 个评论<100`};
    }
    const hi = Number(s.lowReview100HighRevenue);
    return {
      value: Number.isFinite(hi) ? hi : null,
      note: `前 ${organic} 位里「评论<100 且月销额≥$5000」的品 ${Number.isFinite(hi) ? hi : '?'} 个`,
    };
  }
  if (r.path === 'lowPriceShare') {
    const b = ctx.market?.lowPriceBand;
    if (!b || b.error) return {value: null, note: b?.error ?? '低价商城数据没采到'};
    if (b.notListed) return {value: 0, note: '不在低价榜上（低价带还没压到这个类目）'};
    const v = NUM(b.lowPriceSalesShare);
    return {value: v, note: v === null ? null : '低价段占类目月销比重'};
  }
  return {value: null, note: null};
}

function readVariationsValue(c) {
  const n = NUM(c.variations?.count);
  if (n === null) return {value: null, note: c.variations?.error ?? null};
  return {value: n, note: `${n} 个变体`};
}
/** 判一条线。三态：pass / fail / unknown。unknown 不是"过"，也不是"不过"。 */
export function evaluateLine(line, ctx) {
  const {value, note} = readValue(line.read, ctx);
  const th = resolveThreshold(line, ctx);
  if (MISSING(value)) return {status: 'unknown', value: null, threshold: th.value, note, thresholdNote: th.note};
  if (line.op === 'bool')
    return {status: value ? 'pass' : 'fail', value, threshold: null, note, thresholdNote: th.note};
  const n = NUM(value);
  if (n === null) return {status: 'unknown', value: null, threshold: th.value, note, thresholdNote: th.note};
  const status =
    line.op === 'max'
      ? n <= th.value
        ? 'pass'
        : 'fail'
      : line.op === 'min'
        ? n >= th.value
          ? 'pass'
          : 'fail'
        : 'unknown';
  return {status, value: n, threshold: th.value, note, thresholdNote: th.note};
}
/** 一句话结论：用最靠前的几条"过了的否决线"拼，不编没数据的话 */
export function thesisOf(evidence, strategy) {
  const pick = (key) => evidence.find((x) => x.key === key);
  const bits = [];
  const price = pick('product.priceMin') ?? pick('product.priceMax');
  const review = pick('product.reviewMax');
  const sales = pick('product.revenueMin') ?? pick('product.salesMin');
  const weight = pick('product.weightKgMax');
  if (price) bits.push(`售价 $${r2(price.value)}`);
  if (review) bits.push(`评论 ${Math.round(review.value)} 条`);
  if (sales)
    bits.push(
      sales.key === 'product.revenueMin' ? `月销额 $${Math.round(sales.value)}` : `月销 ${Math.round(sales.value)} 件`,
    );
  if (weight) bits.push(`${r2(weight.value)}kg`);
  const head = bits.length ? bits.join('、') : '关键数据本轮没采到';
  return `${head}——${strategy.id === 'jingpu' ? '轻小件 + 低评论门槛，符合精铺的试款位' : strategy.id === 'puhuo' ? '低价 + 低评论门槛，符合铺货条件' : '客单与量级够撑一次重投入'}`;
}
// ── 判据 vs 排序──────────────────────────────
//
// 连续数字（评论数、售价、重量）不画硬线、不做一票否决：
// 148 条评论能过、152 条不过；24.99 能过、25.19 不过——同一个品，被一条线劈成两种命运。
//
// 现在的分法：
//   ① 只有**非黑即白**的才一票否决（CRITICAL）：禁区/侵权命中、算不出成本、钱不够。
//   ② 其余连续指标只影响**分数与名次**：
//        - 全部过线            → 能做
//        - 有不过、但都在 50% 以内 → 擦线（排出来看，别扔）
//        - 有一条差超过 50%     → 不做（那不是"差一点"，是方向不对）
//   ③ 所有品按分数排序，卡上标名次与得分——**排序优先，筛选兜底**。
export const CRITICAL_KEYS = new Set([
  'cap.supplyQuote', // 没有报价 = 算不出账，不是差一点，是完全判断不了
  'capital.cashRequiredUsd', // 钱不够 = 真做不了
  'cap.patent', // 专利命中 = 法律风险，不能"擦线"
]);
/** 差得有多远：0 = 刚好踩线，1 = 差一倍 */
export function shortfallOf(line, value) {
  if (value === null || value === undefined || line.value === null || line.value === undefined) return null;
  if (typeof line.value !== 'number') return null;
  const th = line.value;
  if (!Number.isFinite(th) || th === 0) return null;
  return line.op === 'max' ? (value - th) / Math.abs(th) : (th - value) / Math.abs(th);
}
/** 单条线得分：过线 1 分；差在 20% 内 0.5 分；更差 0 分 */
export function lineScore(status, ratio) {
  if (status === 'pass') return 1;
  if (status !== 'fail') return null; // 未知不计分，也不给分
  if (ratio === null) return 0;
  return ratio <= 0.2 ? 0.5 : 0;
}
