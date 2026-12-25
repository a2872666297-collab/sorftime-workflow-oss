// dive-signals.test.mjs — 深挖测试：平台销量序列、图找同款、买家提问、专利法律状态、变体族与 B 级报价。
import test from 'node:test';
import assert from 'node:assert/strict';
import {econ, fakeAdapter, renderDossierMarkdown, run} from './_dive-helpers.mjs';

test('沃尔玛的父体日销序列（--sales-history，2026-12-09）：适配器一直有这个取数，深挖从没调过；单列一节、写明不可混用', async () => {
  const base = {
    platform: 'walmart',
    caps: {supplyQuote: false, patent: false, signals: false, keywords: false},
    getProduct: async () => ({id: '54289321', title: 'Storage Organizer', price: 19.99, currency: 'USD'}),
    getDetail: async () => ({id: '54289321', weightKg: 1, dimsCm: null, fulfillmentFee: 5}),
  };
  const opts = {salesHistory: true, noSocial: true, manualCost: {cogsUsd: 3, freightUsd: 1, fulfillmentUsd: 5}};
  const extra = {id: '54289321', style: null, keyword: null};
  const seen = [];
  const r = await run(
    fakeAdapter({
      ...base,
      getSalesHistory: async (id) => {
        seen.push(id);
        return {
          monthly: [
            {date: '2026-12-01', sales: 5},
            {date: '2026-12-02', sales: 7},
          ],
          kind: 'daily',
          noData: false,
          limitation: null,
        };
      },
    }),
    opts,
    extra,
  );
  assert.deepEqual(seen, ['54289321']);
  assert.equal(r.officialSales?.platform, 'walmart');
  assert.equal(r.officialSales.latestDaily, 7);
  assert.equal(r.officialSales.latestDailyDate, '2026-12-02');
  assert.equal(r.officialSales.points.length, 2);
  const md = renderDossierMarkdown(r.dossier);
  assert.ok(md.includes('平台披露的销量序列（日销）'), md);
  assert.ok(md.includes('- 最近一日销量：7 件（2026-12-02）；序列 2 条，逐日一条'), md);
  assert.ok(md.includes('不可混用'));
  assert.ok(!md.includes('官方披露销量序列（CLI）'), '沃尔玛这节不是 CLI 出的');
  assert.ok(!r.dossier.caveats.some((c) => c.includes('只有亚马逊有')));
  // 子体商品没有这条序列：这一节不出，写明原因
  const none = await run(
    fakeAdapter({...base, getSalesHistory: async () => ({monthly: [], kind: 'daily', noData: true, limitation: null})}),
    opts,
    extra,
  );
  assert.equal(none.officialSales, null);
  assert.ok(
    none.dossier.caveats.some((c) => c.includes('这个商品没取到平台披露的日销序列')),
    JSON.stringify(none.dossier.caveats),
  );
  assert.ok(!renderDossierMarkdown(none.dossier).includes('平台披露的销量序列'));
});

