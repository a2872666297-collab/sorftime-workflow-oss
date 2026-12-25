// heartbeat-scoreboard.test.mjs — 心跳的"记分牌"节：观察名单现状 + 到没到复查时候 + --recheck。全程离线（观察名单、快照、复查落盘全在临时目录），不发真实请求、不花额度。
import {offlineEnv, fakeMcp} from './_offline.mjs';

const tmp = offlineEnv();
const {existsSync, mkdtempSync, readFileSync, writeFileSync} = await import('node:fs');
const {join} = await import('node:path');
const test = (await import('node:test')).default;
const assert = (await import('node:assert/strict')).default;
const {heartbeat, scoreboardLines} = await import('../programs/heartbeat.mjs');
const {RECHECK_INTERVAL_DAYS, addDays, watchlistStatus} = await import('../audit/pick-scoreboard.mjs');
const {estimateCredits, creditMeasuredForTool, CREDIT_APPROVAL_LIMIT} = await import('../platforms/core/budget.mjs');
const {tempDir} = await import('./_tmpdir.mjs');

const DAY = '2026-12-08';
const NOW = new Date('2026-12-08T01:00:00Z');
// 单价从仓库单价表现读，不在测试里写死（单价变了这里自动跟着对）
const UNIT = creditMeasuredForTool('product_detail', {platform: 'amazon'});
// 批次超过请示线用的条数：按请求线现算，改线不用改测试（2026-12-10 线从 1500 放到 3000）
const PER_CALL = estimateCredits(1000, {platform: 'amazon', floor: true}) / 1000;
const BIG = Math.ceil(CREDIT_APPROVAL_LIMIT / PER_CALL) + 10;

const item = (asin, over = {}) => ({
  asin,
  group: '线索',
  platform: 'amazon',
  headroomTier: null,
  title: `测试品 ${asin}`,
  price: 20,
  sales: 100,
  reviews: 40,
  baselineDay: '2026-11-20',
  ...over,
});

/** 起一套临时落盘：items=null 且 rawWatchText=null 就是"没登记过"；跑完把控制台输出和摘要 md 一起带回来 */
const runHeartbeat = async (argv, {items = null, snaps = '', rawWatchText = null} = {}) => {
  const dir = tempDir('hb-score-');
  const watchFile = join(dir, 'watchlist.json');
  const snapFile = join(dir, 'snaps.jsonl');
  if (rawWatchText !== null) writeFileSync(watchFile, rawWatchText);
  else if (items !== null)
    writeFileSync(watchFile, `${JSON.stringify({updatedAt: '2026-12-07T00:00:00.000Z', items}, null, 1)}\n`);
  if (snaps) writeFileSync(snapFile, snaps);
  const series = mkdtempSync(join(tmp, 'hb-series-'));
  const out = mkdtempSync(join(tmp, 'hb-out-'));
  const summaryDir = mkdtempSync(join(tmp, 'hb-summary-'));
  const lines = [];
  const orig = console.log;
  console.log = (m) => lines.push(String(m));
  let summary;
  try {
    summary = await heartbeat(['--series', series, '--out', out, ...argv], {
      summaryDir,
      watchFile,
      snapFile,
      cacheRoot: join(dir, 'cache'),
      boardsDir: join(dir, 'boards'),
      now: NOW,
      backup: false,
      alert: false,
      retention: false,
    });
  } finally {
    console.log = orig;
  }
  const md = existsSync(join(summaryDir, `${DAY}.md`)) ? readFileSync(join(summaryDir, `${DAY}.md`), 'utf8') : '';
  return {summary, lines, md, dir, watchFile, snapFile};
};

test('addDays 和复查间隔常量：纯日期算术，跨月跨年都对', () => {
  assert.equal(addDays('2026-12-01', -7), '2026-11-24');
  assert.equal(addDays('2026-11-25', 7), '2026-12-02');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('不对', 1), null);
  assert.equal(RECHECK_INTERVAL_DAYS, 14, '隔两三周复查才有意义，取两周（自定线）');
});

