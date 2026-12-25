// dive-claim-evidence-deepdive.test.mjs — 标题/属性/评论证据冲突与 runDeepDive 端到端（从 dive-claim-evidence.test.mjs 拆出，离线，不花积分）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {
  analyzeListingClaims,
  fromProductReviews,
  mcpCalls,
  renderDossierMarkdown,
  runDeepDive,
  startRun,
  tmp,
} from './_dive-claim-evidence-helpers.mjs';

test('analyzeListingClaims：标题4件 vs 属性2 Count、标题Leather vs 属性Faux Leather、评论实证一起亮出来', () => {
  const reviews = fromProductReviews(
    {
      data: [
        {
          review_date: '20261201',
          star_rating: 5,
          title: 'Great pack',
          content: 'I got the set of 4 and they fit the headrest.',
          variant_attribute: 'Color=Black-4 PCS',
        },
        {
          review_date: '20261202',
          star_rating: 4,
          title: 'Pretty good',
          content: 'Came as a set of 2 for my other car.',
          variant_attribute: 'Color=White-2 PCS',
        },
      ],
    },
    {asin: 'B0TEST0001', reviewType: 'Both'},
  );
  const r = analyzeListingClaims({
    title: 'Test Leather Car Hooks, 4 Pack',
    attributes: [
      {name: 'Number of Items', value: '2'},
      {name: 'Unit Count', value: '2 Count'},
      {name: 'Material', value: 'Faux Leather'},
      {name: 'Material Type', value: 'Faux Leather'},
    ],
    manualItems: 4,
    reviews,
  });
  assert.equal(r.packCount.conflict, true);
  assert.equal(r.packCount.reviewClues.find((x) => x.value === 4).reviews, 1);
  assert.equal(r.packCount.reviewClues.find((x) => x.value === 2).reviews, 1);
  assert.equal(r.material.conflict, true);
  assert.match(r.warnings.join(' '), /件数冲突/);
  assert.match(r.warnings.join(' '), /FBA/);
  assert.match(r.warnings.join(' '), /Faux Leather/);
  assert.match(r.lines.join('\n'), /买家评论的件数线索/);
});

test('analyzeListingClaims：Unit Count=6 Feet 是长度，不许读成 6 件制造假冲突', () => {
  const r = analyzeListingClaims({
    title: '4mm Braided Leather Cord for Jewelry Making, 6 ft',
    attributes: [
      {name: 'Material', value: 'Leather'},
      {name: 'Material Type', value: 'Leather'},
      {name: 'Unit Count', value: '6 Feet'},
      {name: 'Number of Items', value: '1'},
    ],
    manualItems: null,
    reviews: null,
  });
  assert.equal(r, null, '长度单位不是件数；Number of Items=1 单独成立，没有冲突');
});

function fakeAdapter() {
  return {
    platform: 'amazon',
    site: 'US',
    currency: 'USD',
    cacheRoot: mkdtempSync(join(tmp, 'cache-')),
    day: '2026-12-16',
    pageSize: 20,
    caps: {supplyQuote: false, patent: false, signals: false, keywords: false},
    async getProduct() {
      return {
        platform: 'amazon',
        id: 'B0TEST0001',
        title: 'Test Leather Car Hooks, 4 Pack',
        brand: 'TestBrand',
        price: 23.96,
        currency: 'USD',
        onlineDate: '2026-07-10',
        buyboxSeller: 'TestSeller',
        variationCount: 2,
        salesMonthly: 328,
      };
    },
    async getDetail() {
      return {id: 'B0TEST0001', dimsCm: [33.5, 30, 5], weightKg: 1.016, fulfillmentFee: 6.51, sellerName: 'TestSeller'};
    },
    async getListingContent() {
      return {
        photoCount: 1,
        aPlusCount: 0,
        attributes: [
          {name: 'Number of Items', value: '2'},
          {name: 'Unit Count', value: '2 Count'},
          {name: 'Material', value: 'Faux Leather'},
          {name: 'Material Type', value: 'Faux Leather'},
        ],
      };
    },
    async getTrend() {
      return [
        {period: '2026-09', sales: 320},
        {period: '2026-10', sales: 300},
        {period: '2026-11', sales: 342},
      ];
    },
    async signals() {
      return null;
    },
  };
}

