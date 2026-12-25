// inputs.mjs — 把 platforms/core/schema.mjs 归一化后的记录翻译成单件经济模型的输入，并给每个输入盖 source。
//
// 只吃归一化记录（marketRecord / productRecord），不吃原始 MCP 响应：
// -1/""/rate=0 的语义由平台适配器负责（schema.num/rate），经济学层再猜一次就会有两套口径。
//
// 关键口径（docs/UPGRADE-SPEC.md §4.2）：
//   购买转化率优先用适配器由 sales_volume_90d / click_90d 推出的 keywords.purchaseCvr，
//   其次用 search_conversion_rate_90d（平台声明值，与上面是恒等式）。
//   click_conversion_rate_90d 只作旁证：实测它不是购买转化率，误用它算 ACOS 会得到 243%。

import {num, rate} from '../platforms/core/schema.mjs';
import {deriveAcosPct} from './formulas.mjs';
import {cnyPerUsdNow, cnyToUsd} from './config.mjs';
import {estimateFreight, platformFeeProfile} from './platform-fees.mjs';

export const ROUND3 = (v) => (v === null || v === undefined ? null : Math.round(v * 1000) / 1000);
export function evidenceOf(rec, extra = {}) {
  const p = rec?.provenance ?? null;
  return {...(p ?? {}), ...extra};
}
/** 类目记录 → 退货率/类目均价（source 全部 mcp；缺就是 null） */
export function fromMarketRecord(market) {
  const notes = [];
  const returnRate = num(market?.quality?.returnRate);
  const priceAvg = num(market?.economics?.priceAvg) ?? num(market?.demand?.avgPrice);
  const profitAvg = num(market?.economics?.profitAvg);
  const conversionRate = market?.quality?.conversionRate ?? null;
  if (returnRate === null)
    notes.push('类目退货率未采到（category_report.return_rate 为 null）→ 净利无法计算，不能按 0 算');
  if (conversionRate === null)
    notes.push('conversion_rate 为 null（实测 0 表示"没采到"）：本模型不用它，广告侧用点击→成交转化率');
  return {
    returnRate:
      returnRate === null
        ? null
        : {
            value: returnRate,
            unit: '%',
            source: 'mcp',
            basis: 'category_report.return_rate（平台实测）',
            evidence: evidenceOf(market),
          },
    priceAvg:
      priceAvg === null
        ? null
        : {
            value: priceAvg,
            unit: market?.currency ?? 'USD',
            source: 'mcp',
            basis: 'category_report.category_products_price[0] = 类目均价（非单品价）',
            evidence: evidenceOf(market),
          },
    // 平台自己给的"每 listing 平均利润"。口径不透明（不知道它扣了哪些费），只作量级参照，
    // 不参与本模型任何计算——我们的净利必须由成本链算出来。
    profitAvg:
      profitAvg === null
        ? null
        : {
            value: profitAvg,
            unit: market?.currency ?? 'USD',
            source: 'mcp',
            basis: 'category_report.category_products_price[3] = 平台口径平均利润（含平台自身成本，口径不透明）',
            evidence: evidenceOf(market),
          },
    conversionRate,
    notes,
  };
}
/** 商品记录 → 售价（单品价，优先于类目均价）。schema.productRecord 不带币种，沿用调用方给的站点币种。 */
export function fromProductRecord(product, {currency = 'USD'} = {}) {
  const price = num(product?.price);
  if (price === null) return null;
  return {
    value: price,
    unit: currency,
    source: 'mcp',
    basis: 'product_search.price（平台实测单品售价）',
    evidence: evidenceOf(product),
  };
}
/**
 * 关键词记录 → CPC / 购买转化率 / 关键词级 ACOS。
 * purchaseCvr 优先取适配器推导值（derived，来自 sales/clicks），其次 search_conversion_rate_90d（mcp）。
 * click_conversion_rate_90d 永不参与 CVR/ACOS，只作为 evidence 留档。
 */
