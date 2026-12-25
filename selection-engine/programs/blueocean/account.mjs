// account.mjs — 选品闭环的"算账 + 货源"一步（2026-12-11 用户定调：账、货源都要在选品里闭环）
//
// 为什么复用 runDeepDive：选品和深挖各写一套成本表，迟早对不上。
// 这里直接用深挖的同一套（1688 图搜报价 → 关税分层 → 头程 → 佣金/履约/退货 → 毛利），
// 只关掉深挖里和选品无关的社交、专利（专利前面已经单独查过）、图搜相似品、品牌画像。
//
// 结果不猜：
//   · 1688 没报价 → 不进"可做"（不是"没货"，是"没拿到价"）
//   · 成本缺项 → 不进"可做"
//   · 毛利低于自定线 → 不进"可做"
//   · 报价库存没返回（null）→ 缺证据不进候选；库存显示 0 自 2026-12-25 起只作提醒、不计等级（补货前仍先向供应商确认库存）
//   · 扣广告后不赚钱/算不出 → 不进候选

import {quoteFit} from '../../economics/quote-fit.mjs';
import {runDeepDive} from '../dive/flow.mjs';
import {createSelectAdapter} from '../select/adapters/index.mjs';

/** 选品闭环的判读线（自定线，可改） */
export const ACCOUNT_LINES = Object.freeze({
  minMarginPct: 15,
});
/**
 * 算账那趟深挖的取数开关（2026-12-14 从 accountPick 里提出来，好让测试盯住）。
 * variants 原来写的是 false：算账是 12-11 留痕重置以来唯一真实跑过的亚马逊深挖，
 * 关了它 → 留痕里 product_variations 一条都没有（环节链 Listing 诊断的「变体族」、
 * 深挖档案的「变体族」节都拿不到数）。1 次调用换一份完整档案，改回 true，不许再关。
 */
export const ACCOUNT_DIVE_OPTIONS = Object.freeze({
  // 专利前面已经查过（关键词 + 外观图搜），这里不重复花；
  // 社交、图搜相似品、品牌画像、AI 解读都和选品闭环无关，关掉
  noPatent: true,
  patentLegalLookups: 0,
  noSocial: true,
  variants: true,
  content: true,
  imageSimilar: false,
  buyerQuestions: false,
  brandProfile: false,
  aiReport: false,
  refresh: false,
  noSupply: false,
});
export const num = (v) => {
  if (v === null || v === undefined) return null;
  const text = String(v).replace(/[%,$]/g, '').trim();
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
};
/**
 * 从深挖的 dossier 里抽选品要的账。
 * @param {{dossier?:object, supply?:object}} res
 * @returns {object}
 */
