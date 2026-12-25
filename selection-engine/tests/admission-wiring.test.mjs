// tests/admission-wiring.test.mjs — 准入四问有没有真接进选品流程（静态接线测试）
//
// 背景：准入的行为已经有单测（admission.test.mjs），但如果哪天有人把
// flow.mjs 里那行 applyAdmission(candidates) 删了/挪到 capital 之前，单测不会红，
// 线上却会静默失效。这里盯的是"调用位置"，不是行为。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {applyAdmission} from '../programs/select/admission.mjs';

const flow = readFileSync(resolve('selection-engine/programs/select/flow.mjs'), 'utf8');
const admission = readFileSync(resolve('selection-engine/programs/select/admission.mjs'), 'utf8');

test('flow.mjs 引入了 applyAdmission 并真的调用', () => {
  assert.match(flow, /import \{applyAdmission\} from '\.\/admission\.mjs'/);
  assert.match(flow, /applyAdmission\(admissionTargets/);
});

test('没有深挖候选时，准入退到本轮 picklist（否则四问静默空转）', () => {
  // 2026-12-02 实跑踩到：deep=0 时 candidates 为空，准入四问什么都没问，
  // 把一个 3M Command 的品牌货判成了"可做"。
  assert.match(flow, /const admissionTargets = candidates\.length\s*\? candidates\s*:\s*allMarkets\.flatMap/);
});

test('准入调用位置：在 capital 算完之后、分档之前（顺序错了资金线会失效）', () => {
  const callIdx = flow.indexOf('applyAdmission(admissionTargets');
  const capitalIdx = flow.indexOf('opsFields(c, entry');
  const trialIdx = flow.indexOf('buildTrialPlan(');
  assert.ok(callIdx > 0, '找不到 applyAdmission 调用');
  assert.ok(capitalIdx > 0, '找不到 capital 计算');
  assert.ok(trialIdx > 0, '找不到分档');
  assert.ok(callIdx > capitalIdx, '准入必须在算完资金之后');
  assert.ok(callIdx < trialIdx, '准入必须在分档之前');
});

test('准入模块导出的东西齐全：单条判定 + 批量接线 + 依据表', () => {
  for (const name of ['admissionOf', 'applyAdmission', 'admissionLine', 'ADMISSION', 'BASIS']) {
    assert.match(admission, new RegExp(`export (const|function) ${name}`), `${name} 没导出`);
  }
});

test('有牌子又没确认授权 → 不许停在"可做"，降成"待核"', () => {
  // 2026-12-02 实跑：白牌预设把一个 3M Command 的牌子货判了"可做"，
  // 因为准入只认候选行的 decision，而 picklist 行根本没有 decision；
  // 就算问到了，品牌未授权原来也只是"未核"，verdict 不动。
  const rows = [{verdict: '可做', brand: 'Command', price: 14.99, title: 'Command Medium Black Hooks'}];
  const stats = applyAdmission(rows, {capitalCapUsd: 500, ownBrand: false, brandAuthorized: false});
  assert.equal(rows[0].verdict, '待核');
  assert.equal(rows[0].verdictBeforeAdmission, '可做');
  assert.match(rows[0].admission.line, /品牌/);
  assert.ok(stats.unknown >= 1);
});

test('明确没授权的牌子货 → 直接不做', () => {
  const rows = [{verdict: '可做', brand: 'Command', brandAuthorized: false, price: 14.99}];
  const stats = applyAdmission(rows, {capitalCapUsd: 500});
  assert.equal(rows[0].verdict, '不做');
  assert.equal(stats.blocked, 1);
});
