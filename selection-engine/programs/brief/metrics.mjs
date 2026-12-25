// metrics.mjs — 把各平台的类目快照行折算成日报统一的"需求/竞争/利润/进入成本/质量"
//
// 一条铁律：这里的每个派生值都写清 formula，并且只用平台实测字段做分子分母。
// 平台没给的字段就是 null，绝不用 0、行业均值或"经验值"补。日报负责把 null 显示成"缺"。
//
// 口径来源（与仓库其它模块保持同式，避免同一个词两种算法）：
//   利润率        = 平均单 listing 利润 ÷ 类目均价 × 100        （= economics 的 grossMarginPct 口径）
//   盈亏平衡 ACOS = 平均单 listing 利润 ÷ 类目均价 × 100        （= economics 的 breakEvenAcosPct 口径）
//       注意：它是否已扣广告费没有接口文档确认，所以日报把它标成"派生/上限参考"，不当作承诺。
//   单件广告成本  = 第1页日均广告预算 ÷ 第1页日均销量，或 CPC ÷ 购买转化率（两条独立口径，可互证）
//   实际 ACOS     = 单件广告成本 ÷ 客单价 × 100；客单价用哪个口径必须写在输出里（类目均价 vs 关键词 SERP 均价）
//   购买转化率    = sales_volume_90d ÷ click_90d × 100（platforms/amazon/keyword.mjs 同式）
//
// 类目行有两种形状（2026-11-24 手写归一化的 TikTok 老行、之后实采的适配器行），一律先过 rows.categoryView，
// 这里只认统一视图，不直接去 extra / competition 里翻字段——否则新采的行会被当成"没有竞争数据"。
import {fieldStatus, platformSpec, FIELD_KEYS, FIELD_LABELS} from './platforms.mjs';
import {categoryView} from './rows.mjs';
import {fmtInt, fmtMoney, fmtPct, MISSING} from './format.mjs';

/** 日报里必须原样展示的口径说明（JSON 里也带一份，报告可审计） */
export const ASSUMPTION_NOTES = [
  {
    id: 'marginPct',
    source: 'derived',
    formula: '平均单 listing 利润 ÷ 类目均价 × 100',
    note: '平台给的利润是"每个 listing 的平均利润"，不是你的实际毛利；它是否已扣广告费没有文档确认。',
  },
  {
    id: 'breakEvenAcosPct',
    source: 'derived',
    formula: '平均单 listing 利润 ÷ 类目均价 × 100（与 marginPct 同式）',
    note: '代入它作目标 ACOS 时净利约为 0；只能当"广告费上限"的参考线。',
  },
  {
    id: 'adCostPerOrder',
    source: 'derived',
    formula: '第1页日均广告预算 ÷ 第1页日均销量（交叉校验：CPC ÷ 购买转化率）',
    note: '两条口径独立算出来应当接近；不一致说明其中一个输入口径有问题，日报会标出来。',
  },
  {
    id: 'acosAtPrice',
    source: 'derived',
    formula: '单件广告成本 ÷ 客单价 × 100',
    note: '客单价口径必须在输出里写明（类目均价 / 关键词 SERP 均价）。同一 ACOS 换价格基数会翻转结论，不能只报一个数。',
  },
];

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** 关键词记录（marketRecord kind='keyword'）→ 日报用视图；兼容早期扁平结构 */
function keywordView(rec) {
  if (!rec) return null;
  const k = rec.keywords ?? rec;
  return {
    keyword: rec.id ?? rec.keyword ?? k.keyword ?? null,
    monthlySearchVolume: k.monthlySearchVolume ?? null,
    weeklySearchRank: k.weeklySearchRank ?? null,
    cpc: k.cpc ?? null,
    cpcMin: k.cpcMin ?? null,
    cpcMax: k.cpcMax ?? null,
    purchaseCvrPct: k.purchaseCvr ?? k.purchaseCvrPct ?? null,
    purchaseCvrBasis: k.purchaseCvrBasis ?? null,
    acosDerived: k.acosDerived ?? null,
    theoreticalAcos90d: k.theoreticalAcos90d ?? null,
    clickConversionRate90d: k.clickConversionRate90d ?? null,
    page1AdBudgetDaily: k.page1AdBudgetDaily ?? null,
    page1DailySales: k.page1DailySalesNeeded ?? k.page1DailySales ?? null,
    page2AdBudgetDaily: k.page2AdBudgetDaily ?? null,
    page3AdBudgetDaily: k.page3AdBudgetDaily ?? null,
    // keyword_detail 的 demand.avgPrice 是关键词 SERP 的均价（实测 storage organizer = $48.68），
    // 和类目均价（category_report = $17.78）是两个不同人群，日报必须分开标，不许混用。
    serpAvgPrice: isNum(rec.demand?.avgPrice) ? rec.demand.avgPrice : null,
    provenance: rec.provenance ?? null,
    relatedMarketIds: rec.relatedMarketIds ?? null,
  };
}

