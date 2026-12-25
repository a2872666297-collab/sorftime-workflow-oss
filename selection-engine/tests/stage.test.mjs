// tests/stage.test.mjs — 环节剧本（2026-12-02）
//
// 目的：每个环节都像选品一样——有判据线（带出处）、有三档结论、有该改什么、有什么时候撤。
// 这些测试守四件事：
//   ① 剧本必须写全（问题/判据/节奏/退出/来源），不许空壳；
//   ② 缺数据一律 unknown（既不当通过也不当否决）；
//   ③ 硬要求（无标题/无主图）才判"重做"，参考项差多少都只降档；
//   ④ 取数映射别把接口给的东西丢掉（five bullets / 属性条数 / 图片数）。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {STAGES, STAGE_KEYS, findStage} from '../knowledge/stages.mjs';
import {evaluateStage, pairCount, bulletCountOf, shortfallOf} from '../programs/stage/flow.mjs';
import {CALIBER} from '../knowledge/playbooks.mjs';

const stage = STAGES.listing;
const ctx = (over = {}) => ({
  product: {
    id: 'B0T',
    title: 'Bamboo Utensil Caddy Organizer with 6 Compartments',
    price: 29.99,
    star: 4.6,
    reviewCount: 120,
    salesMonthly: 300,
    ...over.product,
  },
  content: {
    main_image: Array.from({length: 7}, (_, i) => `https://x/${i}.jpg`),
    a_plus_images: Array.from({length: 5}, (_, i) => `https://x/a${i}.jpg`),
    property: JSON.stringify([
      'Color',
      'white',
      'Material',
      'bamboo',
      'Size',
      'large',
      'Weight',
      '1kg',
      'Style',
      'modern',
      'Shape',
      'square',
      'Finish',
      'painted',
      'Room',
      'kitchen',
      'Brand',
      'X',
      'Model',
      'Y',
    ]),
    description: 'x'.repeat(800),
    feature: {bullets: ['a', 'b', 'c', 'd', 'e']},
    ...over.content,
  },
  variations: {count: 3, ...over.variations},
  errors: [],
});

test('环节剧本写全了：问题 / 判据 / 节奏 / 退出 / 来源，缺一条就是空壳', () => {
  for (const key of STAGE_KEYS) {
    const s = STAGES[key];
    assert.ok(s.name && s.question, `${key} 没写名字或问题`);
    assert.ok(Array.isArray(s.lines) && s.lines.length >= 5, `${key} 判据线太少`);
    assert.ok(s.cadence?.when && s.cadence?.check, `${key} 没写节奏`);
    assert.ok(Array.isArray(s.exits) && s.exits.length >= 2, `${key} 没写什么时候撤`);
    assert.ok(Array.isArray(s.sources) && s.sources.length >= 2, `${key} 没写来源`);
    const calibers = new Set(Object.values(CALIBER));
    for (const line of s.lines) {
      for (const f of ['key', 'label', 'kind', 'source', 'basis', 'how', 'fix'])
        assert.ok(line[f], `${key}.${line.key} 缺 ${f}`);
      assert.ok(['否决', '参考'].includes(line.kind), `${key}.${line.key} kind 只能是 否决/参考`);
      assert.ok(calibers.has(line.caliber), `${key}.${line.key} 口径不合法`);
      assert.ok(line.read?.from, `${key}.${line.key} 没写取数方式`);
    }
  }
});

test('按编号或 key 都能找到环节', () => {
  assert.equal(findStage('listing'), stage);
  assert.equal(findStage('2'), stage);
  assert.equal(findStage('nope'), null);
});

test('全绿 → 合格', () => {
  const r = evaluateStage(stage, ctx());
  assert.equal(r.verdict, 'pass');
  assert.equal(r.label, '合格');
  assert.equal(r.counts.fail, 0);
});

test('硬要求（没有主图/标题）→ 重做，且排在该改清单最前面', () => {
  const r = evaluateStage(stage, ctx({content: {main_image: []}, product: {title: ''}}));
  assert.equal(r.verdict, 'fail');
  assert.equal(r.label, '重做');
  assert.ok(r.counts.vetoFail >= 2);
  assert.match(r.fixes[0].label, /主图|标题/);
});

