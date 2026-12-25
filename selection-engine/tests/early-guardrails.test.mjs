// tests/early-guardrails.test.mjs — 选品 0 积分早筛防坑（2026-12-02，离线不花积分）
//
// 起因：2026-12-02 实跑 Battle Bunker 弹力带（B0F3V5BCQS）在 Resistance Bands 类目（均价 $17、平均评论 6,086、
// 近 3 月新品占比 0.2%）卖 $34.4（2 倍价），被标成"可做"排在"积分少就先看这一个"首位；花 54 次深挖积分后才查出
// 它是美国健身网红 Austen Alexander 的品牌，白牌按正常价卖连 FBA 和广告费都覆盖不了。
// 用户问："能不能提早一点发现呢？"——这四条数据在第一轮选品手里早就齐了，0 额外积分就能拦住。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  viabilityOf,
  preDiveChecksOf,
  pickFirst,
  caveatCountOf,
  EARLY_GUARDRAILS,
  PREMIUM_HINT,
} from '../programs/select/rules.mjs';
import {renderMd} from '../programs/select/report.mjs';
import {buildOnePage} from '../programs/select/one-page.mjs';

const battleBunkerRow = {
  id: 'B0F3V5BCQS',
  title: 'Battle Bunker Resistance Bands for Working Out - Heavy Duty Pull-Up Assist',
  brand: 'Battle Bunker',
  price: 34.4,
  salesMonthly: 151,
  reviewCount: 42,
  star: 4.8,
  ageMonths: 19.4,
  weightKg: 0.78,
  fulfillmentFee: 6.08,
  fulfillmentShare: 0.177,
  sellerCountry: 'US',
};

test('Battle Bunker 真实场景：0 积分早筛三道红灯都亮出来；红海照旧降待核，高溢价和白牌退路倒贴只提醒（2026-12-04 用户定调）', () => {
  const v = viabilityOf(battleBunkerRow, {
    adShare: 8.39 / 34.4,
    marketAvgPrice: 17,
    marketMedianPrice: 21.23,
    marketAvgReviews: 6086,
    marketNewSharePct: 0.2,
    adCostPerOrder: 8.39,
    siteCountry: 'US',
  });
  assert.equal(v.verdict, '待核', '红海类目照旧不能标成"可做"');
  assert.equal(v.hard.length, 0, '只降待核，不删品');
  // 1) 高溢价预警 + 本土店网红排查：现在只提醒，但一句话都不能少
  assert.ok(
    v.notes.some(
      (n) => /是类目均价 \$17 的 2 倍/.test(n) && /本土店「Battle Bunker」/.test(n) && n.includes(PREMIUM_HINT),
    ),
    v.notes.join(' | '),
  );
  assert.ok(!v.pending.some((p) => /是类目均价/.test(p)), '高溢价不再压待核');
  // 2) 死红海类目传导（照旧降待核）
  assert.ok(
    v.pending.some((p) => /平均评论 6086 条、近 3 个月新品占比仅 0\.2%/.test(p)),
    v.pending.join(' | '),
  );
  // 3) 按类目均价 $17 算白牌退路：17 - 2.55 - 6.08 - 8.39 = -0.02（倒贴）：照样算给用户看，只提醒
  assert.ok(
    v.notes.some((n) => /按类目均价 \$17 算白牌退路.*倒贴 \$0\.02/.test(n)),
    v.notes.join(' | '),
  );
  assert.equal(v.premium, true, '行上带"比同类贵"的标记：排在同样齐的品后面');
  assert.ok(caveatCountOf(v) >= 1);
  assert.equal(v.pricePremium.ratio, 2.02);
  assert.equal(v.pricePremium.whiteLabelHardLeft, -0.02);
  // 花深挖积分前的 0 成本必查项照旧提示先搜品牌
  assert.ok(
    preDiveChecksOf(battleBunkerRow, {siteCountry: 'US', premiumRatio: 2.02}).some((c) =>
      c.includes('先 0 成本搜品牌「Battle Bunker」'),
    ),
  );
});

