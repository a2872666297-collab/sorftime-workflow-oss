// market.test.mjs — 市场体检七个视角：用真实回包夹具离线走通，看"取到的数落到位、缺的写缺、平台没有的直说没有"。
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv, fakeMcp, fixture} from './_offline.mjs';

const tmp = offlineEnv();
const fx = (name) => () => fixture(name);
fakeMcp((tool, args) => {
  const table = {
    // 亚马逊
    category_search_from_product_name: fx('amazon.category_name_search.kitchen-storage'),
    category_report: fx('amazon.category_report.3744031'),
    category_keywords: fx('amazon.category_keywords.3744031'),
    product_search: fx('amazon.product_search.storage-organizer'),
    category_low_price_search: fx('amazon.category_low_price_search.us'),
    category_low_price_products: fx('amazon.category_low_price_products.us'),
    category_voc: fx('amazon.category_voc.us'),
    category_voc_basedata: fx('amazon.category_voc_basedata.3744031'),
    global_consumer_preference_analysis: fx('amazon.global_consumer_preference_analysis.storage-organizer'),
    product_customers_say: fx('amazon.product_customers_say.B0BC8VSWC7'),
    keyword_detail: fx('amazon.keyword_detail.storage-organizer'),
    keyword_trend: fx('amazon.keyword_trend.storage-organizer'),
    keyword_extends: fx('amazon.keyword_extends.storage-organizer'),
    keyword_search_results: fx('amazon.keyword_search_results.storage-organizer'),
    product_ranking_trend_by_keyword: fx('amazon.product_ranking_trend_by_keyword.B0BC8VSWC7'),
    competitor_product_keywords: fx('amazon.competitor_product_keywords.B0BC8VSWC7'),
    seller_search_from_name: fx('amazon.seller_search_from_name.by-name'),
    seller_detail: fx('amazon.seller_detail.by-id'),
    product_search_from_history: fx('amazon.product_search_from_history.2026-10'),
    patent_search_from_keyword: fx('patent.search_from_keyword.historical'),
    // TikTok
    tiktok_category_search_from_name: fx('tiktok.category_search_from_name.nail-lamp.historical'),
    tiktok_product_search: fx('tiktok.product_search.nail-art'),
    tiktok_product_trend: fx('tiktok.product_trend.glitter-kit-monthly'),
    tiktok_author_search_from_name: fx('tiktok.author_search.1732432650496873246'),
    tiktok_video_search_from_name: fx('tiktok.video_search.glitter-kit'),
    // Walmart
    walmart_keyword_detail: fx('walmart.keyword_detail.yoga-mat'),
    walmart_keyword_extends: fx('walmart.keyword_extends.yoga-mat'),
    walmart_keyword_search_results: fx('walmart.keyword_search_results.yoga-mat'),
    // Shopee
    shopee_keyword_relation_results: fx('shopee.keyword_relation_results.tumbler'),
    shopee_category_search_from_name: fx('shopee.category_search.tumbler'),
    shopee_category_trend: (q) =>
      q?.trend_index === 'MonthlySalesVolume'
        ? fixture('shopee.category_trend.water-bottles')
        : fixture('shopee.category_trend.water-bottles.top3'),
    shopee_product_search: fx('shopee.product_search.water-bottles'),
    // Temu
    temu_shop_request: fx('temu.shop_request.ZHNC'),
    // 社媒
    reddit_post_search: (q) =>
      q?.search_name === 'laundry basket'
        ? fixture('social.reddit_post_search.laundry-basket')
        : fixture('social.reddit_post_search.nail-lamp'),
    quora_question_search: (q) =>
      q?.search_name === 'laundry basket'
        ? fixture('social.quora_question_search.nail-lamp-real')
        : fixture('social.quora_question_search.nail-lamp'),
    // 2026-11-27 新接的接口
    category_name_search: fx('amazon.category_name_search.kitchen'),
    category_search_from_top_node: fx('amazon.category_search_from_top_node.home'),
    search_categories_broadly: fx('amazon.search_categories_broadly.us'),
    keyword_list: fx('amazon.keyword_list.us'),
    keyword_list_from_history: fx('amazon.keyword_list_from_history.us'),
    keyword_search_from_name: fx('amazon.keyword_search_from_name.storage-organizer-real'),
    similar_product_feature: fx('amazon.similar_product_feature.quilted'),
    seller_search: fx('amazon.seller_search.node-3744031'),
    // 2026-11-27 晚补齐：类目树 / 类目 Top100 / 类目月销走势 / 按名搜品 / Shopee 榜与词索引 / Mercado
    category_tree: fx('amazon.category_tree.us'),
    category_products: fx('amazon.category_products.3744031'),
    category_trend: fx('amazon.category_trend.3744031'),
    product_trend: fx('amazon.product_trend.B0BC8VSWC7'),
    product_search_from_name: fx('amazon.product_search_from_name.quilted-laundry-basket'),
    ali1688_category_tree: fx('ali1688.category_tree.18'),
    shopee_category_request: fx('shopee.category_request.11011338'),
    shopee_category_tree: fx('shopee.category_tree.top'),
    shopee_keyword_search: fx('shopee.keyword_search.tumbler'),
    shopee_product_content: fx('shopee.product_content.24279371580'),
    walmart_product_content: fx('walmart.product_content.5582671626'),
    walmart_category_report: fx('walmart.category_report.school-supplies'),
    shopee_category_report: fx('shopee.category_report.bottles-tumblers'),
    temu_category_report: fx('temu.category_report.kitchen-storage'),
    tiktok_category_report: fx('tiktok.category_report.beauty-personal-care'),
    mercado_product_search_from_keyword: fx('mercado.product_search_from_keyword.organizador'),
    reddit_post_request: fx('social.reddit_post_request.t3_1qmbdif'),
    reddit_comment_request: fx('social.reddit_comment_request.t3_1qmbdif'),
    quora_question_request: fx('social.quora_question_request.220876952'),
    quora_answer_request: fx('social.quora_answer_request.220876952'),
    // 收藏夹（写操作，测试里用假响应）
    favorite_keyword: () => 'Favorite succeeded.',
    change_favorite_keyword: () => 'Operation succeeded.',
    get_favorite_keyword: () => ({data: ['storage organizer', 'quilted basket']}),
    get_favorite_keyword_dict: () => ({data: ['core-words', 'long-tail-words']}),
    del_favorite_keyword: () => 'Operation succeeded.',
    shopee_favorite_keyword: () => 'Favorite succeeded.',
    shopee_change_favorite_keyword: () => 'Operation succeeded.',
    shopee_get_favorite_keyword: () => ({data: ['tumbler']}),
    shopee_get_favorite_keyword_dict: () => ({data: ['core-words']}),
    shopee_del_favorite_keyword: () => 'Operation succeeded.',
    walmart_favorite_keyword: () => 'Favorite succeeded.',
    walmart_change_favorite_keyword: () => 'Operation succeeded.',
    walmart_get_favorite_keyword: () => ({data: ['yoga mat']}),
    walmart_get_favorite_keyword_dict: () => ({data: ['core-words']}),
    walmart_del_favorite_keyword: () => 'Operation succeeded.',
  };
  return table[tool]?.(args);
});
const {startRun} = await import('../platforms/core/budget.mjs');
const {createSelectAdapter} = await import('../programs/select/adapters/index.mjs');
const flow = await import('../programs/market/flow.mjs');
const {renderMarket} = await import('../programs/market/report.mjs');

