// platform-seams.test.mjs — 上层不许绕过平台注册表（2026-12-14）
//
// 为什么要有这份测试：
//   平台协议（platforms/core/protocol.mjs）+ 注册表（platforms/index.mjs）把"平台能力在哪、叫什么"
//   收进各平台的 adapter.mjs。要让"换平台不改上层"真的成立，上层就不能再自己写平台路径。
//   这份测试盯两件事：
//     ① programs/ 下不许出现"运行时动态 import 真平台模块"的写法（要平台能力 → getAdapter(平台) + 能力名）；
//     ② programs/ 下静态直连平台模块的清单冻结在下面：新增一条要先登记，逼着人先想一想能不能走注册表。
//   只做静态扫描 + 加载注册表，全程离线，不发任何请求。
import './_offline.mjs';
import {readBlueoceanSourceSync} from './_blueocean-source.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {basename, dirname, join, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const programsDir = join(here, '..', 'programs');
const {PLATFORM_DIRS, getAdapter, kindOf} = await import('../platforms/index.mjs');
const {supports} = await import('../platforms/core/protocol.mjs');

/** 真平台目录（core 是公共设施、hts / mercado 只有夹具，都不算平台） */
const REAL_PLATFORMS = PLATFORM_DIRS.filter((d) => kindOf(d) === 'platform');

const walk = (dir) =>
  readdirSync(dir, {withFileTypes: true}).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.mjs') ? [join(dir, e.name)] : [],
  );

const relOf = (file) =>
  file
    .slice(programsDir.length + 1)
    .split(sep)
    .join('/');
const files = walk(programsDir).sort();
/** 读入口 + 同目录拆出的 *.part-*.mjs（F-008 文件拆分后源码检查要覆盖整个模块家族） */
const readFamily = (rel) => {
  const abs = join(programsDir, ...rel.split('/'));
  const dir = dirname(abs);
  const base = basename(abs, '.mjs');
  const parts = readdirSync(dir)
    .filter((n) => n.startsWith(base + '.part-') && n.endsWith('.mjs'))
    .sort();
  return [base + '.mjs', ...parts].map((n) => readFileSync(join(dir, n), 'utf8')).join('\n');
};

test('programs 下没有"运行时动态 import 真平台模块"的写法（要平台能力就走注册表）', () => {
  const hits = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\bimport\s*\(([^)]*)\)/g)) {
      const arg = m[1];
      for (const p of REAL_PLATFORMS) {
        if (arg.includes('platforms/' + p + '/')) hits.push(relOf(file) + ' → ' + arg.trim());
      }
    }
  }
  assert.deepEqual(hits, [], '这些地方还在运行时自己去摸平台目录：改成 getAdapter(平台) + 能力名');
});

/**
 * programs/ 下静态直连真平台模块的清单（2026-12-14 冻结）。
 * 这些是"换平台要改上层"的存量债：一次全改风险太大，先冻结住不许再长。
 * 要加先想：能不能走 getAdapter(平台) + 能力名？能就别加。
 */
const STATIC_PLATFORM_IMPORTS = {
  'blueocean/ad-audit.mjs': ['amazon/ads.mjs', 'amazon/keyword.mjs', 'amazon/product.mjs'],
  'brief/collect.mjs': ['tiktok/trend.mjs'],
  'brief/rows.mjs': [
    'amazon/keyword.mjs',
    'amazon/market.mjs',
    'amazon/product.mjs',
    'shopee/market.mjs',
    'shopee/product.mjs',
    'temu/market.mjs',
    'temu/product.mjs',
    'tiktok/market.mjs',
    'tiktok/product.mjs',
    'walmart/market.mjs',
    'walmart/product.mjs',
  ],
  'dive/flow.mjs': [
    'ali1688/product.mjs',
    'amazon/cli.mjs',
    'amazon/product.mjs',
    'social/index.mjs',
    'tiktok/content.mjs',
    'tiktok/index.mjs',
  ],
  'dive/source.mjs': ['ali1688/price-tiers.mjs', 'ali1688/product.mjs'],
  'market/flow-core.mjs': [
    'amazon/catalog.mjs',
    'amazon/index.mjs',
    'shopee/index.mjs',
    'temu/index.mjs',
    'tiktok/index.mjs',
    'walmart/index.mjs',
  ],
  'market/flow-discovery.mjs': [
    'amazon/catalog.mjs',
    'amazon/favorites.mjs',
    'amazon/keyword.mjs',
    'shopee/favorites.mjs',
    'walmart/favorites.mjs',
  ],
  'market/flow-history.mjs': [
    'amazon/catalog.mjs',
    'amazon/index.mjs',
    'shopee/index.mjs',
    'tiktok/content.mjs',
    'tiktok/index.mjs',
  ],
  'market/flow-keyword.mjs': [
    'amazon/cli.mjs',
    'amazon/index.mjs',
    'amazon/seller.mjs',
    'shopee/index.mjs',
    'social/index.mjs',
    'temu/index.mjs',
    'tiktok/index.mjs',
    'walmart/index.mjs',
  ],
  'market/flow-preference.mjs': ['amazon/index.mjs'],
  'select.mjs': ['amazon/catalog.mjs', 'amazon/product.mjs', 'social/index.mjs'],
  'select/adapters/amazon.mjs': [
    'amazon/ads.mjs',
    'amazon/catalog.mjs',
    'amazon/cli.mjs',
    'amazon/index.mjs',
    'amazon/keyword.mjs',
    'amazon/market.mjs',
    'amazon/product.mjs',
    'amazon/seller.mjs',
  ],
  'select/adapters/shopee.mjs': ['shopee/index.mjs', 'shopee/market.mjs', 'shopee/product.mjs', 'shopee/trend.mjs'],
  'select/adapters/temu.mjs': ['temu/index.mjs', 'temu/market.mjs', 'temu/product.mjs', 'temu/trend.mjs'],
  'select/adapters/tiktok.mjs': ['tiktok/content.mjs', 'tiktok/index.mjs', 'tiktok/market.mjs', 'tiktok/product.mjs'],
  'select/adapters/walmart.mjs': ['walmart/index.mjs', 'walmart/market.mjs', 'walmart/product.mjs'],
  'select/demand-seeds.mjs': ['social/index.mjs'],
  'stage/flow.mjs': ['social/index.mjs'],
};

