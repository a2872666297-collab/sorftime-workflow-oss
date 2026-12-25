// seasonality-and-profit-scale.test.mjs — 2026-12-03 四道漏网修复的回归测试（0 积分离线）
//
// 起因：实跑木质猫咪毛线碗（B0F8NQP59J）暴露 4 个真漏洞：
//   1. 初筛没拦季节脉冲：12 月抓快照把 1–7 月月销 5 件的圣诞礼品标成"可做、没有待核项"；
//   2. 深挖把淡季进旺季的 +239% 当增长，没算峰谷比与"海运 2 个月到仓正好撞淡季"；
//   3. 只判"毛利>0"，没算扣广告后的月赚盘子够不够撑起目标；
//   4. 没跑深挖就吹"现在就能下结论"，且动物/卡通造型款未在初筛亮外观专利黄灯。
import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzeSeasonality, salesCaliber, styleTrend} from '../economics/sales-caliber.mjs';
import {buildDossier, renderDossierMarkdown} from '../economics/cost-stack.mjs';
import {categoryTrend, trendLine} from '../programs/select/trends.mjs';
import {designPatentRiskCue, giftSeasonalCue, productVetoReasons} from '../programs/select/product-rules.mjs';
import {pickFirst, preDiveChecksOf, viabilityOf} from '../programs/select/rules.mjs';
import {buildOnePage} from '../programs/select/one-page.mjs';

const catBowlTrend = [
  ['2025-07', 36],
  ['2025-08', 53],
  ['2025-09', 77],
  ['2025-10', 54],
  ['2025-11', 88],
  ['2025-12', 110],
  ['2026-01', 5],
  ['2026-02', 5],
  ['2026-03', 5],
  ['2026-04', 5],
  ['2026-05', 5],
  ['2026-06', 5],
  ['2026-07', 5],
  ['2026-08', 8],
  ['2026-09', 45],
  ['2026-10', 85],
  ['2026-11', 156],
  ['2026-12', 193],
].map(([period, sales]) => ({period, sales}));

const yarnCategoryTrend = [
  ['2025-12', 114603],
  ['2026-01', 46070],
  ['2026-02', 42960],
  ['2026-03', 31192],
  ['2026-04', 25375],
  ['2026-05', 28427],
  ['2026-06', 24497],
  ['2026-07', 24117],
  ['2026-08', 22871],
  ['2026-09', 21544],
  ['2026-10', 23881],
  ['2026-11', 54495],
].map(([period, value]) => ({period, value}));

const steadyProductTrend = [
  ['2025-12', 240],
  ['2026-01', 210],
  ['2026-02', 205],
  ['2026-03', 220],
  ['2026-04', 215],
  ['2026-05', 230],
  ['2026-06', 225],
  ['2026-07', 235],
  ['2026-08', 220],
  ['2026-09', 245],
  ['2026-10', 250],
  ['2026-11', 255],
].map(([period, sales]) => ({period, sales}));

test('漏洞 1 & 2：单品强季节脉冲被精准识别（峰谷比 31.2x、8 个月休眠、2 月到仓撞淡季、+239% 标为季节假增长）', () => {
  const s = analyzeSeasonality(catBowlTrend, {asOf: '2026-12-03'});
  assert.equal(s.ok, true);
  assert.equal(s.level, 'pulse');
  assert.equal(s.peakToOffRatio, 31.2);
  assert.equal(s.dormantMonths, 8);
  assert.equal(s.arrival.arrivalMonth, 2);
  assert.equal(s.arrival.missesPeak, true);
  assert.equal(s.growthIsSeasonal, true);
  assert.equal(s.yoy.pct, 77.3, '有去年同月时同时给真实同比');

  // 全年平稳品不误杀
  const steady = analyzeSeasonality(steadyProductTrend, {asOf: '2026-12-03'});
  assert.equal(steady.ok, true);
  assert.equal(steady.level, 'steady');
  assert.equal(steady.arrival.missesPeak, false);
  assert.equal(steady.growthIsSeasonal, false);

  // 月数不足 9 个不瞎判
  const short = analyzeSeasonality(steadyProductTrend.slice(-6), {asOf: '2026-12-03'});
  assert.equal(short.ok, false);
});