const DAY = '2026-11-27';
const ctxFor = async (platform, site = 'US') => {
  startRun({label: `market-test:${platform}`, maxCalls: 60});
  const adapter = await createSelectAdapter(platform, {site, cacheRoot: mkdtempSync(join(tmp, 'cache-')), day: DAY});
  return flow.context({adapter, cacheRoot: adapter.cacheRoot, day: DAY, asOf: new Date(`${DAY}T00:00:00Z`)});
};

/** tree / mercado 这类直连视角没有选品适配器：给一个只有 platform/site 的壳 */
const directCtx = (platform, site = 'US') => {
  startRun({label: `market-test:${platform}`, maxCalls: 60});
  return flow.context({
    adapter: {platform, site},
    cacheRoot: mkdtempSync(join(tmp, 'cache-')),
    day: DAY,
    asOf: new Date(`${DAY}T00:00:00Z`),
  });
};

test('类目体检（亚马逊）：挑最沾边的可用细分类目，黑名单剔掉的另列；大盘、头部商品、门槛、关键词都落位', async () => {
  const ctx = await ctxFor('amazon');
  const out = await flow.categoryReport(ctx, {term: 'kitchen storage', voice: true});
  // 命中的 5 个里 Food Jars（食品接触）/ Storage Cabinets（大件家具）/ Pantries（食品）被共识黑名单剔掉
  assert.deepEqual(out.excluded.map((x) => x.name).sort(), ['Food Jars & Canisters', 'Pantries', 'Storage Cabinets']);
  assert.ok(out.category && out.category.name === 'Mobile Storage Islands');
  assert.equal(out.market.platform, 'amazon');
  assert.ok(out.market.demand.monthlySalesVolume > 0);
  assert.equal(out.rows.length, 100, '头部商品改用 category_products（类目 Top100）');
  assert.equal(out.competition.ok, true);
  assert.ok(out.keywords.length > 0 && out.keywords.every((k) => 'searchVolume' in k));
  assert.equal(out.voice.length, 3, '头部 3 个品的买家原声');
  assert.ok(out.lowPrice.categories.length > 0, '亚马逊有低价商城口径的类目统计');
  assert.equal(out.lowPriceProducts.products.length, 20, '亚马逊低价商城产品榜（category_low_price_products）');
  assert.ok(out.similar.features.length > 0, '亚马逊有相似品特征分布');
  assert.equal(ctx.errors.length, 0);
  const md = renderMarket({...out, errors: ctx.errors});
  for (const s of [
    '## 一、供需与集中度',
    '## 二、头部商品',
    '## 三、门槛与真空',
    '低价带（亚马逊低价商城口径）',
    '低价商城产品榜（Amazon Haul，第一页）',
    '## 四、类目关键词',
    '## 五、头部商品差评痛点',
    '被共识黑名单剔除的类目',
    '低评高销（评论 ≤200 且月销 ≥300，我们的线）',
    '相似品特征',
  ])
    assert.ok(md.includes(s), `报告缺「${s}」`);
  assert.ok(!md.includes('undefined'));
  // 2026-11-27：market 36 条工作流原先只用 2 个知识文件，报告"只有数没有读法"。这一节补读法。
  assert.ok(md.includes('## 口径与读法（知识层）'), '类目报告要有"这些数该怎么读"一节');
  assert.match(md, /月销口径：整类目统计/, '要说清月销是整类目口径，不是 TopN 窗口');
  assert.match(md, /这个平台里卖家是什么角色/, '要交代平台模式——它决定这些数怎么读');
});