/** 给某个类目找关联关键词：用实测的 associated_with_category 关联表，不做模糊匹配 */
function findKeyword(market, keywords = []) {
  if (!market || !keywords.length) return null;
  const id = String(market.id);
  const hit = keywords.find((kw) => (kw.relatedMarketIds ?? []).map(String).includes(id));
  return hit ? keywordView(hit) : null;
}

/** 竞争事实：只列平台实测的集中度字段。TikTok 只有 top10 口径，别的平台是 top3 口径，不互相冒充 */
function competitionFacts(platform, view) {
  const facts = [];
  if (platform === 'tiktok') {
    if (isNum(view.top10ProductShare)) facts.push({label: 'top10 商品', value: fmtPct(view.top10ProductShare)});
    if (isNum(view.top10SellerShare)) facts.push({label: 'top10 卖家', value: fmtPct(view.top10SellerShare)});
    if (isNum(view.shopCount)) facts.push({label: '店铺数', value: fmtInt(view.shopCount)});
  } else {
    if (isNum(view.top3ProductShare)) facts.push({label: 'top3 商品', value: fmtPct(view.top3ProductShare)});
    if (isNum(view.top3BrandShare)) facts.push({label: 'top3 品牌', value: fmtPct(view.top3BrandShare)});
    if (isNum(view.top3SellerShare)) facts.push({label: 'top3 卖家', value: fmtPct(view.top3SellerShare)});
    if (isNum(view.amazonOwnedShare)) facts.push({label: '平台自营', value: fmtPct(view.amazonOwnedShare)});
    if (isNum(view.avgStar)) facts.push({label: '均分', value: `${view.avgStar.toFixed(2)}★`});
  }
  return facts;
}

/**
 * 单条类目市场 → 统一指标。
 * @param {string} platform
 * @param {object} market  快照类目行（marketRecord 或 2026-11-24 的 TikTok 老行）
 * @param {{keywords?: object[], keyword?: object}} [opts]
 */
