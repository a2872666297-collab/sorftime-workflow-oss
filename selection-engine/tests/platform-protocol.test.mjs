// platform-protocol.test.mjs — 平台适配器协议的一致性测试（2026-12-14）
//
// 为什么要有这份测试：
//   platforms/ 下 10 个目录各写各的（函数名、参数、返回形状都不一样），上层换平台就得改自己的代码。
//   protocol.mjs + index.mjs 把这件事收敛成"能力名 → 平台导出函数本身"。收敛之后最怕两件事：
//     ① 目录与注册表漂移（新加一个平台目录，忘了登记；或者登记了却没有适配器文件）；
//     ② 适配器里偷偷包一层新逻辑、或者自己取数（那样"抓取逻辑本身不改"就成了空话）。
//   这份测试就盯这两件事。全程离线：只比对函数引用、只跑纯解析 / 纯折算函数，绝不发任何请求。
import './_offline.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const platformsDir = join(here, '..', 'platforms');

const {PLATFORM_DIRS, describePlatforms, getAdapter, hasAdapter, kindOf, loadAllAdapters} =
  await import('../platforms/index.mjs');
const {CAPABILITIES, UnsupportedCapability, assertPlatformAdapter, callCapability, capabilityOf, supports} =
  await import('../platforms/core/protocol.mjs');

const REAL_PLATFORMS = ['ali1688', 'amazon', 'shopee', 'social', 'temu', 'tiktok', 'walmart'];
const NON_PLATFORM = {core: 'shared-infra', hts: 'fixtures-only', mercado: 'fixtures-only'};
const CAP_SET = new Set(CAPABILITIES);

/** platforms/ 下的实际目录（排序，便于 deepEqual） */
const platformDirs = () =>
  readdirSync(platformsDir, {withFileTypes: true})
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

/** 某平台目录下"平台模块"，adapter.mjs 自己不算（它不是被抓的平台代码） */
const moduleNames = (dir) =>
  readdirSync(join(platformsDir, dir))
    .filter((f) => f.endsWith('.mjs') && f !== 'adapter.mjs')
    .map((f) => basename(f, '.mjs'))
    .sort();

const adapterFile = (dir) => join(platformsDir, dir, 'adapter.mjs');

test('platforms/ 下每个目录都在 PLATFORM_DIRS 里登记，kind 与"有没有适配器"一致', () => {
  // ① 目录与注册表不许漂移：新加一个平台目录必须同时登记，反之亦然
  assert.deepEqual(platformDirs(), [...PLATFORM_DIRS].sort(), 'platforms/ 的实际目录与 PLATFORM_DIRS 不一致');
  for (const dir of platformDirs()) assert.ok(PLATFORM_DIRS.includes(dir), `${dir} 没登记进 PLATFORM_DIRS`);

  // ② describePlatforms() 逐行对得上是哪个目录、哪种 kind、有没有适配器
  const described = describePlatforms();
  assert.equal(described.length, PLATFORM_DIRS.length);
  described.forEach((row, i) => {
    assert.equal(row.dir, PLATFORM_DIRS[i]);
    assert.equal(row.kind, kindOf(row.dir), `${row.dir} 的 kind 与 kindOf 不一致`);
    assert.equal(row.hasAdapter, hasAdapter(row.dir), `${row.dir} 的 hasAdapter 与描述不一致`);
  });

  // ③ 7 个真平台：kind=platform，有适配器文件
  for (const platform of REAL_PLATFORMS) {
    assert.equal(kindOf(platform), 'platform', `${platform} 是真平台`);
    assert.equal(hasAdapter(platform), true, `${platform} 是真平台，必须有适配器`);
    assert.ok(existsSync(adapterFile(platform)), `${platform}/adapter.mjs 不存在`);
  }

  // ④ core = 公共设施，hts / mercado = 只有夹具：都不是平台，都不该有适配器
  for (const [dir, kind] of Object.entries(NON_PLATFORM)) {
    assert.equal(kindOf(dir), kind, `${dir} 的 kind 应该是 ${kind}`);
    assert.equal(hasAdapter(dir), false, `${dir} 是 ${kind}，不该有适配器`);
    assert.equal(existsSync(adapterFile(dir)), false, `${dir} 不该出现 adapter.mjs`);
  }
  assert.deepEqual(
    PLATFORM_DIRS.filter((d) => kindOf(d) !== 'platform').sort(),
    Object.keys(NON_PLATFORM).sort(),
    '非平台目录只有 core / hts / mercado 三个',
  );
});

