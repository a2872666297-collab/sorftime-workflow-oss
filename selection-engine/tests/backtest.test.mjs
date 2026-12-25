// backtest.test.mjs — 历史回测的离线测试：纯函数 + 取数解析/缓存，全部用合成数据。
//
// 不发网络：取数的 fetch 用假 call 顶上（createSource 的 call 参数），
// 从 import 到断言都不碰 MCP；额度、留痕、台账一律没动。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_SAMPLE,
  addMonths,
  applyGates,
  computeHitRate,
  measureOutcome,
  normalizeMonth,
  rankTopBySales,
  survivalRate,
  sweepThresholds,
} from '../backtest/engine.mjs';
import {createSource, normalizeSnapshotRow, parseTrendSeries} from '../backtest/source.mjs';
import {renderMarkdown} from '../backtest/run-backtest.mjs';
import {BudgetExceeded} from '../platforms/core/budget.mjs';

/** 一行合成商品（字段名跟 source 归一化后一致） */
const row = (asin, over = {}) => ({
  asin,
  salesMonthly: 500,
  price: 20,
  reviewCount: 100,
  star: 4.5,
  ...over,
});

// ── 门槛过滤 ────────────────────────────────────────────────────────────────

test('门槛：过线/低于月销/评论超限/售价出带各算各的，fail 按原因计数', () => {
  const rows = [
    row('PASS'),
    row('LOW_SALES', {salesMonthly: 50}),
    row('MANY_REVIEWS', {reviewCount: 800}),
    row('PRICE_OUT', {price: 60}),
  ];
  const r = applyGates(rows, {salesMin: 100, reviewMax: 500, priceMin: 15, priceMax: 40});
  assert.equal(r.total, 4);
  assert.deepEqual(
    r.pass.map((x) => x.asin),
    ['PASS'],
  );
  assert.equal(r.fail['月销低于下限'], 1);
  assert.equal(r.fail['评论数超上限'], 1);
  assert.equal(r.fail['售价超上限'], 1);
  // 每行都带结论，报告直接能列"为什么没过"
  assert.equal(r.rows.find((x) => x.asin === 'MANY_REVIEWS').gatePass, false);
  assert.deepEqual(r.rows.find((x) => x.asin === 'MANY_REVIEWS').gateFail, ['评论数超上限']);
});

test('门槛：没采到的字段判"没采到"，不补 0；同一行同一原因只计一次', () => {
  const r = applyGates([row('MISSING_PRICE', {price: null})], {priceMin: 15, priceMax: 40, salesMin: 100});
  assert.equal(r.passCount, 0);
  assert.deepEqual(r.fail, {售价没采到: 1});
  assert.deepEqual(r.rows[0].gateFail, ['售价没采到']);
});

test('门槛：月销售额按售价×月销算；缺价或缺月销就判"算不了"', () => {
  const r = applyGates(
    [
      row('OK', {price: 10, salesMonthly: 400}),
      row('LOW', {price: 5, salesMonthly: 400}),
      row('NO_PRICE', {price: null}),
    ],
    {revenueMin: 3000},
  );
  assert.deepEqual(
    r.pass.map((x) => x.asin),
    ['OK'],
  );
  assert.equal(r.fail['月销售额低于下限'], 1);
  assert.equal(r.fail['月销售额算不了（售价或月销没采到）'], 1);
});

test('门槛：gate 值为 null 时这条线不生效（不是按 0 判）', () => {
  const r = applyGates([row('A', {price: 999})], {priceMin: 15, priceMax: null, revenueMin: null});
  assert.equal(r.passCount, 1);
  assert.equal(r.fail['售价超上限'] ?? 0, 0);
});

test('门槛：评分 0 是"没采到"的哨兵，不是 0 分', () => {
  const r = applyGates([row('A', {star: null}), row('B', {star: 0})], {starMin: 4});
  assert.equal(r.passCount, 0);
  assert.equal(r.fail['评分没采到'], 2);
});

// ── 走势窗口 ────────────────────────────────────────────────────────────────

