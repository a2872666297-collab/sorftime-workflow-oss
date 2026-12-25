// select-nonamazon-accounting-flow.test.mjs — 亚马逊以外平台选品算账：整条流程（沃尔玛行业基准 / 广告与重量假设 / Temu 供货价账 / 算账名额）
// 从 select-nonamazon-accounting.test.mjs 拆出；共用夹具在 _select-nonamazon-helpers.mjs，全程离线。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {candOf, fakeSupply, run, temuAdapter, walmartAdapter} from './_select-nonamazon-helpers.mjs';

const {cardOf} = await import('../programs/select/card.mjs');
const {fulfillmentModeOf} = await import('../programs/select/modes.mjs');
const {dataHealth, renderHealth} = await import('../programs/select/health.mjs');
const {STRATEGIES} = await import('../knowledge/playbooks.mjs');
const {stats} = await import('../platforms/core/budget.mjs');

test('流程：沃尔玛默认就按行业基准估退货率 → 毛利算得出、进得了试水清单，口径段写明是估的', async () => {
  const mcpCalls = fakeSupply();
  const r = await run(walmartAdapter());
  // 离线：预算台账记下的每一次调用，都必须是打在假的 1688 端点上的（一个都不许漏到线上）
  assert.ok(mcpCalls.length > 0, '算账链要真的去搜报价');
  assert.equal(stats().calls, mcpCalls.length, '台账里的调用数 = 假端点收到的调用数');
  assert.ok(
    mcpCalls.every((c) => /^(ali1688_|product_content)/.test(c.tool)),
    mcpCalls.map((c) => c.tool).join(','),
  );
  const c = candOf(r);
  assert.ok(c, '候选里要有 W1');
  assert.equal(c.econ.status, 'ok', JSON.stringify(c.econ));
  assert.equal(typeof c.econ.marginPct, 'number');
  assert.ok(c.econ.marginPct > 0);
  assert.ok(
    c.econ.caveats.some((x) => /退货率按行业基准/.test(x)),
    (c.econ.caveats ?? []).join(' | '),
  );
  assert.ok(c.econ.caveats.some((x) => /行业口径，不是平台实测/.test(x)));
  assert.equal(c.weightKg, 1, '平台给了重量就是实测重量');
  // 平台不给广告数据：放行 + 提醒，不拦
  assert.equal(c.econ.gapPt, null);
  assert.equal(c.trial.ready, true);
  assert.match(c.trial.caution, /广告余量判不了/);
  assert.ok(
    r.limitations.some((x) => /按行业基准共识带的上沿估了/.test(x)),
    r.limitations.join('\n'),
  );
  assert.ok(r.limitations.some((x) => /不是平台实测/.test(x) && /--no-return-benchmark/.test(x)));
  assert.ok(
    r.limitations.some((x) => /^广告：这个平台的接口不给点击价/.test(x)),
    r.limitations.join('\n'),
  );
});

test('流程：--no-return-benchmark 关掉假设 → 毛利照旧算不出，如实写"没有估"', async () => {
  fakeSupply();
  const r = await run(walmartAdapter(), {returnBenchmark: false});
  const c = candOf(r);
  assert.ok(c.econ.marginPct == null, '关掉就不许悄悄估');
  assert.ok(!(c.econ.caveats ?? []).some((x) => /退货率按行业基准/.test(x)));
  assert.ok(
    r.limitations.some((x) => /没有按行业基准估/.test(x)),
    r.limitations.join('\n'),
  );
});

test('流程：平台实测 / 卖家给的退货率都比行业基准优先', async () => {
  fakeSupply();
  const measured = await run(walmartAdapter({marketOver: {quality: {returnRate: 5}}}));
  const mc = candOf(measured);
  assert.ok(!(mc.econ.caveats ?? []).some((x) => /退货率按行业基准/.test(x)), '平台有实测就不套基准');

  const given = await run(walmartAdapter(), {returnRate: 12});
  const gc = candOf(given);
  assert.equal(typeof gc.econ.marginPct, 'number');
  assert.ok(!(gc.econ.caveats ?? []).some((x) => /退货率按行业基准/.test(x)), '卖家给的优先于基准');
  assert.ok(given.limitations.some((x) => /本轮用 12% 是\*\*人工给的\*\*/.test(x)));
});