export function accountFromDive(res = {}) {
  const d = res.dossier ?? {};
  const quote = res.supply?.quote ?? null;
  const supplyLog = Array.isArray(res.supply?.log) ? res.supply.log : [];
  const imageSearchUsed = supplyLog.some((x) => String(x?.step ?? '').startsWith('ali1688.image_search'));
  const keywordSearchUsed = supplyLog.some((x) => String(x?.step ?? '').startsWith('ali1688.keyword_search'));
  const variationCount = num(res.supply?.variations?.count);
  const variationError = res.supply?.variations?.error ?? null;
  const skuCount = num(quote?.skuCount);
  const supplyGaps = [];
  if (!quote) {
    supplyGaps.push('没拿到 1688 同款报价（不是"没货"：可能是图片/词搜没命中或接口空）');
    if (!imageSearchUsed) supplyGaps.push('没有跑过 1688 图搜');
  } else {
    if (quote.placeholder === true)
      supplyGaps.push('1688 详情返回全零占位（价格/阶梯/库存都没返回）：按 unknown 处理，不是真实报价，也不是“没货”');
    if (num(quote.listedPriceCny) === null) supplyGaps.push('1688 列表价未返回');
    if (skuCount && !(variationCount > 0))
      supplyGaps.push(`1688 规格明细未返回（详情 sku_count=${skuCount}）；要看规格得看页面/问供应商`);
    if (!imageSearchUsed) supplyGaps.push('未跑 1688 图搜（只用了关键词搜索）');
    if (imageSearchUsed && quote.source !== 'image') supplyGaps.push('图搜没拿到有效报价，最终报价来自关键词搜索');
  }
  if (variationError) supplyGaps.push(`1688 规格接口失败：${variationError}`);
  const complete = d.totals?.complete === true;
  // dive 的 costLines 是数组（[{key,label,usd,...}]），测试夹具可能是对象；两种都认
  const costMap = Array.isArray(d.costLines)
    ? Object.fromEntries(d.costLines.map((x) => [x.key, x]))
    : (d.costLines ?? {});
  const line = (k) => {
    const x = costMap[k];
    return x ? {usd: x.usd ?? null, source: x.source ?? null, basis: x.basis ?? null} : null;
  };
  return {
    complete,
    goods: line('goods'),
    duty: line('duty'),
    freight: line('freight'),
    referral: line('referral'),
    fulfillment: line('fulfillment'),
    returns: line('returns'),
    // 账不全时不把"缺了货款/头程"的部分毛利当毛利，避免报告里出现 58.2% 这种假数
    totalCost: complete ? num(d.totals?.totalCost) : null,
    priceUsd: num(d.totals?.price),
    grossProfit: complete ? num(d.totals?.grossProfit) : null,
    grossMarginPct: complete ? num(d.totals?.grossMarginPct) : null,
    breakEvenAcosPct: complete ? num(d.totals?.breakEvenAcosPct) : null,
    adCostPerOrder: num(d.ads?.adCostPerOrderUsd),
    netAfterAd: complete ? num(d.totals?.netProfitAfterAd) : null,
    missing: Array.isArray(d.missing) ? d.missing.slice(0, 8) : [],
    quote: quote
      ? {
          id: quote.productId ?? quote.offerId ?? null,
          title: quote.title ?? null,
          url: quote.url ?? null,
          cny: num(quote.unitPriceCny),
          moq: num(quote.moq ?? quote.minOrderQty),
          stock: num(quote.stockCount),
          // 1688 详情里 stock_count=0 且 min_order_quantity=0 是"没返回"的哨兵，不是真没货
          stockSentinel: num(quote.stockCount) === 0 && num(quote.minOrderQty ?? quote.moq) === 0,
          sales30d: num(quote.sales30d),
          store: quote.storeName ?? null,
          // 2026-12-15：货源证据自动带全——列表价、主图、规格、同款判断理由、来源
          listedPriceCny: num(quote.listedPriceCny),
          detailPriceCny: num(quote.detailPriceCny),
          photo: quote.photo ?? null,
          skuCount,
          variationCount,
          variationSamples: (res.supply?.variations?.sample ?? []).slice(0, 3).map((v) => ({
            name: v?.name ?? v?.sku_name ?? v?.skuName ?? null,
            price: num(v?.price),
            offerPrice: num(v?.offerPrice ?? v?.offer_price),
            stock: num(v?.stock),
            weight: num(v?.weight),
            dimsCm: [num(v?.length), num(v?.width), num(v?.height)],
          })),
          variationError,
          source: quote.source ?? null,
          matchReason: quote.matchReason ?? null,
          tierCount: num(quote.tierCount),
          packMultiplier: num(quote.packMultiplier),
          priceBasis: quote.priceBasis ?? null,
          // B 级参考价的区间（最低/中位/最高）；算账用中位（quote.cny）
          priceRangeCny: quote.priceRangeCny
            ? {
                min: num(quote.priceRangeCny.min),
                mid: num(quote.priceRangeCny.mid),
                max: num(quote.priceRangeCny.max),
                samples: num(quote.priceRangeCny.samples),
              }
            : null,
          placeholder: quote.placeholder === true,
          placeholderReason: quote.placeholderReason ?? null,
          grade: quote.grade ?? null,
          gradeLabel: quote.gradeLabel ?? null,
          gradeReasons: Array.isArray(quote.gradeReasons) ? quote.gradeReasons : [],
          shippingOrigin: quote.shippingOrigin ?? null,
          onlineDate: quote.onlineDate ?? null,
          score: num(quote.score),
          reviewCount: num(quote.reviewCount),
          repurchaseRate: num(quote.repurchaseRate),
        }
      : null,
    sourceFound: Boolean(quote) && quote.placeholder !== true,
    // 2026-12-23：没拿到报价的原因与 1688 人工核价线索透传（仅供报告展示与人工核价，不参与判定）
    bGradeSkipReason: res.supply?.bGradeSkipReason ?? null,
    supplyLeads: (Array.isArray(res.supply?.supplyLeads) ? res.supply.supplyLeads : []).slice(0, 5).map((s) => ({
      productId: s?.productId ?? null,
      title: s?.title ?? '',
      url: s?.url ?? null,
      listedPriceCny: num(s?.listedPriceCny),
      moq: num(s?.moq),
      reason: s?.reason ?? '',
    })),
    quoteFit: quote ? quoteFit(quote.title, res.pick?.title ?? res.title ?? d.title ?? '') : null,
    supplyMissing: Array.isArray(res.supply?.missing) ? res.supply.missing.slice(0, 6) : [],
    supplyCaveats: Array.isArray(res.supply?.caveats) ? res.supply.caveats.slice(0, 3) : [],
    supplyGaps: supplyGaps.slice(0, 8),
    imageSearchUsed,
    keywordSearchUsed,
  };
}
/**
 * 账 + 货源判读：能不能进"可做"。
 * @param {object} account accountFromDive 的产出
 * @param {{minMarginPct?:number}} [lines]
 * @returns {{level:'ok'|'watch'|'bad', reasons:string[]}}
 */