test('走势：3 个月 100→150→120，首末 +20%，平均 123.3，回撤 -20%', () => {
  const o = measureOutcome(
    [
      {month: '2026-08', value: 100},
      {month: '2026-09', value: 150},
      {month: '2026-10', value: 120},
    ],
    {startMonth: '2026-08', months: 3},
  );
  assert.equal(o.ok, true);
  assert.equal(o.endMonth, '2026-10');
  assert.equal(o.changePct, 20);
  assert.equal(o.avgMonthly, 123.3);
  assert.equal(o.maxDrawdownPct, -20);
});

test('走势：缺月份直接判不了，不拿相邻月顶替', () => {
  const o = measureOutcome(
    [
      {month: '2026-08', value: 100},
      {month: '2026-10', value: 120},
    ],
    {startMonth: '2026-08', months: 3},
  );
  assert.equal(o.ok, false);
  assert.match(o.note, /2026-09/);
  assert.match(o.note, /不猜/);
});

test('走势：起点为 0 算不了百分比，返回 ok:false', () => {
  const o = measureOutcome(
    [
      {month: '2026-08', value: 0},
      {month: '2026-09', value: 10},
      {month: '2026-10', value: 20},
    ],
    {startMonth: '2026-08', months: 3},
  );
  assert.equal(o.ok, false);
  assert.match(o.note, /算不了/);
});

test('走势：窗口少于 2 个月或起点月份不合法，直接拒绝', () => {
  assert.match(measureOutcome([{month: '2026-08', value: 100}], {startMonth: '2026-08', months: 1}).note, /至少/);
  assert.match(measureOutcome([], {startMonth: '2026-13', months: 3}).note, /不合法/);
});

test('走势：兼容接口原始形状 {period, sales}，并跳过负数点', () => {
  const o = measureOutcome(
    [
      {period: '2026-07', sales: 999},
      {period: '2026-08', sales: 80},
      {period: '2026-09', sales: -1},
      {period: '2026-10', sales: 100},
    ],
    {startMonth: '2026-08', months: 3},
  );
  assert.equal(o.ok, false); // 2026-09 是 -1，窗口断了
  assert.match(o.note, /2026-09/);
});

// ── 命中率 ──────────────────────────────────────────────────────────────────

test('命中率：+30 涨、-25 跌、±5 没动；平均与中位数', () => {
  const h = computeHitRate(
    [30, -25, 5, 0].map((changePct) => ({changePct})),
    {upPct: 20},
  );
  assert.equal(h.n, 4);
  assert.equal(h.up, 1);
  assert.equal(h.down, 1);
  assert.equal(h.flat, 2);
  assert.equal(h.upRate, 25);
  assert.equal(h.downRate, 25);
  assert.equal(h.avgChangePct, 2.5);
  assert.equal(h.medianChangePct, 2.5);
  assert.equal(h.insufficient, true);
});

test('命中率：边界 +20/-20 分别算涨/跌，不重复计数', () => {
  const h = computeHitRate(
    [20, -20].map((changePct) => ({changePct})),
    {upPct: 20},
  );
  assert.equal(h.up, 1);
  assert.equal(h.down, 1);
  assert.equal(h.flat, 0);
});

test('命中率：样本 <20 标样本不足；空样本返回 null 比率', () => {
  const small = computeHitRate(Array.from({length: MIN_SAMPLE - 1}, () => ({changePct: 30})));
  assert.equal(small.insufficient, true);
  assert.match(small.note, /样本不足/);
  const empty = computeHitRate([]);
  assert.equal(empty.n, 0);
  assert.equal(empty.upRate, null);
  assert.match(empty.note, /算不了/);
});

test('命中率：忽略没有 changePct 的记录（判不了的品不进分母）', () => {
  const h = computeHitRate([{changePct: 30}, {changePct: null}, {}, {changePct: -30}]);
  assert.equal(h.n, 2);
});

// ── 阈值扫描 ────────────────────────────────────────────────────────────────

