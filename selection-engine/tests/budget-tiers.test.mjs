// 首单预算档：只认三个档，只往"更紧"的方向压，显式命令行仍优先。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBudgetTier,
  BUDGET_TIERS,
  budgetNotesForRow,
  budgetTierLine,
  resolveBudgetTier,
} from '../programs/select/budget-tiers.mjs';

test('预算档：三种写法都认，不给就返回 null', () => {
  assert.equal(resolveBudgetTier(undefined), null);
  assert.equal(resolveBudgetTier(''), null);
  assert.equal(resolveBudgetTier('小').key, 'small');
  assert.equal(resolveBudgetTier('MID').key, 'mid');
  assert.equal(resolveBudgetTier('大档').key, 'large');
  assert.equal(resolveBudgetTier('1w').key, 'small');
  assert.equal(resolveBudgetTier('5w').key, 'mid');
  assert.equal(resolveBudgetTier('8000').key, 'small');
  assert.equal(resolveBudgetTier('30000').key, 'mid');
  assert.equal(resolveBudgetTier('80000').key, 'large');
  assert.throws(() => resolveBudgetTier('巨无霸'), /不认识的预算档/);
});

test('预算档：评论和重量只压不松；预设更紧时不动，预设要求更重时不套用', () => {
  const small = BUDGET_TIERS.small;
  const relaxed = applyBudgetTier({reviewMax: 500, weightKgMax: 5}, small);
  assert.equal(relaxed.product.reviewMax, 150);
  assert.equal(relaxed.product.weightKgMax, 1);

  const alreadyTight = applyBudgetTier({reviewMax: 80, weightKgMax: null}, small);
  assert.equal(alreadyTight.product.reviewMax, 80, '预设评论线比档位更紧，不许放松');
  assert.equal(alreadyTight.product.weightKgMax, 1);

  const heavyPreset = applyBudgetTier({weightKgMin: 2, weightKgMax: 8}, small);
  assert.equal(heavyPreset.product.weightKgMax, 8, '预设要求 ≥2kg，小档 1kg 上限不套用');
  assert.ok(heavyPreset.notes.some((n) => n.includes('不套用')));
});

test('预算档：中档/大档的上限写进一句话，报告能照抄', () => {
  assert.match(budgetTierLine(BUDGET_TIERS.mid), /中档.*首单 ≤\$7000.*评论 ≤300.*重量 ≤3kg/);
  assert.match(budgetTierLine(BUDGET_TIERS.large), /大档.*首单 ≤\$20000.*评论 ≤500.*重量 ≤10kg/);
  assert.equal(budgetTierLine(null), null);
});

test('超档提示：评论超档降待核、重量只标不降、首单超档按资金折算能先拿几件', () => {
  const tier = BUDGET_TIERS.small;
  const review = budgetNotesForRow({reviewCount: 300, weightKg: 0.5}, tier);
  assert.equal(review.length, 1);
  assert.equal(review[0].kind, 'review');
  assert.equal(review[0].downgrade, true);

  const weight = budgetNotesForRow({reviewCount: 10, weightKg: 2.2}, tier);
  assert.equal(weight[0].kind, 'weight');
  assert.equal(weight[0].downgrade, false);

  const capital = budgetNotesForRow(
    {reviewCount: 10, weightKg: 0.5, capital: {cashRequiredUsd: 5000, components: {firstOrderQty: 200}}},
    tier,
  );
  assert.equal(capital[0].kind, 'capital');
  assert.match(capital[0].text, /可先拿 56 件试/);
  assert.deepEqual(budgetNotesForRow({reviewCount: 10, weightKg: 0.5}, tier), []);
});
