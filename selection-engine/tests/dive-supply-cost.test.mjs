// dive-supply-cost.test.mjs — 深挖测试：1688 货源比价、广告费与关税自动测算、端到端透传、店铺画像、Temu 全托管供货价账。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fakeAdapter, fixture, renderDossierMarkdown, run, runDeepDive, startRun} from './_dive-helpers.mjs';

test('货源检索与比价（1688）：以图搜货 → 逐个取阶梯报价 → 按采购量算单价，从低到高排；缺重量就不算到岸成本', async () => {
  const {sourceSearch, renderSource} = await import('../programs/dive/source.mjs');
  startRun({label: 'dive-source-test', maxCalls: 12});
  const r = await sourceSearch({imageUrl: 'https://example.com/x.jpg', maxOffers: 3, quantity: 150});
  assert.equal(r.ok, true);
  assert.equal(r.found, 20);
  assert.equal(r.offers.length, 3);
  assert.equal(r.offers[0].priceAtQtyCny, 77, '夹具是单层价 77 元/件');
  assert.equal(r.offers[0].moq, 1);
  assert.ok(r.notes.some((n) => n.includes('不含头程、关税')));
  const md = renderSource(r);
  assert.ok(md.includes('以图搜货') && md.includes('| 77 |') && !md.includes('undefined'));
  await assert.rejects(() => sourceSearch({}), /需要图片链接或产品词/);
  const none = await sourceSearch({keyword: '不存在的东西', query: async () => 'No data available.'});
  assert.equal(none.ok, false);
  assert.ok(renderSource(none).includes('1688 没返回货源'));
  // 按词搜货必须走 ali1688_similar_product（search_name）：ali1688_product_search 没有关键词参数，词会被静默忽略
  const seen = [];
  await sourceSearch({
    keyword: '绗缝收纳篮',
    query: async (tool, args) => (seen.push([tool, args]), fixture('ali1688.similar_product.kitchen-rack')),
  });
  assert.deepEqual(seen[0], ['ali1688_similar_product', {search_name: '绗缝收纳篮', page: 1}]);
  assert.ok(!seen.some(([tool]) => tool === 'ali1688_product_search'), '不许把词传给没有关键词参数的接口');
});

test('深挖自己会算广告费和关税（2026-12-02）：主词点击价 ÷ 转化率进账；没给税号按标题猜唯一候选；首次下单往下限靠', async () => {
  const bandEcon = (duty) => ({
    values: {
      cogsInPriceCurrency: 0.5,
      dutyCost: duty ? 0.12 : null,
      freightCost: 1.82,
      referralFee: 5.85,
      extraVariableFee: 0,
      fulfillmentFee: 6.1,
      returnCost: 0.17,
      grossProfit: 23.21,
    },
    inputs: {
      price: {value: 39, source: 'mcp', basis: 'detail.price'},
      cogs: {value: 3.6, source: 'mcp', basis: '1688 ¥1.2 × 3'},
      duty: duty ? {value: 0.12, source: 'official', basis: '24.6% 分层'} : null,
      freight: {value: 1.82, source: 'config', basis: '海运普船'},
      referralPct: {value: 15, source: 'config', basis: '15%'},
      fulfillment: {value: 6.1, source: 'official', basis: 'FBA large-standard'},
      extraVariablePct: {value: 0, source: 'config', basis: '无'},
      returnRate: {value: 3.72, source: 'mcp', basis: '类目退货率'},
    },
    outputs: {},
  });
  const seen = [];
  const adapter = fakeAdapter({
    async getProduct() {
      return {
        id: 'B0F3V5BCQS',
        title: 'Pull Up Assistance Bands, Heavy Duty Resistance Bands, 3 Pack',
        price: 39,
        currency: 'USD',
        onlineDate: '2025-04-21',
        buyboxSeller: 'TheBattleBunker',
      };
    },
    async getDetail() {
      return {
        id: 'B0F3V5BCQS',
        dimsCm: [26.21, 10.31, 10.31],
        weightKg: 0.78,
        fulfillmentFee: 6.1,
        sellerName: 'TheBattleBunker',
        imageUrl: 'https://img',
      };
    },
    async getMarket() {
      return {id: '23533915011', name: 'Resistance Bands', quality: {returnRate: 3.72}, platformPeakSeason: null};
    },
    async keywordDetail() {
      return {
        name: 'resistance bands for working out',
        keywords: {cpc: 1.3, purchaseCvr: 15.49, monthlySearchVolume: 108739},
      };
    },
    async quoteSupply(p) {
      seen.push(p.duty ?? null);
      return {
        economics: bandEcon(p.duty),
        unitBasis: {itemsPerPackage: 3, packageWeightKg: 0.78, quoteBasis: 'package', note: ''},
        landed: {landedCostPerPackage: {lowUsd: 1.93}},
      };
    },
  });
  const r = await run(
    adapter,
    {budget: 1400, noSocial: true},
    {keyword: 'resistance bands for working out', nodeId: '23533915011', style: null},
  );
  // 关税：没给税号，按标题猜到 9506.91.00 并传给算账；成本行写明是候选
  assert.deepEqual(seen[0] && [seen[0].hts, seen[0].origin], ['9506.91.00', 'CN']);
  const duty = r.dossier.costLines.find((l) => l.key === 'duty');
  assert.equal(duty.usd, 0.12);
  assert.match(duty.basis, /候选/);
  assert.ok(
    !r.dossier.unknowns.some((u) => /关税|广告费/.test(u)),
    `关税和广告费不该再挂待核：${r.dossier.unknowns.join('；')}`,
  );
  // 广告费：$1.3 ÷ 15.49% = $8.39；扣广告后 = 毛利 − 广告费
  assert.equal(r.dossier.ads.adCostPerOrderUsd, 8.39);
  assert.equal(r.dossier.totals.netProfitAfterAd, Math.round((r.dossier.totals.grossProfit - 8.39) * 100) / 100);
  assert.equal(r.dossier.totals.netProfitAfterAd < r.dossier.totals.grossProfit, true);
  const md = renderDossierMarkdown(r.dossier);
  assert.match(md, /扣广告后一件剩/);
  assert.match(md, /每单广告费约 \$8\.39/);
  // 备货：没给库存、没给在途 → 首批往下限靠；三情景按"扣广告后"算
  assert.equal(r.dossier.restock.firstBatch, true);
  assert.equal(r.dossier.restock.recommend.side, 'lower');
  assert.equal(r.dossier.restock.qty, r.dossier.restock.qtyFloor.low);
  assert.equal(r.dossier.restock.scenarios.profitBasis, '扣广告后');
});

