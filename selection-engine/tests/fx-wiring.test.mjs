// fx-wiring.test.mjs — 实时汇率接进各条算账链路（2026-12-11）
//
// 盯的是"接线 + 没网就停"：
//   ① 有实时快照时，算账各处真的用了实时值，且口径写明"实时 + 日期"；
//   ② **没有实时快照时一律算不出**（value:null / ok:false），不再拿 7.2 顶——
//      2026-12-11 用户定调"必须联网，没网就要求给网络，否则写算不出"；
//   ③ 快照里没有的币种也不许编，直接 ok:false；
//   ④ 离线 / 关掉时 ensureFx 不发请求；注入 fetchImpl 才模拟网络，且进程内只取一次。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {
  clearFxSnapshot,
  cnyPerCurrency,
  ensureFx,
  currentFx,
  liveUsdPer,
  setFxSnapshot,
} from '../economics/fx-live.mjs';
import {CONFIG, cnyPerUsdNow, usdOf} from '../economics/config.mjs';
import {freightPerUnit} from '../economics/freight-rates.mjs';
import {temuSupplyAccount} from '../economics/temu-supply-account.mjs';
import {estimateLandedCost} from '../platforms/ali1688/cost.mjs';
import {parseCapitalUsd} from '../programs/budget-parse.mjs';
import {startupCostFor, PREMIUM_TIERS} from '../knowledge/premium-startup-costs.mjs';

const LIVE = Object.freeze({
  ok: true,
  base: 'USD',
  date: '2026-12-11',
  source: '测试快照',
  rates: {USD: 1, CNY: 7.05, GBP: 0.79, EUR: 0.92, SGD: 1.34, JPY: 155},
});

const withLive = (t) => {
  setFxSnapshot(LIVE);
  t.after(() => clearFxSnapshot());
};

const withoutFx = (t) => {
  clearFxSnapshot();
  t.after(() => clearFxSnapshot());
};

test('有实时快照：汇率口径走实时，并带日期与来源', (t) => {
  withLive(t);
  const now = cnyPerUsdNow();
  assert.equal(now.value, 7.05);
  assert.equal(now.live, true);
  assert.match(now.basis, /实时汇率/);
  assert.match(now.basis, /2026-12-11/);
});

test('有实时快照：站点币种折美元用快照里的汇率，不拿旧静态表', (t) => {
  withLive(t);
  const sgd = usdOf(100, 'SGD');
  assert.equal(sgd.ok, true);
  assert.equal(sgd.live, true);
  assert.ok(Math.abs(sgd.rate - 1 / 1.34) < 1e-12);
  assert.ok(Math.abs(sgd.usd - 74.63) <= 0.01);
  assert.match(sgd.basis, /实时汇率/);
  // USD 是基准币，不折汇，也不需要网络
  assert.equal(usdOf(100, 'USD').live, false);
  assert.equal(usdOf(100, 'USD').ok, true);
});

test('有实时快照：头程、到岸成本、Temu 账、预算、启动成本全按实时汇率折', (t) => {
  withLive(t);

  const f = freightPerUnit({chargeableWeightKg: 1});
  assert.equal(f.ok, true);
  assert.equal(f.fx.cnyPerUsd, 7.05);
  assert.equal(f.fx.source, 'live');
  assert.equal(f.perUnitUsd.mid, Math.round((f.perUnitCny.mid / 7.05) * 10000) / 10000);

  const land = estimateLandedCost({unitPriceCny: 10, moq: 1, weightKg: 1, quantity: 100});
  assert.equal(land.exchangeRate.usdCny, 7.05);
  assert.equal(land.exchangeRate.source, 'live');
  // 显式给了汇率才能压过实时（老调用方/测试的用法）
  const forced = estimateLandedCost({unitPriceCny: 10, moq: 1, weightKg: 1, quantity: 100, exchangeRate: 7.2});
  assert.equal(forced.exchangeRate.usdCny, 7.2);

  const acc = temuSupplyAccount({
    supplyPriceCny: 25,
    retailPriceUsd: 3.02,
    shippingFeeUsd: 1,
    commissionPct: 8,
    purchasePriceCny: 10,
    weightKg: 0.5,
    domesticFreightPerKgCny: 2,
  });
  assert.equal(acc.cnyPerUsd, 7.05);
  assert.match(
    acc.notes.find((n) => n.includes('汇率')),
    /实时/,
  );

  assert.equal(parseCapitalUsd('预算五千块').usd, Math.round(5000 / 7.05));
  const startup = startupCostFor('heavy', {unitCostUsd: 12, needsCert: false});
  assert.equal(startup.moldUsd[0], Math.round((PREMIUM_TIERS.heavy.moldCny[0] / 7.05) * 100) / 100);
});

