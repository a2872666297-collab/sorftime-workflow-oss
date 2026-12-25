// dive-playbook.test.mjs — 档案的"所以下一步干什么"：四份知识框架接进深挖档案（专利处置 / 头程 / 清货 / 让利）。
// 全程离线（假的 MCP 端点 + 内存适配器），不发真实请求、不花额度。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {offlineEnv, fakeMcp} from './_offline.mjs';

const tmp = offlineEnv();
fakeMcp(() => undefined);
const {startRun} = await import('../platforms/core/budget.mjs');
const {runDeepDive} = await import('../programs/dive/flow.mjs');
const {renderDossierMarkdown} = await import('../economics/cost-stack.mjs');
const {
  buildPlaybook,
  patentNext,
  patentLines,
  logisticsNext,
  logisticsLines,
  inventoryNext,
  inventoryLines,
  pricingNext,
  pricingLines,
  discountedProfit,
  plain,
} = await import('../economics/dossier-playbook.mjs');
const {chooseMode} = await import('../knowledge/logistics-choice.mjs');
const {priceDecision} = await import('../knowledge/pricing-promo.mjs');
const {PROGRAMS} = await import('../programs/catalog.mjs');
const {validateAsk} = await import('../programs/ask.mjs');

// 一张算得清的成本表：售价 23.96，佣金按 15% 收，其余是固定金额
const TABLE = [
  {key: 'goods', usd: 4.72},
  {key: 'duty', usd: 1.27},
  {key: 'freight', usd: 0.53},
  {key: 'referral', usd: 3.59, pct: 15},
  {key: 'fulfillment', usd: 6.51},
  {key: 'returns', usd: 2.2},
];
const restockOf = (over = {}) => ({
  firstBatch: false,
  cycle: {low: 25, high: 45},
  logistics: {name: '海运普船'},
  lines: {ok: true, onHand: 80, daysOfCover: 8.4, status: 'warn'},
  ...over,
});

// ---------------------------------------------------------------- 文案

test('知识库文案进档案前去掉 ** 和内部文件名', () => {
  assert.equal(plain('先试券/专享折扣，不动标价（见 pricing-promo.mjs）'), '先试券/专享折扣，不动标价');
  assert.equal(
    plain('先按 listing-optimization.mjs 的归因顺序查流量入口，别急着降价'),
    '先按归因顺序查流量入口，别急着降价',
  );
  assert.equal(
    plain('先按 return-reasons.mjs 判能不能救（改图文/改包装/动供应链），救不了就别补货'),
    '先判能不能救（改图文/改包装/动供应链），救不了就别补货',
  );
  assert.equal(plain('见 patent-risk.mjs：先解决链接，再谈库存'), '先解决链接，再谈库存');
  assert.equal(plain('**不做**：先找律师看权利要求'), '不做：先找律师看权利要求');
});

// ---------------------------------------------------------------- 专利

test('专利下一步：没查 / 查出错 = 先查，不许写成安全', () => {
  const none = patentNext(null);
  assert.equal(none.key, 'unsearched');
  assert.match(none.action, /先查，再谈/);
  const failed = patentNext({riskLevel: 'unknown', error: '工具报错', counts: {totalCount: 0}});
  assert.equal(failed.key, 'unsearched');
  assert.match(failed.action, /工具报错/);
  assert.match(failed.action, /不能当安全放行/);
  assert.equal(patentLines(none).length, 2, '没命中就没有处置顺序那一段');
});

test('专利下一步：有有效命中 → 不做 + 五步处置顺序；已过期 → 可以继续但留档', () => {
  const high = patentNext({riskLevel: 'high', counts: {totalCount: 5, blockingCount: 2, expiredCount: 1}});
  assert.equal(high.key, 'risk');
  assert.match(high.action, /有 2 条仍在保护期内/);
  assert.match(high.action, /律师/);
  assert.equal(high.steps.length, 5);
  const md = patentLines(high).join('\n');
  assert.match(md, /按这个顺序处理/);
  assert.match(md, /1\. 先确认下架原因与范围/);
  assert.match(md, /不是法律结论/);
  assert.doesNotMatch(md.replace('**所以下一步**', ''), /\*\*/, '知识库文案里的 ** 要去掉，只留小标题的');

  const low = patentNext({riskLevel: 'low', counts: {totalCount: 3, blockingCount: 0, expiredCount: 3}});
  assert.equal(low.key, 'watch');
  assert.match(low.action, /已过期或无关/);
  assert.equal(low.steps.length, 0);
});

