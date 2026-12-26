// blueocean-quote-summary.test.mjs — 报告头 1688 报价等级摘要（纯函数，离线）
import test from 'node:test';
import assert from 'node:assert/strict';
import {quoteGradeCounts, quoteGradeSummaryLine} from '../programs/blueocean/quote-summary.mjs';

const pk = (grade) => ({account: grade === undefined ? {} : {quote: {grade}}});

test('等级计数：A/B/C/D 与未拿到等级的分别统计', () => {
  const c = quoteGradeCounts([pk('A'), pk('B'), pk('B'), pk('b'), pk('C'), pk('D'), pk(undefined), {}]);
  assert.deepEqual(c, {A: 1, B: 3, C: 1, D: 1, unknown: 2});
});

test('摘要行：列出等级分布，B 级带人工核价提示', () => {
  const line = quoteGradeSummaryLine([pk('B'), pk('B'), pk('C')]);
  assert.match(line, /1688 采购报价等级/);
  assert.match(line, /B 级 2/);
  assert.match(line, /C 级 1/);
  assert.match(line, /人工核价线索/);
});

test('没有 B 级时不写人工核价提示；没有候选返回 null', () => {
  const line = quoteGradeSummaryLine([pk('A')]);
  assert.match(line, /A 级 1/);
  assert.equal(/人工核价/.test(line), false);
  assert.equal(quoteGradeSummaryLine([]), null);
  assert.equal(quoteGradeSummaryLine(null), null);
});

test('所有候选都没报价等级：写"未拿到报价等级 N"', () => {
  const line = quoteGradeSummaryLine([pk(undefined), pk(undefined)]);
  assert.match(line, /未拿到报价等级 2/);
});