test('7 个适配器都过 assertPlatformAdapter，能力名在词表内，fn 就是那个模块导出的函数本身', async () => {
  const adapters = await loadAllAdapters();
  assert.deepEqual(Object.keys(adapters).sort(), [...REAL_PLATFORMS].sort(), '注册表里的适配器与 7 个真平台不一致');

  for (const platform of REAL_PLATFORMS) {
    const adapter = adapters[platform];
    // 体检通过 = 不抛；顺便确认自报的三个标识没有写错
    assert.equal(assertPlatformAdapter(adapter), adapter, `${platform} 没通过体检`);
    assert.equal(adapter.kind, 'platform');
    assert.equal(adapter.platform, platform);
    assert.equal(adapter.dir, platform);
    assert.ok(
      adapter.capabilityNames.length >= 3,
      `${platform} 只登记了 ${adapter.capabilityNames.length} 项能力，太少`,
    );

    for (const name of adapter.capabilityNames) {
      const entry = adapter.capabilities[name];
      assert.ok(CAP_SET.has(name), `${platform} 的能力名 ${name} 不在 CAPABILITIES 词表里`);
      assert.equal(typeof entry.fn, 'function', `${platform} 的 ${name} 不是函数`);
      assert.ok(entry.module && entry.export, `${platform} 的 ${name} 没写明 module / export`);
      const mod = adapter.modules[entry.module];
      assert.ok(mod, `${platform} 的 ${name} 指向的模块 ${entry.module} 不在 modules 里`);
      // 这一条就是"只引用、不实现"的结构证明：fn 必须是那个模块的那个导出本身，包一层就挂
      assert.equal(
        mod[entry.export],
        entry.fn,
        `${platform} 的 ${name} 不是 ${entry.module}.${entry.export} 本身（适配器不许包新逻辑）`,
      );
      assert.equal(typeof entry.native, 'string', `${platform} 的 ${name} 没写 native（底层工具 / 端点名）`);
      assert.ok(entry.native.length > 0, `${platform} 的 ${name} 的 native 是空串`);
      assert.ok(typeof entry.about === 'string' && entry.about.length > 0, `${platform} 的 ${name} 没写 about`);
    }
  }
});

