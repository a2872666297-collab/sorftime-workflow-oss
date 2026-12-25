// L2 字段级回放（离线，0 积分）：用 2026-12-17 美国站事故那一轮真实运行留下的字段，
// 重算类目闸和品级闸。输入是从原始 blueocean.json 抽的字段子集，期望是从事故回放审计抄的实测结果。
// 不再调用接口；它验证的是“旧硬门恢复后，当时送进算账的 18 个候选一个都不合格”。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gateMarket, gateProduct, saleDataIssue, siblingCategoryMatches} from '../programs/blueocean/rules.mjs';
import {isKnownBrand} from '../knowledge/known-brands.mjs';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/blueocean-incident-2026-12-17-replay.json', import.meta.url), 'utf8'),
);
const now = new Date(fixture.at);

// 2026-12-20：生产默认线按用户定调放宽（变体 6 / 售价 25–60 / 评论 1000 / 月销 30 / 评分 3.8 / 上架不限；注：上架与月销此后于 12-23 恢复 24 个月 / 100 硬门，本回放仍用夹具历史快照）。
// 这条历史回放验证的是事故当时（2026-12-17）那套旧硬门，改用快照里记下的 gates，不再跟当前默认比对。
const currentDefaultGates = fixture.gates;

test('L2 回放：事故那轮 18 个进算账候选，按恢复的硬门重算后 0 个合格', () => {
  assert.equal(fixture.rows.length, 18, '事故样本应是 18 个进算账候选');
  const markets = new Map(fixture.markets.map((m) => [m.name, m]));
  let productGatePass = 0;
  let marketGatePass = 0;
  let oldHardGatePass = 0;
  const saleIssues = [];

  for (const row of fixture.rows) {
    const market = markets.get(row.market);
    assert.ok(market, `回放样本缺少类目输入：${row.market}`);
    const product = gateProduct(
      {
        reviews: row.reviews,
        sales: row.sales,
        star: row.star,
        price: row.price,
        brand: row.brand,
        onlineDate: row.onlineDate,
        title: row.title,
      },
      {
        reviewMax: currentDefaultGates.reviewMax,
        salesMin: currentDefaultGates.salesMin,
        salesMax: currentDefaultGates.salesMax,
        priceMin: currentDefaultGates.priceMin,
        priceMax: currentDefaultGates.priceMax,
        ageMaxMonths: currentDefaultGates.ageMaxMonths,
        ratingMin: currentDefaultGates.ratingMin,
        blockFestival: currentDefaultGates.blockFestival,
        isKnownBrand,
        now,
      },
    );
    assert.equal(product.pass, row.expected.productGatePass, `${row.asin} 品级闸复算不一致`);
    assert.deepEqual(product.why, row.expected.productGateWhy, `${row.asin} 品级闸原因不一致`);

    // 兄弟类目不是预存的布尔值：用那轮其它通过类目的名字和同比，经生产匹配函数重新算。
    const siblings = siblingCategoryMatches(row.market, fixture.categoryYoy);
    assert.equal(siblings.length, market.siblingGrowth, `${row.asin} 兄弟类目匹配数不一致`);
    const category = gateMarket(
      {
        trend: market.trend,
        top3ProductShare: market.top3ProductShare,
        headroomPct: market.headroomPct,
        seasonal: market.seasonal,
      },
      {
        top3Max: currentDefaultGates.top3Max,
        headroomMin: currentDefaultGates.headroomMin,
        blockSeasonal: currentDefaultGates.blockSeasonal,
        siblingGrowth: siblings.length,
      },
    );
    assert.equal(category.pass, row.expected.marketGatePass, `${row.asin} 类目闸复算不一致`);
    assert.deepEqual(category.why, row.expected.marketGateWarnings, `${row.asin} 类目闸原因不一致`);

    const saleIssue = saleDataIssue({price: row.price, buyboxSeller: row.buyboxSeller});
    if (saleIssue) saleIssues.push({asin: row.asin, saleIssue});
    if (product.pass) productGatePass += 1;
    if (category.pass) marketGatePass += 1;
    const passes = product.pass && category.pass && !saleIssue;
    assert.equal(passes, row.expected.oldHardGatePass, `${row.asin} 原硬门复算不一致`);
    if (passes) oldHardGatePass += 1;
  }

  assert.deepEqual(
    saleIssues.map((x) => x.asin),
    ['B0FCM17NDL'],
    '这 18 个里唯一的价格数据硬门样本应是 B0FCM17NDL',
  );
  assert.match(saleIssues[0].saleIssue, /无有效售价/);
  assert.equal(productGatePass, 2, '品级闸只应放过 2 个（它们仍过不了类目闸）');
  assert.equal(marketGatePass, 9, '类目闸只应放过 9 个');
  assert.equal(oldHardGatePass, 0, '原硬门必须 18/18 全否，不能复活任何一个旧候选');
  assert.equal(fixture.expectedSummary.accountedCandidates, 18);
  assert.equal(fixture.expectedSummary.productGatePass, productGatePass);
  assert.equal(fixture.expectedSummary.productGateFail, 18 - productGatePass);
  assert.equal(fixture.expectedSummary.marketGateWarned, 18 - marketGatePass);
  assert.equal(fixture.expectedSummary.oldHardGatePassBoth, oldHardGatePass);
});