test('图找同款（--image-similar，2026-12-09）：拿本品主图图搜相似品，档案里单列一节，局面那句话和清单里同款局面是同一套线；默认不跑', async () => {
  const seen = [];
  const rows = [
    {
      asin: 'B0GX1HKZRN',
      brand: 'Quilt Co',
      star: 4.5,
      ratings: 3000,
      price: 23.96,
      listPrice: null,
      title: 'Quilted Laundry Basket',
      image: 'https://img/self',
    },
    {
      asin: 'S1',
      brand: 'Vioranex',
      star: 4,
      ratings: 2,
      price: 109.99,
      listPrice: null,
      title: '3-Tier Wire Shelving Unit',
      image: 'https://img/s1',
    },
    {
      asin: 'S2',
      brand: 'Alpen',
      star: 5,
      ratings: 922,
      price: 35.97,
      listPrice: 39.99,
      title: 'Alpen bin',
      image: null,
    },
    {
      asin: 'S3',
      brand: 'Alpen',
      star: null,
      ratings: null,
      price: null,
      listPrice: null,
      title: 'no data bin',
      image: null,
    },
  ];
  const over = {
    getMainImage: async (id) => {
      seen.push(`main:${id}`);
      return 'https://img/main.jpg';
    },
    getSimilarByImage: async (url) => {
      seen.push(`similar:${url}`);
      return {ok: true, taskId: 137373, status: 0, statusLabel: '完成', rows, reason: null, polls: 3};
    },
  };
  const opts = {imageSimilar: true, noSocial: true, noPatent: true};
  const r = await run(fakeAdapter(over), opts);
  assert.deepEqual(seen, ['main:B0GX1HKZRN', 'similar:https://img/main.jpg']);
  assert.equal(r.imageSimilar.ok, true);
  assert.equal(r.imageSimilar.structure.n, 3, '本品自己不算');
  assert.equal(r.imageSimilar.structure.maxReviews, 922);
  assert.equal(r.imageSimilar.kind.kind, 'settled', '同款最高 922 条评论：有老链接、没到千');
  // 图搜不回月销和上架日期：这几项盘不出来，留空，不当 0
  assert.equal(r.imageSimilar.structure.fresh, null);
  assert.equal(r.imageSimilar.structure.salesSum, null);
  assert.equal(r.imageSimilar.structure.lowReviewSelling, null);
  assert.deepEqual(
    r.imageSimilar.structure.topByReviews.map((x) => x.id),
    ['S2', 'S1'],
    '没有月销，前几名按评论数排；没回评论数的不进前几名',
  );
  const md = renderDossierMarkdown(r.dossier);
  assert.ok(md.includes('图找同款（按主图搜相似品）'), md);
  assert.ok(md.includes('- 相似品 3 个（本品自己不算）；局面：有老链接——同款最高 922 条评论，没到千'), md);
  assert.ok(md.includes('- 最高评论 922 条、中位 462 条；评论不到 200 条的 1 个，另有 1 个没回评论数'), md);
  assert.ok(md.includes('35.97'), md);
  assert.ok(md.includes('- 品牌数 2 个（没写品牌的没算）'), md);
  assert.ok(md.includes('  - S2｜Alpen｜922 条评论｜5 星｜'), md);
  assert.ok(md.includes('35.97｜Alpen bin'), md);
  assert.ok(md.includes('｜3-Tier Wire Shelving Unit｜https://img/s1'), md);
  assert.ok(md.includes('图搜不回上架日期和月销'), md);
  assert.ok(!r.dossier.caveats.some((c) => c.includes('图找同款')), '出了结果就不贴"没出结果"的口径');
  // 默认不跑：没带开关一次都不查
  const off = await run(fakeAdapter(over), {noSocial: true, noPatent: true});
  assert.equal(off.imageSimilar, null);
  assert.equal(seen.length, 2);
  assert.ok(!renderDossierMarkdown(off.dossier).includes('图找同款'));
});

