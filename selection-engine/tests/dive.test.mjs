// dive.test.mjs — 单品深挖流程：适配器缺口不补 0，成本行来自单件经济，同款 / 对手 / 专利 / 带货 / 备货各自落位。
// 全程离线（假的 MCP 端点 + 夹具），不发真实请求。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BudgetExceeded,
  assumedLines,
  econ,
  fakeAdapter,
  fixture,
  fromAuthorSearch,
  fromVideoSearch,
  linesFromEconomics,
  manualCostLines,
  renderDossierMarkdown,
  run,
  summarizeAuthors,
  summarizeVideoEvidence,
} from './_dive-helpers.mjs';

const {dimsOf} = await import('../programs/dive.mjs');

test('Listing 内容（Shopee / Walmart）：深挖把 content 接口挂进档案并渲染；--no-content 跳过', async () => {
  const adapter = fakeAdapter({
    platform: 'shopee',
    site: 'SG',
    currency: 'SGD',
    async getListingContent(id) {
      return {
        productId: String(id),
        photoCount: 5,
        photos: [],
        coupon: '10% off',
        shopLocation: 'Singapore',
        attributes: [],
        variantCount: null,
      };
    },
  });
  const r = await run(adapter, {noSupply: true, noSocial: true});
  assert.equal(r.dossier.listingContent.photoCount, 5);
  assert.equal(r.dossier.listingContent.shopLocation, 'Singapore');
  const md = renderDossierMarkdown(r.dossier);
  assert.ok(md.includes('Listing 内容') && md.includes('优惠券'));
  const skip = await run(adapter, {noSupply: true, noSocial: true, content: false});
  assert.equal(skip.dossier.listingContent, null);
  assert.ok(!renderDossierMarkdown(skip.dossier).includes('Listing 内容'));
});

test('Listing 内容（亚马逊，2026-12-08 修）：真实回包映射后进档案，图片数 / A+ 图 / 属性都读得出来，不再写"接口没给可读内容"；同一份内容递给 1688 找货', async () => {
  const {fromProductContent} = await import('../platforms/amazon/product.mjs');
  const {loadFixture} = await import('../platforms/core/capture.mjs');
  let seen = undefined;
  const adapter = fakeAdapter({
    async getListingContent() {
      return fromProductContent(loadFixture('amazon.product_content.B0BC8VSWC7'));
    },
    async quoteSupply(opts) {
      seen = opts;
      return {
        economics: econ,
        unitBasis: {itemsPerPackage: 2, packageWeightKg: 1.016, quoteBasis: 'piece'},
        landed: {landedCostPerPackage: {lowUsd: 6.52}},
      };
    },
  });
  const r = await run(adapter, {noSocial: true});
  assert.equal(r.dossier.listingContent.photoCount, 7);
  const md = renderDossierMarkdown(r.dossier);
  assert.match(md, /图片 7 张；A\+ 图 9 张/);
  assert.match(md, /属性：Brand=Vtopmart/);
  assert.doesNotMatch(md, /接口没给可读内容/);
  // 1688 找货那一步复用这一份（原始字段都在），不再取第二遍
  assert.equal(seen?.content, r.dossier.listingContent);
  assert.equal(seen.content.product_info, loadFixture('amazon.product_content.B0BC8VSWC7').data.product_info);
  // --no-content：档案里没有这一块，也就没有内容可递
  seen = undefined;
  const skip = await run(adapter, {noSocial: true, content: false});
  assert.equal(skip.dossier.listingContent, null);
  assert.equal(seen.content, undefined);
});

test('linesFromEconomics：金额与 source 一一对应，零额外费不塞行；config 的行单独列出', () => {
  const lines = linesFromEconomics(econ);
  assert.equal(lines.goods.usd, 4.72);
  assert.equal(lines.goods.source, 'mcp');
  assert.equal(lines.referral.usd, 3.59);
  assert.equal(lines.referral.pct, 15);
  assert.equal(lines.affiliate, null);
  // 退货预提 = 退款收入（售价×退货率）+ 模型里的处理/不可再售成本
  assert.ok(Math.abs(lines.returns.usd - (23.96 * 0.046 + 1.1)) < 0.001);
  assert.equal(linesFromEconomics(null), null);
  assert.deepEqual(
    assumedLines(lines).map((x) => x.key),
    ['freight', 'referral', 'fulfillment'],
  );
});

