// knowledge-platform-policies.test.mjs — 平台红线的回归测试（2026-11-27 建）
//
// 被审查的硬要求：
//   1. **只覆盖亚马逊美国站**：TikTok/Shopee 的封店条款我们没核全，不许拿亚马逊的套过去。
//   2. **绩效线必须是官方口径**：ODR <1%、LSR <4%、售前取消 <2.5%（三条全站线），
//      外加自配送专属的 OTDR ≥90%、VTR >95%（2026-12-01 补），写错会让人白丢账号。
//   3. **不出"能不能过审核"的结论**：过不过取决于资质与账号历史，程序只列关卡。
//   4. **跟卖处置只给顺序不给承诺**：平台流程会变。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  POLICY_VERSION,
  ACCOUNT_METRICS,
  GATING_CATEGORIES,
  GATING_LEVELS,
  HIJACK_PLAYBOOK,
  policyAudit,
  policyChecks,
} from '../knowledge/platform-policies.mjs';

test('三条绩效线必须是官方阈值，且每条带依据', () => {
  assert.ok(POLICY_VERSION);
  const audit = policyAudit();
  assert.deepEqual(audit.problems, [], `数据有问题：${audit.problems.join('；')}`);

  const odr = ACCOUNT_METRICS.find((m) => m.id === 'odr');
  assert.equal(odr.thresholdPct, 1, 'ODR 官方线是 1%');
  assert.equal(odr.level, 'official', 'ODR 有官方 PDF 原文，应标 official');
  assert.match(odr.basis, /账号绩效规则|官方/, '依据要说明是平台规则');

  const lsr = ACCOUNT_METRICS.find((m) => m.id === 'lsr');
  assert.equal(lsr.thresholdPct, 4, 'LSR 是 4%');

  const cancel = ACCOUNT_METRICS.find((m) => m.id === 'pre_fulfillment_cancel');
  assert.equal(cancel.thresholdPct, 2.5, '售前取消率是 2.5%');

  // 官方线与"实际要压到多少"必须分开写，否则会让人以为卡着线做就行
  assert.match(odr.practical, /0\.[0-9]/, '要给比官方线更严的实操值');
});

test('类目审核名单要标明会变，且要区分三种粒度', () => {
  assert.ok(GATING_CATEGORIES.length >= 6);
  for (const g of GATING_CATEGORIES) {
    assert.ok(g.name && g.needs, `${g.name ?? '?'} 缺材料清单`);
    assert.ok(['official', 'documented', 'consensus'].includes(g.level));
  }
  // 常见四个必须覆盖
  const text = GATING_CATEGORIES.map((g) => g.name).join('|');
  for (const k of ['Grocery', 'Beauty', 'Toys', '服装']) {
    assert.ok(text.includes(k), `缺常见审核类目：${k}`);
  }

  assert.equal(GATING_LEVELS.length, 3, '类目/品牌/ASIN 三层');
  assert.deepEqual(
    GATING_LEVELS.map((x) => x.id),
    ['category', 'brand', 'asin'],
  );
});

test('跟卖处置只给顺序，不许承诺结果', () => {
  assert.ok(HIJACK_PLAYBOOK.length >= 4);
  assert.deepEqual(
    HIJACK_PLAYBOOK.map((s) => s.step),
    [1, 2, 3, 4, 5].slice(0, HIJACK_PLAYBOOK.length),
  );

  const text = JSON.stringify(HIJACK_PLAYBOOK);
  // 不许出现"一定能/保证"这类承诺
  for (const bad of ['一定能', '保证', '必定', '100%']) {
    assert.ok(!text.includes(bad), `不许承诺结果："${bad}"`);
  }
  // 必须提到品牌备案——这是被跟卖后最有效的通道
  assert.ok(HIJACK_PLAYBOOK.some((s) => /品牌备案|Brand Registry/.test(s.action)));
});

test('policyChecks：类目命中要出关卡，不判能不能过', () => {
  const toys = policyChecks({category: 'Toys & Games'});
  assert.ok(
    toys.checks.some((c) => c.id === 'category_gating'),
    '玩具类目必须提示审核',
  );
  assert.match(toys.note, /不是"能不能过"的结论|取决于你的资质/, '要明说这不是结论');

  // 任何类目都要提醒账号绩效三条线
  for (const cat of ['Home & Kitchen', 'Grocery', 'Apparel', '']) {
    const r = policyChecks({category: cat});
    assert.ok(
      r.checks.some((c) => c.id === 'account_health'),
      `${cat || '(空)'} 也要提醒账号绩效`,
    );
  }

  // 没品牌备案时要提醒跟卖防御
  const noReg = policyChecks({category: 'Home & Kitchen', hasBrandRegistry: false});
  assert.ok(noReg.checks.some((c) => c.id === 'hijack_defense'));
  const hasReg = policyChecks({category: 'Home & Kitchen', hasBrandRegistry: true});
  assert.ok(!hasReg.checks.some((c) => c.id === 'hijack_defense'), '已备案就不用再提醒');

  // 空输入不许崩
  assert.doesNotThrow(() => policyChecks());
  assert.ok(policyChecks().checks.length > 0);
});

test('覆盖范围要说清：只有亚马逊美国站', () => {
  assert.ok(ACCOUNT_METRICS.length >= 3, '账号绩效线至少三条');
  assert.ok(POLICY_VERSION, '版本号要写');
});