test('图找同款：搜到的只有本品自己 / 没拿到主图 → 算没出结果并写进口径；任务没跑完抛错 → 不出这一节、原因写进口径；别的平台如实写没这接口', async () => {
  const opts = {imageSimilar: true, noSocial: true, noPatent: true};
  const self = {
    asin: 'B0GX1HKZRN',
    brand: 'Quilt Co',
    star: 4.5,
    ratings: 3000,
    price: 23.96,
    title: 'Quilted Laundry Basket',
  };
  const base = {getMainImage: async () => 'https://img/main.jpg'};
  const only = await run(
    fakeAdapter({
      ...base,
      getSimilarByImage: async () => ({ok: true, taskId: 1, rows: [self], reason: null, polls: 1}),
    }),
    opts,
  );
  assert.equal(only.imageSimilar.ok, false);
  assert.ok(
    only.dossier.caveats.some((c) => c === '图找同款没出结果：搜到的只有本品自己，没有别的相似品'),
    JSON.stringify(only.dossier.caveats),
  );
  assert.ok(!renderDossierMarkdown(only.dossier).includes('图找同款（按主图搜相似品）'));

  const noImg = await run(
    fakeAdapter({
      ...base,
      getMainImage: async () => null,
      getSimilarByImage: async () => {
        throw new Error('没主图不该调到这里');
      },
    }),
    opts,
  );
  assert.ok(
    noImg.dossier.caveats.some((c) => c === '图找同款没出结果：没拿到本品主图，图搜没跑'),
    JSON.stringify(noImg.dossier.caveats),
  );
  // 适配器没有这个取数：也写一句，不悄悄空着
  const noMethod = await run(fakeAdapter({getMainImage: async () => 'https://img/main.jpg'}), opts);
  assert.ok(
    noMethod.dossier.caveats.some((c) => c === '图找同款没跑：适配器没有这个取数'),
    JSON.stringify(noMethod.dossier.caveats),
  );

  const slow = await run(
    fakeAdapter({
      ...base,
      getSimilarByImage: async () => {
        throw new Error('图搜任务 5 等了 6 分钟还在采：稍后重跑会重新提交、重新计费');
      },
    }),
    opts,
  );
  assert.equal(slow.imageSimilar, null);
  assert.ok(
    slow.dossier.caveats.some(
      (c) => c === '图找同款没跑成：图搜任务 5 等了 6 分钟还在采：稍后重跑会重新提交、重新计费',
    ),
    JSON.stringify(slow.dossier.caveats),
  );

  const wmt = {
    platform: 'walmart',
    caps: {supplyQuote: false, patent: false, signals: false, keywords: false},
    getProduct: async () => ({id: '54289321', title: 'Storage Organizer', price: 19.99, currency: 'USD'}),
    getDetail: async () => ({id: '54289321', weightKg: 1, dimsCm: null, fulfillmentFee: 5}),
    ...base,
    getSimilarByImage: async () => {
      throw new Error('别的平台不该调到这里');
    },
  };
  const other = await run(
    fakeAdapter(wmt),
    {...opts, manualCost: {cogsUsd: 3, freightUsd: 1, fulfillmentUsd: 5}},
    {id: '54289321', style: null, keyword: null},
  );
  assert.equal(other.imageSimilar, null);
  assert.ok(
    other.dossier.caveats.some((c) => c === '图找同款只有亚马逊做得了（命令行通道的图搜），这个平台没查'),
    JSON.stringify(other.dossier.caveats),
  );
});

const {imageRivalStructure, sameStyleKind} = await import('../audit/same-style.mjs');
test('imageRivalStructure：同一个编号只算一次、本品不算；评论数没回的不进中位数；局面那句话复用清单里同一套线', () => {
  const s = imageRivalStructure(
    [
      {asin: 'SELF', title: 'me', reviewCount: 5000, price: 10},
      {asin: 'A', title: 'a', brand: 'X', reviewCount: 1200, price: 12.005},
      {asin: 'A', title: 'a dup', brand: 'X', reviewCount: 1200, price: 12.005},
      {asin: 'B', title: 'b', reviewCount: null, price: 0},
    ],
    {excludeId: 'SELF'},
  );
  assert.equal(s.n, 2);
  assert.equal(s.maxReviews, 1200);
  assert.equal(s.medianReviews, 1200);
  assert.equal(s.noReviews, 1);
  assert.equal(s.price.count, 1, '价格 0 是没回，不算进价格带');
  assert.equal(s.price.median, 12.01);
  assert.equal(s.brandCount, 1);
  assert.equal(sameStyleKind(s).kind, 'red', '同款里有评论过千的老链接');
  assert.equal(s.lines.barrierHigh, 1000);
  assert.equal(imageRivalStructure([{asin: 'SELF', reviewCount: 9}], {excludeId: 'SELF'}).n, 0);
});

