// tests/route-doc.test.mjs — 问法清单文件必须与验收集同步
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CASES, runAcceptance} from '../programs/route-acceptance.mjs';
import {renderRouteDoc, routeDocDrift} from '../programs/render-route-docs.mjs';

test('问法清单文件与验收集同步（不同步就重新生成）', () => {
  const drift = routeDocDrift();
  assert.equal(drift.ok, true, drift.reason);
});

test('清单内容：每个 case 都有一行，且验收全绿', () => {
  const md = renderRouteDoc(CASES);
  const results = runAcceptance();
  assert.equal(
    results.every((r) => r.pass),
    true,
  );
  for (const c of CASES) assert.ok(md.includes(c.name), `清单缺 ${c.name}`);
  assert.match(md, new RegExp(`共 ${CASES.length} 种问法`));
  assert.equal(md.includes('❌'), false);
});