test('runDeepDive 端到端：多子体月销防呆，不写月赚盘子；评论和属性证据进档案与 Markdown', async () => {
  startRun({label: 'dive-claim-evidence-test', maxCalls: 20});
  const adapter = fakeAdapter();
  const r = await runDeepDive({
    platform: 'amazon',
    id: 'B0TEST0001',
    adapter,
    keyword: null,
    asOf: '2026-12-16',
    options: {noSupply: true, noSocial: true, useLocal: false, reviews: true},
  });
  assert.equal(r.dossier.salesAttribution?.blocked, true);
  assert.equal(r.dossier.totals?.monthlyProfit ?? null, null, '父体聚合量不能乘出月利润');
  assert.equal(r.dossier.demand?.recommendedMonthlySales, 320.7, '原始 ASIN 级序列仍留给人看');
  assert.equal(r.dossier.gate, 'review', '归因/件数/材质未核清时 gate 必须是待核，不能显示通过');
  const guardChecks = r.dossier.checks.filter(
    (c) => String(c.id).startsWith('sku-') || String(c.id).startsWith('claim-'),
  );
  assert.ok(guardChecks.some((c) => c.id === 'sku-sales-attribution' && c.status === 'unknown'));
  assert.ok(guardChecks.some((c) => c.id === 'claim-pack-count' && c.status === 'unknown'));
  assert.ok(guardChecks.some((c) => c.id === 'claim-material' && c.status === 'unknown'));
  assert.ok(r.dossier.caveats.some((s) => /父体\/变体销量防呆/.test(s)));
  assert.ok(r.dossier.caveats.some((s) => /件数冲突/.test(s)));
  assert.ok(r.dossier.caveats.some((s) => /Faux Leather/.test(s)));
  assert.equal(r.buyerReviews?.count, 3, '默认 --reviews 走 product_reviews Both 的原文');
  const md = renderDossierMarkdown(r.dossier);
  assert.match(md, /父体\/变体销量防呆/);
  assert.match(md, /买家评论的件数线索/);
  assert.match(md, /Faux Leather/);
  assert.doesNotMatch(md, /月赚盘子/);

  const count = (tool) => mcpCalls.filter((x) => x.tool === tool).length;
  assert.equal(count('product_variations'), 1);
  assert.equal(count('product_reviews'), 1);
  // 同一天同一个 adapter.cacheRoot 再跑：变体/评论两天级缓存的取数不再发第二次请求，结果一致。
  startRun({label: 'dive-claim-evidence-test-cache', maxCalls: 20});
  const again = await runDeepDive({
    platform: 'amazon',
    id: 'B0TEST0001',
    adapter,
    keyword: null,
    asOf: '2026-12-16',
    options: {noSupply: true, noSocial: true, useLocal: false, reviews: true},
  });
  assert.equal(count('product_variations'), 1, '第二次应读当天的变体缓存，不再发 product_variations');
  assert.equal(count('product_reviews'), 1, '第二次应读当天的评论缓存，不再发 product_reviews');
  assert.equal(again.dossier.listingClaimEvidence.packCount.conflict, true);
  assert.equal(again.dossier.salesAttribution.blocked, true);
});

test('runDeepDive：多子体时查本子体 ASIN 的 variation_sales_trend，用它当月销、不再按父体销量 blocked', async () => {
  startRun({label: 'dive-claim-evidence-child-trend', maxCalls: 20});
  const adapter = fakeAdapter();
  let askedAsin = null;
  let trendCalls = 0;
  adapter.getVariationSalesTrend = async (asin) => {
    askedAsin = asin;
    trendCalls += 1;
    return {
      asin,
      points: [
        {period: '2026-09', sales: 0},
        {period: '2026-10', sales: 100},
        {period: '2026-11', sales: 200},
      ],
      latest: {period: '2026-11', sales: 200},
    };
  };
  const r = await runDeepDive({
    platform: 'amazon',
    id: 'B0TEST0001',
    adapter,
    keyword: null,
    asOf: '2026-12-16',
    options: {noSupply: true, noSocial: true, useLocal: false, reviews: true},
  });
  assert.equal(askedAsin, 'B0TEST0001', '必须传本子体 ASIN，不是父体或别的子体');
  assert.equal(trendCalls, 1);
  assert.equal(r.dossier.salesAttribution.blocked, false);
  assert.equal(r.dossier.salesAttribution.attribution, 'variation_sales_trend');
  assert.equal(r.dossier.demand.recommendedMonthlySales, 100, '取子体月销序列的 0/100/200 三个月均值');
  assert.equal(r.dossier.demand.latestFullMonth.sales, 200);
  assert.deepEqual(
    r.dossier.demand.styleTrend.months.map((x) => x.sales),
    [0, 100, 200],
    '自身走势只能用已采纳的子体序列',
  );
  assert.deepEqual(r.dossier.rivalMonthly.self, [100, 200], '同月对比的“它自己”也要用同一份子体序列');
  assert.equal(
    r.dossier.checks.some((c) => c.id === 'sku-sales-attribution' && c.status === 'unknown'),
    false,
  );
  assert.doesNotMatch(renderDossierMarkdown(r.dossier), /父体\/变体销量防呆/);
});

