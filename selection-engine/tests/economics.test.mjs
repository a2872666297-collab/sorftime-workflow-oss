// 固定汇率快照（测试专用，见 _fx.mjs）：汇率必须联网之后，离线测试自己钉一份确定的数
import './_fx.mjs';
// economics.test.mjs — 单件经济模型（利润侧）回归测试。
//
// 覆盖任务验收的四类：
//   1) 正常算例（手算可验证）
//   2) 全部输入 null → 全 null + missing 完整、不抛错
//   3) 退货率缺数据时不得当成 0 算净利
//   4) 平衡 ACOS 与净利自洽（代入后净利 ≈ 0，容差 5%）
// 另外钉住实测口径：购买转化率 3.559%（不是 0.38%）、conversion_rate=0 是没采到、ACOS 243% 反例。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

import {marketRecord, productRecord} from '../platforms/core/schema.mjs';
import {CONFIG, CONFIG_VERSION, configAudit, usdOf} from '../economics/config.mjs';
import {computeUnitEconomics, deriveAcosPct, derivePurchaseCvrPct} from '../economics/unit-economics.mjs';
import {platformFeeProfile, listFeePlatforms} from '../economics/platform-fees.mjs';
import {freightPerUnit} from '../economics/freight-rates.mjs';
import {buildOfferInputs, adInputsFromMarketRecord, fromMarketRecord} from '../economics/inputs.mjs';

const FIXTURE_URL = (name) => new URL(`../economics/fixtures/${name}`, import.meta.url);
const fixture = (name) => JSON.parse(readFileSync(FIXTURE_URL(name), 'utf8'));

const categoryRaw = fixture('amazon.category_report.3744031.json').data;
const keywordRaw = fixture('amazon.keyword_detail.storage-organizer.json').data;
const productRaw = fixture('amazon.product_search.storage-organizer.json').data;
const PRODUCT_ASIN = 'B0BC8VSWC7'; // Vtopmart 6 件套收纳盒，子类目 node 3744031（与类目报告同节点）
const productItem = productRaw.find((p) => p.asin === PRODUCT_ASIN);
const PURCHASE_CVR = derivePurchaseCvrPct({sales: keywordRaw.sales_volume_90d, clicks: keywordRaw.click_90d});

function near(actual, expected, tol = 0.01, label = '') {
  assert.ok(
    typeof actual === 'number' && Math.abs(actual - expected) <= tol,
    `${label} 期望 ${expected}±${tol}，实际 ${actual}`,
  );
}

function makeMarket() {
  return marketRecord({
    platform: 'amazon',
    kind: 'category',
    id: categoryRaw.node_id,
    currency: 'USD',
    locale: 'US',
    demand: {
      avgPrice: categoryRaw.category_products_price[0],
      monthlySalesVolume: categoryRaw.top100_monthly_sales_volume,
    },
    quality: {
      returnRate: categoryRaw.return_rate,
      conversionRate: categoryRaw.conversion_rate,
      orderRate: categoryRaw.order_rate,
    },
    economics: {
      priceAvg: categoryRaw.category_products_price[0],
      priceMin: categoryRaw.category_products_price[1],
      priceMax: categoryRaw.category_products_price[2],
      profitAvg: categoryRaw.category_products_price[3],
      profitMax: categoryRaw.category_products_price[4],
      profitMin: categoryRaw.category_products_price[5],
    },
    provenance: {
      tool: 'category_report',
      args: {node_id: categoryRaw.node_id, amz_site: 'US'},
      fetchedAt: '2026-11-24T09:00:00.000Z',
      source: 'mcp',
    },
  });
}

function makeKeyword() {
  const serp = keywordRaw.search_result_product_stats;
  return marketRecord({
    platform: 'amazon',
    kind: 'keyword',
    id: keywordRaw.keyword,
    name: keywordRaw.keyword,
    currency: 'USD',
    locale: 'US',
    demand: {avgPrice: serp.avg_price},
    keywords: {
      cpc: keywordRaw.cpc,
      clickConversionRate90d: keywordRaw.click_conversion_rate_90d,
      searchConversionRate90d: keywordRaw.search_conversion_rate_90d,
      purchaseCvr: PURCHASE_CVR,
      purchaseCvrSource: 'derived',
      purchaseCvrBasis: 'sales_volume_90d/click_90d',
      purchaseCvrIdentityOk: Math.abs(PURCHASE_CVR - keywordRaw.search_conversion_rate_90d) <= 0.05,
      theoreticalAcos90d: keywordRaw.theoretical_acos_90d,
      cpo: keywordRaw.cpo,
    },
    provenance: {
      tool: 'keyword_detail',
      args: {keyword: keywordRaw.keyword, amz_site: 'US'},
      fetchedAt: '2026-11-24T09:00:00.000Z',
      source: 'mcp',
    },
  });
}