test('漏洞 1：类目 12 月走势顺手算出季节波动与到仓撞淡季，初筛不再给 B0F8NQP59J 放行"可做"', () => {
  const catT = categoryTrend(yarnCategoryTrend, {asOf: '2026-12-03'});
  assert.equal(catT.ok, true);
  assert.equal(catT.seasonality.level, 'seasonal');
  assert.equal(catT.seasonality.arrival.missesPeak, true);
  assert.match(trendLine(catT, {kind: 'market'}), /季节波动.*预计 2 月到仓撞淡季/);

  const catBowlRow = {
    id: 'B0F8NQP59J',
    title: 'Wooden Cat Yarn Bowl, Large Polished Crochet Bowl Gift for Knitters and Yarn Lovers',
    brand: 'TOBEBETTER',
    price: 32.99,
    salesMonthly: 160,
    reviewCount: 42,
    star: 4.7,
    ageMonths: 17,
    weightKg: 0.449,
    fulfillmentFee: 6.89,
    fulfillmentShare: 0.209,
    sellerCountry: 'CN',
  };
  const v = viabilityOf(catBowlRow, {
    adShare: 0.357,
    marketAvgPrice: 26,
    marketAvgReviews: 300,
    marketNewSharePct: 12,
    marketSeasonality: catT.seasonality,
  });
  assert.equal(v.verdict, '待核', '季节类目 + 动物造型 + 礼品向绝不标成"可做"');
  assert.ok(v.pending.some((p) => /明显季节波动.*2 月到仓/.test(p)));
  assert.ok(v.pending.some((p) => /外观专利风险高/.test(p)));
  assert.ok(v.pending.some((p) => /偏送礼向/.test(p)));

  const checks = preDiveChecksOf(catBowlRow, {
    siteCountry: 'US',
    premiumRatio: 1.27,
    marketSeasonality: catT.seasonality,
  });
  assert.equal(checks.length, 3, '花积分深挖前 3 条 0 成本核查全部亮灯');
});

test('漏洞 4：动物造型专利早筛只拦非宠物用品，不误伤真宠物用品；圣诞专属词直接进季节 veto', () => {
  assert.ok(designPatentRiskCue('Wooden Cat Yarn Bowl for Knitters'), '猫咪造型木碗命中');
  assert.ok(designPatentRiskCue('Cute Mushroom Ceramic Desk Organizer'), '蘑菇造型命中');
  assert.equal(designPatentRiskCue('Foldable Pet Carrier for Cats and Small Dogs'), null, '真猫包不误伤');
  assert.equal(designPatentRiskCue('Elevated Dog Bowl Stand Stainless Steel'), null, '真狗碗不误伤');
  assert.equal(designPatentRiskCue('Wild Bird Feeder for Outdoors Hanging'), null, '喂鸟器不误伤');
  assert.equal(designPatentRiskCue('Silicone Kitchen Dish Drying Mat'), null, '普通家居品不误伤');
  assert.ok(giftSeasonalCue('Wooden Bowl Gift for Knitters'));
  assert.ok(productVetoReasons('Funny White Elephant Stocking Stuffers').includes('季节品'));
});

test('漏洞 2 & 3：深挖把强脉冲品判不通过、标出季节假增长，并按月赚目标卡盈利盘子', () => {
  const demand = {
    ...salesCaliber({points: catBowlTrend, asOf: '2026-12-03'}),
    styleTrend: styleTrend([{id: 'B0F8NQP59J', points: catBowlTrend}], {asOf: '2026-12-03'}),
  };
  const d = buildDossier({
    platform: 'amazon',
    product: {id: 'B0F8NQP59J', title: 'Wooden Cat Yarn Bowl', price: 32.99},
    unit: {itemsPerPackage: 1, packageWeightKg: 0.449, dimsCm: [22.91, 21.69, 11.81]},
    lines: {
      goods: {usd: 3.19, source: 'mcp', basis: '1688 23元'},
      duty: {usd: 0.74, source: 'official', basis: '23.2%'},
      freight: {usd: 1.98, source: 'config', basis: '海运普船'},
      referral: {pct: 15, usd: 4.77, source: 'config', basis: '15%'},
      fulfillment: {usd: 6.89, source: 'official', basis: 'FBA'},
      returns: {usd: 1.34, source: 'derived', basis: '退货预提'},
    },
    demand,
    competition: {ok: true, sameStyleCount: 24, totalScanned: 160, maxReviews: 1805, reviewBarrier: {level: 'high'}},
    ads: {adCostPerOrderUsd: 11.77, basis: '主词 yarn bowl'},
    patent: {riskLevel: 'low', reason: '测试假定无专利'},
    targetMonthlyProfitUsd: 1000,
    asOf: '2026-12-03',
  });
  assert.equal(d.gate, 'fail');
  assert.equal(d.checks.find((c) => c.id === 'seasonality')?.status, 'fail');
  assert.equal(d.checks.find((c) => c.id === 'profit-scale')?.status, 'fail');
  assert.equal(d.totals.monthlyProfit.fullAdUsd, 220.14);
  assert.equal(d.totals.monthlyProfit.offSeasonFullAdUsd, 11.55);

  const md = renderDossierMarkdown(d);
  assert.match(md, /这是淡季爬进旺季的季节波峰，不可当全年增长/);
  assert.match(md, /到仓时机警告/);
  assert.match(md, /月赚盘子/);
  assert.match(md, /淡季全广告月赚 \$11\.55/);

  // 全年平稳 + 盈利达标的好品能顺利通过
  const goodDemand = salesCaliber({points: steadyProductTrend, asOf: '2026-12-03'});
  const good = buildDossier({
    platform: 'amazon',
    product: {id: 'B0GOOD1', title: 'Simple Desk Organizer', price: 32},
    unit: {itemsPerPackage: 1},
    lines: {
      goods: {usd: 3, source: 'mcp', basis: '1688'},
      duty: {usd: 0.7, source: 'official', basis: '23%'},
      freight: {usd: 1.5, source: 'config', basis: '海运'},
      referral: {pct: 15, source: 'official', basis: '15%'},
      fulfillment: {usd: 5.5, source: 'official', basis: 'FBA'},
      returns: {usd: 1, source: 'derived', basis: '退货'},
    },
    demand: goodDemand,
    competition: {ok: true, sameStyleCount: 8, totalScanned: 80, maxReviews: 120},
    ads: {adCostPerOrderUsd: 5, basis: '主词'},
    patent: {riskLevel: 'low', reason: '无命中'},
    targetMonthlyProfitUsd: 1000,
    asOf: '2026-12-03',
  });
  assert.equal(good.gate, 'pass');
  assert.equal(good.checks.find((c) => c.id === 'seasonality')?.status, 'pass');
  assert.equal(good.checks.find((c) => c.id === 'profit-scale')?.status, 'pass');
});