export function adInputsFromMarketRecord(keywordRec) {
  const kw = keywordRec?.keywords ?? {};
  const evidence = evidenceOf(keywordRec);
  const notes = [];
  const warnings = [];
  const cpc = num(kw.cpc);
  const declaredSearch = rate(kw.searchConversionRate90d);
  const clickConversionRate90d = num(kw.clickConversionRate90d);

  let purchaseCvrPct = num(kw.purchaseCvr);
  let cvrSource = kw.purchaseCvrSource ?? (purchaseCvrPct === null ? null : 'derived');
  let cvrBasis = kw.purchaseCvrBasis ?? null;
  if (purchaseCvrPct === null && declaredSearch !== null) {
    purchaseCvrPct = declaredSearch;
    cvrSource = 'mcp';
    cvrBasis = 'keyword_detail.search_conversion_rate_90d';
    notes.push('purchaseCvr 缺失，退回 search_conversion_rate_90d（平台声明值，与 sales/clicks 恒等）');
  }
  if (purchaseCvrPct !== null && cvrBasis === null) cvrBasis = 'adapter purchaseCvr';
  if (purchaseCvrPct !== null && cvrSource === null) cvrSource = 'derived';

  let identityOk = null;
  if (purchaseCvrPct !== null && declaredSearch !== null) {
    identityOk = Math.abs(purchaseCvrPct - declaredSearch) <= 0.05;
    if (!identityOk) {
      warnings.push(
        `购买转化率自相矛盾：purchaseCvr=${ROUND3(purchaseCvrPct)}% vs search_conversion_rate_90d=${declaredSearch}%（差 ${ROUND3(
          Math.abs(purchaseCvrPct - declaredSearch),
        )}pp > 0.05），数据需复核后再用`,
      );
    }
  }
  if (kw.purchaseCvrIdentityOk === false && identityOk !== false) identityOk = false;

  if (clickConversionRate90d !== null) {
    notes.push(
      `click_conversion_rate_90d=${clickConversionRate90d}% 仅作旁证：实测它不是购买转化率（同一个关键词里 0.45/(0.38%×48.68)=243% 的 ACOS 是荒谬值），已排除在 CVR/ACOS 计算之外`,
    );
  }
  if (purchaseCvrPct === null) {
    const hint =
      clickConversionRate90d !== null
        ? '（记录里只有 click_conversion_rate_90d，它是口径不明的旁证，不能当购买转化率）'
        : '';
    warnings.push(`缺购买转化率：需要 sales_volume_90d/click_90d 或 search_conversion_rate_90d${hint}`);
  }

  const avgPrice = num(keywordRec?.demand?.avgPrice);
  const keywordAcosPct =
    deriveAcosPct({cpc, purchaseCvrPct, price: avgPrice}) === null
      ? null
      : {
          value: deriveAcosPct({cpc, purchaseCvrPct, price: avgPrice}),
          unit: '%',
          source: 'derived',
          basis: 'CPC / (购买转化率/100 × SERP 客单价) × 100；与 amazon/keyword.mjs deriveAcos 同式',
          evidence: {...evidence, avgPriceSource: 'search_result_product_stats.avg_price'},
        };

  return {
    cpc:
      cpc === null
        ? null
        : {value: cpc, unit: 'USD/点击', source: 'mcp', basis: 'keyword_detail.cpc（平台实测）', evidence},
    purchaseCvrPct:
      purchaseCvrPct === null
        ? null
        : {
            value: purchaseCvrPct,
            unit: '%',
            source: cvrSource,
            basis: cvrBasis,
            evidence: {...evidence, identityOk},
          },
    keywordAcosPct,
    clickConversionRate90d,
    identityOk,
    notes,
    warnings,
    missing: [...(cpc === null ? ['cpc'] : []), ...(purchaseCvrPct === null ? ['purchaseCvrPct'] : [])],
  };
}
/** 币种对 → 汇率（config 假设）。已知币种对直接由 config 推，未知返回 null 交给 missing。 */
export function fxFor({cogsCurrency, priceCurrency, fxRate, warnings}) {
  if (fxRate !== undefined && fxRate !== null) {
    if (typeof fxRate === 'object') return fxRate;
    warnings.push('fxRate 未标注来源，按 config 假设处理');
    return {
      value: num(fxRate),
      unit: `${priceCurrency}/${cogsCurrency}`,
      source: 'config',
      basis: '调用方提供的汇率（假设）',
    };
  }
  if (!cogsCurrency || cogsCurrency === priceCurrency) return null;
  if (cogsCurrency === 'CNY' && priceCurrency === 'USD') {
    const now = cnyPerUsdNow();
    const fx = cnyToUsd();
    return {
      value: fx.value,
      unit: 'USD/CNY',
      source: now.live ? 'live' : 'config',
      basis: `${fx.basis}`,
    };
  }
  if (cogsCurrency === 'USD' && priceCurrency === 'CNY') {
    const now = cnyPerUsdNow();
    return {
      value: now.value,
      unit: 'CNY/USD',
      source: now.live ? 'live' : 'config',
      basis: now.basis,
    };
  }
  warnings.push(`未知币种对 ${cogsCurrency}→${priceCurrency}：请显式传 fxRate，否则净利保持 null`);
  return null;
}
export function wrapNumber(value, unit, basis, warningsFlag) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') return value;
  const parsed = num(value);
  if (parsed === null) return null;
  if (warningsFlag) warningsFlag(parsed);
  return {value: parsed, unit, source: 'config', basis};
}