test('programs 静态直连平台模块的清单没有变多（新增要先登记，能走注册表就走注册表）', () => {
  const actual = {};
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    const specs = new Set();
    for (const m of text.matchAll(/^\s*import\s[^;]*?from\s*['"]([^'"]+)['"]/gm)) specs.add(m[1]);
    for (const m of text.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)) specs.add(m[1]);
    const hit = [...specs]
      .filter((s) => REAL_PLATFORMS.some((p) => s.includes('platforms/' + p + '/')))
      .map((s) => s.slice(s.indexOf('platforms/') + 'platforms/'.length))
      .sort();
    if (hit.length) {
      const key = relOf(file).replace(/\.part-\d+\.mjs$/, '.mjs');
      if (!actual[key]) actual[key] = new Set();
      for (const h of hit) actual[key].add(h);
    }
  }
  const actualPlain = Object.fromEntries(Object.entries(actual).map(([k, v]) => [k, [...v].sort()]));
  assert.deepEqual(actualPlain, STATIC_PLATFORM_IMPORTS);
});

test('四处原接缝已改走注册表，用到的能力名在 amazon 适配器里都登记着', async () => {
  const amazon = await getAdapter('amazon');
  const blueocean = readBlueoceanSourceSync();
  const adAudit = readFamily('blueocean/ad-audit.mjs');
  const marketFlow = [
    'market/flow.mjs',
    'market/flow-core.mjs',
    'market/flow-preference.mjs',
    'market/flow-discovery.mjs',
    'market/flow-keyword.mjs',
    'market/flow-history.mjs',
  ]
    .map((rel) => readFileSync(join(programsDir, ...rel.split('/')), 'utf8'))
    .join('\n');

  assert.match(blueocean, /getAdapter\('amazon'\)/, 'blueocean 没走注册表');
  assert.match(adAudit, /from '\.\.\/\.\.\/platforms\/index\.mjs'/, 'ad-audit 没引注册表');
  assert.match(marketFlow, /from '\.\.\/\.\.\/platforms\/index\.mjs'/, 'market/flow 没引注册表');
  // 解析器不在能力词表里（它不是取数能力），走注册表拿模块对象——上层照样不写平台路径
  assert.match(marketFlow, /getAdapter\('amazon'\)\)\.modules\.catalog/, 'market/flow 没走注册表拿解析器');

  // 上层写死的能力名，一个都不能在适配器里没有：适配器哪天把能力撤了，这里先红，不等到线上才炸
  const names = new Set();
  for (const text of [blueocean, adAudit]) {
    for (const m of text.matchAll(/callCapability\(\s*\w+\s*,\s*'([a-z]+\.[A-Za-z]+)'/g)) names.add(m[1]);
  }
  assert.ok(names.size >= 6, '按能力名调用的地方不该少于 6 处，实际 ' + names.size);
  for (const name of names) assert.ok(supports(amazon, name), 'amazon 适配器没登记 ' + name);

  // 能力名 → 平台函数名钉死：blueocean-signals.test.mjs 断言的是能力名，这里保证它背后还是原来那个函数
  assert.equal(amazon.capabilities['product.customersSay'].export, 'fetchCustomersSay');
  assert.equal(amazon.capabilities['cli.imageSimilar'].export, 'fetchImageSimilar');
  assert.equal(amazon.capabilities['cli.realtimeSerp'].export, 'fetchRealtimeSerp');
});