test('专利下一步：法律状态没核清 / 无命中，都不能当安全放行', () => {
  const medium = patentNext({
    riskLevel: 'medium',
    counts: {totalCount: 30, blockingCount: 0, expiredCount: 0, undeterminedCount: 30},
  });
  assert.equal(medium.key, 'watch');
  assert.match(medium.label, /法律状态没核清/);
  assert.match(medium.action, /先人工核实命中项的法律状态/);
  assert.match(medium.action, /不能当安全放行/);
  // 无命中 ≠ 安全：不许出现"可以继续"这种放行话
  const miss = patentNext({riskLevel: 'unknown', counts: {totalCount: 0, blockingCount: 0, expiredCount: 0}});
  assert.equal(miss.key, 'clear');
  assert.match(miss.label, /不等于没有专利/);
  assert.match(miss.action, /人工复核后再放行/);
  assert.doesNotMatch(miss.action, /可以继续/);
  // 相关命中被筛空（无关命中未核）：不能说"检索无命中/未见命中"
  const filtered = patentNext({
    riskLevel: 'unknown',
    counts: {totalCount: 0, blockingCount: 0, expiredCount: 0, unrelatedCount: 2},
  });
  assert.equal(filtered.key, 'unsearched');
  assert.match(filtered.action, /无关命中未核状态/);
  assert.doesNotMatch(filtered.action, /按本次检索未见命中/);
});

// ---------------------------------------------------------------- 头程

test('头程：计费重取实重与体积重的较大者', () => {
  const solid = logisticsNext({dimsCm: [33.5, 30, 5], weightKg: 1.016});
  assert.equal(solid.weight.ok, true);
  assert.equal(solid.weight.billedByVolume, false, '33.5×30×5÷6000 = 0.84kg < 实重 1.016kg');
  const puffy = logisticsNext({dimsCm: [40, 40, 30], weightKg: 0.8});
  assert.equal(puffy.weight.billedByVolume, true, '40×40×30÷6000 = 8kg > 实重 0.8kg：轻抛货');
  assert.match(puffy.weight.note, /压缩包装/);
  assert.equal(logisticsNext({weightKg: 1}).weight.ok, false, '没长宽高判不了');
});

test('头程：补货按"可售能撑几天"倒推，来不来得及直接说', () => {
  const r = logisticsNext({dimsCm: [33.5, 30, 5], weightKg: 1.016, restock: restockOf()});
  assert.equal(r.isRestock, true);
  assert.equal(r.days, 8.4, '离上架天数 = 当前可售能撑的天数');
  assert.equal(r.mode.ok, false, '8.4 天扣掉 10 天缓冲，最快的空运也赶不上');
  assert.match(r.mode.note, /就剩 -1\.6 天/, '天数带小数时不许报出 -1.5999…');
  // 备货计划默认走海运普船 25–45 天，可售只能撑 8.4 天：到货前断货 16.6–36.6 天
  assert.deepEqual(r.late, {from: 16.6, to: 36.6});
  const md = logisticsLines(r).join('\n');
  assert.match(md, /到货前会断货约 16\.6–36\.6 天/);
  // 补货接不上：说"断货躲不躲得掉、最快的路能缩到多短"，不借首批上新的话（"推迟上架"）。
  // 真跑档案（2026-12-08）里出现过"离上架只有 9.9 天……要么推迟上架"，可它明明是在补货
  assert.match(md, /补货：按"离断货还有几天"倒推/);
  assert.match(md, /哪种运输方式都接不上了/);
  assert.match(
    md,
    /改走最快的空运直发 \/ 快递（急补货、轻小件、断货救火）：只算到货，到货前最多 1\.6 天断货；算上 10 天入仓与上架缓冲，能开卖前约 8\.6–11\.6 天断货/,
  );
  assert.doesNotMatch(md, /推迟上架|离上架只有/);
  assert.doesNotMatch(md, /undefined|1\.5999|8\.6000000/);
  assert.equal(r.launchInGiven, null, '没给离上架天数');

  // 同时给了"离上架几天"和可售库存：按补货算，并且说清离上架那个数没用上（不悄悄扔掉卖家的输入）
  const both = logisticsNext({restock: restockOf(), launchIn: 50});
  assert.equal(both.days, 8.4);
  assert.equal(both.launchInGiven, 50);
  assert.match(logisticsLines(both).join('\n'), /离计划上架还有 50 天.*离上架那个数没用上/);

  // 有在途库存：会不会断货要看在途哪天到，判不了就不给数
  const transit = logisticsNext({restock: restockOf(), inTransit: 200});
  assert.equal(transit.late, null);
  assert.equal(transit.inTransitPending, true);
  assert.match(logisticsLines(transit).join('\n'), /这里判不了/);

  // 时间充裕：列得出来得及的运输方式，并提示两张时效表口径不同
  const plenty = logisticsNext({restock: restockOf({lines: {ok: true, onHand: 3000, daysOfCover: 301}}), weightKg: 30});
  assert.equal(plenty.mode.ok, true);
  assert.ok(plenty.mode.options.length >= 2);
  assert.equal(plenty.late, null);
  assert.match(logisticsLines(plenty).join('\n'), /两张表不完全一致/);
});