/**
 * 组装 computeUnitEconomics 的完整输入。
 *
 * @param {object} p
 * @param {object} [p.market]    category_report 归一化记录（退货率/类目均价）
 * @param {object} [p.keyword]   keyword_detail 归一化记录（CPC/购买转化率）
 * @param {object} [p.product]   product_search 归一化记录（单品售价）
 * @param {number|object} [p.cogs] 采购成本；对象形式 {value|amount, currency, source, basis}
 * @param {string} [p.cogsCurrency] 采购币种（cogs 为裸数字时必填才能换算）
 * @param {number|object} [p.fxRate] 1 采购币种 = fxRate 售价币种；不传则 CNY/USD 用 config
 * @param {number} [p.weightKg]  单件发货重量（kg）；缺了就取不到头程
 * @param {'sea'|'air'} [p.freightMode]
 * @param {number|object} [p.targetAcosPct] 目标 ACOS（广告费/售价）
 * @param {number} [p.targetDailyProfit] 目标日利润
 * @param {number} [p.upfrontCost] 前期投入（备货/认证/拍摄等）
 * @param {number} [p.projectedDailySales] 计划日销量（回本周期用）
 * @param {number} [p.extraVariablePct] 额外变动费率（关税/达人佣金等）
 * @param {string} [p.platform]
 */
export function buildOfferInputs(p = {}) {
  const warnings = [];
  const notes = [];
  const offer = {};
  const missing = [];

  const platform = p.platform ?? p.market?.platform ?? p.keyword?.platform ?? p.product?.platform ?? null;
  const currency = p.currency ?? p.market?.currency ?? 'USD';
  const marketInputs = fromMarketRecord(p.market);
  notes.push(...marketInputs.notes);
  applyReturnRateInput(p, marketInputs, offer, warnings);

  const price = resolveOfferPrice(p, currency, marketInputs, offer, warnings);
  const cogsCurrency = p.cogsCurrency ?? (typeof p.cogs === 'object' ? p.cogs?.currency : null) ?? null;
  const priceCurrency = price?.unit === 'CNY' ? 'CNY' : currency;

  applyAdInputsForOffer(p, offer, warnings, notes);
  applyCogsInput(p, cogsCurrency, priceCurrency, offer, warnings);
  applyFxInput(p, cogsCurrency, priceCurrency, offer, warnings);
  applyExplicitFreight(p, offer);
  const assumedFulfillment = resolveAssumedFulfillment(p);
  applyDutyInput(p, priceCurrency, offer, warnings);
  applyTargetAndPlanInputs(p, priceCurrency, offer, warnings);

  const feeProfile = resolveFeeProfile(p, platform, price);
  applyFeeProfileOutcome({p, platform, feeProfile, offer, notes, warnings});
  applyAssumedFulfillment(assumedFulfillment, offer, warnings, notes);

  appendMissingOfferFields(offer, missing);

  const sourcesFor = (wanted) =>
    Object.fromEntries(
      Object.entries(offer)
        .filter(([, v]) => v && v.source === wanted)
        .map(([k, v]) => [
          k,
          {value: v.value, unit: v.unit ?? null, basis: v.basis ?? null, evidence: v.evidence ?? null},
        ]),
    );

  return {
    platform,
    currency: priceCurrency,
    cogsCurrency: cogsCurrency ?? priceCurrency,
    offer,
    missing,
    warnings,
    notes,
    platformFees: feeProfile,
    platformAnchor:
      marketInputs.priceAvg || marketInputs.profitAvg
        ? {
            priceAvg: marketInputs.priceAvg ?? null,
            profitAvg: marketInputs.profitAvg ?? null,
            grossMarginPct:
              marketInputs.priceAvg?.value && marketInputs.profitAvg?.value
                ? Math.round((marketInputs.profitAvg.value / marketInputs.priceAvg.value) * 10000) / 100
                : null,
            note: '平台口径参照（非本模型输出）：毛利率 = 平台平均利润 / 类目均价；口径不透明，只作量级对照',
          }
        : null,
    measured: sourcesFor('mcp'),
    assumed: sourcesFor('config'),
    derived: sourcesFor('derived'),
    provenance: {
      market: p.market?.provenance ?? null,
      keyword: p.keyword?.provenance ?? null,
      product: p.product?.provenance ?? null,
    },
  };
}

