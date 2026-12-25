// inventory-health.mjs — 库存健康：库龄怎么看、滞销怎么归因、清货走哪条路。
//
// 定位：
//   planning-lead-times.mjs 管两头——**什么时候下单**、**钱什么时候回**。
//   中间那段没人管：货到了卖不动，压在手里的库龄在涨。卖家最常问的那句
//   "这批货砸手里了怎么办"，之前没有框架回答。
//
// 纪律：
//   ① **费率不写死**。库龄分段与仓储费每年调整，本文件只给"判定顺序"和"该查什么"，
//      具体金额去官方页现查（AGENTS.md 铁律 4：阈值标出处，自己定的线要说清是自己定的）；
//   ② 清货渠道只说"适合什么、代价是什么"，不给"能清掉多少"——那取决于品，不取决于框架；
//   ③ 语料派生的条目**不给占比**（个人经历 ≠ 统计样本）。

export const INVENTORY_AS_OF = '2026-11-27';
export const INVENTORY_VERSION = 1;

/**
 * 库龄分段：只用来分档判断，**不含费率**。
 * 亚马逊的库龄附加费分段与费率会调整，必须现查官方仓储费页面再算钱。
 */
export const AGING_TIERS = Object.freeze([
  {key: 'fresh', label: '0–90 天', daysMin: 0, daysMax: 90, reading: '正常周转区间，先看动销不看库龄'},
  {key: 'slow', label: '91–180 天', daysMin: 91, daysMax: 180, reading: '已经跑输大盘：要么定价错，要么流量入口没打开'},
  {
    key: 'stale',
    label: '181–270 天',
    daysMin: 181,
    daysMax: 270,
    reading: '进入库龄附加费区间（费率以官方为准），清货要开始算',
  },
  {key: 'dead', label: '271 天以上', daysMin: 271, daysMax: null, reading: '长库龄：越拖越贵，且占用补货资金与库容'},
]);

/** 库龄落在哪一档；没给天数就返回 null，不猜
 * （注意：必须先判 null 再转数字——Number(null) 是 0，会返回"0–90 天"，这是本项目的老坑） */
export function agingTier(daysOnHand) {
  if (daysOnHand === null || daysOnHand === undefined || daysOnHand === '') return null;
  const n = Number(daysOnHand);
  if (!Number.isFinite(n) || n < 0) return null;
  return AGING_TIERS.find((t) => n >= t.daysMin && (t.daysMax === null || n <= t.daysMax)) ?? null;
}

/**
 * 滞销的几种原因：处置方式完全不同，先归类再动手。
 * 顺序按"能不能救"排：能救的在前，救不了的直接走清货，别在错的方向上耗时间。
 */
export const OVERSTOCK_CAUSES = Object.freeze([
  {
    id: 'traffic',
    label: '入口没打开（不是卖不动，是没人看见）',
    signals: ['动销低但同时期类目在涨', '广告曝光少', '关键词覆盖窄'],
    fixable: true,
    firstMove: '先按 listing-optimization.mjs 的归因顺序查流量入口，别急着降价',
  },
  {
    id: 'pricing',
    label: '定价错位（价格带对不上）',
    signals: ['浏览有点击没转化', '同类目同款明显更低价', '上了券之后转化立刻改善'],
    fixable: true,
    firstMove: '先试券/专享折扣，不动标价（见 pricing-promo.mjs）',
  },
  {
    id: 'season',
    label: '过季（时间点错过）',
    signals: ['带明确旺季月份', '旺季已过', '去年同期动销正常'],
    fixable: false,
    firstMove: '留着等下一个旺季要付库龄成本，先算"存一年 vs 现在清"哪个亏得少',
  },
  {
    id: 'quality',
    label: '品质或退货问题（评分拖死）',
    signals: ['评分明显低于类目', '差评集中在同一问题', '退货率高'],
    fixable: 'partial',
    firstMove: '先按 return-reasons.mjs 判能不能救（改图文/改包装/动供应链），救不了就别补货',
  },
  {
    id: 'infringement',
    label: '侵权下架（货还在，链接没了）',
    signals: ['listing 被下架', '收到侵权通知'],
    fixable: false,
    firstMove: '见 patent-risk.mjs：先解决链接，再谈库存；清货前提是能合法再卖',
  },
  {
    id: 'competition',
    label: '竞争格局变了（对手焊死或价格战）',
    signals: ['类目 Top3 份额上升', '对手大幅降价', '你的价格带被穿透'],
    fixable: false,
    firstMove: '这类别硬扛：算清清货回收额，把资金挪到下一批',
  },
]);

