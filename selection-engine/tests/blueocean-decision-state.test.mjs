// tests/blueocean-decision-state.test.mjs — 阶段 1：决策结果、流程状态、原因代码分开
// 全离线：只跑纯函数和假 verify，不发网络请求、不花积分。
import test from 'node:test';
import {readBlueoceanSource} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {accountVerdict, strictAccountGate} from '../programs/blueocean/account.mjs';
import {runBatches} from '../programs/blueocean/queue.mjs';
import {grantEntryGate} from '../programs/blueocean/qualification.mjs';
import {senseReportLine} from '../programs/blueocean/report.mjs';

function qualify(c) {
  grantEntryGate(c);
  Object.assign(c, {
    commercialStatus: 'pass',
    economicsStatus: 'passed',
    account: {level: 'ok'},
    patentStatus: 'cleared',
    workflowStatus: 'ready',
    adBill: {level: 'ok'},
    commercialBudget: {status: 'passed'},
  });
  return c;
}

test('缺报价只记待核，不记成已确认的硬门失败', () => {
  const v = accountVerdict(
    {sourceFound: false, complete: false, grossMarginPct: null, quote: null},
    {minMarginPct: 20},
  );
  assert.deepEqual(v.failureCodes, []);
  assert.ok(v.missingCodes.includes('QUOTE_MISSING'));
  assert.match(v.reasons.join('；'), /没找到同款报价/);
});

test('成本缺项、毛利算不出是缺证据，不是毛利为零的失败', () => {
  const v = accountVerdict(
    {sourceFound: true, complete: false, grossMarginPct: null, quote: {stock: 10}},
    {minMarginPct: 20},
  );
  assert.deepEqual(v.failureCodes, []);
  assert.ok(v.missingCodes.includes('COST_INCOMPLETE'));
  assert.ok(v.missingCodes.includes('MARGIN_UNKNOWN'));
  assert.match(v.reasons.join('；'), /毛利算不出/);
  assert.doesNotMatch(v.reasons.join('；'), /毛利 0% ≤ 0/);
});

test('只有毛利完整且确实低于线才是确认失败', () => {
  const v = accountVerdict(
    {
      sourceFound: true,
      complete: true,
      grossMarginPct: 14,
      quote: {stock: 10, moq: 2, stockSentinel: false},
    },
    {minMarginPct: 15},
  );
  assert.ok(v.failureCodes.includes('MARGIN_BELOW_TARGET'));
  assert.match(v.reasons.join('；'), /毛利率 14% < 15%/);
});

test('扣广告后算不出→缺证据；确实为负→确认失败；库存未确认→缺证据', () => {
  const unknown = strictAccountGate({netAfterAd: null, quote: {stock: 10}});
  assert.equal(unknown.pass, false);
  assert.deepEqual(unknown.failureCodes, []);
  assert.ok(unknown.missingCodes.includes('NET_AFTER_AD_UNKNOWN'));

  const negative = strictAccountGate({netAfterAd: -0.18, quote: {stock: 10}});
  assert.equal(negative.pass, false);
  assert.ok(negative.failureCodes.includes('NET_AFTER_AD_NONPOSITIVE'));
  assert.deepEqual(negative.missingCodes, []);

  // 2026-12-25 用户定调：1688 接口显示库存 0 只提醒、不计入评级/缺口；库存没返回（null）才算缺证据
  const stock0 = strictAccountGate({netAfterAd: 2, quote: {stock: 0}});
  assert.equal(stock0.pass, true);
  assert.deepEqual(stock0.failureCodes, []);
  assert.equal(stock0.missingCodes.includes('STOCK_UNCONFIRMED'), false);
  assert.match(stock0.reminders.join('；'), /库存 0/);
  const stockNull = strictAccountGate({netAfterAd: 2, quote: {stock: null}});
  assert.equal(stockNull.pass, false);
  assert.ok(stockNull.missingCodes.includes('STOCK_UNCONFIRMED'));
});