/** 2026-12-18 用户定调：B 级（相似商品参考价，未验证同款）默认有库存，不看 1688 库存返回 */
export function isBGradeQuote(quote) {
  if (!quote) return false;
  // 只有“过筛同类挂牌价”的参考价（priceBasis=similar-listing）才走 B 级默认有库存；
  // 详情价但库存 0/未返回虽然价格等级是 B，库存仍由原库存硬门处理，不跳过。
  if (quote.grade) return quote.grade === 'B' && quote.priceBasis === 'similar-listing';
  return quote.priceBasis === 'similar-listing';
}
export function accountVerdict(account = {}, lines = ACCOUNT_LINES) {
  const reasons = [];
  const failureCodes = [];
  const missingCodes = [];
  // 2026-12-25 用户定调：1688 接口显示库存 0（含库存/起订量都为 0 的未返回哨兵）不作为评级项，只作提醒（不进 missingCodes）
  const reminders = [];
  const fail = (code, reason) => {
    failureCodes.push(code);
    reasons.push(reason);
  };
  const miss = (code, reason) => {
    missingCodes.push(code);
    reasons.push(reason);
  };
  const margin = num(account.grossMarginPct);
  const stock = num(account.quote?.stock);
  const bGrade = isBGradeQuote(account.quote);
  const placeholder = account.quote?.placeholder === true;
  if (!account.sourceFound)
    miss(
      placeholder ? 'QUOTE_PLACEHOLDER' : 'QUOTE_MISSING',
      placeholder
        ? '1688 详情全零占位（价格/起订/库存都没返回）：按 unknown 处理，不是 0 元/没货，先向供应商确认'
        : '1688 没找到同款报价（不是"没货"，是"没拿到价"）',
    );
  if (!account.complete) miss('COST_INCOMPLETE', `成本算不全（${(account.missing ?? []).join('、') || '缺项'}）`);
  if (margin === null) miss('MARGIN_UNKNOWN', '毛利算不出');
  else if (margin <= 0) fail('MARGIN_NONPOSITIVE', `毛利 ${margin}% ≤ 0`);
  else if (margin < lines.minMarginPct)
    fail('MARGIN_BELOW_TARGET', `毛利率 ${margin}% < ${lines.minMarginPct}%（自定线）`);
  const bad = failureCodes.length > 0;
  const stockSentinel = Boolean(account.quote?.stockSentinel);
  // 拿货价只有售价 2%：多半是单件/配件（例如 12 孔挞模配到单只蛋挞杯），不是整套同款。
  // 这种报价算出来的高毛利是假的，不能进候选，也不能当 supply pending。
  const goodsUsd = num(account.goods?.usd);
  const priceUsd = num(account.priceUsd);
  const implausibleGoods = goodsUsd !== null && priceUsd !== null && priceUsd > 0 && goodsUsd < priceUsd * 0.02;
  const quoteMismatch = account.quoteFit?.fit === 'mismatch';
  if (!bad && implausibleGoods) {
    missingCodes.push('QUOTE_IMPLAUSIBLE');
    reasons.push(
      `拿货价 $${goodsUsd} 只有售价的 ${((goodsUsd / priceUsd) * 100).toFixed(1)}%：疑似单件/配件报价，不是整套同款，毛利不当真`,
    );
  }
  if (!bad && quoteMismatch) {
    missingCodes.push('QUOTE_MISMATCH');
    reasons.push(`报价件数不一致（${(account.quoteFit.reasons ?? []).join('；')}）：毛利按错规格算，先换同规格报价`);
  }
  if (!bad && account.quote && !placeholder && !bGrade && stock === null) {
    missingCodes.push('STOCK_UNCONFIRMED');
    reasons.push('1688 库存没返回：不能证明有现货，待核实');
  } else if (!bad && account.quote && !placeholder && !bGrade && stock === 0) {
    // 2026-12-25 用户定调：1688 接口显示库存 0 不再当评级项/缺口，只记一条提醒；下单前仍需向供应商确认
    reminders.push(
      stockSentinel
        ? '1688 库存/起订量都没返回（0 视为未提供）：下单前向供应商确认（仅提醒，不计入等级）'
        : '1688 报价库存 0（起订量有值）：下单前向供应商确认（仅提醒，不计入等级）',
    );
  }
  // level 只表达经济性结论：bad=确认不达线；unknown/watch=证据不足或待核。
  const level = bad
    ? 'bad'
    : !account.sourceFound || !account.complete || margin === null
      ? 'unknown'
      : (!placeholder && !bGrade && stock === null) || implausibleGoods || quoteMismatch
        ? 'watch'
        : 'ok';
  return {
    level,
    reasons,
    failureCodes: [...new Set(failureCodes)],
    missingCodes: [...new Set(missingCodes)],
    reminders: [...new Set(reminders)],
  };
}
/**
 * 最后一道硬门：毛利率过线不够，还要扣广告后真赚钱；库存没返回的缺证据不放行。
 * 2026-12-25 用户定调：1688 接口显示库存 0 不再是评级项，只记提醒（仍建议下单前问供应商）。
 * @param {object} account accountFromDive 产出（调用前已更新 netAfterAd）
 * @returns {{pass:boolean, problems:string[]}}
 */
