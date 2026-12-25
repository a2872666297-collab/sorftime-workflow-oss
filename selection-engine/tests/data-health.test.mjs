import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dataHealth, renderHealth} from '../programs/select/health.mjs';

test('整批没采到的字段要点名（这才是静默失败）', () => {
  const h = dataHealth({candidates: [{id: 'A', priceUsd: 20, salesMonthly: 100}], markets: []});
  const missing = h.rows.filter((r) => r.missing === r.total).map((r) => r.label);
  assert.ok(missing.includes('重量'), '重量整批缺要点名');
  assert.match(h.verdictLine, /实际没生效/);
  assert.equal(h.ok, false);
});

test('个别行缺不算问题，不算整批缺', () => {
  const h = dataHealth({candidates: [{id: 'A', reviewCount: 10}, {id: 'B'}], markets: []});
  const r = h.rows.find((x) => x.label === '评论数');
  assert.equal(r.missing, 1);
  assert.equal(r.missing === r.total, false);
});

test('真 0 不能被算成缺失（份额 0% 是真实值）', () => {
  const h = dataHealth({
    candidates: [{id: 'A', priceUsd: 0, salesMonthly: 0, reviewCount: 0, star: 0, weightKg: 0}],
    markets: [],
  });
  // 只看候选字段那 5 行；econ/capital 那几条这题没给，缺是应该的
  for (const r of h.rows.slice(0, 5)) assert.equal(r.missing, 0, `${r.label} 被误判成缺失`);
});

test('结构层面：candidates 为空但有 picklist，要说明用了 picklist', () => {
  const h = dataHealth({candidates: [], picklist: [{id: 'P'}], markets: []});
  assert.match(h.structural.join('；'), /picklist/);
});

test('非亚马逊平台：candidates 空是常态，写成说明而不是 ⚠️ 故障', () => {
  const h = dataHealth({meta: {platform: 'walmart'}, candidates: [], picklist: [{id: 'P'}], markets: []});
  assert.equal(h.structural.length, 0, '非亚马逊不该报结构故障');
  assert.match(h.notes.join('；'), /picklist/);
  const md = renderHealth(h).join('\n');
  assert.doesNotMatch(md, /⚠️/, '常态不该用故障标记，喊多了真故障就看不见');
});

test('两边都空是故障：不是"写在哪"的问题，是这轮没东西可排', () => {
  const h = dataHealth({meta: {platform: 'temu'}, candidates: [], picklist: [], markets: []});
  assert.match(h.structural.join('；'), /没有任何可排的品/);
});

test('结构层面：扫到行但 rankRows 全空 → 排序印不出来', () => {
  const h = dataHealth({candidates: [{id: 'A'}], markets: [{name: 'M', rows: 80, rankRows: []}]});
  assert.match(h.structural.join('；'), /rankRows/);
});

test('全绿时 ok=true，渲染里说"没有发现缺口"', () => {
  const c = {
    id: 'A',
    priceUsd: 20,
    salesMonthly: 100,
    reviewCount: 10,
    star: 4.5,
    weightKg: 0.5,
    econ: {landedCost: 3, marginPct: 50},
    capital: {cashRequiredUsd: 300},
  };
  const h = dataHealth({candidates: [c], markets: []});
  assert.equal(h.ok, true);
  assert.match(renderHealth(h).join('\n'), /没有发现整批缺失或结构缺口/);
});

test('渲染只回显有问题的字段，不把全部字段刷一遍', () => {
  const h = dataHealth({
    candidates: [
      {
        id: 'A',
        priceUsd: 20,
        salesMonthly: 100,
        reviewCount: 10,
        star: 4.5,
        weightKg: 0.5,
        econ: {landedCost: 3, marginPct: 50},
        capital: {cashRequiredUsd: 300},
      },
    ],
    markets: [],
  });
  const md = renderHealth(h).join('\n');
  assert.doesNotMatch(md, /评论数：0\//, '没缺的字段不该出现');
});

test('售价：只有 price 没有 priceUsd 时不算缺失（picklist 就是这种形态）', () => {
  const h = dataHealth({candidates: [{id: 'A', price: 15.99}], markets: []});
  const r = h.rows.find((x) => x.label === '售价');
  assert.equal(r.missing, 0, 'picklist 里存的是 price，只认 priceUsd 会误报整批没采到');
});

test('售价：两个都没有才算缺失', () => {
  const h = dataHealth({candidates: [{id: 'A'}], markets: []});
  assert.equal(h.rows.find((x) => x.label === '售价').missing, 1);
});