function makeProduct() {
  return productRecord({
    platform: 'amazon',
    id: productItem.asin,
    title: productItem.title,
    price: productItem.price,
    salesMonthly: productItem.monthly_sales_volume,
    rank: productItem.subcategory_rank,
    provenance: {
      tool: 'product_search',
      args: {keyword: 'storage organizer', amz_site: 'US'},
      fetchedAt: '2026-11-24T09:00:00.000Z',
      source: 'mcp',
    },
  });
}

/** 真实算例的输入：售价/退货率/CPC/转化率全部来自实测夹具，采购/头程/费率全部来自 config 假设。 */
function baseOffer() {
  return buildOfferInputs({
    market: makeMarket(),
    keyword: makeKeyword(),
    product: makeProduct(),
    category: 'home_kitchen',
    cogs: {
      value: 42,
      currency: 'CNY',
      source: 'config',
      basis: '示例假设：6 件套 FOB ¥42（¥7/件），未核，接入 1688 后替换为实测',
    },
    weightKg: 1.8,
    // FBA 2026 有旺季窗口（10-15 至次年 1-14）；固定在旺季外，测试不随日历变
    date: '2026-09-01',
    targetAcosPct: {value: 10, source: 'config', basis: '示例目标 ACOS 10%（投放假设）'},
    targetDailyProfit: 50,
    upfrontCost: 3000,
    projectedDailySales: 30,
  });
}

test('实测夹具：退货率/价格/CPC/广告预算必须与 §4 一致', () => {
  assert.equal(categoryRaw.return_rate, 5.9);
  assert.equal(categoryRaw.conversion_rate, 0, 'conversion_rate 实测 0 = 没采到');
  assert.deepEqual(categoryRaw.category_products_price, [17.78, 4.39, 110.49, 8.45, 70.73, 0.54]);

  assert.equal(keywordRaw.cpc, 0.45);
  assert.equal(keywordRaw.click_90d, 16607);
  assert.equal(keywordRaw.sales_volume_90d, 591);
  assert.equal(keywordRaw.search_conversion_rate_90d, 3.56);
  assert.equal(keywordRaw.click_conversion_rate_90d, 0.38);
  assert.equal(keywordRaw.theoretical_acos_90d, -1, 'theoretical_acos_90d 无数据');
  assert.equal(keywordRaw.cpo, -1, 'cpo 无数据');
  assert.equal(keywordRaw.search_result_product_stats.avg_price, 48.68);

  assert.equal(productItem.price, 26.34);
  assert.equal(productItem.sub_category[0][1], '3744031', '商品子类目节点应与类目报告一致');
});

test('schema.rate 把 conversion_rate=0 归一化为 null（没采到 ≠ 0% 转化）', () => {
  const m = makeMarket();
  assert.equal(m.quality.returnRate, 5.9);
  assert.equal(m.quality.conversionRate, null);
  const rm = fromMarketRecord(m);
  assert.equal(rm.returnRate.value, 5.9);
  assert.equal(rm.returnRate.source, 'mcp');
  assert.equal(rm.conversionRate, null);
  assert.ok(rm.notes.some((n) => n.includes('没采到')));
});

test('购买转化率 = 591/16607 = 3.559%，click_conversion_rate_90d 只作旁证', () => {
  near(PURCHASE_CVR, 3.559, 0.001, 'sales/clicks');
  near(keywordRaw.search_conversion_rate_90d, PURCHASE_CVR, 0.05, '恒等式：search_conversion_rate_90d');

  const ad = adInputsFromMarketRecord(makeKeyword());
  near(ad.purchaseCvrPct.value, 3.559, 0.001);
  assert.equal(ad.purchaseCvrPct.source, 'derived');
  assert.equal(ad.identityOk, true);
  near(ad.keywordAcosPct.value, 25.98, 0.01, '关键词级 ACOS');
  assert.equal(ad.clickConversionRate90d, 0.38, '旁证原值保留');
  assert.ok(ad.notes.some((n) => n.includes('click_conversion_rate_90d=0.38')));
  assert.ok(ad.notes.some((n) => n.includes('旁证')));
});

