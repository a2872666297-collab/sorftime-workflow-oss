// blueocean-import-guard.test.mjs — blueocean.mjs 的 isMain 守卫：直接运行才执行流程，被 import 时只加载声明
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const entry = fileURLToPath(new URL('../programs/blueocean.mjs', import.meta.url));
const offline = {
  ...process.env,
  SORFTIME_OFFLINE: '1',
  SORFTIME_WEB_DISABLED: '1',
  SORFTIME_LOCAL_DISABLED: '1',
  SORFTIME_APPROVE_CREDITS: '1',
};

test('blueocean.mjs 被 import 时只加载声明（main/isMain），不会真的跑流程或发请求', () => {
  const code = `const m = await import(${JSON.stringify(pathToFileURL(entry).href)}); console.log(JSON.stringify({main: typeof m.main, isMain: m.isMain}));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 15000,
    env: offline,
  });
  assert.equal(r.error, undefined, `import 子进程异常/超时：${r.error?.message ?? ''}`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '', 'import 时不该有任何流程日志/报错');
  assert.equal(r.stdout.trim(), JSON.stringify({main: 'function', isMain: false}));
});

test('blueocean.mjs 直接运行时 isMain 守卫放行，--help 仍正常输出并退出 0', () => {
  const r = spawnSync(process.execPath, [entry, '--help'], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 15000,
    env: offline,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /蓝海选品/);
  assert.match(r.stdout, /--max-variations=6/);
});

test('从另一真实脚本 import blueocean.mjs（argv[1] 为 importer 文件）也不执行流程', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blueocean-import-guard-'));
  const file = join(dir, 'importer.mjs');
  try {
    writeFileSync(
      file,
      `const m = await import(${JSON.stringify(pathToFileURL(entry).href)}); console.log(JSON.stringify({main: typeof m.main, isMain: m.isMain}));\n`,
      'utf8',
    );
    const r = spawnSync(process.execPath, [file], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 15000,
      env: offline,
    });
    assert.equal(r.error, undefined, `import 子进程异常/超时：${r.error?.message ?? ''}`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '', '从另一个脚本 import 时也不该有流程日志/报错');
    assert.equal(r.stdout.trim(), JSON.stringify({main: 'function', isMain: false}));
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
