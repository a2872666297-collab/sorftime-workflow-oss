// coverage-f009-adapters.test.mjs — 审计发现 F-009：7 个 platforms/<平台>/adapter.mjs 原本没有直接测试。
//
// 适配器只做声明：平台目录里的模块、能力名 → 函数引用。这里逐条断言声明内容：
// 目录下每个模块都在册、能力名集合与预期一致、fn 就是模块导出本身（没包新逻辑）、native/about 都写明。
// 全程不调用任何平台函数，离线、无请求。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {CAPABILITIES} from '../platforms/core/protocol.mjs';
import * as ali1688Mod from '../platforms/ali1688/adapter.mjs';
import * as amazonMod from '../platforms/amazon/adapter.mjs';
import * as shopeeMod from '../platforms/shopee/adapter.mjs';
import * as socialMod from '../platforms/social/adapter.mjs';
import * as temuMod from '../platforms/temu/adapter.mjs';
import * as tiktokMod from '../platforms/tiktok/adapter.mjs';
import * as walmartMod from '../platforms/walmart/adapter.mjs';

const PLATFORMS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'platforms');
const CAPABILITY_SET = new Set(CAPABILITIES);

/** 每个适配器的期望声明：目录、在册模块、能力名清单（从适配器现状冻结；变了要回来同步这份断言） */
const EXPECTED = [
  {
    name: 'ali1688',
    mod: ali1688Mod,
    modules: ['config', 'cost', 'price-tiers', 'product'],
    caps: ['supply.exchangeRate', 'supply.landedCost', 'supply.priceTiers'],
    nativeCaps: 'null',
  },
  {
    name: 'amazon',
    mod: amazonMod,
    modules: ['index', 'ads', 'analysis', 'catalog', 'cli', 'favorites', 'keyword', 'market', 'product', 'seller'],
    caps: [
      'ads.structure',
      'cli.aiReport',
      'cli.brandProfile',
      'cli.buyerQuestions',
      'cli.imageSimilar',
      'cli.realtimeSerp',
      'cli.realtimeStatus',
      'cli.refreshProduct',
      'cli.salesHistory',
      'favorites.add',
      'favorites.del',
      'favorites.dicts',
      'favorites.list',
      'favorites.move',
      'keyword.competitor',
      'keyword.detail',
      'keyword.extends',
      'keyword.list',
      'keyword.relation',
      'keyword.search',
      'keyword.trend',
      'market.categoryReport',
      'market.categorySearch',
      'market.categoryTopProducts',
      'market.categoryTree',
      'market.categoryTrend',
      'market.seeds',
      'meta.creditLeft',
      'meta.serverTime',
      'product.content',
      'product.customersSay',
      'product.history',
      'product.rankingTrend',
      'product.reviews',
      'product.search',
      'product.similarFeatures',
      'product.trafficTerms',
      'product.trend',
      'product.variationSalesTrend',
      'product.variations',
      'seller.detail',
      'seller.search',
    ],
    nativeCaps: 'object',
  },
  {
    name: 'shopee',
    mod: shopeeMod,
    modules: ['index', 'catalog', 'favorites', 'market', 'product', 'shop', 'trend'],
    caps: [
      'favorites.add',
      'favorites.del',
      'favorites.dicts',
      'favorites.list',
      'favorites.move',
      'keyword.detail',
      'keyword.list',
      'keyword.relation',
      'market.categoryTree',
      'market.categoryTrend',
      'market.seeds',
      'product.content',
      'product.detail',
      'product.search',
      'product.trend',
      'seller.detail',
    ],
    nativeCaps: 'object',
  },
  {
    name: 'social',
    mod: socialMod,
    modules: ['index'],
    caps: [
      'social.quoraAnswers',
      'social.quoraQuestion',
      'social.quoraSearch',
      'social.redditComments',
      'social.redditPost',
      'social.redditSearch',
    ],
    nativeCaps: 'object',
  },
  {
    name: 'temu',
    mod: temuMod,
    modules: ['index', 'catalog', 'market', 'product', 'trend'],
    caps: [
      'market.categoryReport',
      'market.categoryTree',
      'market.seeds',
      'product.detail',
      'product.search',
      'product.trend',
      'seller.detail',
    ],
    nativeCaps: 'object',
  },
  {
    name: 'tiktok',
    mod: tiktokMod,
    modules: ['index', 'content', 'market', 'product', 'trend'],
    caps: [
      'content.author',
      'content.authors',
      'content.brands',
      'content.video',
      'content.videoTags',
      'content.videos',
      'market.categoryReport',
      'market.categoryTree',
      'market.categoryTrend',
      'market.seeds',
      'product.detail',
      'product.search',
      'product.trend',
      'seller.detail',
      'seller.search',
      'seller.shops',
    ],
    nativeCaps: 'object',
  },
  {
    name: 'walmart',
    mod: walmartMod,
    modules: ['index', 'favorites', 'keyword', 'market', 'product', 'seller', 'trend'],
    caps: [
      'favorites.add',
      'favorites.del',
      'favorites.dicts',
      'favorites.list',
      'favorites.move',
      'keyword.detail',
      'keyword.extends',
      'keyword.list',
      'keyword.relation',
      'keyword.search',
      'market.categoryReport',
      'market.categoryTree',
      'market.seeds',
      'product.content',
      'product.detail',
      'product.search',
      'product.trafficTerms',
      'product.trend',
      'seller.variationSales',
    ],
    nativeCaps: 'object',
  },
];

