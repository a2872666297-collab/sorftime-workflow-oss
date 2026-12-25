// blueocean-budget-guards.test.mjs — 入口扫描 40% 线 / 入口候选预算线按实际余额差（离线桩，不发请求）
import test from 'node:test';
import assert from 'node:assert/strict';
import {runEntryScreen} from '../programs/blueocean/run-entry-screen.mjs';
import {evaluateEntryCandidate} from '../programs/blueocean/run-entry-candidate.mjs';
import {createCreditKeeper} from '../programs/blueocean/credit-keeper.mjs';

test('入口扫描 40% 预算线按入口阶段实际增量，累计发现阶段花费不把它提前截停', async () => {
  let refreshCount = 0;
  let actual = 0;
  let passedMarketTouched = false;
  const ctx = {
    LEGACY_SINGLE_SHOT: false,
    WANT: 3,
    CANDIDATE_POOL: 90,
    CREDIT_BUDGET: 8000,
    SCAN_CREDIT_SHARE: 0.4,
    EXPLORE_RATIO: 0,
    EXPLORE_MAX: 0,
    log: () => {},
    num: Number,
    stats: () => ({creditUsed: 4263, remaining: 1000}),
    refreshBalance: async () => {
      refreshCount += 1;
      actual = 2752; // 入口起点=发现阶段已花 2752
    },
    refreshBalanceIfSpent: async () => {
      refreshCount += 1;
      actual = 6000; // 进扫描后余额差又花 3248（≥40% 线 3200）
    },
    actualCredits: () => actual,
    actualCreditsFresh: () => true,
    beginSpan: () => null,
    endSpan: () => {},
    hasEntryGate: () => true,
    passed: [
      {
        name: 'X',
        nodeId: '1',
        get rows() {
          passedMarketTouched = true;
          return [];
        },
      },
    ],
  };
  const out = await runEntryScreen(ctx);
  assert.equal(refreshCount, 2, '入口开始一次 + 类目循环一次');
  assert.match(out.scanStopped ?? '', /扫描阶段自身已用 3248 积分/);
  assert.equal(passedMarketTouched, false, '扫描预算线先于读 rows 截停');
  assert.equal(out.picks.length, 0);
});

test('入口扫描预算线在余额刷新失败时退回本阶段内部估算增量，不混入发现阶段高估', async () => {
  let creditUsed = 4263;
  let passedMarketTouched = false;
  const ctx = {
    LEGACY_SINGLE_SHOT: false,
    WANT: 3,
    CANDIDATE_POOL: 90,
    CREDIT_BUDGET: 8000,
    SCAN_CREDIT_SHARE: 0.4,
    EXPLORE_RATIO: 0,
    EXPLORE_MAX: 0,
    log: () => {},
    num: Number,
    stats: () => ({creditUsed, remaining: 1000}),
    refreshBalance: async () => {},
    refreshBalanceIfSpent: async () => {
      creditUsed = 8000;
    },
    actualCredits: () => 99999,
    actualCreditsFresh: () => false,
    beginSpan: () => null,
    endSpan: () => {},
    hasEntryGate: () => true,
    passed: [
      {
        name: 'X',
        nodeId: '1',
        get rows() {
          passedMarketTouched = true;
          return [];
        },
      },
    ],
  };
  const out = await runEntryScreen(ctx);
  assert.match(out.scanStopped ?? '', /扫描阶段自身已用 3737 积分/);
  assert.equal(passedMarketTouched, false);
});

test('入口候选预算线按实际余额差：actualCredits 超预算就停，文案用实际已用', async () => {
  const es = {budgetStop: null};
  const ctx = {
    CREDIT_BUDGET: 8000,
    refreshBalanceIfSpent: async () => true,
    actualCredits: () => 8001,
    num: Number,
    stats: () => ({creditUsed: 1234}),
  };
  const r = await evaluateEntryCandidate(ctx, es, {}, {}, {kept: 0, dropped: {}}, {perMarketCap: 1});
  assert.equal(r, 'stop');
  assert.match(es.budgetStop, /实际已用约 8001 ≥ 预算 8000/);
});

