// tests/select-platform-sites.test.mjs — 全平台全站点选品（2026-12-03）
//
// 守的规则：
//   ① 站点矩阵以 MCP/CLI 实际支持为准：Amazon 14 站、TikTok 8、Temu 2、Shopee 8、Walmart 1；
//   ② 隐赚只有 Amazon US/GB/DE；其他平台/站点一律走该平台畅销/热销榜；
//   ③ 环节 1 的默认预设按平台选，不是一律亚马逊低门槛；
//   ④ 1688 是供货平台，不做上架选品。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv} from './_offline.mjs';

offlineEnv();
const {PLATFORMS, resolveSite, hasHiddenProfitIndex, productSourceFor, platformSites, defaultSiteFor} =
  await import('../programs/select/sites.mjs');
const {directionWords, ENGLISH_DIRECTIONS, DE_DIRECTIONS} = await import('../programs/select/direction-words.mjs');
const {loadCatalog, toArgv} = await import('../programs/catalog.mjs');
const doc = loadCatalog();

test('站点矩阵：五个可售平台 + 1688 不可售', () => {
  assert.equal(platformSites('amazon').length, 14);
  assert.equal(platformSites('tiktok').length, 8);
  assert.equal(platformSites('temu').length, 2);
  assert.equal(platformSites('shopee').length, 8);
  assert.equal(platformSites('walmart').length, 1);
  assert.equal(PLATFORMS.ali1688.saleable, false);
  assert.equal(platformSites('nonexistent'), null, '不认识的平台返回 null，不许默认成 Amazon');
});

test('站点解析：补默认站、拒非法站、拒 1688', () => {
  assert.deepEqual(resolveSite({platform: 'amazon'}), {ok: true, platform: 'amazon', site: 'US', index: true});
  assert.deepEqual(resolveSite({platform: 'shopee'}), {ok: true, platform: 'shopee', site: 'SG', index: false});
  assert.equal(resolveSite({platform: 'amazon', site: 'fr'}).site, 'FR', '站点大小写不敏感');
  assert.equal(resolveSite({platform: 'amazon', site: 'CN'}).ok, false, 'CN 不在 MCP/CLI 支持列表');
  assert.match(resolveSite({platform: 'tiktok', site: 'SG'}).error, /没有 SG 这个站点/, 'TikTok 没有 SG');
  assert.match(resolveSite({platform: 'ali1688'}).error, /供货平台/);
});

test('隐赚只有 Amazon US/GB/DE', () => {
  for (const s of ['US', 'GB', 'DE']) assert.equal(hasHiddenProfitIndex('amazon', s), true, `${s} 应有隐赚`);
  for (const s of ['FR', 'JP', 'CA', 'MX', 'AU', 'IN'])
    assert.equal(hasHiddenProfitIndex('amazon', s), false, `${s} 没有隐赚`);
  for (const p of ['tiktok', 'temu', 'shopee', 'walmart'])
    assert.equal(hasHiddenProfitIndex(p, 'US'), false, `${p} 没有隐赚`);
});

test('品来源路由：有隐赚用隐赚，没有就畅销榜，不冒充', () => {
  assert.equal(productSourceFor({platform: 'amazon', site: 'US', wantIndex: true}), 'index');
  assert.equal(productSourceFor({platform: 'amazon', site: 'DE', wantIndex: true}), 'index');
  assert.equal(productSourceFor({platform: 'amazon', site: 'FR', wantIndex: true}), 'sales', 'FR 没隐赚 → 畅销榜');
  assert.equal(productSourceFor({platform: 'tiktok', site: 'US', wantIndex: true}), 'sales');
  assert.equal(productSourceFor({platform: 'shopee', site: 'SG', wantIndex: true}), 'sales');
  assert.equal(productSourceFor({platform: 'walmart', site: 'US'}), 'sales');
});

test('方向词：US/GB 英文 60 个，DE 德语 34 个，别的平台英文兜底', () => {
  assert.equal(ENGLISH_DIRECTIONS.length, 60);
  assert.equal(new Set(ENGLISH_DIRECTIONS).size, 60, '不许重复');
  assert.equal(DE_DIRECTIONS.length, 34);
  assert.equal(new Set(DE_DIRECTIONS).size, 34, '不许重复');
  assert.equal(directionWords({platform: 'amazon', site: 'US'}), ENGLISH_DIRECTIONS);
  assert.equal(directionWords({platform: 'amazon', site: 'GB'}), ENGLISH_DIRECTIONS);
  assert.equal(directionWords({platform: 'amazon', site: 'DE'}), DE_DIRECTIONS);
  assert.equal(directionWords({platform: 'shopee', site: 'SG'}), ENGLISH_DIRECTIONS);
  // 德语词不能是空串/纯英文占位
  for (const w of DE_DIRECTIONS) assert.ok(w.trim().length >= 4 && /[a-zäöüß]/i.test(w), `坏词：${w}`);
});

test('环节 1 默认预设按平台选：Amazon 低门槛，其他平台各用各的榜', () => {
  const argvOf = (platform) => toArgv(doc, '1', {platform, max: 10}).argv.join(' ');
  assert.match(argvOf('amazon'), /--preset=selection-low-barrier/);
  assert.match(argvOf('tiktok'), /--preset=selection-tiktok-trend/);
  assert.match(argvOf('temu'), /--preset=temu-trend-selection/);
  assert.match(argvOf('shopee'), /--preset=shopee-trend-selection/);
  assert.match(argvOf('walmart'), /--preset=walmart-trend-selection/);
  // 显式 --preset 仍然优先
  assert.match(
    toArgv(doc, '1', {platform: 'tiktok', preset: 'selection-low-barrier'}).argv.join(' '),
    /--preset=selection-low-barrier/,
  );
});

test('默认站：Amazon US、Shopee SG、TikTok US、Temu US、Walmart US', () => {
  assert.equal(defaultSiteFor('amazon'), 'US');
  assert.equal(defaultSiteFor('shopee'), 'SG');
  assert.equal(defaultSiteFor('tiktok'), 'US');
  assert.equal(defaultSiteFor('temu'), 'US');
  assert.equal(defaultSiteFor('walmart'), 'US');
});