test('完整深挖：成本、需求、同款、对手、专利、买家原声、备货都进档案，一步都没失败', async () => {
  const r = await run(fakeAdapter(), {budget: 2000, onHand: 80});
  // 5.14 而不是 6.24：档案从售价起算，退货预提含退款收入（4.6%×23.96）+ 处理成本 1.1
  assert.equal(r.dossier.totals.grossProfit, 5.14);
  assert.equal(r.dossier.unit.itemsPerPackage, 2);
  assert.equal(r.dossier.competition.sameStyleCount, 2);
  assert.equal(r.dossier.traffic.hasAds, false);
  assert.equal(r.dossier.demand.latestFullMonth.period, '2026-10');
  assert.equal(r.dossier.demandEvidence.reviews.negativeSharePct !== undefined, true);
  assert.equal(r.dossier.signals.ads.keywordCount, 12);
  assert.equal(r.dossier.patent.riskLevel, 'medium');
  assert.equal(r.dossier.gate, 'review', '毛利过线，但专利有命中没核清 → 待核，不是通过');
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
  const restock = r.dossier.restock;
  assert.equal(typeof restock.dailySales, 'number');
  assert.ok(restock.qtyFloor && restock.qtyFloor.low <= restock.qtyFloor.high);
  assert.equal(restock.qtyCeiling, Math.floor(2000 / 6.52));
  assert.equal(typeof restock.recommend.qty, 'number');
  assert.equal(restock.lines.status, 'warn', '可售 80 件 ÷ 日均约 9.5 件 ≈ 8 天：不到 14 天，已到断货预警线');
});