test('头程：首批没给"离上架几天"就写判不了，给了才倒推', () => {
  const first = logisticsNext({
    dimsCm: [33.5, 30, 5],
    weightKg: 1.016,
    restock: {firstBatch: true, lines: {ok: true, onHand: null, daysOfCover: null}},
  });
  assert.equal(first.isRestock, false);
  assert.equal(first.mode.ok, false);
  assert.match(logisticsLines(first).join('\n'), /运输方式判不了/);
  const given = logisticsNext({restock: {firstBatch: true}, launchIn: 60});
  assert.equal(given.mode.ok, true);
  assert.match(given.basis, /离计划上架还有几天/);
  assert.match(logisticsLines(given).join('\n'), /60 天/);
});

test('头程：铁路欧洲线只在欧洲站点的档案里列（在真实档案上重算时发现美国站也列了它）', () => {
  const ids = (site) => logisticsNext({restock: {firstBatch: true}, launchIn: 60, site}).mode.options.map((o) => o.id);
  assert.equal(ids('US').includes('rail-eu'), false);
  assert.equal(ids(null).includes('rail-eu'), true, '没给站点就不替人筛');
  assert.equal(ids('DE').includes('rail-eu'), true);
});

test('选运输方式：没给天数写"待核"，不许把 null 读成 0 天', () => {
  for (const v of [null, undefined, '']) {
    const r = chooseMode({daysUntilOnShelf: v});
    assert.equal(r.ok, false);
    assert.match(r.note, /待核/);
    assert.doesNotMatch(r.note, /只有 0 天/);
  }
});

// ---------------------------------------------------------------- 库存

test('清货：没给库龄 / 售罄率就不出这一块，不替卖家假设有压货', () => {
  assert.equal(inventoryNext({}).show, false);
  assert.equal(inventoryNext({priceVsCategory: 1.4}).show, false, '只贵不等于压货');
});

test('清货：先归因再给处置顺序，能救的排前面', () => {
  const x = inventoryNext({stockAgeDays: 200, sellThroughPct: 10, priceVsCategory: 1.3, priceUsd: 23.96});
  assert.equal(x.show, true);
  assert.equal(x.diagnosis.tier.key, 'stale');
  assert.deepEqual(
    x.diagnosis.hits.map((h) => h.id),
    ['pricing', 'traffic'],
    '价格错位和入口没打开都命中',
  );
  assert.equal(x.plan.ok, true);
  const md = inventoryLines(x).join('\n');
  assert.match(md, /库龄 200 天，落在「181–270 天」档/);
  assert.match(md, /处置顺序/);
  assert.match(md, /不动标价/);
  assert.doesNotMatch(md, /\.mjs/);
  assert.doesNotMatch(md, /\$\d|元/, '库龄费率不许写金额');
  // 归因每条都带了"第一步"，处置顺序里不再把同一句复述一遍（真跑档案里同一句话挨着出现了两次）
  assert.equal((md.match(/先试能救的那几项/g) ?? []).length, 0);
  assert.match(md, /给一个观察窗口/);

  // 只给了库龄、别的信号都没有：原因判不了，但照实说，不编
  const thin = inventoryNext({stockAgeDays: 100});
  assert.equal(thin.diagnosis.hits.length, 0);
  assert.equal(thin.plan.ok, false, '没有归因结果就不给清货方案');
  assert.match(inventoryLines(thin).join('\n'), /没有足够信号判断滞销原因/);
});