test('流程：--assume-ad-share 给了占比 → 广告余量与回本算得出来，标成假设；平台不给重量时 --assume-weight-kg 顶上', async () => {
  fakeSupply();
  const r = await run(walmartAdapter({weightKg: null}), {assumeAdShare: 20, assumeWeightKg: 1});
  const c = candOf(r);
  assert.equal(c.econ.status, 'ok', JSON.stringify(c.econ));
  assert.equal(typeof c.econ.marginPct, 'number');
  assert.equal(typeof c.econ.gapPt, 'number');
  assert.ok(c.econ.gapPt > 0, `毛利减 20% 占比应为正：${c.econ.gapPt}`);
  assert.match(c.econ.adReason, /^广告费按假设/);
  assert.ok(
    c.econ.caveats.some((x) => /重量按你给的假设 1kg 算/.test(x)),
    (c.econ.caveats ?? []).join(' | '),
  );
  assert.ok(c.econ.caveats.some((x) => /广告费按你给的假设算/.test(x)));
  assert.equal(c.weightKg, null, '人工假设的重量不许写成实测重量');
  assert.equal(c.weightAssumedKg, 1);
  // 报告别自相矛盾（2026-12-08 Shopee / Temu 真跑：账按 0.5kg 算出了运费，方案卡和自检却写"重量没采到：运费算不出"）
  const card = cardOf(c, {strategy: STRATEGIES.puhuo, settings: {}, meta: {platform: 'walmart'}, platform: 'walmart'});
  const wLine = card.verify.find((v) => v.key === 'product.weightKgMax');
  assert.match(wLine.ifUnverified, /账是按你给的假设 1kg 算的.*拿样称重后再核/);
  assert.ok(!/运费算不出/.test(wLine.ifUnverified), '用了假设就不许说"运费算不出"');
  assert.match(card.plan.supply.why, /重量 按假设 1kg（平台不回重量）/);
  assert.match(card.plan.supply.verify[0].ifUnverified, /按你给的假设 1kg 算的.*拿样称重后再核/);
  assert.ok(
    card.plan.platform.evidence.some(
      (e) => e.label === '单件重量（你给的假设）' && e.value === 1 && e.caliber === '假设',
    ),
    JSON.stringify(card.plan.platform.evidence),
  );
  const fb = fulfillmentModeOf(c, {platform: 'amazon'});
  assert.match(fb.why, /没有实测重量.*按假设估/);
  assert.match(fb.verify[0].ifUnverified, /按你给的假设 1kg 算的.*拿样称重后再核/);
  const health = dataHealth(r);
  const wRow = health.rows.find((x) => x.label === '重量');
  assert.equal(wRow.assumed, wRow.missing, '自检要知道这些行的账用了假设（没采到的重量全都按假设算了）');
  assert.ok(wRow.assumed > 0);
  assert.ok(
    renderHealth(health).some((l) =>
      new RegExp(
        `^- 重量：${wRow.missing}/${wRow.total} 行没采到.*其中 ${wRow.assumed} 行的账按你给的重量假设算了.*拿样称重后再核`,
      ).test(l),
    ),
    renderHealth(health).join('\n'),
  );
  // 没用假设的品：照旧写"运费算不出"
  const plain = {...c, weightAssumedKg: null};
  assert.match(
    cardOf(plain, {strategy: STRATEGIES.puhuo, platform: 'walmart'}).verify.find((v) => v.key === 'product.weightKgMax')
      .ifUnverified,
    /重量没采到：运费算不出/,
  );
  assert.equal(c.trial.ready, true);
  assert.ok(
    r.limitations.some((x) => /^重量：有 .* 个品平台不回重量/.test(x)),
    r.limitations.join('\n'),
  );
  assert.ok(r.limitations.some((x) => /--assume-ad-share/.test(x) && /每单广告费 = 售价 × 20%/.test(x)));
  assert.ok(!r.limitations.some((x) => /^广告：这个平台的接口不给点击价/.test(x)), '给了占比就不再写"账里没扣广告费"');
});