export function strictAccountGate(account = {}) {
  const problems = [];
  const failureCodes = [];
  const missingCodes = [];
  const netAfterAd = num(account.netAfterAd);
  const stock = num(account.quote?.stock);
  const bGrade = isBGradeQuote(account.quote);
  if (netAfterAd === null) {
    missingCodes.push('NET_AFTER_AD_UNKNOWN');
    problems.push('扣广告后利润算不出：缺证据，待核实');
  } else if (netAfterAd <= 0) {
    failureCodes.push('NET_AFTER_AD_NONPOSITIVE');
    problems.push(`扣广告后每单 $${netAfterAd.toFixed(2)} ≤ 0：不赚钱`);
  }
  const placeholder = account.quote?.placeholder === true;
  const reminders = [];
  if (placeholder) {
    missingCodes.push('STOCK_UNCONFIRMED');
    problems.push('1688 详情全零占位（价格/库存没返回，unknown 不是库存 0）：先向供应商确认');
  } else if (!bGrade) {
    if (stock === null) {
      missingCodes.push('STOCK_UNCONFIRMED');
      problems.push('1688 库存没返回：不能证明有现货，待核实');
    } else if (stock === 0) {
      // 2026-12-25 用户定调：1688 接口显示库存 0 不作为评级项、不再挡 pass，只记提醒
      reminders.push(
        account.quote?.stockSentinel
          ? '1688 库存/起订量都没返回（0 视为未提供）：下单前向供应商确认（仅提醒，不计入等级）'
          : '1688 报价库存 0（起订量有值）：下单前向供应商确认（仅提醒，不计入等级）',
      );
    }
  }
  return {pass: problems.length === 0, problems, failureCodes, missingCodes, reminders};
}
/**
 * 首单到岸成本（每件，沿用深挖成本的币种）：货款 + 关税 + 头程。
 *
 * 平台佣金、履约、退货是成交后扣费，不是首单要先垫的现金，所以不进首单占用；
 * 缺任一项返回 null，不能拿总成本或部分成本顶上。
 */