test('runDeepDive：getTrend 为空时 variation_sales_trend 只调用一次（兜底与月销共用 in-flight）', async () => {
  startRun({label: 'dive-claim-evidence-child-trend-once', maxCalls: 20});
  const adapter = fakeAdapter();
  let trendCalls = 0;
  adapter.getTrend = async () => [];
  adapter.getVariationSalesTrend = async (asin) => {
    trendCalls += 1;
    return {asin, points: [{period: '2026-11', sales: 70}]};
  };
  const r = await runDeepDive({
    platform: 'amazon',
    id: 'B0TEST0001',
    adapter,
    keyword: null,
    asOf: '2026-12-16',
    options: {noSupply: true, noSocial: true, useLocal: false, reviews: true},
  });
  assert.equal(trendCalls, 1, '同一轮同一个 ASIN 不能并发调两次 variation_sales_trend');
  assert.equal(r.dossier.demand.recommendedMonthlySales, 70);
});

test('runDeepDive：传入主流程已查好的本子体趋势就不再调 variation_sales_trend（省一次 10 积分）；ASIN 对不上照旧回查接口', async () => {
  startRun({label: 'dive-claim-evidence-child-prefetch', maxCalls: 20});
  const adapter = fakeAdapter();
  let trendCalls = 0;
  adapter.getVariationSalesTrend = async (asin) => {
    trendCalls += 1;
    return {asin, points: [{period: '2026-11', sales: 999}]};
  };
  const prefetched = {
    asin: 'B0TEST0001',
    points: [
      {period: '2026-10', sales: 120},
      {period: '2026-11', sales: 180},
    ],
  };
  const r = await runDeepDive({
    platform: 'amazon',
    id: 'B0TEST0001',
    adapter,
    keyword: null,
    asOf: '2026-12-16',
    options: {noSupply: true, noSocial: true, useLocal: false, reviews: true, childSalesTrend: prefetched},
  });
  assert.equal(trendCalls, 0, '预取趋势 ASIN 对得上就直接复用，不再调接口');
  assert.equal(r.dossier.demand.recommendedMonthlySales, 150);
  assert.equal(r.dossier.salesAttribution.attribution, 'variation_sales_trend');

  const wrongChild = await runDeepDive({
    platform: 'amazon',
    id: 'B0TEST0001',
    adapter,
    keyword: null,
    asOf: '2026-12-16',
    options: {
      noSupply: true,
      noSocial: true,
      useLocal: false,
      reviews: true,
      childSalesTrend: {asin: 'B0OTHER001', points: [{period: '2026-11', sales: 500}]},
    },
  });
  assert.equal(trendCalls, 1, '预取趋势 ASIN 对不上就回查接口，不能拿别家序列');
  assert.equal(wrongChild.dossier.demand.recommendedMonthlySales, 999);
});

test('runDeepDive：子体趋势全为 0 时按已知零需求处理，不写成缺数据', async () => {
  startRun({label: 'dive-claim-evidence-child-zero', maxCalls: 20});
  const adapter = fakeAdapter();
  adapter.getVariationSalesTrend = async (asin) => ({
    asin,
    points: [
      {period: '2026-09', sales: 0},
      {period: '2026-10', sales: 0},
      {period: '2026-11', sales: 0},
    ],
  });
  const r = await runDeepDive({
    platform: 'amazon',
    id: 'B0TEST0001',
    adapter,
    keyword: null,
    asOf: '2026-12-16',
    options: {noSupply: true, noSocial: true, useLocal: false, reviews: true},
  });
  assert.equal(r.dossier.salesAttribution.blocked, false);
  assert.equal(r.dossier.demand.recommendedMonthlySales, 0);
  assert.equal(r.dossier.restock.dailySales, 0);
  assert.equal(r.dossier.restock.missing.includes('dailySales'), false);
  assert.equal(r.dossier.restock.lines.zeroDemand, true);
  const md = renderDossierMarkdown(r.dossier);
  assert.match(md, /月销为 0（已知零需求）/);
  assert.doesNotMatch(md, /缺日均销量|没有走势数据|没有日均销量/);
});