test('流程：Temu 全托管（默认）走供货价账——没给供货价 / 扣点 / 国内运费就照实写"缺什么"，不再套跨境模板；没开算账 / 别的平台不贴', async () => {
  // 2026-12-08 Temu 真跑：到岸成本里套着海运头程 + 美国关税，毛利因为"没有佣金费率"算不出，报告却没说这本账对全托管不成立。
  // 2026-12-09 重做：全托管卖家的收入是供货价，走供货价账；缺的数由卖家给，一个都不写死。
  fakeSupply();
  const temu = temuAdapter();
  const r = await run(temu, {platform: 'temu', assumeWeightKg: 0.5});
  const c = candOf(r);
  assert.ok(c.econ.temu, '账本身要挂在候选上');
  assert.equal(c.econ.temu.model, 'temu-supply');
  assert.equal(c.econ.temu.ok, false);
  assert.deepEqual(c.econ.temu.missing, ['供货价', '后台扣点率', '国内段运费单价']);
  assert.equal(c.econ.marginPct, null, '缺供货价时毛利不许有数');
  assert.equal(c.econ.landedCost, null, '跨境模板的到岸成本（含海运、关税）不许带出去');
  assert.ok(!c.econ.caveats.some((x) => /海运|关税按税号|退货率按/.test(x)), c.econ.caveats.join(' | '));
  assert.equal(c.trial.ready, false);
  assert.match(c.trial.reason, /供货价账算不出（缺供货价、后台扣点率、国内段运费单价）/);
  assert.ok(
    r.limitations.some((x) => /^Temu 全托管走供货价账/.test(x)),
    r.limitations.join('\n'),
  );
  const miss = r.limitations.find((x) => /^供货价账没算成/.test(x));
  assert.match(miss, /缺：供货价（--temu-supply-price/);
  assert.match(miss, /后台扣点率（--temu-commission-pct）/);
  assert.match(miss, /国内段到集运仓的运费单价（--temu-domestic-freight）/);
  assert.ok(
    r.limitations.some((x) => /美国站 2026 年新卖家只开半托管/.test(x) && /行业报道口径/.test(x)),
    '美国站那句要标清是行业报道口径',
  );
  assert.ok(
    !r.limitations.some((x) => /^Temu 的账套的是跨境模板/.test(x)),
    '旧说法（这本账套的是跨境模板、毛利算不出）不许再出现',
  );
  const off = await run(temu, {platform: 'temu', deep: 0});
  assert.ok(!off.limitations.some((x) => /供货价账/.test(x)), '没开算账就没有"这本账"，不贴');
  const wal = await run(walmartAdapter(), {});
  assert.ok(!wal.limitations.some((x) => /供货价账/.test(x)), wal.limitations.join('\n'));
});

test('流程：Temu 全托管给了四个数 → 供货价账算得出毛利和保本拿货价，账里没有海运 / 关税 / 广告', async () => {
  fakeSupply();
  const r = await run(temuAdapter(), {
    platform: 'temu',
    assumeWeightKg: 0.5,
    temuSupplyPriceCny: 25,
    temuCommissionPct: 8,
    temuShippingFeeUsd: 1,
    temuDomesticFreightCny: 2,
  });
  const c = candOf(r);
  const t = c.econ.temu;
  assert.equal(t.ok, true, JSON.stringify(t));
  // 四则运算：按候选上的零售价和拿货价复核一遍
  const commission = (t.retailPriceUsd - 1) * 0.08 * t.cnyPerUsd;
  assert.ok(Math.abs(t.commissionCny - commission) < 0.01, `${t.commissionCny} vs ${commission}`);
  assert.equal(t.domesticFreightCny, 1, '国内段 = 2 元/kg × 假设的 0.5kg');
  assert.ok(Math.abs(t.grossProfitCny - (25 - commission - 1 - t.purchasePriceCny)) < 0.011, JSON.stringify(t));
  assert.ok(Math.abs(t.maxPurchasePriceCny - (25 - commission - 1)) < 0.011, JSON.stringify(t));
  assert.equal(typeof c.econ.marginPct, 'number');
  assert.equal(c.econ.marginPct, t.grossMarginPct);
  assert.equal(c.econ.breakEvenAcosPct, t.grossMarginPct, '上限的分母是供货价，不是零售价');
  assert.equal(c.econ.gapPt, null, '全托管没有广告');
  assert.match(c.econ.adReason, /全托管没有广告/);
  assert.ok(
    c.econ.caveats.some((x) => /^保本拿货价/.test(x)),
    c.econ.caveats.join(' | '),
  );
  assert.ok(c.econ.caveats.some((x) => /没扣：包材、售后扣款/.test(x)));
  assert.ok(
    c.econ.caveats.some((x) => /重量按你给的假设 0.5kg 算.*国内段运费随这个假设变/.test(x)),
    c.econ.caveats.join(' | '),
  );
  assert.ok(!c.econ.caveats.some((x) => /海运|关税按税号|退货率按|广告/.test(x)), c.econ.caveats.join(' | '));
  assert.equal(c.trial.ready, true, JSON.stringify(c.trial));
  assert.match(c.trial.caution ?? '', /全托管没有广告/);
  assert.ok(
    c.decision.check.some((x) => /全托管没有广告，不判广告可投性/.test(x)),
    JSON.stringify(c.decision),
  );
  assert.ok(!c.decision.check.some((x) => /算不出广告可投性/.test(x)), JSON.stringify(c.decision));
  assert.ok(
    r.limitations.some((x) =>
      /四个数都按你给的算：供货价 ¥25\/件、后台扣点率 8%、国内段 ¥2\/kg；平台运费 \$1\/件/.test(x),
    ),
    r.limitations.join('\n'),
  );
  assert.ok(!r.limitations.some((x) => /供货价账没算成/.test(x)));
});

