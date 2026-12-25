// notify.test.mjs — 失败告警：四种 webhook 负载、本地台账、未配置/发送失败时不抛错、台账不留地址。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {notifyAlert} from '../audit/notify.mjs';

test('四种 webhook 格式都能发，并记本地台账；台账不记录 webhook 地址', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-notify-'));
  const ledgerFile = join(dir, 'alerts.jsonl');
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({url: String(url), body: JSON.parse(String(init?.body))});
    return new Response('{"ok":true}', {status: 200, headers: {'content-type': 'application/json'}});
  };
  try {
    for (const format of ['generic', 'slack', 'feishu', 'dingtalk']) {
      const r = await notifyAlert({
        text: `失败 ${format}`,
        kind: 'heartbeat',
        day: '2026-12-15',
        webhook: 'https://alerts.example.invalid/hook?token=secret',
        format,
        fetchImpl,
        ledgerFile,
      });
      assert.equal(r.delivered, true, format);
      assert.equal(r.recorded, true, format);
    }
    assert.equal(calls.length, 4);
    assert.equal(calls[0].body.text, '失败 generic');
    assert.equal(calls[1].body.text, '失败 slack');
    assert.deepEqual(calls[2].body, {msg_type: 'text', content: {text: '失败 feishu'}});
    assert.deepEqual(calls[3].body, {msgtype: 'text', text: {content: '失败 dingtalk'}});
    const ledger = readFileSync(ledgerFile, 'utf8');
    assert.equal(ledger.trim().split('\n').length, 4);
    assert.match(ledger, /"delivered":true/);
    assert.ok(!ledger.includes('alerts.example.invalid'), 'webhook 地址不能写进台账');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('没配 webhook、格式不认识或网络失败：不抛错，如实记未送达', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-notify-fail-'));
  const ledgerFile = join(dir, 'alerts.jsonl');
  try {
    const noHook = await notifyAlert({text: 'x', webhook: '', ledgerFile});
    assert.equal(noHook.delivered, false);
    assert.equal(noHook.recorded, true);
    assert.match(noHook.reason, /未配置/);

    const badFormat = await notifyAlert({
      text: 'x',
      webhook: 'https://alerts.example.invalid/hook',
      format: 'no-such-format',
      fetchImpl: async () => {
        throw new Error('不该发请求');
      },
      ledgerFile,
    });
    assert.equal(badFormat.delivered, false);
    assert.match(badFormat.reason, /不认识的告警格式/);

    const networkError = await notifyAlert({
      text: 'x',
      webhook: 'https://alerts.example.invalid/hook?token=secret',
      fetchImpl: async () => {
        throw new Error('network down');
      },
      ledgerFile,
    });
    assert.equal(networkError.delivered, false);
    assert.equal(networkError.reason, '网络错误');
    const ledger = readFileSync(ledgerFile, 'utf8');
    assert.ok(!ledger.includes('alerts.example.invalid'), '网络错误的台账也不能带出地址');
    const last = JSON.parse(ledger.trim().split('\n').at(-1));
    assert.equal(last.delivered, false);
    assert.equal(last.webhookConfigured, true);
    assert.match(last.manualAction ?? '', /人工巡检/);
    assert.equal(noHook.ledgerFile, ledgerFile);
    assert.match(noHook.manualAction ?? '', /人工巡检/);
    assert.match(noHook.manualAction ?? '', /SORFTIME_ALERT_WEBHOOK/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('SORFTIME_ALERT_WEBHOOK 环境变量配置时仍按既有逻辑推送到本地 mock', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-notify-env-'));
  const ledgerFile = join(dir, 'alerts.jsonl');
  const prev = process.env.SORFTIME_ALERT_WEBHOOK;
  process.env.SORFTIME_ALERT_WEBHOOK = 'https://alerts.example.invalid/env-hook?token=secret';
  try {
    const calls = [];
    const r = await notifyAlert({
      text: '环境变量告警',
      kind: 'heartbeat',
      day: '2026-12-18',
      format: 'generic',
      fetchImpl: async (url, init) => {
        calls.push({url: String(url), body: JSON.parse(String(init?.body))});
        return new Response('{"ok":true}', {status: 200, headers: {'content-type': 'application/json'}});
      },
      ledgerFile,
    });
    assert.equal(r.delivered, true);
    assert.equal(r.recorded, true);
    assert.equal(r.manualAction, null);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, process.env.SORFTIME_ALERT_WEBHOOK);
    assert.equal(calls[0].body.text, '环境变量告警');
    const ledger = readFileSync(ledgerFile, 'utf8');
    assert.match(ledger, /"delivered":true/);
    assert.ok(!ledger.includes('alerts.example.invalid'), '台账不能记录 webhook 地址');
  } finally {
    if (prev === undefined) delete process.env.SORFTIME_ALERT_WEBHOOK;
    else process.env.SORFTIME_ALERT_WEBHOOK = prev;
    rmSync(dir, {recursive: true, force: true});
  }
});
