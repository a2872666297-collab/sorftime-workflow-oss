// tests/entry-ask.test.mjs — run.mjs ask 是卖家入口的别名
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {main as runMain} from '../programs/run.mjs';

test('run.mjs ask "帮我选品"：转给入口，返回计划对象', async () => {
  const logs = [];
  const orig = console.log;
  console.log = (l = '') => logs.push(String(l));
  try {
    const out = await runMain(['ask', '帮我选品']);
    assert.ok(out && typeof out === 'object', '要返回计划对象');
    assert.ok(Array.isArray(out.steps) && out.steps.length > 0);
  } finally {
    console.log = orig;
  }
  const text = logs.join('\n');
  assert.match(text, /画像\(L3\)/, '什么都没说走默认画像');
  assert.match(text, /只出计划，没花积分/);
  assert.equal(text.includes('没看到链接'), false, '纯文字不该报"链接没解析出来"');
});

test('run.mjs 的目录里写了卖家入口别名', () => {
  const src = readFileSync(resolve('selection-engine/programs/run.mjs'), 'utf8');
  assert.match(src, /first === 'ask'/);
  assert.match(src, /卖家入口：run\.mjs ask/);
});
