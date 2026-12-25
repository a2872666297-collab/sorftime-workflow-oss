// platform-fee-schedules.test.mjs — 已核实平台费率：数字对表、缺站点/缺模式不硬套。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  shopeeFees,
  temuFees,
  tiktokFulfillment,
  tiktokReferral,
  walmartFulfillment,
  walmartReferral,
} from '../economics/platform-fee-schedules.mjs';

const near = (actual, expected, tol = 0.01, label = '') =>
  assert.ok(
    typeof actual === 'number' && Math.abs(actual - expected) <= tol,
    `${label} 期望 ${expected}±${tol}，实际 ${actual}`,
  );

test('Walmart 佣金：Home 15%，服装 5/10/15 三档', () => {
  assert.equal(walmartReferral({category: 'Home & Kitchen', salePrice: 25}).pct, 15);
  near(walmartReferral({category: 'Home & Kitchen', salePrice: 25}).amountUsd, 3.75);
  assert.equal(walmartReferral({category: 'Apparel & Accessories', salePrice: 12}).pct, 5);
  assert.equal(walmartReferral({category: 'Apparel & Accessories', salePrice: 18}).pct, 10);
  assert.equal(walmartReferral({category: 'Apparel & Accessories', salePrice: 25}).pct, 15);
});

test('Walmart 电子配件是分段边际：$150 = 100×15% + 50×8%', () => {
  const r = walmartReferral({category: 'Electronics Accessories', salePrice: 150});
  near(r.amountUsd, 19);
  near(r.pct, 12.67, 0.01);
  assert.match(r.basis, /100 × 15%/);
});

test('WFS：1/2/3 磅档与 4 磅以上加价（都先 +0.25 lb 再向上取整）', () => {
  assert.equal(walmartFulfillment({weightLb: 0.8}).feeUsd, 3.45, '1 磅以下只用实重');
  assert.equal(walmartFulfillment({weightLb: 1}).feeUsd, 4.95, '1.25 → 2 磅');
  assert.equal(walmartFulfillment({weightLb: 2}).feeUsd, 5.45, '2.25 → 3 磅');
  assert.equal(walmartFulfillment({weightLb: 3}).feeUsd, 5.75, '3.25 → 4 磅');
  near(walmartFulfillment({weightKg: 1.8}).feeUsd, 6.15, 0.01, '3.968 +0.25 → 5 磅：5.75+0.40');
  near(walmartFulfillment({weightLb: 10}).feeUsd, 5.75 + 0.4 * 7, 0.01, '10.25 → 11 磅');
});

test('WFS 体积重 ÷139：20×10×10 英寸、5 磅 → 按 15 磅计费', () => {
  const r = walmartFulfillment({weightLb: 5, dimsIn: [20, 10, 10]});
  assert.equal(r.shippingLb, 15);
  near(r.feeUsd, 5.75 + 0.4 * 11);
});

test('WFS 附加费：服装 +0.5、低价 +1', () => {
  const r = walmartFulfillment({weightLb: 1, apparel: true, priceUsd: 8});
  near(r.feeUsd, 4.95 + 0.5 + 1);
  assert.equal(r.surcharges.length, 2);
});

test('TikTok：多数 6%、部分珠宝 5%、Pre-owned 超 $10K 部分 3%', () => {
  assert.equal(tiktokReferral({category: 'Home Supplies', salePrice: 20}).pct, 6);
  assert.equal(tiktokReferral({category: 'Jewelry / Gold', salePrice: 20}).pct, 5);
  const pre = tiktokReferral({category: 'Pre-Owned', salePrice: 15000});
  near(pre.amountUsd, 650, 0.01, '10000×5% + 5000×3%');
  assert.match(pre.basis, /5%.*3%/);
});

test('Shopee SG：非 PXP 14.17%、PXP 10.90%、交易费 3.27%、家具封顶 $60', () => {
  const r = shopeeFees({site: 'SG', category: 'Home & Living', salePrice: 20});
  assert.equal(r.commissionPct, 14.17);
  near(r.commissionUsd, 2.83);
  near(r.transactionUsd, 0.65);
  assert.equal(shopeeFees({site: 'SG', salePrice: 20, promoXtra: true}).commissionPct, 10.9);
  const capped = shopeeFees({site: 'SG', category: 'Furniture', salePrice: 500});
  assert.equal(capped.commissionUsd, 60);
});

