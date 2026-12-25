// 第二阶段：候选池与批次递补的离线测试（2026-12-11）
// 全部用假 verify，不发网络请求、不花积分。
import {test} from 'node:test';
import {readBlueoceanSourceSync} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {
  STAGE_RESERVE,
  canSpend,
  poolFrom,
  runBatches,
  queueLines,
  patentSplitLines,
} from '../programs/blueocean/queue.mjs';
import {grantEntryGate} from '../programs/blueocean/qualification.mjs';

const cand = (n) => ({asin: `B0TEST${String(n).padStart(4, '0')}`, title: `test ${n}`});

test('预算：每阶段最坏开销是写死的（不按平均），不够就拒', () => {
  assert.deepEqual(STAGE_RESERVE.keyword, {credits: 630, calls: 6});
  assert.deepEqual(STAGE_RESERVE.patent, {credits: 1200, calls: 6});
  assert.equal(canSpend('patent', {credits: 14000, budget: 15000, callsLeft: 100}).ok, false);
  assert.equal(canSpend('patent', {credits: 13800, budget: 15000, callsLeft: 100}).ok, true);
  assert.equal(canSpend('patent', {credits: 0, budget: 15000, callsLeft: 5}).ok, false);
  assert.equal(canSpend('ads', {credits: 0, budget: 15000, callsLeft: null}).ok, true);
  // 2026-12-19：预算按阶段预留（每阶段进门前各自 canSpend），不再要求整条链 2,130 分一次留够
  assert.equal(canSpend('account', {credits: 14700, budget: 15000, callsLeft: 100}).ok, true);
  assert.equal(canSpend('account', {credits: 14701, budget: 15000, callsLeft: 100}).ok, false);
});

test('池子：只留前 N 个，池外数量单独记（不是一满就停扫描）', () => {
  const all = Array.from({length: 25}, (_, i) => cand(i));
  const {pool, overflow, scanned} = poolFrom(all, 20);
  assert.equal(pool.length, 20);
  assert.equal(overflow, 5);
  assert.equal(scanned, 25);
  assert.equal(pool[0].asin, 'B0TEST0000');
});

/** 假 verify：按剧本返回状态，顺便模拟积分消耗 */
function scriptedVerify({budget = 15000, plan = () => 'passed'} = {}) {
  const spent = {credits: 0};
  const calls = [];
  const verify = async (c, state) => {
    calls.push(c.asin);
    grantEntryGate(c);
    const kw = canSpend('keyword', state);
    if (!kw.ok) return {status: 'unchecked', stage: 'keyword', reason: kw.reason};
    spent.credits += 510;
    const pt = canSpend('patent', state);
    if (!pt.ok) return {status: 'unchecked', stage: 'patent', reason: pt.reason};
    spent.credits += 1200;
    const status = plan(c, calls.length);
    if (status === 'passed') {
      Object.assign(c, {
        commercialStatus: 'pass',
        economicsStatus: 'passed',
        account: {level: 'ok'},
        patentStatus: 'cleared',
        workflowStatus: 'ready',
        adBill: {level: 'ok'},
        commercialBudget: {status: 'passed'},
      });
    }
    return {status, stage: status === 'passed' ? 'account' : 'patent', reason: status === 'paused' ? '在权' : null};
  };
  const state = {credits: () => spent.credits, callsLeft: () => 500, budget};
  return {verify, state, spent, calls};
}

test('递补：前 5 个连续被专利暂停，第 6 个合格', async () => {
  const queue = Array.from({length: 8}, (_, i) => cand(i));
  const {verify, state} = scriptedVerify({plan: (c, n) => (n <= 5 ? 'paused' : 'passed')});
  const r = await runBatches({queue, want: 1, batchSize: 5, verify, state});
  assert.equal(r.qualified.length, 1);
  assert.equal(r.paused.length, 5);
  assert.equal(r.batches.length, 2, '第一批全灭后要自动开第二批');
  assert.equal(r.stop, '合格数到 1');
});

test('池耗尽：want 3 个但池里只有 2 个、都被暂停', async () => {
  const queue = [cand(1), cand(2)];
  const {verify, state} = scriptedVerify({plan: () => 'paused'});
  const r = await runBatches({queue, want: 3, batchSize: 5, verify, state});
  assert.equal(r.qualified.length, 0);
  assert.equal(r.paused.length, 2);
  assert.equal(r.stop, '候选池耗尽');
});

