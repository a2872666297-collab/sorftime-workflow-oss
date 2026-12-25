// tests/progress-ledger.test.mjs — 无进展重复试验闸（离线，0 积分）
import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFileSync, existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tempDir} from './_tmpdir.mjs';
import {
  appendAttemptLedger,
  attemptSignature,
  blockingNoProgressAttempt,
  canonicalJson,
  isValidAttemptRecord,
  latestAttemptFor,
  readAttemptLedger,
  readAttemptSeeds,
} from '../runtime/progress-ledger.mjs';

const BASE_PLAN = {
  version: 1,
  directions: ['a', 'b'],
  gates: {salesMin: 100, top3Max: 50, nested: {x: 1, y: 2}},
  profile: {goals: {minMarginPct: 20}, risk: 'conservative'},
  policy: {want: 5},
  inputs: {marginPct: null},
};
const SIG = attemptSignature(BASE_PLAN);
const OTHER = attemptSignature({...BASE_PLAN, directions: ['other']});
const failed = (extra = {}) => ({
  schema: 2,
  state: 'completed',
  keys: [SIG],
  qualified: 0,
  progressed: false,
  at: '2026-12-17T01:00:00Z',
  runId: 'r1',
  ...extra,
});
const ok = (extra = {}) => ({...failed(), state: 'completed', qualified: 2, progressed: true, runId: 'r2', ...extra});

test('方案指纹：键顺序无关；方向词、阈值、画像任一变化就换指纹', () => {
  const sameDifferentOrder = {
    policy: {want: 5},
    inputs: {marginPct: null},
    profile: {risk: 'conservative', goals: {minMarginPct: 20}},
    gates: {nested: {y: 2, x: 1}, top3Max: 50, salesMin: 100},
    directions: ['a', 'b'],
    version: 1,
  };
  assert.equal(attemptSignature(BASE_PLAN), attemptSignature(sameDifferentOrder));
  assert.equal(canonicalJson({b: 1, a: {d: 2, c: 3}}), '{"a":{"c":3,"d":2},"b":1}');
  assert.notEqual(
    attemptSignature(BASE_PLAN),
    attemptSignature({...BASE_PLAN, gates: {...BASE_PLAN.gates, salesMin: 90}}),
  );
  assert.notEqual(attemptSignature(BASE_PLAN), attemptSignature({...BASE_PLAN, directions: ['b', 'a']}));
  assert.notEqual(
    attemptSignature(BASE_PLAN),
    attemptSignature({...BASE_PLAN, profile: {goals: {minMarginPct: 25}, risk: 'conservative'}}),
  );
});

test('同方案上轮 0 合格才拦；成功过不拦；成功后又失败以最后一条为准', () => {
  assert.equal(
    latestAttemptFor([failed(), {schema: 2, state: 'completed', keys: [OTHER], qualified: 1, progressed: true}], SIG)
      .runId,
    'r1',
  );
  assert.equal(latestAttemptFor([ok()], [SIG]).runId, 'r2');
  assert.equal(blockingNoProgressAttempt([failed()], SIG).runId, 'r1');
  assert.equal(blockingNoProgressAttempt([failed()], [SIG]).runId, 'r1');
  assert.equal(blockingNoProgressAttempt([failed(), ok()], SIG), null, '后来做成了就不能再用旧失败拦人');
  assert.equal(blockingNoProgressAttempt([ok(), failed({runId: 'r3'})], SIG).runId, 'r3');
  assert.equal(blockingNoProgressAttempt([ok()], SIG), null);
  assert.equal(blockingNoProgressAttempt([failed()], OTHER), null);
});

test('同方案 started 中断也会拦；结构不完整/类型错的记录不能覆盖前面的有效失败', () => {
  const started = {schema: 2, state: 'started', keys: [SIG], at: '2026-12-17T01:05:00Z', runId: 'r-start'};
  assert.equal(isValidAttemptRecord(started), true);
  assert.equal(blockingNoProgressAttempt([failed(), started], SIG).state, 'started');
  assert.equal(blockingNoProgressAttempt([started, ok()], SIG), null);
  const invalidRows = [
    null,
    {schema: 2, state: 'completed', keys: [SIG], qualified: 0}, // 缺 progressed？
    {schema: 2, state: 'completed', keys: [SIG], progressed: 'false', qualified: 0},
    {schema: 2, state: 'completed', keys: [], progressed: false, qualified: 0},
    {schema: 2, state: 'completed', keys: ['not-hex'], progressed: false, qualified: 0},
    {schema: 1, state: 'completed', keys: [SIG], progressed: false, qualified: 0},
    {signature: SIG, qualified: 0}, // 旧结构攻击：没有 state/keys/progressed
  ];
  for (const bad of invalidRows) {
    assert.equal(isValidAttemptRecord(bad), false, JSON.stringify(bad));
    assert.equal(blockingNoProgressAttempt([failed(), bad], SIG).runId, 'r1', '坏记录不能把旧失败覆盖掉');
  }
});

test('账本：读缺失返回空；追加会建目录；语法坏行和结构坏行都跳过', () => {
  const dir = tempDir('progress-ledger-');
  const file = join(dir, 'nested', 'attempts.jsonl');
  assert.equal(existsSync(file), false);
  assert.deepEqual(readAttemptLedger(file), []);
  appendAttemptLedger(file, failed());
  assert.match(readFileSync(file, 'utf8'), /"progressed":false/);
  appendFileSync(file, 'not-json\n');
  appendFileSync(file, `${JSON.stringify({schema: 2, state: 'completed', keys: [SIG], qualified: 0})}\n`);
  appendAttemptLedger(file, ok({runId: 'r2'}));
  assert.deepEqual(
    readAttemptLedger(file).map((x) => x.runId),
    ['r1', 'r2'],
  );
  assert.throws(() => appendAttemptLedger(file, {schema: 2, state: 'completed'}), /结构不完整/);
});

test('随仓库的旧事故种子仍在：新克隆无需 out/ 也能用重算的 v2 key 认出旧轮', () => {
  const seeds = readAttemptSeeds();
  const old = seeds.find((x) => x.runId === 'run_20261217055400_416109');
  assert.ok(old, '旧事故轮种子缺失');
  assert.equal(old.state, 'completed');
  assert.equal(old.progressed, false);
  assert.equal(old.qualified, 0);
  assert.ok(old.keys.includes('8b4bec30305bc368612ddb358627452383cd7354f247e8255f962b1911d0015e'));
  assert.ok(!old.keys.includes('6cb767f7635184ab672ac8d6536d3e62b38083f23f1693165aa99d8f6811d40f'));
  assert.equal(blockingNoProgressAttempt(seeds, old.keys[0]).runId, old.runId);
});
