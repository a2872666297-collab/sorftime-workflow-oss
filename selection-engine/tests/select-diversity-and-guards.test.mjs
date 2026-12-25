// select-diversity-and-guards.test.mjs — 2026-12-03 实跑 7 项结构问题修复的离线回归测试
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

const tmp = offlineEnv();
const {blacklistReasons} = await import('../programs/select/category-rules.mjs');
const {productVetoReasons} = await import('../programs/select/product-rules.mjs');
const {isKnownBrand} = await import('../knowledge/known-brands.mjs');
const {canonicalProductType, pickViable, narrowMarket, DIRECTION_DOMAINS, NARROW} =
  await import('../programs/select/rules.mjs');
const {fromCategoryReport} = await import('../platforms/amazon/market.mjs');
const {fromCategorySearchRow} = await import('../platforms/amazon/catalog.mjs');
const {SAFE_AMAZON_TOP_NODES} = await import('../programs/select/adapters/amazon.mjs');
const {categoryScreen, categoryScreenInput} = await import('../local/tasks.mjs');
const {
  mergeMarketSeed,
  interleaveMarketsByDirection,
  discoveryPreFilter,
  stageTopNodeMarkets,
  looksHeavyOrBulkyTitle,
  scanDecision,
  runFlow,
} = await import('../programs/select/flow.mjs');
const {buildOnePage} = await import('../programs/select/one-page.mjs');
const {renderMd} = await import('../programs/select/report.mjs');
const {startRun} = await import('../platforms/core/budget.mjs');
const {getActiveTrace, finishTrace} = await import('../runtime/trace.mjs');

test('黑名单并列豁免修补：Utensils & Holders 必须被挡，Tool Cases & Boxes / Shoe Racks 照常放行', () => {
  assert.ok(blacklistReasons('Utensils & Holders').includes('食品接触餐具炊具'), '餐具+架子并列不能豁免餐具本体');
  assert.ok(blacklistReasons('Nozzles').includes('型号适配电子配件'), '高压水枪接口喷头属强适配配件');
  assert.ok(blacklistReasons('Lances & Wands').includes('型号适配电子配件'));
  assert.ok(blacklistReasons('Seat Liners').includes('型号适配电子配件'));
  assert.ok(blacklistReasons('Thermometers').includes('保健品补充剂药品'));
  assert.ok(blacklistReasons('Surveillance Camera Lenses').includes('带电电池照明电子'));

  // 正经收纳不能被误杀
  assert.deepEqual(blacklistReasons('Tool Cases & Boxes'), []);
  assert.deepEqual(blacklistReasons('Shoe Racks'), []);
  assert.deepEqual(blacklistReasons('Shower Caddies'), []);
  assert.deepEqual(blacklistReasons('Desk Organizers & Accessories'), []);
  assert.deepEqual(blacklistReasons('Spice Racks & Holders'), []);
});

test('品级医疗疾病词、入口餐具与大牌守卫：拦截帕金森防抖勺与凯驰/Vive，不误杀刀叉收纳盒', () => {
  const spoon =
    'Holotap Adaptive Utensils for Hand Tremors, Elderly 270° Adjustable Weighted Silverware for Parkinsons & Arthritis';
  const veto = productVetoReasons(spoon);
  assert.ok(veto.includes('医疗疾病辅助器械'), `应拦截医疗疾病词：${veto}`);
  assert.ok(veto.includes('食品接触餐具'), `应拦截入口餐具本体：${veto}`);

  // 刀叉收纳盒/餐具架卖的是收纳件，不能误杀
  assert.deepEqual(
    productVetoReasons('Expandable Silverware Organizer Tray for Kitchen Drawer, Bamboo Utensil Holder'),
    [],
  );

  // 大牌识别（含重音符号归一化）
  assert.equal(isKnownBrand('Kärcher'), true);
  assert.equal(isKnownBrand('Karcher'), true);
  assert.equal(isKnownBrand('Vive'), true);
  assert.equal(isKnownBrand('MTM Hydro'), true);
  assert.equal(isKnownBrand('KAMANINA'), false, '普通白牌壳品牌不能误杀');
});

