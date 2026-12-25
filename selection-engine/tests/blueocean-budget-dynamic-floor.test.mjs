// blueocean-budget-dynamic-floor.test.mjs — 2026-12-24 用户定调：重量/变体是「资金兜底线」而非全员死上限
// 规则：
//   - 最低档兜底线：重量 2kg（用户批准从 1kg 调至 2kg）、变体 ≤6；钱再少也不能跌破这条兜底线；
//   - 随资金往上动态放宽：不足 20 万（含 10 万）变体仍 ≤6；20–30 万重量 3kg / 变体 8；30 万+ 重量 5kg / 变体 12；
//   - 用户显式指定（画像字段或 CLI 参数）永远优先；标「用户定调」的月销 ≥100 / 上架 ≤24 硬门不受资金影响。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildProfile, baselineConstraintsForBudget} from '../programs/blueocean/profile.mjs';
import {buildProfileFull} from '../programs/blueocean/profile-parse.mjs';
import {resolveEntryPolicy} from '../programs/blueocean/entry-policy.mjs';
import {buildEntryPolicyOverrides} from '../programs/blueocean/run-config-core.mjs';

const policyOfCny = (cny, extra = {}) => {
  const {profile, policy, assumptions} = buildProfile({budget: {firstOrderCny: cny}, ...extra});
  return {profile, policy, assumptions};
};

test('最低档兜底线：资金再少也不跌破重量 2kg / 变体 6，且月销 100 与上架 24 硬门不受影响', () => {
  for (const cny of [null, 0, 1000, 5000, 50000]) {
    const {profile, policy} = policyOfCny(cny);
    assert.equal(profile.constraints.maxWeightKg, 2, `资金 ${cny} 重量应为兜底线 2kg`);
    assert.equal(profile.constraints.maxVariationCount, 6);
    assert.equal(policy.maxWeightKg, 2);
    assert.equal(policy.maxVariationCount, 6);
    // 用户铁律不受资金影响
    assert.equal(policy.salesMin, 100);
    assert.equal(policy.ageMaxMonths, 24);
  }
  assert.match(policyOfCny(5000).assumptions.join('；'), /兜底线 2kg/);
});

test('10 万人民币预算：按用户定调变体仍保持 ≤6、重量 2kg（不被高预算默认规则放大变体压库存）', () => {
  const {policy} = policyOfCny(100000);
  assert.equal(policy.maxWeightKg, 2);
  assert.equal(policy.maxVariationCount, 6);
});

test('从底线往上动态变化：20–30 万放宽到 3kg / 8 变体，30 万+ 放宽到 5kg / 12 变体', () => {
  for (const cny of [199999]) {
    assert.equal(policyOfCny(cny).policy.maxVariationCount, 6);
  }
  for (const cny of [200000, 250000, 299999]) {
    const {policy} = policyOfCny(cny);
    assert.equal(policy.maxWeightKg, 3, `资金 ${cny} 重量应上浮到 3kg`);
    assert.equal(policy.maxVariationCount, 8, `资金 ${cny} 变体应上浮到 8`);
  }
  for (const cny of [300000, 500000]) {
    const {policy} = policyOfCny(cny);
    assert.equal(policy.maxWeightKg, 5);
    assert.equal(policy.maxVariationCount, 12);
  }
});

test('显式指定永远优先于资金上浮（含显式 1kg、显式 4 变体、显式不限变体）', () => {
  assert.equal(policyOfCny(300000, {constraints: {maxWeightKg: 1.5}}).policy.maxWeightKg, 1.5);
  assert.equal(policyOfCny(300000, {constraints: {maxVariationCount: 4}}).policy.maxVariationCount, 4);
  assert.equal(policyOfCny(300000, {constraints: {maxVariationCount: null}}).policy.maxVariationCount, null);
  // 低预算但卖家明确说只要 1kg 以内，也听卖家的（1kg 是显式偏好，兜底线只管“没说”时）
  assert.equal(policyOfCny(1000, {constraints: {maxWeightKg: 1}}).policy.maxWeightKg, 1);
});

test('自述文本含资金时，经 buildProfileFull 过滤“没说”提示且仍走资金动态档', () => {
  const full = buildProfileFull({description: '我做亚马逊，有30万预算'});
  assert.equal(full.profile.budget.firstOrderCny, 300000);
  assert.equal(full.policy.maxWeightKg, 5);
  assert.equal(full.policy.maxVariationCount, 12);
});

