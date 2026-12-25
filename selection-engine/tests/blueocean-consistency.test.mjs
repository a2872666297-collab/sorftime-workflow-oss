// blueocean-consistency.test.mjs — md/json/html 关键计数一致 + 回写重渲染（2026-12-18 审计修 F-001）
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {makeRun, sample} from './_blueocean-consistency-helpers.mjs';

const {renderBlueoceanMarkdown, summaryOf} = await import('../programs/blueocean/markdown.mjs');
const {applyBlueoceanWriteback} = await import('../programs/blueocean/writeback.mjs');
const {blueoceanConsistencyIssues} = await import('../programs/blueocean/consistency.mjs');
const {hasAccountEvidence} = await import('../programs/blueocean/account-evidence.mjs');

test('renderBlueoceanMarkdown：关键计数从 JSON 派生（合格候选 / 积分），有候选时不写“没有符合画像的蓝海”', () => {
  const md = renderBlueoceanMarkdown(sample(), {day: '2026-12-17'});
  assert.match(md, /合格候选 1 个/);
  assert.match(md, /^# 蓝海候选（2026-12-17 · 美国站）/);
  assert.match(md, /积分约 888/);
  assert.match(md, /B0EXAMPLE01/);
  assert.doesNotMatch(md, /这一轮没有符合你画像的蓝海/);
  assert.doesNotMatch(md, /这一轮最终 0 个候选/);
  assert.match(md, /## FTO triage 底稿/);
  assert.match(
    md,
    /最终候选等级分布 A \/ B \/ C \/ D \| 0 \/ 0 \/ 1 \/ 0/,
    '候选池表的等级分布要数真实 picks，不能拿空槽占位算成全 0',
  );
});

// 2026-12-22 复评：死水/新面孔两道门只对美国站生效，报告不能对所有站点都写"淘汰/须上架"。
test('非美国站报告照实写"两道新人门不判"，不许写成已淘汰/已要求上架', () => {
  for (const [site, label] of [
    ['GB', '英国站'],
    ['DE', '德国站'],
  ]) {
    const md = renderBlueoceanMarkdown(sample(), {day: '2026-12-22', site});
    assert.match(md, new RegExp(`${label}未校准`), `${site} 要写明本站未校准`);
    assert.match(md, /本轮\*\*不判\*\*/);
    assert.match(md, /新面孔门（2026-12-22）只对美国站生效/);
    // 不许出现"须上架 ≤ N 个月"这种当成硬门要求的写法
    assert.doesNotMatch(md, /时候选自己须上架 ≤ 12 个月\s*$/m, `${site} 不能把新面孔门写成对本站生效`);
    assert.doesNotMatch(md, /新人挤不进去就拦/, `${site} 不能写"就拦"`);
  }
  const us = renderBlueoceanMarkdown(sample(), {day: '2026-12-22', site: 'US'});
  assert.match(us, /新人挤不进去就拦/);
  assert.doesNotMatch(us, /只对美国站生效/, 'US 站不该出现"只对美国站"的自述');
});

test('报告顶部“算过账”按最终候选实际带的算账证据计数，沿用旧证据的候选不能漏掉', () => {
  const result = sample();
  result.account.accounted = 0; // 本轮没有新开算账；候选的账是上一轮留下的
  const md = renderBlueoceanMarkdown(result, {day: '2026-12-17'});
  assert.equal(summaryOf(result).accounted, 1);
  assert.match(md, /合格候选 1 个（算过账 1 个）/);
  assert.match(md, /本轮新算账 0 个；最终候选里带算账证据 1 个（含沿用旧证据）/);
});

test('占位 account 不是算账证据：--account=0 或额度中断不能写成“算过账”', () => {
  for (const account of [
    {level: 'unknown', reasons: ['算账没开'], missingCodes: ['ACCOUNT_NOT_RUN']},
    {level: 'unknown', reasons: ['算账时额度到线，没算完']},
  ]) {
    const result = sample();
    result.account.accounted = 0;
    result.picks[0].account = account;
    assert.equal(hasAccountEvidence(result.picks[0]), false);
    assert.equal(summaryOf(result).accounted, 0);
    const md = renderBlueoceanMarkdown(result, {day: '2026-12-17'});
    assert.match(md, /合格候选 1 个（算过账 0 个）/);
    assert.match(md, /这一轮最终候选里没有算账证据/);
    assert.doesNotMatch(md, /带算账证据 1 个/);
  }
  assert.equal(
    hasAccountEvidence({
      account: {level: 'unknown', goods: {usd: 3}, missing: ['duty'], missingCodes: ['COST_INCOMPLETE']},
    }),
    true,
    '真算过、只是成本缺项（如 B0BS）仍算有算账证据',
  );
});

test('renderBlueoceanMarkdown：接续轮在报告头写明沿用上一轮发现/类目', () => {
  const md = renderBlueoceanMarkdown(
    sample({resumedFrom: {runDir: '/old', generatedAt: '2026-12-21T00:00:00Z', runId: 'run_old'}}),
    {day: '2026-12-21'},
  );
  assert.match(md, /接续上一轮.*run_old/);
  assert.match(md, /不是这次重新扫的/);
});

test('一致性检查：md/json/html 关键计数或结论矛盾会报出来', () => {
  const staleMd = [
    '# 蓝海候选（2026-12-17 · 美国站）',
    '方向词 2 个 → 验 1 个 → 进入排序 1 个 → 合格候选 0 个（算过账 1 个）',
    '这一轮没有符合你画像的蓝海。',
    '这一轮最终 0 个候选：过品级线 8 个……',
    '调用 120 次，积分约 1824（记账口径）。',
  ].join('\n');
  const dir = makeRun(sample(), {md: staleMd, html: '<p class="subtitle">合格候选 0 个</p>', ev: {entries: []}});
  try {
    const issues = blueoceanConsistencyIssues(dir);
    assert.ok(
      issues.some((x) => /md 写“候选 0 个”/.test(x)),
      JSON.stringify(issues),
    );
    assert.ok(
      issues.some((x) => /没有符合你画像的蓝海/.test(x)),
      JSON.stringify(issues),
    );
    assert.ok(
      issues.some((x) => /最终 0 个候选/.test(x)),
      JSON.stringify(issues),
    );
    assert.ok(
      issues.some((x) => /积分约 1824/.test(x)),
      JSON.stringify(issues),
    );
    assert.ok(
      issues.some((x) => /report\.html 写“合格候选 0 个”/.test(x)),
      JSON.stringify(issues),
    );
    assert.ok(
      issues.some((x) => /evidence-index\.json 没有候选 B0EXAMPLE01/.test(x)),
      JSON.stringify(issues),
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('一致性检查：已淘汰候选不能还挂着 qualified=true 或旧 ABCD 等级', () => {
  const result = sample();
  result.candidates.push({
    asin: 'B0BADREJECT',
    title: 'Should have been dropped',
    queueStatus: 'rejected',
    queueStage: 'taboo',
    decisionStatus: 'rejected',
    qualification: {qualified: true},
    grade: {letter: 'C', label: 'C级（2 项要留意）'},
  });
  const dir = makeRun(result, {md: renderBlueoceanMarkdown(result, {day: '2026-12-17'})});
  try {
    const issues = blueoceanConsistencyIssues(dir);
    assert.ok(
      issues.some((x) => /B0BADREJECT 已经 rejected，qualification\.qualified 却还是 true/.test(x)),
      JSON.stringify(issues),
    );
    assert.ok(
      issues.some((x) => /B0BADREJECT 已经 rejected，却还留着旧 C 级候选等级/.test(x)),
      JSON.stringify(issues),
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('回写重渲染：只按最终 JSON 重新渲染 md / evidence-index / html，并过一致性检查（F-001）', () => {
  const staleMd =
    '# 蓝海候选（2026-12-17 · 美国站）\n合格候选 0 个\n这一轮没有符合你画像的蓝海。\n这一轮最终 0 个候选\n积分约 1824';
  const dir = makeRun(sample(), {md: staleMd, html: '<p>合格候选 0 个</p>', ev: {entries: []}});
  try {
    const out = applyBlueoceanWriteback({runDir: dir, html: true, backup: false});
    assert.equal(out.qualified, 1);
    assert.deepEqual(out.issues, []);
    assert.deepEqual(blueoceanConsistencyIssues(dir), []);
    const md = readFileSync(join(dir, 'blueocean.md'), 'utf8');
    assert.match(md, /合格候选 1 个/);
    assert.doesNotMatch(md, /这一轮没有符合你画像的蓝海/);
    assert.match(md, /B0EXAMPLE01/);
    const html = readFileSync(join(dir, 'report.html'), 'utf8');
    assert.match(html, /合格候选 1 个/);
    const json = JSON.parse(readFileSync(join(dir, 'blueocean.json'), 'utf8'));
    assert.equal(json.funnel.released, 1);
    assert.equal(json.queue.counts.qualified, 1);
    const ev = JSON.parse(readFileSync(join(dir, 'evidence-index.json'), 'utf8'));
    const entry = ev.entries.find((x) => x.asin === 'B0EXAMPLE01');
    assert.ok(entry, 'evidence-index 应包含最终候选');
    assert.equal(entry.decision.status, 'passed');
    assert.equal(json.evidenceIndex.entries, ev.entries.length);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('回写补录：patch 把候选写进 picks 后，派生计数与 md 同步更新（没有 md 也不会再出现 0 个）', () => {
  const base = sample({
    picks: [],
    candidates: [sample().candidates[1]],
    funnel: {...sample().funnel, released: 0},
    queue: {
      ...sample().queue,
      counts: {
        ...sample().queue.counts,
        qualified: 0,
        cleared: 0,
        manual: 1,
        decisions: {passed: 0, pending: 1, rejected: 0, undecided: 0},
      },
    },
  });
  const dir = makeRun(base, {
    md: '# 蓝海候选（2026-12-17 · 美国站）\n合格候选 0 个\n这一轮没有符合你画像的蓝海。',
    ev: {entries: []},
  });
  try {
    const pick = sample().picks[0];
    const out = applyBlueoceanWriteback({
      runDir: dir,
      html: true,
      backup: false,
      patch: {
        meta: {at: '2026-12-18T00:00:00.000Z', kind: '测试补录', reason: '补录候选', creditsThisAction: 0},
        picks: [
          {
            asin: 'B0EXAMPLE02',
            set: {
              ...pick,
              asin: 'B0EXAMPLE02',
              title: 'Other',
              queueStatus: 'passed',
              stageReviews: [
                {
                  stage: 'keyword',
                  name: '关键词专利',
                  result: 'rejected',
                  found: ['旧快照'],
                  missing: [],
                  hardFailure: ['旧硬伤'],
                },
              ],
            },
          },
        ],
      },
    });
    assert.equal(out.qualified, 1);
    const json = JSON.parse(readFileSync(join(dir, 'blueocean.json'), 'utf8'));
    assert.equal(json.picks.length, 1);
    assert.equal(json.funnel.released, 1);
    assert.equal(json.queue.counts.qualified, 1);
    assert.equal(json.queue.counts.cleared, 1);
    assert.equal(json.queue.counts.decisions.passed, 1);
    assert.equal(json.postRunWriteback.kind, '测试补录');
    assert.equal(
      json.picks[0].stageReviews.some((r) => r.stage === 'keyword' && r.result === 'rejected'),
      false,
      'writeback 重算 stageReviews，不能保留旧快照的硬拒状态',
    );
    const md = readFileSync(join(dir, 'blueocean.md'), 'utf8');
    assert.match(md, /合格候选 1 个/);
    assert.match(md, /写回补录/);
    assert.doesNotMatch(md, /这一轮没有符合你画像的蓝海/);
    assert.doesNotMatch(md, /关键词专利：确认硬伤，淘汰/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('回写即使没有 patch 也重算逐关卡并重写 candidates.jsonl，旧摘要不能留在 JSON 里', () => {
  const stale = [
    {stage: 'keyword', name: '关键词专利', result: 'rejected', found: ['旧规则'], missing: [], hardFailure: ['旧硬伤']},
  ];
  const base = sample();
  base.picks[0].stageReviews = stale;
  base.candidates[0] = {...base.picks[0], queueStatus: 'passed', stageReviews: stale};
  const dir = makeRun(base);
  try {
    const out = applyBlueoceanWriteback({runDir: dir, html: false, backup: false});
    assert.deepEqual(out.issues, []);
    const json = JSON.parse(readFileSync(join(dir, 'blueocean.json'), 'utf8'));
    assert.equal(
      json.picks[0].stageReviews.some((r) => r.result === 'rejected'),
      false,
    );
    assert.deepEqual(json.candidates[0].stageReviews, json.picks[0].stageReviews);
    const rows = readFileSync(join(dir, 'candidates.jsonl'), 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    assert.deepEqual(rows, json.candidates);
    assert.deepEqual(blueoceanConsistencyIssues(dir), []);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('外观视觉复核 C 且 cleared：md 不再写“外观=拦下”，改写“在权 N 件·视觉复核 C”（复核修）', () => {
  const rows = [
    {no: 'USD1', verdict: 'C', confidence: 0.99},
    {no: 'USD2', verdict: 'C', confidence: 0.99},
  ];
  const base = sample();
  base.picks[0] = {
    ...base.picks[0],
    patentStatus: 'cleared',
    patentImage: {
      level: 'high',
      hits: 100,
      blocking: 2,
      verified: 2,
      visionReview: rows,
      blockingHits: [{no: 'USD1'}, {no: 'USD2'}],
    },
  };
  base.patentImage = {limit: 100, checked: 1, dropped: [], stopped: null};
  const md = renderBlueoceanMarkdown(base, {day: '2026-12-17'});
  assert.doesNotMatch(md, /拦下（有在权）/);
  assert.doesNotMatch(md, /外观专利：USD/);
  assert.match(md, /在权 2 件·视觉复核 C（单遍）/);
  assert.match(md, /在权 2 件·视觉复核 C 2\/2（单遍，未看全套附图）/);
  const dir = makeRun(base, {
    md: md + '\n| B0EXAMPLE01 | 100 | 5 | 5 | 拦下（有在权） |\n',
    html: '<p class="subtitle">合格候选 1 个</p>',
    ev: {entries: [{asin: 'B0EXAMPLE01', decision: {status: 'passed'}}]},
  });
  try {
    const issues = blueoceanConsistencyIssues(dir);
    assert.ok(
      issues.some((x) => /拦下（有在权）/.test(x)),
      JSON.stringify(issues),
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('回写补录：把待人工候选升为 pick 时同步扣减 manual / pending 计数（复核修）', () => {
  const base = sample({
    picks: [],
    candidates: [sample().candidates[1]],
    account: {...sample().account, accounted: 0},
    funnel: {...sample().funnel, released: 0},
    queue: {
      ...sample().queue,
      counts: {
        ...sample().queue.counts,
        qualified: 0,
        cleared: 0,
        manual: 1,
        decisions: {passed: 0, pending: 1, rejected: 0, undecided: 0},
      },
    },
  });
  const dir = makeRun(base, {
    md: '# 蓝海候选（2026-12-17 · 美国站）\n合格候选 0 个\n合格候选 0 个（算过账 0 个）',
    ev: {entries: []},
  });
  try {
    const out = applyBlueoceanWriteback({
      runDir: dir,
      html: true,
      backup: false,
      patch: {
        picks: [
          {
            asin: 'B0EXAMPLE02',
            set: {...sample().picks[0], asin: 'B0EXAMPLE02', title: 'Other', patentStatus: 'cleared'},
          },
        ],
      },
    });
    assert.equal(out.qualified, 1);
    const json = JSON.parse(readFileSync(join(dir, 'blueocean.json'), 'utf8'));
    assert.equal(json.queue.counts.manual, 0);
    assert.equal(json.queue.counts.decisions.pending, 0);
    assert.equal(json.queue.counts.qualified, 1);
    assert.equal(json.queue.counts.decisions.passed, 1);
    assert.equal(json.funnel.released, 1);
    assert.equal(json.picks[0].asin, 'B0EXAMPLE02');
    assert.equal(json.picks[0].queueStatus, 'passed');
    assert.equal(json.candidates.find((c) => c.asin === 'B0EXAMPLE02').queueStatus, 'passed');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('回写补录：晋升 evidencePending（earlyPending）候选时从待补清单移除并扣 earlyPending，不再误报（复核修）', () => {
  const base = sample({
    picks: [],
    candidates: [sample().candidates[1]],
    evidencePending: [{asin: 'B0EXAMPLE02', queueStatus: 'manual'}],
    funnel: {...sample().funnel, released: 0},
    account: {...sample().account, accounted: 0},
    queue: {
      ...sample().queue,
      counts: {
        ...sample().queue.counts,
        qualified: 0,
        cleared: 0,
        manual: 0,
        earlyPending: 1,
        decisions: {passed: 0, pending: 0, rejected: 0, undecided: 0},
      },
    },
  });
  const dir = makeRun(base, {
    md: '# 蓝海候选（2026-12-17 · 美国站）\n合格候选 0 个\n合格候选 0 个（算过账 0 个）',
    ev: {entries: []},
  });
  try {
    const out = applyBlueoceanWriteback({
      runDir: dir,
      html: true,
      backup: false,
      patch: {
        picks: [
          {
            asin: 'B0EXAMPLE02',
            set: {...sample().picks[0], asin: 'B0EXAMPLE02', title: 'Other', patentStatus: 'cleared'},
          },
        ],
      },
    });
    assert.equal(out.qualified, 1);
    assert.deepEqual(out.issues, []);
    const json = JSON.parse(readFileSync(join(dir, 'blueocean.json'), 'utf8'));
    assert.equal(json.picks.length, 1);
    assert.equal(json.picks[0].asin, 'B0EXAMPLE02');
    assert.equal(json.picks[0].queueStatus, 'passed');
    assert.equal(json.evidencePending.length, 0, '晋升后应从 evidencePending 移除');
    assert.equal(json.queue.counts.earlyPending, 0);
    assert.equal(json.queue.counts.qualified, 1);
    assert.equal(json.queue.counts.decisions.passed, 1);
    assert.equal(json.candidates.find((c) => c.asin === 'B0EXAMPLE02').queueStatus, 'passed');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