test('watchlistStatus：分组 / 平台 / 基线 / 满 7 天可复查 / 到没到复查时候', () => {
  const items = [
    item('B0AAAAAAAA'),
    item('B0BBBBBBBB', {baselineDay: '2026-12-01'}),
    item('B0CCCCCCCC', {baselineDay: '2026-12-02'}),
    item('B0DDDDDDDD', {group: '不碰', platform: 'temu'}),
  ];
  const st = watchlistStatus(items, [], {today: DAY});
  assert.equal(st.total, 4);
  assert.deepEqual(st.byGroup, {线索: 3, 不碰: 1});
  assert.deepEqual(st.byPlatform, {amazon: 3, temu: 1});
  assert.equal(st.earliestBase, '2026-11-20');
  assert.equal(st.latestBase, '2026-12-02');
  assert.equal(st.checkableCount, 3, '复查只查亚马逊的品');
  assert.equal(st.readyCount, 2, '基线满 7 天的可复查；2026-12-02 登记的差一天不算');
  assert.equal(st.lastCheckDay, null);
  assert.equal(st.due, true, '从没查过 + 有满 7 天的 = 该复查');
  assert.equal(st.earliestReadyDay, '2026-11-27', '最早基线 + 7 天');
  // 刚查过：不满间隔不提醒；间隔到点又提醒
  const snaps = [{asin: 'B0AAAAAAAA', at: '2026-12-05', ok: true, sales: 120, reviews: 44, price: 20}];
  const st2 = watchlistStatus(items, snaps, {today: DAY});
  assert.equal(st2.lastCheckDay, '2026-12-05');
  assert.equal(st2.daysSinceCheck, 3);
  assert.equal(st2.due, false);
  assert.equal(st2.nextCheckDay, '2026-12-19');
  assert.equal(watchlistStatus(items, snaps, {today: '2026-12-19'}).due, true, '隔两周（14 天）到点又该提醒了');
  // 全是调用失败的快照不算"查过"，别拿它当"刚查过"
  const failed = [{asin: 'B0AAAAAAAA', at: '2026-12-07', ok: false, error: 'HTTP 500'}];
  const st3 = watchlistStatus(items, failed, {today: DAY});
  assert.equal(st3.lastCheckDay, null);
  assert.equal(st3.due, true);
  // 空名单
  const st4 = watchlistStatus([], [], {today: DAY});
  assert.equal(st4.total, 0);
  assert.equal(st4.readyCount, 0);
  assert.equal(st4.due, false);
  assert.equal(st4.earliestBase, null);
});

test('scoreboardLines：该复查时给照抄的命令和预估；不到时候说哪天到；没登记过就说没登记过', () => {
  const wrap = (items, snaps = []) => ({
    registered: items.length > 0,
    today: DAY,
    checkedToday: false,
    ...watchlistStatus(items, snaps, {today: DAY}),
  });
  const lines = scoreboardLines(wrap([item('B0AAAAAAAA'), item('B0BBBBBBBB', {baselineDay: '2026-12-01'})]));
  assert.ok(
    lines.some((l) => /记分牌：观察名单 2 条（线索 2）/.test(l)),
    lines.join('\n'),
  );
  assert.ok(lines.some((l) => /按平台：Amazon 2/.test(l)));
  assert.ok(lines.some((l) => /基线 2026-11-20 ～ 2026-12-01/.test(l)));
  assert.ok(
    lines.some((l) =>
      l.includes(
        `⏰ 记分牌该复查了：node selection-engine/audit/track-picks.mjs --check --before=2026-12-01，预估约 ${2 * UNIT} 积分（每条 1 次详情调用，单价按仓库单价表）`,
      ),
    ),
    lines.join('\n'),
  );
  assert.ok(!lines.some((l) => l.includes('undefined')));
  // 名单大了预估会超请示线：先把怎么才能跑说清楚
  const big = scoreboardLines(wrap(Array.from({length: BIG}, (_, i) => item(`B0${String(i).padStart(8, '0')}`))));
  const bigLine = big.find((l) => l.includes('该复查了'));
  assert.ok(bigLine.includes(`预估约 ${BIG * UNIT} 积分`), bigLine);
  assert.ok(/超过请示线会拦.*--approve-credits.*--limit/.test(bigLine), bigLine);
  // 还不到时候：最早满 7 天是哪天
  const fresh = scoreboardLines(wrap([item('B0EEEEEEEE', {baselineDay: '2026-12-07'})]));
  assert.ok(
    fresh.some((l) => /还不到复查时候：最早满 7 天是 12 月 14 日/.test(l)),
    fresh.join('\n'),
  );
  // 刚查过：隔两周再看，写明间隔是自定线
  const recent = scoreboardLines(
    wrap([item('B0AAAAAAAA')], [{asin: 'B0AAAAAAAA', at: '2026-12-05', ok: true, sales: 110, reviews: 41, price: 20}]),
  );
  assert.ok(
    recent.some((l) =>
      /还不到复查时候：2026-12-05 刚复查过（3 天前），12 月 19 日 再看（复查间隔 14 天是自定线，满 7 天的 1 条先记着）/.test(
        l,
      ),
    ),
    recent.join('\n'),
  );
  // 名单里没有能复查的品
  const other = scoreboardLines(wrap([item('5123483181', {platform: 'temu', baselineDay: '2026-11-01'})]));
  assert.ok(
    other.some((l) => /名单里没有能复查的品/.test(l)),
    other.join('\n'),
  );
  // 还没登记过
  assert.deepEqual(scoreboardLines({registered: false}), [
    '记分牌：还没登记过观察名单（跑 node selection-engine/audit/track-picks.mjs --baseline 登记之后，这里才提醒什么时候复查）',
  ]);
});

