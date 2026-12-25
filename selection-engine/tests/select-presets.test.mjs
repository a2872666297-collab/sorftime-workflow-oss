// select-presets.test.mjs — 38 条选品预设（原 workflows.json 里"选品类"的文字配方）每条都是一组真实生效的参数。
// 这里防的是"预设看起来有一条，跑起来跟默认档一模一样"——那种就是空壳。
import test from 'node:test';
import assert from 'node:assert/strict';
import {SELECT_PRESETS, SELECT_PRESET_KEYS, findSelectPreset, narrowOf} from '../programs/select/presets.mjs';
import {NARROW} from '../programs/select/rules.mjs';

const entries = Object.entries(SELECT_PRESETS);

test('38 条预设：编号与键都不重复，平台只能是已接适配器的五个', () => {
  assert.equal(entries.length, 38);
  assert.equal(new Set(entries.map(([, p]) => p.num)).size, 38, '编号不重复');
  assert.equal(new Set(entries.map(([k]) => k)).size, 38, '键不重复');
  for (const [key, p] of entries) {
    assert.ok(Number.isInteger(p.num) && p.num > 0 && p.num < 100, `${key} 的编号应为 1–99`);
    assert.ok(
      ['amazon', 'tiktok', 'shopee', 'walmart', 'temu'].includes(p.platform),
      `${key} 的平台 ${p.platform} 没有适配器`,
    );
    assert.ok(typeof p.name === 'string' && p.name.length > 0, `${key} 缺名字`);
    assert.ok(
      typeof p.basis === 'string' && p.basis.length >= 20,
      `${key} 的 basis 要写清"这个角度实际靠什么数据线实现"`,
    );
  }
});

test('每条预设都真的改了东西：收窄线、方向词、货源、深挖至少有一项不同于默认档', () => {
  for (const [key, p] of entries) {
    // 默认档（No.80）本身就是基准：NARROW 的线就是按它定的，它当然跟自己一样
    if (p === findSelectPreset()) continue;
    const n = narrowOf(p);
    const diff = (a, b) => Object.keys({...a, ...b}).filter((k) => a[k] !== b[k]);
    const changed = [
      ...diff(NARROW.product, n.product).map((k) => `品级.${k}`),
      ...diff(NARROW.market, n.market).map((k) => `市场级.${k}`),
    ];
    const extra = [
      'directions',
      'source',
      'deep',
      'dive',
      'directionsFrom',
      'directionsFromTerm',
      'needsTerm',
      'site',
    ].filter((k) => p[k] !== undefined);
    assert.ok(changed.length + extra.length > 0, `${key}（No.${p.num} ${p.name}）跟默认档没有任何区别，是空壳`);
  }
});

test('每条预设的 basis 都点明了它靠的那条线（阈值引用要能对上参数，不许只写口号）', () => {
  // 抽查几条：basis 里出现的数字必须是预设里真的设了的阈值
  const pick = (k) => narrowOf(SELECT_PRESETS[k]).product;
  assert.equal(pick('selection-low-barrier').reviewMax, 150);
  assert.equal(pick('selection-low-barrier').weightKgMax, 1);
  assert.equal(pick('selection-fast-turnover').salesMin, 300);
  assert.equal(pick('selection-fast-turnover').revenueMin, 6000);
  assert.equal(pick('selection-heavy').weightKgMin, 2);
  assert.equal(pick('selection-consumable').priceMin, 8);
  assert.equal(SELECT_PRESETS['selection-white-label'].deep, 0, '白牌测款不开深挖');
  assert.equal(SELECT_PRESETS['selection-follow'].source, 'sales', '跟卖爆款只看月销榜');
  assert.equal(SELECT_PRESETS['walmart-hot-keyword-scan'].directionsFrom, 'hotKeywords');
  assert.equal(SELECT_PRESETS['reddit-demand-mining'].directionsFrom, 'reddit');
  assert.equal(SELECT_PRESETS['tiktok-similar-product'].needsTerm, true);
  assert.deepEqual(SELECT_PRESETS['tiktok-blue-ocean-creator'].dive, {creators: true});
});

// 2026-11-27：进入余量（低评论品占类目月销）默认不判，只在"能不能进"这个角度的预设里硬卡。
// 卡在这三条的理由：它们问的都是"新人还有没有位置"，不是"这个类目大不大"。
test('进入余量只在"能不能进"的预设里硬卡，默认档不卡', () => {
  const gated = Object.entries(SELECT_PRESETS)
    .filter(([, p]) => p.market?.headroomMin !== undefined)
    .map(([k]) => k)
    .sort();
  assert.deepEqual(gated, ['selection-blue-ocean', 'selection-original', 'selection-white-label']);
  for (const k of gated) assert.equal(SELECT_PRESETS[k].market.headroomMin, 10, `${k} 的线要跟"被焊死"档位一致`);
  // 默认档必须留空：13 个类目样本导出的线，还不够格筛掉所有预设的类目
  assert.equal(SELECT_PRESETS['selection-default']?.market?.headroomMin ?? null, null, '默认档不许卡进入余量');
});

test('非美元/窗口口径的平台：预设不硬套美元售价线，也不硬套履约费占比', () => {
  for (const key of ['shopee-trend-selection', 'shopee-blue-ocean', 'temu-blue-ocean']) {
    const n = narrowOf(SELECT_PRESETS[key]).product;
    assert.equal(n.priceMin, null, `${key} 不设美元售价线`);
    assert.equal(n.priceMax, null, `${key} 不设美元售价线`);
    assert.equal(n.fulfillmentShareMax, null, `${key} 平台不给履约费，不设线`);
  }
  for (const key of [
    'selection-tiktok-trend',
    'temu-trend-selection',
    'walmart-trend-selection',
    'walmart-blue-ocean',
    'temu-filter-scan',
  ]) {
    assert.equal(narrowOf(SELECT_PRESETS[key]).product.fulfillmentShareMax, null, `${key} 平台不给履约费，不设线`);
  }
});

test('按编号或键都能取到预设；不给就是默认档（No.80）', () => {
  assert.equal(findSelectPreset('15').name, '轻小件选品');
  assert.equal(findSelectPreset(15), findSelectPreset('selection-light'));
  assert.equal(findSelectPreset().num, 80);
  assert.equal(findSelectPreset(undefined), SELECT_PRESETS['selection-hidden-profit-index']);
  assert.equal(findSelectPreset('没有这个'), null);
  assert.equal(SELECT_PRESET_KEYS.length, 38);
  assert.equal(Object.isFrozen(SELECT_PRESETS), true, '预设表不许在运行时被改');
});