/**
 * 滞销归因。只归类、给第一步，**不预测能清掉多少**。
 * @param {{daysOnHand?:number, sellThroughPct?:number, returnRatePct?:number, seasonEnded?:boolean, infringement?:boolean, priceVsCategory?:number}} ctx
 */
export function diagnoseOverstock(ctx = {}) {
  const tier = agingTier(ctx.daysOnHand);
  const hits = [];
  const add = (id, why) => {
    const c = OVERSTOCK_CAUSES.find((x) => x.id === id);
    if (c) hits.push({id: c.id, label: c.label, why, fixable: c.fixable, firstMove: c.firstMove});
  };
  if (ctx.infringement) add('infringement', '链接已经不在了，任何清货都要先解决合法性');
  if (ctx.seasonEnded) add('season', '旺季已过，补货和清货的账要分开算');
  if (Number.isFinite(ctx.returnRatePct) && ctx.returnRatePct >= 10)
    add('quality', `退货率 ${ctx.returnRatePct}% 已在高位，先查退货原因再谈清货`);
  if (Number.isFinite(ctx.priceVsCategory) && ctx.priceVsCategory > 1.15)
    add('pricing', `价格比类目均价高 ${Math.round((ctx.priceVsCategory - 1) * 100)}%，先试券再谈降价`);
  if (Number.isFinite(ctx.sellThroughPct) && ctx.sellThroughPct < 20)
    add('traffic', `售罄率只有 ${ctx.sellThroughPct}%，先确认是不是根本没人看到`);
  return {
    tier,
    hits,
    // 优先级：能救的先救（traffic/pricing/quality），救不了的直接进清货
    fixable: hits.filter((h) => h.fixable === true),
    notFixable: hits.filter((h) => h.fixable === false),
    note:
      hits.length === 0
        ? '没有足够信号判断滞销原因：给库龄 / 售罄率 / 退货率 / 价格对比中的至少两项，否则只能写"待核"'
        : `库龄 ${ctx.daysOnHand ?? '?'} 天${tier ? `（${tier.label}：${tier.reading}）` : ''}；先处理"能救"的那几项，救不了的直接算清货回收额`,
  };
}

/**
 * 清货渠道：适合什么、代价是什么。
 * **不给"能清掉多少"**——那取决于品，不取决于框架。
 * Temu 那两条来自卖家语料（多人说法一致），属 consensus 不是平台口径。
 */
export const CLEARANCE_CHANNELS = Object.freeze([
  {
    id: 'coupon',
    label: '站内券 / 专享折扣',
    fit: '还能卖的品，只是想提转化',
    cost: '让出折扣额 + 券费；不动标价，不伤价格历史',
    caution: '成交价降了，P&L 要按券后价重算（见「投资测算硬规则」第 1 条）',
    confidence: 'documented',
  },
  {
    id: 'deal',
    label: '站内活动 / 秒杀',
    fit: '评价已经够、只缺曝光',
    cost: '活动价 + 报名费；效果依赖当期流量',
    caution: '活动排期与费用每年变，以官方当期页面为准',
    confidence: 'documented',
  },
  {
    id: 'temu',
    label: '转到 Temu 低价清',
    fit: '**低客单、轻小件、价格敏感、没有品牌溢价**的标准款',
    cost: '利润极薄；大件、功能复杂的品很难清',
    caution: '语料里多人提到：同一款在亚马逊卖的同时去 Temu 挂低价，有被判站外低价、丢购物车的风险——先确认合规再上',
    confidence: 'consensus',
  },
  {
    id: 'remove',
    label: '移除 / 销毁',
    fit: '侵权、品质报废、清货收入抵不过移除费',
    cost: '移除费或销毁费；货彻底没了',
    caution: '侵权品先解决合法性，再谈移除到哪里',
    confidence: 'documented',
  },
  {
    id: 'wholesale',
    label: '批发 / 分销给同行',
    fit: '还有正价空间的品，只是自己卖不动',
    cost: '让掉大部分利润；要找接盘的人',
    caution: '别把"能找到人接"当成一定能谈到价',
    confidence: 'consensus',
  },
]);