test('同质品词干去重：近义换词（adaptive/weighted/set）合并成同一种型，防单类目同款霸屏', () => {
  assert.equal(canonicalProductType('adaptive utensils'), 'utensil');
  assert.equal(canonicalProductType('weighted utensils'), 'utensil');
  assert.equal(canonicalProductType('adaptive utensil set'), 'utensil');
  assert.notEqual(canonicalProductType('drawer organizer'), canonicalProductType('spice rack'));

  const rows = [
    {verdict: '可做', row: {id: 'A1', tag: {productType: 'adaptive utensils'}}},
    {verdict: '可做', row: {id: 'A2', tag: {productType: 'weighted utensils'}}},
    {verdict: '可做', row: {id: 'A3', tag: {productType: 'adaptive utensil set'}}},
    {verdict: '可做', row: {id: 'A4', tag: {productType: 'bamboo adaptive utensils pack'}}},
    {verdict: '可做', row: {id: 'B1', tag: {productType: 'drawer divider'}}},
  ];
  const picked = pickViable(rows, {count: 5, maxPerType: 2});
  assert.deepEqual(
    picked.map((x) => x.row.id),
    ['A1', 'A2', 'B1'],
    '同类勺子换 4 个英文名也最多只留 2 个',
  );
});

test('mergeMarketSeed 与 interleaveMarketsByDirection：保留发现层真值不盖空，且跨方向交错选市场', () => {
  const merged = mergeMarketSeed(
    {
      id: '100',
      name: 'Desk Organizers',
      demand: {monthlySalesVolume: 20000, avgPrice: 24},
      competition: {top3BrandShare: 28, chinaSellerShare: null, newProduct3mShare: null, avgReviewCount: null},
      quality: {returnRate: 4.1},
    },
    {
      id: '100',
      name: 'Desk Organizers',
      direction: 'desk organizer',
      competition: {top3BrandShare: 30, chinaSellerShare: 62, newProduct3mShare: 18, avgReviewCount: 210},
    },
  );
  assert.equal(merged.competition.top3BrandShare, 28, '保留大盘已有真值不覆盖');
  assert.equal(merged.competition.chinaSellerShare, 62, '保留发现层中国卖家占比');
  assert.equal(merged.competition.newProduct3mShare, 18, '保留发现层新品占比');
  assert.equal(merged.competition.avgReviewCount, 210, '保留发现层平均评论');

  const mixed = interleaveMarketsByDirection([
    {rec: {id: '1', direction: 'home'}},
    {rec: {id: '2', direction: 'home'}},
    {rec: {id: '3', direction: 'pet'}},
    {rec: {id: '4', direction: 'pet'}},
    {rec: {id: '5', direction: 'outdoor'}},
  ]);
  assert.deepEqual(
    mixed.slice(0, 3).map((x) => x.rec.direction),
    ['home', 'pet', 'outdoor'],
    '前 3 个必跨不同方向',
  );
});

