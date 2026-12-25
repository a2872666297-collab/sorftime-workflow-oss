// tests/ip-depth.test.mjs — IP 调查深度档位（用户可选，离线）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IP_DEPTHS, ipDepth, depthTableLines} from '../programs/blueocean/ip-depth.mjs';

test('四档深度：quick < standard < deep < max，max 会核全部状态', () => {
  assert.deepEqual(Object.keys(IP_DEPTHS), ['quick', 'standard', 'deep', 'max']);
  assert.ok(IP_DEPTHS.quick.top < IP_DEPTHS.standard.top);
  assert.ok(IP_DEPTHS.standard.top < IP_DEPTHS.deep.top);
  assert.ok(IP_DEPTHS.deep.top < IP_DEPTHS.max.top);
  assert.equal(IP_DEPTHS.quick.statusAll, false);
  assert.equal(IP_DEPTHS.standard.expandQueries, false);
  assert.equal(IP_DEPTHS.deep.expandQueries, true);
  assert.equal(IP_DEPTHS.max.statusAll, true);
  assert.equal(IP_DEPTHS.deep.verifyConflicts, true);
  assert.equal(IP_DEPTHS.deep.designExtra, true);
});

test('不认识的档位回落到 standard；表里有每档说明和积分提示', () => {
  assert.equal(ipDepth('nonsense').key, 'standard');
  assert.equal(ipDepth('MAX').key, 'max');
  const t = depthTableLines().join('\n');
  for (const k of ['quick', 'standard', 'deep', 'max']) assert.match(t, new RegExp(k));
  assert.match(t, /积分/);
});