test('适配器文件里没有任何取数调用（静态扫：只许引用平台模块的导出）', () => {
  const rules = [
    [/\bguardedCall\b/, 'guardedCall（额度守卫里的取数出口）'],
    [/\bcallTool\b/, 'callTool（MCP 取数出口）'],
    [/\bcliCall\b/, 'cliCall（CLI 取数出口）'],
    [/\bfetch\s*\(/, 'fetch(...)（网络请求）'],
    [/\bspawn\s*\(/, 'spawn(...)（起子进程）'],
    [/core\/budget\.mjs/, '引用 core/budget（额度与记账）'],
    [/core\/mcp\.mjs/, '引用 core/mcp（MCP 客户端）'],
    [/core\/cli\.mjs/, '引用 core/cli（CLI 客户端）'],
  ];

  for (const platform of REAL_PLATFORMS) {
    const file = adapterFile(platform);
    const text = readFileSync(file, 'utf8');
    // 必须走协议定义（否则 capabilityNames / modules 这些约定就是空的）
    assert.ok(text.includes("from '../core/protocol.mjs'"), `${platform}/adapter.mjs 没走 definePlatformAdapter`);
    for (const [re, why] of rules) {
      assert.equal(
        re.test(text),
        false,
        `${platform}/adapter.mjs 里出现了 ${why}：适配器只能引用平台模块，不许自己取数`,
      );
    }
    // 文件里写出来的每个能力名都得在词表里：名字打错、或者自己造一个，这里就红
    const named = [
      ...text.matchAll(
        /'((?:market|product|keyword|seller|ads|content|social|favorites|cli|supply|meta)\.[A-Za-z]+)'\s*:/g,
      ),
    ].map((m) => m[1]);
    assert.ok(named.length > 0, `${platform}/adapter.mjs 里一个能力名都没找到`);
    for (const name of named)
      assert.ok(CAP_SET.has(name), `${platform}/adapter.mjs 里的 ${name} 不在 CAPABILITIES 词表内`);
  }
});

test('每个适配器的 modules 覆盖平台目录下全部 .mjs 子模块（amazon 必是十个）', async () => {
  const adapters = await loadAllAdapters();
  for (const platform of REAL_PLATFORMS) {
    assert.deepEqual(
      [...adapters[platform].moduleNames].sort(),
      moduleNames(platform),
      `${platform} 的 modules 与目录里的 .mjs 不一致：新加子模块要一起登记`,
    );
  }
  assert.deepEqual(
    [...adapters.amazon.moduleNames].sort(),
    ['ads', 'analysis', 'catalog', 'cli', 'favorites', 'index', 'keyword', 'market', 'product', 'seller'],
    'amazon 必须是 index + ads + analysis + catalog + cli + favorites + keyword + market + product + seller',
  );
});

test('getAdapter 同一平台拿到同一个对象（缓存）；没有适配器的目录直接抛错', async () => {
  const first = await getAdapter('amazon');
  const again = await getAdapter('Amazon'); // 名称大小写不影响
  assert.equal(first, again, 'getAdapter 没走缓存：两次拿到不同对象');

  for (const dir of ['hts', 'mercado', 'core']) {
    await assert.rejects(() => getAdapter(dir), new RegExp(`没有 ${dir} 的平台适配器`), `${dir} 不该有适配器`);
  }
  await assert.rejects(() => getAdapter('no-such-platform'), /没有 no-such-platform 的平台适配器/);
});

test('callCapability：没有的能力抛 UnsupportedCapability，有的能力返回的正是那个导出函数', async () => {
  const amazon = await getAdapter('amazon');
  const walmart = await getAdapter('walmart');
  const ali = await getAdapter('ali1688');

  // ① 平台没有这项：抛 UnsupportedCapability（不是静默 undefined），并带上"有哪些"
  await assert.rejects(
    () => callCapability(amazon, 'supply.priceTiers', 'x'),
    (err) => {
      assert.ok(err instanceof UnsupportedCapability, `期望 UnsupportedCapability，实际 ${err?.name}`);
      assert.equal(err.platform, 'amazon');
      assert.equal(err.capability, 'supply.priceTiers');
      assert.ok(Array.isArray(err.available) && err.available.includes('market.categoryReport'));
      return true;
    },
  );
  await assert.rejects(
    () => callCapability(walmart, 'market.categoryTrend'),
    (err) =>
      err instanceof UnsupportedCapability && err.platform === 'walmart' && err.capability === 'market.categoryTrend',
  );

  // ② 有的能力：先证明登记的就是导出函数本身。这里只比引用，不调用——一调用就真发请求
  assert.equal(capabilityOf(amazon, 'market.categoryReport').fn, amazon.modules.index.fetchMarket);
  assert.equal(capabilityOf(walmart, 'product.trend').fn, walmart.modules.index.fetchTrend);

  // ③ 路由本身用纯函数验（这两条不碰网络）：返回的正是函数按给定参数算出来的结果
  const rate = await callCapability(ali, 'supply.exchangeRate', {usdCny: 7.2});
  assert.equal(rate.usdCny, 7.2);
  assert.equal(rate.source, 'config');

  const tiers = await callCapability(ali, 'supply.priceTiers', [{price: '0.03', purchase_quantity: '≥1'}]);
  assert.equal(tiers.tierCount, 1);
  assert.equal(tiers.priceMinCny, 0.03);
  assert.equal(tiers.isRange, false);
  assert.equal(tiers.unitPriceCny, null, '阶梯价解析不许给"代表价"');
});

test('每个适配器至少登记了本平台最基础的那一项（平台 + 能力名都写在断言里）', async () => {
  const adapters = await loadAllAdapters();
  const must = {
    amazon: 'market.categoryReport', // 只有它带退货率 / 转化率 / 利润分布，是利润侧锚点
    walmart: 'market.categoryReport', // category_report_by_node_id：Top100 聚合的类目市场
    temu: 'market.categoryReport', // temu_category_search 是 Temu 唯一的类目统计
    tiktok: 'market.categoryReport', // tiktok_category_search（Top-300 窗口口径）
    shopee: 'product.detail', // Shopee 没有类目统计，最基本的取数是单品详情
    social: 'social.redditSearch', // 需求侧证据的入口
    ali1688: 'supply.priceTiers', // 1688 只有解析 / 折算，阶梯价是供应链算账第一步
  };

  for (const [platform, name] of Object.entries(must)) {
    assert.ok(supports(adapters[platform], name), `${platform} 没登记最基础的 ${name}`);
    const entry = capabilityOf(adapters[platform], name);
    assert.equal(typeof entry.fn, 'function');
    assert.ok(entry.about.length > 0);
  }

  // 反向也要成立：没有的就不许写有（写错方向一样是错）
  assert.equal(supports(adapters.shopee, 'market.categoryReport'), false, 'Shopee 没有类目报告接口');
  assert.equal(supports(adapters.tiktok, 'keyword.detail'), false, 'TikTok 没有 CPC / 转化，不该登记 keyword.detail');
  assert.equal(supports(adapters.amazon, 'content.videos'), false, 'Amazon 没有视频内容接口');
  assert.equal(supports(adapters.ali1688, 'product.search'), false, '1688 目录里没有取数函数，不许登记 product.search');
});

test('nativeCapabilities：平台自报能力清单的平台给数组，1688 给 null', async () => {
  const adapters = await loadAllAdapters();
  const amazonCaps = await adapters.amazon.nativeCapabilities();
  assert.ok(Array.isArray(amazonCaps) && amazonCaps.includes('market'), 'Amazon 自报能力里应有 market');
  assert.equal(await adapters.ali1688.nativeCapabilities(), null, '1688 模块没有 capabilities()，应当是 null');
});