test('正常蓝海品不被误杀：均价附近 + 健康类目照旧标"可做"，且自动排在死红海高溢价品前面', () => {
  const normalRow = {
    id: 'B0HEALTHY1',
    title: 'Silicone Sink Mat Kitchen Dish Drying Pad',
    brand: 'XyzHome',
    price: 21.99,
    salesMonthly: 180,
    reviewCount: 45,
    star: 4.6,
    ageMonths: 8,
    weightKg: 0.4,
    fulfillmentFee: 4.5,
    fulfillmentShare: 0.205,
    sellerCountry: 'CN',
  };
  const healthy = viabilityOf(normalRow, {
    adShare: 0.22,
    marketAvgPrice: 19.5,
    marketAvgReviews: 260,
    marketNewSharePct: 16,
    adCostPerOrder: 4.8,
    siteCountry: 'US',
  });
  assert.equal(healthy.verdict, '可做');
  assert.equal(healthy.pending.length, 0);

  const trap = viabilityOf(battleBunkerRow, {
    adShare: 8.39 / 34.4,
    marketAvgPrice: 17,
    marketAvgReviews: 6086,
    marketNewSharePct: 0.2,
    adCostPerOrder: 8.39,
    siteCountry: 'US',
  });
  const picked = pickFirst([
    {...battleBunkerRow, verdict: trap.verdict, pending: trap.pending, score: 84.7},
    {...normalRow, verdict: healthy.verdict, pending: healthy.pending, score: 75},
  ]);
  assert.equal(picked.first.id, 'B0HEALTHY1', '健康的蓝海可做品自动排第一，高溢价红海品退到备胎');
});

test('边界：高评死水（≥2500评且0%新品）降待核；日常低评类目低新品占比只提示不误杀；不传市场参数老行为不变', () => {
  const baseRow = {
    id: 'B0TEST1',
    title: 'Simple Wall Hook Heavy Duty',
    price: 20,
    salesMonthly: 150,
    reviewCount: 50,
    star: 4.6,
    ageMonths: 8,
    weightKg: 0.3,
    fulfillmentFee: 4,
    fulfillmentShare: 0.2,
  };
  assert.equal(viabilityOf(baseRow, {adShare: 0.2}).verdict, '可做', '不传市场基线时老单测行为不变');

  // 高评死水（≥2500 评 + 0% 新品）仍降待核
  const deadWater = viabilityOf(baseRow, {adShare: 0.2, marketAvgReviews: 3000, marketNewSharePct: 0});
  assert.equal(deadWater.verdict, '待核');
  assert.ok(deadWater.pending.some((p) => /平均评论 3000 条且近 3 个月新品占比 0%/.test(p)));

  // 正常低评日常类目（美站新品占比中位数仅 0.67%）：0.5% 不强杀成待核，只进 notes 提示
  const normalDaily = viabilityOf(baseRow, {adShare: 0.2, marketAvgReviews: 1800, marketNewSharePct: 0.5});
  assert.equal(normalDaily.verdict, '可做');
  assert.ok(normalDaily.notes.some((n) => /新品占比 0\.5%/.test(n)));
});