// ---------------------------------------------------------------- 让利

test('券后的账：成交价 = 售价 ×（1 − 折扣），佣金跟着缩小，其余不变', () => {
  const r = discountedProfit({price: 23.96, costLines: TABLE, discountPct: 15});
  assert.equal(r.dealPrice, 20.37);
  assert.equal(r.profit, 2.09, '20.37 − (4.72 + 1.27 + 0.53 + 3.59×20.37÷23.96 + 6.51 + 2.2)');
  assert.equal(r.marginPct, 10.3);
  assert.equal(r.delta, -3.05, '相对不让利的毛利 5.14 少赚 3.05');
  assert.match(r.basis, /券的兑换费没算/);
  // 折扣不合理 / 没售价：不算
  assert.equal(discountedProfit({price: 23.96, costLines: TABLE, discountPct: 100}), null);
  assert.equal(discountedProfit({price: null, costLines: TABLE, discountPct: 15}), null);
});

test('定价：没什么可针对本品说的就不出；让利超毛利直接说亏', () => {
  assert.equal(
    pricingNext({price: 23.96, costLines: TABLE, complete: true, marginPct: 21.5}).show,
    false,
    '不给每份档案灌通用建议',
  );
  assert.equal(
    pricingNext({price: 23.96, costLines: TABLE, complete: true, marginPct: 21.5, discountPct: 15}).show,
    true,
  );
  assert.equal(
    pricingNext({price: 23.96, costLines: TABLE, complete: true, marginPct: 21.5, priceVsCategory: 1}).show,
    false,
    '和类目均价一个水平：没什么可针对本品说的',
  );
  assert.equal(
    pricingNext({price: 23.96, costLines: TABLE, complete: true, marginPct: 21.5, priceVsCategory: 1.3}).show,
    true,
    '明显比类目贵',
  );
  assert.equal(
    pricingNext({price: 23.96, costLines: TABLE, complete: true, marginPct: 21.5, priceLocked: true}).show,
    true,
  );
  assert.equal(
    pricingNext({price: 23.96, costLines: TABLE, complete: true, marginPct: 21.5, reviewCount: 12}).show,
    true,
    '评论不足',
  );
  assert.equal(pricingNext({price: 23.96, costLines: TABLE, complete: true, marginPct: 8}).show, true, '毛利很薄');

  const loss = pricingNext({price: 23.96, costLines: TABLE, complete: true, marginPct: 21.5, discountPct: 30});
  assert.equal(loss.lossAfterDiscount, true);
  assert.equal(loss.liftPct, null, '券后就亏：怎么涨都亏，没有"涨多少不亏"这个数');
  assert.ok(loss.check.warnings.some((w) => /这一单是亏的/.test(w)));
  const md = pricingLines(loss, (v) => `$${v}`).join('\n');
  assert.match(md, /让利 30% 后：成交价约 \$16\.77，单件毛利约 \$-\d/);
  assert.match(md, /这一单是亏的/);
  assert.match(md, /读法：券后每件就亏/, '亏的券要把"卖得越多亏得越多"写在旁边');
  assert.match(md, /只算了你给的这一个折扣/, '叠加漏算点要提');
  assert.doesNotMatch(md, /undefined/);

  // 这张券要不亏，销量得涨多少：每件少赚 3.05 ÷ 券后每件 2.09 = 146%（要卖到原来的 2.5 倍）。
  // 建议用券的同时把代价摆出来——不然"优先用券"会被读成"打折没事"
  const coupon = pricingNext({price: 23.96, costLines: TABLE, complete: true, marginPct: 21.5, discountPct: 15});
  assert.equal(coupon.liftPct, 146);
  assert.match(
    pricingLines(coupon, (v) => `$${v}`).join('\n'),
    /每件少赚 \$3\.05；要多卖出来的件把它补回来，销量得涨约 146%（卖到原来的 2\.5 倍）这张券才不亏/,
  );

  // 成本行不全：券后账算不出，照实说
  const incomplete = pricingNext({price: 23.96, costLines: TABLE, complete: false, discountPct: 15});
  assert.equal(incomplete.after, null);
  assert.match(pricingLines(incomplete, (v) => `$${v}`).join('\n'), /成本行不全/);
});

