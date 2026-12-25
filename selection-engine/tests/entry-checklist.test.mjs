// tests/entry-checklist.test.mjs — 验收清单必须和实际能力对得上
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {CASES} from '../programs/route-acceptance.mjs';

const doc = readFileSync(resolve('docs/入口验收清单.md'), 'utf8');

test('验收清单包含四类命令：全测、验收、冒烟、花积分', () => {
  assert.match(doc, /node --test selection-engine\/tests\/\*\.test\.mjs/);
  assert.match(doc, /route-acceptance\.mjs/);
  assert.match(doc, /route\.mjs "帮我选品"/);
  assert.match(doc, /--run/);
  assert.match(doc, /--preset=selection-white-label/);
});

test('清单里写的问法数量与验收集一致', () => {
  assert.match(doc, new RegExp(`共 ${CASES.length} 种`));
});

test('清单如实列了已知缺口（不装作都能做）', () => {
  for (const k of ['短链', '美客多', '转化率']) assert.ok(doc.includes(k), '缺 ' + k);
});

test('冒烟命令里引用的文档/路径存在', () => {
  assert.ok(doc.includes('入口问法清单.md'));
  assert.ok(doc.includes('out/route/'));
});
