// differentiation.test.mjs — 差评主题 → 可改方向：只认映射表、没数据不冒充、样本薄要明说。
import test from 'node:test';
import assert from 'node:assert/strict';

import {differentiationClues, THEME_ACTIONS} from '../programs/select/differentiation.mjs';
import {RETURN_REASONS} from '../knowledge/return-reasons.mjs';
import {PATTERNS} from '../knowledge/failure-patterns.mjs';

test('正常差评：按 negative 降序取 TOP 3，negative=0 的主题不出现', () => {
  const analysis = {
    ok: true,
    thinSample: false,
    totalMentions: 500,
    topNegative: [
      {topic: 'size', group: 'fit', mention: 60, positive: 5, negative: 55},
      {topic: 'lid stability', group: 'Select to learn more', mention: 150, positive: 40, negative: 110},
      {topic: 'durability', group: 'quality', mention: 90, positive: 8, negative: 82},
      {topic: 'color', group: 'appearance', mention: 40, positive: 39, negative: 1},
      {topic: 'quality', group: 'quality', mention: 30, positive: 30, negative: 0},
    ],
    topPositive: [{topic: 'size', group: 'fit', mention: 25, positive: 25, negative: 0}],
  };
  const r = differentiationClues(analysis);

  assert.equal(r.ok, true);
  assert.deepEqual(
    r.complaints.map((c) => c.topic),
    ['lid stability', 'durability', 'size'],
  );
  assert.equal(r.complaints.length, 3);
  assert.ok(!r.complaints.some((c) => c.topic === 'quality'), 'negative=0 的主题不该出现');
  // 抱怨项字段固定：topic/group/negative/mention/positive
  assert.deepEqual(Object.keys(r.complaints[0]).sort(), ['group', 'mention', 'negative', 'positive', 'topic']);
  // 方向顺序跟抱怨顺序一致，且只来自映射表
  assert.deepEqual(
    r.hints.map((h) => h.theme),
    ['sturdiness', 'quality_defect', 'size_fit'],
  );
  for (const hint of r.hints) {
    const def = THEME_ACTIONS.find((t) => t.theme === hint.theme);
    assert.equal(hint.action, def.action, '方向必须原样来自映射表');
    assert.ok(hint.matchedOn, '每条方向要写清命中了什么词');
  }
  assert.ok(!/没采到/.test(r.note));
  assert.match(r.caliber, /不是改款方案/);
});

test('同一 theme 只出一条方向：durability 与 quality 都归质量类，取 negative 高的那条', () => {
  const r = differentiationClues({
    ok: true,
    topNegative: [
      {topic: 'quality', group: '', mention: 100, positive: 45, negative: 55},
      {topic: 'durability', group: '', mention: 90, positive: 8, negative: 82},
      {topic: 'lid stability', group: '', mention: 150, positive: 40, negative: 110},
    ],
  });
  const quality = r.hints.filter((h) => h.theme === 'quality_defect');
  assert.equal(quality.length, 1, '同一 theme 只许一条');
  assert.match(quality[0].matchedOn, /durability/, '取 negative 更高的抱怨作为命中来源');
  assert.equal(r.hints.length, 2);
});

test('thinSample 透传：结果照给，note 写清提及条数', () => {
  const r = differentiationClues({
    ok: true,
    thinSample: true,
    totalMentions: 13,
    topNegative: [{topic: 'size', group: 'fit', mention: 7, positive: 0, negative: 7}],
  });
  assert.equal(r.thinSample, true);
  assert.equal(r.complaints.length, 1);
  assert.equal(r.hints.length, 1);
  assert.match(r.note, /提及样本只有 13 条，排名不能当结论/);
});

test('没数据：ok:false 且 note 说没采到，不用空数组冒充"没有抱怨"', () => {
  const inputs = [
    null,
    undefined,
    {},
    {ok: false, missing: ['customersSay'], note: '没有评论主题数据（product_customers_say 无返回）'},
  ];
  for (const input of inputs) {
    const r = differentiationClues(input);
    assert.equal(r.ok, false);
    assert.match(r.note, /没采到/);
    assert.equal(r.complaints, null, '必须是 null，不能是 []');
    assert.equal(r.hints, null);
    assert.equal(r.thinSample, null);
    assert.match(r.caliber, /不是改款方案/);
  }
});

test('未匹配主题：只给抱怨、不给方向，note 写明映射表没覆盖', () => {
  const r = differentiationClues({
    ok: true,
    topNegative: [
      {topic: 'value for money', group: '', mention: 50, positive: 20, negative: 30},
      {topic: 'appearance', group: '', mention: 40, positive: 28, negative: 12},
      {topic: 'functionality', group: '', mention: 30, positive: 22, negative: 8},
    ],
  });
  assert.equal(r.ok, true);
  assert.equal(r.complaints.length, 3, '抱怨照给');
  assert.deepEqual(r.hints, [], '映射表没覆盖就不硬编方向');
  assert.match(r.note, /有 3 条抱怨没有对应方向（映射表没覆盖）/);
});

test('嵌套形状 {rec:{topics,totals}} 也能读', () => {
  const r = differentiationClues({
    rec: {
      topics: [
        {topic: 'installation', group: 'assembly', mention: 20, positive: 2, negative: 18},
        {topic: 'odor', group: 'smell', mention: 12, positive: 2, negative: 10},
      ],
      totals: {mention: 32, positive: 4, negative: 28},
    },
  });
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.complaints.map((c) => c.topic),
    ['installation', 'odor'],
  );
  assert.deepEqual(
    r.hints.map((h) => h.theme),
    ['assembly', 'odor'],
  );
});

