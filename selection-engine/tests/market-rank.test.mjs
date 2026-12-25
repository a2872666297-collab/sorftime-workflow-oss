import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildMarketRanks} from '../programs/select/card.mjs';

const mk = (nodeId, name, opts = {}) => ({
  nodeId,
  name,
  status: opts.status ?? '候选',
  trendPenalty: opts.penalty ?? false,
  pass: opts.pass ?? [],
  fail: opts.fail ?? [],
  unknown: opts.unknown ?? [],
  headroom: opts.headroom ?? null,
  categoryTrend: opts.trend ?? null,
});

test('没采到的类目数字不能被当成 0（Number(null) === 0 的坑）', () => {
  const r = buildMarketRanks({
    markets: [
      mk('1', 'A', {unknown: [{label: '类目月销', value: null, status: 'unknown'}]}),
      mk('2', 'B', {pass: [{label: '类目月销', value: 5000, status: 'pass'}]}),
    ],
  });
  assert.equal(r.find((x) => x.name === 'A').ranks.capacity, undefined, 'A 没数据就不该有容量名次，更不能是第 1');
  assert.equal(r.find((x) => x.name === 'B').ranks.capacity.rank, 1);
});

test('空字符串同理：不许读成 0', () => {
  const r = buildMarketRanks({markets: [mk('1', 'A', {pass: [{label: '类目月销', value: '', status: 'pass'}]})]});
  assert.equal(r[0].ranks.capacity, undefined);
});

test('真的 0 要保留（份额 0% 是真实值，表示没人垄断）', () => {
  const r = buildMarketRanks({
    markets: [
      mk('1', 'A', {pass: [{label: 'Top3 产品份额', value: 0, status: 'pass'}]}),
      mk('2', 'B', {pass: [{label: 'Top3 产品份额', value: 30, status: 'pass'}]}),
    ],
  });
  assert.equal(r.find((x) => x.name === 'A').ranks.concentration.value, 0, '0% 是真的');
  assert.equal(r.find((x) => x.name === 'A').ranks.concentration.rank, 1, '集中度越低越好');
});

test('退潮降级的类目沉底，但不被剔除', () => {
  const r = buildMarketRanks({
    markets: [
      mk('1', '好类目', {
        pass: [
          {label: '类目月销', value: 9000, status: 'pass'},
          {label: 'Top3 产品份额', value: 20, status: 'pass'},
        ],
      }),
      mk('2', '退潮类目', {
        penalty: true,
        status: '候选（退潮降级）',
        pass: [
          {label: '类目月销', value: 9000, status: 'pass'},
          {label: 'Top3 产品份额', value: 20, status: 'pass'},
        ],
      }),
    ],
  });
  assert.equal(r.length, 2, '降级不等于剔除');
  assert.equal(r[0].name, '好类目');
  assert.equal(r[1].penalty, true);
});

test('已排除的类目不进排序池', () => {
  const r = buildMarketRanks({markets: [mk('1', '被排除', {status: '排除：退货率高'}), mk('2', '正常')]});
  assert.deepEqual(
    r.map((x) => x.name),
    ['正常'],
  );
});
