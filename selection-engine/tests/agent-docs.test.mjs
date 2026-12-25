// agent-docs.test.mjs — 主指令文件不能超预算，但细节必须有稳定去处；README 的计数要和 workflows.json 对得上。
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');

test('AGENTS.md 不超过 65,536 字节，详细规则有文档承接', () => {
  const agents = read('AGENTS.md');
  assert.ok(
    Buffer.byteLength(agents, 'utf8') <= 65536,
    `AGENTS.md 已超过 65,536 字节预算：${Buffer.byteLength(agents, 'utf8')}`,
  );
  const targets = [
    'ARCHITECTURE.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    'docs/adr/README.md',
    'docs/选品铁律-详细.md',
    'docs/程序约束-详细.md',
  ];
  for (const rel of targets) {
    assert.ok(existsSync(new URL(rel, root)), `缺文档：${rel}`);
    assert.ok(agents.includes(rel), `AGENTS.md 没有指向 ${rel}`);
  }
});

test('README 的数据面计数与 workflows.json 一致', () => {
  const workflows = JSON.parse(read('workflows.json'));
  const readme = read('README.md');
  assert.ok(
    readme.includes(`${workflows.dataSurfaces.length} 个数据面`),
    'README 的“N 个数据面”和 workflows.json 对不上',
  );
  assert.ok(
    readme.includes(`${workflows.stages.length} + ${workflows.dataSurfaces.length} +`),
    'README 的“环节 + 数据面 + 预设”口径和 workflows.json 对不上',
  );
});
