// protocol.mjs — 平台适配器协议（2026-12-14）
//
// 问题：platforms/ 下 10 个目录（amazon 一个就有 ads / catalog / cli / favorites / keyword /
// market / product / seller 八个子模块）各写各的：函数名、参数、返回形状都不一样，
// 上层要换平台就得改自己的代码。
//
// 这个协议只做三件事，不碰任何抓取逻辑：
//   ① 定一份固定的"能力名"词表（market.categoryTree、product.detail……），平台有就登记，没有就空着；
//   ② 规定每个适配器的形状：platform / dir / modules / capabilities / notes；
//   ③ 强制"适配器只是引用"：每个能力登记的 fn 必须正好是某个平台模块的导出函数本身
//      （module + export 指向的那个），不许包一层新逻辑——这样"抓取逻辑本身不改"是结构上保证的。
// 上层通过 platforms/index.mjs 的 getAdapter(平台) 拿适配器，再按能力名调用；换平台不改上层。

/** 能力分组（能力名的前缀） */
export const CAPABILITY_GROUPS = Object.freeze([
  'market',
  'product',
  'keyword',
  'seller',
  'ads',
  'content',
  'social',
  'favorites',
  'cli',
  'supply',
  'meta',
]);

/** 能力名词表：适配器只能登记这里面的名字 */
export const CAPABILITIES = Object.freeze([
  // 市场
  'market.seeds',
  'market.categoryTree',
  'market.categorySearch',
  'market.categoryReport',
  'market.categoryTrend',
  'market.categoryTopProducts',
  // 商品
  'product.search',
  'product.detail',
  'product.content',
  'product.trend',
  'product.trafficTerms',
  'product.variations',
  'product.variationSalesTrend',
  'product.reviews',
  'product.customersSay',
  'product.similarFeatures',
  'product.rankingTrend',
  'product.history',
  // 关键词
  'keyword.list',
  'keyword.search',
  'keyword.extends',
  'keyword.detail',
  'keyword.trend',
  'keyword.competitor',
  'keyword.relation',
  // 卖家 / 店铺
  'seller.search',
  'seller.detail',
  'seller.shops',
  'seller.variationSales',
  // 广告
  'ads.structure',
  // 内容（短视频 / 达人 / 品牌）
  'content.videos',
  'content.video',
  'content.videoTags',
  'content.authors',
  'content.author',
  'content.brands',
  // 社媒需求侧
  'social.redditSearch',
  'social.redditPost',
  'social.redditComments',
  'social.quoraSearch',
  'social.quoraQuestion',
  'social.quoraAnswers',
  // 收藏夹
  'favorites.list',
  'favorites.dicts',
  'favorites.add',
  'favorites.del',
  'favorites.move',
  // CLI 独有能力
  'cli.realtimeSerp',
  'cli.realtimeStatus',
  'cli.refreshProduct',
  'cli.salesHistory',
  'cli.aiReport',
  'cli.imageSimilar',
  'cli.buyerQuestions',
  'cli.brandProfile',
  // 供应链（1688）
  'supply.productSearch',
  'supply.productRequest',
  'supply.imageSearch',
  'supply.similarProduct',
  'supply.variations',
  'supply.priceTiers',
  'supply.landedCost',
  'supply.exchangeRate',
  // 其它
  'meta.serverTime',
  'meta.creditLeft',
  'meta.nativeCapabilities',
  'meta.tools',
  'meta.notes',
]);

const CAPABILITY_SET = new Set(CAPABILITIES);

/** 平台不支持某个能力时抛这个（上层据此走"这个平台没有这项"的分支，而不是静默拿到 undefined） */
export class UnsupportedCapability extends Error {
  constructor(platform, name, available = []) {
    super(`平台 ${platform} 不支持能力 ${name}（已有：${available.join(' / ') || '无'}）`);
    this.name = 'UnsupportedCapability';
    this.platform = platform;
    this.capability = name;
    this.available = available;
  }
}

