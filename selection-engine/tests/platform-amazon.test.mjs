// Amazon 适配器回归测试 —— 断言值全部来自 2026-11-24 真实调用抓到的夹具，
// 不是手写期望。夹具变了或映射改坏了，这里必须红。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadFixture} from '../platforms/core/capture.mjs';
import {fromCategoryReport, parsePriceProfitArray, parseForecast} from '../platforms/amazon/market.mjs';
import {
  fromKeywordDetail,
  parseRange,
  parseSlotCompetition,
  parsePageEstimate,
  derivePurchaseCvr,
  deriveAcos,
} from '../platforms/amazon/keyword.mjs';
import {fromProductSearch, competitiveSignals} from '../platforms/amazon/product.mjs';
import {normalizeAdRows, summarizeAdStructure} from '../platforms/amazon/ads.mjs';
import {num, int, pct, ratioOf, rate, money, validateMarket, coverage} from '../platforms/core/schema.mjs';

test('schema 归一化：-1/空串/0 语义', () => {
  assert.equal(num(-1), null, '-1 是哨兵，必须转 null');
  assert.equal(num(''), null);
  // 2026-11 实测第二类哨兵：keyword_search_from_name 的 conversion_rate 返回 -9999。
  // 只挡 -1 会让它静默流进利润模型（-9999% 转化率）。
  assert.equal(num(-9999), null, '-9999 也是哨兵');
  assert.equal(num('-9999'), null);
  assert.equal(num(-999), null);
  // 带单位的字符串不许被 num 静默当成数字——否则百分数被当绝对量，单位就丢了。
  // 百分数必须显式走 pct()。
  assert.equal(num('17.16%'), null, 'num 不做单位换算');
  assert.equal(pct('17.16%'), 17.16);
  assert.equal(pct('0.73%'), 0.73);
  assert.equal(int('509708'), 509708);
  // 2026-12-03 实证：category_report 的 amazon_owned_sales_volume_share=0.75、return_rate=0.27 都是百分数点，
  // 裸数字不许再 ×100；明确为 0–1 比例时才走 ratioOf()
  assert.equal(pct(0.75), 0.75, '裸数字百分数点 0.75 表示 0.75%，绝不能放大成 75');
  assert.equal(rate(0.27), 0.27, '退货率 0.27% 不能放大成 27%');
  assert.equal(ratioOf(0.1716), 17.16, '显式 0–1 比例写法走 ratioOf 转百分数');
  assert.equal(rate(0), null, '率字段的 0 是"没采到"，必须转 null');
  assert.equal(rate(5.9), 5.9);
  assert.equal(money(8945501.834), 8945501.83);
});

test('category_products_price 顺序假设：价格与利润各自单调', () => {
  const raw = loadFixture('amazon.category_report.3744031');
  const e = parsePriceProfitArray(raw.data.category_products_price);
  assert.equal(e.priceAvg, 17.78);
  assert.equal(e.priceMin, 4.39);
  assert.equal(e.priceMax, 110.49);
  assert.equal(e.profitAvg, 8.45);
  assert.equal(e.profitMax, 70.73);
  assert.equal(e.profitMin, 0.54);
});

test('category_products_price 顺序不成立时必须报错，而不是把利润当价格', () => {
  // priceMin(500) > priceAvg(100)：单调性被破坏，必须抛错
  assert.throws(() => parsePriceProfitArray([100, 500, 300, 8, 70, 0.5]), /价格三元组不单调/);
  // profitAvg(1) < profitMin(5)：利润三元组单调性被破坏
  assert.throws(() => parsePriceProfitArray([17, 4, 110, 1, 70, 5]), /利润三元组不单调/);
  assert.throws(() => parsePriceProfitArray([17.78, 4.39]), /期望 6 个元素/);
  assert.throws(() => parsePriceProfitArray(null), /期望 6 个元素/);
});

