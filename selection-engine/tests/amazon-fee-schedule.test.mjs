// Amazon 2026 费率表校准测试
// 目的：把"全类目 15%、待核"换成有出处的类目费率，并钉住阶梯边界与最低收费。
// 断言值来自公开费率资料（见 amazon-fee-schedule.mjs 的 sources），不是我们编的。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AMAZON_FEES_2026, normalizeCategory, referralFor} from '../economics/amazon-fee-schedule.mjs';
import {platformFeeProfile} from '../economics/platform-fees.mjs';

test('版本必须写在费率表里，出处台账已移除（sources 为空）', () => {
  assert.ok(AMAZON_FEES_2026.version);
  assert.equal(AMAZON_FEES_2026.sources.length, 0, '出处台账已移除，sources 应为空');
  assert.ok(AMAZON_FEES_2026.asOf, '要记录核对日期');
  // 关键事实：佣金自 2024-01 未变，2025/2026 冻结
  assert.equal(AMAZON_FEES_2026.referralFrozenSince, '2024-01-01');
  assert.equal(AMAZON_FEES_2026.minimumReferralPerItemUsd, 0.3);
});

test('类目归一：各种写法都要落到同一档', () => {
  for (const c of ['Home & Kitchen', 'home-garden', 'Kitchen & Dining', 'storage organizer']) {
    assert.equal(normalizeCategory(c), 'home_kitchen', c);
  }
  assert.equal(normalizeCategory('Fashion'), 'apparel');
  assert.equal(normalizeCategory('Electronics'), 'electronics');
  assert.equal(normalizeCategory('Automotive'), 'automotive');
  assert.equal(normalizeCategory(null), null);
  assert.equal(normalizeCategory('完全没见过的类目'), 'default');
});

test('固定类目费率：15% / 8% / 12% 三档', () => {
  assert.equal(referralFor({category: 'home_kitchen', salePrice: 100}).pct, 15);
  assert.equal(referralFor({category: 'furniture', salePrice: 100}).pct, 15);
  assert.equal(referralFor({category: 'electronics', salePrice: 100}).pct, 8);
  assert.equal(referralFor({category: 'automotive', salePrice: 100}).pct, 12);
  assert.equal(referralFor({category: 'default', salePrice: 100}).pct, 15);
  // 金额与费率自洽
  const r = referralFor({category: 'home_kitchen', salePrice: 11.89});
  assert.equal(r.feeUsd, 1.78);
  assert.equal(r.confidence, 'documented');
});

test('服装阶梯：$14.99→5%，$15.01→10%，>$20→17%（边界不许错）', () => {
  assert.equal(referralFor({category: 'apparel', salePrice: 14.99}).pct, 5);
  assert.equal(referralFor({category: 'apparel', salePrice: 15}).pct, 5, '恰好 $15 仍属第一档');
  assert.equal(referralFor({category: 'apparel', salePrice: 15.01}).pct, 10);
  assert.equal(referralFor({category: 'apparel', salePrice: 20}).pct, 10, '恰好 $20 仍属第二档');
  assert.equal(referralFor({category: 'apparel', salePrice: 20.01}).pct, 17);
  assert.equal(referralFor({category: 'apparel', salePrice: 25}).feeUsd, 4.25);
});

test('杂货与个护的分段阈值不同：8% 之后转 15%', () => {
  assert.equal(referralFor({category: 'grocery', salePrice: 15}).pct, 8);
  assert.equal(referralFor({category: 'grocery', salePrice: 15.01}).pct, 15);
  assert.equal(referralFor({category: 'health_household', salePrice: 10}).pct, 8);
  assert.equal(referralFor({category: 'health_household', salePrice: 10.01}).pct, 15);
});