test('端到端：全站直筛被先验市场打空后动态跨行业补货，出到跨类目可做品 + 触发普通初筛专利初筛 + 报告口径准确', async () => {
  startRun({label: 'diversity-e2e', maxCalls: 80});
  const traceSess = getActiveTrace();
  assert.equal(traceSess.persist, true, '非 dryRun 启动默认开启 Trace 落盘');
  assert.ok(traceSess.file && existsSync(traceSess.file), 'Trace 文件立即落盘到隔离目录');

  const findCalls = [];
  const patentKeywordsSeen = [];
  const steadyPoints = Array.from({length: 12}, (_, i) => ({
    period: `2026-${String(i + 1).padStart(2, '0')}`,
    value: 20000 + i * 300,
  }));

  const adapter = {
    platform: 'amazon',
    site: 'US',
    currency: 'USD',
    pageSize: 20,
    salesPaging: 'paged',
    labels: {id: 'ASIN', fulfillment: 'FBA', currency: '$'},
    caps: {
      opportunityBoard: false,
      bestSellers: true,
      keywords: true,
      keywordCpc: true,
      adData: true,
      fulfillmentShare: true,
      productFacts: true,
      categoryTrend: true,
      chinaSeller: true,
      ownedShare: true,
      seasonFlag: true,
      subCategoryRank: true,
    },
    async discoverMarkets({page}) {
      if (page > 1) return [];
      // 模拟全站直筛：1 个孤立泛名、1 个中国卖家 >90%、1 个高退货类目（进先验后被毙），迫使动态补货
      return [
        {id: '1', name: 'Stands', competition: {chinaSellerShare: 50}},
        {id: '2', name: 'Balcony Nets', competition: {chinaSellerShare: 92}},
        {
          id: '3',
          name: 'High Return Boxes',
          demand: {avgPrice: 25, monthlySalesVolume: 15000},
          competition: {chinaSellerShare: 45, newProduct3mShare: 15, avgReviewCount: 150},
        },
        {
          id: '4',
          name: 'Desk Organizers',
          demand: {avgPrice: 26, monthlySalesVolume: 20000},
          competition: {chinaSellerShare: 55, newProduct3mShare: 16, avgReviewCount: 180},
        },
      ];
    },
    async findMarkets({word}) {
      findCalls.push(word);
      const map = {
        'pet bowls': [
          {
            id: '101',
            name: 'Pet Feeding Mats',
            demand: {avgPrice: 22, monthlySalesVolume: 18000},
            competition: {chinaSellerShare: 48, newProduct3mShare: 14, avgReviewCount: 140},
          },
        ],
        'camping storage': [
          {
            id: '102',
            name: 'Camping Storage Organizers',
            demand: {avgPrice: 28, monthlySalesVolume: 16000},
            competition: {chinaSellerShare: 42, newProduct3mShare: 18, avgReviewCount: 120},
          },
        ],
        'garden tools': [
          {
            id: '103',
            name: 'Plant Hangers & Racks',
            demand: {avgPrice: 24, monthlySalesVolume: 17000},
            competition: {chinaSellerShare: 40, newProduct3mShare: 15, avgReviewCount: 130},
          },
        ],
      };
      return map[word] ?? [];
    },
    async getMarket(rec) {
      return {
        id: String(rec.id),
        name: rec.name,
        demand: {avgPrice: 25, monthlySalesVolume: 20000},
        competition: {
          top3BrandShare: 25,
          top3ProductShare: 22,
          amazonOwnedShare: 2,
          chinaSellerShare: null,
          newProduct3mShare: null,
          avgReviewCount: null,
        },
        quality: {returnRate: String(rec.id) === '3' ? 14.5 : 3.8},
      };
    },
    async getCategoryTrend() {
      return {points: steadyPoints};
    },
    async listKeywords(nodeId) {
      const kw =
        {4: 'desk organizer', 101: 'pet bowl mat', 102: 'camping organizer', 103: 'plant hanger'}[String(nodeId)] ??
        'storage organizer';
      return [{keyword: kw, searchVolume: 18000, cpc: 0.55, purchaseCvr: 14}];
    },
    async listBestSellers({nodeId, page}) {
      if (page > 1) return {products: [], pageCount: 1};
      const nameById = {
        4: 'Desk Organizers',
        101: 'Pet Feeding Mats',
        102: 'Camping Storage Organizers',
        103: 'Plant Hangers & Racks',
      };
      const nm = nameById[String(nodeId)] ?? 'Storage Organizers';
      return {
        pageCount: 1,
        products: [1, 2].map((k) => ({
          id: `B0N${nodeId}P${k}`,
          title: `Bamboo ${nm} Rack Holder Style ${k}`,
          price: 24.99,
          salesMonthly: 260,
          salesYearly: 3000,
          reviewCount: 40,
          star: 4.6,
          onlineDate: '2026-03-01',
          subCategories: [{name: nm, nodeId: String(nodeId), rankInSub: 130 + k}],
        })),
      };
    },
    async getDetail(id) {
      return {id, weightKg: 0.42, fulfillmentFee: 4.8, platformFulfilled: true, sellerCountry: 'CN'};
    },
  };

  const outDir = join(tmp, 'diversity-e2e-out');
  mkdirSync(outDir, {recursive: true});
  const rep = await runFlow(outDir, {
    now: new Date('2026-12-03T08:00:00Z'),
    adapter,
    useLocal: false,
    meta: {creditBefore: 6000, creditAfter: 5970},
    settings: {
      preset: 'selection-low-barrier',
      platform: 'amazon',
      site: 'US',
      usingDefaultDirections: true,
      directions: ['pet bowls', 'camping storage', 'garden tools'],
      markets: 3,
      perMarket: 4,
      maxPerType: 2,
      source: 'sales',
      salesPages: 1,
      namesPerMarket: 1,
      pagesPerName: 1,
      adShareMax: 0.5,
      deep: 0,
      patentScreen: true,
      patentScreenFetch: async (url) => {
        patentKeywordsSeen.push(url);
        return {
          ok: true,
          status: 200,
          headers: new Headers({'content-type': 'application/json'}),
          async json() {
            return {results: {total_num_results: 2, cluster: []}};
          },
        };
      },
      product: {
        ...NARROW.product,
        priceMin: 18,
        priceMax: 55,
        reviewMax: 150,
        fulfillmentShareMax: 0.25,
        weightKgMax: 1,
      },
      market: {...NARROW.market, priceMin: 18, priceMax: 55},
    },
  });
  finishTrace('completed');

  assert.ok(findCalls.length >= 2, `应触发跨行业补货，实际 findMarkets 调用：${findCalls}`);
  const viableMarkets = new Set(rep.picklist.filter((x) => x.verdict === '可做').map((x) => x.market));
  assert.ok(viableMarkets.size >= 3, `应跨至少 3 个不同健康类目出货，实际：${[...viableMarkets]}`);
  assert.ok(
    patentKeywordsSeen.length >= 3,
    `普通初筛（deep=0）也应执行免费专利初筛，实际查词数：${patentKeywordsSeen.length}`,
  );

  const md = renderMd(rep);
  assert.match(md, /全站蓝海直筛 1 页/, '口径段应如实写全站蓝海直筛而非印 60 个方向词');
  const one = buildOnePage({report: rep, stats: {calls: 20}, day: '2026-12-03', creditsEstimate: 120});
  assert.match(one, /实扣 \*\*30\*\* 积分/, '一页结论应优先报实扣积分');
  assert.match(one, /用 `dive` 做单品深挖/, '没开深挖分档时下一步不能误写“按主力档下单”');
});