test('参考项差一半以上只降档、不判死', () => {
  const r = evaluateStage(stage, ctx({content: {property: JSON.stringify(['Color', 'white'])}})); // 属性 1 组 vs 线 10，差 90%
  assert.equal(r.verdict, 'near', '参考线不过不能判重做');
  assert.equal(r.label, '需改');
  assert.ok(r.counts.farFail >= 1);
});

test('缺数据是 unknown：不当通过也不当否决', () => {
  const r = evaluateStage(stage, ctx({content: {feature: {}, a_plus_images: null}, product: {star: null}}));
  const unknown = r.lines.filter((x) => x.status === 'unknown').map((x) => x.label);
  assert.ok(unknown.includes('五点条数'), '五点没采到不能算 0 条');
  assert.ok(unknown.includes('A+ 内容图数'));
  assert.ok(unknown.includes('评分'));
  assert.equal(r.verdict, 'pass', 'unknown 不许拖成失败');
  assert.ok(r.verify.length >= 3, 'unknown 要进"去核"清单');
});

test('取数映射：属性条数 / 五点 / 图片数都要能从原始回包读出来', () => {
  assert.equal(pairCount(JSON.stringify(['a', '1', 'b', '2', 'c', '3'])), 3);
  assert.equal(pairCount('not json'), null);
  assert.equal(bulletCountOf({feature: {bullets: ['x', 'y']}}), 2);
  assert.equal(bulletCountOf({feature: {}}), null, '空对象 = 没采到，不是 0 条');
  const r = evaluateStage(stage, ctx());
  const imageLine = r.lines.find((x) => x.key === 'listing.imageCount');
  assert.equal(imageLine.value, 7);
});

test('关键词环节也有平台改写线：Walmart 走反查曝光词、Shopee 走热搜词覆盖', () => {
  const wm = evaluateStage(STAGES.keywords, {
    product: {title: 'Shoe Rack 10 Tiers', star: 4.4},
    traffic: Array.from({length: 12}, (_, i) => ({keyword: 'shoe rack', volume: 900 - i, hasOrganic: true})),
    keyword: 'shoe rack',
    options: {platform: 'walmart'},
  });
  assert.ok(
    wm.lines.some((l) => l.key === 'wmk.trafficMin'),
    'Walmart 应该有反查曝光词线',
  );
  assert.equal(
    wm.lines.some((l) => l.key === 'kw.titleHead80HasKeyword'),
    false,
    'Walmart 用改写线，不套亚马逊的线',
  );

  const sp = evaluateStage(STAGES.keywords, {
    product: {title: 'Berkley FireLine', star: 5, ageMonths: 30},
    hotKeywords: ['fishing line', 'braided line', 'sports shoes'],
    options: {platform: 'shopee'},
  });
  assert.ok(sp.lines.some((l) => l.key === 'shk.hotCount'));
  const hot = sp.lines.find((l) => l.key === 'shk.titleHasHot');
  assert.equal(hot.status, 'fail', '标题不含热搜词应该判不过');
});

test('平台改写线：Walmart 走 LQS、Shopee 走图片+券，不再套亚马逊的 75 字符/A+', () => {
  const walmartCtx = {
    product: {title: 'Long WM title', star: 4.4},
    content: {
      photoCount: 9,
      photos: [],
      attributes: [{name: 'Material', value: 'steel'}],
      description: 'x'.repeat(100),
    },
    variations: null,
    options: {platform: 'walmart'},
  };
  const wm = evaluateStage(STAGES.listing, walmartCtx);
  assert.ok(
    wm.lines.some((l) => l.key === 'wlm.imageMin'),
    'Walmart 应该用 LQS 的图片线',
  );
  assert.equal(
    wm.lines.some((l) => l.key === 'listing.titleLength'),
    false,
    'Walmart 不该用亚马逊 75 字符线',
  );

  const shopeeCtx = {
    product: {title: 'Shopee title', star: 5, ageMonths: 35.7},
    content: {photoCount: 7, coupon: null},
    variations: null,
    options: {platform: 'shopee'},
  };
  const sp = evaluateStage(STAGES.listing, shopeeCtx);
  assert.ok(sp.lines.some((l) => l.key === 'shp.imageMin'));
  const coupon = sp.lines.find((l) => l.key === 'shp.coupon');
  assert.equal(coupon.status, 'fail', 'coupon 字段存在但为 null = 确实没券（不是没采到）');

  const amazon = evaluateStage(STAGES.listing, {
    product: {title: 'T', star: 4.5},
    content: {main_image: []},
    variations: null,
    options: {},
  });
  assert.ok(
    amazon.lines.some((l) => l.key === 'listing.titleLength'),
    '没传平台时默认走亚马逊线',
  );
});