test('漏洞 3：扣广告后一件倒贴直接判不通过（即使没设月赚目标）', () => {
  const d = buildDossier({
    platform: 'amazon',
    product: {id: 'B0LOSS1', title: 'Cheap Gadget', price: 20},
    unit: {itemsPerPackage: 1},
    lines: {
      goods: {usd: 4, source: 'mcp', basis: '1688'},
      duty: {usd: 1, source: 'official', basis: '25%'},
      freight: {usd: 1, source: 'config', basis: '海运'},
      referral: {pct: 15, source: 'official', basis: '15%'},
      fulfillment: {usd: 5, source: 'official', basis: 'FBA'},
      returns: {usd: 1, source: 'derived', basis: '退货'},
    },
    demand: {ok: true, caliberLabel: '近 3 个完整月均值', recommendedMonthlySales: 200, avg3FullMonths: {value: 200}},
    competition: {ok: true, sameStyleCount: 5, totalScanned: 50, maxReviews: 80},
    ads: {adCostPerOrderUsd: 7, basis: '大词广告'},
    patent: {riskLevel: 'low'},
  });
  assert.equal(d.totals.grossProfit, 5);
  assert.equal(d.totals.netProfitAfterAd, -2);
  assert.equal(d.gate, 'fail');
  assert.equal(d.checks.find((c) => c.id === 'profit-scale')?.status, 'fail');
});

test('漏洞 4：没跑深挖绝不写"现在就能下结论"；撞上限时第一屏明确提示头名不代表全池最优', () => {
  const row = {
    id: 'B0CLEAN1',
    title: 'Simple Organizer',
    verdict: '可做',
    pending: [],
    price: 25,
    salesMonthly: 180,
    weightKg: 0.4,
    fulfillmentFee: 5,
    score: 80,
  };
  const rest = {
    id: 'B0WAIT1',
    title: 'Other',
    verdict: '待核',
    pending: ['重量没采到，判不了轻小件/重大件'],
    price: 22,
    salesMonthly: 200,
    weightKg: null,
    fulfillmentFee: null,
    score: 75,
  };
  const pInit = pickFirst([row, rest], {deepRan: false, partial: true});
  assert.doesNotMatch(pInit.firstWhy, /现在就能下结论/);
  assert.match(pInit.firstWhy, /仅过初筛.*尚未核成本/);
  assert.match(pInit.partialNote, /撞调用上限未跑完.*缺重量/);

  const pDeep = pickFirst([row], {deepRan: true, partial: false});
  assert.match(pDeep.firstWhy, /成本与走势已核清/);
  assert.equal(pDeep.partialNote, null);

  const md = buildOnePage({
    report: {
      meta: {currency: 'USD', settings: {mode: 'light'}},
      summary: {markets: 1, rows: 2, byVerdict: {可做: 1, 待核: 1, 不做: 0}},
      pick: pInit,
      picklist: [row, rest],
    },
    day: '2026-12-03',
  });
  assert.match(md, /撞调用上限未跑完/);
  assert.doesNotMatch(md, /现在就能下结论/);
});