test('反例钉死：误用 0.38% 会算出 243%（>200%）的荒谬 ACOS，真实值 25.98%', () => {
  const price = keywordRaw.search_result_product_stats.avg_price;
  const misuse = deriveAcosPct({cpc: keywordRaw.cpc, purchaseCvrPct: keywordRaw.click_conversion_rate_90d, price});
  const truth = deriveAcosPct({cpc: keywordRaw.cpc, purchaseCvrPct: PURCHASE_CVR, price});
  near(misuse, 243.26, 0.05, '误用 0.38%');
  near(truth, 25.98, 0.05, '真实 3.559%');
  assert.ok(misuse > 200, `误用后 ACOS=${misuse}% 应 >200%`);
  assert.ok(truth < 30, `真实 ACOS=${truth}% 应 <30%`);
  assert.ok(misuse / truth > 8, '误用会放大 ACOS 8 倍以上，结论直接反向');
});

test('广告输入只认购买转化率：记录里只有 click_conversion_rate_90d 时不拿它顶替', () => {
  const rec = marketRecord({
    platform: 'amazon',
    kind: 'keyword',
    id: 'synthetic-no-cvr',
    keywords: {cpc: keywordRaw.cpc, clickConversionRate90d: keywordRaw.click_conversion_rate_90d},
  });
  const ad = adInputsFromMarketRecord(rec);
  assert.equal(ad.cpc.value, 0.45);
  assert.equal(ad.purchaseCvrPct, null, '0.38 不得当购买转化率');
  assert.deepEqual(ad.missing, ['purchaseCvrPct']);
  assert.ok(ad.warnings.some((w) => w.includes('旁证')));

  // 单件模型：净利由目标 ACOS 驱动仍可算，但盈亏平衡 CPC / 单均广告费必须为 null
  const econ = computeUnitEconomics({...baseOffer().offer, purchaseCvrPct: null});
  assert.ok(econ.values.netProfit !== null);
  assert.equal(econ.values.breakEvenCpc, null);
  assert.equal(econ.values.adCostPerOrder, null);
  assert.ok(econ.missing.includes('purchaseCvrPct'));
});

