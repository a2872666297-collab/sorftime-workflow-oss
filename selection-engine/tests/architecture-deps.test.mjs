// architecture-deps.test.mjs — 依赖约束不是摆设：固定夹具里放静态循环与 runtime 反向依赖，必须被抓到。
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/arch-probe/', import.meta.url));

test('架构依赖规则能抓到静态循环和 runtime 反向依赖（固定夹具）', () => {
  const bin = join(root, 'node_modules', 'dependency-cruiser', 'bin', 'dependency-cruise.mjs');
  const res = spawnSync(
    process.execPath,
    [bin, 'selection-engine', '--config', join(root, '.dependency-cruiser.cjs')],
    {
      cwd: fixture,
      encoding: 'utf8',
      env: {...process.env, NO_COLOR: '1'},
      maxBuffer: 20 * 1024 * 1024,
    },
  );
  const out = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  assert.notEqual(res.status, 0, out);
  assert.match(out, /no-static-circular/, '静态循环依赖必须报错');
  assert.match(out, /runtime-is-leaf/, 'runtime 反向依赖业务层必须报错');
});