test('类目体检（Shopee/Walmart/Temu/TikTok）：平台直报的 *_category_report 单列，不覆盖适配器大盘', async () => {
  const cases = [
    ['shopee', 'SG', '11011338', 'Home Storage', 500],
    ['walmart', 'US', '1229749_1086045_3421561', 'Shop All School Supplies in School Supplies', 100],
    ['temu', 'US', '1723', 'Kitchen Storage & Organization', 320],
    ['tiktok', 'US', '601450', 'Pet Supplies', 300],
  ];
  for (const [platform, site, id, name, window] of cases) {
    startRun({label: `market-test:${platform}-report`, maxCalls: 20});
    const adapter = {
      platform,
      site,
      caps: {},
      async findMarkets() {
        return [{id, name, direction: 'test'}];
      },
      async getMarket() {
        return null;
      },
      async listBestSellers() {
        return {products: []};
      },
    };
    const ctx = flow.context({
      adapter,
      cacheRoot: mkdtempSync(join(tmp, 'cache-report-')),
      day: DAY,
      asOf: new Date(`${DAY}T00:00:00Z`),
    });
    const out = await flow.categoryReport(ctx, {term: 'test'});
    assert.ok(out.platformReport, `${platform} 没拿到平台类目报告`);
    assert.equal(out.platformReport.platformExtras.reportWindow, window);
    assert.equal(out.platformReport.id, id);
    const md = renderMarket({...out, errors: ctx.errors});
    assert.ok(md.includes('平台类目统计报告（平台直报'), `${platform} 报告缺平台直报一节`);
    assert.ok(!md.includes('undefined'));
  }
});

test('类目体检（亚马逊 --voc / --global-preference）：指令和底数单独挂出，报告不把指令当结论', async () => {
  const ctx = await ctxFor('amazon');
  const out = await flow.categoryReport(ctx, {
    term: 'kitchen storage',
    voc: true,
    globalPreference: true,
    definition: 'home storage and organization products for everyday use',
  });
  assert.ok(out.voc.instruction.chars > 5000);
  assert.equal(out.voc.basedata.products.length, 200);
  assert.ok(out.globalPreference.chars > 50000);
  assert.equal(out.globalPreference.text.includes('{{product_name}}'), false);
  const md = renderMarket({...out, errors: ctx.errors});
  assert.ok(md.includes('## 类目 VOC'));
  assert.ok(md.includes('category_voc_basedata'));
  assert.ok(md.includes('## 跨站消费偏好分析指令'));
  assert.ok(md.includes('不是分析结果'));
});