test('阈值扫描：2 个轴组合都扫到，过门槛/有走势/涨跌计数对得上', () => {
  const pool = [
    row('A', {salesMonthly: 500}),
    row('B', {salesMonthly: 200}),
    row('C', {salesMonthly: 500, reviewCount: 900}),
    row('D', {salesMonthly: 400, star: 3.5}),
  ];
  const outcomes = new Map([
    ['A', {ok: true, changePct: 30}],
    ['B', {ok: true, changePct: -30}],
    ['C', {ok: true, changePct: 80}],
    ['D', {ok: true, changePct: -80}],
  ]);
  const table = sweepThresholds(pool, outcomes, {
    salesMin: [100, 300],
    reviewMax: [500],
    priceMin: [15],
    base: {starMin: 4, priceMax: 40, revenueMin: 3000},
  });
  assert.equal(table.length, 2);
  const low = table.find((x) => x.gates.salesMin === 100);
  const high = table.find((x) => x.gates.salesMin === 300);
  assert.equal(low.passCount, 2); // A、B
  assert.equal(low.withOutcome, 2);
  assert.equal(high.passCount, 1); // 只有 A
  assert.equal(high.up, 1);
  assert.equal(high.upRate, 100);
});

test('阈值扫描：样本不足的排后面，哪怕它的上涨率更高', () => {
  const pool = [];
  const outcomes = new Map();
  // 2 个高销品：涨 50%；32 个低销品：跌 10%
  for (let i = 0; i < 2; i += 1) {
    const asin = `HIGH${i}`;
    pool.push(row(asin, {salesMonthly: 500}));
    outcomes.set(asin, {ok: true, changePct: 50});
  }
  for (let i = 0; i < 32; i += 1) {
    const asin = `LOW${i}`;
    pool.push(row(asin, {salesMonthly: 200}));
    outcomes.set(asin, {ok: true, changePct: -10});
  }
  const table = sweepThresholds(pool, outcomes, {
    salesMin: [100, 300],
    reviewMax: [500],
    priceMin: [15],
    base: {starMin: 4, priceMax: 40, revenueMin: 3000},
  });
  assert.equal(table[0].insufficient, false, '样本足的一档应排第一');
  assert.equal(table[0].gates.salesMin, 100);
  assert.equal(table[1].insufficient, true);
  assert.equal(table[1].gates.salesMin, 300);
  assert.match(table[1].note, /样本不足/);
  // 样本足的那档：32 条里 2 涨 30 跌
  assert.equal(table[0].withOutcome, 34);
  assert.equal(table[0].upRate, 5.9);
});

test('阈值扫描：没拿到走势的品不进口径分母', () => {
  const pool = [row('A'), row('B')];
  const outcomes = new Map([
    ['A', {ok: true, changePct: 30}],
    ['B', {ok: false, note: '走势缺 2026-09'}],
  ]);
  const table = sweepThresholds(pool, outcomes, {salesMin: [100], reviewMax: [500], priceMin: [15], base: {}});
  assert.equal(table[0].passCount, 2);
  assert.equal(table[0].withOutcome, 1);
});

// ── 存活率 ──────────────────────────────────────────────────────────────────

test('存活率：去重后算比例；空上期返回 null 而不是 0', () => {
  const s = survivalRate(['A', 'B', 'B', 'C'], ['B', 'C', 'D']);
  assert.deepEqual(s, {kept: 2, total: 3, rate: 66.7});
  const empty = survivalRate([], ['A']);
  assert.deepEqual(empty, {kept: 0, total: 0, rate: null});
});

// ── 月份与排序 ──────────────────────────────────────────────────────────────

test('月份：跨年进位与倒退；非法月份返回 null', () => {
  assert.equal(addMonths('2026-11', 3), '2027-02');
  assert.equal(addMonths('2026-01', -1), '2025-12');
  assert.equal(addMonths('2026-08', 0), '2026-08');
  assert.equal(normalizeMonth('2026-13'), null);
  assert.equal(addMonths('bad', 1), null);
});

test('top N：按月销降序，缺月销的排最后，不拿 0 顶', () => {
  const rows = [row('A', {salesMonthly: 100}), row('B', {salesMonthly: null}), row('C', {salesMonthly: 900})];
  assert.deepEqual(
    rankTopBySales(rows, 3).map((x) => x.asin),
    ['C', 'A', 'B'],
  );
  assert.deepEqual(
    rankTopBySales(rows, 1).map((x) => x.asin),
    ['C'],
  );
});

// ── 平铺数组解析 + -1 跳过 ───────────────────────────────────────────────────