test('买家会问什么（--buyer-questions，2026-12-09）：平台助手收到的提问单列一节，页面固定栏目不算、答案不抄；默认不跑；别的平台如实写没这接口', async () => {
  const seen = [];
  const questions = [
    {
      asin: 'B0GX1HKZRN',
      variationAsin: 'B0GX1HKZRN',
      question: 'Do they come with labels?',
      answer: 'No, they do not.',
      index: 3,
      total: 5,
      boilerplate: false,
    },
    {
      asin: 'B0GX1HKZRN',
      variationAsin: 'B0OTHER',
      question: 'Does it fold flat?',
      answer: 'Yes.',
      index: 4,
      total: 5,
      boilerplate: false,
    },
  ];
  const over = {
    getBuyerQuestions: async (id) => {
      seen.push(id);
      return {
        ok: true,
        taskId: 220911,
        status: null,
        questions,
        boilerplate: [
          {question: 'Compare with similar', boilerplate: true},
          {question: 'Why you might like this', boilerplate: true},
        ],
        total: 5,
        reason: null,
        note: null,
        polls: 2,
      };
    },
  };
  const opts = {buyerQuestions: true, noSocial: true, noPatent: true};
  const r = await run(fakeAdapter(over), opts);
  assert.deepEqual(seen, ['B0GX1HKZRN']);
  assert.equal(r.buyerQuestions.questions.length, 2);
  const md = renderDossierMarkdown(r.dossier);
  assert.ok(md.includes('买家会问什么（平台助手收到的提问）'), md);
  assert.ok(
    md.includes(
      '- 提问 2 条（平台一共 5 条，这次取回 2 条）；另有 2 条是页面固定栏目（Compare with similar / Why you might like this），不算买家的提问',
    ),
    md,
  );
  assert.ok(md.includes('  - Do they come with labels?'), md);
  assert.ok(md.includes('  - [子体 B0OTHER] Does it fold flat?'), md);
  assert.ok(!md.includes('No, they do not.'), '答案是平台用机器写的，不往档案里抄');
  assert.ok(!r.dossier.caveats.some((c) => c.includes('买家会问什么')));

  const off = await run(fakeAdapter(over), {noSocial: true, noPatent: true});
  assert.equal(off.buyerQuestions, null);
  assert.equal(seen.length, 1, '没带开关就不查');
  assert.ok(!renderDossierMarkdown(off.dossier).includes('买家会问什么'));

  const none = await run(
    fakeAdapter({
      ...over,
      getBuyerQuestions: async () => ({
        ok: false,
        taskId: 9,
        status: 0,
        questions: [],
        boilerplate: [],
        total: null,
        reason: '采完了，这个品没有问答',
        note: null,
        polls: 1,
      }),
    }),
    opts,
  );
  assert.ok(
    none.dossier.caveats.some((c) => c === '买家会问什么没采到：采完了，这个品没有问答'),
    JSON.stringify(none.dossier.caveats),
  );
  assert.ok(!renderDossierMarkdown(none.dossier).includes('买家会问什么（平台助手收到的提问）'));

  const wmt = {
    platform: 'walmart',
    caps: {supplyQuote: false, patent: false, signals: false, keywords: false},
    getProduct: async () => ({id: '54289321', title: 'Storage Organizer', price: 19.99, currency: 'USD'}),
    getDetail: async () => ({id: '54289321', weightKg: 1, dimsCm: null, fulfillmentFee: 5}),
    getBuyerQuestions: over.getBuyerQuestions,
  };
  const other = await run(
    fakeAdapter(wmt),
    {...opts, manualCost: {cogsUsd: 3, freightUsd: 1, fulfillmentUsd: 5}},
    {id: '54289321', style: null, keyword: null},
  );
  assert.equal(other.buyerQuestions, null);
  assert.equal(seen.length, 1, '别的平台不调');
  assert.ok(
    other.dossier.caveats.some((c) => c === '买家会问什么只有亚马逊有（命令行通道），这个平台没查'),
    JSON.stringify(other.dossier.caveats),
  );
});