test('端到端（2026-12-02 补）：本地表里完全没有的新品（不锈钢宠物碗）→ 深挖自动联网找税号 + 核税率并进成本表', async () => {
  const {dutyLayersUS} = await import('../economics/duty-us.mjs');
  const {HTS_SEARCH_URL, HTS_EXPORT_URL, CHINA_TARIFFS_URL} = await import('../economics/duty-live.mjs');
  const EXPORT_7323 = fixture('hts.export.7323');
  const SEARCH_7323_93 = fixture('hts.search.7323-93');
  const LIST_TEXT = fixture('hts.china-tariffs.excerpt').text;

  const dutyWeb = {
    now: new Date('2026-12-02T12:00:00Z'),
    fetchImpl: async (url) => {
      if (url.startsWith(HTS_EXPORT_URL)) return {ok: true, json: async () => EXPORT_7323};
      if (url.startsWith(HTS_SEARCH_URL)) return {ok: true, json: async () => SEARCH_7323_93};
      if (url === CHINA_TARIFFS_URL) return {ok: true, arrayBuffer: async () => new Uint8Array([1]).buffer};
      throw new Error(`unexpected url ${url}`);
    },
    pdfToText: async () => ({ok: true, text: LIST_TEXT}),
    runLocal: async (name, input) => {
      if (name === 'hts-headings') return {ok: true, value: {headings: ['7323'], reason: '不锈钢宠物碗归 7323'}};
      const hit = input.candidates.find((c) => c.hts === '7323.93.00');
      return {ok: true, value: {id: hit.id, hts: hit.hts, reason: '不锈钢材质的日用碗'}};
    },
  };

  let seenDuty = null;
  const adapter = fakeAdapter({
    async getProduct() {
      return {
        id: 'B0PETBOWL1',
        title: 'Stainless Steel Pet Dog Cat Feeding Bowl Non-Slip 32oz',
        price: 24.99,
        currency: 'USD',
        onlineDate: '2025-06-01',
        buyboxSeller: 'PetCo',
      };
    },
    async getDetail() {
      return {
        id: 'B0PETBOWL1',
        dimsCm: [20, 20, 8],
        weightKg: 0.4,
        fulfillmentFee: 4.5,
        sellerName: 'PetCo',
        imageUrl: 'https://img',
      };
    },
    async getMarket() {
      return {id: '2975352011', name: 'Dog Bowls', quality: {returnRate: 4.2}, platformPeakSeason: null};
    },
    async quoteSupply(p) {
      seenDuty = p.duty ?? null;
      const d = dutyLayersUS({
        hts: p.duty?.hts,
        origin: p.duty?.origin ?? 'CN',
        date: '2026-12-02',
        live: p.duty?.live ?? null,
      });
      const dutyUsd = d.ok ? Math.round(2 * (d.totalPct / 100) * 100) / 100 : null;
      return {
        economics: {
          inputs: {
            price: {value: 24.99, source: 'mcp'},
            returnRate: {value: 4.2, source: 'mcp'},
            cogs: {value: 2, source: 'mcp', basis: '1688 报价'},
            freight: {value: 1.5, source: 'config', basis: '海运'},
            duty: d.ok
              ? {value: dutyUsd, source: 'official', basis: d.layers.map((l) => `${l.label} ${l.ratePct}%`).join(' + ')}
              : undefined,
            referralPct: {value: 15, source: 'official', basis: '佣金 15%'},
            fulfillment: {value: 4.5, source: 'official', basis: 'FBA'},
          },
          values: {
            cogsInPriceCurrency: 2,
            freightCost: 1.5,
            dutyCost: dutyUsd,
            referralFee: 3.75,
            fulfillmentFee: 4.5,
            returnCost: 0.4,
          },
        },
        unitBasis: {itemsPerPackage: 1, packageWeightKg: 0.4, quoteBasis: 'unit', note: ''},
        landed: {landedCostPerPackage: {lowUsd: 3.79}},
      };
    },
  });

  delete process.env.SORFTIME_WEB_DISABLED;
  try {
    const r = await runDeepDive({
      id: 'B0PETBOWL1',
      adapter,
      nodeId: '2975352011',
      keyword: 'stainless steel dog bowl',
      options: {budget: 1400, noSocial: true, variants: false},
      dutyWeb,
    });
    assert.equal(seenDuty?.hts, '7323.93.00', '本地表完全没有 7323，联网查出来传给了算账');
    assert.equal(seenDuty?.live?.base?.ratePct, 2, '基础税率来自 USITC 联网 2%');
    const dutyLine = r.dossier.costLines.find((l) => l.key === 'duty');
    assert.ok(dutyLine, '关税进成本表');
    assert.equal(dutyLine.usd, 0.29, '$2 × (2% + 0% + 12.5%) = $0.29');
    assert.match(dutyLine.basis, /联网核实/);
    assert.match(dutyLine.basis, /联网查美国海关税表找到候选 7323\.93\.00/);
    assert.match(dutyLine.basis, /以报关行为准/);
    assert.ok(!r.dossier.unknowns.some((u) => /关税/.test(u)));
  } finally {
    process.env.SORFTIME_WEB_DISABLED = '1';
  }

  // 离线模式下：本地表里没有这个新品 → 明确把原因写进 caveats，不静默留空
  const off = await runDeepDive({
    id: 'B0PETBOWL1',
    adapter,
    nodeId: '2975352011',
    keyword: 'stainless steel dog bowl',
    options: {budget: 1400, noSocial: true, variants: false},
  });
  assert.ok(off.dossier.caveats.some((c) => /关税未进表：没自动找到候选税号/.test(c)));
});