test('手算算例：单件数字链（售价 26.34 / 退货 5.9% / 采购 ¥42 / FBA 7.55 / ACOS 10%，旺季外）', () => {
  const built = baseOffer();
  assert.deepEqual(built.missing, [], '输入应完整');
  assert.deepEqual(built.warnings, [], '不应有未标注来源的输入');
  assert.equal(built.currency, 'USD');
  assert.equal(built.platformFees.pricingBasis, 'retail');

  // 每个输入的来源必须标清：实测 vs 我们的假设 vs 官方费率
  assert.equal(built.offer.price.value, 26.34);
  assert.equal(built.offer.price.source, 'mcp');
  assert.equal(built.offer.returnRate.value, 5.9);
  assert.equal(built.offer.returnRate.source, 'mcp');
  assert.equal(built.offer.cpc.source, 'mcp');
  assert.equal(built.offer.purchaseCvrPct.source, 'derived');
  assert.equal(built.offer.cogs.source, 'config');
  assert.equal(built.offer.cogs.currency, 'CNY');
  assert.equal(built.offer.fxRate.source, 'live'); // 测试钉了固定汇率快照，汇率来源就是 live
  near(built.offer.fxRate.value, 1 / 7.2, 1e-9);
  assert.equal(built.offer.freight.source, 'config', '头程单价是未核实的参考价');
  assert.equal(built.offer.referralPct.source, 'config');
  assert.equal(built.offer.fulfillment.source, 'official', 'FBA 走官方表（缺尺寸按大号标准档，标 approx）');

  const econ = computeUnitEconomics(built.offer);
  assert.equal(econ.ok, true);
  assert.deepEqual(econ.coreMissing, []);

  const v = econ.values;
  near(v.netRevenue, 24.79, 0.01, '净收入 = 26.34×0.941');
  near(v.cogsInPriceCurrency, 5.83, 0.01, '采购 = 42/7.2');
  near(v.freightCost, 3.44, 0.01, '头程 = 1.8kg × 13.75 元/kg ÷ 7.2');
  near(v.referralFee, 3.72, 0.01, '佣金 = 净收入×15%');
  near(v.fulfillmentFee, 7.55, 0.01, 'FBA 3.97lb → 3–20 磅档 7.29 + 3.5%');
  near(v.returnCost, 0.32, 0.01, '退货成本');
  near(v.grossProfit, 3.93, 0.01, '毛利额');
  near(v.grossMarginPct, 15.85, 0.01, '毛利率（净收入口径）');
  near(v.adCostPerUnit, 2.63, 0.01, '单件广告预算 = 26.34×10%');
  near(v.netProfit, 1.29, 0.01, '净利额');
  near(v.netMarginPct, 5.22, 0.01, '净利率');
  near(v.breakEvenAcosPct, 14.91, 0.01, '盈亏平衡 ACOS = 毛利/售价');
  near(v.adCostPerOrder, 12.64, 0.01, '单均广告费 = 0.45/3.559%');
  near(v.breakEvenCpc, 0.1398, 0.0005, '盈亏平衡 CPC = 毛利×转化率');
  near(v.impliedAcosPct, 48.01, 0.01, '隐含 ACOS = 12.64/26.34');
  near(v.requiredDailySales, 38.65, 0.01, '目标日利润 $50 所需日销量');
  near(v.monthlyProfitAtPlan, 1164.34, 0.01, '计划 30 件/日 的月利润');
  near(v.paybackMonths, 2.58, 0.01, '回本周期 = 3000/1164.34');

  // 每个输出都带 source:'derived' + 公式，可审计
  for (const [name, metric] of Object.entries(econ.outputs)) {
    assert.equal(metric.source, 'derived', `${name} source`);
    assert.equal(typeof metric.formula, 'string');
    assert.ok(metric.formula.length > 0, `${name} formula`);
  }
  assert.ok(Object.keys(econ.measured).includes('price'));
  assert.ok(Object.keys(econ.assumptions).includes('referralPct'));
  assert.equal(econ.outputs.breakEvenCpc.unit, 'USD/点击');
  assert.equal(econ.outputs.grossProfit.unit, 'USD');
  assert.equal(econ.inputs.targetAcosPct.unit, '%');
  assert.equal(econ.inputs.fxRate.unit, 'USD/CNY');
  assert.equal(econ.configVersion, CONFIG_VERSION);
});

test('全部输入 null → 全 null + missing 完整 + 不抛错', () => {
  const r = computeUnitEconomics({});
  assert.equal(r.ok, false);
  assert.equal(r.coreMissing.length > 0, true);
  for (const [name, value] of Object.entries(r.values)) assert.equal(value, null, `${name} 应为 null`);
  for (const field of [
    'price',
    'cogs',
    'freight',
    'referralPct',
    'fulfillment',
    'returnRate',
    'targetAcosPct',
    'cpc',
    'purchaseCvrPct',
    'targetDailyProfit',
    'projectedDailySales',
  ]) {
    assert.ok(r.missing.includes(field), `missing 应包含 ${field}`);
  }
  // 回本周期在净利未知时被"净利 null"挡住，upfrontCost 不是当前瓶颈 → 不列进 missing（因果归属清晰）
  assert.ok(!r.missing.includes('upfrontCost'));
  assert.equal(new Set(r.missing).size, r.missing.length, 'missing 不应重复');

  // 非对象 / undefined 也不抛错
  const r2 = computeUnitEconomics('not-an-object');
  assert.equal(r2.ok, false);
  assert.ok(r2.warnings.some((w) => w.includes('不是对象')));
  assert.equal(computeUnitEconomics(undefined).ok, false);
});

test('退货率缺数据：净利必须 null + missing，绝不当 0 算；显式传 0 也按没采到', () => {
  const base = baseOffer().offer;
  const r = computeUnitEconomics({...base, returnRate: null});
  for (const name of [
    'netRevenue',
    'returnCost',
    'grossProfit',
    'grossMarginPct',
    'netProfit',
    'netMarginPct',
    'breakEvenAcosPct',
    'breakEvenCpc',
  ]) {
    assert.equal(r.values[name], null, `${name} 应因退货率缺失而为 null`);
  }
  assert.ok(r.missing.includes('returnRate'));
  assert.ok(r.coreMissing.includes('returnRate'), '退货率应阻塞核心净利');

  // 关键：即使调用方显式传 0，schema.rate(0) 也按"没采到"转 null，不会算出虚高净利
  const zero = computeUnitEconomics({...base, returnRate: {value: 0, source: 'config'}});
  assert.equal(zero.values.netProfit, null);
  assert.ok(zero.missing.includes('returnRate'));
  assert.ok(zero.warnings.some((w) => w.includes('归一化为 null')));

  // 对照：真实 5.9% 与 1% 都能算，且退货率越低净利越高（证明模型确实在用退货率）
  const onePct = computeUnitEconomics({...base, returnRate: {value: 1, source: 'config'}});
  const full = computeUnitEconomics(base);
  assert.ok(onePct.values.netProfit > full.values.netProfit);
});

