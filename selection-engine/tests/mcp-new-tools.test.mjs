// mcp-new-tools.test.mjs — 2026-12-15 接入的 10 个 MCP 工具的解析回归。
// 期望值来自当天真实调用抓到的夹具（out/audit/mcp-update-20261215 → 各平台 fixtures/）。
// 三个"分析技能"只回指令文本（不是分析结果），这里锁住映射口径和占位符替换。
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadFixture} from '../platforms/core/capture.mjs';
import {fromCategoryReport as fromWalmartReport} from '../platforms/walmart/market.mjs';
import {fromCategoryReport as fromShopeeReport} from '../platforms/shopee/market.mjs';
import {fromCategoryReport as fromTemuReport} from '../platforms/temu/market.mjs';
import {fromCategoryReport as fromTiktokReport} from '../platforms/tiktok/market.mjs';
import {fromLowPriceProducts} from '../platforms/amazon/catalog.mjs';
import {fromVariationSalesTrend} from '../platforms/amazon/product.mjs';
import {fromVocBasedata, instructionFromResponse} from '../platforms/amazon/analysis.mjs';
import {creditMeasuredForTool} from '../platforms/core/budget.mjs';

test('walmart_category_report：Top100 直报统计落进 marketRecord，份额/自营/WFS 费不丢', () => {
  const rec = fromWalmartReport(loadFixture('walmart.category_report.school-supplies'), {
    nodeId: '1229749_1086045_3421561',
  });
  assert.equal(rec.platform, 'walmart');
  assert.equal(rec.id, '1229749_1086045_3421561');
  assert.equal(rec.name, 'Shop All School Supplies in School Supplies');
  assert.equal(rec.demand.monthlySalesVolume, 1249767);
  assert.equal(rec.demand.avgPrice, 5.56);
  assert.equal(rec.demand.productCount, 100);
  assert.equal(rec.competition.top3ProductShare, 20.41);
  assert.equal(rec.competition.top3BrandShare, 78.95);
  assert.equal(rec.competition.top3SellerShare, 100);
  assert.equal(rec.competition.top10ProductShare, 41.08);
  assert.equal(rec.competition.brandCount, 21);
  assert.equal(rec.competition.sellerCount, 2);
  assert.equal(rec.competition.avgStar, 4.7);
  assert.equal(rec.economics.priceMin, 0.5);
  assert.equal(rec.economics.priceMax, 51.57);
  assert.equal(rec.platformExtras.platformOwnedSalesVolumeShare, 99);
  assert.equal(rec.platformExtras.averageWfsFee, 0);
  assert.equal(rec.platformExtras.reportWindow, 100);
  assert.equal(rec.platformExtras.topShares.length, 4);
  assert.ok(rec.notes.includes('Top100'));
});

test('shopee / temu / tiktok category_report：窗口口径各自写清，缺的字段保持 null', () => {
  const shopee = fromShopeeReport(loadFixture('shopee.category_report.bottles-tumblers'), {
    nodeId: '11011338',
    site: 'SG',
  });
  assert.equal(shopee.currency, 'SGD');
  assert.equal(shopee.demand.monthlySalesVolume, 36019);
  assert.equal(shopee.demand.avgListingDays, 724);
  assert.equal(shopee.competition.top3ProductShare, 16.59);
  assert.equal(shopee.competition.top10SellerShare, 43.49);
  assert.equal(shopee.competition.top3BrandShare, null);
  assert.equal(shopee.platformExtras.reportWindow, 500);

  const temu = fromTemuReport(loadFixture('temu.category_report.kitchen-storage'), {nodeId: '1723', site: 'US'});
  assert.equal(temu.currency, 'USD');
  assert.equal(temu.demand.monthlySalesVolume, 785820);
  assert.equal(temu.demand.avgListingDays, 478);
  assert.equal(temu.competition.top3ProductShare, 10.92);
  assert.equal(temu.platformExtras.reportWindow, 320);

  const tiktok = fromTiktokReport(loadFixture('tiktok.category_report.beauty-personal-care'), {
    nodeId: '601450',
    site: 'US',
  });
  assert.equal(tiktok.currency, 'USD');
  assert.equal(tiktok.demand.monthlySalesVolume, 5934226);
  assert.equal(tiktok.demand.avgListingDays, 535);
  assert.equal(tiktok.competition.top3ProductShare, 3.02);
  assert.equal(tiktok.platformExtras.reportWindow, 300);
});

