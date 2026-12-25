// knowledge-return-reasons.test.mjs — 退货归因的回归测试（2026-11-27 建）
//
// 被审查的硬要求：
//   1. **分类必须给改法**：只分类不给动作，等于让卖家知道病名但没药。
//   2. **不许编占比**：语料是个人经历不是抽样，"六成是尺寸问题"这种话一句都不许出现。
//   3. **可改性要标**：同样 12% 退货率，"改图文可救"和"要动供应链"是两个完全不同的局面。
//   4. **排序要跟类目/差评走**：服饰先查尺寸、易碎先查破损，不能一套顺序套所有品。
//   5. 与 failure-patterns 的分工不许混：这边从"退货这个后果"往下拆。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  RETURN_REASONS_VERSION,
  RETURN_REASONS,
  diagnoseReturnCauses,
  renderReturnReasons,
  returnReasonAudit,
} from '../knowledge/return-reasons.mjs';

test('六类原因都要齐活：有改法、有证据、可改性合法', () => {
  assert.ok(RETURN_REASONS_VERSION);
  assert.ok(RETURN_REASONS.length >= 6, '至少六类');

  const audit = returnReasonAudit();
  assert.deepEqual(audit.problems, [], `数据有问题：${audit.problems.join('；')}`);

  const ids = new Set();
  for (const r of RETURN_REASONS) {
    assert.ok(!ids.has(r.id), `id 重复：${r.id}`);
    ids.add(r.id);
    assert.ok(r.actions?.length >= 1, `${r.id} 没给改法`);
    assert.ok(r.evidence, `${r.id} 缺证据`);
    assert.ok(['listing', 'packaging', 'supplier', 'partial', 'none'].includes(r.fixable));
    assert.ok(r.whenLikely?.length, `${r.id} 要写清什么情况下最可能是它`);
  }

  // 出处已移除：原因表里不该再出现论坛名或语料路径
  assert.doesNotMatch(JSON.stringify(RETURN_REASONS), /知无不言|cases\.jsonl/);
});

test('不许出现编造的占比数字', () => {
  const text = JSON.stringify(RETURN_REASONS);
  // 六类原因的描述里不许有百分比
  assert.doesNotMatch(text, /\d{1,3}\s?%/, '原因表里出现了百分比——占比一律未测，不许编');
});

test('可改性必须覆盖从"能救"到"无解"的完整谱系', () => {
  const kinds = new Set(RETURN_REASONS.map((r) => r.fixable));
  assert.ok(kinds.has('listing'), '要有改图文就能救的（尺寸/期望）');
  assert.ok(kinds.has('packaging'), '要有改包装就能救的（破损）');
  assert.ok(kinds.has('supplier'), '要有必须动供应链的（质量）');
  assert.ok(kinds.has('none'), '要有基本无解的（恶意退货）——这是规则成本不是产品问题');
});

test('排序要跟类目走：服饰先查尺寸，易碎先查破损，电子先查质量', () => {
  const apparel = diagnoseReturnCauses({returnRatePct: 18, category: 'Apparel'});
  assert.equal(apparel.reasons[0].id, 'size_fit', '服饰第一嫌疑必须是尺寸');

  const fragile = diagnoseReturnCauses({category: 'Glass & Ceramic'});
  assert.equal(fragile.reasons[0].id, 'shipping_damage', '易碎第一嫌疑必须是破损');

  const elec = diagnoseReturnCauses({category: 'Consumer Electronics'});
  assert.equal(elec.reasons[0].id, 'quality_defect', '电子第一嫌疑必须是质量');
});

test('差评主题能改变排序——实际样本比类目先验更可信', () => {
  // 家居默认不会把质量排第一，但差评明说"用几天就坏"，质量必须顶上来
  const base = diagnoseReturnCauses({category: 'Home & Kitchen'});
  const withTheme = diagnoseReturnCauses({
    category: 'Home & Kitchen',
    reviewThemes: ['broke after two weeks', 'poor quality plating'],
  });
  assert.notEqual(base.reasons[0].id, 'quality_defect', '没有差评证据时，质量不该凭空排第一');
  assert.equal(withTheme.reasons[0].id, 'quality_defect', '有差评证据时质量必须顶上来');

  const abuse = diagnoseReturnCauses({reviewThemes: ['item was worn and returned, looks like scam']});
  assert.equal(abuse.reasons[0].id, 'return_abuse');
});

test('note 里必须挑明"不给占比"', () => {
  const withRate = diagnoseReturnCauses({returnRatePct: 12, category: 'Apparel'});
  assert.match(withRate.note, /12%/, '要带上实测退货率');
  assert.match(withRate.note, /不给占比|不编/, '必须写明不给占比');

  const noRate = diagnoseReturnCauses({});
  assert.match(noRate.note, /未测|没给/, '没给退货率也要说清');
  assert.equal(noRate.reasons.length, RETURN_REASONS.length, '没证据时全部列出，只是排序靠后');
});

test('渲染：只列被命中的，且每行都带"能不能救"', () => {
  const d = diagnoseReturnCauses({returnRatePct: 18, category: 'Apparel'});
  const lines = renderReturnReasons(d);
  assert.ok(lines.length >= 2);
  assert.ok(
    lines.some((l) => /改图文可救/.test(l)),
    '服饰尺寸问题要显示"改图文可救"',
  );
  assert.ok(!lines.some((l) => /基本无解/.test(l) && !lines.some((x) => /恶意/.test(x))), '没命中的不该刷出来');

  // 空输入不崩
  assert.deepEqual(renderReturnReasons({}).length, 0);
  assert.doesNotThrow(() => renderReturnReasons());
});
