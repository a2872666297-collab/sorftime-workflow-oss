// run-cache.test.mjs — 单轮缓存目录（.run-* / .fresh）清理规则的离线测试
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  cleanupRunCache,
  isDisposableCacheName,
  pruneStaleRunCaches,
  removeRunCache,
  runCacheChoice,
} from '../programs/select/run-cache.mjs';

test('isDisposableCacheName：只认 .run-* 和 .fresh，共享缓存目录不动', () => {
  assert.equal(isDisposableCacheName('.run-123'), true);
  assert.equal(isDisposableCacheName('.fresh'), true);
  assert.equal(isDisposableCacheName('boards'), false);
  assert.equal(isDisposableCacheName('.run'), false);
  assert.equal(isDisposableCacheName('.fresh-old'), false);
});

test('runCacheChoice：默认每轮一次性、--fresh 一次性、显式 --cache 永不删', () => {
  assert.deepEqual(runCacheChoice({now: 123}), {
    mode: 'run',
    cacheArg: 'out/cache/.run-123',
    ephemeral: true,
    pruneBefore: true,
  });
  assert.deepEqual(runCacheChoice({fresh: true, explicitCache: 'out/user-cache'}), {
    mode: 'fresh',
    cacheArg: 'out/cache/.fresh',
    ephemeral: true,
    pruneBefore: true,
  });
  assert.deepEqual(runCacheChoice({explicitCache: 'out/user-cache'}), {
    mode: 'explicit',
    cacheArg: 'out/user-cache',
    ephemeral: false,
    pruneBefore: false,
  });
});

test('cleanupRunCache：真删到了才报 true 并写日志；目录不存在或共享目录不空报', () => {
  const root = mkdtempSync(join(tmpdir(), 'sf-runcache-clean-'));
  try {
    const parent = join(root, 'cache');
    const runDir = join(parent, '.run-1');
    const shared = join(parent, 'boards');
    for (const d of [runDir, shared]) mkdirSync(d, {recursive: true});
    const logged = [];
    const log = (m) => logged.push(m);
    assert.equal(cleanupRunCache(runDir, parent, {log}), true);
    assert.equal(existsSync(runDir), false);
    assert.equal(logged.length, 1);
    assert.equal(cleanupRunCache(runDir, parent, {log}), false, '本来就不存在，不算删过');
    assert.equal(logged.length, 1, '没删到不许空报');
    assert.equal(cleanupRunCache(shared, parent, {log}), false);
    assert.equal(existsSync(shared), true);
    assert.equal(cleanupRunCache(null, parent, {log}), false);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('select.mjs 接线：探路早退与正常结束前都调用 cleanupRunCache（防回归）', () => {
  const src = readFileSync(new URL('../programs/select.mjs', import.meta.url), 'utf8');
  const probeSrc = readFileSync(new URL('../programs/select-probe.mjs', import.meta.url), 'utf8');
  assert.match(src, /runCacheChoice\(\{fresh: Boolean\(args\.fresh\), explicitCache: args\.cache\}\)/);
  const probeCall = src.indexOf('await runSelectProbe(');
  const probeEnd = src.indexOf('const report = await runFlow', probeCall);
  assert.ok(probeCall > 0 && probeEnd > probeCall, '要能定位探路分支');
  assert.match(
    probeSrc,
    /cleanupRunCache\(ephemeralCacheDir, here\('out\/cache'\), \{log\}\)/,
    '探路早退也要清本轮缓存',
  );
  assert.ok(
    probeSrc.indexOf('cleanupRunCache(', probeSrc.indexOf('await probeDiscovery(')) < probeSrc.indexOf('return null'),
    '清理必须在探路 return null 之前，挪到后面就是死代码',
  );
  const earlyReturn = src.indexOf('return null', probeCall);
  assert.ok(earlyReturn > probeCall && earlyReturn < probeEnd, '探路后要在 runFlow 之前 return null');
  const finalCleanup = src.lastIndexOf('cleanupRunCache(');
  assert.ok(finalCleanup > probeEnd, '正常结束路径也要清');
  assert.match(src.slice(finalCleanup, finalCleanup + 200), /return report;/);
});

test('pruneStaleRunCaches：清掉超过 24 小时的 .run-*/.fresh，保留新目录、共享目录与文件', () => {
  const root = mkdtempSync(join(tmpdir(), 'sf-runcache-'));
  try {
    const mk = (name, old) => {
      const p = join(root, name);
      mkdirSync(p, {recursive: true});
      writeFileSync(join(p, 'x.json'), '{}');
      if (old) {
        const t = new Date(Date.now() - 48 * 3600 * 1000);
        utimesSync(p, t, t);
        utimesSync(join(p, 'x.json'), t, t);
      }
      return p;
    };
    mk('.run-old', true);
    mk('.fresh', true);
    mk('.run-new', false);
    mk('boards', true);
    writeFileSync(join(root, '.run-file'), 'x');
    const logged = [];
    const removed = pruneStaleRunCaches(root, {log: (m) => logged.push(m)});
    assert.deepEqual(removed.sort(), ['.fresh', '.run-old']);
    assert.equal(existsSync(join(root, '.run-old')), false);
    assert.equal(existsSync(join(root, '.fresh')), false);
    assert.equal(existsSync(join(root, '.run-new')), true);
    assert.equal(existsSync(join(root, 'boards', 'x.json')), true, '共享缓存不能动');
    assert.equal(existsSync(join(root, '.run-file')), true);
    assert.ok(logged.length === 1 && /清掉 2 个/.test(logged[0]));
    assert.deepEqual(pruneStaleRunCaches(join(root, 'missing')), []);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('removeRunCache：只删 cacheParent 下一层的 .run-*/.fresh；共享目录、越界路径、嵌套目录一律拒绝', () => {
  const root = mkdtempSync(join(tmpdir(), 'sf-runcache-rm-'));
  try {
    const parent = join(root, 'out', 'cache');
    const runDir = join(parent, '.run-1');
    const shared = join(parent, 'boards');
    const outside = join(root, 'elsewhere', '.run-2');
    for (const d of [runDir, shared, outside, join(runDir, 'nested')]) mkdirSync(d, {recursive: true});
    assert.equal(removeRunCache(outside, parent), false);
    assert.equal(existsSync(outside), true, '越界路径不能删');
    assert.equal(removeRunCache(shared, parent), false);
    assert.equal(existsSync(shared), true, '共享缓存不能删');
    assert.equal(removeRunCache(join(runDir, 'nested'), parent), false, '嵌套层不算单轮目录');
    assert.equal(existsSync(runDir), true);
    assert.equal(removeRunCache(runDir, parent), true);
    assert.equal(existsSync(runDir), false);
    assert.equal(removeRunCache(null, parent), false);
    assert.equal(removeRunCache(runDir, null), false);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