function applyReturnRateInput(p, marketInputs, offer, warnings) {
  // 退货率：显式传入优先，其次用 market 记录。
  // 只认 market 会让调用方传的 returnRate: 5.9 被**静默忽略**，净收入直接算不出来。
  if (p.returnRate !== undefined && p.returnRate !== null) {
    const rv = num(p.returnRate);
    if (rv !== null) {
      const src = p.returnRateSource ? String(p.returnRateSource) : null;
      // 带着来源说明进来的人工退货率，按"假设值"包装（2026-12-08）：成本明细里看得出这是人给的还是平台实测的，
      // 以前只存一个裸数字，下游只能报"未声明来源"
      offer.returnRate = src ? {value: rv, unit: '%', source: 'config', basis: src} : rv;
      // 非亚马逊四个平台都不给退货率，毛利就算不出。允许调用方显式给（卖家按经验填 / 按行业基准估），
      // 但必须说清"这是人给的、不是平台实测"——否则读报告的人会当成实测数据。
      warnings.push(
        src
          ? `退货率是人工给的（${src}），不是平台实测：净收入/毛利都建立在这个假设上`
          : 'returnRate 由调用方直接传入且无 provenance：按平台实测处理，但来源不可追溯',
      );
    } else {
      warnings.push('returnRate 传入值无法解析为数值，已忽略');
    }
  } else if (p.market && marketInputs.returnRate) {
    offer.returnRate = marketInputs.returnRate;
  }
}

function resolveOfferPrice(p, currency, marketInputs, offer, warnings) {
  // 售价：单品价 > 显式传入 > 类目均价（类目均价只能做类目级测算，会显式警告）
  const productPrice = p.product ? fromProductRecord(p.product, {currency}) : null;
  let price = productPrice;
  if (!price && p.price !== null && p.price !== undefined) {
    if (typeof p.price === 'object') {
      price = p.price;
    } else if (num(p.price) !== null) {
      price = {value: num(p.price), unit: currency, source: 'mcp', basis: '调用方传入的售价（未附 provenance）'};
      warnings.push('price 由调用方直接传入且无 provenance：按平台实测处理，但来源不可追溯');
    }
  }
  if (!price) price = marketInputs.priceAvg;
  if (price) {
    offer.price = price;
    if (!productPrice && (p.price === null || p.price === undefined)) {
      warnings.push('price 取类目均价（非单品价）：单品测算请传 product（product_search 结果）');
    }
  }
  return price;
}

function applyAdInputsForOffer(p, offer, warnings, notes) {
  // 广告输入
  const ad = adInputsFromMarketRecord(p.keyword);
  warnings.push(...ad.warnings);
  notes.push(...ad.notes);
  if (ad.cpc) offer.cpc = ad.cpc;
  if (ad.purchaseCvrPct) offer.purchaseCvrPct = ad.purchaseCvrPct;
  if (ad.keywordAcosPct) notes.push(`关键词级 ACOS（供交叉校验，不直接当单件模型目标）= ${ad.keywordAcosPct.value}%`);
}