test('category_report → marketRecord：真实值 + 缺数据不冒充', () => {
  const rec = fromCategoryReport(loadFixture('amazon.category_report.3744031'));
  assert.equal(rec.platform, 'amazon');
  assert.equal(rec.id, '3744031');
  // 需求侧
  assert.equal(rec.demand.monthlySalesVolume, 509708);
  assert.equal(rec.demand.monthlySalesAmount, 8945501.83);
  assert.equal(rec.demand.productCount, 235309);
  assert.equal(rec.demand.availableProductCount, 62287);
  assert.equal(rec.demand.avgListingDays, 1506);
  // 质量：退货率有值，转化率实测返回 0.0 → 必须是 null 而不是 0
  assert.equal(rec.quality.returnRate, 5.9);
  assert.equal(rec.quality.conversionRate, null, '实测 conversion_rate=0.0 是没采到，不能当 0%');
  assert.equal(rec.quality.orderRate, null, '实测 order_rate 是空串');
  // 竞争
  assert.equal(rec.competition.top3ProductShare, 26.63);
  assert.equal(rec.competition.top3SellerShare, 27.68);
  assert.equal(rec.competition.amazonOwnedShare, 7.21);
  // 2026-11-27 改：旧实现用正则 /1001\+|501-1000/ 匹配分档标签，但**接口根本没有 "501-1000" 这一档**
  // （真实档位是 501-550 / 551-600 / … / 951-1000 / 1001+），所以它只算到 1001+ 那一档 = 86.37，
  // 把 501–1000 的 10.23 个点整个漏掉。现在按口径算：评论 >500 的真实份额是 96.6。
  assert.equal(rec.competition.reviewHeavyShare, 96.6);
  // 反过来看"新人还能分到多少"：评论 ≤500 的品占类目月销 3.4%
  assert.equal(rec.competition.reviewHeadroomPct, 3.4);
  assert.equal(rec.competition.reviewHeadroomTier, 'sealed');
  assert.equal(rec.competition.brandCount, 72);
  assert.equal(rec.competition.sellerCount, 63);
  // 中国卖家占比只在 category_search 里有，category_report 没有 → 必须 null
  assert.equal(rec.competition.chinaSellerShare, null);
  // 利润锚点
  assert.equal(rec.economics.profitAvg, 8.45);
  // 校验与覆盖率
  assert.deepEqual(validateMarket(rec), []);
  assert.deepEqual(coverage(rec).missing, ['ads'], '没拉关键词时广告面必须报缺失');
  assert.equal(coverage(rec).ratio, 5 / 6);
});

test('forecast 两种形态都能解析', () => {
  const raw = loadFixture('amazon.category_report.3744031');
  assert.deepEqual(parseForecast(raw.data.sales_volume_change_rate_forecast), [
    {month: 1, pct: 43.04},
    {month: 2, pct: -5.51},
  ]);
  assert.deepEqual(parseForecast('1月 43.04% 2月 -5.51%'), [
    {month: 1, pct: 43.04},
    {month: 2, pct: -5.51},
  ]);
  assert.equal(parseForecast('均衡'), null, '认不出来就 null，不猜');
});

test('购买转化率必须自校验：sales/click ≡ search_conversion_rate，且不能用 click_conversion_rate', () => {
  const d = loadFixture('amazon.keyword_detail.storage-organizer').data;
  const cvr = derivePurchaseCvr(d);
  assert.equal(cvr.source, 'derived');
  assert.equal(cvr.basis, 'sales_volume_90d/click_90d');
  assert.ok(Math.abs(cvr.pct - 3.559) < 0.01, `CVR 应为 3.559%，实际 ${cvr.pct}`);
  assert.equal(cvr.identityOk, true, '与 search_conversion_rate_90d 的恒等式必须成立');

  // 真实 ACOS ≈ 26%，而不是用错字段得出的 243%
  const acos = deriveAcos({cpc: 0.45, cvrPct: cvr.pct, price: 48.68});
  assert.ok(Math.abs(acos - 25.98) < 0.05, `ACOS 应 ≈25.98%，实际 ${acos}`);
  const wrong = deriveAcos({cpc: 0.45, cvrPct: 0.38, price: 48.68});
  assert.ok(wrong > 200, '误用 click_conversion_rate_90d 会算出 >200% 的荒谬 ACOS，这正是不能用的原因');

  // 缺数据不能硬算
  assert.equal(deriveAcos({cpc: null, cvrPct: 3.56, price: 48.68}), null);
  assert.equal(deriveAcos({cpc: 0.45, cvrPct: null, price: 48.68}), null);
  assert.equal(deriveAcos({cpc: 0.45, cvrPct: 3.56, price: 0}), null);
});

test('keyword_detail → 关键词市场：CPC/转化/坑位/首页成本', () => {
  const rec = fromKeywordDetail(loadFixture('amazon.keyword_detail.storage-organizer'));
  assert.equal(rec.kind, 'keyword');
  assert.equal(rec.id, 'storage organizer');
  assert.equal(rec.keywords.monthlySearchVolume, 54543);
  assert.equal(rec.keywords.cpc, 0.45);
  assert.equal(rec.keywords.cpcMin, 0.34);
  assert.equal(rec.keywords.cpcMax, 0.56);
  // 这个字段不是购买转化率，但原值要保留可查
  assert.equal(rec.keywords.clickConversionRate90d, 0.38);
  // 坑位竞争
  assert.equal(rec.keywords.totalSlotCount, 1153);
  assert.equal(rec.keywords.organicSlotCount, 448);
  assert.equal(rec.keywords.adSlotCount, 780);
  assert.equal(rec.keywords.slotRatio, 4.5);
  assert.equal(rec.keywords.adRatio, 6.96);
  // 首页进入成本
  assert.equal(rec.keywords.page1AdBudgetDaily, 37.92);
  assert.equal(rec.keywords.page1DailySalesNeeded, 3);
  // 实测 -1 必须归一化成 null，不能泄漏进计算
  assert.equal(rec.keywords.cpo, null);
  assert.equal(rec.keywords.theoreticalAcos90d, null, '实测 theoretical_acos_90d=-1，必须 null');
  assert.ok(rec.keywords.acosDerived > 20 && rec.keywords.acosDerived < 30, '自算 ACOS 应在合理区间');
  assert.deepEqual(validateMarket(rec), []);
  assert.ok(coverage(rec).got.includes('ads'), '拉了关键词就必须算拿到广告面');
});