for (const exp of EXPECTED) {
  test(`适配器 ${exp.name}：声明齐全、目录里的平台模块都在册、能力名与映射一致`, () => {
    const adapter = exp.mod.adapter;
    assert.equal(exp.mod.default, adapter, 'default 导出就是 adapter 本身');
    assert.equal(adapter.kind, 'platform');
    assert.equal(adapter.platform, exp.name);
    assert.equal(adapter.dir, exp.name);
    assert.equal(Object.isFrozen(adapter), true);
    assert.equal(Object.isFrozen(adapter.capabilities), true);
    assert.equal(typeof adapter.notes, 'string');

    // 目录里除 adapter.mjs 外的所有 .mjs 都登记进了 modules，且没有多登记不存在的名字
    const onDisk = readdirSync(join(PLATFORMS_DIR, exp.name))
      .filter((f) => f.endsWith('.mjs') && f !== 'adapter.mjs')
      .map((f) => f.replace(/\.mjs$/, ''))
      .sort();
    assert.deepEqual(onDisk, [...exp.modules].sort());
    assert.deepEqual([...adapter.moduleNames], exp.modules);
    for (const [name, mod] of Object.entries(adapter.modules)) {
      assert.equal(typeof mod, 'object', `模块 ${name} 要是模块命名空间对象`);
      assert.ok(Object.keys(mod).length > 0, `模块 ${name} 不能是空模块`);
    }

    // 能力名清单与冻结的预期一致（多一个少一个都算声明变了）
    assert.deepEqual(adapter.capabilityNames, [...exp.caps].sort());
    assert.equal(Object.keys(adapter.capabilities).length, exp.caps.length);
    for (const name of exp.caps) {
      const entry = adapter.capabilities[name];
      assert.equal(CAPABILITY_SET.has(name), true, `能力名 ${name} 要在词表内`);
      assert.equal(Object.isFrozen(entry), true);
      assert.equal(typeof entry.fn, 'function', `${name} 的 fn 要是函数`);
      assert.equal(
        entry.fn,
        adapter.modules[entry.module][entry.export],
        `${name} 的 fn 必须是 ${entry.module}.${entry.export} 本身`,
      );
      assert.equal(typeof entry.native, 'string');
      assert.ok(entry.native.trim().length > 0, `${name} 要写明 native 工具/端点名`);
      assert.equal(typeof entry.about, 'string');
      assert.ok(entry.about.trim().length > 0, `${name} 要写明 about`);
      assert.equal(typeof entry.module, 'string');
      assert.equal(typeof entry.export, 'string');
    }

    // 自报能力清单的函数：1688 没这项（返回 null），其它平台返回对象
    assert.equal(typeof adapter.nativeCapabilities, 'function');
    const native = adapter.nativeCapabilities();
    if (exp.nativeCaps === 'null') assert.equal(native, null);
    else assert.equal(typeof native, 'object');
  });
}

