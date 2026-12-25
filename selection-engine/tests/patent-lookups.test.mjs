// patent-lookups.test.mjs — check-patent-image --lookups 的 0 值口径（2026-12-18 审计修 F-021）
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {offlineEnv} from './_offline.mjs';

offlineEnv();
const {parseLookups} = await import('../programs/shared.mjs');

test('--lookups 缺省为 2；显式 0 保持 0；非法值返回 NaN', () => {
  assert.equal(parseLookups(null), 2);
  assert.equal(parseLookups(undefined), 2);
  assert.equal(parseLookups('0'), 0);
  assert.equal(parseLookups('5'), 5);
  assert.ok(Number.isNaN(parseLookups('abc')));
  assert.ok(Number.isNaN(parseLookups('-1')));
});

test('check-patent-image 用 parseLookups，不再用 || 2 把 0 顶掉', () => {
  const src = readFileSync(fileURLToPath(new URL('../audit/check-patent-image.mjs', import.meta.url)), 'utf8');
  assert.match(src, /parseLookups\(flagValue\('lookups'/);
  assert.doesNotMatch(src, /Number\(flagValue\('lookups'[^)]*\)\) \|\| 2/);
  assert.match(src, /跳过法律状态核验/);
});