test('category_low_price_products：20 条低价商城商品，月销/评分/上架天数按字段映射', () => {
  const raw = loadFixture('amazon.category_low_price_products.us');
  const res = fromLowPriceProducts(raw, {site: 'US', nodeId: '3744031'});
  assert.equal(res.count, 20);
  assert.equal(res.products.length, 20);
  const p = res.products[0];
  assert.equal(p.id, 'B0CKVGC6B2');
  assert.equal(p.price, 17.99);
  assert.equal(p.salesMonthly, 43281);
  assert.equal(p.reviewCount, 1585);
  assert.equal(p.star, 4.5);
  assert.equal(p.onlineDays, 1092);
  assert.equal(p.provenance.tool, 'category_low_price_products');
});

test('variation_sales_trend：24 个月点、按月排序；0 是销量 0 要保留，-1/非法月不进序列', () => {
  const res = fromVariationSalesTrend(loadFixture('amazon.variation_sales_trend.B0BC8VSWC7'), {
    asin: 'B0BC8VSWC7',
    site: 'US',
  });
  assert.equal(res.points.length, 24);
  assert.deepEqual(res.points[0], {period: '2024-12', sales: 10000});
  assert.deepEqual(res.points.at(-1), {period: '2026-11', sales: 8000});
  assert.deepEqual(res.latest, {period: '2026-11', sales: 8000});
  const dirty = fromVariationSalesTrend(
    {
      data: [
        {month: '2026-01', sales_volume: -1},
        {month: '2026-02', sales_volume: 12},
        {month: '2026-03', sales_volume: 0},
        {month: 'bad', sales_volume: 99},
      ],
    },
    {site: 'US'},
  );
  assert.deepEqual(dirty.points, [
    {period: '2026-02', sales: 12},
    {period: '2026-03', sales: 0},
  ]);
});

test('分析指令类工具：只回指令文本；跨站指令把输入填进占位符', () => {
  const voc = instructionFromResponse(loadFixture('amazon.category_voc.us'), {tool: 'category_voc'});
  assert.ok(voc.chars > 5000);
  assert.match(voc.text, /VOC/);
  assert.equal(voc.text.includes('{{product_name}}'), false);

  const fin = instructionFromResponse(loadFixture('amazon.product_financial_analysis.quilted-laundry-basket'), {
    tool: 'product_financial_analysis',
  });
  assert.ok(fin.chars > 5000);
  assert.match(fin.text, /产品财务测算/);

  const global = instructionFromResponse(loadFixture('amazon.global_consumer_preference_analysis.storage-organizer'), {
    tool: 'global_consumer_preference_analysis',
    substitutions: {
      product_name: 'storage organizer',
      product_definition: 'home storage and organization products for everyday use',
    },
  });
  assert.ok(global.chars > 50000);
  assert.equal(global.text.includes('{{product_name}}'), false);
  assert.equal(global.text.includes('{{product_definition}}'), false);
  assert.ok(global.text.includes('storage organizer'));
  assert.ok(global.templateText.includes('{{product_name}}'), '原始模板另存，别把替换后的当成原样');
});

test('category_voc_basedata：200 行底数，字段映射正确', () => {
  const raw = loadFixture('amazon.category_voc_basedata.3744031');
  const res = fromVocBasedata(raw, {nodeId: '3744031', site: 'US'});
  assert.equal(res.count, 200);
  assert.equal(res.products.length, 200);
  assert.equal(res.products[0].asin, 'B0C3QZ7SNF');
  assert.equal(res.products[0].price, 12.59);
  assert.equal(res.products[0].monthlySalesVolume, raw.data[0].monthly_sales_volume);
  assert.ok(Array.isArray(res.products[0].customerSayDetails));
});

test('新增工具的实测单价登记进额度守卫（2026-12-15 余额差）', () => {
  assert.equal(creditMeasuredForTool('category_voc_basedata'), 200);
  assert.equal(creditMeasuredForTool('category_voc'), 1);
  assert.equal(creditMeasuredForTool('category_low_price_products'), 5);
  assert.equal(creditMeasuredForTool('variation_sales_trend'), 10);
  assert.equal(creditMeasuredForTool('shopee_category_report'), 10);
});