test('类目体检长文本落盘：VOC 指令/底数、跨站指令另存文件，JSON 只留摘要', async () => {
  const {persistCategoryExtras} = await import('../programs/market.mjs');
  const dir = mkdtempSync(join(tmp, 'extras-'));
  const out = {
    voc: {
      instruction: {tool: 'category_voc', text: 'VOC 指令正文', chars: 7},
      basedata: {
        nodeId: '1',
        site: 'US',
        provenance: {tool: 'category_voc_basedata'},
        products: [
          {
            asin: 'A1',
            title: 'T',
            brand: null,
            price: 1,
            monthlySalesVolume: 2,
            raw: {asin: 'A1'},
          },
        ],
      },
    },
    globalPreference: {
      tool: 'global_consumer_preference_analysis',
      text: '布局指令正文',
      chars: 5,
      substitutions: ['product_name'],
    },
  };
  persistCategoryExtras(out, {outDir: dir, name: 'demo'});
  assert.ok(existsSync(join(dir, 'demo.voc-instructions.md')));
  assert.ok(existsSync(join(dir, 'demo.voc-basedata.json')));
  assert.ok(existsSync(join(dir, 'demo.global-preference.md')));
  assert.equal(out.voc.instructionFile, 'demo.voc-instructions.md');
  assert.equal(out.voc.basedataFile, 'demo.voc-basedata.json');
  assert.equal(out.voc.instruction, undefined);
  assert.equal(out.voc.topProducts[0].asin, 'A1');
  assert.equal(out.globalPreference.file, 'demo.global-preference.md');
  assert.equal(out.globalPreference.text, undefined);
});

test('达人（TikTok）：按达人名搜，排最前的那个再看他的推广视频；别的平台直说没有', async () => {
  const tk = await ctxFor('tiktok');
  const out = await flow.creatorReport(tk, {name: 'Saru_Aryal'});
  assert.equal(out.creators.length, 4);
  assert.equal(out.videos.count, 20);
  const md = renderMarket({...out, errors: tk.errors});
  assert.ok(md.includes('按名字搜到的达人') && md.includes('推广视频') && !md.includes('undefined'));
  const am = await ctxFor('amazon');
  assert.equal((await flow.creatorReport(am, {name: 'x'})).notes[0], '只有 TikTok 有达人接口');
});

test('类目体检：方向词命中的类目全在黑名单里就如实说，不编类目', async () => {
  const ctx = flow.context({
    adapter: {
      platform: 'amazon',
      site: 'US',
      caps: {},
      findMarkets: async () => [
        {id: '1', name: 'Baby Bath Toys'},
        {id: '2', name: 'Kids Water Bottles'},
      ],
    },
    cacheRoot: tmp,
    day: DAY,
    asOf: new Date(`${DAY}T00:00:00Z`),
  });
  const out = await flow.categoryReport(ctx, {term: 'baby bath'});
  assert.equal(out.category, null);
  assert.equal(out.excluded.length, 2);
  assert.match(renderMarket({...out, errors: []}), /全部在共识黑名单里/);
});

test('走势（TikTok）：取商品榜前 N 个逐个拉销量走势，给出近 3 月 vs 前 3 月与拐点', async () => {
  const ctx = await ctxFor('tiktok');
  const out = await flow.trendReport(ctx, {term: 'nail art', top: 2});
  assert.equal(out.category.id, '852112');
  assert.equal(out.items.length, 2);
  assert.equal(out.items[0].points, 8);
  assert.equal(typeof out.items[0].growthPct, 'number');
  const md = renderMarket({...out, errors: ctx.errors});
  assert.ok(md.includes('近 3 月 vs 前 3 月') && !md.includes('undefined'));
});

test('关键词（亚马逊）：搜索量 / 出价 / 转化率 / 走势 / 长尾词 / 搜索结果商品；给了 ASIN 再加排名轨迹与曝光词', async () => {
  const ctx = await ctxFor('amazon');
  const out = await flow.keywordReport(ctx, {keyword: 'storage organizer', asin: 'B0BC8VSWC7'});
  assert.equal(out.detail.keywords.monthlySearchVolume, 54543);
  assert.equal(out.detail.keywords.cpc, 0.45);
  assert.equal(out.trend.searchVolumeTrend.length, 68);
  assert.equal(out.extends.length, 20);
  assert.equal(out.results.length, 20);
  assert.equal(out.ranking.summary.total, 20);
  assert.equal(out.competitorKeywords.rows.length, 20);
  const md = renderMarket({...out, errors: ctx.errors});
  for (const s of [
    '这个词的搜索与广告',
    '这个词下的市场',
    '搜索量走势',
    '相关 / 长尾词',
    '这个词下的商品',
    '排名轨迹',
    '曝光在哪些词下',
  ])
    assert.ok(md.includes(s), `报告缺「${s}」`);
  assert.ok(!md.includes('undefined'));
});