test('心跳默认档：没登记过观察名单就说没登记过，不算失败，一次请求都不发', async () => {
  const calls = fakeMcp(() => {
    throw new Error('不该发请求');
  });
  const {summary, md, lines} = await runHeartbeat([]);
  assert.equal(summary.failed, false);
  assert.equal(summary.scoreboard.registered, false);
  assert.equal(summary.steps.find((x) => x.name === '记分牌')?.status, 'ok');
  assert.deepEqual(calls, []);
  assert.ok(md.includes('还没登记过观察名单'));
  assert.ok(lines.some((l) => l.includes('记分牌：还没登记过观察名单')));
  assert.doesNotMatch(md, /undefined/);
});

test('心跳默认档：该复查时醒目提醒（照抄的命令 + 预估），但提醒不取数、不算失败', async () => {
  const calls = fakeMcp(() => {
    throw new Error('不该发请求');
  });
  const {summary, md} = await runHeartbeat([], {items: [item('B0AAAAAAAA'), item('B0BBBBBBBB')]});
  assert.equal(summary.failed, false);
  assert.equal(summary.scoreboard.due, true);
  assert.equal(summary.scoreboard.readyCount, 2);
  assert.deepEqual(calls, [], '提醒只是提醒，不取数');
  assert.ok(md.includes('⏰ 记分牌该复查了：node selection-engine/audit/track-picks.mjs --check --before=2026-12-01'));
  assert.ok(md.includes(`预估约 ${2 * UNIT} 积分（每条 1 次详情调用，单价按仓库单价表）`));
});

test('心跳默认档：刚复查过 / 还没满 7 天，都写"还不到复查时候"', async () => {
  const calls = fakeMcp(() => {
    throw new Error('不该发请求');
  });
  const snaps = `${JSON.stringify({asin: 'B0AAAAAAAA', at: '2026-12-05', ok: true, sales: 110, reviews: 41, price: 20})}\n`;
  const a = await runHeartbeat([], {items: [item('B0AAAAAAAA')], snaps});
  assert.ok(a.md.includes('还不到复查时候：2026-12-05 刚复查过'));
  assert.ok(a.md.includes('复查间隔 14 天是自定线'));
  const b = await runHeartbeat([], {items: [item('B0EEEEEEEE', {baselineDay: '2026-12-07'})]});
  assert.ok(b.md.includes('还不到复查时候：最早满 7 天是 12 月 14 日'));
  assert.deepEqual(calls, []);
  assert.equal(a.summary.failed, false);
  assert.equal(b.summary.failed, false);
});