test('自洽性：把盈亏平衡 ACOS 代回目标 ACOS，净利 ≈ 0（±5%）', () => {
  const base = baseOffer().offer;
  const first = computeUnitEconomics(base);
  const beAcos = first.values.breakEvenAcosPct;
  const again = computeUnitEconomics({...base, targetAcosPct: {value: beAcos, source: 'derived'}});
  const tolerance = Math.max(0.02, Math.abs(first.values.grossProfit) * 0.05);
  assert.ok(
    Math.abs(again.values.netProfit) <= tolerance,
    `盈亏平衡 ACOS=${beAcos}% 代入后净利=${again.values.netProfit}，应 ≈0（±${tolerance.toFixed(4)}）`,
  );

  // 盈亏平衡 CPC 同理：代入后单均广告费 = 毛利额
  const beCpc = first.values.breakEvenCpc;
  const atBe = computeUnitEconomics({...base, cpc: {value: beCpc, source: 'derived'}});
  near(
    atBe.values.adCostPerOrder,
    first.values.grossProfit,
    Math.abs(first.values.grossProfit) * 0.05,
    '盈亏平衡 CPC 的广告费/单',
  );
});

test('币种不一致且没有汇率 → 净利 null + missing fxRate；给了汇率才算', () => {
  const base = baseOffer().offer;
  const r = computeUnitEconomics({...base, fxRate: null});
  assert.equal(r.values.cogsInPriceCurrency, null);
  assert.equal(r.values.grossProfit, null);
  assert.ok(r.missing.includes('fxRate'));
  assert.ok(!r.missing.includes('cogs'), '采购成本本身有值，缺的是汇率');

  const withFx = computeUnitEconomics({...base, fxRate: {value: 1 / CONFIG.fx.cnyPerUsd.value, source: 'config'}});
  near(withFx.values.cogsInPriceCurrency, 5.83, 0.01);
  assert.ok(withFx.values.netProfit !== null);
});

test('非法/负值输入按缺失处理，不抛错、不静默修正成 0', () => {
  const r = computeUnitEconomics({
    price: -5,
    cogs: -1,
    freight: -2,
    referralPct: 150,
    fulfillment: -3,
    returnRate: 120,
    cpc: -0.1,
    purchaseCvrPct: 0,
    targetAcosPct: -5,
  });
  assert.equal(r.ok, false);
  for (const [name, value] of Object.entries(r.values)) assert.equal(value, null, `${name} 应为 null`);
  assert.ok(
    r.warnings.some((w) => w.includes('不合规')),
    '应提示不合法输入',
  );
});

test('目标利润与回本：缺目标日利润时对应输出 null；净利为负时不假装可以回本', () => {
  const base = baseOffer().offer;
  const noTarget = computeUnitEconomics({...base, targetDailyProfit: null});
  assert.equal(noTarget.ok, true, '核心净利仍可算');
  assert.equal(noTarget.values.requiredDailySales, null);
  assert.ok(noTarget.missing.includes('targetDailyProfit'));
  // 计划日销量还在 → 回本周期仍可算（用 30 件/日），不能因为缺目标利润就丢掉
  near(noTarget.values.paybackMonths, 2.58, 0.01);

  // 目标利润和计划日销量都缺 → 回本周期 null，missing 指到 projectedDailySales
  const noPlan = computeUnitEconomics({...base, targetDailyProfit: null, projectedDailySales: null});
  assert.equal(noPlan.values.paybackMonths, null);
  assert.ok(noPlan.missing.includes('projectedDailySales'));

  // 净利可算、但前期投入未给 → 回本周期 null，missing 指到 upfrontCost
  const noUpfront = computeUnitEconomics({...base, upfrontCost: null});
  assert.equal(noUpfront.values.paybackMonths, null);
  assert.ok(noUpfront.missing.includes('upfrontCost'));
  assert.ok(noUpfront.values.monthlyProfitAtPlan !== null);

  // ACOS 60%：广告费 15.80 > 毛利 3.80 → 净利为负，任何销量都无法达到正目标利润
  const loss = computeUnitEconomics({...base, targetAcosPct: {value: 60, source: 'config'}});
  assert.ok(loss.values.netProfit < 0);
  assert.equal(loss.values.requiredDailySales, null);
  assert.equal(loss.values.paybackMonths, null);
  assert.ok(loss.warnings.some((w) => w.includes('净利额 ≤ 0')));
});