test('关键词（沃尔玛 / Shopee / Temu）：各取各有的，没有的直说没有', async () => {
  const wm = await ctxFor('walmart');
  const w = await flow.keywordReport(wm, {keyword: 'yoga mat'});
  assert.equal(typeof w.detail.monthlySearchVolume, 'number');
  assert.equal(w.detail.cpc, null, '沃尔玛没有出价');
  assert.ok(w.results.length > 0 && w.notes.some((n) => n.includes('没有出价')));
  const sh = await ctxFor('shopee', 'SG');
  const s = await flow.keywordReport(sh, {keyword: 'tumbler'});
  assert.equal(s.results.length, 20);
  assert.equal(s.shopeeKeywords.length, 20, 'Shopee 关键词索引走 shopee_keyword_search');
  assert.ok(s.shopeeKeywords.every((k) => 'searchVolume' in k && 'cpc' in k));
  assert.ok(s.notes.some((n) => n.includes('没有点击与转化率')));
  const te = await ctxFor('temu');
  assert.deepEqual((await flow.keywordReport(te, {keyword: 'x'})).notes, ['temu 没有关键词工具']);
});

test('关键词实时 SERP（--realtime，CLI）：完成任务才出页；还在跑就说还在跑，不拿空页冒充', async () => {
  const done = await ctxFor('amazon');
  done.cli = {
    fetchRealtimeSerp: async ({keyword, maxPolls}) => ({
      keyword,
      taskId: 114027,
      status: 0,
      statusLabel: '完成',
      ok: true,
      polls: 1,
      submitted: false,
      items: [
        ['B0HKSTS7WV', 'https://img', 'Quilted laundry basket', 1, '', '第1页，第1/74位', '', '', 2.7, 3, 1999, 0, ''],
      ],
      rows: [
        {
          asin: 'B0HKSTS7WV',
          image: 'https://img',
          title: 'Quilted laundry basket',
          positionText: '第1页，第1/74位',
          raw: [],
        },
      ],
      reason: null,
      maxPolls,
    }),
  };
  const out = await flow.keywordReport(done, {keyword: 'quilted basket', realtime: true});
  assert.equal(out.realtime.ok, true);
  assert.equal(out.realtime.rows.length, 1);
  const md = renderMarket({...out, errors: done.errors});
  assert.ok(md.includes('实时搜索结果页'));
  assert.ok(md.includes('第1页，第1/74位') && md.includes('B0HKSTS7WV'));
  assert.ok(md.includes('其余列没有表头'), '未经核实的列不许起名');

  const running = await ctxFor('amazon');
  running.cli = {
    fetchRealtimeSerp: async () => ({
      keyword: 'quilted basket',
      taskId: 9,
      status: 99,
      statusLabel: '采集中',
      ok: false,
      items: null,
      rows: null,
      reason: '轮询 3 次仍未完成（还在跑，稍后再查）',
      polls: 3,
      submitted: true,
    }),
  };
  const out2 = await flow.keywordReport(running, {keyword: 'quilted basket', realtime: true});
  const md2 = renderMarket({...out2, errors: running.errors});
  assert.ok(md2.includes('没取到页数据') && md2.includes('不会重复扣费'));
  assert.ok(!md2.includes('| 1 | B0'), '没完成不许编出商品行');

  // 不给 --realtime 就完全不碰 CLI（一条请求都不该发）
  const off = await ctxFor('amazon');
  off.cli = {
    fetchRealtimeSerp: async () => {
      throw new Error('不该被调用');
    },
  };
  assert.equal((await flow.keywordReport(off, {keyword: 'storage organizer'})).realtime, null);
});

test('卖家画像（亚马逊 / Temu / Shopee / Walmart）：按名字搜卖家再看详情；Shopee 只认 shop_id；Walmart 没有工具', async () => {
  const am = await ctxFor('amazon');
  const a = await flow.sellerReport(am, {seller: 'bestbrandsupply'});
  assert.equal(a.matches[0].name, 'bestbrandsupply');
  assert.equal(a.detail.nationality, 'US');
  const md = renderMarket({...a, errors: am.errors});
  assert.ok(md.includes('按名字搜到的卖家') && md.includes('画像') && md.includes('没有店铺漏斗'));
  const te = await ctxFor('temu');
  const t = await flow.sellerReport(te, {seller: 'ZHNC'});
  assert.equal(t.detail.name, 'ZHNC');
  const sh = await ctxFor('shopee', 'SG');
  const s = await flow.sellerReport(sh, {seller: 'My Choice'});
  assert.equal(s.detail, null);
  assert.ok(s.notes[0].includes('shop_id'));
  const wm = await ctxFor('walmart');
  assert.ok((await flow.sellerReport(wm, {seller: 'x'})).notes[0].includes('没有卖家画像工具'));
});

test('社媒旁证：Reddit 没数据就写没数据，不编"没人讨论"；Quora 同理', async () => {
  const ctx = await ctxFor('amazon');
  const out = await flow.socialReport(ctx, {term: 'nail lamp'});
  assert.equal(out.reddit.ok, false);
  const md = renderMarket({...out, errors: []});
  assert.ok(md.includes('Reddit：') && md.includes('Quora：') && md.includes('关键词命中不等于购买需求'));
});

