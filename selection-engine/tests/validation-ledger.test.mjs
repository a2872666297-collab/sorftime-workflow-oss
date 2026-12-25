// tests/validation-ledger.test.mjs — 验证账本 v0：哈希链、贡献利润、快照不可覆盖（离线）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appendEvent,
  canonicalJson,
  contributionProfit,
  eventHash,
  foldCandidates,
  readLedger,
  sha256Hex,
  verifyLedger,
  writeSnapshot,
  writeRuleVersionManifest,
} from '../validation/ledger.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ledger-'));

test('canonicalJson 与键顺序无关；哈希稳定', () => {
  assert.equal(canonicalJson({b: 1, a: {d: 2, c: [3, 4]}}), canonicalJson({a: {c: [3, 4], d: 2}, b: 1}));
  assert.equal(sha256Hex('x'), sha256Hex('x'));
});

test('贡献利润：8 个字段齐全才算；缺字段返回 UNKNOWN，不补 0', () => {
  const ok = contributionProfit({
    netRevenue: 100,
    landedCogs: 30,
    referralFees: 15,
    fulfillmentFees: 10,
    adSpend: 8,
    returnLoss: 2,
    storageFees: 1,
    otherVariableCosts: 1,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.valueUsd, 33);
  const miss = contributionProfit({netRevenue: 100, landedCogs: 30});
  assert.equal(miss.ok, false);
  assert.equal(miss.valueUsd, null);
  assert.ok(miss.missing.includes('adSpend'));
  assert.equal(miss.missing.length, 6);
});

test('append-only 哈希链：追加可校验；改一条旧事件会被 verify 抓到', () => {
  const dir = tmp();
  const file = path.join(dir, 'ledger.jsonl');
  const a = appendEvent(file, {type: 'candidate_first_seen', asin: 'B0TEST', data: {x: 1}});
  const b = appendEvent(file, {type: 'decision_snapshot', asin: 'B0TEST', snapshot_id: 'abc', data: {y: 2}});
  assert.equal(b.prev_hash, a.hash);
  assert.equal(a.prev_hash, '0'.repeat(64));
  const ev = readLedger(file);
  assert.equal(ev.length, 2);
  assert.equal(verifyLedger(ev).ok, true);
  // 改旧内容 → 该条 hash 校验失败
  const tampered = JSON.parse(JSON.stringify(ev));
  tampered[0].data.x = 999;
  assert.equal(verifyLedger(tampered).ok, false);
  // 新增一条会接在最后
  const c = appendEvent(file, {type: 'outcome', asin: 'B0TEST', data: {horizon: 90}});
  assert.equal(c.prev_hash, b.hash);
  assert.equal(verifyLedger(readLedger(file)).ok, true);
});

test('eventHash 与 hash 字段无关（能重算）', () => {
  const e = {type: 'x', asin: 'A', data: {a: 1}, prev_hash: '0'.repeat(64)};
  e.hash = eventHash(e);
  assert.equal(eventHash(e), e.hash);
  assert.equal('hash' in {...e, hash: undefined}, true);
});

test('内容寻址快照：同内容不重复写，不同内容不同 id', () => {
  const dir = tmp();
  const a = writeSnapshot(dir, {asin: 'B0TEST', value: 1});
  const b = writeSnapshot(dir, {value: 1, asin: 'B0TEST'}); // 键顺序不同 → 同内容
  const c = writeSnapshot(dir, {asin: 'B0TEST', value: 2});
  assert.equal(a.snapshot_id, b.snapshot_id);
  assert.notEqual(a.snapshot_id, c.snapshot_id);
  assert.equal(fs.readdirSync(dir).length, 2);
});

test('foldCandidates：按事件折叠出首见、快照、复核、90/180 结果', () => {
  const dir = tmp();
  const file = path.join(dir, 'ledger.jsonl');
  appendEvent(file, {type: 'candidate_first_seen', asin: 'B0TEST', ts: '2026-12-16T00:00:00Z', data: {}});
  appendEvent(file, {type: 'decision_snapshot', asin: 'B0TEST', snapshot_id: 'abc', data: {}});
  appendEvent(file, {type: 'human_review', asin: 'B0TEST', data: {verdict: 'needs_more'}});
  appendEvent(file, {
    type: 'outcome',
    asin: 'B0TEST',
    data: {horizon: 90, contributionProfit: {ok: true, valueUsd: 12}},
  });
  const c = foldCandidates(readLedger(file))[0];
  assert.equal(c.firstSeen, '2026-12-16T00:00:00Z');
  assert.equal(c.snapshotId, 'abc');
  assert.equal(c.reviews.length, 1);
  assert.equal(c.outcomes[90].contributionProfit.valueUsd, 12);
  assert.equal(c.outcomes[180], undefined);
});

test('规则版本 manifest：同名版本不覆盖（保留第一次写入）', () => {
  const dir = tmp();
  const f = writeRuleVersionManifest(dir, {rule_version: 'abc123', workflow_version: 'w1', rule_files: ['a']});
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8') + 'tamper', 'utf8');
  writeRuleVersionManifest(dir, {rule_version: 'abc123', workflow_version: 'w2', rule_files: ['b']});
  assert.match(fs.readFileSync(f, 'utf8'), /w1/);
  assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /w2/);
});
