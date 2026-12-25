// tests/blueocean-stock-reminder-report.test.mjs — 1688 库存0「只提醒、不计等级」在等级/摘要/HTML/类目池文案上的离线测试
import test from 'node:test';
import assert from 'node:assert/strict';

const {gradeCandidate} = await import('../programs/blueocean/grade.mjs');
const {gradeGapSummary} = await import('../programs/blueocean/grade-summary.mjs');
const {gapTextOf} = await import('../programs/html-report.mjs');
const {categoryPoolLines} = await import('../programs/blueocean/markdown-sections.mjs');

const REMINDER = '1688 报价库存 0（起订量有值）：下单前向供应商确认（仅提醒，不计入等级）';
const baseCandidate = (reminders) => ({
  asin: 'B0REMIND1',
  price: 30,
  account: {
    grossMarginPct: 35,
    quote: {grade: 'A', priceBasis: 'own-offer'},
    reminders,
  },
  adBill: {level: 'ok'},
  patentStatus: 'cleared',
  patentImage: {level: 'low'},
});

test('grade.reminders 不计 gapCount / warningCount / estimated，也不改等级（带不带提醒等级一样是 A）', () => {
  const withRem = gradeCandidate(baseCandidate([REMINDER]));
  const without = gradeCandidate(baseCandidate([]));
  assert.equal(withRem.letter, 'A');
  assert.equal(withRem.gapCount, 0);
  assert.equal(withRem.warningCount, 0);
  assert.equal(withRem.estimated, false);
  assert.equal(withRem.reminders.length, 1);
  assert.equal(withRem.reminders[0].code, 'STOCK_ZERO_REMINDER');
  assert.match(withRem.reminders[0].text, /库存 0/);
  assert.deepEqual(
    [withRem.letter, withRem.gapCount, withRem.warningCount, withRem.estimated],
    [without.letter, without.gapCount, without.warningCount, without.estimated],
    '提醒不影响任何计级字段',
  );
  assert.equal(without.reminders.length, 0);
});

test('gradeGapSummary 与 HTML 的 gapTextOf 都带「提醒：…」，且无提醒时仍写「无（证据齐全）」', () => {
  const g = gradeCandidate(baseCandidate([REMINDER]));
  const p = {grade: g};
  assert.match(gradeGapSummary(p), /提醒：/);
  assert.match(gradeGapSummary(p), /库存 0/);
  assert.match(gapTextOf(p), /提醒：/);
  assert.match(gapTextOf(p), /库存 0/);

  const g0 = gradeCandidate(baseCandidate([]));
  assert.equal(gradeGapSummary({grade: g0}), '—');
  assert.equal(gapTextOf({grade: g0}), '无（证据齐全）', '没有提醒时保持旧行为');
});

test('categoryPoolLines：有结构预筛跳过时单列说明；没有时沿用旧文案；没有未验类目返回 []', () => {
  assert.deepEqual(categoryPoolLines({total: 10, paid: 10}), []);
  const skipped = categoryPoolLines({total: 10, paid: 6, structSkipped: 3});
  assert.equal(skipped.length, 2);
  assert.match(skipped[0], /结构预筛跳过/);
  assert.match(skipped[0], /其余 1 个受 --markets 上限/);
  const legacy = categoryPoolLines({total: 10, paid: 6, structSkipped: 0});
  assert.match(legacy[0], /不进本轮判断/);
  assert.doesNotMatch(legacy[0], /结构预筛/);
});