test('TikTok 定价与广告改动版：扣佣金算到手价、广告只看内容打底不估 ACOS', () => {
  const price = evaluateStage(STAGES.pricing, {
    product: {price: 30, star: 4.4, reviewCount: 34, ageMonths: 9, raw: {author_count: 0}},
    market: {competition: {avgPrice: 25}},
    options: {platform: 'tiktok', commissionPct: 15},
  });
  const net = price.lines.find((l) => l.key === 'pt.commissionNetMax');
  assert.ok(net, 'TikTok 定价要算扣佣金后的到手价');
  assert.equal(net.value, 2, '30×(1−15%)=25.5，与均价 25 差 2%');
  assert.equal(net.status, 'pass');
  assert.equal(price.lines.find((l) => l.key === 'pt.creatorMin').status, 'fail', '0 个达人应该判不过');

  const ads = evaluateStage(STAGES.ads, {
    product: {price: 30, star: 4.4, reviewCount: 34, raw: {video_count: 4, author_count: 0}},
    market: {competition: {avgPrice: 28}},
    options: {platform: 'tiktok'},
  });
  assert.equal(ads.lines.find((l) => l.key === 'at.videoMin').status, 'fail', '4 条视频 < 5，判不过');
  assert.equal(
    ads.lines.some((l) => l.key === 'ads.costShareMax'),
    false,
    'TikTok 没有 CPC/转化率，不该算每单广告费',
  );
});

test('广告按平台分开：Walmart/Shopee 只判"词值不值得投"，不硬算 ACOS', () => {
  const wm = evaluateStage(STAGES.ads, {
    product: {title: 'Shoe Rack', star: 4.4, price: 30},
    keywordDetail: {monthlySearchVolume: 273864, firstPageAvgReviews: 1546.7, firstPageAvgPrice: 24.5},
    traffic: Array.from({length: 20}, (_, i) => ({keyword: 'shoe rack', volume: 900 - i, hasOrganic: true})),
    options: {platform: 'walmart'},
  });
  assert.ok(
    wm.lines.some((l) => l.key === 'aw.volumeMin'),
    'Walmart 应该判词量',
  );
  assert.equal(
    wm.lines.some((l) => l.key === 'ads.costShareMax'),
    false,
    '没有 CPC/转化率，不该算每单广告费',
  );

  const sp = evaluateStage(STAGES.ads, {
    product: {title: 'Fishing Line', star: 5, price: 12},
    keywordDetail: {searchVolume: 3160, productCount: 637, cpc: 0},
    options: {platform: 'shopee'},
  });
  const cpc = sp.lines.find((l) => l.key === 'as.cpcRatioMax');
  assert.equal(cpc.value, null, 'cpc=0 是没数据的哨兵，不能当 0% 很便宜');
  assert.equal(cpc.status, 'unknown');
});

test('合规按平台分开：TikTok 查内容宣称/禁售，Temu 查类目资质，Amazon 查专利', () => {
  const tiktok = evaluateStage(STAGES.compliance, {
    product: {title: 'Miracle Serum cures acne in 3 days', brand: 'X', category: 'beauty'},
    patent: null,
    options: {platform: 'tiktok'},
  });
  const claims = tiktok.lines.find((l) => l.key === 'ck.claimHitsMax');
  assert.ok(claims, 'TikTok 应该查标题功效/绝对化宣称');
  assert.ok(claims.value >= 1, 'cures/acne 这类词应该被抓到');
  assert.equal(claims.status, 'fail');

  const temu = evaluateStage(STAGES.compliance, {
    product: {title: 'Wireless charger 15W', brand: 'A', category: 'electronics'},
    patent: null,
    options: {platform: 'temu'},
  });
  assert.ok(
    temu.lines.some((l) => l.key === 'ct2.notRegulated'),
    'Temu 应该查类目资质',
  );
  const notReg = temu.lines.find((l) => l.key === 'ct2.notRegulated');
  assert.equal(notReg.value, false, 'charger/electronics 在强制资质清单里，notRegulated 应为 false');

  const amazon = evaluateStage(STAGES.compliance, {
    product: {title: 'Storage box', brand: '', category: 'home'},
    patent: {riskLevel: 'low', counts: {invention: 2}},
    options: {platform: 'amazon'},
  });
  assert.ok(
    amazon.lines.some((l) => l.key === 'ca.patentRisk'),
    'Amazon 应该有专利否决线',
  );
  assert.equal(amazon.lines.find((l) => l.key === 'ca.patentRisk').status, 'pass');
});