test('没有实时快照：一律算不出，不再拿 7.2 顶', (t) => {
  withoutFx(t);

  const now = cnyPerUsdNow();
  assert.equal(now.value, null);
  assert.equal(now.live, false);
  assert.match(now.basis, /算不出/);

  // 站点币种折算：没有实时汇率就不折，不拿旧静态表顶
  const sgd = usdOf(100, 'SGD');
  assert.equal(sgd.ok, false);
  assert.match(sgd.basis, /没有 SGD 的实时汇率/);

  const f = freightPerUnit({chargeableWeightKg: 1});
  assert.equal(f.ok, false);
  assert.deepEqual(f.missing, ['cnyPerUsd']);
  assert.match(f.note, /算不出|折不出/);

  const land = estimateLandedCost({unitPriceCny: 10, moq: 1, weightKg: 1, quantity: 100});
  assert.equal(land.ok, false);
  assert.deepEqual(land.missing, ['exchangeRate']);

  const acc = temuSupplyAccount({
    supplyPriceCny: 25,
    retailPriceUsd: 3.02,
    shippingFeeUsd: 1,
    commissionPct: 8,
    purchasePriceCny: 10,
    weightKg: 0.5,
    domesticFreightPerKgCny: 2,
  });
  assert.equal(acc.ok, false);
  assert.ok(acc.missing.includes('实时汇率'));
  assert.ok(
    acc.notes.some((n) => /算不出/.test(n)),
    '没汇率时要说算不出',
  );

  const cap = parseCapitalUsd('预算五千块');
  assert.equal(cap.usd, null);
  assert.match(cap.currencyNote, /折不出美元/);

  const startup = startupCostFor('heavy', {unitCostUsd: 12});
  assert.equal(startup.moldUsd[0], null);
  assert.equal(startup.totalUsd[0], null);
  assert.ok(startup.notes.some((n) => /算不出/.test(n)));
});

test('快照里没有这个币种：算不出，不回落任何旧表', (t) => {
  setFxSnapshot({ok: true, base: 'USD', date: '2026-12-11', source: '测试快照', rates: {USD: 1, CNY: 7.05}});
  t.after(() => clearFxSnapshot());
  const thb = usdOf(100, 'THB');
  assert.equal(thb.ok, false);
  assert.match(thb.basis, /没有 THB 的实时汇率/);
  assert.equal(liveUsdPer(currentFx(), 'XYZ'), null);
  // 配置文件里那张旧表还在（当历史资料），但不再参与折算
  assert.ok(CONFIG.fx.usdPer.THB > 0);
});

test('SORFTIME_FX=off：ensureFx 不发请求、返回 null（离线不联网）', async (t) => {
  clearFxSnapshot();
  t.after(() => clearFxSnapshot());
  const prev = process.env.SORFTIME_FX;
  process.env.SORFTIME_FX = 'off';
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error('关掉汇率时不该联网');
  };
  try {
    const r = await ensureFx();
    assert.equal(r, null);
    assert.equal(calls, 0);
    assert.equal(currentFx(), null);
  } finally {
    globalThis.fetch = realFetch;
    if (prev === undefined) delete process.env.SORFTIME_FX;
    else process.env.SORFTIME_FX = prev;
  }
});

test('注入 fetchImpl：取一次写进快照，第二次复用不再请求', async () => {
  clearFxSnapshot();
  const dir = mkdtempSync(join(tmpdir(), 'fx-wire-'));
  try {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return {
        ok: true,
        json: async () => ({
          result: 'success',
          time_last_update_utc: 'Thu, 11 Dec 2026 02:00:00 +0000',
          rates: {USD: 1, CNY: 7.11, GBP: 0.79, EUR: 0.92, SGD: 1.34},
        }),
      };
    };
    const first = await ensureFx({cacheFile: join(dir, 'fx.json'), fetchImpl});
    assert.equal(first.ok, true);
    assert.equal(first.rates.CNY, 7.11);
    assert.equal(first.date, '2026-12-11'); // 日期统一成 YYYY-MM-DD
    assert.equal(cnyPerCurrency(currentFx(), 'USD'), 7.11);
    const second = await ensureFx({cacheFile: join(dir, 'fx.json'), fetchImpl});
    assert.equal(second.rates.CNY, 7.11);
    assert.equal(calls, 1, '进程内只取一次');
  } finally {
    clearFxSnapshot();
    rmSync(dir, {recursive: true, force: true});
  }
});
