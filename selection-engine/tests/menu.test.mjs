// tests/menu.test.mjs — 能力菜单必须从 workflows.json 现生成，且不许退化成"只知道名字"
//
// 为什么要这条：菜单是给大模型判断"这句话该跑哪个环节"的唯一依据。
// 一旦某个环节缺 question/input，模型就只能靠名字猜——2026-12-02 的误路由就是这么来的。
import test from 'node:test';
import assert from 'node:assert/strict';
import {menuLines, renderMenu} from '../programs/menu.mjs';
import {loadCatalog} from '../programs/catalog.mjs';

test('菜单覆盖全部环节，一条不少', () => {
  const doc = loadCatalog();
  const lines = menuLines(doc);
  assert.equal(lines.length, doc.stages.length);
});

test('每一行都带"答什么问题"和"要什么输入"', () => {
  for (const line of menuLines()) {
    assert.match(line, /^(\d+)\. .+｜答：.+｜要：.+$/, `这行不完整：${line}`);
  }
});

test('环节缺 question 时直接报错，不许静默生成残缺菜单', () => {
  const doc = {stages: [{num: 1, key: 'x', name: 'X', input: '方向词'}]};
  assert.throws(() => menuLines(doc), /缺 question/);
});

test('渲染出来带头带尾，便于模型照着写 ask', () => {
  const md = renderMenu();
  assert.match(md, /环节菜单/);
  assert.match(md, /ask-schema\.md/);
});

test('带 menuHint 的数据面在菜单里露出提示，卖家不用知道隐藏参数也能被引导', () => {
  const md = renderMenu();
  assert.match(md, /数据面补充/);
  assert.match(md, /全球消费者偏好分析/);
  assert.match(md, /这产品适合哪些市场/);
});