test('跨平台扩张：扩到 Temu 看价带比（核价代理），扩到 TikTok 看内容能力', () => {
  const crossCtx = {
    product: {price: 22.99, salesMonthly: 322},
    crossPlatform: [
      {platform: 'walmart', count: 20, priceMedian: 21, salesMedian: 120, reviewMedian: 200},
      {platform: 'temu', count: 20, priceMedian: 2.23, salesMedian: 265, reviewMedian: 354},
      {
        platform: 'tiktok',
        count: 20,
        priceMedian: 25,
        salesMedian: 300,
        reviewMedian: 100,
        videoMedian: 24,
        authorMedian: 8,
      },
    ],
    options: {platform: 'amazon'},
  };
  const r = evaluateStage(STAGES.crossplatform, crossCtx);
  const temu = r.lines.find((l) => l.key === 'xp.temuPriceRatioMin');
  assert.ok(temu, '应该有扩到 Temu 的价带线');
  assert.equal(temu.value, 9.7, 'Temu 中位价 2.23 / 本品 22.99 ≈ 9.7%');
  assert.equal(temu.status, 'fail', '价带只有 9.7%：核价装不下，应判不过');
  const video = r.lines.find((l) => l.key === 'xp.tiktokVideoMin');
  assert.equal(video.value, 24);
  assert.equal(video.status, 'pass');
});

test('备货环节平台改写：Temu 看动销/价格带/上架时间，TikTok 看内容势能与评价格缓冲', () => {
  const temu = evaluateStage(STAGES.replenish, {
    product: {salesMonthly: 900, ageMonths: 8.2, price: 4.22, reviewCount: 7},
    trendPoints: [{period: '2026-04', sales: 125}],
    market: {competition: {avgPrice: 4.07}, demand: {monthlySalesVolume: 373603}},
    options: {platform: 'temu'},
  });
  assert.ok(
    temu.lines.some((l) => l.key === 'rpt.salesMin'),
    'Temu 应该有动销线',
  );
  assert.equal(
    temu.lines.some((l) => l.key === 'rep.trendMin'),
    false,
    'Temu 趋势数据太薄，不该套趋势线',
  );

  const tiktok = evaluateStage(STAGES.replenish, {
    product: {salesMonthly: 107, reviewCount: 34, ageMonths: 9, price: 39.99, raw: {video_count: 4}},
    market: {competition: {avgPrice: 22.7}},
    options: {platform: 'tiktok'},
  });
  assert.ok(
    tiktok.lines.some((l) => l.key === 'rpk.perMonthMin'),
    'TikTok 应该有评价增速线',
  );
  assert.ok(
    tiktok.lines.some((l) => l.key === 'rpk.hasVideo'),
    'TikTok 要看有没有带货内容',
  );
});

test('定价与竞争的平台改写：Walmart 窗口更窄，Shopee 竞争改用店铺画像', () => {
  const priceWm = evaluateStage(STAGES.pricing, {
    product: {price: 50},
    market: {
      competition: {avgPrice: 35, avgReviewCount: 400, top3ProductShare: 30},
      demand: {monthlySalesVolume: 9000},
    },
    lowPrice: {share: 20},
    options: {platform: 'walmart'},
  });
  const window = priceWm.lines.find((l) => l.key === 'prw.vsAvgMax');
  assert.ok(window, 'Walmart 应该有 10% 竞争窗口线');
  assert.equal(window.threshold, 10);

  const compSp = evaluateStage(STAGES.competition, {
    product: {salesMonthly: 126, ageMonths: 35.7},
    market: {competition: {}},
    sellerProfile: {top500ProductCount: 0, shopStar: 4.93, shopType: 'local'},
    options: {platform: 'shopee'},
  });
  assert.ok(
    compSp.lines.some((l) => l.key === 'cs.shopSkuMax'),
    'Shopee 竞争应该用店铺画像线',
  );
  assert.equal(
    compSp.lines.some((l) => l.key === 'comp.chinaShareMax'),
    false,
    'Shopee 没有中国卖家数据，不该套这条',
  );

  const compWm = evaluateStage(STAGES.competition, {
    product: {salesMonthly: 300},
    market: {
      competition: {top3SellerShare: 76, top3BrandShare: 67, avgReviewCount: 585},
      demand: {monthlySalesVolume: 60000},
    },
    sellerProfile: null,
    options: {platform: 'walmart'},
  });
  assert.ok(compWm.lines.some((l) => l.key === 'cw.top3SellerMax'));
});