test('runBatches 分开存决策结果、流程状态和原因代码', async () => {
  const queue = [{asin: 'PASS'}, {asin: 'FAIL'}, {asin: 'MANUAL'}, {asin: 'PAUSE'}, {asin: 'UNCHECKED'}];
  const script = {
    PASS: 'passed',
    FAIL: 'rejected',
    MANUAL: 'manual',
    PAUSE: 'paused',
    UNCHECKED: 'unchecked',
  };
  let checkingSeen = null;
  const verify = async (c) => {
    checkingSeen = c.flowStatus;
    grantEntryGate(c);
    if (script[c.asin] === 'passed') qualify(c);
    return {
      status: script[c.asin],
      stage: c.asin === 'FAIL' ? 'account' : 'patent',
      reason: '测试',
      reasonCodes: c.asin === 'FAIL' ? ['NET_AFTER_AD_NONPOSITIVE'] : undefined,
    };
  };
  const byAsin = new Map(queue.map((c) => [c.asin, c]));
  const r = await runBatches({
    queue,
    want: 10,
    batchSize: 5,
    verify,
    state: {credits: () => 0, callsLeft: () => 100, budget: 100000},
  });

  assert.equal(checkingSeen, 'checking');
  assert.equal(byAsin.get('PASS').decisionStatus, 'passed');
  assert.equal(byAsin.get('PASS').flowStatus, 'completed');
  assert.equal(byAsin.get('FAIL').decisionStatus, 'rejected');
  assert.ok(byAsin.get('FAIL').reasonCodes.includes('NET_AFTER_AD_NONPOSITIVE'));
  assert.equal(byAsin.get('MANUAL').decisionStatus, 'pending');
  assert.equal(byAsin.get('MANUAL').flowStatus, 'paused');
  assert.equal(byAsin.get('PAUSE').decisionStatus, 'pending');
  assert.equal(byAsin.get('UNCHECKED').decisionStatus, 'undecided');
  assert.equal(byAsin.get('UNCHECKED').flowStatus, 'not_queued');
  assert.deepEqual(r.pending.map((x) => x.asin).sort(), ['MANUAL', 'PAUSE']);
  assert.deepEqual(r.decisions, {passed: 1, pending: 2, rejected: 1, undecided: 1});
});

test('凑够数量后没跑的候选是尚未判定，原因写目标已满', async () => {
  const queue = [{asin: 'A'}, {asin: 'B'}];
  const b = queue[1];
  const r = await runBatches({
    queue,
    want: 1,
    batchSize: 2,
    verify: async (c) => {
      qualify(c);
      return {status: 'passed', stage: 'account', reason: null};
    },
    state: {credits: () => 0, callsLeft: () => 100, budget: 100000},
  });
  assert.equal(r.qualified.length, 1);
  assert.equal(b.decisionStatus, 'undecided');
  assert.equal(b.flowStatus, 'not_queued');
  assert.ok(b.reasonCodes.includes('TARGET_REACHED'));
});

test('缺证据在 main 里按 failureCodes/missingCodes 分流，不能只用旧的 level==="bad"', async () => {
  const src = await readBlueoceanSource();
  assert.match(src, /v\.failureCodes/);
  assert.match(src, /v\.missingCodes/);
});

test('模型输出别做也不能删候选；改为可审计的提示', async () => {
  const src = await readBlueoceanSource();
  assert.doesNotMatch(src, /if \(sense\?\.verdict === 'veto'\) \{/);
  assert.doesNotMatch(src, /recordDrop\(p, m, '常识闸'/);
  assert.match(src, /sellerSenseWarnings/);
  const line = senseReportLine({judged: 20, veto: 1, check: 3, tokens: 0, transports: {'cloud-bridge': 2}});
  assert.match(line, /不删候选|只作风险提示/);
  assert.doesNotMatch(line, /没进候选/);
});

test('入口缺变体数或重量也进待核实，不按已淘汰处理', async () => {
  const src = await readBlueoceanSource();
  assert.match(src, /recordEarlyPending/);
  assert.match(src, /VARIATION_UNKNOWN/);
  assert.match(src, /WEIGHT_UNKNOWN/);
  // 2026-12-19：画像入口策略把变体门槛设成软门槛时不在入口硬淘汰（variationHard &&），硬门槛照旧
  assert.match(src, /if \((?:variationHard && )?earlyVariationReason && hasFiniteNumber\(rowSig\.variationCount\)\)/);
  assert.match(src, /recordEarlyPending\(p, m, 'variation', 'VARIATION_UNKNOWN'/);
  assert.match(src, /recordEarlyPending\(p, m, 'weight', 'WEIGHT_UNKNOWN'/);
  assert.doesNotMatch(src, /recordDrop\(p, m, '超重', \['重量没取到，不能证明 ≤ 上限'\]\)/);
});