test('--recheck：只查基线满 7 天的亚马逊品，快照和记分牌落盘，退出码不算失败', async () => {
  const items = [
    item('B0AAAAAAAA'),
    item('B0BBBBBBBB'),
    item('B0CCCCCCCC', {baselineDay: '2026-12-07'}),
    item('5123483181', {platform: 'tiktok'}),
  ];
  const calls = fakeMcp((tool, args) => {
    if (tool !== 'product_detail') return undefined;
    return {data: {asin: args.asin, price: 19.99, monthly_sales_volume: 150, review_count: 44}};
  });
  const {summary, dir, snapFile} = await runHeartbeat(['--recheck'], {items});
  const step = summary.steps.find((x) => x.name === '记分牌复查');
  assert.equal(step?.status, 'ok', JSON.stringify(summary.steps));
  assert.deepEqual(calls.map((c) => c.args.asin).sort(), ['B0AAAAAAAA', 'B0BBBBBBBB'], '不满 7 天的和别的平台的都不查');
  assert.ok(calls.every((c) => c.tool === 'product_detail' && c.args.amz_site === 'US'));
  const snaps = readFileSync(snapFile, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(snaps.length, 2);
  assert.ok(snaps.every((s) => s.at === DAY && s.ok === true));
  assert.ok(existsSync(join(dir, 'boards', DAY, 'picks-scoreboard.md')), '复查完记分牌落盘');
  assert.equal(summary.failed, false);
  const expectRecheck = estimateCredits(2 + 2, {platform: 'amazon', floor: true});
  assert.equal(
    summary.estimate.recheck,
    expectRecheck,
    '（条数 + 2 次余量）× 跑前粗估单价，和 track-picks 的 startRun 同一算法',
  );
  assert.equal(summary.estimate.total, expectRecheck);
});

test('--recheck：同一天查过就不重复；还没满 7 天没得查；没登记过也不算失败', async () => {
  const items = [item('B0AAAAAAAA'), item('B0BBBBBBBB')];
  // 今天已经查过：快照里有今天查成的记录
  const calls1 = fakeMcp(() => {
    throw new Error('不该发请求');
  });
  const snaps = `${JSON.stringify({asin: 'B0AAAAAAAA', at: DAY, ok: true, sales: 120, reviews: 44, price: 19.5})}\n`;
  const a = await runHeartbeat(['--recheck'], {items, snaps});
  assert.deepEqual(calls1, []);
  assert.ok(!a.summary.steps.some((x) => x.name === '记分牌复查'));
  assert.ok(a.lines.some((l) => l.includes('今天已经复查过了，不重复')));
  assert.equal(a.summary.failed, false);
  // 全都不满 7 天
  const fresh = [
    item('B0AAAAAAAA', {baselineDay: '2026-12-07'}),
    item('B0BBBBBBBB', {baselineDay: '2026-12-06', group: '备胎'}),
  ];
  const calls2 = fakeMcp(() => {
    throw new Error('不该发请求');
  });
  const b = await runHeartbeat(['--recheck'], {items: fresh});
  assert.deepEqual(calls2, []);
  assert.ok(
    b.lines.some((l) => l.includes('还不到复查时候，--recheck 没跑（最早满 7 天是 12 月 13 日）')),
    b.lines.join('\n'),
  );
  assert.equal(b.summary.failed, false);
  // 没登记过
  const calls3 = fakeMcp(() => {
    throw new Error('不该发请求');
  });
  const c = await runHeartbeat(['--recheck']);
  assert.deepEqual(calls3, []);
  assert.ok(c.lines.some((l) => l.includes('还没登记过观察名单，--recheck 没东西可查')));
  assert.equal(c.summary.failed, false);
});

test('--recheck --dry：只登记不跑，预估照报', async () => {
  const calls = fakeMcp(() => {
    throw new Error('不该发请求');
  });
  const {summary, lines} = await runHeartbeat(['--recheck', '--dry'], {
    items: [item('B0AAAAAAAA'), item('B0BBBBBBBB')],
  });
  assert.deepEqual(calls, []);
  assert.equal(summary.steps.find((x) => x.name === '记分牌复查')?.status, 'dry');
  const expectRecheck = estimateCredits(2 + 2, {platform: 'amazon', floor: true});
  assert.ok(
    lines.some((l) => l.includes(`复查约 ${expectRecheck}`) && l.includes(`= 约 ${expectRecheck} 积分`)),
    lines.join('\n'),
  );
  assert.equal(summary.failed, false);
});

test('--recheck：合计预估超请示线又没授权 → 整段不跑，退出码算失败', async () => {
  const items = Array.from({length: BIG}, (_, i) => item(`B0${String(i).padStart(8, '0')}`));
  const calls = fakeMcp(() => {
    throw new Error('不该发请求');
  });
  // offlineEnv 为了让大上限的流程测试过预算闸，统一把"已批准"打开；这里测的就是"没批准"，先摘掉再还回去
  const prev = process.env.SORFTIME_APPROVE_CREDITS;
  delete process.env.SORFTIME_APPROVE_CREDITS;
  try {
    const {summary} = await runHeartbeat(['--recheck'], {items});
    assert.deepEqual(calls, [], '没授权就一次都不能发');
    assert.equal(summary.estimate.recheck, estimateCredits(BIG + 2, {platform: 'amazon', floor: true}));
    assert.equal(summary.refused.length, 1);
    assert.match(summary.refused[0], new RegExp(`超过请示线 ${CREDIT_APPROVAL_LIMIT}`));
    assert.ok(!summary.steps.some((x) => x.name === '记分牌复查'));
    assert.equal(summary.failed, true);
  } finally {
    process.env.SORFTIME_APPROVE_CREDITS = prev;
  }
});

test('观察名单文件坏了：记分牌这步没成，退出码算失败；--recheck 也跟着不跑', async () => {
  const calls = fakeMcp(() => {
    throw new Error('不该发请求');
  });
  const {summary, lines, md} = await runHeartbeat(['--recheck'], {rawWatchText: '这不是 JSON{{'});
  assert.equal(summary.steps.find((x) => x.name === '记分牌')?.status, 'failed');
  assert.equal(summary.scoreboard, undefined);
  assert.equal(summary.failed, true);
  assert.ok(
    lines.some((l) => l.includes('观察名单读不懂')),
    lines.join('\n'),
  );
  assert.ok(
    lines.some((l) => l.includes('名单没读成')),
    '--recheck 不能在名单读不懂时瞎跑',
  );
  assert.ok(!summary.steps.some((x) => x.name === '记分牌复查'));
  assert.deepEqual(calls, []);
  assert.doesNotMatch(md, /undefined/);
});

test('旧版裸数组观察名单（12-12/12-13 根因）：兼容读取，记分牌这步算成功', async () => {
  const legacy = [item('B0AAAAAAAA'), item('B0BBBBBBBB', {platform: 'temu'})];
  const {summary, lines, md} = await runHeartbeat([], {rawWatchText: JSON.stringify(legacy)});
  const step = summary.steps.find((x) => x.name === '记分牌');
  assert.equal(step?.status, 'ok', JSON.stringify(summary.steps));
  assert.equal(summary.failed, false);
  assert.equal(summary.scoreboard?.registered, true);
  assert.equal(summary.scoreboard?.total, 2);
  assert.equal(summary.scoreboard?.legacyFormat, true);
  assert.ok(
    lines.some((l) => l.includes('旧版裸数组格式')),
    lines.join('\n'),
  );
  assert.ok(md.includes('观察名单 2 条'), md);
});

test('空观察名单文件：按还没登记处理，不算失败', async () => {
  const {summary, lines, md} = await runHeartbeat([], {rawWatchText: '  \n'});
  const step = summary.steps.find((x) => x.name === '记分牌');
  assert.equal(step?.status, 'ok', JSON.stringify(summary.steps));
  assert.equal(summary.failed, false);
  assert.equal(summary.scoreboard?.registered, false);
  assert.ok(
    lines.some((l) => l.includes('观察名单文件是空的')),
    lines.join('\n'),
  );
  assert.ok(md.includes('观察名单文件是空的'), md);
});

test('观察名单结构不对：明确给出先备份再重登记的修复步骤', async () => {
  const {summary, lines} = await runHeartbeat([], {rawWatchText: JSON.stringify({updatedAt: 'x'})});
  const step = summary.steps.find((x) => x.name === '记分牌');
  assert.equal(step?.status, 'failed');
  assert.equal(summary.failed, true);
  const out = lines.join('\n');
  assert.match(out, /结构不对/);
  assert.match(out, /先备份该文件，再跑 node selection-engine\/audit\/track-picks\.mjs --baseline/);
});