test('评论环节平台改写：Amazon 看差评主题，其余平台只有星级/评论数/增速', () => {
  const wm = evaluateStage(STAGES.reviews, {
    product: {star: 4.4, reviewCount: 316},
    reviews: null,
    options: {platform: 'walmart'},
  });
  assert.ok(
    wm.lines.some((l) => l.key === 'rwm.starMin'),
    'Walmart 应该有平台线',
  );
  assert.equal(
    wm.lines.some((l) => l.key === 'rev.topThemeShare'),
    false,
    '没有 customers_say 就不该套主题线',
  );

  const sp = evaluateStage(STAGES.reviews, {
    product: {star: 5, reviewCount: 46, ageMonths: 35.7},
    reviews: null,
    options: {platform: 'shopee'},
  });
  const rate = sp.lines.find((l) => l.key === 'rws.perMonthMin');
  assert.ok(rate, 'Shopee 应该有月均评论增速线');
  assert.equal(rate.value, 1.29);
  assert.equal(rate.status, 'pass', '46 条 / 35.7 个月 = 1.29 ≥ 1，应该过');

  const amazon = evaluateStage(STAGES.reviews, {
    product: {star: 4.6, reviewCount: 800},
    reviews: {total: 120, negative: 20, topNegative: [{theme: '漏液', count: 6}]},
    options: {},
  });
  assert.ok(
    amazon.lines.some((l) => l.key === 'rev.topThemeShare'),
    'Amazon 走主题线',
  );
});

test('TikTok 关键词判不了：接口没有词数据，必须明确拒绝而不是套线', async () => {
  const {main: stageMain} = await import('../programs/stage.mjs');
  await assert.rejects(() => stageMain(['--stage=keywords', '--platform=tiktok', '--id=B0TEST']), /不适用 tiktok/);
  assert.match(String(STAGES.keywords.platformNotes.tiktok ?? ''), /没有词数据/, 'note 要写清为什么判不了');
});

test('平台适用性：不适用的平台直接拒绝，不跑一遍给一堆 unknown（也不花钱）', async () => {
  const {main: stageMain} = await import('../programs/stage.mjs');
  await assert.rejects(() => stageMain(['--stage=listing', '--platform=temu', '--id=B0TEST']), /不适用 temu/);
  await assert.rejects(() => stageMain(['--stage=ads', '--platform=temu', '--id=B0TEST']), /不适用 temu/);
  assert.ok(STAGES.compliance.platforms.includes('temu'), '合规对 Temu 是适用的（类目资质）');
});

test('--as-of：以前帮助里写了却没人读；现在上架月数从它起算，日期写错直接报错', async () => {
  const {ageMonthsOf} = await import('../programs/stage/flow.mjs');
  const now = Date.parse('2026-12-08T00:00:00Z');
  assert.equal(ageMonthsOf({onlineDate: '2026-07-10'}, now), 5, '2026-07-10 到 2026-12-08 约 5 个月');
  assert.equal(
    ageMonthsOf({onlineDate: '2026-07-10'}, Date.parse('2026-08-10T00:00:00Z')),
    1,
    '起算点换了，月数跟着变',
  );
  assert.equal(ageMonthsOf({ageMonths: 12}, now), 12, '平台给了 ageMonths 就直接用');
  assert.equal(ageMonthsOf({}), null);
  const {main: stageMain} = await import('../programs/stage.mjs');
  await assert.rejects(
    () => stageMain(['--stage=listing', '--id=B0TEST', '--as-of=2026-13-45']),
    /--as-of 要是 yyyy-MM-dd/,
  );
});

