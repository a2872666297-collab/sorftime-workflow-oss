import {test} from 'node:test';
import assert from 'node:assert/strict';
import {briefMarket} from '../programs/select/report.mjs';

test('briefMarket 必须把扫到的行带出去（漏一行整个排序就没了）', () => {
  const m = {
    rec: {id: '1', name: 'M'},
    market: {},
    rows: [{id: 'A'}, {id: 'B'}],
    rankRows: [
      {id: 'A', salesMonthly: 10},
      {id: 'B', salesMonthly: 20},
    ],
    counts: {可做: 1, 待核: 0, 不做: 1},
  };
  const b = briefMarket(m);
  assert.equal(b.rows, 2, 'rows 仍然是计数');
  assert.equal(b.rankRows.length, 2, 'rankRows 必须是行本身，不是计数');
  assert.equal(b.rankRows[0].id, 'A');
});

test('没有 rankRows 时给空数组，不给 null（下游 .map 会炸）', () => {
  const b = briefMarket({rec: {}, market: {}});
  assert.ok(Array.isArray(b.rankRows));
  assert.equal(b.rankRows.length, 0);
});