test('Shopee 中国跨境卖家：MY 18.36%、交易费 3.78%、基础设施费 RM0.54 分开列', () => {
  const r = shopeeFees({site: 'MY', salePrice: 100});
  assert.equal(r.known, true);
  assert.equal(r.verified, 'mirror');
  assert.equal(r.commissionPct, 18.36);
  near(r.commissionUsd, 18.36);
  assert.equal(r.transactionPct, 3.78);
  assert.deepEqual(r.infrastructureFee, {amount: 0.54, currency: 'MYR', per: 'order'});
});

test('Shopee TH 区分 Non-Mall / Mall；VN 18% 含 VAT；PH 12%', () => {
  assert.equal(shopeeFees({site: 'TH', salePrice: 100}).commissionPct, 22.47);
  assert.equal(shopeeFees({site: 'TH', salePrice: 100, mall: true}).commissionPct, 24.61);
  const vn = shopeeFees({site: 'VN', salePrice: 100});
  assert.equal(vn.commissionPct, 18);
  assert.equal(vn.vatIncluded, true);
  assert.equal(vn.transactionPct, 6);
  assert.equal(shopeeFees({site: 'PH', salePrice: 100}).commissionPct, 12);
  assert.equal(shopeeFees({site: 'BR', salePrice: 100}).commissionPct, 16);
});

test('Shopee TW：12-11 前 14%，12-11 起切 15.8%', () => {
  assert.equal(shopeeFees({site: 'TW', salePrice: 100, date: '2026-11-26'}).commissionPct, 14);
  const after = shopeeFees({site: 'TW', salePrice: 100, date: '2026-12-11'});
  assert.equal(after.commissionPct, 15.8);
  assert.equal(after.vatIncluded, true);
  assert.match(after.basis, /15\.8%/);
});

test('Shopee ID：中国跨境卖家费率没核到 → unknown，不拿本土卖家费率替代', () => {
  const r = shopeeFees({site: 'ID', salePrice: 100});
  assert.equal(r.known, false);
  assert.ok(r.missing.includes('site-fee'));
  assert.match(r.note, /本土/);
});

test('TikTok US FBT：官方费率卡按重量×件数，$4.28 起', () => {
  assert.equal(tiktokFulfillment({weightOz: 3}).feeUsd, 4.28);
  assert.equal(tiktokFulfillment({weightOz: 6}).feeUsd, 4.52);
  assert.equal(tiktokFulfillment({weightOz: 3, units: 2}).feeUsd, 2.52);
  assert.equal(tiktokFulfillment({weightOz: 3, units: 3}).feeUsd, 1.91);
  near(tiktokFulfillment({weightKg: 1.8}).feeUsd, 6.92, 0.01, '3.97 磅落在 3–4 磅档');
  assert.equal(tiktokFulfillment({}).ok, false);
});

test('Temu：全托管是供货价结算模式、佣金不写 0 也不写死比例；半托管 manual_required', () => {
  const full = temuFees({mode: 'full'});
  assert.equal(full.known, false);
  assert.equal(full.commissionPct, null);
  assert.equal(full.pricingModel, 'supplier_price_settlement');
  assert.match(full.note, /不能用 0%/);
  // 2026-12-08 复核：全托管在抽佣（行业报道 5%–11%，没有官方公开费率表）——说法不许再写"不向卖家扣佣金"，比例也不写死
  assert.match(full.note, /抽佣/);
  assert.match(full.note, /没有官方公开的统一费率表/);
  assert.match(full.note, /手填/);
  assert.doesNotMatch(full.note, /不向卖家扣/);
  const semi = temuFees({mode: 'semi'});
  assert.equal(semi.known, false);
  assert.equal(semi.verification, 'manual_required');
});

test('缺售价时不编金额，只给费率并标 missing', () => {
  const r = walmartReferral({category: 'Home', salePrice: null});
  assert.equal(r.known, false);
  assert.equal(r.pct, 15);
  assert.equal(r.amountUsd, null);
  assert.ok(r.missing.includes('salePrice'));
});