export function landedUnitCost(account = {}) {
  const parts = ['goods', 'duty', 'freight'].map((key) => num(account?.[key]?.usd));
  if (parts.some((v) => v === null || v < 0)) return null;
  return Math.round(parts.reduce((sum, v) => sum + v, 0) * 100) / 100;
}
/**
 * 商业预算硬门：只核查“首单到岸成本 + 测试广告预算”是否超过卖家的总现金。
 *
 * 不在拿到报价前拦；调用方要等成本、广告账都齐了再传入。缺数或折算不出时记待核，
 * 只有算清楚并且确实超预算才记已淘汰——不能把“还不知道”当成“超预算”。
 *
 * @param {{budgetCny?:number|null, firstOrderCny?:number|null, adTestBudgetCny?:number|null}} input
 * @returns {{status:'passed'|'rejected'|'pending', pass:boolean, budgetCny:number|null,
 *   firstOrderCny:number|null, adTestBudgetCny:number|null, cashRequiredCny:number|null,
 *   headroomCny:number|null, reasons:string[], failureCodes:string[], missingCodes:string[]}}
 */
export function commercialBudgetVerdict({budgetCny = null, firstOrderCny = null, adTestBudgetCny = null} = {}) {
  const budget = num(budgetCny);
  const firstOrder = num(firstOrderCny);
  const adTest = num(adTestBudgetCny);
  const reasons = [];
  const failureCodes = [];
  const missingCodes = [];
  const missing = (code, reason) => {
    missingCodes.push(code);
    reasons.push(reason);
  };
  if (budget === null || budget < 0) {
    missing('COMMERCIAL_BUDGET_UNKNOWN', '商业预算没给或不是有效金额，无法核对');
  }
  if (firstOrder === null || firstOrder < 0) {
    missing('FIRST_ORDER_CASH_UNKNOWN', '首单到岸成本折算不到人民币，商业预算暂时核不了');
  }
  if (adTest === null || adTest < 0) {
    missing('AD_TEST_BUDGET_UNKNOWN', '测试广告预算没给或不是有效金额，商业预算暂时核不了');
  }
  if (missingCodes.length) {
    return {
      status: 'pending',
      pass: false,
      budgetCny: budget,
      firstOrderCny: firstOrder,
      adTestBudgetCny: adTest,
      cashRequiredCny: null,
      headroomCny: null,
      reasons,
      failureCodes,
      missingCodes: [...new Set(missingCodes)],
    };
  }
  const cashRequiredCny = Math.round((firstOrder + adTest) * 100) / 100;
  const headroomCny = Math.round((budget - cashRequiredCny) * 100) / 100;
  if (cashRequiredCny > budget) {
    failureCodes.push('COMMERCIAL_BUDGET_EXCEEDED');
    reasons.push(
      `商业预算不够：首单到岸成本 ¥${firstOrder} + 测试广告预算 ¥${adTest} = ¥${cashRequiredCny}，超过可投入的 ¥${budget}（差 ¥${Math.abs(headroomCny)}）`,
    );
    return {
      status: 'rejected',
      pass: false,
      budgetCny: budget,
      firstOrderCny: firstOrder,
      adTestBudgetCny: adTest,
      cashRequiredCny,
      headroomCny,
      reasons,
      failureCodes,
      missingCodes,
    };
  }
  return {
    status: 'passed',
    pass: true,
    budgetCny: budget,
    firstOrderCny: firstOrder,
    adTestBudgetCny: adTest,
    cashRequiredCny,
    headroomCny,
    reasons: [],
    failureCodes,
    missingCodes,
  };
}