/**
 * 定义一个平台适配器（定义期即校验：能力名在词表内、fn 必须是平台模块的导出本身）。
 * @param {{platform:string, dir:string, notes?:string, modules:Record<string, object>, capabilities:Record<string, {fn:Function, module:string, export:string, native:string, about?:string}>, nativeCapabilities?:Function}} spec
 */
export function definePlatformAdapter(spec = {}) {
  const {platform, dir, notes = '', modules, capabilities = {}, nativeCapabilities = null} = spec;
  if (!platform || typeof platform !== 'string') throw new Error('适配器缺 platform');
  if (!dir || typeof dir !== 'string') throw new Error(`适配器 ${platform} 缺 dir`);
  if (!modules || typeof modules !== 'object' || !Object.keys(modules).length)
    throw new Error(`适配器 ${platform} 的 modules 不能为空`);
  const problems = validateAdapterSpec(spec);
  if (problems.length) throw new Error(`适配器 ${platform} 不合格：\n${problems.join('\n')}`);
  const frozenCaps = {};
  for (const [name, entry] of Object.entries(capabilities)) {
    frozenCaps[name] = Object.freeze({...entry});
  }
  return Object.freeze({
    kind: 'platform',
    platform,
    dir,
    notes: String(notes ?? ''),
    modules: Object.freeze({...modules}),
    moduleNames: Object.freeze(Object.keys(modules)),
    capabilities: Object.freeze(frozenCaps),
    capabilityNames: Object.freeze(Object.keys(frozenCaps).sort()),
    nativeCapabilities,
  });
}

/** 校验一份适配器规格，返回问题清单（空数组 = 合格） */
export function validateAdapterSpec(spec = {}) {
  const problems = [];
  const {modules = {}, capabilities = {}} = spec;
  if (!modules || typeof modules !== 'object' || !Object.keys(modules).length) {
    problems.push('modules 不能为空');
    return problems;
  }
  for (const [name, entry] of Object.entries(capabilities ?? {})) {
    if (!CAPABILITY_SET.has(name)) problems.push(`能力名不在词表里：${name}`);
    if (typeof entry?.fn !== 'function') {
      problems.push(`能力 ${name} 的 fn 不是函数`);
      continue;
    }
    if (!entry.module || !entry.export) {
      problems.push(`能力 ${name} 必须写明 module 与 export（用来证明它只是引用、没包新逻辑）`);
      continue;
    }
    const mod = modules[entry.module];
    if (!mod) {
      problems.push(`能力 ${name} 指向的模块不存在：${entry.module}`);
      continue;
    }
    if (mod[entry.export] !== entry.fn) {
      problems.push(`能力 ${name} 的 fn 不是 ${entry.module}.${entry.export} 本身（适配器不许包新逻辑）`);
    }
    if (!entry.native || typeof entry.native !== 'string') problems.push(`能力 ${name} 缺 native（底层工具 / 端点名）`);
  }
  return problems;
}

/** 对一个已经定义好的适配器做体检（注册表加载时用；抛错 = 不合格） */
export function assertPlatformAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object') throw new Error('适配器不是对象');
  if (adapter.kind !== 'platform') throw new Error(`适配器 ${adapter.platform ?? '?'} 的 kind 必须是 platform`);
  const problems = validateAdapterSpec(adapter);
  if (problems.length) throw new Error(`适配器 ${adapter.platform} 不合格：\n${problems.join('\n')}`);
  return adapter;
}

/** 某个能力登记了吗；返回登记项或 null */
export function capabilityOf(adapter, name) {
  return adapter?.capabilities?.[name] ?? null;
}

export function supports(adapter, name) {
  return Boolean(capabilityOf(adapter, name));
}

/** 按能力名调用；平台没这项就抛 UnsupportedCapability */
export async function callCapability(adapter, name, ...args) {
  const entry = capabilityOf(adapter, name);
  if (!entry) throw new UnsupportedCapability(adapter?.platform ?? '?', name, adapter?.capabilityNames ?? []);
  return entry.fn(...args);
}