export function marketMetrics(platform, market, {keywords = [], keyword = null} = {}) {
  const spec = platformSpec(platform);
  const view = categoryView(market) ?? {};
  const demand = market?.demand ?? {};
  const eco = market?.economics ?? {};
  const quality = market?.quality ?? {};
  const extra = market?.extra ?? {};
  const kw = keyword ? keywordView(keyword) : findKeyword(market, keywords);

  const price = isNum(view.avgPrice) ? view.avgPrice : isNum(eco.priceAvg) ? eco.priceAvg : null;
  const profitAvg = isNum(eco.profitAvg) ? eco.profitAvg : null;
  const profitMarginPct = isNum(profitAvg) && isNum(price) && price > 0 ? (profitAvg / price) * 100 : null;

  // 进入成本：两条独立口径 + 互证
  const page1Cac =
    isNum(kw?.page1AdBudgetDaily) && isNum(kw?.page1DailySales) && kw.page1DailySales > 0
      ? kw.page1AdBudgetDaily / kw.page1DailySales
      : null;
  const cpcCac =
    isNum(kw?.cpc) && isNum(kw?.purchaseCvrPct) && kw.purchaseCvrPct > 0 ? kw.cpc / (kw.purchaseCvrPct / 100) : null;
  const adCostPerOrder = page1Cac ?? cpcCac;
  const crossCheckDiff = isNum(page1Cac) && isNum(cpcCac) ? Math.abs(page1Cac - cpcCac) : null;
  const acosAtMarketPricePct =
    isNum(adCostPerOrder) && isNum(price) && price > 0 ? (adCostPerOrder / price) * 100 : null;
  const acosAtSerpPricePct = isNum(kw?.acosDerived) ? kw.acosDerived : null;
  const serpPrice = isNum(kw?.serpAvgPrice) ? kw.serpAvgPrice : null;

  const facts = competitionFacts(platform, view);
  const qualityRaw = extra.qualityRaw ?? {};

  const metrics = {
    platform,
    id: String(view.id ?? ''),
    name: view.name ?? null,
    // 展示名：category_report 不返回类目名时，日报显示 "类目 ID xxx"，不显示 null
    displayName: view.name ?? (view.id ? `类目 ID ${view.id}` : null),
    currency: view.currency ?? spec.currency ?? null,
    // 类目数据的统计窗口来自 platforms.mjs 那张表（Amazon Top100 / TikTok Top300），不在这里再写一遍
    scope: spec.marketScope ?? null,
    demand: {
      monthlySalesVolume: isNum(view.monthlySalesVolume) ? view.monthlySalesVolume : null,
      monthlySalesAmount: isNum(view.monthlySalesAmount) ? view.monthlySalesAmount : null,
      avgPrice: price,
      availableProductCount: isNum(demand.availableProductCount) ? demand.availableProductCount : null,
      productCount: isNum(demand.productCount) ? demand.productCount : null,
    },
    competition: {facts, scope: platform === 'tiktok' ? 'top10 口径' : 'top3 口径'},
    profit: {
      avg: profitAvg,
      min: isNum(eco.profitMin) ? eco.profitMin : null,
      max: isNum(eco.profitMax) ? eco.profitMax : null,
      marginPct: profitMarginPct,
      breakevenAcosPct: profitMarginPct,
    },
    entryCost: {
      cpc: kw?.cpc ?? null,
      cpcMin: kw?.cpcMin ?? null,
      cpcMax: kw?.cpcMax ?? null,
      page1AdBudgetDaily: kw?.page1AdBudgetDaily ?? null,
      page1DailySales: kw?.page1DailySales ?? null,
      page1Cac,
      cpcCac,
      adCostPerOrder,
      acosAtMarketPricePct,
      acosAtSerpPricePct,
      serpPrice,
      crossCheckDiff,
      crossCheckOk: isNum(crossCheckDiff) ? crossCheckDiff <= Math.max(0.05, adCostPerOrder * 0.01) : null,
      keyword: kw?.keyword ?? null,
      searchVolume: kw?.monthlySearchVolume ?? null,
    },
    quality: {
      returnRate: isNum(quality.returnRate) ? quality.returnRate : null,
      conversionRate: isNum(quality.conversionRate) ? quality.conversionRate : null,
      conversionRateRaw: qualityRaw.conversionRate ?? null,
      orderRateRaw: qualityRaw.orderRate ?? null,
    },
    sources: {market: view.provenance ?? null, keyword: kw?.provenance ?? null},
    // 5 个统一字段里，本平台声明"应该有"但这条记录没拿到的
    missingFields: [],
  };

  // 5 个统一字段的状态：native + 有值才算"有"
  const hasValue = {
    demand: isNum(metrics.demand.monthlySalesVolume) || isNum(metrics.demand.avgPrice),
    competition: facts.length > 0,
    profit: isNum(metrics.profit.avg) && isNum(metrics.profit.marginPct),
    entryCost: isNum(metrics.entryCost.adCostPerOrder) || isNum(metrics.entryCost.cpc),
    quality: isNum(metrics.quality.returnRate) || isNum(metrics.quality.conversionRate),
  };
  for (const f of FIELD_KEYS) {
    const st = fieldStatus(platform, f).status;
    if (st === 'native' && !hasValue[f]) metrics.missingFields.push(f);
  }
  metrics.hasValue = hasValue;
  metrics.fieldStatus = Object.fromEntries(FIELD_KEYS.map((f) => [f, fieldStatus(platform, f)]));
  return metrics;
}

/**
 * 统一 5 字段 → 日报文案（每个字段一行，缺就写明缺的原因，不写 0）。
 * 返回 [{key, label, text, missing, reason}]
 */