/** 把 account.reminders 规整成 {code,text}[]（2026-12-25：1688 库存 0 的提醒，只展示、不计等级）。 */
export function normalizeAccountReminders(raw) {
  return (Array.isArray(raw) ? raw : [])
    .filter(Boolean)
    .map((x) =>
      typeof x === 'string'
        ? {code: 'STOCK_ZERO_REMINDER', text: x}
        : {code: String(x.code ?? 'STOCK_ZERO_REMINDER'), text: String(x.text ?? x)},
    );
}

/**
 * 跑一个品的账 + 货源（复用 dive 的 runDeepDive，同一套成本表）。
 * @param {{pick:object, adapter:object, site?:string, quantity?:number, packages?:number, asOf?:Date, log?:Function}} p
 * @returns {Promise<{account:object, verdict:object, dossier:object, supply:object}>}
 */
export async function accountPick({
  pick,
  adapter,
  quantity = 150,
  packages = 150,
  asOf = new Date(),
  log = () => {},
} = {}) {
  if (!pick?.asin) throw new Error('accountPick 需要 pick.asin');
  if (!adapter) throw new Error('accountPick 需要 adapter');
  const keyword = pick.adKeyword || pick.patentKeyword || pick.market || null;
  // 多子体候选（2026-12-17）：蓝海主流程已用子体 ASIN 查过 variation_sales_trend 并选出代表子体，
  // 算账也按这个子体 ASIN 走，不能用父体 ASIN（父体查不出单子体月销，dive 会 blocked）。
  const accountAsin = String(pick.salesChild?.asin || pick.asin);
  const res = await runDeepDive({
    platform: 'amazon',
    id: accountAsin,
    adapter,
    nodeId: pick.marketNodeId ?? null,
    keyword,
    style: null,
    hts: null,
    origin: 'CN',
    quantity,
    packages,
    maxOffers: 2,
    pages: 1,
    asOf,
    // 主流程已用同一子体 ASIN 查过 variation_sales_trend 并通过校验；带过去让 dive 复用，不再花第二次 10 积分
    // （ASIN 对不上时 dive 照旧回查接口，再按 verifiedChildSalesTrend 校验）。
    options: {
      ...ACCOUNT_DIVE_OPTIONS,
      ...(pick.salesChild?.trend ? {childSalesTrend: pick.salesChild.trend} : {}),
    },
    log,
  });
  const account = accountFromDive(res);
  const verdict = accountVerdict(account);
  return {account, verdict, dossier: res.dossier ?? null, supply: res.supply ?? null};
}
/**
 * 选品侧创建亚马逊适配器（和深挖同一个工厂）。
 * @param {{site?:string, cacheRoot:string, day:string}} p
 */
export async function amazonAdapterFor({site = 'US', cacheRoot, day} = {}) {
  return createSelectAdapter('amazon', {site, cacheRoot, day, hts: null, origin: 'CN'});
}

export {quoteFit};