test('档案渲染：章节号连续、金额跟币种走、没有 undefined', async () => {
  const r = await run(fakeAdapter(), {budget: 2000});
  const md = renderDossierMarkdown(r.dossier);
  assert.ok(md.includes('| 项目 | 金额 | 来源 | 依据 |') && md.includes('| 货款 | $4.72 |'));
  assert.ok(md.includes('## 一、成本与毛利') && md.includes('## 二、判定'));
  const nums = [...md.matchAll(/^## ([一二三四五六七八九十]+)、/gm)].map((m) => m[1]);
  assert.deepEqual(
    nums,
    ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'],
    `章节号要连续：${nums.join(' ')}`,
  );
  for (const title of [
    '需求口径',
    '需求与痛点证据',
    '同款与对手',
    'Listing 体检',
    '流量与广告',
    '专利',
    '备货与资金计划',
  ])
    assert.ok(md.includes(`、${title}`), `缺章节 ${title}`);
  assert.ok(!md.includes('undefined') && !md.includes('[object Object]'));
});

test('--no-patent：带了这个开关就不查专利（那是深挖里最贵的一次调用），档案里如实写"这次没查"', async () => {
  let asked = 0;
  const base = fakeAdapter({
    checkPatent: async () => {
      asked += 1;
      return {riskLevel: 'medium', reason: '有命中', counts: null, error: null, caveats: []};
    },
  });
  const on = await run(base, {noSocial: true, noSupply: true});
  assert.equal(asked, 1);
  assert.equal(on.dossier.patent.riskLevel, 'medium');
  const off = await run(base, {noSocial: true, noSupply: true, noPatent: true});
  assert.equal(asked, 1, '--no-patent 之后一次都没查');
  assert.equal(off.dossier.patent, null);
  assert.ok(off.dossier.caveats.some((c) => /专利这次没查（--no-patent）/.test(c)));
  assert.equal(off.dossier.playbook.patent.key, 'unsearched');
  assert.ok(off.dossier.checks.find((c) => c.id === 'patent').status === 'unknown', '没查就是待核，不放行');
});

test('适配器某一步失败：记 error、对应块留 null，不拖垮整份档案', async () => {
  const r = await run(
    fakeAdapter({
      searchProducts: async () => {
        throw new Error('额度不够');
      },
    }),
  );
  assert.equal(r.competition, null);
  assert.ok(r.errors.some((e) => e.step === 'searchProducts' && /额度/.test(e.error)));
  assert.ok(r.dossier.checks.some((c) => c.id === 'competition' && c.status === 'unknown'));
});

test('额度用完：后面的步骤直接跳过并记进 skipped，档案照样出（成本行走费率档）', async () => {
  const r = await run(
    fakeAdapter({
      quoteSupply: async () => {
        throw new BudgetExceeded('本次运行已达调用上限');
      },
    }),
  );
  assert.ok(r.skipped.includes('getTrend') && r.skipped.includes('checkPatent'));
  assert.equal(r.demand.ok, false);
  assert.equal(r.dossier.ok, false, '没有 1688 报价就没有货款/头程，档案如实标不完整');
  assert.ok(r.dossier.missing.includes('goods'));
});

test('专利等级进判定：有未过期命中 = 不通过；没查 = 待核', async () => {
  const high = await run(fakeAdapter({checkPatent: async () => ({riskLevel: 'high', reason: '有未过期命中'})}));
  assert.equal(high.dossier.gate, 'fail');
  assert.ok(high.dossier.checks.find((c) => c.id === 'patent').status === 'fail');
  const none = await run(fakeAdapter({caps: {supplyQuote: true, patent: false, signals: false, keywords: true}}));
  assert.equal(none.dossier.patent, null);
  assert.equal(none.dossier.checks.find((c) => c.id === 'patent').status, 'unknown');
});

test('TikTok 带货证据：按商品查推广视频与达人，用真实回包夹具；没有货源报价时成本走手工行', async () => {
  const adapter = fakeAdapter({
    platform: 'tiktok',
    caps: {supplyQuote: true, patent: false, signals: false, keywords: false},
    getProduct: async () => ({
      id: '1732432650496873246',
      title: 'Anti-Slip Squat Pad Set',
      price: 18.19,
      currency: 'USD',
      onlineDate: '2026-06-16',
      buyboxSeller: 'Yechi hot orders',
    }),
    getDetail: async () => ({
      id: '1732432650496873246',
      weightKg: null,
      dimsCm: null,
      fulfillmentFee: null,
      imageUrl: 'https://p16/x.jpg',
    }),
    // 平台不给重量：1688 报价拿得到也算不出到岸成本 → 这里直接当没有报价
    quoteSupply: async () => null,
  });
  const r = await run(
    adapter,
    {videos: true, creators: true, noSocial: true, manualCost: {cogsUsd: 1.5, freightUsd: 0.4, fulfillmentUsd: 4.28}},
    {id: '1732432650496873246', style: null, keyword: null},
  );
  assert.equal(r.content.videos.count, 20);
  assert.ok(r.content.videos.top1ViewShare !== null);
  assert.equal(r.content.creators.count, 4);
  assert.equal(r.content.creators.fansTotal, 23973);
  const md = renderDossierMarkdown(r.dossier);
  assert.ok(md.includes('带货证据（TikTok）') && md.includes('带货达人 4 个'));
  assert.ok(md.includes('| 货款 | $1.5 |') && md.includes('手工给'), '手工成本行标明是手工给的');
});

test('手工成本行：命令行给的优先；没给的用费率档并如实标来源；什么都没有就不塞行', () => {
  const product = {price: 12.63};
  const manual = manualCostLines({platform: 'shopee', site: 'SG', product, overrides: {cogsUsd: 1.5, freightUsd: 0.4}});
  assert.equal(manual.goods.usd, 1.5);
  assert.equal(manual.goods.source, 'config');
  assert.equal(manual.referral.pct, 14.17, 'Shopee SG 佣金 14.17%（已核实）');
  assert.ok(manual.affiliate.pct === 3.27, 'Shopee SG 交易费 3.27%');
  const empty = manualCostLines({platform: 'temu', site: 'US', product, overrides: {}});
  assert.equal(empty.referral, undefined, 'Temu 佣金 unknown：不塞 0%，也不编');
  assert.deepEqual(
    assumedLines(manual).map((x) => x.key),
    ['goods', 'freight'],
  );
});

test('带货达人 / 视频汇总：0 与没采到不可区分的计数归未知，不进合计', () => {
  const {authors} = fromAuthorSearch(fixture('tiktok.author_search.1732432650496873246'));
  const a = summarizeAuthors(authors);
  assert.equal(a.count, 4);
  assert.equal(a.fansKnown, 4);
  assert.equal(a.fansTotal, 23973);
  assert.equal(a.avgRecent15Views, Math.round((241 + 578 + 4100 + 716) / 4));
  const {videos} = fromVideoSearch(fixture('tiktok.video_search.glitter-kit'));
  const v = summarizeVideoEvidence(videos);
  assert.equal(v.count, 20);
  assert.ok(v.top.length <= 5 && v.top[0].views >= v.top.at(-1).views, '最火的在前');
  assert.equal(summarizeVideoEvidence([], {detail: 'No data available.'}).count, 0);
});

test('尺寸参数："33.5,30,5" 三个数才认，缺一个回 null', () => {
  assert.deepEqual(dimsOf('33.5,30,5'), [33.5, 30, 5]);
  assert.deepEqual(dimsOf('33.5 x 30 x 5 cm'), [33.5, 30, 5]);
  assert.equal(dimsOf('33.5,30'), null);
});

test('官方披露销量序列（--sales-history，CLI）：单列一节、写明不可混用；别的平台没这接口就如实标注', async () => {
  const cli = {
    fetchAsinSalesHistory: ({asin}) => {
      assert.equal(asin, 'B0GX1HKZRN');
      return {
        asin,
        points: [
          {date: '2026-11-22', sales: 30, kind: 'weekly'},
          {date: '2026-11-23', sales: 120, kind: 'monthly'},
        ],
        weekly: [{date: '2026-11-22', sales: 30, kind: 'weekly'}],
        monthly: [{date: '2026-11-23', sales: 120, kind: 'monthly'}],
        unknownType: [],
        latestMonthly: 120,
        latestMonthlyDate: '2026-11-23',
        latestWeekly: 30,
        caveat: '官方披露值，与 Sorftime 估算的月销不同口径，不可混用；每行是当日记录的快照，不是当日销量',
      };
    },
  };
  const r = await run(fakeAdapter(), {salesHistory: true, budget: 2000}, {cli});
  assert.equal(r.officialSales.latestMonthly, 120);
  assert.equal(r.dossier.officialSales.latestWeekly, 30);
  const md = renderDossierMarkdown(r.dossier);
  assert.ok(md.includes('官方披露销量序列（CLI）'));
  assert.ok(md.includes('120 件（记录日 2026-11-23）'));
  assert.ok(md.includes('不可混用'));
  const nums = [...md.matchAll(/^## ([一二三四五六七八九十]+)、/gm)].map((m) => m[1]);
  assert.equal(nums.length, 13, `加了变体、官方序列、Listing 体检和同月对比应为 13 节：${nums.join(' ')}`);
  assert.ok(!md.includes('undefined'));

  // 非亚马逊：不给这节，且在"没核到的与口径"里说明为什么没有
  const t = await run(
    fakeAdapter({platform: 'tiktok'}),
    {salesHistory: true, noSocial: true, manualCost: {cogsUsd: 1.5, freightUsd: 0.4, fulfillmentUsd: 4.28}},
    {id: '1732432650496873246', style: null, keyword: null, cli},
  );
  assert.equal(t.officialSales, null);
  assert.ok(t.dossier.caveats.some((c) => c.includes('只有亚马逊有')));
});

test('MCP 月度发布销量（variation_sales_trend）与 CLI 官方序列并列、口径写清', async () => {
  const cli = {
    fetchAsinSalesHistory: ({asin}) => ({
      asin,
      points: [{date: '2026-11-23', sales: 120, kind: 'monthly'}],
      weekly: [],
      monthly: [{date: '2026-11-23', sales: 120, kind: 'monthly'}],
      unknownType: [],
      latestMonthly: 120,
      latestMonthlyDate: '2026-11-23',
      latestWeekly: null,
      caveat: '官方披露值，与 Sorftime 估算的月销不同口径，不可混用',
    }),
  };
  const adapter = fakeAdapter({
    async getVariationSalesTrend() {
      return {
        asin: 'B0GX1HKZRN',
        site: 'US',
        points: [
          {period: '2026-09', sales: 255},
          {period: '2026-10', sales: 268},
        ],
        latest: {period: '2026-10', sales: 268},
      };
    },
  });
  const r = await run(adapter, {salesHistory: true, noSocial: true}, {cli});
  assert.equal(r.dossier.monthlyPublished.latest.sales, 268);
  const md = renderDossierMarkdown(r.dossier);
  assert.ok(md.includes('MCP 月度发布销量（variation_sales_trend）'));
  assert.ok(md.includes('不能相加或互相替代'));
});

test('平台财务测算指令（--financial-instructions）：只回指令框架，档案单列且写明不进算账', async () => {
  const adapter = fakeAdapter({
    async getFinancialInstructions() {
      return {
        tool: 'product_financial_analysis',
        text: '# sorftime 产品财务测算\n用户给一个产品名称，需要完成四件事',
        chars: 40,
      };
    },
  });
  const r = await run(adapter, {
    financialInstructions: true,
    noSocial: true,
    manualCost: {cogsUsd: 1.5, freightUsd: 0.4, fulfillmentUsd: 4.28},
  });
  assert.equal(r.dossier.financialInstructions?.tool, 'product_financial_analysis');
  assert.match(r.dossier.financialInstructions.text, /产品财务测算/);
  const md = renderDossierMarkdown(r.dossier);
  assert.ok(md.includes('平台给的产品财务测算指令'));
  assert.ok(md.includes('不是这个品的账'));
});

test('亚马逊需求序列：product_trend 取不到时用 variation_sales_trend 兜底', async () => {
  const adapter = fakeAdapter({
    async getTrend() {
      return [];
    },
    async getVariationSalesTrend() {
      return {
        points: [
          {period: '2026-09', sales: 100},
          {period: '2026-10', sales: 200},
        ],
        latest: {period: '2026-10', sales: 200},
      };
    },
  });
  const r = await run(adapter, {
    noSocial: true,
    manualCost: {cogsUsd: 1.5, freightUsd: 0.4, fulfillmentUsd: 4.28},
  });
  assert.equal(r.dossier.demand.latestFullMonth.period, '2026-10');
  assert.equal(r.dossier.demand.latestFullMonth.sales, 200);
});

test('非亚马逊深挖：有平台类目报告时单独成节（平台直报的 TopN 窗口口径）', async () => {
  const adapter = fakeAdapter({
    platform: 'shopee',
    site: 'SG',
    currency: 'SGD',
    async getCategoryReport() {
      return {
        platform: 'shopee',
        id: '11011338',
        name: 'Bottles & Tumblers',
        currency: 'SGD',
        demand: {monthlySalesVolume: 36019, avgPrice: 10.59, avgListingDays: 724},
        competition: {top3ProductShare: 16.59, top3SellerShare: 25.64, avgStar: 4.87, avgReviewCount: 1046},
        platformExtras: {
          reportTool: 'shopee_category_report',
          reportWindow: 500,
          topShares: [{sampleCount: 3, productShare: 16.59, sellerShare: 25.64}],
        },
        provenance: {tool: 'shopee_category_report'},
      };
    },
  });
  const r = await run(adapter, {noSupply: true, noSocial: true}, {nodeId: '11011338'});
  assert.equal(r.dossier.categoryReport.id, '11011338');
  const md = renderDossierMarkdown(r.dossier);
  assert.ok(md.includes('平台类目统计（平台直报）'));
  assert.ok(md.includes('Top500'));
  assert.ok(md.includes('Top3 产品份额 16.59%'));
});