test('端到端（2026-12-03 补）：dive 透传 useLocal 给 quoteSupply，1688 全判不同款拒收假价时档案空出货款并写明拒收提示', async () => {
  let seenUseLocal = null;
  const adapter = fakeAdapter({
    async getProduct() {
      return {
        id: 'B0F8NQP59J',
        title: 'Wooden Cat Yarn Bowl',
        price: 32.99,
        currency: 'USD',
        onlineDate: '2025-07-02',
        buyboxSeller: 'Hotlea',
      };
    },
    async getDetail() {
      return {
        id: 'B0F8NQP59J',
        dimsCm: [22.9, 21.7, 11.8],
        weightKg: 0.449,
        fulfillmentFee: 6.89,
        platformFee: 4.77,
        sellerName: 'Hotlea',
        imageUrl: 'https://img',
      };
    },
    async getMarket() {
      return {
        id: '262671011',
        name: 'Yarn Storage',
        demand: {avgPrice: 24.43},
        quality: {returnRate: 3.56},
        platformPeakSeason: null,
      };
    },
    async quoteSupply(p) {
      seenUseLocal = p.useLocal;
      return {
        quote: null,
        economics: null,
        supplyMatch: {
          same: false,
          why: '1688 搜到 20 条候选均被本地模型判为不同款，已拒绝采用错误货价',
          queries: ['木质毛线碗'],
          rejectedCount: 20,
          rejectedSamples: [{title: '家用猫碗塑料碗猫咪幼猫食盆', reason: '塑料宠物食盆不符'}],
        },
        missing: ['1688 报价'],
        caveats: ['1688 自动找货被拒收'],
      };
    },
  });

  const r = await runDeepDive({
    id: 'B0F8NQP59J',
    adapter,
    nodeId: '262671011',
    keyword: 'yarn bowl',
    options: {budget: 1400, noSocial: true, variants: false, useLocal: true},
  });

  assert.equal(seenUseLocal, true, 'dive 必须把 useLocal 透传给 quoteSupply');
  assert.equal(r.dossier.totals.complete, false, '拒收假价后不能算出虚假的完整毛利');
  assert.ok(r.dossier.missing.includes('goods'), '货款留空');
  assert.ok(r.dossier.caveats.some((c) => /1688 找货已拒收错误报价/.test(c) && /家用猫碗塑料碗/.test(c)));
});

