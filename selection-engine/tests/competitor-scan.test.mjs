// competitor-scan.test.mjs — 同款盘点：数量、头部、上架时间、广告位。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeTrafficTerms,
  competitorStyleTrend,
  normalizeCompetitorRow,
  scanCompetitors,
} from '../analyzers/competitor-scan.mjs';

const rows = [
  {
    asin: 'A1',
    title: 'Quilted Fabric Storage Basket with Handles',
    brand: 'Emmafy',
    price: 23.96,
    monthly_sales_volume: 268,
    rating_count: 57,
    ratings: 4.5,
    online_date: '2026-07-10',
  },
  {
    asin: 'A2',
    title: 'Quilted Storage Basket Large',
    brand: 'Other',
    price: 19.99,
    monthly_sales_volume: 400,
    rating_count: 119,
    ratings: 4.4,
    online_date: '2026-06-01',
  },
  {
    asin: 'A3',
    title: 'Quilted Storage Basket Small',
    brand: null,
    price: 14.99,
    monthly_sales_volume: 120,
    rating_count: 30,
    ratings: 4.1,
    online_date: '2026-08-15',
  },
  {
    asin: 'B1',
    title: 'Lifewit Laundry Hamper 90L',
    brand: 'Lifewit',
    price: 29.99,
    monthly_sales_volume: 5000,
    rating_count: 12000,
    ratings: 4.6,
    online_date: '2019-01-01',
  },
];

test('按样式筛同款：大牌洗衣篮不算同款', () => {
  const r = scanCompetitors(rows, {style: 'quilted.*basket|basket.*quilted', asOf: '2026-11-26'});
  assert.equal(r.sameStyleCount, 3);
  assert.equal(r.totalScanned, 4);
  assert.equal(r.price.median, 19.99);
  assert.equal(r.maxReviews, 119);
  assert.equal(r.reviewBarrier.level, 'low');
  assert.equal(r.newEntrants.count, 3);
});

test('同款按销量排序，Top5 份额与品牌集中度', () => {
  const r = scanCompetitors(rows, {style: 'quilted', asOf: '2026-11-26'});
  assert.equal(r.top[0].id, 'A2');
  assert.equal(r.monthlySalesSum, 788);
  assert.equal(r.topBrand.name, 'Other', '同款里月销最高的是 A2 的 Other');
  assert.equal(r.topBrand.salesSharePct, 50.8);
});

test('空结果与没给样式都要说清楚，不硬编', () => {
  const none = scanCompetitors(rows, {style: 'rattan chair'});
  assert.equal(none.ok, false);
  assert.ok(none.missing.includes('sameStyleRows'));

  const all = scanCompetitors(rows, {asOf: '2026-11-26'});
  assert.equal(all.sameStyleCount, 4);
  assert.ok(all.warnings.some((w) => /没给样式关键词/.test(w)));
});

test('平台字段归一化：TikTok / Shopee 的月销字段名不同', () => {
  assert.equal(
    normalizeCompetitorRow({product_id: 'T1', title: 'x', monthly_sale_count: 50, ratings: 4.2}, 'tiktok').monthlySales,
    50,
  );
  assert.equal(
    normalizeCompetitorRow({product_id: 'S1', title: 'x', sales_count: 70, ratings_count: 9}, 'shopee').reviews,
    9,
  );
  assert.equal(normalizeCompetitorRow({title: 'no id'}, 'amazon'), null);
});

test('流量词广告位：20 个词全自然 vs 12 个词 8 个带 Ad', () => {
  const organic = analyzeTrafficTerms({
    data: Array.from({length: 20}, (_, i) => ({
      keyword: `kw${i}`,
      monthly_search_volume: 1000 - i,
      exposure_position: 'Organic',
      latest_organic_position: i + 1,
    })),
  });
  assert.equal(organic.hasAds, false);
  assert.equal(organic.organicOnlyCount, 20);

  const mixed = analyzeTrafficTerms({
    data: [
      {keyword: 'a', exposure_position: 'Ad,Organic'},
      {keyword: 'b', exposure_position: 'Ad'},
      {keyword: 'c', exposure_position: 'Organic'},
    ],
  });
  assert.equal(mixed.hasAds, true);
  assert.equal(mixed.adKeywordCount, 2);
  assert.equal(mixed.bothCount, 1);
  assert.equal(mixed.adOnlyCount, 1);
  assert.match(mixed.note, /不代表整个变体族没投/);
});

test('同款走势逐月求和复用 sales-caliber', () => {
  const r = competitorStyleTrend(
    [
      {
        id: 'A1',
        trendPoints: [
          {period: '2026-08', sales: 100},
          {period: '2026-09', sales: 120},
        ],
      },
      {id: 'A2', trendPoints: [{period: '2026-09', sales: 80}]},
    ],
    {asOf: '2026-11-26'},
  );
  assert.deepEqual(
    r.months.map((m) => [m.period, m.sales]),
    [
      ['2026-08', 100],
      ['2026-09', 200],
    ],
  );
});