test('合规筛查：专利检索结果 + 类目黑名单；什么都没给就只有黑名单', async () => {
  const ctx = await ctxFor('amazon');
  const out = await flow.complianceReport(ctx, {term: 'baby toys'});
  assert.ok(out.patent.riskLevel);
  assert.ok(out.categoryBlacklist.includes('儿童婴幼儿玩具'));
  assert.equal(out.patent.statusLookup.requested, 0, '默认不查法律状态（按额度计费）');
  const none = await flow.complianceReport(ctx, {});
  assert.equal(none.patent, null);
  const md = renderMarket({...out, errors: []});
  assert.ok(md.includes('专利风险等级') && !md.includes('undefined'));
});

test('今昔对比（只有亚马逊有）：历史月商品榜 vs 现在，分出都在 / 新进 / 掉榜', async () => {
  const ctx = await ctxFor('amazon');
  const out = await flow.historyReport(ctx, {term: 'kitchen storage', month: '2026-10', pages: 1});
  assert.equal(out.category.name, 'Mobile Storage Islands');
  assert.equal(out.then, 20);
  assert.equal(out.now, 20);
  assert.equal(out.kept.length + out.entered.length, 20);
  const md = renderMarket({...out, errors: ctx.errors});
  assert.ok(md.includes('两个榜都在的品') && md.includes('新进榜') && md.includes('掉榜'));
  const tk = await ctxFor('tiktok');
  assert.ok((await flow.historyReport(tk, {term: 'x', month: '2026-10'})).notes[0].includes('只有亚马逊'));
});

test('类目发现（亚马逊）：名字反查 + 顶级节点扫描 + 宽类目扫描', async () => {
  const ctx = await ctxFor('amazon');
  const out = await flow.discoverReport(ctx, {term: 'kitchen', topNode: '1055398'});
  assert.ok(out.name.matches.length > 0, '名字反查应有节点');
  assert.ok(out.top.categories.length > 0, '顶级节点下应有子类目');
  assert.ok(out.broad.categories.length > 0, '宽类目扫描应有结果');
  assert.equal(ctx.errors.length, 0);
  const md = renderMarket({...out, errors: ctx.errors});
  for (const s of ['名字反查到的节点', '顶级节点下的子类目', '宽类目扫描']) assert.ok(md.includes(s), `报告缺「${s}」`);
  assert.ok(!md.includes('undefined'));
});

test('词库（亚马逊）：热词榜 + 历史榜 + 按词搜', async () => {
  const ctx = await ctxFor('amazon');
  const out = await flow.keywordPoolReport(ctx, {seed: 'storage organizer', date: '2026-10-01'});
  assert.ok(out.list.keywords.length > 0);
  assert.ok(out.history.keywords.length > 0);
  assert.ok(out.discovered.keywords.length > 0);
  assert.equal(ctx.errors.length, 0);
  const md = renderMarket({...out, errors: ctx.errors});
  for (const s of ['当前热词榜', '历史热词榜', '按词搜出来的词']) assert.ok(md.includes(s), `报告缺「${s}」`);
  assert.ok(!md.includes('undefined'));
});

test('社会旁证 --deep：最热帖子的正文/评论 + 问题的回答', async () => {
  const ctx = await ctxFor('amazon');
  const out = await flow.socialReport(ctx, {term: 'laundry basket', deep: true});
  assert.equal(out.reddit.ok, true);
  assert.ok(out.redditDetails.length > 0, '应拉到帖子正文/评论');
  assert.ok(out.quoraDetails.length > 0, '应拉到问题回答');
  const md = renderMarket({...out, errors: ctx.errors});
  assert.ok(md.includes('帖子正文与评论') && md.includes('问题正文与回答'));
});

test('卖家 --node：扫类目下的卖家', async () => {
  const ctx = await ctxFor('amazon');
  const out = await flow.sellerReport(ctx, {node: '3744031'});
  assert.ok(out.byNode.length > 0);
  const md = renderMarket({...out, errors: ctx.errors});
  assert.ok(md.includes('节点 3744031 下的卖家'));
});

