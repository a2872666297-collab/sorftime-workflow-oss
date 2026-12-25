// select-nonamazon-accounting.test.mjs — 亚马逊以外平台的选品算账（2026-12-08）
//
// 以前：沃尔玛 / TikTok / Shopee / Temu 的接口不回退货率 → 净收入与毛利永远算不出；没有点击价 / 转化率 → 广告余量判不了、
// 整批进不了"这次就试"；不回重量 → 头程与履约费断。报告只能写"算不出"。
// 现在四件事，这个文件逐条钉死：
//   1) 退货率三档，高的优先：卖家给的（--return-rate）> 平台实测 > 行业基准共识带上沿（默认开，--no-return-benchmark 关）；
//      没有对应类目基准的、基准分歧太大的，照旧不给（不套全局平均）；
//   2) 每个用到假设的品，行上都带一句来源（"行业口径，不是平台实测"），成本明细里退货率标成假设值（source=config）；
//   3) 平台不给广告数据：广告余量判不了 → 放行 + 提醒（不是拦路）；卖家给了 --assume-ad-share 就按占比估，理由最前面写明是假设；
//   4) 平台有真费率的（WFS）以平台为准，--assume-fulfillment-usd 只在没有平台费率时顶上。
//
// 本文件不发任何真实请求：joinSupply 的 MCP 端点由 _offline.mjs 的假 fetch 顶上；所有样本都是构造的。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fakeSupply, walmartJoin} from './_select-nonamazon-helpers.mjs';

const {assumedReturnRateFor} = await import('../knowledge/return-rate-benchmarks.mjs');
const {joinSupply} = await import('../economics/supply-join.mjs');
const {runBatch} = await import('../analyzers/supply-batch.mjs');
const {trialReadiness} = await import('../programs/select/flow.mjs');
const {toCandidate} = await import('../programs/select/report.mjs');
const {buildTrialPlan} = await import('../programs/select/vertical.mjs');

test('行业基准假设值：只给有共识带的类目，取上沿；分歧大的和没有基准的一律不给', () => {
  const home = assumedReturnRateFor('Home Storage & Organization');
  assert.equal(home.key, 'home_kitchen');
  assert.equal(home.ratePct, 8, '取共识带上沿，偏保守');
  assert.match(home.source, /行业口径，不是平台实测/);
  assert.match(home.source, /常态 5–8%/);
  assert.equal(assumedReturnRateFor('Consumer Electronics').ratePct, 12);
  // 服装：基准分歧"高"，共识带只能当数量级，拿一个点去算毛利是假精确
  assert.equal(assumedReturnRateFor("Women's Apparel"), null);
  // 没有基准的类目：不套全局平均
  assert.equal(assumedReturnRateFor('Industrial Scientific Lab Supplies'), null);
  assert.equal(assumedReturnRateFor(''), null);
  assert.equal(assumedReturnRateFor(undefined), null);
});

test('算账链：沃尔玛类目没有退货率时，行业基准假设让毛利算得出来，并标成假设值', async () => {
  const calls = fakeSupply();
  const none = await walmartJoin();
  assert.equal(none.economics.values.grossProfit, null, '不给退货率就不算毛利（不是按 0 算）');
  assert.ok(none.economics.missing.includes('returnRate'));
  assert.equal(calls.filter((c) => c.tool === 'ali1688_product_request').length, 1);

  const assumed = await walmartJoin({
    returnRate: 8,
    returnRateSource: '行业基准共识带上沿 8%（家居厨房常态 5–8%；行业口径，不是平台实测）',
  });
  assert.equal(typeof assumed.economics.values.grossProfit, 'number');
  assert.ok(assumed.economics.values.grossProfit > 0);
  assert.equal(assumed.economics.values.netRevenue, 23, '25 × (1 − 8%)');
  assert.ok(!assumed.economics.missing.includes('returnRate'));
  // 成本明细里看得出这是人给的：不是裸数字，也不是"平台实测"
  assert.equal(assumed.economics.inputs.returnRate.source, 'config');
  assert.match(assumed.economics.inputs.returnRate.basis, /行业口径，不是平台实测/);
  assert.equal(assumed.economics.inputs.returnRate.value, 8);

  // 平台实测（类目记录里带着）：以实测为准，不套基准
  const measured = await walmartJoin({marketRec: {name: 'Home Storage & Organization', quality: {returnRate: 5}}});
  assert.equal(measured.economics.inputs.returnRate.source, 'mcp');
  assert.equal(measured.economics.values.netRevenue, 23.75, '25 × (1 − 5%)');
});

