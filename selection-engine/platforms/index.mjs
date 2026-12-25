// platforms/index.mjs — 平台注册表（2026-12-14）
//
// 上层要平台能力时只认这里：getAdapter('walmart') → 适配器 → 按能力名调用。
// 平台目录怎么搬、函数叫什么，都收在各自的 adapter.mjs 里，上层不用知道。
//
// platforms/ 下 10 个目录一个不少地登记在案，并写明各自是什么：
//   · platform      真平台：有适配器（ali1688 / amazon / shopee / social / temu / tiktok / walmart）
//   · shared-infra  公共设施，不是平台（core：MCP / CLI / 额度 / 缓存 / 协议）
//   · fixtures-only 只有夹具、没有抓取代码（hts / mercado）：要接新平台时在这里加一条 + 写 adapter.mjs
import {assertPlatformAdapter} from './core/protocol.mjs';

export const PLATFORM_DIRS = Object.freeze([
  'ali1688',
  'amazon',
  'core',
  'hts',
  'mercado',
  'shopee',
  'social',
  'temu',
  'tiktok',
  'walmart',
]);

/** 非平台目录的说明；没写的就是真平台 */
export const DIR_KINDS = Object.freeze({
  core: 'shared-infra',
  hts: 'fixtures-only',
  mercado: 'fixtures-only',
});

const ADAPTER_FILES = Object.freeze({
  ali1688: './ali1688/adapter.mjs',
  amazon: './amazon/adapter.mjs',
  shopee: './shopee/adapter.mjs',
  social: './social/adapter.mjs',
  temu: './temu/adapter.mjs',
  tiktok: './tiktok/adapter.mjs',
  walmart: './walmart/adapter.mjs',
});

const cache = new Map();

export function kindOf(dir) {
  return DIR_KINDS[dir] ?? 'platform';
}

export function hasAdapter(platform) {
  return Boolean(ADAPTER_FILES[String(platform ?? '').toLowerCase()]);
}

/** 全部目录的登记情况（给测试与文档用） */
export function describePlatforms() {
  return PLATFORM_DIRS.map((dir) => ({dir, kind: kindOf(dir), hasAdapter: hasAdapter(dir)}));
}

/**
 * 取一个平台的适配器（按需加载，同一进程只加载一次）。
 * @param {string} platform 平台名，如 'amazon'
 */
export async function getAdapter(platform) {
  const key = String(platform ?? '').toLowerCase();
  const file = ADAPTER_FILES[key];
  if (!file) {
    throw new Error(
      `没有 ${platform} 的平台适配器（已注册：${Object.keys(ADAPTER_FILES).join(' / ')}；只有夹具的目录：${Object.keys(
        DIR_KINDS,
      )
        .filter((d) => DIR_KINDS[d] === 'fixtures-only')
        .join(' / ')}）`,
    );
  }
  if (!cache.has(key)) {
    const mod = await import(file);
    const adapter = mod.default ?? mod.adapter;
    assertPlatformAdapter(adapter);
    cache.set(key, adapter);
  }
  return cache.get(key);
}

/** 一次加载全部适配器（测试用） */
export async function loadAllAdapters() {
  const out = {};
  for (const platform of Object.keys(ADAPTER_FILES)) out[platform] = await getAdapter(platform);
  return out;
}