test('差多少的口径：max 线看超出比例，min 线看缺口比例', () => {
  assert.equal(shortfallOf({op: 'max', value: 75}, 150), 1);
  assert.equal(shortfallOf({op: 'min', value: 10}, 5), 0.5);
  assert.equal(shortfallOf({op: 'max', value: 75}, 50), 0);
});

// ── 95 关键词 / 96 广告（2026-12-02 第二批）────────────────────────────
import {hasKeyword, trafficRows} from '../programs/stage/flow.mjs';

test('曝光词：归一化后的 {rows} 与原始 data 数组都要能认（读错层会得到 0 个词）', () => {
  const normalized = {rows: [{keyword: 'utensil holder', monthlySearchVolume: 26847, recommendedBid: 0.66}]};
  assert.equal(trafficRows(normalized).length, 1);
  assert.equal(trafficRows(normalized)[0].volume, 26847);
  const raw = {data: [{keyword: 'utensil holder', monthly_search_volume: 1000, recommended_bid_range: '0.55-0.90'}]};
  assert.equal(trafficRows(raw)[0].volume, 1000);
  assert.equal(trafficRows(raw)[0].bid, 0.55);
});

test('核心词匹配：整串命中或所有词都命中；词干不同算没命中', () => {
  assert.equal(hasKeyword('Bamboo Utensil Caddy', 'utensil caddy'), true);
  assert.equal(hasKeyword('Bamboo Utensil Caddy for Parties', 'utensil caddy'), true);
  assert.equal(hasKeyword('Party Utensil Holder', 'utensil holder for party'), false, '逐字匹配，parties≠party');
  assert.equal(hasKeyword(null, 'x'), null, '没有文本是没采到，不是 false');
  assert.equal(hasKeyword('text', null), null);
});

test('关键词环节：核心词进标题/前 80 字符/五点，三档按参考线降档', () => {
  const kwStage = STAGES.keywords;
  const good = evaluateStage(kwStage, {
    product: {title: 'Utensil Holder for Party with 6 Compartments and Napkin Rings Set', star: 4.6},
    content: {feature: {bullets: ['Utensil holder for party holds 6 forks', 'b', 'c', 'd', 'e']}},
    traffic: Array.from({length: 12}, (_, i) => ({keyword: 'utensil holder', volume: 1000 - i, bid: 0.8})),
    keyword: 'utensil holder',
  });
  assert.equal(good.label, '覆盖够');
  const bad = evaluateStage(kwStage, {
    product: {title: 'Bamboo Caddy Storage', star: 4.6},
    content: {feature: {}},
    traffic: Array.from({length: 12}, (_, i) => ({keyword: 'utensil holder', volume: 1000 - i, bid: 0.8})),
    keyword: 'utensil holder',
  });
  assert.equal(bad.label, '有缺口');
  assert.equal(bad.lines.find((l) => l.key === 'kw.bulletHasKeyword').status, 'unknown', '五点没采到不能算没写');
});

test('广告环节：每单广告费占售价比用 --margin-pct 当线，没给就用兜底线并标出来', () => {
  const adsStage = STAGES.ads;
  const ctxAds = (marginPct) => ({
    product: {price: 40, star: 4.6},
    keywordDetail: {keywords: {cpc: 1.2, purchaseCvr: 10}}, // 10% 转化 → 每单 $12 → 占 $40 = 30%
    adStructure: {records: 3, keywordCount: 2, campaignCount: 1},
    serp: {organic: 20, lowReview100: 6, lowReviewHundred: 6},
    traffic: [{keyword: 'utensil holder', volume: 1000, bid: 1.0}],
    options: {marginPct},
  });
  const tight = evaluateStage(adsStage, ctxAds(25));
  const line = tight.lines.find((l) => l.key === 'ads.costShareMax');
  assert.equal(Math.round(line.value), 30);
  assert.equal(line.status, 'fail', '每单广告费 30% 超过毛利 25% 应该判不过');
  assert.equal(line.thresholdFromArg, true);
  const loose = evaluateStage(adsStage, ctxAds(45));
  assert.equal(loose.lines.find((l) => l.key === 'ads.costShareMax').status, 'pass');
  const noMargin = evaluateStage(adsStage, ctxAds(null));
  assert.equal(noMargin.lines.find((l) => l.key === 'ads.costShareMax').threshold, 30, '没给毛利就用兜底线');
  assert.equal(noMargin.lines.find((l) => l.key === 'ads.costShareMax').thresholdFromArg, false);
});
