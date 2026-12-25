// blueocean-consistency-review-fixes.test.mjs — 蓝海报告一致性（复核修）：回写补录边界、外观视觉复核覆盖、队列计数与回写失败回滚
// 从 blueocean-consistency.test.mjs 拆出；共用样本与假运行目录在 _blueocean-consistency-helpers.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeRun, sample} from './_blueocean-consistency-helpers.mjs';

const {renderBlueoceanMarkdown} = await import('../programs/blueocean/markdown.mjs');
const {applyBlueoceanWriteback} = await import('../programs/blueocean/writeback.mjs');
const {blueoceanConsistencyIssues} = await import('../programs/blueocean/consistency.mjs');

test('回写补录：混合轮次晋升 evidencePending 候选只扣 earlyPending，不误扣 manual / decisions.pending（复核修）', () => {
  const base = sample({
    picks: [],
    candidates: [
      {...sample().candidates[1], asin: 'B0MANUAL01'},
      {...sample().candidates[1], asin: 'B0EARLY001'},
    ],
    evidencePending: [{asin: 'B0EARLY001', queueStatus: 'manual'}],
    funnel: {...sample().funnel, released: 0},
    account: {...sample().account, accounted: 0},
    queue: {
      ...sample().queue,
      counts: {
        ...sample().queue.counts,
        qualified: 0,
        cleared: 0,
        manual: 1,
        earlyPending: 1,
        decisions: {passed: 0, pending: 1, rejected: 0, undecided: 0},
      },
    },
  });
  const dir = makeRun(base, {md: renderBlueoceanMarkdown(base, {day: '2026-12-17'}), ev: {entries: []}});
  try {
    const out = applyBlueoceanWriteback({
      runDir: dir,
      html: true,
      backup: false,
      patch: {
        picks: [
          {
            asin: 'B0EARLY001',
            set: {...sample().picks[0], asin: 'B0EARLY001', title: 'Other', patentStatus: 'cleared'},
          },
        ],
      },
    });
    assert.equal(out.qualified, 1);
    assert.deepEqual(out.issues, []);
    const json = JSON.parse(readFileSync(join(dir, 'blueocean.json'), 'utf8'));
    assert.equal(json.queue.counts.manual, 1, '真实 manual 候选不能被误扣');
    assert.equal(json.queue.counts.decisions.pending, 1, '真实 pending 不能被误扣');
    assert.equal(json.queue.counts.earlyPending, 0);
    assert.equal(json.queue.counts.decisions.passed, 1);
    assert.equal(json.evidencePending.length, 0);
    assert.equal(json.candidates.find((c) => c.asin === 'B0MANUAL01').queueStatus, 'manual');
    assert.equal(json.candidates.find((c) => c.asin === 'B0EARLY001').queueStatus, 'passed');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('回写补录：0 候选轮次（card 模式）晋升无 account 的 earlyPending 候选，决策卡不再写“没有符合你画像的蓝海”（复核修）', () => {
  const base = sample({
    picks: [],
    candidates: [sample().candidates[1]],
    evidencePending: [{asin: 'B0EXAMPLE02', queueStatus: 'manual'}],
    policy: {...sample().policy, outputMode: 'card'},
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
            set: {
              asin: 'B0EXAMPLE02',
              title: 'Other',
              market: 'Bar Coasters',
              price: 19.99,
              decisionStatus: 'passed',
            },
          },
        ],
      },
    });
    assert.equal(out.qualified, 1);
    assert.deepEqual(out.issues, []);
    const json = JSON.parse(readFileSync(join(dir, 'blueocean.json'), 'utf8'));
    assert.equal(json.picks[0].queueStatus, 'passed');
    const md = readFileSync(join(dir, 'blueocean.md'), 'utf8');
    assert.doesNotMatch(md, /这一轮没有符合你画像的蓝海/);
    assert.match(md, /没有算账通过的可做项/);
    assert.match(md, /合格候选 1 个/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('在权 5 件时 blockingHits 只列前 3 件、allBlocking 列全 5 件：按全量清单核对视觉复核覆盖（复核修）', () => {
  const base = sample();
  base.picks[0] = {
    ...base.picks[0],
    patentStatus: 'cleared',
    patentImage: {
      level: 'high',
      hits: 100,
      blocking: 5,
      verified: 5,
      visionReview: [1, 2, 3, 4, 5].map((i) => ({no: `USD${i}`, verdict: 'C', confidence: 0.99})),
      blockingHits: [1, 2, 3].map((i) => ({no: `USD${i}`})),
      allBlocking: [1, 2, 3, 4, 5].map((i) => ({no: `USD${i}`})),
    },
  };
  const md = renderBlueoceanMarkdown(base, {day: '2026-12-17'});
  assert.match(md, /在权 5 件·视觉复核 C（单遍）/);
  assert.match(md, /在权 5 件·视觉复核 C 5\/5（单遍，未看全套附图）/);
  const dir = makeRun(base, {
    md,
    html: '<p class="subtitle">合格候选 1 个</p>',
    ev: {entries: [{asin: 'B0EXAMPLE01', decision: {status: 'passed'}}]},
  });
  try {
    assert.deepEqual(blueoceanConsistencyIssues(dir), []);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('外观视觉复核覆盖不足：已看到的 C 是风险结论，只写部分覆盖和未看缺口，不冒充全部核清', () => {
  const base = sample();
  base.picks[0] = {
    ...base.picks[0],
    patentStatus: 'cleared',
    patentImage: {
      level: 'high',
      hits: 100,
      blocking: 5,
      verified: 5,
      visionReview: [1, 2, 3].map((i) => ({no: `USD${i}`, verdict: 'C', confidence: 0.99})),
      blockingHits: [1, 2, 3, 4, 5].map((i) => ({no: `USD${i}`})),
    },
  };
  base.patentImage = {limit: 100, checked: 1, dropped: [], stopped: null};
  const md = renderBlueoceanMarkdown(base, {day: '2026-12-17'});
  assert.doesNotMatch(md, /视觉复核 C/);
  assert.match(md, /风险结论.*已看 3\/5；未看的是证据缺口/);
  const dir = makeRun(base, {
    md,
    html: '<p class="subtitle">合格候选 1 个</p>',
    ev: {entries: [{asin: 'B0EXAMPLE01', decision: {status: 'passed'}}]},
  });
  try {
    assert.deepEqual(blueoceanConsistencyIssues(dir), []);
    const lines = md.split('\n');
    const row = lines.find((l) => /^\| \d+ \|/.test(l) && l.includes('| B0EXAMPLE01 |'));
    assert.match(row, /\| 在权·C（3\/5） \|/);
    writeFileSync(
      join(dir, 'blueocean.md'),
      md.replace(row, row.replace('| 在权·C（3/5） |', '| 在权 5 件·视觉复核 C（单遍） |')),
    );
    const issues = blueoceanConsistencyIssues(dir);
    assert.ok(
      issues.some((x) => /B0EXAMPLE01/.test(x) && /候选表/.test(x)),
      JSON.stringify(issues),
    );
    writeFileSync(join(dir, 'blueocean.md'), md);
    const iLine = lines.find((l) => l.startsWith('| B0EXAMPLE01 | 100 | 5 | 5 |'));
    assert.ok(iLine, '应有外观表行');
    writeFileSync(
      join(dir, 'blueocean.md'),
      md.replace(
        iLine,
        iLine.replace(
          '在权 5 件·看图复核 C（风险结论，不是法律结论）（已看 3/5；未看的是证据缺口）',
          '在权 5 件·视觉复核 C 5/5（单遍，未看全套附图）',
        ),
      ),
    );
    assert.ok(
      blueoceanConsistencyIssues(dir).some((x) => /外观表/.test(x)),
      '覆盖不足时外观表误写视觉复核 C 也要抓',
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('混合候选：视觉复核覆盖的一件不写拦下，未覆盖的另一件仍写拦下；逐候选一致性核对（复核修）', () => {
  const base = sample();
  const clearedPick = {
    ...base.picks[0],
    asin: 'B0CLEARED1',
    patentStatus: 'cleared',
    patentImage: {
      level: 'high',
      hits: 10,
      blocking: 2,
      verified: 2,
      visionReview: [
        {no: 'USD1', verdict: 'C', confidence: 0.99},
        {no: 'USD2', verdict: 'C', confidence: 0.99},
      ],
      blockingHits: [{no: 'USD1'}, {no: 'USD2'}],
    },
  };
  const blockedPick = {
    ...base.picks[0],
    asin: 'B0BLOCKED1',
    patentStatus: 'cleared',
    patentImage: {
      level: 'high',
      hits: 10,
      blocking: 2,
      verified: 0,
      visionReview: [],
      blockingHits: [{no: 'USD3'}, {no: 'USD4'}],
    },
  };
  base.picks = [clearedPick, blockedPick];
  base.candidates = [
    {...base.candidates[0], asin: 'B0CLEARED1'},
    {...base.candidates[0], asin: 'B0BLOCKED1'},
    base.candidates[1],
  ];
  base.funnel = {...base.funnel, released: 2};
  base.queue = {
    ...base.queue,
    counts: {
      ...base.queue.counts,
      qualified: 2,
      cleared: 2,
      manual: 1,
      decisions: {passed: 2, pending: 1, rejected: 0, undecided: 0},
    },
  };
  const md = renderBlueoceanMarkdown(base, {day: '2026-12-17'});
  const dir = makeRun(base, {
    md,
    html: '<p class="subtitle">合格候选 2 个</p>',
    ev: {
      entries: [
        {asin: 'B0CLEARED1', decision: {status: 'passed'}},
        {asin: 'B0BLOCKED1', decision: {status: 'passed'}},
      ],
    },
  });
  try {
    assert.deepEqual(blueoceanConsistencyIssues(dir), []);
    const lines = md.split('\n');
    const cLine = lines.find((l) => /^\| \d+ \|/.test(l) && l.includes('| B0CLEARED1 |'));
    const bLine = lines.find((l) => /^\| \d+ \|/.test(l) && l.includes('| B0BLOCKED1 |'));
    assert.match(cLine, /在权 2 件·视觉复核 C（单遍）/);
    assert.match(bLine, /\| 拦下 \|/);
    writeFileSync(
      join(dir, 'blueocean.md'),
      md.replace(bLine, bLine.replace('| 拦下 |', '| 在权 2 件·视觉复核 C（单遍） |')),
    );
    const issues = blueoceanConsistencyIssues(dir);
    assert.ok(
      issues.some((x) => /B0BLOCKED1/.test(x) && /候选表/.test(x)),
      JSON.stringify(issues),
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('队列计数与 candidates 状态：manual/decisions 对不上会报；evidencePending 单列不混进 manual（复核修）', () => {
  const bad = sample({
    queue: {
      ...sample().queue,
      counts: {
        ...sample().queue.counts,
        manual: 0,
        decisions: {passed: 1, pending: 0, rejected: 0, undecided: 0},
      },
    },
  });
  const dir = makeRun(bad, {
    md: renderBlueoceanMarkdown(bad, {day: '2026-12-17'}),
    html: '<p class="subtitle">合格候选 1 个</p>',
    ev: {entries: [{asin: 'B0EXAMPLE01', decision: {status: 'passed'}}]},
  });
  try {
    const issues = blueoceanConsistencyIssues(dir);
    assert.ok(
      issues.some((x) => /queue\.counts\.manual=0/.test(x)),
      JSON.stringify(issues),
    );
    assert.ok(
      issues.some((x) => /decisions\.pending=0/.test(x)),
      JSON.stringify(issues),
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }

  const early = sample({
    queue: {
      ...sample().queue,
      counts: {
        ...sample().queue.counts,
        manual: 0,
        earlyPending: 1,
        decisions: {passed: 1, pending: 0, rejected: 0, undecided: 0},
      },
    },
    evidencePending: [{asin: 'B0EXAMPLE02'}],
  });
  const dir2 = makeRun(early, {
    md: renderBlueoceanMarkdown(early, {day: '2026-12-17'}),
    html: '<p class="subtitle">合格候选 1 个</p>',
    ev: {entries: [{asin: 'B0EXAMPLE01', decision: {status: 'passed'}}]},
  });
  try {
    assert.deepEqual(blueoceanConsistencyIssues(dir2), []);
  } finally {
    rmSync(dir2, {recursive: true, force: true});
  }

  const noEarly = sample({
    queue: {
      ...sample().queue,
      counts: {...sample().queue.counts, manual: 0, earlyPending: 2},
    },
    evidencePending: [],
  });
  const dir3 = makeRun(noEarly, {md: renderBlueoceanMarkdown(noEarly, {day: '2026-12-17'})});
  try {
    const issues = blueoceanConsistencyIssues(dir3);
    assert.ok(
      issues.some((x) => /earlyPending=2/.test(x)),
      JSON.stringify(issues),
    );
  } finally {
    rmSync(dir3, {recursive: true, force: true});
  }

  const tamperedPick = sample();
  tamperedPick.picks[0] = {...tamperedPick.picks[0], queueStatus: 'unchecked'};
  const dir4 = makeRun(tamperedPick, {
    md: renderBlueoceanMarkdown(tamperedPick, {day: '2026-12-17'}),
    html: '<p class="subtitle">合格候选 1 个</p>',
    ev: {entries: [{asin: 'B0EXAMPLE01', decision: {status: 'passed'}}]},
  });
  try {
    assert.ok(
      blueoceanConsistencyIssues(dir4).some((x) => /queueStatus=unchecked/.test(x)),
      'picks 自身 queueStatus 不是 passed 也要报',
    );
  } finally {
    rmSync(dir4, {recursive: true, force: true});
  }
});

test('回写失败回滚：恢复原文件、删除本次新生成的文件、清掉临时文件（复核修）', () => {
  const base = sample();
  base.picks[0] = {...base.picks[0], asin: 'B0GHOST001'};
  const staleMd = '# 旧 md（回滚后应恢复成这样，而不是渲染后的新 md）';
  const dir = makeRun(base, {md: staleMd});
  const backupRoot = mkdtempSync(join(tmpdir(), 'bo-backups-'));
  try {
    const origJson = readFileSync(join(dir, 'blueocean.json'), 'utf8');
    assert.equal(readFileSync(join(dir, 'blueocean.md'), 'utf8'), staleMd);
    // 真正走到“写盘完成 → 一致性检查失败 → catch 回滚”路径：picks 里的 B0GHOST001 不在 candidates
    assert.throws(
      () =>
        applyBlueoceanWriteback({
          runDir: dir,
          html: true,
          backup: true,
          backupRoot,
          patch: {meta: {at: '2026-12-18T00:00:00.000Z', kind: '测试失败回滚'}},
        }),
      /B0GHOST001/,
    );
    assert.equal(readFileSync(join(dir, 'blueocean.json'), 'utf8'), origJson, 'json 应恢复成回写前');
    assert.equal(readFileSync(join(dir, 'blueocean.md'), 'utf8'), staleMd, 'md 应恢复成回写前');
    assert.equal(existsSync(join(dir, 'evidence-index.json')), false, '原来不存在的 evidence-index.json 应被删除');
    assert.equal(existsSync(join(dir, 'report.html')), false, '原来不存在的 report.html 应被删除');
    assert.deepEqual(
      readdirSync(dir).filter((f) => f.includes('.tmp-')),
      [],
    );
    assert.ok(readdirSync(backupRoot).length >= 1, '备份目录已创建');
  } finally {
    rmSync(dir, {recursive: true, force: true});
    rmSync(backupRoot, {recursive: true, force: true});
  }
});