test('专利法律状态（2026-12-10 接）：--patent-legal-lookups 透传给 adapter.checkPatent；不传就保持老行为（只初筛）', async () => {
  const seen = [];
  const spy = async (kw, opts) => {
    seen.push({kw, opts});
    return {riskLevel: 'medium', reason: '命中 30 条', counts: null, error: null, caveats: []};
  };
  await run(fakeAdapter({checkPatent: spy}), {patentLegalLookups: 2});
  const last = seen.at(-1);
  assert.equal(last.kw, 'quilted basket');
  assert.equal(last.opts.statusLookups, 2, '核几件要原样传给适配器');
  assert.equal(last.opts.productTitle, 'Quilted Laundry Basket', '带上商品标题供标题相关性筛选');
  assert.equal(typeof last.opts.relevanceOf, 'function', '带上标题相关性回调');

  const seen2 = [];
  const spy2 = async (kw, opts) => {
    seen2.push({kw, opts});
    return {riskLevel: 'medium', reason: '命中 30 条', counts: null, error: null, caveats: []};
  };
  await run(fakeAdapter({checkPatent: spy2}), {});
  assert.deepEqual(seen2.at(-1), {kw: 'quilted basket', opts: undefined}, '没开就不传第二参——老行为不变');

  const seen3 = [];
  const spy3 = async (kw, opts) => {
    seen3.push({kw, opts});
    return {riskLevel: 'medium', reason: '命中 30 条', counts: null, error: null, caveats: []};
  };
  await run(fakeAdapter({checkPatent: spy3}), {patentLegalLookups: 0});
  assert.deepEqual(seen3.at(-1), {kw: 'quilted basket', opts: undefined}, '0 = 不核，也不传第二参');
});

test('变体族默认采（2026-12-14）：dossier.variants 有条目并进档案；只有 variants:false 才跳过', async () => {
  const on = await run(fakeAdapter(), {noSupply: true, noSocial: true, useLocal: false});
  assert.equal(
    on.dossier.variants?.count,
    6,
    '默认要采 product_variations（12-11 以来真实跑过的亚马逊深挖把 variants 关了，留痕里一条都没有）',
  );
  assert.match(renderDossierMarkdown(on.dossier), /变体族/, '档案里要有「变体族」这一节');
  const off = await run(fakeAdapter(), {noSupply: true, noSocial: true, useLocal: false, variants: false});
  assert.equal(off.dossier.variants ?? null, null, 'variants:false 才跳过变体族');
});

test('深挖（B级报价）：similar-listing 报价不拿代表 offer 去查付费 ali1688_product_variations', async () => {
  const adapter = fakeAdapter({
    async quoteSupply() {
      return {
        economics: econ,
        unitBasis: {itemsPerPackage: 2, packageWeightKg: 1.016, quoteBasis: 'piece', note: '按整包'},
        landed: {landedCostPerPackage: {lowUsd: 6.52}},
        quote: {
          productId: 'rep-offer-1',
          title: '书本造型实木杯垫',
          unitPriceCny: 30,
          priceBasis: 'similar-listing',
          matchReason: 'B 级相似商品挂牌价',
          stockCount: null,
        },
      };
    },
  });
  const res = await run(adapter, {noSocial: true, noPatent: true, useLocal: false});
  assert.equal(res.supply?.variations ?? null, null, 'B 级报价不得触发 ali1688_product_variations 付费调用');
});

test('深挖调 checkPatent 时把商品标题和标题相关性回调传下去（先筛相关再核状态）', async () => {
  let seen = null;
  const adapter = fakeAdapter({
    async checkPatent(keyword, opts) {
      seen = {keyword, opts};
      return {riskLevel: 'low', reason: 'ok', counts: null, error: null, caveats: []};
    },
  });
  await run(adapter, {noSocial: true, noSupply: true, patentLegalLookups: 3});
  assert.equal(seen.keyword, 'quilted basket');
  assert.equal(seen.opts.statusLookups, 3);
  assert.equal(seen.opts.productTitle, 'Quilted Laundry Basket');
  assert.equal(typeof seen.opts.relevanceOf, 'function');
  let offSeen = null;
  const adapterOff = fakeAdapter({
    async checkPatent(keyword, opts) {
      offSeen = {keyword, opts};
      return {riskLevel: 'low', reason: 'ok', counts: null, error: null, caveats: []};
    },
  });
  await run(adapterOff, {noSocial: true, noSupply: true, patentLegalLookups: 3, useLocal: false});
  const off = await offSeen.opts.relevanceOf({
    productTitle: 'Quilted Laundry Basket',
    hits: [{publicationNo: 'US1', title: 'Quilted basket'}],
  });
  assert.deepEqual(off, {applied: false, error: '本地模型已关闭'}, '--no-local 时退回词面口径');
});