export function unifiedFieldLines(platform, metrics) {
  const st = (f) => fieldStatus(platform, f);
  const lines = [];
  // 金额按这条记录自己的币种印符号（日报不换算汇率）
  const money = (v) => fmtMoney(v, {currency: metrics.currency});

  const d = metrics.demand;
  lines.push({
    key: 'demand',
    label: FIELD_LABELS.demand,
    missing: !metrics.hasValue.demand,
    text: metrics.hasValue.demand
      ? [
          isNum(d.monthlySalesVolume) ? `月销 ${fmtInt(d.monthlySalesVolume)} 件` : null,
          isNum(d.monthlySalesAmount) ? `月销额 ${money(d.monthlySalesAmount)}` : null,
          isNum(d.avgPrice) ? `均价 ${money(d.avgPrice)}` : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : MISSING,
  });

  lines.push({
    key: 'competition',
    label: FIELD_LABELS.competition,
    missing: !metrics.hasValue.competition,
    text: metrics.hasValue.competition
      ? metrics.competition.facts.map((x) => `${x.label} ${x.value}`).join(' · ')
      : MISSING,
  });

  const p = metrics.profit;
  lines.push({
    key: 'profit',
    label: FIELD_LABELS.profit,
    missing: !metrics.hasValue.profit,
    text: metrics.hasValue.profit
      ? `平均 ${money(p.avg)}/件${isNum(p.max) || isNum(p.min) ? `（最高 ${money(p.max)} / 最低 ${money(p.min)}）` : ''} → 利润率 ${fmtPct(p.marginPct)}`
      : MISSING,
  });

  const e = metrics.entryCost;
  lines.push({
    key: 'entryCost',
    label: FIELD_LABELS.entryCost,
    missing: !metrics.hasValue.entryCost,
    text: metrics.hasValue.entryCost
      ? [
          isNum(e.cpc)
            ? `CPC ${money(e.cpc)}${isNum(e.cpcMin) && isNum(e.cpcMax) ? `（${money(e.cpcMin)}–${money(e.cpcMax)}）` : ''}`
            : null,
          isNum(e.adCostPerOrder) ? `单件广告成本 ${money(e.adCostPerOrder)}` : null,
          isNum(e.page1AdBudgetDaily) ? `第1页 ${money(e.page1AdBudgetDaily)}/天` : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : MISSING,
  });

  const q = metrics.quality;
  const qualityBits = [];
  if (isNum(q.returnRate)) qualityBits.push(`退货率 ${fmtPct(q.returnRate)}`);
  if (isNum(q.conversionRate)) qualityBits.push(`转化率 ${fmtPct(q.conversionRate)}`);
  else if (q.conversionRateRaw === 0) qualityBits.push('转化率 缺（接口返回 0，按未采到处理）');
  lines.push({
    key: 'quality',
    label: FIELD_LABELS.quality,
    missing: !metrics.hasValue.quality,
    text: qualityBits.length ? qualityBits.join(' · ') : MISSING,
  });

  for (const line of lines) {
    if (line.missing) {
      const s = st(line.key);
      line.reason = s.via ?? null;
      if (s.status === 'not_applicable') line.text = `不适用（${s.via}）`;
      else if (s.status === 'platform_gap') line.text = `**缺**（平台无此字段：${s.via}）`;
      else line.text = `**缺**（未采集：${s.via}）`;
    }
  }
  return lines;
}

/**
 * 广告费上限和利润率比一比（纯算术，不是评分，也不预测）。返回 {code, head, detail}：
 *   code: 'profitable' | 'unprofitable' | 'depends' | 'unknown'
 * "depends" 是刻意保留的结果：同一个 ACOS 换价格基数（类目均价 vs 关键词 SERP 均价）会翻转结论时，
 * 报一个"有空间"或"打不正"都是误导。
 */
export function profitJudgement(metrics) {
  const margin = metrics.profit.marginPct;
  const e = metrics.entryCost;
  const money = (v) => fmtMoney(v, {currency: metrics.currency});
  if (!isNum(margin)) {
    return {code: 'unknown', head: '不能判断（缺利润）', detail: '没有平台给的利润锚点，不能判断广告能否打正。'};
  }
  if (!isNum(e.adCostPerOrder)) {
    return {
      code: 'unknown',
      head: '不能判断（缺进入成本）',
      detail: `利润率 ${fmtPct(margin)} 可算，但没有 CPC/广告预算数据，不能判断广告能否打正。`,
    };
  }
  const acosMarket = e.acosAtMarketPricePct;
  const acosSerp = e.acosAtSerpPricePct;
  const marginVsMarket = isNum(acosMarket) ? margin - acosMarket : null;
  const marginVsSerp = isNum(acosSerp) ? margin - acosSerp : null;
  const flips = isNum(marginVsMarket) && isNum(marginVsSerp) && Math.sign(marginVsMarket) !== Math.sign(marginVsSerp);
  if (flips) {
    return {
      code: 'depends',
      head: '取决于定价带',
      detail:
        `按类目均价 ${money(metrics.demand.avgPrice)} 算 ACOS ${fmtPct(acosMarket)}，` +
        `${marginVsMarket >= 0 ? '低于' : '高于'}盈亏平衡 ${fmtPct(margin)}（${marginVsMarket >= 0 ? '有空间' : '打不正'}）；` +
        `按关键词 SERP 均价 ${money(e.serpPrice)} 算 ACOS ${fmtPct(acosSerp)}（${marginVsSerp >= 0 ? '有空间' : '打不正'}）。` +
        '两个价格基数差太多，结论取决于你实际卖在哪个价位。',
    };
  }
  const acos = acosMarket ?? acosSerp;
  const delta = margin - acos;
  return {
    code: delta >= 0 ? 'profitable' : 'unprofitable',
    head: delta >= 0 ? '广告有空间' : '广告打不正',
    detail: `ACOS ${fmtPct(acos)} ${delta >= 0 ? '低于' : '高于'}盈亏平衡 ${fmtPct(margin)}（差 ${fmtPct(Math.abs(delta))}）。`,
  };
}
