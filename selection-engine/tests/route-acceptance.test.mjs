// tests/route-acceptance.test.mjs — 卖家视角验收：12 个真实问法全通过才算入口合格
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CASES, runAcceptance, renderAcceptance} from '../programs/route-acceptance.mjs';

test('入口验收：12 个卖家问法全部通过', () => {
  const results = runAcceptance();
  const bad = results.filter((r) => !r.pass);
  assert.equal(bad.length, 0, '不通过的：' + bad.map((b) => b.name + '(' + b.fails.join('；') + ')').join(' / '));
  assert.equal(results.length, CASES.length);
});

test('验收表能给人看：有原话、环节、结果', () => {
  const md = renderAcceptance(runAcceptance());
  assert.match(md, /卖家原话/);
  assert.match(md, new RegExp(`通过 ${CASES.length}`));
  assert.equal(md.includes('undefined'), false);
});