test('want 是目标不是配额：池里只有 1 个合格时如实输出 1 个，不凑数', async () => {
  const queue = [cand(1)];
  const {verify, state} = scriptedVerify({plan: () => 'passed'});
  const r = await runBatches({queue, want: 3, batchSize: 5, verify, state});
  assert.equal(r.qualified.length, 1);
  assert.equal(r.stop, '候选池耗尽');
  assert.equal(r.paused.length + r.manual.length + r.rejected.length, 0);
});

test('预算到线：后面没跑的标 unchecked，不假装查过', async () => {
  const queue = Array.from({length: 6}, (_, i) => cand(i));
  // 预算只够第一个候选走完关键词（510），不够再核外观（+1200）
  const {verify, state} = scriptedVerify({budget: 1500, plan: () => 'passed'});
  const r = await runBatches({queue, want: 2, batchSize: 5, verify, state});
  assert.equal(r.qualified.length, 0);
  assert.equal(r.unchecked.length, 6, '第一个卡在专利预算，本批其余也标 unchecked');
  assert.match(r.stop, /预算|积分/);
});

test('停损线：连续 3 个候选都卡在算账/经济阶段就停，其余标 unchecked（STOP_LOSS）', async () => {
  const queue = Array.from({length: 6}, (_, i) => cand(i));
  const verify = async (c) => {
    grantEntryGate(c);
    return {status: 'rejected', stage: 'account', reason: '账/货源过不去'};
  };
  const state = {credits: () => 0, callsLeft: () => 500, budget: 100000};
  const r = await runBatches({queue, want: 2, batchSize: 5, verify, state});
  assert.equal(r.rejected.length, 3);
  assert.equal(r.unchecked.length, 3);
  assert.match(r.stop, /停损/);
  assert.equal(r.stopCode, 'STOP_LOSS');
  assert.ok(r.unchecked.every((c) => c.reasonCodes?.includes('STOP_LOSS')));
});

test('evaluateAll：合格数到 want 后仍把池里候选逐条核完，不再按目标数提前留 unchecked', async () => {
  const queue = Array.from({length: 7}, (_, i) => cand(i));
  const {verify, state, calls} = scriptedVerify({budget: 100000, plan: () => 'passed'});
  const r = await runBatches({queue, want: 1, batchSize: 5, verify, state, evaluateAll: true});
  assert.equal(calls.length, 7, '7 个候选都实际走过 verify，不因第 1 个合格就停');
  assert.equal(r.qualified.length, 7);
  assert.equal(r.unchecked.length, 0);
  assert.match(r.stop, /候选池全部核完/);
});

test('关停损 + evaluateAll：算账连续被拒也不提前停，每个候选都给结论', async () => {
  const queue = Array.from({length: 6}, (_, i) => cand(i));
  const verify = async (c) => {
    grantEntryGate(c);
    return {status: 'rejected', stage: 'account', reason: '账/货源过不去'};
  };
  const state = {credits: () => 0, callsLeft: () => 500, budget: 100000};
  const r = await runBatches({
    queue,
    want: 2,
    batchSize: 5,
    verify,
    state,
    stopLoss: {maxAccountFailures: 0},
    evaluateAll: true,
  });
  assert.equal(r.rejected.length, 6);
  assert.equal(r.unchecked.length, 0);
  assert.equal(r.stopCode, null);
});

test('批次边界：每批最多 5 个（全灭时按 5/1 切）', async () => {
  const queue = Array.from({length: 6}, (_, i) => cand(i));
  const {verify, state} = scriptedVerify({plan: () => 'paused'});
  const r = await runBatches({queue, want: 1, batchSize: 5, verify, state});
  assert.deepEqual(
    r.batches.map((b) => b.candidates.length),
    [5, 1],
  );
});

test('经营被拒与待人工分开记', async () => {
  const queue = [cand(1), cand(2), cand(3)];
  const statuses = ['rejected', 'manual', 'passed'];
  const {verify, state} = scriptedVerify({plan: (c, n) => statuses[n - 1]});
  const r = await runBatches({queue, want: 1, batchSize: 3, verify, state});
  assert.equal(r.rejected.length, 1);
  assert.equal(r.manual.length, 1);
  assert.equal(r.qualified.length, 1);
  assert.equal(r.qualified[0].queueStatus, 'passed');
});

