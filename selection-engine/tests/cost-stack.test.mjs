// cost-stack.test.mjs — 洗衣篮那套账固化后的回归：一行行对金额，判定线不能松。
import test from 'node:test';
import assert from 'node:assert/strict';

import {buildDossier, renderDossierMarkdown} from '../economics/cost-stack.mjs';

const basketLines = {
  goods: {usd: 4.72, source: 'mcp', basis: '1688 大篮 20 + 小篮 14 = 34 元 ÷ 7.2'},
  duty: {usd: 1.27, source: 'official', basis: '27% × ¥34（6307.90.98 + 301 4A 7.5% + 对华 12.5%）'},
  freight: {usd: 0.53, source: 'config', basis: '计费重 0.84kg × 海派 9.5 元/kg'},
  referral: {pct: 15, source: 'official', basis: 'Home & Kitchen 15%'},
  fulfillment: {usd: 6.51, source: 'official', basis: '2026 旺季大号标准 2.24 磅 + 3.5%'},
  returns: {usd: 1.1, source: 'derived', basis: '退货率 4.6% 预提'},
};

const basketDemand = {
  ok: true,
  caliberLabel: '近 3 个完整月均值',
  recommendedMonthlySales: 2413,
  mtd: {period: '2026-11', sales: 231},
  latestFullMonth: {period: '2026-10', sales: 2400},
  avg3FullMonths: {value: 2413, months: ['2026-08', '2026-09', '2026-10']},
};

test('洗衣篮账本：毛利率 26.0%，履约占 27.2%，成本/需求/同款/专利都过才判定通过', () => {
  const input = {
    platform: 'amazon',
    product: {asin: 'B0GX1HKZRN', title: 'Quilted Laundry Basket', price: 23.96},
    unit: {itemsPerPackage: 2, packageWeightKg: 1.016, dimsCm: [33.5, 30, 5]},
    lines: basketLines,
    demand: basketDemand,
    competition: {ok: true, sameStyleCount: 16, totalScanned: 60, maxReviews: 159, reviewBarrier: {level: 'low'}},
    traffic: {ok: true, keywordCount: 20, organicOnlyCount: 20, adKeywordCount: 0, hasAds: false, note: 'x'},
    patent: {riskLevel: 'low', reason: '命中均已过期'},
    asOf: '2026-11-26',
  };
  const d = buildDossier(input);
  assert.equal(d.totals.price, 23.96);
  assert.equal(d.totals.totalCost, 17.72);
  assert.equal(d.totals.grossProfit, 6.24);
  assert.equal(d.totals.grossMarginPct, 26);
  assert.equal(d.totals.fbaSharePct, 27.2);
  assert.equal(d.gate, 'pass');
  assert.ok(
    d.checks.every((c) => c.status === 'pass'),
    JSON.stringify(d.checks),
  );
  // 没查专利就不能给"通过"：专利是风险排除清单里的一条，没查 = 待核
  const noPatent = buildDossier({...input, patent: null});
  assert.equal(noPatent.gate, 'review');
  assert.equal(noPatent.checks.find((c) => c.id === 'patent').status, 'unknown');
  // 有未过期命中 = 不通过
  assert.equal(buildDossier({...input, patent: {riskLevel: 'high'}}).gate, 'fail');
});

test('成本行不全：不许把"售价 − 已知成本"说成毛利，判定记待核并列出缺哪几行', () => {
  const d = buildDossier({
    platform: 'tiktok',
    product: {id: 'T1', title: 'Mouse Pad', price: 18.99},
    lines: {referral: {pct: 6, source: 'official', basis: 'TikTok US 佣金'}},
    patent: {riskLevel: 'low'},
    asOf: new Date('2026-11-27T02:09:58Z'),
  });
  assert.equal(d.totals.complete, false);
  assert.equal(d.totals.grossProfit, 17.85, '数还在，但它只是售价 − 已知成本');
  assert.deepEqual(d.missing, ['goods', 'duty', 'freight', 'fulfillment']);
  const margin = d.checks.find((c) => c.id === 'margin');
  assert.equal(margin.status, 'unknown');
  assert.match(margin.detail, /成本行不全（缺货款、关税、头程、履约\/配送费）/);
  assert.equal(d.asOf, '2026-11-27', '口径日期归成 yyyy-MM-dd，不输出 Date 的长串');
  const md = renderDossierMarkdown(d);
  assert.match(md, /这不是毛利/);
});

