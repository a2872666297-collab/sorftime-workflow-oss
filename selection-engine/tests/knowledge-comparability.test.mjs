// knowledge-comparability.test.mjs — 跨平台可比性的回归测试（2026-11-27 建）
//
// 被审查的硬要求（这一层做错，等于给假跨平台结论发许可证）：
//
//   1. **绝对销量永远不可比**：各平台月销窗口不同（整类目 / Top300 / Top100 / 30 天滚动），
//      乘系数拉平就是造数。
//   2. **不可比的指标必须写清"为什么"和"不归一该怎么办"**，不许只标一句"仅供参考"。
//   3. **能比的指标必须能过关**：评分要提醒 TikTok star=0 是哨兵；均价要提醒换汇。
//   4. 每一级都要有实际归属——不许出现"全标不可比"这种偷懒的保守。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COMPARABILITY_VERSION,
  METRIC_COMPARABILITY,
  comparableMetrics,
  nonComparableMetrics,
  renderComparabilityNote,
  comparabilityAudit,
} from '../knowledge/comparability.mjs';

test('每个指标都要有等级与依据，不可比的三件事必须交代', () => {
  assert.ok(COMPARABILITY_VERSION);
  const audit = comparabilityAudit();
  assert.deepEqual(audit.problems, [], `数据有问题：${audit.problems.join('；')}`);

  assert.ok(METRIC_COMPARABILITY.length >= 7);
  const ids = new Set();
  for (const m of METRIC_COMPARABILITY) {
    assert.ok(!ids.has(m.id), `id 重复：${m.id}`);
    ids.add(m.id);
    assert.ok(m.basis, `${m.id} 缺依据`);
  }

  // 不可比的必须有 why + howInstead + whatWouldBeFake
  for (const m of nonComparableMetrics()) {
    assert.ok(m.why, `${m.id} 缺"为什么不可比"`);
    assert.ok(m.howInstead, `${m.id} 缺"不归一该怎么办"`);
    assert.ok(m.whatWouldBeFake, `${m.id} 缺"折算会变成什么假数"`);
    // 措辞不许是含糊的"仅供参考"
    assert.ok(!/仅供参考/.test(m.why), `${m.id}: 不许用"仅供参考"糊过去`);
  }
});

test('绝对销量与集中度必须是"永不归一"', () => {
  const never = nonComparableMetrics().map((m) => m.id);
  assert.ok(never.includes('demand'), '需求体量必须不可比');
  assert.ok(never.includes('concentration'), '集中度必须不可比');
  assert.ok(never.includes('profit'), '平台原生利润率必须不可比');

  const demand = METRIC_COMPARABILITY.find((m) => m.id === 'demand');
  assert.match(demand.why, /整类目|窗口/, '要写清分母不同');
  assert.match(demand.whatWouldBeFake, /折算|造数|假/, '要点名"折算就是造数"');
});

test('能比的指标不能是空的——"全标不可比"是偷懒', () => {
  const canCompare = comparableMetrics();
  assert.ok(canCompare.length >= 3, '至少要能比出三项，否则这张表没有行动价值');

  // 评分必须是最稳的一项
  const star = METRIC_COMPARABILITY.find((m) => m.id === 'avgStar');
  assert.equal(star.level, 'direct', '评分是同一量表，应可直接比');
  assert.match(star.caveat, /TikTok|0/, '必须提醒 TikTok star=0 是"无评分"哨兵');

  // 均价可以比但要换汇
  const price = METRIC_COMPARABILITY.find((m) => m.id === 'avgPrice');
  assert.equal(price.level, 'with_note');
  assert.match(price.caveat, /币种|换汇/, '必须提醒换汇，否则是在比不同单位');
});

test('渲染：先给能比的，再说不能比的，且不许含糊', () => {
  const lines = renderComparabilityNote();
  assert.ok(lines.length >= 2);
  const text = lines.join('\n');

  assert.match(text, /可直接比/, '要先给能比的');
  assert.match(text, /不做跨平台归一/, '要明说哪些不归一');
  assert.match(text, /造数/, '要把"折算就是造数"说出来');
  assert.match(text, /替代做法/, '要给替代路径');

  // 顺序：能比 → 标清楚再比 → 不归一
  const iDirect = text.indexOf('可直接比');
  const iNever = text.indexOf('不做跨平台归一');
  assert.ok(iDirect < iNever, '能比的必须排在不能比的前面——先给行动价值');
});

test('对比工具的既有结论不许被这张表篡改', () => {
  // 这条是防回归：compare.mjs 原来就写了"各平台利润锚点都是平台原生口径"，
  // 新知识文件不许把它说成"可比的"
  const profit = METRIC_COMPARABILITY.find((m) => m.id === 'profit');
  assert.equal(profit.level, 'never');
  assert.match(profit.howInstead, /自己的成本模型/, '替代做法必须指向统一成本模型');
});