test('适配器的平台边界：1688 只有 supply.*、tiktok 不登记 keyword/ads、amazon 不登记 product.detail、walmart 有收藏夹', () => {
  const ali = ali1688Mod.adapter;
  assert.equal(
    ali.capabilityNames.every((n) => n.startsWith('supply.')),
    true,
  );
  assert.equal(ali.capabilities['supply.priceTiers'].fn, ali.modules['price-tiers'].parseWholesaleTiers);
  assert.equal(ali.capabilities['supply.landedCost'].fn, ali.modules.cost.estimateLandedCost);
  assert.equal(ali.capabilities['supply.exchangeRate'].fn, ali.modules.cost.resolveExchangeRate);

  const tiktok = tiktokMod.adapter;
  assert.equal(
    tiktok.capabilityNames.some((n) => n.startsWith('keyword.') || n.startsWith('ads.')),
    false,
  );
  assert.equal(tiktok.capabilities['content.videos'].native, 'tiktok_video_search_from_name');
  assert.equal(tiktok.capabilities['market.categoryReport'].native, 'tiktok_category_search');
  assert.equal(tiktok.capabilityNames.includes('seller.search'), true);

  const amazon = amazonMod.adapter;
  assert.equal(amazon.capabilityNames.includes('product.detail'), false, 'amazon 故意不登记 product.detail');
  assert.equal(amazon.capabilities['keyword.detail'].module, 'index');
  assert.equal(amazon.capabilities['keyword.detail'].export, 'fetchKeyword');
  assert.equal(amazon.capabilities['keyword.detail'].native, 'keyword_detail');
  assert.equal(amazon.capabilities['ads.structure'].export, 'fetchAdStructure');
  assert.equal(amazon.modules.index.fetchMarket, amazon.capabilities['market.categoryReport'].fn);

  const walmart = walmartMod.adapter;
  assert.equal(
    walmart.capabilityNames.some((n) => n.startsWith('ads.') || n.startsWith('content.')),
    false,
  );
  for (const n of ['favorites.list', 'favorites.dicts', 'favorites.add', 'favorites.del', 'favorites.move']) {
    assert.equal(walmart.capabilities[n].module, 'favorites');
  }
  assert.equal(walmart.capabilities['favorites.add'].export, 'addFavorite');
  assert.equal(walmart.capabilities['seller.variationSales'].native, 'walmart_product_variation_sales_by_product_id');

  const shopee = shopeeMod.adapter;
  assert.equal(shopee.capabilityNames.includes('market.categoryReport'), false, 'Shopee 没有类目统计能力');
  assert.equal(shopee.capabilityNames.includes('keyword.list'), true);
  assert.equal(shopee.capabilities['keyword.detail'].native, 'shopee_keyword_search');

  const temu = temuMod.adapter;
  assert.equal(
    temu.capabilityNames.some((n) => n.startsWith('keyword.')),
    false,
  );
  assert.equal(temu.capabilities['product.search'].native, 'temu_product_search');
  assert.equal(temu.capabilities['seller.detail'].export, 'fetchShopRequest');

  const social = socialMod.adapter;
  assert.equal(
    social.capabilityNames.every((n) => n.startsWith('social.')),
    true,
  );
  assert.equal(social.capabilities['social.redditSearch'].native, 'reddit_post_search');
  assert.equal(social.capabilities['social.quoraAnswers'].fn, social.modules.index.quoraAnswers);
});