test('算账链：平台有真费率时以平台为准，履约费的人工假设只在没有平台费率时顶上', async () => {
  fakeSupply();
  const wfs = await walmartJoin({returnRate: 8, returnRateSource: '行业基准', fulfillmentUsd: 1.2});
  assert.equal(wfs.economics.inputs.fulfillment.source, 'official', 'WFS 算得出：人工假设不许盖掉平台费率');
  assert.match(wfs.economics.inputs.fulfillment.basis, /WFS/);

  const shopee = await walmartJoin({
    platform: 'shopee',
    site: 'SG',
    marketRec: {name: 'Storage', quality: {returnRate: null}},
    returnRate: 8,
    returnRateSource: '行业基准',
    fulfillmentUsd: 1.2,
  });
  assert.equal(shopee.economics.inputs.fulfillment.source, 'config', 'Shopee 尾程没有核实过的费率：用人工假设');
  assert.equal(shopee.economics.inputs.fulfillment.value, 1.2);
  assert.match(shopee.economics.inputs.fulfillment.basis, /人工假设/);
  assert.equal(typeof shopee.economics.values.grossMarginPct, 'number');

  const shopeeNoFee = await walmartJoin({
    platform: 'shopee',
    site: 'SG',
    marketRec: {name: 'Storage', quality: {returnRate: null}},
    returnRate: 8,
    returnRateSource: '行业基准',
  });
  assert.equal(shopeeNoFee.economics.values.grossProfit, null, '不给履约费假设就不编一个');
  assert.ok(shopeeNoFee.economics.missing.includes('fulfillment'));
});

test('算账行：人工假设跟着行走（退货率 / 履约费），读清单的人在每个品上都看得到', async () => {
  fakeSupply();
  const {rows} = await runBatch({
    products: [
      {
        id: 'W1',
        title: 'Clear Storage Organizer Bin, 12 Qt',
        platform: 'walmart',
        priceUsd: 25,
        weightKg: 1,
        returnRate: 8,
        returnRateSource: '行业基准共识带上沿 8%（行业口径，不是平台实测）',
        fulfillmentUsd: 1.2,
        costCaveats: [
          '退货率按行业基准共识带上沿 8%（行业口径，不是平台实测）',
          '履约费按你给的假设 $1.2/单 算（平台没有核实过的履约费率）',
        ],
      },
    ],
    join: (p) => joinSupply({platform: p.platform, site: 'US', ...p}),
    qty: 150,
  });
  const row = rows[0];
  assert.equal(row.status, 'ok');
  assert.equal(typeof row.marginPct, 'number');
  assert.ok(
    row.caveats.some((c) => /退货率按行业基准/.test(c)),
    row.caveats.join(' | '),
  );
  assert.ok(
    row.caveats.some((c) => /履约费按你给的假设/.test(c)),
    row.caveats.join(' | '),
  );
});

test('试水线：平台不给广告数据 → 广告余量判不了是提醒，不是拦路；平台有广告数据时照旧拦', () => {
  const up = {growthPct: 15, priorAvg: 400};
  const econ = {status: 'ok', landedCost: 10, marginPct: 40, gapPt: null};
  const walmart = trialReadiness({trend: up, econ}, {adsKnown: false});
  assert.equal(walmart.ready, true, '平台没数据不是品不行');
  assert.match(walmart.caution, /广告余量判不了/);
  assert.match(walmart.caution, /账里没扣广告费/);
  // 平台有广告数据却算不出余量：照旧不放进"这次就试"
  assert.equal(trialReadiness({trend: up, econ}).ready, false);
  assert.match(trialReadiness({trend: up, econ}).reason, /判不了/);
  // 给了余量就按余量判，与平台无关
  assert.equal(trialReadiness({trend: up, econ: {...econ, gapPt: -6.6}}, {adsKnown: false}).ready, false);
  assert.equal(trialReadiness({trend: up, econ: {...econ, gapPt: 12}}, {adsKnown: false}).ready, true);
});

