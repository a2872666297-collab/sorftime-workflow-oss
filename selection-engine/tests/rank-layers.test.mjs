// tests/rank-layers.test.mjs — 分层排序：类目内逐维度名次（2026-12-01）
//
// 用户纠正的核心：不要"先筛再剩"，也不要"一个综合分统排所有品"。
// 正确做法是**类目内、逐维度给名次**，而且被筛掉的品也在名次里。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildRanks, ranksLine} from '../programs/select/card.mjs';

const report = {
  markets: [
    {
      name: 'Ironing Boards',
      rankRows: [
        {id: 'A', salesMonthly: 500, reviewCount: 20, price: 40, verdict: '不做'},
        {id: 'B', salesMonthly: 100, reviewCount: 300, price: 15, verdict: '可做'},
        {id: 'C', salesMonthly: 300, reviewCount: 100, price: 25, verdict: '待核'},
      ],
    },
    {
      name: 'Clocks',
      rankRows: [{id: 'Z', salesMonthly: 99999, reviewCount: 1, price: 5, verdict: '可做'}],
    },
  ],
};

test('类目内逐维度排名：月销高者前、评论低者前、售价低者前', () => {
  const r = buildRanks(report);
  const a = r.get('A');
  assert.equal(a.market, 'Ironing Boards');
  assert.equal(a.total, 3);
  assert.equal(a.ranks.salesMonthly.rank, 1, '月销 500 最高');
  assert.equal(a.ranks.reviewCount.rank, 1, '评论 20 最少');
  assert.equal(a.ranks.price.rank, 3, '售价 40 最贵');
  assert.equal(r.get('B').ranks.reviewCount.rank, 3, '评论 300 最多');
  assert.equal(r.get('C').ranks.price.rank, 2);
});

test('被筛掉的品也有名次（这才叫排序，不是先筛后剩）', () => {
  const r = buildRanks(report);
  assert.ok(r.has('A'), '"不做"的品必须还在名次里');
  assert.equal(r.get('A').verdict, '不做');
});

test('名次只在类目内有效：Clocks 的品不跟 Ironing Boards 混排', () => {
  const r = buildRanks(report);
  const z = r.get('Z');
  assert.equal(z.total, 1, 'Z 在自己类目里只有 1 个对手');
  assert.equal(z.ranks.salesMonthly.rank, 1);
});

test('缺字段的品不参与该维度排名，但不影响别的维度', () => {
  const r = buildRanks({
    markets: [
      {
        name: 'M',
        rankRows: [
          {id: 'X', salesMonthly: 10, price: null},
          {id: 'Y', salesMonthly: 20, price: 30},
        ],
      },
    ],
  });
  assert.equal(r.get('X').ranks.salesMonthly.rank, 2);
  assert.equal(r.get('X').ranks.price, undefined, '价格缺失就不给价格名次');
  assert.equal(r.get('Y').ranks.price.rank, 1, '只有一个有效价格，它就是第 1');
});

test('同名次并列不占位', () => {
  const r = buildRanks({
    markets: [
      {
        name: 'M',
        rankRows: [
          {id: 'P', salesMonthly: 100},
          {id: 'Q', salesMonthly: 100},
          {id: 'R', salesMonthly: 50},
        ],
      },
    ],
  });
  assert.equal(r.get('P').ranks.salesMonthly.rank, 1);
  assert.equal(r.get('Q').ranks.salesMonthly.rank, 1, '同值并列第 1');
  assert.equal(r.get('R').ranks.salesMonthly.rank, 3);
});

test('ranksLine 印成一句人话，带单位', () => {
  const r = buildRanks(report);
  const line = ranksLine(r.get('A'), {currency: '$'});
  assert.match(line, /月销 1\/3（500）/);
  assert.match(line, /评论 1\/3（20）/);
  assert.match(line, /售价 3\/3（\$40）/);
});

test('没有 rankRows 的老报告：不崩，返回空表', () => {
  assert.equal(buildRanks({markets: [{name: 'M'}]}).size, 0);
  assert.equal(buildRanks({}).size, 0);
});