test('收藏夹（会改账号）：list / add / del 三个动作走对应工具，三平台各自可用', async () => {
  const ctx = await ctxFor('amazon');
  const list = await flow.favoritesReport(ctx, {action: 'list'});
  assert.deepEqual(list.dicts.data, ['core-words', 'long-tail-words']);
  assert.equal(list.items.data.length, 2);
  const add = await flow.favoritesReport(ctx, {action: 'add', keywords: ['kw1', 'kw2'], dict: 'core-words'});
  assert.equal(add.results.filter((r) => r.ok).length, 2);
  const del = await flow.favoritesReport(ctx, {action: 'del', keywords: ['kw1']});
  assert.equal(del.results[0].ok, true);
  const md = renderMarket({...add, errors: ctx.errors});
  assert.ok(md.includes('add 结果') && md.includes('会改 Sorftime 账号'));

  const sh = await ctxFor('shopee', 'SG');
  const shList = await flow.favoritesReport(sh, {action: 'list'});
  assert.deepEqual(shList.items.data, ['tumbler']);
  const wm = await ctxFor('walmart');
  const wmAdd = await flow.favoritesReport(wm, {action: 'add', keywords: ['yoga mat']});
  assert.equal(wmAdd.results[0].ok, true);
  // 没有收藏夹的平台直说没有
  const tk = await ctxFor('tiktok');
  const none = await flow.favoritesReport(tk, {action: 'list'});
  assert.ok(none.notes[0].includes('只有 Amazon / Shopee / Walmart'));
});

test('类目树：亚马逊 category_tree 全树 / 1688 子类目 / Shopee 一二级', async () => {
  const am = directCtx('amazon');
  const a = await flow.treeReport(am, {});
  assert.equal(a.source, 'category_tree');
  assert.ok(a.categories.length > 10);
  assert.ok(a.categories.every((c) => c.id && Array.isArray(c.children)));
  const md = renderMarket({...a, errors: am.errors});
  assert.ok(md.includes('类目树') && md.includes('二级类目') && !md.includes('undefined'));

  const ali = directCtx('ali1688', 'CN');
  const b = await flow.treeReport(ali, {node: '18'});
  assert.equal(b.source, 'ali1688_category_tree');
  assert.ok(b.categories.length > 0 && b.categories.every((c) => c.id));
  assert.ok(renderMarket({...b, errors: ali.errors}).includes('采购侧分类'));

  const sh = directCtx('shopee', 'SG');
  const c = await flow.treeReport(sh, {});
  assert.equal(c.source, 'shopee_category_tree');
  assert.ok(c.categories.length > 0);
});

test('Mercado：按词搜商品，累计销量不是月销，报告里明说口径', async () => {
  const ctx = directCtx('mercado', 'BR');
  const out = await flow.mercadoReport(ctx, {keyword: 'organizador'});
  assert.equal(out.rows.length, 20);
  assert.ok(out.rows.every((r) => r.id && r.title));
  assert.ok(out.rows.every((r) => typeof r.cumulativeSales === 'number'));
  const md = renderMarket({...out, errors: ctx.errors});
  assert.ok(md.includes('累计销量') && md.includes('不是月销') && !md.includes('undefined'));
});

test('走势（亚马逊）：先出类目大盘 category_trend，再逐个拉头部商品走势', async () => {
  const ctx = await ctxFor('amazon');
  const out = await flow.trendReport(ctx, {term: 'kitchen storage', top: 2});
  assert.ok(out.categoryTrend?.points.length >= 12, '类目月销走势走 category_trend');
  assert.equal(out.items.length, 2);
  const md = renderMarket({...out, errors: ctx.errors});
  assert.ok(md.includes('类目大盘月销走势') && md.includes('近 3 个完整月 vs 前 3 个完整月'));
});

test('Shopee 类目榜：listBestSellers 先走 category_request（Top 榜），失败才退回 product_search', async () => {
  const ctx = await ctxFor('shopee', 'SG');
  const res = await ctx.adapter.listBestSellers({nodeId: '11011338', page: 1});
  assert.equal(res.products.length, 20);
  assert.equal(res.products[0].id, '47008281040', '商品 ID 来自 category_request 回包');
  assert.ok(res.products[0].salesMonthly > 0);
});

test('盘同款按名搜：没有节点时先走 product_search_from_name（比 keyword 准）', async () => {
  const ctx = await ctxFor('amazon');
  const list = await ctx.adapter.searchProducts({keyword: 'quilted laundry basket'});
  assert.equal(list.length, 20);
  assert.ok(list[0].title && list[0].salesMonthly > 0);
});

