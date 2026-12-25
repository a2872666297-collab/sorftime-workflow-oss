import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadLiveFx, cnyPerCurrency, fxLine} from '../economics/fx-live.mjs';

const response = {
  ok: true,
  json: async () => ({
    result: 'success',
    time_last_update_utc: 'Fri, 11 Dec 2026 00:00:00 +0000',
    rates: {USD: 1, CNY: 7.1, GBP: 0.79, EUR: 0.92},
  }),
};

test('实时汇率：取到 USD/CNY/GBP/EUR，并折出本币→人民币', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fx-'));
  try {
    const fx = await loadLiveFx({cacheFile: join(dir, 'fx.json'), fetchImpl: async () => response, now: 1000});
    assert.equal(fx.ok, true);
    assert.equal(fx.rates.CNY, 7.1);
    assert.equal(cnyPerCurrency(fx, 'USD'), 7.1);
    assert.ok(Math.abs(cnyPerCurrency(fx, 'GBP') - 7.1 / 0.79) < 1e-9);
    assert.ok(Math.abs(cnyPerCurrency(fx, 'EUR') - 7.1 / 0.92) < 1e-9);
    assert.match(fxLine(fx, 'GBP'), /1 GBP = 8\.9873 CNY/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('实时汇率：6 小时内走缓存，不再打网络', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fx-'));
  try {
    const cacheFile = join(dir, 'fx.json');
    await loadLiveFx({cacheFile, fetchImpl: async () => response, now: 1000});
    let calls = 0;
    const fx = await loadLiveFx({
      cacheFile,
      fetchImpl: async () => {
        calls += 1;
        throw new Error('should not call');
      },
      now: 2000,
    });
    assert.equal(fx.ok, true);
    assert.equal(fx.cached, true);
    assert.equal(calls, 0);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('实时汇率：取不到且没缓存 → ok:false，不编数', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fx-'));
  try {
    const fx = await loadLiveFx({
      cacheFile: join(dir, 'none.json'),
      fetchImpl: async () => {
        throw new Error('offline');
      },
      now: 1000,
    });
    assert.equal(fx.ok, false);
    assert.equal(cnyPerCurrency(fx, 'USD'), null);
    assert.match(fxLine(fx), /没取到/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
