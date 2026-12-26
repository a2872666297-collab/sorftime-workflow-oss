// blueocean-preflight-budget.test.mjs — 开跑前余额预检封顶预算（离线，纯函数）
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {capBudgetByBalance, BALANCE_RESERVE_CREDITS} from '../programs/blueocean/preflight-budget.mjs';

test('接线（复评 M2/B1）：主入口只传请求预算、不在闸前查余额；预检在 run-setup 里 startRun 与无进展闸之后', () => {
  const mainSrc = readFileSync(fileURLToPath(new URL('../programs/blueocean.mjs', import.meta.url)), 'utf8');
  const setupSrc = readFileSync(fileURLToPath(new URL('../programs/blueocean/run-setup.mjs', import.meta.url)), 'utf8');
  assert.match(mainSrc, /requestedCreditBudget/);
  assert.equal(mainSrc.includes('fetchCreditLeft'), false, '主入口不得在无进展闸/startRun 之前查余额');
  assert.match(setupSrc, /await fetchCreditLeft\(\)/);
  assert.match(setupSrc, /capBudgetByBalance\(/);
  assert.ok(setupSrc.indexOf('process.exit(1)') < setupSrc.indexOf('startRun('), '无进展闸在 startRun 之前');
  assert.ok(setupSrc.indexOf('startRun(') < setupSrc.indexOf('await fetchCreditLeft()'), '余额预检在 startRun 之后');
  assert.ok(
    setupSrc.indexOf('await fetchCreditLeft()') < setupSrc.indexOf('setRunCreditBudget(effectiveBudget)'),
    '封顶后先锁预算再抽词',
  );
  assert.match(setupSrc, /setRunCreditBudget\(effectiveBudget\)/);
  assert.match(setupSrc, /SEEDS: seedsIntent/);
  assert.match(setupSrc, /SEEDS: seedsCount/);
  assert.match(setupSrc, /creditBudgetCappedByBalance: cappedByBalance/);
});

test('余额少于默认预算：预算封顶到 余额−500，并锁定不再自动抬预算', () => {
  const r = capBudgetByBalance({requested: 15000, explicit: false, balance: 9031});
  assert.equal(r.budget, 9031 - BALANCE_RESERVE_CREDITS);
  assert.equal(r.cappedByBalance, true);
  assert.equal(r.locked, true);
  assert.equal(r.insufficient, false);
  assert.equal(r.balance, 9031);
});

test('余额充足：预算不变、非封顶', () => {
  const r = capBudgetByBalance({requested: 15000, explicit: false, balance: 100000});
  assert.equal(r.budget, 15000);
  assert.equal(r.cappedByBalance, false);
  assert.equal(r.locked, false);
});

test('显式预算低于余额上限：保持用户口径（user_explicit），不被标记为余额封顶', () => {
  const r = capBudgetByBalance({requested: 7000, explicit: true, balance: 9031});
  assert.equal(r.budget, 7000);
  assert.equal(r.cappedByBalance, false);
  assert.equal(r.locked, true);
});

test('显式预算高于余额：按余额−500 封顶（仍锁定）', () => {
  const r = capBudgetByBalance({requested: 15000, explicit: true, balance: 9031});
  assert.equal(r.budget, 8531);
  assert.equal(r.cappedByBalance, true);
  assert.equal(r.locked, true);
});

test('余额不高于保留线（含恰好 500）：insufficient=true，调用方应拒绝开跑', () => {
  const r = capBudgetByBalance({requested: 15000, explicit: false, balance: 300});
  assert.equal(r.budget, 0);
  assert.equal(r.cappedByBalance, true);
  assert.equal(r.insufficient, true);
  const edge = capBudgetByBalance({requested: 15000, explicit: false, balance: 500});
  assert.equal(edge.budget, 0);
  assert.equal(edge.insufficient, true, '余额恰等于保留线 500 → 可跑预算 0 → 不跑');
});

test('--credit-budget=0（不设限）与余额取不到：原样返回，不封顶', () => {
  const unlimited = capBudgetByBalance({requested: 0, explicit: true, balance: 100});
  assert.equal(unlimited.budget, 0);
  assert.equal(unlimited.cappedByBalance, false);
  const unknown = capBudgetByBalance({requested: 15000, explicit: false, balance: null});
  assert.equal(unknown.budget, 15000);
  assert.equal(unknown.cappedByBalance, false);
  assert.equal(unknown.balance, null);
});
