// 固定汇率快照（测试专用，见 _fx.mjs）：汇率必须联网之后，离线测试自己钉一份确定的数
import './_fx.mjs';
// Temu 全托管供货价账（2026-12-09）：纯函数 + 报告口径句 + 换算账行。离线、不联网。
// 口径是联网核实过的（见模块文件头）：卖家到手 = 供货价 − 平台扣点；扣点按 (零售价 − 平台运费) × 后台扣点率。
// 纪律：一个数都不写死，缺哪个就报哪个。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  applyTemuSupplyAccount,
  TEMU_NOT_DEDUCTED,
  temuAccountNotes,
  temuSupplyAccount,
  temuSupplyLines,
} from '../economics/temu-supply-account.mjs';

const near = (a, b, eps = 0.011, msg = '') => assert.ok(Math.abs(a - b) < eps, `${msg} ${a} vs ${b}`);
const full = {
  supplyPriceCny: 25,
  retailPriceUsd: 3.02,
  shippingFeeUsd: 1,
  commissionPct: 8,
  purchasePriceCny: 10,
  weightKg: 0.5,
  domesticFreightPerKgCny: 2,
  cnyPerUsd: 7.2,
};

test('四个数给齐 → 到手 / 毛利 / 保本拿货价都是四则运算，没扣的项照实列', () => {
  const a = temuSupplyAccount(full);
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(a.costsKnown, true);
  assert.deepEqual(a.missing, []);
  // 扣点 = (3.02 − 1) × 8% × 7.2
  near(a.commissionBaseUsd, 2.02, 1e-9);
  near(a.commissionCny, 2.02 * 0.08 * 7.2, 0.01);
  near(a.settlementCny, 25 - 2.02 * 0.08 * 7.2, 0.011);
  assert.equal(a.domesticFreightCny, 1);
  near(a.grossProfitCny, 25 - 2.02 * 0.08 * 7.2 - 1 - 10, 0.02);
  near(a.grossMarginPct, Math.round(((25 - 2.02 * 0.08 * 7.2 - 11) / 25) * 1000) / 10, 1e-9);
  near(a.maxPurchasePriceCny, 25 - 2.02 * 0.08 * 7.2 - 1, 0.011);
  assert.equal(a.negativeSettlement, false);
  assert.deepEqual(a.notDeducted, [...TEMU_NOT_DEDUCTED]);
  assert.ok(a.notes.some((x) => /^保本拿货价/.test(x)));
  assert.ok(a.notes.some((x) => /^没扣：包材、售后扣款/.test(x)));
});

test('一个数都不写死：什么都没给 → 算不出，缺什么报什么，不拿行业区间顶上', () => {
  const a = temuSupplyAccount();
  assert.equal(a.ok, false);
  assert.equal(a.costsKnown, false);
  assert.equal(a.commissionCny, null);
  assert.equal(a.settlementCny, null);
  assert.equal(a.maxPurchasePriceCny, null);
  assert.deepEqual(a.missing, ['供货价', '零售价', '后台扣点率', '国内段运费单价', '拿货价']);
  assert.ok(!a.notes.some((x) => /^全托管供货价账：到手/.test(x)), '扣点算不出时不许拼一句带数的口径');
});

test('只缺拿货价 → 毛利算不出，但保本拿货价照样给（去 1688 问价要用的就是它）', () => {
  const a = temuSupplyAccount({...full, purchasePriceCny: null});
  assert.equal(a.costsKnown, true);
  assert.equal(a.ok, false);
  assert.deepEqual(a.missing, ['拿货价']);
  assert.equal(a.grossProfitCny, null);
  near(a.maxPurchasePriceCny, 25 - 2.02 * 0.08 * 7.2 - 1, 0.011);
});

test('给了国内段单价、没给重量 → 缺的是"单件重量"，不按 0kg 算成免运费', () => {
  const a = temuSupplyAccount({...full, weightKg: null});
  assert.equal(a.costsKnown, false);
  assert.equal(a.domesticFreightCny, null);
  assert.deepEqual(a.missing, ['单件重量']);
});

test('平台运费没给 → 扣点按零售价全额算（偏高估）并写明；给了就按扣运费后的算', () => {
  const noShip = temuSupplyAccount({...full, shippingFeeUsd: null});
  near(noShip.commissionBaseUsd, 3.02, 1e-9);
  near(noShip.commissionCny, 3.02 * 0.08 * 7.2, 0.01);
  assert.ok(noShip.commissionCny > temuSupplyAccount(full).commissionCny, '不给运费时扣点只会更高，对卖家是保守方向');
  assert.ok(noShip.notes.some((x) => /平台运费没给：扣点按零售价全额算，偏高估/.test(x)));
  assert.ok(!temuSupplyAccount(full).notes.some((x) => /平台运费没给/.test(x)));
});

test('负佣金：扣点比供货价还高 → 到手为负、单独标出来', () => {
  const a = temuSupplyAccount({...full, supplyPriceCny: 0.5, commissionPct: 60});
  assert.equal(a.costsKnown, true);
  assert.equal(a.negativeSettlement, true);
  assert.ok(a.settlementCny < 0);
  assert.ok(a.notes.some((x) => /^负佣金：平台扣点/.test(x)));
});