test('关税没算：判定转待核，并明说毛利是税前口径', () => {
  const noDuty = Object.fromEntries(Object.entries(basketLines).filter(([k]) => k !== 'duty'));
  const d = buildDossier({
    platform: 'amazon',
    product: {asin: 'X', price: 23.96},
    unit: {itemsPerPackage: 2},
    lines: noDuty,
    demand: basketDemand,
    competition: {ok: true, sameStyleCount: 3, totalScanned: 10, maxReviews: 30},
    asOf: '2026-11-26',
  });
  assert.equal(d.totals.grossProfit, 7.51);
  assert.equal(d.totals.complete, false, '缺关税不能标成成本完整');
  assert.ok(d.missing.includes('duty'), '缺项要写明关税');
  assert.equal(d.gate, 'review');
  assert.ok(d.checks.find((c) => c.id === 'duty').status === 'unknown');
  assert.ok(d.caveats.some((c) => /税前口径/.test(c)));
});

test('履约费占售价超 30%：直接不通过', () => {
  const d = buildDossier({
    platform: 'amazon',
    product: {price: 10},
    unit: {itemsPerPackage: 1},
    lines: {...basketLines, fulfillment: {usd: 4.2, source: 'official', basis: '大件'}},
    demand: basketDemand,
    competition: {ok: true, sameStyleCount: 3, totalScanned: 10, maxReviews: 30},
  });
  assert.equal(d.totals.fbaSharePct, 42);
  assert.equal(d.gate, 'fail');
  assert.equal(d.checks.find((c) => c.id === 'fba-share').status, 'fail');
});

test('缺成本行写 unknown，不补 0；多件装未确认要警告', () => {
  const d = buildDossier({
    platform: 'amazon',
    product: {price: 20},
    unit: {},
    lines: {goods: {usd: 3, source: 'mcp', basis: 'x'}},
  });
  assert.equal(d.ok, false);
  assert.ok(d.unknowns.some((u) => /履约/.test(u)));
  assert.ok(d.warnings.some((w) => /多件装/.test(w)));
});

