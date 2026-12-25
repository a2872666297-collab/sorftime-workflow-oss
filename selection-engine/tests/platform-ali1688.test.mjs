// 固定汇率快照（测试专用，见 _fx.mjs）：汇率必须联网之后，离线测试自己钉一份确定的数
import './_fx.mjs';
// platform-ali1688.test.mjs — 1688 供应链适配器回归测试
//
// 三条被审查的硬要求，全部在这里钉死：
//   1. 阶梯价必须如实表达区间与 MOQ，不许取中位数/均值冒充确定报价；
//      "相似品挂牌价" ≠ "同款报价"，字段名必须区分。
//   2. price=0 / 空串 / 缺失 = 没采到，不是 0 元（实测 similar_product 20 条里 17 条 price=0）。
//   3. 1688 的销量是批发件数，不得与零售月销混用；marketRecord 里必须写清口径。
//
// 夹具来源（都是真实响应，见 fixtures/README.md）：
//   ali1688.product_search.historical-tiers.json  demo_raw.jsonl 2026-11-16 真实响应（含 3 层阶梯价）
//   ali1688.product_request.586139926809.json     2026-11-24 本次真实调用（同款报价，单层 ≥1）
//   ali1688.similar_product.kitchen-rack.json     2026-11-24 本次真实调用（相似品挂牌价，17/20 条 price=0）
//   ali1688.product_search_from_image.shelving.json 2026-11-24 本次真实调用（图搜，无阶梯价字段）
import test from 'node:test';
import assert from 'node:assert';
import {readFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

import {
  parseQuantityRule,
  parseTierPrice,
  parseWholesaleTiers,
  unitPriceAtQty,
} from '../platforms/ali1688/price-tiers.mjs';
import {estimateLandedCost} from '../platforms/ali1688/cost.mjs';
import {
  offerBasis,
  normalizeOffer,
  fromProductSearch,
  fromProductRequest,
  fromSimilarProduct,
  fromImageSearch,
} from '../platforms/ali1688/product.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fx = (name) => JSON.parse(readFileSync(join(here, '../platforms/ali1688/fixtures', `${name}.json`), 'utf8'));

const tiersFixture = fx('ali1688.product_search.historical-tiers');
const offers = (raw) => raw.data ?? [];
const byId = (raw, id) => offers(raw).find((o) => o.product_id === id);

// ─────────────────────────────────────────────────────────────────────────────
// 1. 阶梯价解析：区间如实表达，MOQ 如实表达
// ─────────────────────────────────────────────────────────────────────────────

test('批发量词解析：≥ / ~ 区间 / PCS 与 张 单位', () => {
  assert.deepEqual(parseQuantityRule('≥1000个'), {raw: '≥1000个', minQty: 1000, maxQty: null, unit: '个'});
  assert.deepEqual(parseQuantityRule('5000~499999张'), {
    raw: '5000~499999张',
    minQty: 5000,
    maxQty: 499999,
    unit: '张',
  });
  assert.deepEqual(parseQuantityRule('3000~9999PCS'), {raw: '3000~9999PCS', minQty: 3000, maxQty: 9999, unit: 'PCS'});
  assert.deepEqual(parseQuantityRule('1个起批'), {raw: '1个起批', minQty: 1, maxQty: null, unit: '个'});
  // 认不出的形态不许猜成 1
  assert.equal(parseQuantityRule('面议').minQty, null);
  assert.equal(parseQuantityRule('').minQty, null);
});

test('单层价格可能是区间字符串：2.5-3.8 元/件 保留上下界，不塌缩成一个数', () => {
  const p = parseTierPrice('2.5-3.8');
  assert.equal(p.isRange, true);
  assert.equal(p.lowCny, 2.5);
  assert.equal(p.highCny, 3.8);
  assert.equal(parseTierPrice('￥2.50').lowCny, 2.5);
  assert.equal(parseTierPrice('￥2.50').isRange, false);
  // 0 是"没采到"，不是免费
  assert.equal(parseTierPrice('0').lowCny, null);
  assert.equal(parseTierPrice('').lowCny, null);
});

test('真实 3 层阶梯价：区间 0.01-0.03、MOQ=1000，且绝不给出代表价', () => {
  const item = byId(tiersFixture, '649388960096');
  assert.equal(item.wholesale_price_range.length, 3); // 1000~4999@0.03 / 5000~9999@0.02 / ≥10000@0.01
  const t = parseWholesaleTiers(item.wholesale_price_range, {fallbackMoq: item.min_order_quantity});

  assert.equal(t.tierCount, 3);
  assert.equal(t.quantityBasis, 'tiered');
  assert.equal(t.minOrderQty, 1000); // 第一层起订量，不是"任意数量都能拿到最低价"
  assert.equal(t.priceMinCny, 0.01);
  assert.equal(t.priceMaxCny, 0.03);
  assert.equal(t.isRange, true);
  assert.equal(t.unitPriceCny, null); // ← 关键：没有确定报价

  // 反例守卫：中位数 0.02 恰好是中间那层，一旦有人"取中间值"这条会挂
  assert.notEqual(t.unitPriceCny, 0.02);
  assert.equal(t.tiers[1].unitLowCny, 0.02);
  assert.equal(t.tiers[1].minQty, 5000);
});

test('unitPriceAtQty：只有给定量落在某一层内才给价，低于 MOQ 时明说不够', () => {
  const item = byId(tiersFixture, '649388960096');
  const t = parseWholesaleTiers(item.wholesale_price_range, {fallbackMoq: item.min_order_quantity});

  assert.deepEqual(
    {price: unitPriceAtQty(t, 6000).unitPriceCny, tier: unitPriceAtQty(t, 6000).tierIndex},
    {price: 0.02, tier: 1},
  );
  assert.equal(unitPriceAtQty(t, 10000).unitPriceCny, 0.01);
  assert.equal(unitPriceAtQty(t, 1000).unitPriceCny, 0.03);
  assert.equal(unitPriceAtQty(t, 20000).unitPriceCny, 0.01); // 落在最后一层（maxQty=null 视为 +∞）

  const below = unitPriceAtQty(t, 500);
  assert.equal(below.unitPriceCny, null);
  assert.equal(below.reason, 'below-moq');
  assert.equal(below.requiredMoq, 1000);
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. 相似品挂牌价 ≠ 同款报价
// ─────────────────────────────────────────────────────────────────────────────

test('报价口径由工具决定：只有 product_request/variations 才算同款报价', () => {
  assert.deepEqual(offerBasis('ali1688_product_request'), {
    priceBasis: 'own-offer',
    isSameProductQuote: true,
    sourceTool: 'ali1688_product_request',
  });
  assert.equal(offerBasis('ali1688_product_variations').isSameProductQuote, true);
  for (const tool of ['ali1688_product_search', 'ali1688_product_search_from_image', 'ali1688_similar_product']) {
    const b = offerBasis(tool);
    assert.equal(b.isSameProductQuote, false, tool);
    assert.equal(b.priceBasis, 'similar-listing', tool);
  }
});

test('相似品：价格只落 similarListingPriceCny，绝不冒充 ownOfferPriceCny', () => {
  const raw = fx('ali1688.similar_product.kitchen-rack');
  const item = raw.data.find((x) => x.product_id === '586139926809'); // 77 元，MOQ 1，30天 90 件
  const o = normalizeOffer(item, {tool: 'ali1688_similar_product'});

  assert.equal(o.isSameProductQuote, false);
  assert.equal(o.similarListingPriceCny, 77);
  assert.equal(o.ownOfferPriceCny, undefined); // 字段根本不存在 → 下游不可能误用
  assert.equal(o.minOrderQty, 1);
  assert.match(o.comparabilityNote, /相似品|挂牌价/);
});

test('同款报价：product_request 的价格进 ownOfferPriceCny', () => {
  const raw = fx('ali1688.product_request.586139926809');
  const o = normalizeOffer(raw.data, {tool: 'ali1688_product_request'});

  assert.equal(o.isSameProductQuote, true);
  assert.equal(o.ownOfferPriceCny, 77);
  assert.equal(o.similarListingPriceCny, undefined);
  assert.equal(o.minOrderQty, 1);
  assert.equal(o.sales30, 90);
  assert.equal(o.stockCount, 15518);
  assert.equal(o.skuCount, 45);
});

test('price=0 视为没采到：similar_product 20 条里 17 条 price=0 不得变成 0 元报价', () => {
  const raw = fx('ali1688.similar_product.kitchen-rack');
  const norm = raw.data.map((it) => normalizeOffer(it, {tool: 'ali1688_similar_product'}));

  const zeroRaw = norm.filter((o) => o.similarListingPriceCny === 0);
  assert.equal(zeroRaw.length, 0, 'price=0 被当成真实价格了');
  const missing = norm.filter((o) => o.similarListingPriceCny === null);
  assert.equal(missing.length, 17); // 实测 17/20 条 price=0
  assert.ok(missing.every((o) => o.missing.includes('price')));
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. 到岸成本模型
// ─────────────────────────────────────────────────────────────────────────────

test('到岸成本：人民币/美元双标，汇率标 source=config；头程只认 freight-rates 那张表（含整票最低收费）', () => {
  const c = estimateLandedCost({
    unitPriceCny: {min: 0.01, max: 0.03},
    moq: 1000,
    weightKg: 0.02,
    exchangeRate: 7.2,
  });

  assert.equal(c.ok, true);
  assert.equal(c.exchangeRate.usdCny, 7.2);
  assert.equal(c.exchangeRate.source, 'config');
  assert.equal(c.currency.quote, 'CNY');

  // 单件价双币：0.03 CNY / 7.2 = 0.004167 USD（保留 4 位，不能 round 成 0）
  assert.equal(c.unitPrice.highCny, 0.03);
  assert.equal(c.unitPrice.highUsd, 0.0042);
  assert.equal(c.unitPrice.isRange, true);
  assert.equal(c.unitPrice.unitPriceCny, undefined); // 没有确定单值

  // 头程：海运普船参考价 7.5–20 元/kg；1000 件 × 0.02kg = 20kg，低价 150 元低于整票最低收费 350 元 → 按最低收费
  assert.equal(c.freight.channel, '海运普船');
  assert.equal(c.freight.source, 'config');
  assert.equal(c.freight.status, 'approx', '公开报价整理的参考价必须标未核实');
  assert.deepEqual(c.freight.priceCnyPerKg, {low: 7.5, high: 20, mid: 13.75});
  assert.deepEqual(c.freight.rangeCny, {low: 0.47, high: 0.52, mid: 0.47}, '单件头程区间：低价档触发整票最低收费');
  assert.equal(c.freight.perUnitCny, 0.47, '单值字段取中值');
  assert.equal(c.freight.minChargeCny, 350);
  assert.equal(c.freight.quoteUsed, false);

  // 到岸成本 = 采购价 + 单件头程，区间不打成单值；另给中值供只认一个数的下游
  assert.ok(c.landedCostPerUnit.lowCny > c.unitPrice.lowCny);
  assert.ok(c.landedCostPerUnit.highCny > c.landedCostPerUnit.lowCny);
  assert.ok(
    c.landedCostPerUnit.midCny >= c.landedCostPerUnit.lowCny &&
      c.landedCostPerUnit.midCny <= c.landedCostPerUnit.highCny,
  );
  assert.ok(!('avgCny' in c.landedCostPerUnit));

  // 起订量占用资金 = 1000 × 0.03 = 30 CNY（货款部分）；总额再加减掉文件费的整票头程
  assert.equal(c.moqCapital.goodsHighCny, 30);
  assert.equal(c.moqCapital.goodsLowCny, 10);
  assert.equal(c.moqCapital.goodsHighUsd, 4.1667);
  assert.equal(c.moqCapital.totalLowCny, 10 + 350 + 120);
  assert.equal(c.moqCapital.totalHighCny, 30 + 400 + 120);
});

test('到岸成本：货代报价优先、快船没参考价就算不出、缺重量就缺到岸，都不填 0 冒充', () => {
  // 给了货代报价：以报价为准，不再用参考区间
  const quoted = estimateLandedCost({
    unitPriceCny: 10,
    moq: 1,
    weightKg: 1,
    quantity: 100,
    channel: '海运快船',
    quoteCnyPerKg: 12,
    exchangeRate: 7.2,
  });
  assert.equal(quoted.ok, true);
  assert.equal(quoted.freight.quoteUsed, true);
  assert.deepEqual(quoted.freight.priceCnyPerKg, {low: 12, high: 12, mid: 12});
  assert.equal(quoted.freight.perUnitCny, 13.2, '(12 × 100 + 文件费 120) ÷ 100');
  assert.equal(quoted.freight.status, '待核');

  // 快船没有可用的参考单价 → 如实算不出
  const fast = estimateLandedCost({
    unitPriceCny: 10,
    moq: 1,
    weightKg: 1,
    quantity: 10,
    channel: '海运快船',
    exchangeRate: 7.2,
  });
  assert.equal(fast.ok, false);
  assert.ok(fast.missing.includes('freightPrice'));
  assert.equal(fast.landedCostPerUnit, null);

  // 缺重量和尺寸
  const c = estimateLandedCost({unitPriceCny: 77, moq: 1, weightKg: null, exchangeRate: 7.2});
  assert.equal(c.ok, false);
  assert.ok(c.missing.includes('weightKg'));
  assert.equal(c.landedCostPerUnit, null);
  assert.ok(c.unitPrice.highCny === 77); // 已知的部分仍然给出
});

test('到岸成本：单价 0 / 非法汇率 / 未知渠道直接拒绝，不当免费货', () => {
  const zero = estimateLandedCost({unitPriceCny: 0, moq: 1, weightKg: 1, exchangeRate: 7.2});
  assert.equal(zero.ok, false);
  assert.ok(zero.missing.includes('unitPriceCny'));
  assert.equal(zero.unitPrice, null);

  assert.throws(() => estimateLandedCost({unitPriceCny: 1, moq: 1, weightKg: 1, exchangeRate: 0}), /exchangeRate/);
  assert.throws(
    () => estimateLandedCost({unitPriceCny: 1, moq: 1, weightKg: 1, channel: 'air-mail', exchangeRate: 7.2}),
    /channel/,
  );
});

test('到岸成本：给税号按官方分层算关税；给尺寸按计费重（泡货取体积重）；不给税号标"未计"', () => {
  // 洗衣篮：一组货款 34 元、实重 1.016kg、包装 33.5×30×5cm（体积重 0.8375kg < 实重）
  const c = estimateLandedCost({
    unitPriceCny: 34,
    moq: 1,
    weightKg: 1.016,
    dimsCm: [33.5, 30, 5],
    quantity: 50,
    duty: {hts: '6307.90.98'},
    exchangeRate: 7.2,
  });
  assert.equal(c.ok, true);
  assert.equal(c.duty.calculated, true);
  assert.equal(c.duty.totalPct, 27, '7% + 7.5% + 12.5%');
  assert.deepEqual(c.duty.perUnitCny, {low: 9.18, high: 9.18});
  assert.equal(c.freight.chargeableWeightKg, 1.016);
  assert.equal(c.freight.bulkyLight, false);
  // 头程：50 组 × 1.016kg = 50.8kg；低价档 7.5 × 50.8 = 381 元（高于最低收费 350）+ 文件费 120，摊到每组 10.02 元
  assert.equal(c.landedCostPerUnit.lowCny, 53.2, '34 + 头程 10.02 + 关税 9.18');
  assert.equal(c.landedCostPerUnit.highCny, 65.9, '34 + 头程 22.72 + 关税 9.18');

  // 泡货：实重 0.6kg、50×40×30cm → 体积重 10kg，按 10kg 计费
  const bulky = estimateLandedCost({
    unitPriceCny: 20,
    moq: 1,
    weightKg: 0.6,
    dimsCm: [50, 40, 30],
    quantity: 100,
    exchangeRate: 7.2,
  });
  assert.equal(bulky.freight.chargeableWeightKg, 10);
  assert.equal(bulky.freight.bulkyLight, true);
  assert.equal(bulky.freight.perUnitCny, 138.7, '参考价中值 13.75 × 10kg × 100 件 + 文件费 120，摊到每件');

  // 不给税号：按 config 的 0 计，但明确标"未计"
  const noHts = estimateLandedCost({unitPriceCny: 34, moq: 1, weightKg: 1, quantity: 50, exchangeRate: 7.2});
  assert.equal(noHts.duty.calculated, false);
  assert.equal(noHts.duty.totalPct, 0);
  assert.ok(noHts.duty.warnings.some((w) => /未计/.test(w)));
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. 记录映射：批发件数口径 ≠ 零售月销
// ─────────────────────────────────────────────────────────────────────────────

test('productRecord 映射：销量字段带批发口径说明，不冒充零售月销', () => {
  const raw = fx('ali1688.product_search.historical-tiers');
  const out = fromProductSearch(raw, {tool: 'ali1688_product_search'});
  assert.ok(out.products.length >= 3);
  const copyPaper = out.products.find((p) => p.id === '547675882392');

  assert.equal(copyPaper.platform, 'ali1688');
  assert.equal(copyPaper.salesMonthly, 27489000);
  assert.equal(copyPaper.supply.salesBasis, 'wholesale-units');
  assert.equal(copyPaper.supply.salesWindowDays, 30);
  assert.ok(
    copyPaper.notes.some((n) => /批发/.test(n)),
    '缺批发件数口径说明',
  );
  assert.ok(copyPaper.notes.some((n) => /零售/.test(n)));
  // 3 层阶梯价 → 契约 price 留空，避免把第一层价当成"这个品的价格"
  const threeTier = out.products.find((p) => p.id === '649388960096');
  assert.equal(threeTier.price, null);
  assert.equal(threeTier.supply.priceRangeCny.isRange, true);
  assert.equal(threeTier.supply.priceRangeCny.min, 0.01);
  assert.equal(threeTier.supply.priceRangeCny.max, 0.03);
  assert.equal(threeTier.supply.minOrderQty, 1000);
  assert.ok(threeTier.notes.some((n) => /阶梯|区间/.test(n)));
});

test('productRecord：单层 ≥1 的同款报价可以进 price，但必须标口径', () => {
  const raw = fx('ali1688.product_request.586139926809');
  const out = fromProductRequest(raw);
  assert.equal(out.product.id, '586139926809');
  assert.equal(out.product.price, 77);
  assert.equal(out.product.supply.priceBasis, 'own-offer');
  assert.equal(out.product.supply.isSameProductQuote, true);
  assert.equal(out.product.supply.quantityBasis, 'single-tier');
  assert.equal(out.product.supply.minOrderQty, 1);
});

test('图搜响应没有阶梯价字段：quantityBasis=none，不许伪造层级', () => {
  const raw = fx('ali1688.product_search_from_image.shelving');
  const out = fromImageSearch(raw);
  assert.equal(out.products.length, 20);
  const o = out.products[0];
  assert.equal(o.supply.quantityBasis, 'none');
  assert.equal(o.supply.tierCount, 0);
  assert.equal(o.supply.priceBasis, 'similar-listing');
  assert.equal(o.price, 53); // 图搜给的是单一挂牌价
  assert.ok(out.notes.some((n) => /图搜/.test(n)));
});

test('variations：真实返回"暂无相关数据" → dataAvailable=false，不编空数组当没变体', () => {
  const out = fromSimilarProduct({doc: {}, data: '暂无相关数据'});
  assert.equal(out.products.length, 0);
  assert.equal(out.dataAvailable, false);
});

test('normalizeOffer：详情全零占位标 placeholder=true / dataState=unknown，不写成 0 元', () => {
  const o = normalizeOffer(
    {
      product_id: '1',
      title: '占位商品',
      price: 0,
      wholesale_price_range: [],
      min_order_quantity: 0,
      stock_count: 0,
      sku_count: 0,
      sales_of_30d: 0,
    },
    {tool: 'ali1688_product_request'},
  );
  assert.equal(o.placeholder, true);
  assert.equal(o.dataState, 'unknown');
  assert.equal(o.priceCny, null);
  assert.ok(o.missing.includes('placeholder'));
  assert.match(o.placeholderReason, /全零占位/);
  const real = normalizeOffer(
    {
      product_id: '2',
      title: '真实商品',
      price: 5,
      wholesale_price_range: [],
      min_order_quantity: 2,
      stock_count: 100,
      sku_count: 3,
      sales_of_30d: 10,
    },
    {tool: 'ali1688_product_request'},
  );
  assert.equal(real.placeholder, false);
  assert.equal(real.dataState, 'ok');
});