test('定价：没取到类目均价就写判不了，不许说"价格在常规区间内"', () => {
  const r = priceDecision({marginPct: 30});
  assert.ok(r.steps.some((s) => /判不了/.test(s)));
  assert.equal(
    r.steps.some((s) => /常规区间内/.test(s)),
    false,
  );
  const ok = priceDecision({marginPct: 30, priceVsCategory: 1});
  assert.ok(ok.steps.some((s) => /常规区间内/.test(s)));
});

// ---------------------------------------------------------------- 拼装 + 档案渲染

test('四块拼在一起：互不串、没有 undefined', () => {
  const pb = buildPlaybook({
    patent: {riskLevel: 'medium', counts: null},
    restock: restockOf(),
    promo: pricingNext({price: 23.96, costLines: TABLE, complete: true, marginPct: 21.5, discountPct: 15}),
    dimsCm: [33.5, 30, 5],
    weightKg: 1.016,
    stockAgeDays: 200,
  });
  assert.equal(pb.patent.key, 'watch');
  assert.ok(pb.logistics.late);
  assert.equal(pb.inventory.show, true);
  assert.equal(pb.pricing.show, true);
});

const econ = {
  values: {
    cogsInPriceCurrency: 4.72,
    dutyCost: 1.27,
    freightCost: 0.53,
    referralFee: 3.59,
    extraVariableFee: 0,
    fulfillmentFee: 6.51,
    returnCost: 1.1,
    grossProfit: 6.24,
  },
  inputs: {
    price: {value: 23.96, source: 'mcp', basis: 'product.price'},
    cogs: {value: 34, source: 'mcp', basis: '1688 单件'},
    duty: {value: 1.27, source: 'mcp', basis: '27% 分层'},
    freight: {value: 0.53, source: 'config', basis: '计费重 0.84kg'},
    referralPct: {value: 15, source: 'config', basis: 'Home 15%'},
    fulfillment: {value: 6.51, source: 'config', basis: '档位'},
    extraVariablePct: {value: 0, source: 'config', basis: '无'},
    returnRate: {value: 4.6, source: 'mcp', basis: '类目退货率'},
  },
  outputs: {},
};

/** 假的选品适配器：只实现深挖会用到的方法，数据全在内存里 */
function fakeAdapter(over = {}) {
  return {
    platform: 'amazon',
    site: 'US',
    currency: 'USD',
    cacheRoot: mkdtempSync(join(tmp, 'cache-')),
    day: '2026-12-08',
    pageSize: 20,
    caps: {supplyQuote: true, patent: true, signals: false, keywords: false},
    async getProduct() {
      return {
        id: 'B0PLAYBOOK',
        title: 'Quilted Laundry Basket',
        price: 23.96,
        currency: 'USD',
        onlineDate: '2026-07-10',
        reviewCount: 120,
      };
    },
    async getDetail() {
      return {id: 'B0PLAYBOOK', dimsCm: [33.5, 30, 5], weightKg: 1.016, fulfillmentFee: 6.51, sellerName: 'Quilt Co'};
    },
    async getMarket() {
      return {name: 'Laundry Baskets', demand: {avgPrice: 23.96}};
    },
    async quoteSupply() {
      return {
        economics: econ,
        unitBasis: {itemsPerPackage: 2, packageWeightKg: 1.016, quoteBasis: 'piece'},
        landed: {landedCostPerPackage: {lowUsd: 6.52}},
      };
    },
    async getTrend() {
      return [
        {period: '2026-06', sales: 240},
        {period: '2026-07', sales: 300},
        {period: '2026-08', sales: 374},
        {period: '2026-09', sales: 255},
        {period: '2026-10', sales: 268},
      ];
    },
    async searchProducts({page}) {
      return page === 1
        ? [
            {
              raw: {
                asin: 'A1',
                title: 'Quilted Basket',
                price: 20,
                monthly_sales_volume: 200,
                rating_count: 50,
                ratings: 4.4,
              },
            },
          ]
        : [];
    },
    async checkPatent() {
      return {
        riskLevel: 'medium',
        reason: '有命中但法律状态核不了',
        counts: {totalCount: 30, blockingCount: 0, expiredCount: 0, undeterminedCount: 30},
        error: null,
        caveats: [],
      };
    },
    ...over,
  };
}

