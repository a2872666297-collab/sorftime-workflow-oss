// tests/amazon-ip-review-skill.test.mjs — 项目内 IP 自审 skill 的存在与红线（离线）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const ROOT = fileURLToPath(new URL('../../skills/amazon-ip-review/', import.meta.url));
const read = (p) => fs.readFileSync(join(ROOT, p), 'utf8');

test('amazon-ip-review skill 存在且有触发说明', () => {
  const s = read('SKILL.md');
  assert.match(s, /^---\nname: amazon-ip-review\n/m);
  assert.match(s, /description: .*亚马逊选品的知识产权/);
  assert.match(s, /不提供律师法律意见/);
  assert.match(s, /不能替代律师/);
});

test('红线：不冒充法律意见、视觉要真图、商标不是 clearance、独立权利要求全列', () => {
  const s = read('SKILL.md') + read('references/method.md');
  assert.match(s, /不是律师意见/);
  assert.match(s, /真实图片输入|真视觉/);
  assert.match(s, /不是 clearance|不等于 clearance/);
  assert.match(s, /全部独立权利要求/);
  assert.match(s, /状态矛盾/);
  assert.match(s, /故意侵权|TRO/);
});

test('模板和参考文件齐全', () => {
  assert.match(read('templates/risk-report.md'), /IP 风险审查报告/);
  assert.match(read('templates/risk-report.md'), /不是律师法律意见/);
  assert.match(read('references/method.md'), /必须转律师的情况/);
});