test('扣点 + 国内段运费吃光了供货价但还没到负佣金 → 保本拿货价为负，也写"报不得"', () => {
  const a = temuSupplyAccount({...full, supplyPriceCny: 2, commissionPct: 8});
  assert.equal(a.negativeSettlement, false);
  assert.ok(a.maxPurchasePriceCny < 0);
  assert.ok(a.notes.some((x) => /连扣点和国内段运费都不够.*这个供货价报不得/.test(x)));
});

test('汇率：没给用实时快照，给了用给的；都写明来源（2026-12-11 起不再有 7.2 兜底）', () => {
  const a = temuSupplyAccount(full); // full 里显式给了 7.2
  assert.equal(a.cnyPerUsd, 7.2);
  assert.ok(a.notes.some((x) => /汇率用调用方给的 7\.2 元\/美元/.test(x)));
  const b = temuSupplyAccount({...full, cnyPerUsd: 7.0});
  assert.equal(b.cnyPerUsd, 7.0);
  near(b.commissionCny, 2.02 * 0.08 * 7.0, 0.01);
  // 不给汇率就走实时快照（测试里钉的是 7.2）
  const live = temuSupplyAccount({...full, cnyPerUsd: undefined});
  assert.equal(live.cnyPerUsd, 7.2);
  assert.ok(live.notes.some((x) => /汇率按实时 1 美元 = 7\.2 元/.test(x)));
});

test('超范围的数按缺失处理：扣点率 >100、供货价 ≤0', () => {
  const a = temuSupplyAccount({...full, commissionPct: 120, supplyPriceCny: 0});
  assert.equal(a.ok, false);
  assert.ok(a.missing.includes('供货价') && a.missing.includes('后台扣点率'));
});

test('换算账行：跨境模板的字段全部按供货价账重写，只留 1688 报价的提醒；账没算成的行原样返回', () => {
  const row = {
    status: 'ok',
    priceUsd: 3.02,
    cogsCny: 10,
    weightKg: 0.5,
    marginPct: null,
    grossProfitUsd: null,
    netRevenueUsd: 2.7,
    referralFeeUsd: null,
    fulfillmentFeeUsd: 1.5,
    freightUsd: 0.9,
    freightPctOfPrice: 29.8,
    landedCostUsd: 0.9977,
    impliedAcosPct: 20,
    breakEvenAcosPct: 15,
    adCostPerOrderUsd: 0.6,
    adCostAssumed: true,
    adCostBasis: '按你给的假设',
    missing: ['referralPct', 'fulfillment'],
    caveats: [
      '1688 报价是"相似品挂牌/该 offer 自身报价"，不等于与目标 ASIN 同款，需拿样比对后才可当确定成本。',
      '头程单价与汇率来自 config 假设（海运普船，未核实，区间见 freight.rangeUsd），非平台实测。',
      '关税按税号 7323.93.00 分层相加 14.5%；归类以报关行为准。',
      '履约费按你给的假设 $1.5/单 算（平台没有核实过的履约费率）',
      '广告费按你给的假设算：每单 = 售价 × 20%',
    ],
  };
  const out = applyTemuSupplyAccount(row, {
    supplyPriceCny: 25,
    commissionPct: 8,
    shippingFeeUsd: 1,
    domesticFreightPerKgCny: 2,
  });
  assert.equal(out.accountModel, 'temu-supply');
  assert.equal(out.temu.ok, true);
  assert.equal(out.marginPct, out.temu.grossMarginPct);
  near(out.grossProfitUsd, out.temu.grossProfitCny / 7.2, 0.011);
  near(out.netRevenueUsd, out.temu.settlementCny / 7.2, 0.011);
  near(out.referralFeeUsd, out.temu.commissionCny / 7.2, 0.011);
  near(out.freightUsd, out.temu.domesticFreightCny / 7.2, 0.011);
  near(out.landedCostUsd, (10 + 1) / 7.2, 0.011, '到岸成本 = 拿货价 + 国内段运费');
  assert.equal(out.fulfillmentFeeUsd, null);
  assert.equal(out.freightPctOfPrice, null);
  assert.equal(out.impliedAcosPct, null);
  assert.equal(out.breakEvenAcosPct, null);
  assert.equal(out.adCostPerOrderUsd, null);
  assert.equal(out.adCostAssumed, false);
  assert.deepEqual(out.missing, []);
  assert.deepEqual(
    out.caveats.filter((x) => row.caveats.includes(x)),
    [row.caveats[0]],
    '原来跟 1688 报价有关的提醒留着，其余跨境模板的口径句不带出去',
  );
  assert.ok(!out.caveats.some((x) => /海运|关税按税号|履约费按|广告费按/.test(x)), out.caveats.join(' | '));
  assert.equal(out.offerTitle, row.offerTitle);
  // 缺数：毛利没有、到岸成本没有、缺什么报什么
  const miss = applyTemuSupplyAccount(row, {commissionPct: 8, domesticFreightPerKgCny: 2});
  assert.equal(miss.marginPct, null);
  assert.equal(miss.landedCostUsd, null);
  assert.deepEqual(miss.missing, ['供货价']);
  assert.ok(miss.caveats.some((x) => /平台运费没给/.test(x)));
  // 1688 报价都没拿到的行：不是"ok"，原样返回
  const bad = {status: 'undetermined', missing: ['1688 报价不是同款']};
  assert.equal(applyTemuSupplyAccount(bad, {supplyPriceCny: 25}), bad);
  assert.equal(applyTemuSupplyAccount(null, {supplyPriceCny: 25}), null);
});