test('Markdown 档案含成本表、判定与边界', () => {
  const d = buildDossier({
    platform: 'amazon',
    product: {asin: 'B0GX1HKZRN', title: 'Quilted Laundry Basket', price: 23.96},
    unit: {itemsPerPackage: 2, packageWeightKg: 1.016, dimsCm: [33.5, 30, 5]},
    lines: basketLines,
    demand: basketDemand,
    competition: {
      ok: true,
      sameStyleCount: 16,
      totalScanned: 60,
      maxReviews: 159,
      reviewBarrier: {level: 'low'},
      price: {min: 12.99, max: 37.99, median: 19.99},
      newEntrants: {windowMonths: 12, count: 8, sharePct: 50},
    },
    traffic: {ok: true, keywordCount: 20, organicOnlyCount: 20, adKeywordCount: 0, hasAds: false, note: '这些词没投'},
    asOf: '2026-11-26',
  });
  const md = renderDossierMarkdown(d);
  assert.match(md, /深挖档案/);
  assert.match(md, /\| 货款 \| \$4\.72 \| mcp \|/);
  assert.match(md, /标记|判定/);
  assert.match(md, /同款 16 个/);
  assert.match(md, /毛利 \$6.24（26%）/);
  // 没有需求证据时章节号接着排：三（需求口径）→ 四（同款），不许断号
  assert.match(md, /## 三、需求口径/);
  assert.match(md, /## 四、同款与对手/);
  assert.doesNotMatch(md, /## 五、同款与对手/);
});

test('有需求证据时插入"需求与痛点证据"一节，后面的章节顺延', () => {
  const base = {
    platform: 'amazon',
    product: {asin: 'B0GX1HKZRN', title: 'Quilted Laundry Basket', price: 23.96},
    unit: {itemsPerPackage: 2},
    lines: basketLines,
    demand: basketDemand,
    competition: {ok: true, sameStyleCount: 10, totalScanned: 160, maxReviews: 119, reviewBarrier: {level: 'low'}},
    traffic: {ok: true, keywordCount: 20, organicOnlyCount: 20, adKeywordCount: 0, hasAds: false, note: '这些词没投'},
    asOf: '2026-11-26',
  };
  const md = renderDossierMarkdown(
    buildDossier({
      ...base,
      demandEvidence: {
        ok: true,
        reddit: {
          ok: true,
          total: 4,
          relevant: {loose: 4, strict: 2},
          negativeSharePct: 50,
          engagement: {likes: 433, replies: 146},
          topSubreddits: [{name: 'r/BuyItForLife', count: 1}],
          samples: [
            {
              subreddit: 'r/CleaningTips',
              postType: 'problem',
              sentiment: 'negative',
              likes: 120,
              replies: 40,
              summary: 'handles tore',
            },
          ],
        },
        reviews: {
          ok: true,
          negativeSharePct: 12,
          totalMentions: 80,
          negative: 10,
          topNegative: [{topic: 'handle', negative: 9}],
          topPositive: [{topic: 'look', positive: 30}],
        },
        caveats: ['Reddit 按关键词搜，命中不等于购买需求'],
      },
    }),
  );
  assert.match(md, /## 四、需求与痛点证据/);
  assert.match(md, /Reddit：4 条帖，宽口径相关 4 条、严口径 2 条/);
  assert.match(md, /r\/CleaningTips｜problem｜negative｜赞 120\/回 40：handles tore/);
  assert.match(md, /主要痛点：handle（9）/);
  assert.match(md, /主要卖点：look（30）/);
  assert.match(md, /## 五、同款与对手/);
  assert.match(md, /## 六、流量与广告/);
});

test('对手店铺（2026-12-09）：三个平台的店铺档案字段各不相同，统一成一行；只有店铺时也出"流量与广告"这一节', async () => {
  const {shopSignalsOf} = await import('../economics/cost-stack.mjs');
  // TikTok 适配器的回包（已映射）
  const ttk = shopSignalsOf({
    id: '7',
    name: 'Cozy Home',
    shopStar: 4.6,
    productCount: 77,
    fansCount: 1200,
    shopType: 'official',
    monthlySaleAmount: 9000,
    reviewCount: 310,
    managedType: null,
  });
  assert.deepEqual(ttk, {
    id: '7',
    name: 'Cozy Home',
    shopType: 'official',
    rating: 4.6,
    productCount: 77,
    followers: 1200,
    reviewCount: 310,
    location: null,
  });
  // Shopee / Temu：没给的字段就是 null，不补 0
  const shp = shopSignalsOf({kind: 'shop', id: '123', name: 'SG Home', shopType: 'PREFERRED', rating: null});
  assert.deepEqual(shp, {
    id: '123',
    name: 'SG Home',
    shopType: 'PREFERRED',
    rating: null,
    productCount: null,
    followers: null,
    reviewCount: null,
    location: null,
  });
  // 数字是字符串也认；0 个粉丝是真的 0；全空 / 不是对象 → null
  assert.equal(shopSignalsOf({name: 'X', productCount: '12'}).productCount, 12);
  assert.equal(shopSignalsOf({name: 'X', fans_count: '0'}).followers, 0);
  assert.equal(shopSignalsOf({kind: 'shop'}), null);
  assert.equal(shopSignalsOf(null), null);
  assert.equal(shopSignalsOf('shop'), null);
  // 渲染：只有店铺、没有广告 / 流量词 / 卖家画像时，这一节照样出
  const base = {
    platform: 'tiktok',
    product: {id: '1', title: 'T', price: 10},
    lines: {},
    demand: null,
    traffic: null,
    signals: {shop: shp, ads: null, traffic: null, rank: null, seller: null},
  };
  const md = renderDossierMarkdown(buildDossier(base));
  assert.ok(md.includes('- 对手店铺：SG Home（PREFERRED）'), md);
  const md2 = renderDossierMarkdown(buildDossier({...base, signals: {shop: ttk}}));
  assert.ok(md2.includes('- 对手店铺：Cozy Home（official，评分 4.6，在售 77 个商品，粉丝 1200，评价 310 条）'), md2);
  // 没有店铺也没有别的对手信号：这一节不出
  assert.ok(!renderDossierMarkdown(buildDossier({...base, signals: null})).includes('对手店铺'));
});