function applyCogsInput(p, cogsCurrency, priceCurrency, offer, warnings) {
  // 采购成本
  if (p.cogs !== null && p.cogs !== undefined) {
    if (typeof p.cogs === 'object') {
      const value = num(p.cogs.value ?? p.cogs.amount);
      if (value === null) {
        warnings.push('cogs 对象无法解析出数值，按缺失处理');
      } else {
        offer.cogs = {
          value,
          unit: cogsCurrency ?? priceCurrency,
          currency: cogsCurrency ?? null,
          source: p.cogs.source ?? 'config',
          basis: p.cogs.basis ?? '采购成本（调用方未标注依据）',
          evidence: p.cogs.evidence ?? null,
        };
        if (!p.cogs.source) warnings.push('cogs 未标注 source，默认按 config 假设处理（接入 1688 实测后应改为 mcp）');
      }
    } else {
      const value = num(p.cogs);
      if (value !== null) {
        offer.cogs = {
          value,
          unit: cogsCurrency ?? priceCurrency,
          currency: cogsCurrency ?? null,
          source: 'config',
          basis: '采购成本假设（调用方只给了数字，未给来源）',
        };
        warnings.push('cogs 只给了数字：按 config 假设处理，请在接入 1688 报价后改为 mcp');
      }
    }
  }
}

function applyFxInput(p, cogsCurrency, priceCurrency, offer, warnings) {
  // 汇率（只在币种不同时需要）
  const fx = fxFor({cogsCurrency, priceCurrency, fxRate: p.fxRate, warnings});
  if (fx && fx.value !== null) offer.fxRate = fx;
}

function applyExplicitFreight(p, offer) {
  // 头程：调用方显式给了就用；否则等下面平台费率档按计费重估（渠道默认海运普船，见 freight-rates.mjs）
  if (p.freight && typeof p.freight === 'object') {
    offer.freight = p.freight;
  }
}

function resolveAssumedFulfillment(p) {
  // 履约费的人工假设：调用方显式给了（带 source / basis 的对象）先记着（2026-12-08）。平台没有核实过的履约费率时
  // （Shopee 尾程、Temu），由卖家给一个假设值——必须说清是人工假设，不许被读成平台费率。
  // 平台费率档算得出真费率的（WFS / FBT / FBA），以平台为准，人工假设只在没有平台费率时顶上。
  const assumedFulfillment = p.fulfillment && typeof p.fulfillment === 'object' ? p.fulfillment : null;
  return assumedFulfillment;
}

function applyDutyInput(p, priceCurrency, offer, warnings) {
  // 进口关税/件：joinSupply 用税号分层算完后传进来；不传就由 unit-economics 按 0 计并警告
  if (p.duty !== null && p.duty !== undefined) {
    if (typeof p.duty === 'object') {
      const value = num(p.duty.value);
      if (value !== null) {
        offer.duty = {
          ...p.duty,
          value,
          unit: p.duty.unit ?? priceCurrency,
          source: p.duty.source ?? 'mcp',
          basis: p.duty.basis ?? '进口关税/件（按税号分层算）',
        };
      } else {
        warnings.push('duty 对象无法解析出数值，按缺失处理（毛利不扣关税）');
      }
    } else if (num(p.duty) !== null) {
      offer.duty = {
        value: num(p.duty),
        unit: priceCurrency,
        source: 'config',
        basis: '调用方传入的关税/件（未附来源）',
      };
      warnings.push('duty 只给了数字：按调用方假设处理，请附税号与税率来源');
    }
  }
}

function applyTargetAndPlanInputs(p, priceCurrency, offer, warnings) {
  // 目标与计划（都是我们的口径 → config）
  const targetAcos = wrapNumber(p.targetAcosPct, '%', '目标投放 ACOS（广告费/售价口径）', () =>
    warnings.push('targetAcosPct 未标注来源，按 config 目标口径处理'),
  );
  if (targetAcos) offer.targetAcosPct = targetAcos;
  const targetDailyProfit = wrapNumber(p.targetDailyProfit, priceCurrency + '/日', '目标日利润（经营目标）');
  if (targetDailyProfit) offer.targetDailyProfit = targetDailyProfit;
  const upfrontCost = wrapNumber(p.upfrontCost, priceCurrency, '前期投入（备货+认证+拍摄等）');
  if (upfrontCost) offer.upfrontCost = upfrontCost;
  const projectedDailySales = wrapNumber(p.projectedDailySales, '件/日', '计划日销量（经营假设）');
  if (projectedDailySales) offer.projectedDailySales = projectedDailySales;
  const extra = wrapNumber(p.extraVariablePct, '%净收入', '额外变动费率（关税/达人佣金等，我们的假设）');
  if (extra) offer.extraVariablePct = extra;
}