test('报告口径句：全托管缺什么写什么、给齐了写"按你给的算"；半托管另说；美国站那句标明是行业报道口径', () => {
  const none = temuAccountNotes({});
  assert.ok(none.some((x) => /^Temu 全托管走供货价账/.test(x)));
  const miss = none.find((x) => /^供货价账没算成/.test(x));
  assert.match(miss, /缺：供货价（--temu-supply-price/);
  assert.match(miss, /别拿跨境模板的数判 Temu 的品值不值得做/);
  assert.ok(none.some((x) => /^这份账没扣：包材/.test(x)));
  assert.ok(none.some((x) => /行业报道口径.*美国站 2026 年新卖家只开半托管.*以后台为准/.test(x)));
  const got = temuAccountNotes({
    supplyPriceCny: 25,
    commissionPct: 8,
    domesticFreightPerKgCny: 2,
    shippingFeeUsd: null,
  });
  assert.ok(
    got.some((x) =>
      /四个数都按你给的算：供货价 ¥25\/件、后台扣点率 8%、国内段 ¥2\/kg；平台运费没给（--temu-shipping-fee），扣点按零售价全额算、偏高估/.test(
        x,
      ),
    ),
  );
  assert.ok(!got.some((x) => /供货价账没算成/.test(x)));
  const semi = temuAccountNotes({mode: 'semi', commissionPct: 10});
  assert.ok(semi.some((x) => /^Temu 半托管的账/.test(x)));
  assert.ok(semi.some((x) => /半托管类目佣金按你填的后台费率 10% 算/.test(x)));
  assert.ok(!semi.some((x) => /供货价账/.test(x)));
  const semiNone = temuAccountNotes({mode: 'semi'});
  assert.ok(semiNone.some((x) => /半托管的类目佣金没填（--temu-commission-pct.*毛利算不出/.test(x)));
  // 美国站以外不给美国站那句
  assert.ok(!temuAccountNotes({site: 'DE'}).some((x) => /美国站 2026 年新卖家/.test(x)));
});

test('模块里不许出现写死的扣点数字（平台没有公开的统一费率表，只能卖家给）', () => {
  const src = readFileSync(new URL('../economics/temu-supply-account.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\d+(\.\d+)?%/, '供货价账里出现了写死的百分数');
});

test('换成深挖档案认的成本行：收入是供货价折美元，行是拿货价 / 国内段运费 / 平台扣点；账没算成时行是空的', () => {
  const r = temuSupplyLines({
    supplyPriceCny: 25,
    commissionPct: 8,
    shippingFeeUsd: 1,
    domesticFreightPerKgCny: 2,
    purchasePriceCny: 10,
    weightKg: 0.5,
    retailPriceUsd: 3.02,
    cnyPerUsd: 7.2,
    purchaseSource: 'mcp',
    purchaseBasis: '1688 报价 ¥10/件',
  });
  assert.equal(r.account.ok, true);
  assert.equal(r.priceUsd, 3.47, '售价一栏 = 供货价 25 元 ÷ 7.2');
  assert.deepEqual(Object.keys(r.lines), ['goods', 'freight', 'referral'], '没有关税 / 履约 / 广告 / 退货这几行');
  assert.equal(r.lines.goods.usd, 1.39);
  assert.equal(r.lines.goods.source, 'mcp');
  assert.equal(r.lines.goods.basis, '1688 报价 ¥10/件');
  assert.equal(r.lines.freight.usd, 0.14);
  assert.ok(
    r.lines.freight.basis.includes('国内段到集运仓 ¥2/kg × 0.5kg（你给的数，不是平台费率）'),
    r.lines.freight.basis,
  );
  assert.equal(r.lines.referral.usd, 0.16);
  near(r.lines.referral.pct, ((2.02 * 0.08 * 7.2) / 25) * 100, 0.06, '扣点折成占供货价的比例');
  assert.ok(
    r.lines.referral.basis.includes('平台扣点 ¥1.16 = (零售价 $3.02 − 运费 $1) × 你填的后台扣点率 8%'),
    r.lines.referral.basis,
  );
  assert.match(r.note, /表里的"售价"是你报的供货价/);
  // 账没算成：行是空的，缺什么在 account.missing 里
  const miss = temuSupplyLines({
    supplyPriceCny: 25,
    commissionPct: 8,
    domesticFreightPerKgCny: 2,
    weightKg: 0.5,
    retailPriceUsd: 3.02,
  });
  assert.equal(miss.lines, null);
  assert.equal(miss.priceUsd, null);
  assert.deepEqual(miss.account.missing, ['拿货价']);
});
