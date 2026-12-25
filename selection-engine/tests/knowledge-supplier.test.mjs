// knowledge-supplier.test.mjs — 货源判断的回归测试（2026-11-27 建）
//
// 被审查的硬要求（这一层最容易变成"AI 瞎教人做生意"，管得比别人死）：
//
//   1. **每条都要有证据来源**：经验必须能追到帖子，不许我们编。
//   2. **语料是个人经历，不是统计**：产出的措辞不许出现"80% 的供应商""大多数工厂"这类伪统计。
//   3. **比价提示不判"这家不行"**：程序只提示"要去问什么"，不替人否定供应商——
//      只有价格结构异常（价差过大、0 价、低 MOQ）才出声。
//   4. **"单条线索"不许伪装成规矩**：level='low' 的不能被渲染成"多源印证"。
//   5. 四个阶段都要有内容，否则卖家在错的时间做对的事。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SUPPLIER_VERSION,
  SUPPLIER_CHECKS,
  supplierAudit,
  supplierChecklist,
  renderSupplierNotes,
  sourcingWarnings,
} from '../knowledge/supplier-diligence.mjs';

test('每条判断都要有证据，没证据的不许进库', () => {
  assert.ok(SUPPLIER_VERSION);
  assert.ok(SUPPLIER_CHECKS.length >= 8, '至少八条才撑得起一份清单');

  const audit = supplierAudit();
  assert.deepEqual(audit.problems, [], `数据有问题：${audit.problems.join('；')}`);

  const ids = new Set();
  for (const c of SUPPLIER_CHECKS) {
    assert.ok(!ids.has(c.id), `id 重复：${c.id}`);
    ids.add(c.id);
    assert.ok(c.evidence, `${c.id} 缺证据——经验必须有出处`);
    assert.ok(c.signals?.length, `${c.id} 要给出危险信号，否则没法用`);
    assert.ok(['high', 'medium', 'low'].includes(c.level), `${c.id} level 不合法`);
  }

  // 出处已移除：证据里不该再出现论坛名或语料路径
  assert.doesNotMatch(JSON.stringify(SUPPLIER_CHECKS), /知无不言|cases\.jsonl/);
});

test('四个阶段都要有内容——卖家最容易在错的时间做对的事', () => {
  const stages = new Set(SUPPLIER_CHECKS.map((c) => c.stage));
  for (const s of ['before_pick', 'before_order', 'on_receive', 'ongoing']) {
    assert.ok(stages.has(s), `缺阶段：${s}`);
  }
  const list = supplierChecklist();
  assert.equal(list.length, SUPPLIER_CHECKS.length);
  for (const c of list) assert.ok(c.stageLabel, `${c.id} 缺中文阶段名`);
});

test('质检这条必须有，而且是高证据级（十年老卖家原话）', () => {
  const qc = SUPPLIER_CHECKS.find((c) => c.id === 'never_trust_qc');
  assert.ok(qc, '缺"永远不要相信工厂出货品质"这条');
  assert.equal(qc.stage, 'on_receive');
  assert.equal(qc.level, 'high');
  assert.match(qc.evidence, /十年老卖家|全检/, '证据里要保留这条经验的来源强度说明');
  assert.match(qc.why, /混|不良/, '要讲清工厂为什么这么干');
});

test('渲染出来的话不许冒充统计结论', () => {
  const lines = renderSupplierNotes();
  const text = lines.join('\n');
  assert.ok(lines.length >= 8);
  // 禁止伪统计措辞
  for (const bad of ['80%', '大多数工厂', '绝大多数供应商', '统计上']) {
    assert.ok(!text.includes(bad), `不许出现伪统计措辞："${bad}"`);
  }
  // 每条要带证据强度标签
  assert.match(text, /多源印证/);
  assert.match(text, /有条件成立/);
});

test('比价提示只提示"要去问什么"，不判供应商好坏', () => {
  // 价差过大 → 提示
  const spread = sourcingWarnings([
    {price: 3.2, minOrderQty: 100},
    {price: 8.5, minOrderQty: 50},
    {price: 26.0, minOrderQty: 10},
  ]);
  const w = spread.find((x) => x.id === 'price_spread');
  assert.ok(w, '8 倍价差必须提示');
  assert.match(w.message, /规格|材质|工艺/, '要指向"不是同一种货"，而不是"有人在坑你"');
  assert.doesNotMatch(w.message, /骗子|黑店|别买/, '不许下否定结论');

  // 0 价 → 提示是"没给价"不是免费
  const zero = sourcingWarnings([{price: 0}, {price: 12}, {price: 15}]);
  assert.ok(zero.some((x) => x.id === 'missing_price'));

  // 起订量 ≤2 → 提示钓鱼询盘
  const lowMoq = sourcingWarnings([
    {price: 10, minOrderQty: 1},
    {price: 11, minOrderQty: 2},
    {price: 12, minOrderQty: 100},
  ]);
  assert.ok(lowMoq.some((x) => x.id === 'low_moq'));

  // 正常报价 → 不出声（不许每次都比比划划）
  const normal = sourcingWarnings([
    {price: 9.5, minOrderQty: 100},
    {price: 10.2, minOrderQty: 200},
    {price: 11.0, minOrderQty: 500},
  ]);
  assert.deepEqual(normal, [], '正常价差不该有提示');

  // 空/脏输入不许崩
  assert.deepEqual(sourcingWarnings([]), []);
  assert.deepEqual(sourcingWarnings(null), []);
  assert.deepEqual(sourcingWarnings([null, 'x']), []);
});

test('证据强度分档要老实：high / medium / low 各有归属', () => {
  const audit = supplierAudit();
  assert.ok(audit.byLevel.high >= 4, '至少四条高证据级');
  assert.equal(audit.byLevel.high + audit.byLevel.medium + audit.byLevel.low, SUPPLIER_CHECKS.length);

  // 单条线索级的不许被渲染成"多源印证"
  const low = SUPPLIER_CHECKS.filter((c) => c.level === 'low');
  if (low.length) {
    const lines = renderSupplierNotes(low);
    assert.doesNotMatch(lines.join('\n'), /多源印证/, '"单条线索"不许冒充"多源印证"');
  }
});