function resolveFeeProfile(p, platform, price) {
  // 平台费率：能确定平台就合并进来（source 由各平台费率模块自己标注）。
  // 平台特有口径以 profile 为准（例：temu 全托管的头程按 0、不套通用头程）。
  const feeProfile = platform
    ? platformFeeProfile(platform, {
        category: p.category,
        weightKg: p.weightKg,
        weightLb: p.weightLb,
        // 包装尺寸：有就走 FBA 官方体积重规则，没有才退回近似档位
        dimsCm: p.dimsCm,
        dimsIn: p.dimsIn,
        date: p.date,
        site: p.site ?? p.market?.site ?? null,
        promoXtra: p.promoXtra ?? false,
        mall: p.mall ?? false,
        // 托管模式与手填的佣金可以挂在商品对象上带进来（选品流程的 product：Temu 半托管 --temu-mode=semi --temu-commission-pct）
        mode: p.mode ?? p.product?.mode ?? null,
        manualCommissionPct: p.manualCommissionPct ?? p.product?.manualCommissionPct ?? null,
        units: p.units ?? 1,
        freightChannel: p.freightChannel ?? null,
        freightCnyPerKg: p.freightCnyPerKg ?? null,
        textile: p.textile ?? false,
        // 阶梯佣金（服装/杂货/个护）需要总售价才能定档，缺了就只返回费率并标 needsSalePrice
        salePrice: num(price?.value ?? price),
      })
    : null;
  return feeProfile;
}

function applyFeeProfileOutcome({p, platform, feeProfile, offer, notes, warnings}) {
  if (feeProfile) {
    for (const key of ['referralPct', 'fulfillment', 'extraVariablePct', 'freight']) {
      if (!offer[key] && feeProfile[key]) offer[key] = feeProfile[key];
    }
    notes.push(...feeProfile.notes);
    if (feeProfile.missing.length)
      warnings.push(`${platform} 费率缺字段：${feeProfile.missing.join('、')}（见 platform-fees.mjs）`);
  } else {
    if (platform)
      warnings.push(`平台 ${platform} 未接入费率配置：referralPct/fulfillment 需要调用方提供，否则净利为 null`);
    // 没有平台费率档时头程照算：按计费重 × 渠道参考价，别让整条链因为缺头程算不出
    if (!offer.freight && num(p.weightKg) !== null && num(p.weightKg) > 0) {
      const f = estimateFreight({
        weightKg: p.weightKg,
        weightLb: p.weightLb,
        dimsCm: p.dimsCm,
        freightChannel: p.freightChannel,
        freightCnyPerKg: p.freightCnyPerKg,
        textile: p.textile,
      });
      if (f && f.value !== null) offer.freight = f;
      else if (f) warnings.push(`头程算不出：${f.basis}`);
    }
  }
}

function applyAssumedFulfillment(assumedFulfillment, offer, warnings, notes) {
  if (!offer.fulfillment && assumedFulfillment) {
    offer.fulfillment = assumedFulfillment;
    if (assumedFulfillment.source === 'config')
      warnings.push(
        `履约费是人工给的假设（${assumedFulfillment.basis ?? '未附依据'}），不是平台费率：毛利建立在这个假设上`,
      );
  } else if (offer.fulfillment && assumedFulfillment && offer.fulfillment !== assumedFulfillment) {
    notes.push('履约费以平台费率档为准；给的人工假设没有用上');
  }
}

function appendMissingOfferFields(offer, missing) {
  for (const field of [
    'price',
    'cogs',
    'freight',
    'returnRate',
    'cpc',
    'purchaseCvrPct',
    'referralPct',
    'fulfillment',
  ]) {
    if (!offer[field]) missing.push(field);
  }
}