/**
 * 清货决策树：先判"能不能救"，再判"哪种渠道代价最小"。
 * @param {{diagnosis?:object, canStillSell?:boolean, unitValueUsd?:number}} p
 */
export function liquidationPlan({diagnosis = null, canStillSell = true, unitValueUsd = null} = {}) {
  if (!diagnosis || !diagnosis.hits?.length) {
    return {ok: false, steps: [], note: '没有归因结果就不给清货方案——先跑 diagnoseOverstock()'};
  }
  const steps = [];
  if (diagnosis.fixable.length) {
    steps.push(`先试能救的那几项：${diagnosis.fixable.map((h) => h.label).join('、')}`);
    steps.push('给一个观察窗口（例如两周），指标没改善再进清货，别边救边清');
  }
  if (canStillSell) {
    steps.push('还能卖：先走站内券 / 专享折扣，不动标价');
    steps.push('券也拉不动再考虑站内活动；Temu 只适合低客单轻小件，且要先确认站外低价合规');
  } else {
    steps.push('已经不能正常卖（下架/侵权/过季）：直接算回收额，别在站内继续投入');
    steps.push('比较"移除或销毁"与"批发给同行"哪个回收得多；两个都低于移除费就走销毁');
  }
  if (Number.isFinite(unitValueUsd) && unitValueUsd < 5) {
    steps.push(`单件价值只有 $${unitValueUsd}：清货渠道的收入可能抵不过操作成本，先算清再说`);
  }
  return {ok: true, steps, note: '这是顺序建议，不是"能清掉多少"的预测；回收额要用你手上的实际报价算'};
}

/** 渲染成报告段落 */
export function renderInventoryNotes({daysOnHand = null, sellThroughPct = null} = {}) {
  const t = agingTier(daysOnHand);
  const L = [];
  if (t) L.push(`- 库龄 ${daysOnHand} 天，落在「${t.label}」档：${t.reading}`);
  if (Number.isFinite(sellThroughPct)) L.push(`- 售罄率 ${sellThroughPct}%`);
  L.push('- 库龄附加费的分段与费率年年调整，**本文件不含金额**：要算钱去官方仓储费页面现查');
  L.push('- 清货渠道只给"适合什么、代价是什么"，不给"能清掉多少"——那取决于品，不取决于框架');
  return L;
}

/** 自检：不含金额、每个原因都有第一步、语料条目不给占比 */
export function inventoryAudit() {
  const problems = [];
  for (const t of AGING_TIERS) {
    if (!t.reading) problems.push(`库龄档 ${t.key} 没写怎么读`);
    if (/\$\d|元/.test(t.reading)) problems.push(`库龄档 ${t.key} 里出现了金额——费率不许写死`);
  }
  for (const c of OVERSTOCK_CAUSES) {
    if (!c.firstMove) problems.push(`${c.id} 没写第一步该干什么`);
    if (!['boolean', 'string'].includes(typeof c.fixable)) problems.push(`${c.id} 的 fixable 不合法`);
  }
  if (/\d+\s*%/.test(JSON.stringify(OVERSTOCK_CAUSES.map((c) => c.label)))) problems.push('原因标签里出现了百分比');
  return {
    ok: problems.length === 0,
    problems,
    asOf: INVENTORY_AS_OF,
    count: OVERSTOCK_CAUSES.length + CLEARANCE_CHANNELS.length,
  };
}