test('候选：广告费是人工估的 → 广告余量算得出来，理由最前面写明"按假设"', () => {
  const market = {
    market: {nodeId: '1', name: 'Home Storage'},
    verify: {keywordRec: {keywords: {cpc: null, purchaseCvr: null}}},
  };
  const item = {
    index: 0,
    flags: {meet: [], miss: [], unknown: [], notes: []},
    row: {id: 'W1', title: 'Clear Storage Organizer Bin', price: 25, priceUsd: 25},
  };
  const econRow = {
    status: 'ok',
    landedCostUsd: 8,
    priceUsd: 25,
    grossProfitUsd: 10.69,
    marginPct: 46.49,
    impliedAcosPct: 20,
    adCostAssumed: true,
    adCostPerOrderUsd: 5,
    caveats: ['广告费按你给的假设算：每单 = 售价 × 20%（这个平台不给点击价 / 转化率，上架后要实测）'],
  };
  const c = toCandidate(market, item, econRow);
  assert.equal(c.econ.gapPt, 22.8, '毛利 ÷ 售价 42.8% − 假设占比 20%');
  assert.match(c.econ.adReason, /^广告费按假设（每单 = 售价 × 20%）/);
  assert.ok(c.econ.caveats.some((x) => /广告费按你给的假设/.test(x)));
  // 平台实测的广告费：理由前面不加"按假设"
  const real = toCandidate(market, item, {...econRow, adCostAssumed: false});
  assert.ok(!/^广告费按假设/.test(real.econ.adReason));
});

test('候选：重量用了人工假设 → 候选上的重量照旧写 null（那是"实测重量"的字段），假设值单独带出来', () => {
  const market = {market: {nodeId: '1', name: 'Home Storage'}};
  const item = {
    index: 0,
    flags: {meet: [], miss: [], unknown: [], notes: []},
    row: {id: 'W1', title: 't', price: 25, weightKg: 1.2, weightAssumed: true},
  };
  assert.equal(toCandidate(market, item, null).weightKg, null);
  assert.equal(toCandidate(market, item, null).weightAssumedKg, 1.2, '方案卡 / 自检靠它说"账是按你给的假设算的"');
  const real = toCandidate(market, {...item, row: {...item.row, weightAssumed: false}}, null);
  assert.equal(real.weightKg, 1.2);
  assert.equal(real.weightAssumedKg, null, '实测重量不带假设值');
});

test('分档：广告余量判不了的品进观察档，原因照实写（不写成"余量待核、不到线"）', () => {
  const base = {
    id: 'W1',
    market: 'Home Storage',
    title: 't',
    trial: {ready: true},
    econ: {gapPt: null, marginPct: 40},
    capital: {cashRequiredUsd: 200},
  };
  const plan = buildTrialPlan([base], {capitalCapUsd: 500, target: 15});
  assert.equal(plan.watch.length, 1);
  assert.match(plan.watch[0].planReason, /广告余量判不了/);
  assert.match(plan.watch[0].planReason, /--assume-ad-share/);
  assert.ok(!/不到试款线/.test(plan.watch[0].planReason));
  // 首单超上限的照旧写超上限；余量不够的照旧写不够
  assert.match(
    buildTrialPlan([{...base, econ: {gapPt: 30}, capital: {cashRequiredUsd: 900}}], {}).watch[0].planReason,
    /超过上限/,
  );
  assert.match(buildTrialPlan([{...base, econ: {gapPt: 3}}], {}).watch[0].planReason, /余量 3\.0pt，不到试款线/);
  // 给了假设占比 → 分得出档
  assert.equal(buildTrialPlan([{...base, econ: {gapPt: 22.7}}], {}).main.length, 1);
});