test('数据地基：低自营/低退货不被 pct() 放大 100 倍，platformPeakSeason 透传且“均衡”不算季节品', () => {
  const rep = fromCategoryReport({
    data: {
      node_id: '85969011',
      category_name: 'Shower Caddies',
      category_products_price: [25, 10, 60, 8, 25, 2],
      top100_monthly_sales_volume: 45000,
      top100_monthly_sales_amount: 1125000,
      top3_product_sales_volume_share: 18.5,
      top3_brand_sales_volume_share: 22.1,
      top3_seller_sales_volume_share: 19.2,
      amazon_owned_sales_volume_share: 0.71,
      return_rate: 0.27,
      conversion_rate: 0,
      order_rate: '',
    },
  });
  assert.equal(rep.competition.amazonOwnedShare, 0.71, '0.71% 自营绝不能被放大成 71%');
  assert.equal(rep.quality.returnRate, 0.27, '0.27% 退货率绝不能被放大成 27%');

  const seed = fromCategorySearchRow({
    node_id: '85969011',
    category_name: 'Shower Caddies',
    top100_monthly_sales_volume: '45000',
    average_price: '25.00',
    top3_product_sales_share: '18.50%',
    top3_brand_sales_share: '22.10%',
    china_seller_share: '55.00%',
    amazon_owned_sales_share: '0.73%',
    new_product_3m_sales_share: '12.50%',
    average_review_count: '240',
    peak_season: '均衡',
  });
  assert.equal(seed.platformPeakSeason, '均衡', '搜索行必须透传 peak_season 到 platformPeakSeason');
  assert.equal(seed.competition.amazonOwnedShare, 0.73);

  const merged = mergeMarketSeed(rep, seed);
  assert.equal(merged.platformPeakSeason, '均衡', 'mergeMarketSeed 必须保留 platformPeakSeason');
  const n = narrowMarket(merged, [], NARROW.market, {today: new Date('2026-12-03T00:00:00Z')});
  assert.equal(n.seasonal, false, '平台标注“均衡”是全年品，不能标成季节品');
  assert.equal(n.seasonality, null, '均衡类目不应产出“旺季月份没解析出”的错误提示');

  const winter = narrowMarket({...merged, platformPeakSeason: '11月, 12月'}, [], NARROW.market, {
    today: new Date('2026-12-03T00:00:00Z'),
  });
  assert.equal(winter.seasonal, true, '明确带具体旺季月的类目仍应标 seasonal=true');
  assert.ok(winter.seasonality?.ok === true, '11月/12月应成功解析旺季可行性');
});