const OFF = {noSocial: true, variants: false, content: false, useLocal: false};
const run = (options = {}, adapterOver = {}) => {
  startRun({label: 'dive-playbook-test', maxCalls: 30});
  return runDeepDive({
    platform: 'amazon',
    id: 'B0PLAYBOOK',
    adapter: fakeAdapter(adapterOver),
    nodeId: '16412751',
    style: 'quilted',
    keyword: 'quilted basket',
    asOf: '2026-12-08',
    options: {...OFF, ...options},
  });
};

test('深挖档案：专利处置和头程自动接上；清货和让利只在卖家给了信息时才出', async () => {
  const r = await run({budget: 2000});
  assert.deepEqual(r.errors, [], '没有意外调用');
  const md = renderDossierMarkdown(r.dossier);
  assert.match(md, /\*\*所以下一步\*\*：先人工核实命中项的法律状态/, '专利：有命中没核清 → 下一步是人工核实');
  assert.match(md, /\*\*头程怎么走\*\*/);
  assert.match(md, /计费重 1\.02kg：按实重计费/);
  assert.match(md, /运输方式判不了/, '首批没给离上架几天');
  assert.doesNotMatch(md, /压货了怎么办/, '没给库龄 / 售罄率，不谈清货');
  assert.doesNotMatch(md, /定价与让利/, '没给让利力度，也没有可针对本品说的');
  assert.doesNotMatch(md, /定价与让利/, '没给让利力度，也没有可针对本品说的');

  // 加了 --no-patent：判定表里写"没查"，不许写成"未查专利（无命中只代表没查到）"——没查就谈不上无命中
  // （2026-12-08 真跑档案里就是这么自相矛盾地写的）
  const skipped = await run({budget: 2000, noPatent: true});
  const skippedMd = renderDossierMarkdown(skipped.dossier);
  assert.match(
    skippedMd,
    /\| 专利检索无未过期命中 \| 待核 \| 没查专利（没给关键词，或加了 --no-patent）："没查"不等于"没风险" \|/,
  );
  assert.match(skippedMd, /专利这次没查（--no-patent）/);
  assert.doesNotMatch(skippedMd, /未查专利（无命中/);

  // 评论不足是针对本品的话：这时候才出定价这一块
  const few = await run(
    {budget: 2000},
    {
      getProduct: async () => ({
        id: 'B0PLAYBOOK',
        title: 'Quilted Laundry Basket',
        price: 23.96,
        currency: 'USD',
        reviewCount: 12,
      }),
    },
  );
  assert.equal(few.dossier.playbook.pricing.show, true);
  assert.match(renderDossierMarkdown(few.dossier), /评价不足时优先解决评价/);
});

test('深挖档案：给了折扣 → 券后账进成本一节，备货三情景按券后算', async () => {
  const plainRun = await run({budget: 2000});
  const promo = await run({budget: 2000, discountPct: 15});
  const md = renderDossierMarkdown(promo.dossier);
  assert.match(md, /\*\*定价与让利\*\*/);
  assert.match(md, /让利 15% 后：成交价约 \$20\.37，单件毛利约 \$2\.09（占成交价 10\.3%/);
  // 备货三情景：每件挣多少从毛利换成券后（5.14 → 2.09），标签跟着数走
  assert.equal(plainRun.dossier.restock.scenarios.profitBasis, '毛利');
  assert.equal(promo.dossier.restock.scenarios.profitBasis, '券后、毛利');
  const base = plainRun.dossier.restock.scenarios.rows[0];
  const after = promo.dossier.restock.scenarios.rows[0];
  assert.equal(after.sold, base.sold);
  assert.ok(
    Math.abs(after.grossProfit - base.grossProfit * (2.09 / 5.14)) <= 1,
    `券后三情景按 2.09/件算：${after.grossProfit} vs ${base.grossProfit}`,
  );
  assert.ok(after.grossProfit < base.grossProfit);
});