test('端到端（2026-12-03 补）：dive 把"采购组数"透传给 quoteSupply（默认 150 组，可覆盖）', async () => {
  const seen = [];
  const adapter = fakeAdapter({
    async quoteSupply(p) {
      seen.push({quantity: p.quantity, packages: p.packages});
      return {quote: null, economics: null, missing: ['1688 报价'], caveats: []};
    },
  });
  const base = {
    id: 'B0GX1HKZRN',
    adapter,
    nodeId: '1',
    keyword: 'laundry basket',
    options: {noSocial: true, variants: false},
  };
  await runDeepDive(base);
  await runDeepDive({...base, packages: 50});
  assert.deepEqual(seen[0], {quantity: 150, packages: 150}, '不指定时按 150 组分摊整票头程');
  assert.deepEqual(seen[1], {quantity: 150, packages: 50}, '显式组数必须原样传下去');
});

test('店铺画像（Shopee / TikTok / Temu，2026-12-09）：适配器有 getShopProfile 就查一次、并进对手那一组，档案里写得出"对手店铺是谁"', async () => {
  // 以前这三个平台档案里"对手是谁"一直是空的：适配器有取店铺档案的方法，深挖流程没调
  const base = {
    caps: {supplyQuote: true, patent: false, signals: false, keywords: false},
    quoteSupply: async () => null,
  };
  const opts = {noSocial: true, manualCost: {cogsUsd: 1.5, freightUsd: 0.4, fulfillmentUsd: 4.28}};
  // TikTok：按店名查
  const seen = [];
  const ttk = fakeAdapter({
    ...base,
    platform: 'tiktok',
    getProduct: async () => ({
      id: '1732432650496873246',
      title: 'Anti-Slip Squat Pad Set',
      price: 18.19,
      currency: 'USD',
      buyboxSeller: 'Yechi hot orders',
    }),
    getDetail: async () => ({
      id: '1732432650496873246',
      sellerName: 'Cozy Home Official',
      weightKg: null,
      dimsCm: null,
      fulfillmentFee: null,
    }),
    getShopProfile: async (key) => {
      seen.push(key);
      return {id: '7', name: 'Cozy Home', shopStar: 4.6, productCount: 77, fansCount: 1200, shopType: 'official'};
    },
  });
  const r = await run(ttk, opts, {id: '1732432650496873246', style: null, keyword: null});
  assert.deepEqual(seen, ['Cozy Home Official'], 'TikTok 按店名查');
  assert.equal(r.dossier.signals?.shop?.name, 'Cozy Home');
  assert.ok(
    renderDossierMarkdown(r.dossier).includes('- 对手店铺：Cozy Home（official，评分 4.6，在售 77 个商品，粉丝 1200）'),
    renderDossierMarkdown(r.dossier),
  );
  // Shopee：有店铺编号先按编号
  const seen2 = [];
  const shp = fakeAdapter({
    ...base,
    platform: 'shopee',
    getProduct: async () => ({id: '24279371580', title: 'Hanger', price: 2.1, currency: 'SGD'}),
    getDetail: async () => ({
      id: '24279371580',
      shopId: '123',
      sellerName: 'SG Home',
      weightKg: null,
      dimsCm: null,
      fulfillmentFee: null,
    }),
    getShopProfile: async (key) => {
      seen2.push(key);
      return {kind: 'shop', id: '123', name: 'SG Home', shopType: 'PREFERRED'};
    },
  });
  const r2 = await run(shp, opts, {id: '24279371580', style: null, keyword: null});
  assert.deepEqual(seen2, ['123']);
  assert.ok(
    renderDossierMarkdown(r2.dossier).includes('- 对手店铺：SG Home（PREFERRED）'),
    renderDossierMarkdown(r2.dossier),
  );
  // 取不到（回 null）：这一行不出，档案照样出
  const none = fakeAdapter({
    ...base,
    platform: 'temu',
    getProduct: async () => ({id: '606547694435389', title: 'Hook Rack', price: 3.02, currency: 'USD'}),
    getDetail: async () => ({
      id: '606547694435389',
      sellerName: 'X',
      weightKg: null,
      dimsCm: null,
      fulfillmentFee: null,
    }),
    getShopProfile: async () => null,
  });
  const r3 = await run(none, opts, {id: '606547694435389', style: null, keyword: null});
  assert.equal(r3.dossier.signals?.shop ?? null, null);
  assert.ok(!renderDossierMarkdown(r3.dossier).includes('对手店铺'));
});