test('maxComplaints / maxHints 截断', () => {
  const r = differentiationClues(
    {
      ok: true,
      topNegative: [
        {topic: 'size', mention: 50, positive: 0, negative: 50},
        {topic: 'installation', mention: 40, positive: 0, negative: 40},
        {topic: 'odor', mention: 30, positive: 0, negative: 30},
        {topic: 'cleaning', mention: 20, positive: 0, negative: 20},
        {topic: 'compatibility', mention: 10, positive: 0, negative: 10},
      ],
    },
    {maxComplaints: 2, maxHints: 1},
  );
  assert.equal(r.complaints.length, 2);
  assert.deepEqual(
    r.complaints.map((c) => c.topic),
    ['size', 'installation'],
  );
  assert.equal(r.hints.length, 1);
  assert.equal(r.hints[0].theme, 'size_fit');
});

test('直接给 {topics} 形状、中文主题也能匹配', () => {
  const r = differentiationClues({
    ok: true,
    topics: [
      {topic: '尺寸', group: '规格', mention: 30, positive: 2, negative: 28},
      {topic: '异味', group: '', mention: 20, positive: 1, negative: 19},
      {topic: '安装', group: '', mention: 10, positive: 1, negative: 9},
    ],
  });
  assert.deepEqual(
    r.hints.map((h) => h.theme),
    ['size_fit', 'odor', 'assembly'],
  );
  assert.match(r.hints[0].matchedOn, /尺寸/);
});

test('有主题但没有负向：ok:true、complaints 为空，note 不等于"没采到"', () => {
  const r = differentiationClues({
    ok: true,
    thinSample: false,
    totalMentions: 80,
    topNegative: [],
    topPositive: [{topic: 'size', group: 'fit', mention: 25, positive: 25, negative: 0}],
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.complaints, []);
  assert.deepEqual(r.hints, []);
  assert.match(r.note, /没有负向提及/);
  assert.ok(!/没采到/.test(r.note), '空结果要跟"没采到"分开');
});

test('映射表覆盖 10 个维度；每条方向带 basis，且只引用仓库已有知识', () => {
  const themes = new Set(THEME_ACTIONS.map((t) => t.theme));
  const expected = [
    'size_fit',
    'quality_defect',
    'assembly',
    'leak_seal',
    'sturdiness',
    'shipping_damage',
    'expectation_gap',
    'odor',
    'cleanability',
    'compatibility',
  ];
  assert.equal(themes.size, expected.length);
  for (const id of expected) assert.ok(themes.has(id), `缺维度 ${id}`);

  // 复用的主题 id 必须在 return-reasons 里真的存在
  for (const id of ['size_fit', 'quality_defect', 'expectation_gap', 'shipping_damage']) {
    assert.ok(
      RETURN_REASONS.some((r) => r.id === id),
      `return-reasons.mjs 没有 ${id}`,
    );
  }
  // 引用的 failure-patterns id 也要真的存在
  for (const id of [
    'fit_issue',
    'durability_complaint',
    'expectation_gap',
    'fragile_high_return',
    'low_star_high_sales',
  ]) {
    assert.ok(
      PATTERNS.some((p) => p.id === id),
      `failure-patterns.mjs 没有 ${id}`,
    );
  }

  for (const t of THEME_ACTIONS) {
    assert.ok(t.action && t.action.length >= 10, `${t.theme} 没给可执行方向`);
    assert.match(
      t.basis,
      /(?:return-reasons|failure-patterns|return-rate-benchmarks)\.mjs/,
      `${t.theme} 的 basis 没引仓库知识`,
    );
    assert.ok(!/%/.test(t.action + t.basis), `${t.theme} 不许写占比`);
    assert.ok(t.match.length > 0, `${t.theme} 没有匹配词`);
  }
});

test('10 个维度的常见词都能命中对应方向', () => {
  const cases = [
    ['size', 'size_fit'],
    ['thickness', 'quality_defect'],
    ['installation', 'assembly'],
    ['leak', 'leak_seal'],
    ['wobbly', 'sturdiness'],
    ['damaged', 'shipping_damage'],
    ['color', 'expectation_gap'],
    ['smell', 'odor'],
    ['cleaning', 'cleanability'],
    ['compatible', 'compatibility'],
  ];
  for (const [topic, expectedTheme] of cases) {
    const r = differentiationClues({
      ok: true,
      topics: [{topic, group: '', mention: 10, positive: 1, negative: 9}],
    });
    assert.equal(r.hints.length, 1, `${topic} 应该命中且只命中一条方向`);
    assert.equal(r.hints[0].theme, expectedTheme, `${topic} 命中了 ${r.hints[0].theme}`);
  }
});

test('纯函数：不改入参，抱怨与方向都由入参算出', () => {
  const input = {
    ok: true,
    totalMentions: 10,
    topics: [{topic: 'size', group: 'fit', mention: 10, positive: 1, negative: 9}],
  };
  const before = JSON.stringify(input);
  const first = differentiationClues(input);
  const second = differentiationClues(input);
  assert.equal(JSON.stringify(input), before, '入参不许被修改');
  assert.deepEqual(first, second, '同一输入必须同一输出');
});