test('深挖档案：给了可售库存 → 头程按能撑的天数倒推；给了库龄 → 出清货归因', async () => {
  const r = await run({budget: 2000, onHand: 80, stockAgeDays: 200, sellThroughPct: 10});
  const md = renderDossierMarkdown(r.dossier);
  assert.match(md, /按当前可售能撑的天数算/);
  assert.match(md, /⚠️ 按「海运普船」补货，到货要 25–45 天，当前可售只能撑 [\d.]+ 天：到货前会断货约/);
  assert.match(md, /\*\*压货了怎么办\*\*/);
  assert.match(md, /库龄 200 天/);
  assert.equal(
    r.dossier.playbook.inventory.diagnosis.hits.some((h) => h.id === 'traffic'),
    true,
  );
  assert.doesNotMatch(md, /undefined|\[object Object\]|\.mjs/);
  // 章节号照旧连续（四块都挂在原有章节里，不另起章节号）
  const nums = [...md.matchAll(/^## ([一二三四五六七八九十]+)、/gm)].map((m) => m[1]);
  const CN = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
  assert.deepEqual(nums, CN.slice(0, nums.length), `章节号要连续：${nums.join(' ')}`);
});

test('深挖档案：专利有有效命中 → 处置顺序五步进档案', async () => {
  const r = await run(
    {budget: 2000},
    {
      checkPatent: async () => ({
        riskLevel: 'high',
        reason: '命中 2 件有效专利',
        counts: {totalCount: 5, blockingCount: 2, expiredCount: 1, undeterminedCount: 2, designCount: 3},
      }),
    },
  );
  const md = renderDossierMarkdown(r.dossier);
  assert.match(md, /\*\*所以下一步\*\*：有 2 条仍在保护期内/);
  assert.match(md, /5\. 把这次命中项写进类目黑名单经验/);
  assert.equal(r.dossier.playbook.patent.steps.length, 5);
});

// ---------------------------------------------------------------- 入口：参数表

test('深挖参数表与程序真实读取一致：登记的都有人读，读了的都登记了', () => {
  const diveDir = fileURLToPath(new URL('../programs/', import.meta.url));
  const diveParts = readdirSync(diveDir).filter((f) => /^dive\.part-\d+\.mjs$/.test(f));
  const src = ['dive.mjs', ...diveParts.sort()]
    .map((f) => readFileSync(join(diveDir, f), 'utf8'))
    .join('\n')
    .split('\n')
    .filter((l) => !/^\s*\/\//.test(l))
    .join('\n');
  const flags = PROGRAMS.dive.flags;
  const read = new Set([
    ...[...src.matchAll(/args\['([a-z-]+)'\]/g)].map((m) => m[1]),
    ...[...src.matchAll(/\bargs\.([a-z]+)\b/g)].map((m) => m[1]),
  ]);
  read.delete('help');
  for (const f of read) assert.ok(flags.includes(f), `dive.mjs 读了 --${f}，但参数表里没登记：从卖家入口传不进去`);
  for (const f of flags)
    assert.ok(new RegExp(`args\\['${f}'\\]|args\\.${f}\\b|'${f}'`).test(src), `参数表登记了 --${f}，dive.mjs 里没人读`);
});

test('卖家入口：深挖的官方销量序列 / 让利这些参数传得进去', () => {
  const a = validateAsk({
    stages: [89],
    params: {id: 'B0PLAYBOOK', 'sales-history': true, 'discount-pct': 15, packages: 150, 'target-profit': 1000},
  });
  assert.ok(a.ok, a.errors.join('；'));
  assert.equal(a.ask.params['discount-pct'], 15);
  const bad = validateAsk({stages: [89], params: {id: 'B0PLAYBOOK', 'no-such-flag': 1}});
  assert.equal(bad.ok, false);
});