test('走势解析：yyyyMM 平铺数组升序排好，-1 跳过并计数', () => {
  const parsed = parseTrendSeries({
    data: {asin: 'B0TEST', type: 'SalesVolume', data: ['202501', 15422, '202412', -1, '202411', 11188]},
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.asin, 'B0TEST');
  assert.deepEqual(
    parsed.points.map((p) => [p.month, p.value]),
    [
      ['2024-11', 11188],
      ['2025-01', 15422],
    ],
  );
  assert.equal(parsed.skipped, 1);
});

test('走势解析：也认 yyyy-MM 与字符串数字；全是 -1 时 ok:false', () => {
  const parsed = parseTrendSeries({data: ['2026-01', '100', '2026-02', 200]});
  assert.deepEqual(
    parsed.points.map((p) => p.value),
    [100, 200],
  );
  const empty = parseTrendSeries({data: ['2026-01', -1, '2026-02', -1]});
  assert.equal(empty.ok, false);
  assert.equal(empty.points.length, 0);
  assert.match(empty.note, /-1/);
});

test('走势解析：形状不认识就说不认识，不猜', () => {
  const parsed = parseTrendSeries({data: {foo: 'bar'}});
  assert.equal(parsed.ok, false);
  assert.match(parsed.note, /形状不认识/);
});

// ── 快照行归一化（历史 price=0 的补法）──────────────────────────────────────

test('快照行：price=0 时用月销售额÷月销反推成交价（可追溯）', () => {
  const r = normalizeSnapshotRow({
    raw: {
      asin: 'B0X',
      price: 0,
      monthly_sales_volume: 1000,
      monthly_sales_amount: 15990,
      list_price: 19.99,
      rating_count: 50,
      ratings: 4.5,
    },
  });
  assert.equal(r.price, 15.99);
  assert.equal(r.priceSource, 'derived');
  assert.equal(r.revenue, 15990);
  assert.equal(r.reviewCount, 50);
  assert.equal(r.star, 4.5);
});

test('快照行：反推不了退划线价；三样都没有就 null，不补 0', () => {
  const byList = normalizeSnapshotRow({
    raw: {asin: 'A', price: 0, monthly_sales_volume: 1000, monthly_sales_amount: 0, list_price: 19.99},
  });
  assert.equal(byList.price, 19.99);
  assert.equal(byList.priceSource, 'list_price');
  const missing = normalizeSnapshotRow({
    raw: {asin: 'B', price: 0, monthly_sales_volume: 1000, monthly_sales_amount: 0, list_price: 0},
  });
  assert.equal(missing.price, null);
  assert.equal(missing.priceSource, 'missing');
  assert.equal(missing.revenue, null);
});

// ── 取数缓存（注入假 call，不发网络）────────────────────────────────────────

test('取数：同一 ASIN 同 type 只请求一次', async () => {
  const calls = [];
  const source = createSource({
    call: async (tool, args) => {
      calls.push({tool, args});
      return {data: {asin: args.asin, type: args.type, data: ['202608', 100, '202609', 120]}};
    },
  });
  const first = await source.fetchTrend('B0A', 'SalesVolume');
  const second = await source.fetchTrend('B0A', 'SalesVolume');
  assert.equal(first.ok, true);
  assert.equal(second.cached, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, {asin: 'B0A', amz_site: 'US', type: 'SalesVolume'});
});

test('取数：每个 ASIN 最多 2 个 type，第三个不发请求', async () => {
  let calls = 0;
  const source = createSource({
    call: async (tool, args) => {
      calls += 1;
      return {data: {asin: args.asin, type: args.type, data: ['202608', 1, '202609', 2]}};
    },
  });
  assert.equal((await source.fetchTrend('B0A', 'SalesVolume')).ok, true);
  assert.equal((await source.fetchTrend('B0A', 'Price')).ok, true);
  const third = await source.fetchTrend('B0A', 'ReviewCount');
  assert.equal(third.ok, false);
  assert.match(third.note, /上限 2/);
  assert.equal(calls, 2);
});

test('取数：单条走势失败返回 note 并缓存，不重复烧额度', async () => {
  let calls = 0;
  const source = createSource({
    call: async () => {
      calls += 1;
      throw new Error('ECONNRESET');
    },
  });
  const first = await source.fetchTrend('B0A');
  assert.equal(first.ok, false);
  assert.match(first.note, /走势没取到/);
  const second = await source.fetchTrend('B0A');
  assert.equal(second.cached, true);
  assert.equal(calls, 1);
});

test('取数：额度用尽必须抛出来，不能被"失败继续"吞掉', async () => {
  const source = createSource({
    call: async () => {
      throw new BudgetExceeded('已到上限');
    },
  });
  await assert.rejects(() => source.fetchTrend('B0A'), BudgetExceeded);
});

test('取数：历史池按页拼、ASIN 去重、page_count 到顶就停', async () => {
  const calls = [];
  const source = createSource({
    call: async (tool, args) => {
      calls.push({tool, args});
      assert.equal(tool, 'product_search_from_history');
      const pages = {
        1: [
          {
            asin: 'A',
            price: 0,
            monthly_sales_volume: 900,
            monthly_sales_amount: 9000,
            list_price: 10,
            rating_count: 10,
            ratings: 4.5,
          },
          {
            asin: 'B',
            price: 0,
            monthly_sales_volume: 800,
            monthly_sales_amount: 8000,
            list_price: 10,
            rating_count: 20,
            ratings: 4.4,
          },
        ],
        2: [
          {
            asin: 'B',
            price: 0,
            monthly_sales_volume: 800,
            monthly_sales_amount: 8000,
            list_price: 10,
            rating_count: 20,
            ratings: 4.4,
          },
          {
            asin: 'C',
            price: 0,
            monthly_sales_volume: 700,
            monthly_sales_amount: 7000,
            list_price: 10,
            rating_count: 30,
            ratings: 4.3,
          },
        ],
      };
      return {page: args.page, page_count: 2, data: pages[args.page]};
    },
  });
  const pool = await source.fetchHistoryPool({month: '2026-08', nodeId: 3744031, pages: 3});
  assert.equal(pool.ok, true);
  assert.equal(pool.rows.length, 3);
  assert.equal(pool.pagesFetched, 2, '到 page_count 就停，不多花一次');
  assert.equal(pool.sortedDesc, true);
  assert.deepEqual(
    pool.rows.map((r) => r.asin),
    ['A', 'B', 'C'],
  );
  assert.equal(calls[0].args.search_time, '2026-08');
  assert.equal(calls[0].args.node_id, '3744031');
  assert.equal(pool.rows[0].price, 10); // 9000/900
});

test('取数：没给 node 也没给词，直接拒绝（不发请求）', async () => {
  let calls = 0;
  const source = createSource({
    call: async () => {
      calls += 1;
      return {data: []};
    },
  });
  const pool = await source.fetchHistoryPool({month: '2026-08'});
  assert.equal(pool.ok, false);
  assert.equal(calls, 0);
});

test('取数：还没归档的月份回纯文本，要把接口原文带进 note', async () => {
  const source = createSource({call: async () => 'No data available.'});
  const pool = await source.fetchHistoryPool({month: '2026-11', nodeId: '3744031', pages: 1});
  assert.equal(pool.ok, false);
  assert.match(pool.note, /No data available\./);
  assert.match(pool.note, /不是"没有货"/);
});

// ── 报告渲染（回归：明细里的门槛结论不能丢）────────────────────────────────

test('报告渲染：明细带门槛原因、样本不足标记、存活率退月说明', () => {
  const report = {
    params: {month: '2026-08', months: 3, site: 'US', nodeId: '3744031', top: 20},
    date: '2026-12-01',
    command: 'node selection-engine/backtest/run-backtest.mjs --node=3744031 --month=2026-08',
    pool: {
      month: '2026-08',
      rows: 40,
      pagesFetched: 2,
      sortedDesc: true,
      priceSources: {snapshot: 0, derived: 39, list_price: 0, missing: 1},
      gatePassCount: 1,
    },
    top: {available: 20},
    sample: {extraGated: 0, total: 20},
    hit: {
      current: {
        n: 1,
        up: 1,
        down: 0,
        flat: 0,
        upRate: 100,
        downRate: 0,
        avgChangePct: 30,
        medianChangePct: 30,
        insufficient: true,
        note: '样本不足（n=1 < 20）',
      },
      all: {
        n: 20,
        up: 1,
        down: 5,
        flat: 14,
        upRate: 5,
        downRate: 25,
        avgChangePct: -9.4,
        medianChangePct: -6.1,
        insufficient: false,
        note: null,
      },
      rejected: {
        n: 19,
        up: 0,
        down: 5,
        flat: 14,
        upRate: 0,
        downRate: 26.3,
        avgChangePct: -11.3,
        medianChangePct: -6.5,
        insufficient: true,
        note: '样本不足（n=19 < 20）',
      },
      salesTop: {
        n: 1,
        up: 0,
        down: 0,
        flat: 1,
        upRate: 0,
        downRate: 0,
        avgChangePct: 2,
        medianChangePct: 2,
        insufficient: true,
        note: '样本不足（n=1 < 20）',
      },
    },
    sweeps: [
      {
        gates: {salesMin: 100, reviewMax: 500, priceMin: 15},
        passCount: 1,
        withOutcome: 1,
        up: 1,
        down: 0,
        flat: 0,
        upRate: 100,
        downRate: 0,
        avgChangePct: 30,
        medianChangePct: 30,
        insufficient: true,
        note: '样本不足（n=1 < 20）',
      },
    ],
    survival: {
      requestedMonth: '2026-11',
      month: '2026-10',
      fallback: true,
      pages: 2,
      top: {kept: 18, total: 20, rate: 90},
      marker: {kept: 2, total: 4, rate: 50},
      note: '2026-11 快照取不到，退到窗口末月 2026-10',
    },
    detail: [
      {
        asin: 'B0X',
        salesMonthly: 6370,
        price: 21.99,
        priceSource: 'derived',
        reviewCount: 222,
        star: 4.2,
        gatePass: true,
        gateFail: [],
        outcome: {ok: true, first: 100, last: 130, changePct: 30, maxDrawdownPct: 0},
      },
      {
        asin: 'B0Y',
        salesMonthly: 9000,
        price: null,
        priceSource: 'missing',
        reviewCount: 600,
        star: 4.5,
        gatePass: false,
        gateFail: ['售价没采到', '评论数超上限'],
        outcome: {ok: false, note: '走势缺 2026-09'},
      },
    ],
    notes: {fail: ['B0Y：走势缺 2026-09']},
    calls: {calls: 24, maxCalls: 60, failed: 0, remaining: 36},
    upPct: 20,
  };
  const md = renderMarkdown(report);
  assert.match(md, /现行门槛/);
  assert.match(md, /未通过门槛（对照）/);
  assert.match(md, /直接按月销挑（简单基准，同 N）/);
  assert.match(md, /含通过组，不能当对照组/);
  assert.match(md, /样本不足/);
  assert.match(md, /售价没采到/);
  assert.match(md, /退到窗口末月/);
  assert.match(md, /判不了/);
  assert.match(md, /B0X/);
});

test('取样池可以按评论段筛：筛选参数要原样发给接口，并带回结果里备查', async () => {
  const calls = [];
  const source = createSource({
    call: async (tool, args) => {
      calls.push({tool, args});
      return {
        data: [{asin: 'A', monthly_sales_volume: 500, rating_count: 120, ratings: 4.4, price: 20}],
        page_count: 1,
        page: 1,
      };
    },
  });
  const pool = await source.fetchHistoryPool({
    month: '2026-08',
    nodeId: 3744031,
    pages: 1,
    filters: {comment_count_range_max: 500},
  });
  assert.equal(pool.ok, true);
  assert.equal(calls[0].args.comment_count_range_max, 500, '筛选条件必须发给接口，否则等于没筛');
  assert.equal(calls[0].args.node_id, '3744031');
  assert.deepEqual(pool.filters, {comment_count_range_max: 500}, '筛了什么要带回来，报告才写得清');
});

test('不给筛选时，参数里不许凭空多出评论区间', async () => {
  const calls = [];
  const source = createSource({
    call: async (tool, args) => {
      calls.push({tool, args});
      return {
        data: [{asin: 'A', monthly_sales_volume: 100, rating_count: 3000, ratings: 4.5, price: 20}],
        page_count: 1,
        page: 1,
      };
    },
  });
  await source.fetchHistoryPool({month: '2026-08', nodeId: 1, pages: 1});
  assert.equal('comment_count_range_max' in calls[0].args, false, '不筛就不许偷偷筛');
});