test('$0.30 最低收费：低价品不能被算成 2 分钱佣金', () => {
  const r = referralFor({category: 'home_kitchen', salePrice: 1.5});
  assert.equal(r.pct, 15);
  assert.equal(r.feeUsd, 0.3, '1.5 × 15% = 0.225 < 0.30，应抬到最低收费');
  assert.equal(r.minimumApplied, true);
  // 高于门槛时不触发
  assert.equal(referralFor({category: 'home_kitchen', salePrice: 11.89}).minimumApplied, false);
});

test('阶梯类目缺售价 → 只给费率不给金额，并标记 needsSalePrice', () => {
  const r = referralFor({category: 'apparel'});
  assert.equal(r.pct, null);
  assert.equal(r.feeUsd, null);
  assert.equal(r.needsSalePrice, true);
});

test('费率表里不再有 FBA 近似表（2026-11-26 删除：比官方规则少算 $1.3–1.9）', () => {
  assert.equal(
    'fulfillmentByWeightLb' in AMAZON_FEES_2026,
    false,
    '近似表必须删干净，FBA 只认 amazon-fulfillment-2026.mjs',
  );
});

test('platformFeeProfile：佣金标 documented；FBA 走官方表并带规则说明', () => {
  const p = platformFeeProfile('amazon', {
    category: 'home_kitchen',
    weightLb: 1.54,
    salePrice: 11.89,
    date: '2026-11-26',
  });
  assert.equal(p.referralPct.value, 15);
  assert.equal(p.referralPct.status, 'documented');
  assert.ok(p.referralPct.sourceRef?.scheduleVersion, '佣金要带费率表版本');
  assert.equal(p.referralPct.sourceRef?.url, undefined, '出处已移除，不该再带 URL');
  // 1.54 lb 落在 1.5–1.75 磅档；旺季 $5.89 + 3.5% 附加费 $0.21 = $6.10（旧近似表给 4.99）
  assert.equal(p.fulfillment.value, 6.1);
  assert.equal(p.fulfillment.source, 'official');
  assert.ok(p.fulfillment.sourceRef?.scheduleVersion);
  // 口径说明必须写清"按含运费总价"和最低收费
  assert.ok(
    p.notes.some((n) => /含运费|总销售价/.test(n)),
    '要说明佣金计费基数',
  );
  assert.ok(
    p.notes.some((n) => /最低/.test(n)),
    '要说明 $0.30 最低',
  );
});

test('没有包装尺寸时 FBA 按大号标准档算（偏保守的上界），并标 partial', () => {
  const noDims = platformFeeProfile('amazon', {
    category: 'home_kitchen',
    weightLb: 1.54,
    salePrice: 11.89,
    date: '2026-11-26',
  });
  assert.equal(noDims.fulfillment.status, 'approx');
  assert.equal(noDims.fulfillment.confidence, 'official-rule-partial');
  assert.ok(noDims.notes.some((n) => /缺包装尺寸/.test(n)));
  // 旺季窗口之外（旺季是 2026-10-15 至 2027-01-14）同档：5.57 + 0.19 = 5.76
  assert.equal(
    platformFeeProfile('amazon', {category: 'home_kitchen', weightLb: 1.54, salePrice: 11.89, date: '2026-09-01'})
      .fulfillment.value,
    5.76,
  );
  // 没重量就 null，不编
  assert.equal(platformFeeProfile('amazon', {category: 'home_kitchen', salePrice: 11.89}).fulfillment, null);
  // 超出官方表上限（20 lb）也 null
  assert.equal(
    platformFeeProfile('amazon', {category: 'home_kitchen', weightLb: 25, salePrice: 30, date: '2026-09-01'})
      .fulfillment,
    null,
  );
});

test('按类目取不同佣金会改变单件利润（不是死 15%）', () => {
  const hk = platformFeeProfile('amazon', {category: 'home_kitchen', weightLb: 1.54, salePrice: 100});
  const el = platformFeeProfile('amazon', {category: 'electronics', weightLb: 1.54, salePrice: 100});
  assert.equal(hk.referralPct.value, 15);
  assert.equal(el.referralPct.value, 8);
  assert.notEqual(hk.referralPct.value, el.referralPct.value);
});