test('credit-keeper：有新消费才刷新；刷新失败退回内部估算且不重复重试；恢复后回到实际余额差', async () => {
  let creditUsed = 0;
  let balance = 1000;
  let calls = 0;
  let fail = false;
  const keeper = createCreditKeeper({
    guardedCall: async () => {
      calls += 1;
      if (fail) throw new Error('net');
      return {data: {credit_left: balance}};
    },
    stats: () => ({creditUsed}),
  });
  assert.equal(await keeper.refreshBalance(), true);
  assert.equal(keeper.actualCredits(), 0);
  assert.equal(keeper.actualCreditsFresh(), true);
  await keeper.refreshBalanceIfSpent();
  assert.equal(calls, 1, '没有新消费不重复查余额');
  creditUsed = 300;
  balance = 700;
  assert.equal(await keeper.refreshBalanceIfSpent(), true);
  assert.equal(calls, 2);
  assert.equal(keeper.actualCredits(), 300);
  fail = true;
  creditUsed = 400;
  assert.equal(await keeper.refreshBalanceIfSpent(), false);
  assert.equal(calls, 3);
  assert.equal(keeper.actualCredits(), 400, '刷新失败退回内部估算');
  assert.equal(keeper.actualCreditsFresh(), false);
  await keeper.refreshBalanceIfSpent();
  assert.equal(calls, 3, '失败后没有新消费也不反复重试');
  creditUsed = 500;
  balance = 500;
  fail = false;
  assert.equal(await keeper.refreshBalanceIfSpent(), true);
  assert.equal(calls, 4);
  assert.equal(keeper.actualCredits(), 500);
  assert.equal(keeper.actualCreditsFresh(), true);
});

test('credit-keeper：首次查余额失败、后来成功时基线补上当时估算，不把之前花费抹 0', async () => {
  let creditUsed = 120;
  let calls = 0;
  let fail = true;
  let balance = 880;
  const keeper = createCreditKeeper({
    guardedCall: async () => {
      calls += 1;
      if (fail) throw new Error('x');
      return {data: {credit_left: balance}};
    },
    stats: () => ({creditUsed}),
  });
  assert.equal(await keeper.refreshBalance(), false);
  assert.equal(keeper.actualCredits(), 120);
  await keeper.refreshBalanceIfSpent();
  assert.equal(calls, 1, '失败后没有新消费不重试');
  fail = false;
  assert.equal(await keeper.refreshBalance(), true);
  assert.equal(keeper.actualCredits(), 120, '基线 = 余额 + 当时估算，后续余额差接着算');
  creditUsed = 200;
  balance = 800;
  await keeper.refreshBalanceIfSpent();
  assert.equal(keeper.actualCredits(), 200);
});

test('入口扫描预算线：起点余额刷新失败、循环中恢复时必须用本阶段估算增量，不能把估算起点和实际余额混减', async () => {
  let fresh = false;
  let creditUsed = 4263;
  let actual = 4263;
  let passedMarketTouched = false;
  const ctx = {
    LEGACY_SINGLE_SHOT: false,
    WANT: 3,
    CANDIDATE_POOL: 90,
    CREDIT_BUDGET: 8000,
    SCAN_CREDIT_SHARE: 0.4,
    EXPLORE_RATIO: 0,
    EXPLORE_MAX: 0,
    log: () => {},
    num: Number,
    stats: () => ({creditUsed, remaining: 1000}),
    refreshBalance: async () => {
      fresh = false;
    },
    refreshBalanceIfSpent: async () => {
      // 循环里恢复成功：实际余额 4500（与估算起点 4263 混减只有 237），但本阶段内部估算已增量 3200
      fresh = true;
      creditUsed = 7463;
      actual = 4500;
    },
    actualCredits: () => actual,
    actualCreditsFresh: () => fresh,
    beginSpan: () => null,
    endSpan: () => {},
    hasEntryGate: () => true,
    passed: [
      {
        name: 'X',
        nodeId: '1',
        get rows() {
          passedMarketTouched = true;
          return [];
        },
      },
    ],
  };
  const out = await runEntryScreen(ctx);
  assert.match(out.scanStopped ?? '', /扫描阶段自身已用 3200 积分/);
  assert.equal(passedMarketTouched, false);
});
