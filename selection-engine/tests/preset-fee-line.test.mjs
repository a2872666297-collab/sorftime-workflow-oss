// preset-fee-line.test.mjs — 低门槛预设的履约费占售价线（2026-12-04 上午用户同意 25% → 30%；当晚用户定调改成只提醒、不当硬线），钉住别被无意改回去。
// 离线，不花积分。
import test from 'node:test';
import assert from 'node:assert/strict';
import {SELECT_PRESETS} from '../programs/select/presets.mjs';
import {PHYSICAL_PRIOR_VERSION, physicalPassOf, loadPhysicalPrior} from '../programs/select/physical-prior.mjs';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tempDir} from './_tmpdir.mjs';

const preset = SELECT_PRESETS['selection-low-barrier'];

test('低门槛预设：履约费占售价 30% 现在是提醒线（不当硬线），重量 1kg、价带 $18–55 不动；basis 照实标自定线', () => {
  assert.equal(preset.product.fulfillmentShareMax, 0.3);
  assert.equal(preset.product.weightKgMax, 1);
  assert.deepEqual([preset.product.priceMin, preset.product.priceMax], [18, 55]);
  assert.match(preset.basis, /履约费占售价超 30% 只贴提醒/);
  assert.match(preset.basis, /自定线/);
  assert.doesNotMatch(preset.basis, /≤25%|履约费占售价 ≤30%/);
});

test('physicalPassOf：不给履约费线就只看重量线（现在的表按这个学）；给了就两条都看', () => {
  // 售价 $22、配送费 $6.14：占比 27.9% —— 只看重量线，过
  assert.equal(
    physicalPassOf({weightKg: 0.4, fulfillmentShare: 6.14 / 22, weightKgMax: 1, fulfillmentShareMax: null}),
    true,
  );
  // 占比 31%、超了提醒线：不再算"没过"（履约费占比只提醒）；超重的照样不过
  assert.equal(
    physicalPassOf({weightKg: 0.4, fulfillmentShare: 0.31, weightKgMax: 1, fulfillmentShareMax: null}),
    true,
  );
  assert.equal(
    physicalPassOf({weightKg: 1.2, fulfillmentShare: 0.1, weightKgMax: 1, fulfillmentShareMax: null}),
    false,
  );
  // 给了履约费线（旧口径）就两条都看
  assert.equal(
    physicalPassOf({weightKg: 0.4, fulfillmentShare: 0.31, weightKgMax: 1, fulfillmentShareMax: 0.3}),
    false,
  );
  assert.equal(
    physicalPassOf({weightKg: 0.4, fulfillmentShare: 0.279, weightKgMax: 1, fulfillmentShareMax: 0.3}),
    true,
  );
});

test('实测形态表按"通过"的定义分版本：旧版本（2 = 含履约费线的那套）读进来是空表，不接着用', () => {
  assert.equal(PHYSICAL_PRIOR_VERSION, 3);
  const file = join(tempDir('prior-'), 'physical-prior.json');
  writeFileSync(
    file,
    JSON.stringify({
      version: 2,
      sites: {
        'amazon:US': {
          asOf: '2026-12-04',
          base: {probed: 808, passed: 319},
          byPrice: {},
          byNoun: {},
          byNode: {},
          byToken: {},
        },
      },
    }),
  );
  const stale = loadPhysicalPrior(file);
  assert.equal(stale.version, 3, '旧版本的表不当有效数据用：读进来是新版本的空表');
  assert.deepEqual(stale.sites, {});
});