test('预算写在其它资金字段或自述里：走真实 buildProfile / buildProfileFull 链路端到端触发（防接线断点）', () => {
  // 单函数基准保留验证
  assert.equal(baselineConstraintsForBudget({totalCny: 220000}).maxVariationCount, 8);
  // 端到端 buildProfile（评审抓出的断点：此前 budget 归一对象把 totalCny 裁掉了）
  assert.equal(buildProfile({budget: {totalCny: 250000}}).policy.maxVariationCount, 8);
  assert.equal(buildProfile({budget: {capitalCny: 350000}}).policy.maxWeightKg, 5);
  assert.equal(buildProfile({budget: {commercialBudgetCny: 200000}}).policy.maxWeightKg, 3);

  // 自述“首批少、总资金多”两种语序都要拿到总资金上浮（且首批上限 firstOrderCny 仍按首批 2 万保留）
  for (const desc of ['首批备货2万，总资金30万', '总资金30万，首批备货2万']) {
    const full = buildProfileFull({description: desc});
    assert.equal(full.profile.budget.firstOrderCny, 20000, `${desc}：首批预算应保持 2 万`);
    assert.equal(full.policy.maxFirstOrderCny, 20000);
    assert.equal(full.policy.maxWeightKg, 5, `${desc}：总资金 30 万重量应上浮到 5kg`);
    assert.equal(full.policy.maxVariationCount, 12, `${desc}：总资金 30 万变体应上浮到 12`);
  }

  // 防呆：自述“有30万资金，只能做1kg以内的”——1kg 的 1k 不能被读成 1000 元预算，显式 1kg 仍优先
  const w1 = buildProfileFull({description: '有30万资金，只能做1kg以内的'});
  assert.equal(w1.profile.budget.firstOrderCny, 300000);
  assert.equal(w1.policy.maxWeightKg, 1);
});

test('端到端经过 entryPolicy 策略层：高预算上浮不被压回 6，agent 提议超上限放宽一律驳回', () => {
  // 固定规则回退路径（模型没跑成）
  for (const [cny, w, v] of [
    [100000, 2, 6],
    [250000, 3, 8],
    [350000, 5, 12],
  ]) {
    const {profile, policy} = policyOfCny(cny);
    const r = resolveEntryPolicy({profile, policy});
    assert.equal(r.policy.maxWeightKg, w, `resolved 后重量应保留动态基线 ${w}kg`);
    assert.equal(r.policy.maxVariationCount, v, `resolved 后变体应保留动态基线 ${v}`);
  }

  // 10 万预算 agent 提议把变体放宽到 12：超画像能力上限，必须驳回保持 6
  const p10 = policyOfCny(100000);
  const r10 = resolveEntryPolicy({
    profile: p10.profile,
    policy: p10.policy,
    aiResult: {ok: true, value: {gates: {maxVariationCount: {mode: 'hard', value: 12}}}},
  });
  assert.equal(r10.policy.maxVariationCount, 6, '10 万预算 agent 提议 12 变体必须被驳回');
  assert.ok(
    r10.entryPolicy.rejected.some((x) => x.key === 'maxVariationCount'),
    '驳回记录里应写明变体上限',
  );

  // 30 万预算 agent 提议 20 变体（超动态能力上限 12）：驳回保持 12；提议 10（收紧）允许
  const p30 = policyOfCny(300000);
  const r30bad = resolveEntryPolicy({
    profile: p30.profile,
    policy: p30.policy,
    aiResult: {ok: true, value: {gates: {maxVariationCount: {mode: 'hard', value: 20}}}},
  });
  assert.equal(r30bad.policy.maxVariationCount, 12, '超上浮后上限的提议仍驳回');
  const r30ok = resolveEntryPolicy({
    profile: p30.profile,
    policy: p30.policy,
    aiResult: {ok: true, value: {gates: {maxVariationCount: {mode: 'hard', value: 10}}}},
  });
  assert.equal(r30ok.policy.maxVariationCount, 10, '在上限内收紧允许');
});

test('显式 CLI 参数覆盖走真实配置链（run-config-core 逻辑）：--max-weight-kg / --max-variations 优先生效', () => {
  // 真实链路：CLI 显式值先进 PROFILE_INPUT.constraints → buildProfile 显式优先 → policyBase → overrides
  const {profile, policy} = policyOfCny(300000, {constraints: {maxWeightKg: 1.2, maxVariationCount: 3}});
  const overrides = buildEntryPolicyOverrides({
    mode: null,
    flagOn: (k) => k === 'max-variations',
    policyBase: policy,
    variationExplicit: true,
  });
  const r = resolveEntryPolicy({
    profile,
    policy,
    overrides,
    aiResult: {ok: true, value: {gates: {maxVariationCount: {mode: 'hard', value: 12}}}},
  });
  assert.equal(r.policy.maxWeightKg, 1.2, '显式 1.2kg 不被资金上浮覆盖');
  assert.equal(r.policy.maxVariationCount, 3, '显式 --max-variations=3 不被资金上浮和 agent 覆盖');
});