test('runDeepDive：子体趋势回包的 ASIN 对不上时拒用，不回退成“本子体数据”', async () => {
  startRun({label: 'dive-claim-evidence-child-wrong-asin', maxCalls: 20});
  const adapter = fakeAdapter();
  const wrong = {asin: 'B0OTHER001', points: [{period: '2026-11', sales: 900}]};
  adapter.getVariationSalesTrend = async () => wrong;
  const r = await runDeepDive({
    platform: 'amazon',
    id: 'B0TEST0001',
    adapter,
    keyword: null,
    asOf: '2026-12-16',
    options: {noSupply: true, noSocial: true, useLocal: false, reviews: true},
  });
  assert.equal(r.dossier.salesAttribution.blocked, true);
  assert.equal(r.dossier.monthlyPublished, null, '错误 ASIN 的趋势不能挂成本子体月销');
  assert.match(r.dossier.rejectedChildSalesTrend.reason, /B0OTHER001.*B0TEST0001/);
  assert.ok(r.dossier.caveats.some((x) => /已拒绝用作本子体月销/.test(x)));
  assert.equal(r.demand.recommendedMonthlySales, 320.7, '退回原来的 ASIN 级序列');
  assert.deepEqual(
    r.dossier.demand.styleTrend.months.map((x) => x.sales),
    [320, 300, 342],
  );
  assert.doesNotMatch(renderDossierMarkdown(r.dossier), /900 件/);
});

test('runDeepDive：getTrend 为空时，已拒用的错误 ASIN 趋势不能从兜底重新进入月销和报告', async () => {
  startRun({label: 'dive-claim-evidence-child-wrong-fallback', maxCalls: 20});
  const adapter = fakeAdapter();
  adapter.getTrend = async () => [];
  adapter.getVariationSalesTrend = async () => ({
    asin: 'B0OTHER001',
    points: [
      {period: '2026-09', sales: 700},
      {period: '2026-10', sales: 800},
      {period: '2026-11', sales: 900},
    ],
  });
  const r = await runDeepDive({
    platform: 'amazon',
    id: 'B0TEST0001',
    adapter,
    keyword: null,
    asOf: '2026-12-16',
    options: {noSupply: true, noSocial: true, useLocal: false, reviews: true},
  });
  assert.equal(r.dossier.salesAttribution.blocked, true);
  assert.equal(r.dossier.monthlyPublished, null);
  assert.equal(r.dossier.demand.recommendedMonthlySales, null);
  assert.equal(r.dossier.demand.styleTrend, null);
  assert.equal(r.dossier.rivalMonthly, null);
  const md = renderDossierMarkdown(r.dossier);
  assert.doesNotMatch(md, /800 件|900 件|近 3 个完整月均值：约 800|它自己 800/);
});

test('runDeepDive：父体 ASIN 在变体表里是空 Property 行时被共享校验器拒绝（dive 边界）', async () => {
  startRun({label: 'dive-claim-evidence-parent-empty-property', maxCalls: 20});
  const adapter = fakeAdapter();
  const baseProduct = await adapter.getProduct();
  adapter.getProduct = async () => ({...baseProduct, id: 'B0PARENT000', variationCount: 2});
  adapter.getDetail = async () => ({
    id: 'B0PARENT000',
    dimsCm: [33.5, 30, 5],
    weightKg: 1.016,
    fulfillmentFee: 6.51,
    sellerName: 'TestSeller',
  });
  adapter.getProductVariations = async () => ({
    asin: 'B0PARENT000',
    count: 2,
    variants: [
      {asin: 'B0PARENT000', property: '', salesVolume: null, salesAmount: null},
      {asin: 'B0CHILD0001', property: 'Color:Black', salesVolume: null, salesAmount: null},
    ],
  });
  let asked = null;
  adapter.getVariationSalesTrend = async (asin) => {
    asked = asin;
    return {asin, points: [{period: '2026-11', sales: 500}]};
  };
  const r = await runDeepDive({
    platform: 'amazon',
    id: 'B0PARENT000',
    adapter,
    keyword: null,
    asOf: '2026-12-16',
    options: {noSupply: true, noSocial: true, useLocal: false, reviews: true},
  });
  assert.equal(asked, 'B0PARENT000');
  assert.equal(r.dossier.monthlyPublished, null, '父体空 Property 行的趋势不能挂成本子体月销');
  assert.equal(
    r.dossier.salesAttribution?.blocked,
    true,
    '共享校验器拒了之后 dive 必须 blocked，不能按父体聚合量算月利润',
  );
  assert.equal(r.dossier.totals?.monthlyProfit ?? null, null, '被拒后不能乘出月利润');
  assert.ok(r.dossier.caveats.some((s) => /父体\/变体销量防呆/.test(s)));
});
