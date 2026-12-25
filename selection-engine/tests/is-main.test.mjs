import test from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {relative, resolve} from 'node:path';
import {isMainModule} from '../platforms/core/is-main.mjs';

test('isMainModule：进程入口是当前文件时为 true，别的模块为 false', () => {
  const self = pathToFileURL(process.argv[1]).href;
  assert.equal(isMainModule(self), true);
  assert.equal(isMainModule(new URL('../platforms/core/is-main.mjs', import.meta.url).href), false);
});

test('isMainModule：相对路径 argv 与 Windows 大小写混写也能认出入口', () => {
  const saved = process.argv[1];
  try {
    const abs = resolve(saved);
    process.argv[1] = relative(process.cwd(), abs);
    assert.equal(isMainModule(pathToFileURL(abs).href), true);
    if (process.platform === 'win32') {
      process.argv[1] = abs.toUpperCase();
      assert.equal(isMainModule(pathToFileURL(abs).href), true);
    }
  } finally {
    process.argv[1] = saved;
  }
});

test('isMainModule：没有 argv[1]（被 import / REPL）时为 false', () => {
  const saved = process.argv[1];
  try {
    process.argv[1] = '';
    assert.equal(isMainModule(import.meta.url), false);
  } finally {
    process.argv[1] = saved;
  }
});
