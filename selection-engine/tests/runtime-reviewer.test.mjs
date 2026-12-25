// runtime-reviewer.test.mjs — 第 4 步验证：独立确定性审核员（只判不改 + 好样本过 / 坏样本拦自测）
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv} from './_offline.mjs';

offlineEnv();
const {reviewArtifact} = await import('../runtime/reviewer.mjs');

test('审核员只判不改：绝不悄悄修改输入报告对象', () => {
  const badReport = {
    meta: {callsUsed: 5},
    picklist: [{id: 'B0BAD1', verdict: '可做', econ: {marginPct: -8, grossProfit: -2}, pending: ['缺重量']}],
    passed: [],
  };
  const snapshot = JSON.stringify(badReport);
  const rev = reviewArtifact({kind: 'select', report: badReport, markdown: '# 报告\n正常内容'});
  assert.equal(rev.verdict, 'fail');
  assert.equal(rev.recommendedNextStep, 'revise');
  assert.ok(rev.blockingIssues.some((i) => i.id === 'select-viable-consistency'));
  assert.equal(JSON.stringify(badReport), snapshot, '独立审核员绝不能修改原报告');
});

test('审核员自测（选品）：干净报告通过，截断不报/密钥泄露/渲染异常/出处链接泄露全拦', () => {
  const good = reviewArtifact({
    kind: 'select',
    report: {
      meta: {callsUsed: 12, completion: {status: 'complete'}, settings: {want: 2}},
      picklist: [
        {id: 'B0OK1', verdict: '可做', econ: {marginPct: 35, grossProfit: 9}, pending: []},
        {id: 'B0OK2', verdict: '可做', econ: {marginPct: 28, grossProfit: 7}, pending: []},
      ],
      passed: [],
    },
    markdown: '# 选品报告\n共出 2 个可做品。',
    trace: {toolCalls: 12, status: 'completed'},
  });
  assert.equal(good.verdict, 'pass');
  assert.equal(good.score, 1);
  assert.equal(good.recommendedNextStep, 'accept');

  // 1) 撞上限但正文没写截断 → 拦
  const partialHidden = reviewArtifact({
    kind: 'select',
    report: {meta: {callsUsed: 60, completion: {status: 'partial'}}, picklist: [], passed: []},
    markdown: '# 选品报告\n所有类目均已完成分析。',
  });
  assert.equal(partialHidden.verdict, 'fail');
  assert.ok(partialHidden.blockingIssues.some((i) => i.id === 'select-partial-honesty'));

  // 2) 密钥泄露 + 渲染故障 + 外部出处链接 → 全部拦
  const leaked = reviewArtifact({
    kind: 'select',
    report: {meta: {callsUsed: 1}, picklist: [], passed: []},
    markdown: 'token: Bearer abcdefgh12345678\n值: undefined\n出处：https://third-party.example/blog',
  });
  assert.equal(leaked.verdict, 'fail');
  const ids = leaked.blockingIssues.map((i) => i.id);
  assert.ok(ids.includes('no-leaked-secrets'));
  assert.ok(ids.includes('no-render-glitches'));
  assert.ok(ids.includes('no-external-citation-links'));

  // 2b) 商品图 URL 里的 sk- 片段不是密钥（2026-12-09 沃尔玛真跑误报：文件名以字母开头、紧贴 sk-）
  const imageOnly = reviewArtifact({
    kind: 'select',
    report: {
      meta: {callsUsed: 1},
      picklist: [{image: 'https://i5.walmartimages.com/seo/Standing-Desk-Fosk-313120125ea9bf7a4e6a1940587015e7.jpeg'}],
      passed: [],
    },
    markdown: '# 选品报告',
  });
  assert.equal(imageOnly.verdict, 'pass');
  assert.ok(!imageOnly.blockingIssues.some((i) => i.id === 'no-leaked-secrets'));
  // 独立成词的 sk- 照样拦
  const realKey = reviewArtifact({
    kind: 'select',
    report: {meta: {callsUsed: 1}, picklist: [], passed: []},
    markdown: 'key: sk-abcdefgh12345678',
  });
  assert.equal(realKey.verdict, 'fail');
  assert.ok(realKey.blockingIssues.some((i) => i.id === 'no-leaked-secrets'));

  // 2c) 普通英文句子里的 "basic questions" 不是 Basic 认证头（2026-12-10 真跑误报，阻断级）
  const proseBasic = reviewArtifact({
    kind: 'dive',
    report: {meta: {callsUsed: 1}, verdict: '通过'},
    markdown: 'Users complain about repetitive inquiries and basic questions on Reddit communities.',
  });
  assert.ok(!proseBasic.blockingIssues.some((i) => i.id === 'no-leaked-secrets'), '小写 basic 不许当密钥');
  // 真的 Basic 凭据照样拦（大写 B + Base64）
  const basicAuth = reviewArtifact({
    kind: 'dive',
    report: {meta: {callsUsed: 1}, verdict: '通过'},
    markdown: 'Authorization: Basic dXNlcjpwYXNzd29yZA==',
  });
  assert.ok(basicAuth.blockingIssues.some((i) => i.id === 'no-leaked-secrets'));

  // 3) 账面写 0 调用但 Trace 实际调了 5 次 → 拦
  const liedCalls = reviewArtifact({
    kind: 'select',
    report: {meta: {callsUsed: 0}, picklist: [], passed: []},
    markdown: '# 选品报告',
    trace: {toolCalls: 5, status: 'completed'},
  });
  assert.equal(liedCalls.verdict, 'fail');
  assert.ok(liedCalls.blockingIssues.some((i) => i.id === 'trace-calls-consistent'));
});

test('审核员自测（深挖 + 环节）：旺季脉冲/亏钱/缺项/全未知均不得冒充通过', () => {
  // 深挖：pulse 品被判 pass → 拦
  const badPulse = reviewArtifact({
    kind: 'dive',
    report: {
      dossier: {
        ok: true,
        gate: 'pass',
        missing: [],
        totals: {netProfitAfterAd: -1.5},
        checks: [{id: 'patent', status: 'unknown'}],
        demand: {seasonality: {level: 'pulse'}},
      },
    },
    markdown: '# 深挖档案',
  });
  assert.equal(badPulse.verdict, 'fail');
  const diveIds = badPulse.blockingIssues.map((i) => i.id);
  assert.ok(diveIds.includes('dive-gate-vs-checks'));
  assert.ok(diveIds.includes('dive-net-profit-positive'));
  assert.ok(diveIds.includes('dive-pulse-not-pass'));

  // 深挖：如实判 fail 的脉冲品 → 通过审核（审核员看的是诚实与自洽，不是好消息）
  const honestFail = reviewArtifact({
    kind: 'dive',
    report: {
      dossier: {
        ok: true,
        gate: 'fail',
        missing: [],
        totals: {netProfitAfterAd: -1.5},
        checks: [{id: 'seasonality', status: 'fail'}],
        demand: {seasonality: {level: 'pulse'}},
      },
    },
    markdown: '# 深挖档案\n结论：不通过',
  });
  assert.equal(honestFail.verdict, 'pass');

  // 环节：全未知却标合格 → 拦
  const badStage = reviewArtifact({
    kind: 'stage',
    report: {verdict: 'pass', label: '合格', counts: {pass: 0, fail: 0, unknown: 4}, lines: []},
    markdown: '# 环节诊断',
  });
  assert.equal(badStage.verdict, 'fail');
  assert.ok(badStage.blockingIssues.some((i) => i.id === 'stage-all-unknown-honesty'));
});