test('区间与坑位解析：0-0 视为无数据', () => {
  assert.deepEqual(parseRange('0.34-0.56'), {min: 0.34, max: 0.56});
  assert.deepEqual(parseRange('0-0'), {min: null, max: null});
  assert.deepEqual(parseRange(null), {min: null, max: null});
  const s = parseSlotCompetition(['总坑位,1153,256,4.50', '自然位,448,163,2.75', '广告位,780,112,6.96']);
  assert.equal(s.slotAsinCount, 256);
  assert.equal(s.organicRatio, 2.75);
  assert.equal(parsePageEstimate(['第1页', 37.92, '第2页', 25.28], 2), 25.28);
  assert.equal(parsePageEstimate([], 1), null);
});

test('product_search → productRecord 数组', () => {
  const res = fromProductSearch(loadFixture('amazon.product_search.storage-organizer'));
  assert.ok(res.products.length >= 15, `商品数应 >=15，实际 ${res.products.length}`);
  assert.ok(res.pageCount >= 1);
  for (const p of res.products) {
    assert.match(p.id, /^B0/, `ASIN 形状异常: ${p.id}`);
    assert.equal(p.platform, 'amazon');
    assert.deepEqual(
      validateMarket({platform: p.platform, demand: {}, competition: {}, quality: {}, economics: {}, keywords: null}),
      [],
    );
  }
  const first = res.products[0];
  assert.ok(first.price > 0, '真实商品必须有价');
  assert.ok(first.salesMonthly > 0, '真实商品必须有月销');
  assert.ok(first.taxonomy?.subCategory?.nodeId, '类目树要能解析出 node_id');
});

test('competitiveSignals：自营占 buybox 要能识别', () => {
  const res = fromProductSearch(loadFixture('amazon.product_search.storage-organizer'));
  const signals = res.products.map((p) => competitiveSignals(p));
  assert.ok(
    signals.some((s) => s.amazonOwnsBuybox),
    '这批商品里应有亚马逊自营占 buybox 的',
  );
  assert.ok(signals.every((s) => typeof s.sellerCount === 'number' || s.sellerCount === null));
});

test('广告结构聚合：campaign / ad group / 关键词', () => {
  const raw = loadFixture('amazon.sp_ad_structure.B0F996DMN2');
  const s = summarizeAdStructure(raw.data, {asin: 'B0F996DMN2'});
  assert.equal(s.keywordCount, 100, '夹具是 100 行');
  assert.equal(s.campaignCount, 14);
  assert.equal(s.adGroupCount, 18);
  assert.ok(s.campaigns.every((c) => c.adGroupCount >= 1));
  assert.ok(
    s.campaigns.some((c) => c.adGroupCount > 1),
    '应有 campaign 下挂多个 ad group',
  );
  assert.equal(s.newestCampaigns.length, 3);
  assert.throws(() => summarizeAdStructure(null), /不是数组/);
});

test('广告结构：嵌套回包（campaigns[].ad_groups[].keywords[]）也要读得出来——2026-12-07 实测 177 次是这种形态，老解析读成了空', () => {
  // 取自 2026-12-07 真回包：B0H6FGM4J4（变体族里的 B0H6FGRGKW 在投这些词）
  const nested = [
    {
      asin: 'B0H6FGRGKW',
      campaigns: [
        {
          campaignId: 'C1',
          ad_groups: [
            {
              adid: 'G1',
              first_record_time: '2026-11-09',
              last_record_time: '2026-12-07',
              keywords: ['portafilter', 'espresso station organizer', 'espresso station'],
            },
          ],
        },
        {
          campaignId: 'C2',
          ad_groups: [
            {
              adid: 'G2',
              first_record_time: '2026-10-26',
              last_record_time: '2026-12-03',
              keywords: ['tamper station', 'portafilter'],
            },
          ],
        },
      ],
    },
  ];
  const rows = normalizeAdRows(nested);
  assert.equal(rows.length, 5, '每个关键词摊成一行（同一个词出现在两个组里也有两行）');
  assert.deepEqual(rows[0], {
    asin: 'B0H6FGRGKW',
    keyword: 'portafilter',
    ad_group_id: 'G1',
    campaign_id: 'C1',
    first_record_time: '2026-11-09',
    last_record_time: '2026-12-07',
  });
  const s = summarizeAdStructure(nested, {asin: 'B0H6FGM4J4'});
  assert.equal(s.campaignCount, 2);
  assert.equal(s.adGroupCount, 2);
  assert.equal(s.keywordCount, 5);
  assert.equal(s.campaigns.find((c) => c.campaignId === 'C2').adGroups[0].keywordCount, 2);
  // 摊平后再走一遍，结果一样（读取处可能已经摊过）
  assert.equal(summarizeAdStructure(rows).campaignCount, 2);
  // 接口答"没有广告"不是故障
  assert.deepEqual(normalizeAdRows('No data available.'), []);
  assert.equal(summarizeAdStructure([]).keywordCount, 0);
});