test('监控视角（只读）：列任务；给 taskId 取批次和明细；只调查询接口，不订阅不删除', async () => {
  const calls = [];
  const fakeCli = async (endpoint, params) => {
    calls.push([endpoint, params]);
    if (endpoint === 'KeywordTasks') return {Code: 0, Data: [{TaskId: 1, Keyword: 'jump rope', Status: 1}]};
    if (endpoint === 'KeywordBatchScheduleList') return {Code: 0, Data: ['202612081000:batch1:1:202612081005']};
    if (endpoint === 'KeywordBatchScheduleDetail')
      return {Code: 0, Data: ['B0X,img,title,0,,3,page1,,4.5,10,1599,0,seller,s1,fba,0,brand,1,1,batch1']};
    throw new Error(`unexpected ${endpoint}`);
  };
  const keyword = await flow.monitoringReport({}, {family: 'keyword', taskId: 1, cli: fakeCli});
  assert.equal(keyword.tasks.length, 1);
  assert.equal(keyword.batches.length, 1);
  assert.equal(keyword.detail.rows, 1);
  const md = renderMarket({...keyword, errors: []});
  assert.ok(md.includes('Amazon 监控') && md.includes('明细 1 行'));

  const sellerCalls = [];
  const sellerCli = async (endpoint, params) => {
    sellerCalls.push([endpoint, params]);
    if (endpoint === 'ProductSellerTasks') return {Code: 0, Data: [{TaskId: 9, Asin: 'B0X'}]};
    if (endpoint === 'ProductSellerTaskScheduleList') return {Code: 0, Data: ['202612081000:batch9']};
    if (endpoint === 'ProductSellerTaskScheduleDetail') return {Code: 0, Data: ['B0X,4,seller,26.99']};
    throw new Error(`unexpected ${endpoint}`);
  };
  const seller = await flow.monitoringReport({}, {family: 'seller', taskId: 9, cli: sellerCli});
  assert.equal(seller.detail.rows, 1);
  for (const [e] of [...calls, ...sellerCalls]) assert.ok(!/Subscription|Update|Delete/.test(e), `只读视角不许调 ${e}`);
});

test('监控视角：榜单监控按节点查数据；接口回 code 10 时不编数，照实写原因', async () => {
  const fakeCli = async (endpoint) => {
    if (endpoint === 'BestSellerListTask')
      return {Code: 0, Data: [['3744031', '5', '580', '100', '1', '2026-12-08', '']]};
    if (endpoint === 'BestSellerListDataCollect') return {Code: 10, Data: null, Message: 'Invalid request parameter'};
    throw new Error(`unexpected ${endpoint}`);
  };
  const out = await flow.monitoringReport({}, {family: 'bestseller', nodeId: '3744031', cli: fakeCli});
  assert.equal(out.tasks.length, 1);
  assert.equal(out.detail.rows, 0);
  assert.ok(out.notes.some((n) => n.includes('code 10')));
});

test('全球消费者偏好：--sites 解析支持默认、混合平台和去重；不收不支持的平台', () => {
  assert.deepEqual(
    flow.parsePreferenceSites(null, 'amazon').map((x) => `${x.platform}:${x.site}`),
    ['amazon:US', 'amazon:GB', 'amazon:DE', 'amazon:JP', 'amazon:FR'],
  );
  assert.deepEqual(
    flow.parsePreferenceSites('US,GB,amazon:US,shopee:MY').map((x) => `${x.platform}:${x.site}`),
    ['amazon:US', 'amazon:GB', 'shopee:MY'],
  );
  assert.throws(() => flow.parsePreferenceSites('walmart:US', 'amazon'), /只支持/);
});

test('全球消费者偏好：逐站取类目/头部商品/买家原声/关键词，报告出跨站证据且不混口径', async () => {
  const ctx = await ctxFor('amazon');
  const out = await flow.preferenceReport(ctx, {
    term: 'kitchen storage',
    definition: 'home kitchen storage and organization',
    sites: 'US,GB',
  });
  assert.equal(out.sites.length, 2);
  assert.ok(out.sites.every((s) => s.category && s.market && s.voice?.length));
  assert.ok(out.sites[0].voiceSummary.positive.length > 0);
  assert.equal(out.summary.length, 2);
  assert.ok(out.summary.every((x) => x.category && x.positiveTopics.length > 0));
  assert.ok(out.globalPreference?.chars > 0, '官方分析指令要取回来');
  const md = renderMarket({...out, platform: 'amazon', site: 'US', errors: ctx.errors});
  assert.ok(md.includes('跨站证据总表'));
  assert.ok(md.includes('买家原声'));
  assert.ok(md.includes('官方分析指令'));
  assert.ok(md.includes('下一步'));
  assert.ok(!md.includes('undefined'));
});

test('全球消费者偏好：可以和 Shopee 站点混跑；每家单独标平台和窗口', async () => {
  const ctx = await ctxFor('amazon');
  const out = await flow.preferenceReport(ctx, {
    term: 'storage',
    definition: 'home storage and organization for everyday use',
    sites: 'US,shopee:SG',
  });
  assert.equal(out.sites.length, 2);
  assert.equal(out.sites[1].platform, 'shopee');
  assert.ok(out.sites[1].category, 'Shopee 要能定位到类目');
  assert.ok(out.sites[1].platformReport, 'Shopee 平台直报要取到');
  const md = renderMarket({...out, platform: 'amazon', site: 'US', errors: ctx.errors});
  assert.ok(md.includes('shopee SG'));
});