test('第2块：发现层 0 积分 7 道硬门禁 + 8 大安全行业轮转与跨行业交错 + 毒方向词清零', async () => {
  const today = new Date('2026-12-03T00:00:00Z');
  const opts = {
    marketNarrow: {...NARROW.market, priceMin: 18, priceMax: 55},
    productNarrow: {...NARROW.product, priceMin: 18, priceMax: 55},
    strictChinaSeller: true,
    today,
  };
  const clean = {
    id: '200',
    name: 'Desk Organizers',
    demand: {avgPrice: 25, monthlySalesVolume: 20000},
    competition: {
      chinaSellerShare: 55,
      amazonOwnedShare: 2,
      top3BrandShare: 28,
      avgReviewCount: 240,
      newProduct3mShare: 15,
    },
    platformPeakSeason: '均衡',
  };
  assert.equal(discoveryPreFilter(clean, opts).pass, true, '干净全年轻小件类目必须放行');
  assert.equal(discoveryPreFilter({...clean, name: 'Stands'}, opts).pass, false, '门禁1：孤立泛名必拦');
  assert.equal(
    discoveryPreFilter({...clean, competition: {...clean.competition, chinaSellerShare: 93}}, opts).pass,
    false,
    '门禁2：中国卖家>90%必拦',
  );
  assert.equal(
    discoveryPreFilter({...clean, competition: {...clean.competition, amazonOwnedShare: 40}}, opts).pass,
    false,
    '门禁3：自营垄断必拦',
  );
  assert.equal(
    discoveryPreFilter({...clean, competition: {...clean.competition, top3BrandShare: 70}}, opts).pass,
    false,
    '门禁4：品牌垄断必拦',
  );
  assert.equal(
    discoveryPreFilter({...clean, competition: {...clean.competition, avgReviewCount: 5200}}, opts).pass,
    false,
    '门禁5a：超级红海必拦',
  );
  assert.equal(
    discoveryPreFilter(
      {...clean, competition: {...clean.competition, avgReviewCount: 3000, newProduct3mShare: 0}},
      opts,
    ).pass,
    false,
    '门禁5b：高评0%新品死水必拦',
  );
  assert.equal(
    discoveryPreFilter(
      {...clean, competition: {...clean.competition, avgReviewCount: 2800, newProduct3mShare: 1.4}},
      opts,
    ).pass,
    true,
    '美站正常日常类目（2800评/1.4%新品）必须放行',
  );
  assert.equal(discoveryPreFilter({...clean, demand: {avgPrice: 95}}, opts).pass, false, '门禁6a：均价远超上限必拦');
  assert.equal(discoveryPreFilter({...clean, demand: {avgPrice: 8}}, opts).pass, false, '门禁6b：均价远低于下限必拦');
  assert.equal(
    discoveryPreFilter({...clean, platformPeakSeason: '12月'}, opts).pass,
    false,
    '门禁7：12月初看到仅12月旺季的过季短旺季品必拦',
  );

  // 8 大安全行业必须是有效 slug，无纯数字 ID
  assert.equal(SAFE_AMAZON_TOP_NODES.length, 8);
  assert.ok(
    SAFE_AMAZON_TOP_NODES.every((n) => !/^\d+$/.test(n.slug)),
    'top_node 必须是 slug，不能是数字 ID',
  );

  // 毒方向词清零检查
  const allDirs = Object.values(DIRECTION_DOMAINS).flat();
  for (const toxic of [
    'kitchen gadget',
    'pet bowls',
    'camping accessories',
    'fishing accessories',
    'bird feeder',
    'car seat gap filler',
    'sewing supplies',
  ]) {
    assert.ok(!allDirs.includes(toxic), `毒方向词「${toxic}」应已清理`);
  }

  // stageTopNodeMarkets：每行业各取最优 1 个后再轮下一圈
  const fakeTopAdapter = {
    safeTopNodes: SAFE_AMAZON_TOP_NODES.slice(0, 4),
    async discoverTopNodeMarkets({topNode, label}) {
      return [
        {...clean, id: `${topNode}-bad`, name: 'First Aid Kits'},
        {...clean, id: `${topNode}-1`, name: `${topNode} Organizers`, direction: label},
        {...clean, id: `${topNode}-2`, name: `${topNode} Holders`, direction: label},
      ];
    },
  };
  const res = await stageTopNodeMarkets({
    adapter: fakeTopAdapter,
    marketNarrow: opts.marketNarrow,
    productNarrow: opts.productNarrow,
    needMarkets: 6,
    maxIndustries: 4,
    seed: 'test-seed',
    strictChinaSeller: true,
    today,
  });
  assert.equal(res.topNodesUsed.length, 4);
  assert.equal(
    new Set(res.list.slice(0, 4).map((x) => x.rec.direction)).size,
    4,
    '前 4 个候选必须分别来自 4 个不同安全行业',
  );
});