test('Temu 全托管供货价账（2026-12-09）：给了供货价 / 扣点率 / 国内段单价，档案按供货价算、不卡履约和关税；不给时照旧并写明那本账对全托管不成立', async () => {
  const base = {
    platform: 'temu',
    caps: {supplyQuote: false, patent: false, signals: false, keywords: false},
    getProduct: async () => ({id: '606547694435389', title: 'Mop Hook Rack', price: 3.02, currency: 'USD'}),
    getDetail: async () => ({id: '606547694435389', weightKg: null, dimsCm: null, fulfillmentFee: null}),
  };
  // 手工给的重量走 runDeepDive 的 manual 参数（和命令行 --weight-kg 同一个入口）
  const extra = {id: '606547694435389', style: null, keyword: null, manual: {weightKg: 0.5}};
  // 给齐了：拿货价按 --cogs-usd 0.8 美元 × 7.2 = 5.76 元；扣点 = (3.02 − 1) × 8% × 7.2；国内段 = 2 元/kg × 0.5kg
  const r = await run(
    fakeAdapter(base),
    {
      noSocial: true,
      manualCost: {cogsUsd: 0.8},
      temuSupply: {supplyPriceCny: 15, commissionPct: 8, shippingFeeUsd: 1, domesticFreightPerKgCny: 2},
    },
    extra,
  );
  assert.equal(r.temu?.ok, true, JSON.stringify(r.temu));
  const commission = 2.02 * 0.08 * 7.2;
  assert.ok(Math.abs(r.temu.grossProfitCny - (15 - commission - 1 - 5.76)) < 0.02, JSON.stringify(r.temu));
  assert.equal(r.dossier.accountModel, 'temu-supply');
  assert.equal(r.dossier.totals.price, 2.08, '档案里的"售价"是供货价折美元，不是榜上的 3.02');
  assert.ok(Math.abs(r.dossier.totals.grossMarginPct - r.temu.grossMarginPct) < 0.5, JSON.stringify(r.dossier.totals));
  assert.ok(
    !r.dossier.checks.some((c) => c.id === 'fba-share' || c.id === 'duty'),
    '供货价账里没有履约费和关税，这两条不判',
  );
  const md = renderDossierMarkdown(r.dossier);
  assert.ok(md.includes('| 货款 | $0.8 |'), md);
  assert.ok(md.includes('Temu 全托管供货价账：表里的"售价"是你报的供货价'), md);
  assert.ok(md.includes('保本拿货价'), md);
  // 不给这几个数：照旧是原来的账，档案里不挂供货价账
  const r2 = await run(fakeAdapter(base), {noSocial: true, manualCost: {cogsUsd: 0.8}}, extra);
  assert.equal(r2.temu ?? null, null);
  assert.equal(r2.dossier.accountModel, null);
  assert.equal(r2.dossier.totals.price, 3.02);
  // 给了一半：账没算成，写明缺什么、原来的成本行对全托管不成立
  const r3 = await run(
    fakeAdapter(base),
    {noSocial: true, manualCost: {cogsUsd: 0.8}, temuSupply: {supplyPriceCny: 15}},
    extra,
  );
  assert.equal(r3.temu.ok, false);
  assert.ok(
    r3.temu.missing.includes('后台扣点率') && r3.temu.missing.includes('国内段运费单价'),
    JSON.stringify(r3.temu.missing),
  );
  assert.equal(r3.dossier.accountModel, null);
  const md3 = renderDossierMarkdown(r3.dossier);
  assert.ok(md3.includes('Temu 供货价账没算成（缺后台扣点率、国内段运费单价），上面的成本行是跨境模板'), md3);
});