test('单件广告预算与平台 page_estimate 口径互验（单均 12.64 USD）', () => {
  const pageBudget = keywordRaw.page_estimate_ad_budget;
  const pageSales = keywordRaw.page_estimate_daily_sales;
  assert.equal(pageBudget[0], '第1页');
  assert.equal(pageSales[0], '第1页');
  const budget1 = Number(pageBudget[1]);
  const sales1 = Number(pageSales[1]);
  near(budget1 / sales1, 12.64, 0.001, '平台自己的单均广告预算');
  near(computeUnitEconomics(baseOffer().offer).values.adCostPerOrder, 12.64, 0.01, '模型的 CPC/购买转化率');
});

test('平台费率：能核到官方的标 official 并带出处，其余标 config；status 落在置信度词汇表内', () => {
  // 词汇表：
  //   待核      = 我们的占位值，未核
  //   已核      = 人工核对过
  //   常量      = 结构常量，不是可变的业务假设
  //   documented = 有公开资料明确写出、我们转录（如 Amazon 类目佣金费率）
  //   approx     = 二手口径或带假设的官方价（缺尺寸的 FBA、多来源转述的 WFS、跨境镜像）
  const STATUS_VOCAB = ['待核', '已核', '常量', 'documented', 'approx'];
  for (const platform of listFeePlatforms()) {
    const profile = platformFeeProfile(platform, {
      category: 'home_kitchen',
      weightKg: 1.8,
      site: 'SG',
      date: '2026-09-01',
    });
    assert.ok(profile, `${platform} 应有费率配置`);
    for (const key of ['referralPct', 'fulfillment', 'extraVariablePct', 'freight']) {
      const field = profile[key];
      if (!field) continue;
      assert.ok(['config', 'official'].includes(field.source), `${platform}.${key}.source=${field.source}`);
      assert.ok(field.basis && field.basis.length > 4, `${platform}.${key}.basis`);
      assert.ok(field.configVersion, `${platform}.${key} 要带版本号`);
      if (field.source === 'official') assert.ok(field.sourceRef, `${platform}.${key} 标 official 必须带出处`);
      assert.ok(STATUS_VOCAB.includes(field.status), `${platform}.${key}.status=${field.status} 不在词汇表内`);
    }
    assert.ok(profile.notes.length > 0, `${platform} 应说明口径与待核项`);
    // "哪些字段还是假设"必须如实列出，不能全标已核
    assert.deepEqual(
      profile.unverified,
      ['referralPct', 'fulfillment', 'extraVariablePct', 'freight'].filter((k) => profile[k]?.source === 'config'),
      `${platform}.unverified`,
    );
  }

  const amazon = platformFeeProfile('amazon', {category: 'home_kitchen', weightKg: 1.8, date: '2026-09-01'});
  assert.equal(amazon.referralPct.value, 15);
  assert.equal(amazon.referralPct.source, 'config', '佣金是公开资料转录，不是官方页直读');
  assert.equal(amazon.referralPct.status, 'documented');
  assert.equal(amazon.fulfillment.value, 7.55, '3.968 lb → 3–20 磅档：6.97 + 4×0.08 = 7.29，+3.5% = 7.55（旺季外）');
  assert.equal(amazon.fulfillment.confidence, 'official-rule-partial', '没包装尺寸，按大号标准档算');
  near(amazon.freight.value, 3.4375, 0.001, '海运普船参考价中值 13.75 元/kg × 1.8kg ÷ 7.2');
  assert.equal(amazon.freight.channel, '海运普船');
  near(freightPerUnit({chargeableWeightKg: 1.8, channel: '海运普船'}).perUnitUsd.mid, 3.4375, 0.001);
  assert.equal(freightPerUnit({chargeableWeightKg: null}).ok, false, '没重量不猜头程');

  const noWeight = platformFeeProfile('amazon', {category: 'home_kitchen'});
  assert.equal(noWeight.fulfillment, null);
  assert.equal(noWeight.freight, null);
  assert.ok(noWeight.missing.includes('fulfillment'));

  assert.equal(platformFeeProfile('mercado'), null, '未接入平台不编费率');

  // Shopee：佣金/交易费有官方表，但尾程运费没核实 → 履约费留空，不拿 2.6 美元占位数冒充
  const shopee = platformFeeProfile('shopee', {site: 'SG', salePrice: 20, date: '2026-09-01'});
  assert.equal(shopee.referralPct.value, 14.17);
  assert.equal(shopee.extraVariablePct.value, 3.27);
  assert.equal(shopee.fulfillment, null);
  assert.ok(shopee.missing.includes('fulfillment'));

  const temu = platformFeeProfile('temu');
  assert.equal(temu.pricingBasis, 'supply');
  assert.equal(temu.referralPct, null, 'Temu 佣金不写死：全托管是供货价结算，半托管没有官方表');
  assert.equal(temu.fulfillment, null);
  assert.ok(temu.missing.includes('referralPct'));
  assert.ok(temu.notes.some((n) => n.includes('供货价')));
});