test('流程：Temu 全托管报的供货价太低（扣点比供货价还高）→ 负佣金提醒，不进试水清单', async () => {
  fakeSupply();
  const r = await run(temuAdapter(), {
    platform: 'temu',
    assumeWeightKg: 0.5,
    temuSupplyPriceCny: 0.5,
    temuCommissionPct: 60,
    temuDomesticFreightCny: 2,
  });
  const c = candOf(r);
  assert.equal(c.econ.temu.negativeSettlement, true, JSON.stringify(c.econ.temu));
  assert.ok(
    c.econ.caveats.some((x) => /^负佣金：平台扣点/.test(x)),
    c.econ.caveats.join(' | '),
  );
  assert.equal(c.trial.ready, false);
  assert.match(c.trial.reason, /负佣金/);
});

test('流程：Temu 半托管 → 走跨境模板 + 卖家按后台填的类目佣金，不挂供货价账', async () => {
  fakeSupply();
  const r = await run(temuAdapter(), {
    platform: 'temu',
    temuMode: 'semi',
    temuCommissionPct: 10,
    assumeWeightKg: 0.5,
    assumeFulfillmentUsd: 1.5,
  });
  const c = candOf(r);
  assert.equal(c.econ.temu ?? null, null);
  assert.ok(
    c.econ.caveats.some((x) => /半托管类目佣金按你填的后台费率 10% 算/.test(x)),
    c.econ.caveats.join(' | '),
  );
  // 填了佣金、履约费和重量：半托管的毛利要算得出来（以前永远算不出）
  assert.equal(typeof c.econ.marginPct, 'number', JSON.stringify(c.econ));
  assert.ok(!c.econ.missing.includes('referralPct'), JSON.stringify(c.econ.missing));
  assert.ok(
    r.limitations.some((x) => /^Temu 半托管的账/.test(x)),
    r.limitations.join('\n'),
  );
  assert.ok(
    r.limitations.some((x) => /半托管类目佣金按你填的后台费率 10%/.test(x)),
    r.limitations.join('\n'),
  );
});

test('流程：Temu 供货价账的参数带在别的平台上 → 直接拒，不悄悄忽略', async () => {
  fakeSupply();
  await assert.rejects(run(walmartAdapter(), {temuSupplyPriceCny: 20}), /只对 Temu 的选品有效/);
  await assert.rejects(run(walmartAdapter(), {temuMode: 'semi'}), /只对 Temu 的选品有效/);
});

test('流程：算账名额先给可做的品，榜上排在前面的待核不抢（2026-12-08 Shopee 真跑：常识闸判"用了宜家品牌名"的待核排在榜前，--deep=1 的账算在了它身上）', async () => {
  fakeSupply();
  const base = walmartAdapter();
  // W1 排在榜首、但评分没采到 → 待核；W2 齐全 → 可做
  const adapter = {
    ...base,
    async listBestSellers(args) {
      const res = await base.listBestSellers(args);
      return {...res, products: res.products.map((p) => (p.id === 'W1' ? {...p, star: null, reviewCount: null} : p))};
    },
  };
  const r = await run(adapter, {deep: 1});
  const verdictOf = (id) =>
    r.passed.find((x) => x.name === 'Home Storage & Organization')?.products.find((x) => x.id === id)?.verdict;
  assert.equal(verdictOf('W1'), '待核', '前提：W1 是待核');
  assert.equal(verdictOf('W2'), '可做', '前提：W2 是可做');
  assert.deepEqual(
    r.candidates.map((c) => c.id),
    ['W2'],
    `只有一档算账，要花在可做的 W2 上：${JSON.stringify(r.candidates.map((c) => c.id))}`,
  );
  // 两档：可做先、待核后
  const two = await run(adapter, {deep: 2});
  assert.deepEqual(
    two.candidates.map((c) => c.id),
    ['W2', 'W1'],
  );
});