test('20 个池全灭：4 批 × 5 个，全部暂停，停因是池耗尽', async () => {
  const queue = Array.from({length: 20}, (_, i) => cand(i));
  const {verify, state} = scriptedVerify({budget: 100000, plan: () => 'paused'});
  const r = await runBatches({queue, want: 5, batchSize: 5, verify, state});
  assert.equal(r.qualified.length, 0);
  assert.equal(r.paused.length, 20);
  assert.equal(r.batches.length, 4);
  assert.equal(r.stop, '候选池耗尽');
});

test('第三批才凑够：前两批全灭，第三批合格 1 个就停', async () => {
  const queue = Array.from({length: 15}, (_, i) => cand(i));
  const {verify, state} = scriptedVerify({budget: 100000, plan: (c, n) => (n <= 10 ? 'rejected' : 'passed')});
  const r = await runBatches({queue, want: 1, batchSize: 5, verify, state});
  assert.equal(r.rejected.length, 10);
  assert.equal(r.qualified.length, 1);
  assert.equal(r.batches.length, 3);
  assert.equal(r.unchecked.length, 4, '合格后本批剩下没跑的要标"没轮到"，不能从统计里消失');
});

test('全部待人工：一个都不放行，停因池耗尽', async () => {
  const queue = Array.from({length: 6}, (_, i) => cand(i));
  const {verify, state} = scriptedVerify({budget: 100000, plan: () => 'manual'});
  const r = await runBatches({queue, want: 3, batchSize: 5, verify, state});
  assert.equal(r.manual.length, 6);
  assert.equal(r.qualified.length, 0);
  assert.equal(r.stop, '候选池耗尽');
});

test('unchecked 不会被转换成任何已检查状态', async () => {
  const queue = [cand(1), cand(2)];
  const {verify, state} = scriptedVerify({budget: 100000, plan: () => 'unchecked'});
  const r = await runBatches({queue, want: 1, batchSize: 5, verify, state});
  assert.equal(r.unchecked.length, 2);
  assert.equal(r.qualified.length + r.paused.length + r.manual.length + r.rejected.length, 0);
});

test('报告分开统计 cleared 与 cleared_with_notes', () => {
  const picks = [
    {asin: 'A', patentStatus: 'cleared', grade: {letter: 'A'}},
    {asin: 'B', patentStatus: 'cleared', grade: {letter: 'A'}},
    {asin: 'C', patentStatus: 'cleared_with_notes', grade: {letter: 'B'}},
    {asin: 'D', patentStatus: 'cleared_with_notes', grade: {letter: 'B'}},
  ];
  const text = patentSplitLines(picks, {want: 5}).join('');
  assert.match(text, /A \/ B \/ C \/ D 级 2 \/ 2 \/ 0 \/ 0 个/);
  assert.match(text, /合计 4 个/);
  assert.match(text, /专利结论通过 2 \/ 带风险定语 2/);
});

test('报告口径：四态分开写，明说池里不是合格品、cleared 不是法律结论', () => {
  const text = queueLines(
    {
      qualified: [1],
      paused: [1, 2],
      manual: [1],
      rejected: [],
      unchecked: [1, 2, 3],
      batches: [1, 2],
      stop: '候选池耗尽',
    },
    {poolSize: 20, overflow: 4, budget: 15000},
  ).join('\n');
  assert.match(text, /最终候选（A\/B\/C\/D 证据级）/);
  assert.match(text, /已确认强相关在权/);
  assert.match(text, /待人工/);
  assert.match(text, /没轮到/);
  assert.match(text, /不是合格品/);
  assert.match(text, /不是法律结论/);
});

test('接线：blueocean 走 runBatches / canSpend，新参数登记了', async () => {
  const src = readBlueoceanSourceSync();
  assert.match(src, /runBatches\(\{/);
  assert.match(src, /verify: verifyCandidate/);
  assert.match(src, /canSpend\('patent'/);
  assert.match(src, /canSpend\('ads'/);
  assert.match(src, /canSpend\('account'/);
  assert.match(src, /arg\('candidate-pool'/);
  assert.match(src, /arg\('credit-budget'/);
  assert.match(src, /arg\('patent-batch'/);
  assert.match(src, /stopLoss:\s*\{maxAccountFailures:\s*0\}/);
  assert.match(src, /evaluateAll:\s*true/);
  const {PROGRAMS} = await import('../programs/catalog.mjs');
  for (const f of ['candidate-pool', 'patent-batch', 'credit-budget', 'per-market-deep', 'legacy-single-shot']) {
    assert.ok(PROGRAMS.blueocean.flags.includes(f), `${f} 没登记`);
  }
});