test('深挖前 0 成本核查：本土店 / 高溢价 / 标题带品牌触发排查提示，并在报告 dive 命令之前展示', () => {
  const checks = preDiveChecksOf(battleBunkerRow, {siteCountry: 'US', premiumRatio: 2.02});
  assert.equal(checks.length, 1);
  assert.match(checks[0], /先 0 成本搜品牌「Battle Bunker」/);
  assert.match(checks[0], /本土店（US）/);
  assert.match(checks[0], /2 倍/);
  assert.match(checks[0], /网红/);

  // 普通无溢价且非本土且标题不带品牌的壳品牌不刷屏
  assert.deepEqual(
    preDiveChecksOf(
      {brand: 'QweRty', title: 'Silicone Dish Mat', sellerCountry: 'CN'},
      {siteCountry: 'US', premiumRatio: 1.1},
    ),
    [],
  );

  // 报告与一页结论：把白牌退路与深挖前核查印在 dive 命令前面
  const first = {
    ...battleBunkerRow,
    verdict: '待核',
    pending: ['售价 $34.4 是类目均价 $17 的 2 倍'],
    market: 'Resistance Bands',
    nodeId: '23533915011',
    mainKeyword: 'resistance bands for working out',
    pricePremium: {ratio: 2.02, refPrice: 17, refLabel: '类目均价', whiteLabelHardLeft: -0.02},
    fallbackTargetCost: {priceUsd: 17, line: '常规 ≤¥10 / 轻广 ≤¥22'},
    preDiveChecks: checks,
  };
  const rep = {
    meta: {
      title: '蓝海选品',
      day: '2026-12-02',
      flowNote: '选类目 → 判品',
      platform: 'amazon',
      currency: 'USD',
      labels: {id: 'ASIN', fulfillment: 'FBA', currency: '$'},
      settings: {showRows: 20, deep: 0, spread: false, platform: 'amazon'},
      directions: ['resistance bands'],
      categories: {total: 1, skipped: [], loose: [], rescued: [], failed: []},
      local: {used: false, reason: '离线'},
    },
    summary: {
      markets: 1,
      candidateMarkets: 1,
      rows: 1,
      byVerdict: {可做: 0, 待核: 1, 不做: 0},
      unseen: 1,
      afterDeep: {},
    },
    pick: pickFirst([first]),
    picklist: [first],
    markets: [],
    candidates: [],
    finalists: [],
    nearMisses: [],
    blacklisted: [],
    loose: [],
    rescued: [],
    failedDirections: [],
    passed: [],
    limitations: [],
    local: {used: false, reason: '离线', stats: {byTask: {}}},
  };
  const md = renderMd(rep);
  const checkPos = md.indexOf('花积分深挖前先 0 成本核一遍');
  const divePos = md.indexOf('run.mjs dive');
  assert.ok(checkPos > 0 && divePos > checkPos, '0 成本品牌核查必须印在 dive 命令之前');
  assert.match(md, /白牌退路（按类目均价 \$17 算）：常规 ≤¥10 \/ 轻广 ≤¥22；扣完佣金\/履约\/主词广告已倒贴 \$0\.02/);

  const one = buildOnePage({report: rep, stats: {calls: 1}, day: '2026-12-02'});
  assert.match(one, /深挖前先 0 成本核：先 0 成本搜品牌「Battle Bunker」/);
  assert.ok(EARLY_GUARDRAILS.premiumPriceRatio === 1.6);
});

test('高溢价放宽（2026-12-03 用户定调）：按类目均价算白牌退路还剩钱 → 溢价算加分，不再降待核', () => {
  const row = {
    ...battleBunkerRow,
    price: 33,
    brand: 'SomeBrand',
    brandInTitle: true,
    fulfillmentFee: 4,
    fulfillmentShare: 4 / 33,
  };
  const v = viabilityOf(row, {
    adShare: 2 / 33,
    marketAvgPrice: 15,
    marketMedianPrice: 17,
    marketAvgReviews: 800,
    marketNewSharePct: 12,
    adCostPerOrder: 2,
    siteCountry: 'US',
  });
  assert.equal(v.verdict, '可做', '退路为正时溢价不该把品压成待核');
  assert.ok(!v.pending.some((p) => /是类目均价/.test(p)), '溢价不再进 pending');
  assert.ok(
    v.notes.some((n) => /溢价算加分/.test(n) && /白牌退路还剩/.test(n)),
    '但必须留提示：溢价来源仍要核',
  );
});

test('高溢价：退路算出来是负的也只提醒（2026-12-04 用户定调），行上带 premium 标记、排在同样齐的品后面', () => {
  const row = {...battleBunkerRow, price: 33, fulfillmentFee: 7, fulfillmentShare: 7 / 33};
  const v = viabilityOf(row, {
    adShare: 9 / 33,
    marketAvgPrice: 15,
    marketMedianPrice: 17,
    marketAvgReviews: 800,
    marketNewSharePct: 12,
    adCostPerOrder: 9,
    siteCountry: 'US',
  });
  // 以前降待核（"卖不到高价就亏穿"）。验证轮里又轻、在价格带内、评论少的品有一批被它压住，用户定调改成只提醒
  assert.ok(!v.pending.some((p) => /倒贴|是类目均价/.test(p)), '溢价和退路倒贴都不再进待核');
  assert.ok(
    v.notes.some((n) => /按类目均价 \$15 算白牌退路.*倒贴/.test(n)),
    v.notes.join(' | '),
  );
  assert.ok(
    v.notes.some((n) => /是类目均价 \$15 的 2\.2 倍/.test(n)),
    v.notes.join(' | '),
  );
  assert.equal(v.premium, true);
  assert.equal(caveatCountOf(v), 1);
  assert.equal(v.verdict, '可做', '这条 fixture 没有别的待核原因：溢价只提醒，不拦路');
});