test('第3块：餐具/护腕/承重五金拦截、本地审查提示词与上下文、大件标题降权+detail补抽、退潮跳过与跨类目收手', () => {
  // 类目级黑名单补齐
  assert.ok(blacklistReasons('Salad Servers').includes('食品接触餐具炊具'));
  assert.ok(blacklistReasons('Serving Tongs & Spoons').includes('食品接触餐具炊具'));
  assert.ok(blacklistReasons('Arm & Wristbands').includes('服饰鞋包'));
  assert.ok(blacklistReasons('Shredded Filler').includes('日用快消耗材'));
  assert.ok(blacklistReasons('Shackles & Carabiners').includes('工业承重五金'));
  // 正经非接触收纳件不误杀
  assert.deepEqual(blacklistReasons('Silverware Organizers'), []);
  assert.deepEqual(blacklistReasons('Coasters'), []);

  // 品级餐具拦截：带 Hanging Hooks 的沙拉夹绝不能因 Hooks 误豁免；真正刀叉收纳盒放行
  assert.ok(
    productVetoReasons('Acacia Wood Salad Servers Set, Wooden Salad Tongs with Hanging Hooks').includes('食品接触餐具'),
  );
  assert.ok(productVetoReasons('Stainless Steel Salad Hands Serving Utensils for Kitchen').includes('食品接触餐具'));
  assert.deepEqual(productVetoReasons('Bamboo Silverware Organizer Tray for Kitchen Drawer, Cutlery Holder'), []);

  // 本地模型 category-screen：支持 context 上下文，且 system prompt 明确包含食品接触餐具禁区
  const scrIn = categoryScreenInput([{name: 'Soft-Sided Carriers', context: '宠物日用'}, 'Salad Servers']);
  assert.deepEqual(scrIn.categories, [
    {id: 1, name: 'Soft-Sided Carriers', context: '宠物日用'},
    {id: 2, name: 'Salad Servers'},
  ]);
  const sysMsg = categoryScreen.build(scrIn)[0].content;
  assert.match(sysMsg, /food-contact tableware/i, '本地审查提示词必须显式覆盖食品接触餐具');

  // 标题重货识别（用于 detail 取样降权）
  assert.equal(looksHeavyOrBulkyTitle('66QT Rolling Storage Bin on Wheels, Heavy Duty 8-Pack'), true);
  assert.equal(looksHeavyOrBulkyTitle('Bamboo Desk Organizer Tray for Home Office Pens'), false);

  // scanDecision 跨类目停机控制（保留旧签名默认行为）
  assert.equal(scanDecision({want: null, deliverable: 3}).stop, true, '未设 minDistinctMarkets 时保持兼容');
  assert.equal(
    scanDecision({want: null, deliverable: 3, scanned: 2, cap: 15, distinctMarkets: 1, minDistinctMarkets: 3}).stop,
    false,
    '只出 1 个类目还不够 3 类，继续补扫',
  );
  assert.equal(
    scanDecision({want: null, deliverable: 5, scanned: 4, cap: 15, distinctMarkets: 3, minDistinctMarkets: 3}).stop,
    true,
    '跨满 3 个不同出货类目才收手',
  );
});
