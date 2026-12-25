// tests/plan-from-ask.test.mjs — ask → 计划：参数要原样落到步骤上，缺什么要提前说
//
// 这是"理解"与"执行"之间的接缝：模型给的数字（要几个、首单多少）不许在执行时蒸发。
import test from 'node:test';
import assert from 'node:assert/strict';
import {planFromAsk} from '../programs/plan.mjs';
import {validateAsk} from '../programs/ask.mjs';

const askOf = (raw) => {
  const v = validateAsk(raw);
  assert.equal(v.ok, true, v.errors.join('；'));
  return v.ask;
};

test('选品：预设、首单上限、要几个都落到参数上', () => {
  const p = planFromAsk(
    askOf({
      version: 1,
      platform: 'amazon',
      stages: [1],
      preset: 'selection-white-label',
      params: {'capital-cap': 500},
      wants: {count: 10},
    }),
  );
  const step = p.steps[0];
  assert.equal(step.stage.num, 1);
  assert.equal(step.stage.program, 'select');
  assert.equal(step.args.preset, 'selection-white-label');
  assert.equal(step.args['capital-cap'], '500');
  assert.equal(step.args.want, '10');
});

test('ask 里点名的环节就是环节，不再二次判断', () => {
  const p = planFromAsk(
    askOf({version: 1, platform: 'amazon', stages: ['selection'], preset: 'selection-white-label'}),
  );
  assert.deepEqual(
    p.steps.map((s) => s.stage.num),
    [1],
  );
  assert.equal(p.fallback, false);
});

test('ask 主路径：写了预算（wants.budget）也直接走蓝海主线并带 --capital-cap（2026-12-23 纠错）', () => {
  const p = planFromAsk(askOf({version: 1, platform: 'amazon', stages: [1], wants: {budget: 13889}}));
  const step = p.steps[0];
  assert.equal(step.stage.program, 'blueocean', 'ask 带预算不该落回 select 初筛');
  assert.equal(step.args['capital-cap'], '13889');
  assert.equal(step.args.preset, undefined);
  assert.equal(step.args.mode, '精铺');
  assert.ok(!step.given.includes('mode'), '推荐打法不算卖家点名');
  assert.equal(p.profile.mode, '精铺');
  // 没给预算、没点打法时仍走原路径（白牌铺货）
  const plain = planFromAsk(askOf({version: 1, platform: 'amazon', stages: [1]}));
  assert.equal(plain.steps[0].stage.program, 'select');
  assert.equal(plain.steps[0].args.preset, 'selection-white-label');
});

test('ask 预算冲突与显式预设：不双写预算参数、显式预设仍带 capital-cap（2026-12-23 增量复评 M2/M3）', () => {
  const withCny = planFromAsk(
    askOf({version: 1, platform: 'amazon', stages: [1], wants: {budget: 13889}, params: {'budget-cny': 50000}}),
  );
  const s1 = withCny.steps[0];
  assert.equal(s1.stage.program, 'blueocean');
  assert.equal(s1.args['budget-cny'], '50000', '显式 budget-cny 优先，不被覆盖');
  assert.equal(s1.args['capital-cap'], undefined, '不能同时带 capital-cap 和 budget-cny');
  const withPreset = planFromAsk(
    askOf({version: 1, platform: 'amazon', stages: [1], preset: 'selection-brand', wants: {budget: 13889}}),
  );
  assert.equal(withPreset.steps[0].stage.program, 'select');
  assert.equal(withPreset.steps[0].args['capital-cap'], '13889', '显式预设仍走 select，但预算要带下去');
});

test('诊断类环节把 ASIN 传进 id，没给就在计划里提问', () => {
  const withId = planFromAsk(
    askOf({version: 1, platform: 'amazon', stages: [2], targets: [{kind: 'asin', id: 'B0GMFM5TYL'}]}),
  );
  assert.equal(withId.steps[0].args.id, 'B0GMFM5TYL');
  assert.equal(withId.missing.length, 0);
});

test('预算和守卫同一个公式：按调用上限 × 平台最常见的单价（2026-12-04 并成一套，不再按 6 / 2 分平台）', () => {
  const a = planFromAsk(askOf({version: 1, platform: 'amazon', stages: [1], preset: 'selection-white-label'}));
  const t = planFromAsk(askOf({version: 1, platform: 'temu', stages: [1], preset: 'temu-trend-selection'}));
  assert.equal(a.budget.per, 2);
  assert.equal(t.budget.per, 2);
  assert.deepEqual([a.budget.calls, a.budget.credits], [250, 500], '选品默认上限 250 次 × 2');
  assert.deepEqual([t.budget.calls, t.budget.credits], [250, 500]);
});

test('要几个原样进计划，供跑完核对缺口', () => {
  const p = planFromAsk(
    askOf({version: 1, platform: 'amazon', stages: [1], preset: 'selection-white-label', wants: {count: 7}}),
  );
  assert.equal(p.wants.count, 7);
});

// ── 听不懂的两种：做不到 / 两种理解，必须停住，不许硬跑 ─────────

test('做不到 → 计划被拦住，零步骤', () => {
  const p = planFromAsk(
    askOf({version: 1, platform: 'amazon', unsupported: {what: '谈供应商价格', why: '没有这个环节'}}),
  );
  assert.equal(p.blocked.kind, 'unsupported');
  assert.deepEqual(p.steps, []);
});

test('两种理解 → 把选项摆出来，零步骤', () => {
  const p = planFromAsk(
    askOf({version: 1, platform: 'amazon', ambiguous: {options: [{label: '判能不能做'}, {label: '说已经放弃'}]}}),
  );
  assert.equal(p.blocked.kind, 'ambiguous');
  assert.equal(p.blocked.options.length, 2);
  assert.deepEqual(p.steps, []);
});