test('config 审计：所有假设 source=config，无一条被标成 mcp，版本可查；平台费率与头程单价不在这里', () => {
  const audit = configAudit();
  assert.equal(audit.version, CONFIG_VERSION);
  // 2026-11-26 瘦身后只剩汇率、兜底费率、退货处理、月度口径
  assert.ok(audit.count >= 5, `假设条目 ${audit.count} 条`);
  for (const entry of audit.entries) {
    assert.equal(entry.source, 'config', `${entry.path} 不得标成实测`);
    assert.ok(entry.basis.length > 4, `${entry.path} 缺依据`);
    assert.ok(['待核', '已核', '常量'].includes(entry.status), `${entry.path} status 非法`);
    assert.ok(!/^(amazon|walmart|shopee|temu|tiktok|freight)\./.test(entry.path), `${entry.path} 不该再留在 config 里`);
  }
  assert.equal(CONFIG.fx.cnyPerUsd.value, 7.2);
});

test('归一化记录简写：computeUnitEconomics({market, keyword}) 可直接用于 pipeline 接线', () => {
  // 只有需求侧+广告侧实测、未给成本/重量/目标时：能算的照算，算不了的 null + missing，不编数
  const only = computeUnitEconomics({market: makeMarket(), keyword: makeKeyword()});
  assert.equal(only.ok, false);
  near(only.values.netRevenue, 16.73, 0.01, '17.78×(1−5.9%)');
  near(only.values.adCostPerOrder, 12.64, 0.01);
  near(only.values.impliedAcosPct, 71.12, 0.05, '12.64/17.78');
  for (const field of ['cogs', 'freight', 'fulfillment', 'targetAcosPct']) {
    assert.ok(only.missing.includes(field), `missing 应含 ${field}`);
  }
  assert.equal(only.values.grossProfit, null);
  assert.equal(only.values.netProfit, null);
  assert.ok(
    only.warnings.some((w) => w.includes('类目均价')),
    '用类目均价代替单品价必须警告',
  );
  assert.ok(only.platformAnchor, '应带平台口径参照利润');
  near(only.platformAnchor.grossMarginPct, 47.53, 0.01, '平台口径参照 8.45/17.78');

  // 补全成本假设后，简写输入与扁平输入得到同一结果
  const full = computeUnitEconomics({
    market: makeMarket(),
    keyword: makeKeyword(),
    product: makeProduct(),
    category: 'home_kitchen',
    cogs: {value: 42, currency: 'CNY', source: 'config', basis: '示例'},
    weightKg: 1.8,
    date: '2026-09-01',
    targetAcosPct: {value: 10, source: 'config', basis: '目标'},
    targetDailyProfit: 50,
    upfrontCost: 3000,
    projectedDailySales: 30,
  });
  assert.equal(full.ok, true);
  near(full.values.netProfit, 1.29, 0.01);
  near(full.values.breakEvenAcosPct, 14.91, 0.01);
  assert.equal(full.offer.price.source, 'mcp');
  assert.equal(full.provenance.market.tool, 'category_report');
});

