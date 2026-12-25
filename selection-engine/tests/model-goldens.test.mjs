// model-goldens.test.mjs — 模型金标入口的三套清单、文件存在性和套件筛选（不调用真模型）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {SUITES, selectSuites} from '../../scripts/evals/model-goldens.mjs';

test('模型金标入口列齐三套、脚本文件存在、筛选只收已知套件', () => {
  assert.deepEqual(
    SUITES.map((s) => s.id),
    ['rival-word', 'same-goods', 'seller-lens'],
  );
  for (const s of SUITES) {
    assert.ok(existsSync(new URL(`../../${s.script}`, import.meta.url)), s.script);
  }
  assert.deepEqual(
    selectSuites([]).map((s) => s.id),
    ['rival-word', 'same-goods', 'seller-lens'],
  );
  assert.deepEqual(
    selectSuites(['--suite=same-goods']).map((s) => s.id),
    ['same-goods'],
  );
  assert.deepEqual(
    selectSuites(['--suite=rival-word,seller-lens']).map((s) => s.id),
    ['rival-word', 'seller-lens'],
  );
  assert.throws(() => selectSuites(['--suite=nope']), /不认识的模型金标套件/);
  assert.throws(() => selectSuites(['--suite=']), /至少要写一个/);
});