test('derivePurchaseCvrPct：点击为 0/缺失返回 null，不拿 0 当分母', () => {
  assert.equal(derivePurchaseCvrPct({sales: 591, clicks: 0}), null);
  assert.equal(derivePurchaseCvrPct({sales: 591}), null);
  assert.equal(derivePurchaseCvrPct({clicks: 16607}), null);
  near(derivePurchaseCvrPct({sales: 591, clicks: 16607}), 3.5587, 0.0001);
});

test('显式 returnRate 不许被静默忽略（实测踩过的 footgun）', () => {
  // 旧版 buildOfferInputs 只认 p.market.quality.returnRate，
  // 调用方传 returnRate: 5.9 会被无声丢弃，导致净收入算不出来。
  const built = buildOfferInputs({
    platform: 'amazon',
    category: 'home_kitchen',
    product: {platform: 'amazon', price: 100, id: 'X'},
    weightKg: 0.7,
    cogs: 20,
    returnRate: 5.9,
    targetAcosPct: 10,
  });
  assert.equal(built.offer.returnRate, 5.9, '显式传入的退货率必须生效');
  assert.ok(
    built.warnings.some((w) => /returnRate/.test(w)),
    '无 provenance 时要给 warning',
  );

  const eco = computeUnitEconomics({...built.offer, freight: 5});
  assert.equal(eco.outputs.netRevenue.value, 94.1, '100 × (1 − 5.9%) = 94.1');
  assert.equal(eco.outputs.referralFee.value, 14.11, '94.1 × 15% = 14.115 → 14.11');
  assert.ok(eco.outputs.grossMarginPct.value > 50);

  // 非法值只警告，不污染计算
  const bad = buildOfferInputs({
    platform: 'amazon',
    product: {platform: 'amazon', price: 100, id: 'X'},
    returnRate: 'abc',
  });
  assert.equal(bad.offer.returnRate, undefined);
  assert.ok(bad.warnings.some((w) => /returnRate.*无法解析/.test(w)));
});

test('退货率来源：人工给的必须写清"不是平台实测"（不然会被当成实测数据）', () => {
  const built = buildOfferInputs({
    platform: 'walmart',
    product: {price: 20, id: 'X'},
    cogs: 5,
    weightKg: 1,
    returnRate: 12,
    returnRateSource: '卖家按自己类目经验填（--return-rate），不是平台实测',
  });
  const all = [...(built.warnings ?? []), ...(built.notes ?? [])].join(' ');
  assert.match(all, /退货率是人工给的/);
  assert.match(all, /不是平台实测/);
  // 2026-12-08：带来源说明的人工退货率按"假设值"包装（source=config + 依据），成本明细里才看得出它是人给的；
  // 以前只存裸数字，下游只能报"未声明来源"。值照样要用上，否则非亚马逊平台永远算不出净收入。
  assert.deepEqual(built.offer.returnRate, {
    value: 12,
    unit: '%',
    source: 'config',
    basis: '卖家按自己类目经验填（--return-rate），不是平台实测',
  });
  assert.equal(built.assumed.returnRate.value, 12, '要进"假设值"那一栏');
  // 没附来源说明的：照旧是裸数字（下游会报"来源不可追溯"）
  const bare = buildOfferInputs({
    platform: 'walmart',
    product: {price: 20, id: 'X'},
    cogs: 5,
    weightKg: 1,
    returnRate: 12,
  });
  assert.equal(bare.offer.returnRate, 12);
  assert.ok(bare.warnings.some((w) => /来源不可追溯/.test(w)));
});

test('汇率：进表的币种能折成美元，没进表的不许当 1:1', () => {
  const sgd = usdOf(100, 'SGD');
  assert.equal(sgd.ok, true);
  assert.ok(Math.abs(sgd.usd - 77.49) < 0.01, `100 SGD → ${sgd.usd} USD`);
  assert.equal(sgd.asOf, '2026-12-01');
  const vnd = usdOf(250000, 'VND');
  assert.ok(Math.abs(vnd.usd - 9.62) < 0.02, `250000 VND → ${vnd.usd} USD`);
  const none = usdOf(100, 'XYZ');
  assert.equal(none.ok, false, '没进表就不换算，不许 1:1 顶替');
  assert.equal(none.usd, null);
  assert.equal(usdOf(100, null).ok, false);
});
