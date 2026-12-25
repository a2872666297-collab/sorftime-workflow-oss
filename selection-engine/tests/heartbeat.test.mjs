// heartbeat.test.mjs — 心跳：一条命令跑完每天该做的事。全程离线（假的 MCP 端点 + 临时目录），不发真实请求、不花额度。
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, utimesSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {offlineEnv, fakeMcp, fixture} from './_offline.mjs';

const tmp = offlineEnv();
const here = (rel) => fileURLToPath(new URL(`../${rel}`, import.meta.url));
const {appendSnapshot} = await import('../programs/brief/store.mjs');
const {DAILY_TARGETS, HEARTBEAT_PLATFORMS, STALE_AFTER_DAYS, collectEstimate, heartbeat, snapshotFreshness} =
  await import('../programs/heartbeat.mjs');
const {platformSpec} = await import('../programs/brief/platforms.mjs');
const {CREDIT_APPROVAL_LIMIT} = await import('../platforms/core/budget.mjs');

const DAY = '2026-12-08';
// 时钟钉在这一天（2026-12-09 修）：测试里的断言都按 DAY 写，以前没把 now 传进去、走的是真实时钟，日子一翻就红
const NOW = new Date(`${DAY}T04:00:00Z`);
/**
 * 把心跳默认目标会用到的工具全部登记上真实回包夹具。
 * 必须登记全：假端点对没登记的工具会抛错，而 MCP 客户端一报错就落 CLI 兜底——离线测试就这么把真调用发到过线上
 * （2026-12-08，3 次）。现在 offlineEnv 另有一道闸拦着（cliCall 一律拒绝），这里登记全是为了让测试测的是"正常路"。
 */
const FIXTURES = {
  category_report: 'amazon.category_report.3744031',
  product_search: 'amazon.product_search.storage-organizer',
  keyword_detail: 'amazon.keyword_detail.storage-organizer',
  tiktok_category_search: 'tiktok.category_search.nail-art',
  tiktok_product_search: 'tiktok.product_search.nail-art',
  walmart_category_report_by_node_id: 'walmart.category_report.file-organizers',
  walmart_product_search_from_name: 'walmart.product_search.storage-organizer',
  shopee_category_request: 'shopee.category_request.11011338',
  shopee_product_search: 'shopee.product_search.water-bottles',
  shopee_category_trend: 'shopee.category_trend.water-bottles',
  temu_category_search: 'temu.category_search.kitchen-storage',
  temu_category_request: 'temu.category_request.1723',
};
const board = ({fail = []} = {}) => {
  const calls = [];
  fakeMcp((tool, args) => {
    calls.push({tool, args});
    if (fail.includes(tool)) throw new Error(`测试故意让 ${tool} 报错`);
    return FIXTURES[tool] ? fixture(FIXTURES[tool]) : undefined;
  });
  return calls;
};
const run = (argv, over = {}) => {
  const series = mkdtempSync(join(tmp, 'hb-series-'));
  const out = mkdtempSync(join(tmp, 'hb-out-'));
  const summaryDir = mkdtempSync(join(tmp, 'hb-summary-'));
  const watchDir = mkdtempSync(join(tmp, 'hb-watch-'));
  // 观察名单指到空的临时目录：不碰真实名单（那份在长，测试不该依赖它的当天状态），记分牌一节照走
  return heartbeat(['--series', series, '--out', out, ...argv], {
    summaryDir,
    watchFile: join(watchDir, 'watchlist.json'),
    snapFile: join(watchDir, 'snaps.jsonl'),
    now: NOW,
    backup: false,
    alert: false,
    retention: false,
    ...over,
    // 出清单默认指到空的临时 boards（2026-12-09）：不指的话它会去动仓库里真实的 out/boards——第一次写这条测试时就真动到了
    leads: {boardsRoot: mkdtempSync(join(tmp, 'hb-boards-')), ...(over.leads ?? {})},
  }).then((s) => ({
    ...s,
    series,
    out,
    summaryDir,
    watchDir,
    ...over,
    leads: s.leads,
    leadsOpts: over.leads,
    backup: s.backup,
    alert: s.alert,
    traceRetention: s.traceRetention,
  }));
};

test('心跳只盯需求侧五个平台，每个平台的默认目标都是仓库里实测过的', () => {
  assert.deepEqual([...HEARTBEAT_PLATFORMS], ['amazon', 'tiktok', 'walmart', 'shopee', 'temu']);
  for (const p of HEARTBEAT_PLATFORMS) assert.equal(platformSpec(p).live, true, `${p} 得能实采`);
  assert.deepEqual(DAILY_TARGETS.walmart.categories, ['1229749_7431192_3406177']);
  assert.deepEqual(DAILY_TARGETS.walmart.keywords, ['storage organizer'], 'Walmart 的商品只能按词搜');
  assert.deepEqual(
    DAILY_TARGETS.shopee.categories,
    ['11011300'],
    'Shopee 盯的是收纳（Storage），不是以前那个"水瓶保温杯"节点',
  );
  assert.deepEqual(DAILY_TARGETS.shopee.fields, ['markets', 'products']);
  assert.deepEqual(DAILY_TARGETS.temu.categories, ['1723']);
  // TikTok 只盯跨平台对照表用的那一个类目（类目 + 商品都采），不再一天采一整棵树
  assert.deepEqual(DAILY_TARGETS.tiktok.categories, ['852744']);
  assert.deepEqual(DAILY_TARGETS.tiktok.fields, ['markets', 'products']);
});

test('快照新鲜度：按"最新一份快照隔了几天"判，没采过的直接点名', () => {
  const series = mkdtempSync(join(tmp, 'fresh-'));
  appendSnapshot('walmart', 'products', [{id: 'p1', title: 't'}], '2026-12-01', {series, mode: 'live'});
  const f = snapshotFreshness({series, today: DAY, platforms: ['walmart', 'temu']});
  assert.deepEqual(
    f.map((x) => [x.platform, x.last, x.daysAgo, x.stale]),
    [
      ['walmart', '2026-12-01', 7, true],
      ['temu', null, null, true],
    ],
  );
  assert.equal(STALE_AFTER_DAYS, 2);
});

test('采集预估：每个平台"调用上限 × 跑前粗估单价"相加，回填另算', () => {
  assert.deepEqual(collectEstimate({platforms: HEARTBEAT_PLATFORMS, maxCalls: 40}), {
    collect: 400,
    backfill: 0,
    total: 400,
  });
  assert.equal(collectEstimate({platforms: HEARTBEAT_PLATFORMS, maxCalls: 40, backfillMax: 80}).backfill, 160);
  assert.equal(collectEstimate({platforms: [], maxCalls: 40}).total, 0);
});

test('默认档（不带开关）：只做不花钱的事，一次请求都不发；今天没有选品的输出时出清单那步跳过', async () => {
  const calls = board();
  const s = await run([]);
  assert.deepEqual(calls, [], '默认档不许发请求');
  assert.deepEqual(
    s.steps.map((x) => [x.name, x.status]),
    [
      ['知识库自检', 'ok'],
      ['快照新鲜度', 'ok'],
      ['记分牌', 'ok'],
      ['出清单', 'skip'],
      ['出日报', 'ok'],
    ],
  );
  assert.equal(s.failed, false);
  assert.equal(s.estimate.total, 0);
  assert.equal(s.freshness.length, 5);
  assert.ok(
    s.freshness.every((f) => f.stale),
    '空的快照仓库：五个平台都该点名"没在更新"',
  );
  assert.ok(s.knowledge.total > 0 && Array.isArray(s.knowledge.mustReview));
  assert.equal(s.scoreboard.registered, false, '没登记过观察名单：只提醒，不算失败');
  assert.ok(existsSync(join(s.summaryDir, `${s.day}.md`)) && existsSync(join(s.summaryDir, `${s.day}.json`)));
  const md = readFileSync(join(s.summaryDir, `${s.day}.md`), 'utf8');
  assert.match(md, /还没登记过观察名单/);
  assert.match(md, /没开（加 --collect \/ --backfill \/ --select \/ --recheck 才跑）/);
  assert.doesNotMatch(md, /undefined/);
});

test('--dry：花钱的步骤只登记不跑，预估照报', async () => {
  const calls = board();
  const s = await run(['--dry', '--collect', '--backfill', '--select=amazon']);
  assert.deepEqual(calls, []);
  assert.equal(s.steps.filter((x) => x.status === 'dry').length, 7, '五个平台采集 + 回填 + 选品');
  assert.equal(s.estimate.collect, 120, '默认每个平台最多 12 次 × 5 个平台 × 粗估单价 2：最坏的一天也在百来积分');
  assert.ok(s.estimate.backfill > 0);
  assert.equal(s.failed, false);
});

test('默认档还会做一份本地数据快照；备份失败会让心跳标红', async () => {
  const root = mkdtempSync(join(tmp, 'hb-backup-root-'));
  mkdirSync(join(root, 'demo_raw'), {recursive: true});
  writeFileSync(join(root, 'demo_raw', 'sample.jsonl'), '{"tool":"sample"}\n');
  const backupDir = mkdtempSync(join(tmp, 'hb-backup-dir-'));
  const s = await run([], {backup: {root, backupDir}});
  const step = s.steps.find((x) => x.name === '本地数据备份');
  assert.equal(step?.status, 'ok', JSON.stringify(s.steps));
  assert.equal(s.backup?.files, 1);
  assert.ok(existsSync(join(backupDir, 'snapshots', s.backup.snapshotId, 'manifest.json')));
  assert.equal(s.failed, false);

  const bad = await run([], {backup: {root, backupDir, keep: 0}});
  assert.equal(bad.steps.find((x) => x.name === '本地数据备份')?.status, 'failed');
  assert.equal(bad.failed, true);

  const dry = await run(['--dry'], {backup: {root, backupDir}});
  assert.equal(dry.steps.find((x) => x.name === '本地数据备份')?.status, 'dry');
  assert.equal(dry.failed, false);
});

test('上一份快照被静默改坏后，心跳会从源文件重抄新快照、标红并写明原因', async () => {
  const root = mkdtempSync(join(tmp, 'hb-backup-corrupt-root-'));
  mkdirSync(join(root, 'demo_raw'), {recursive: true});
  writeFileSync(join(root, 'demo_raw', 'sample.jsonl'), '{"tool":"sample"}\n');
  const backupDir = mkdtempSync(join(tmp, 'hb-backup-corrupt-dir-'));
  const {createBackup, listSnapshots, verifySnapshot} = await import('../audit/backup.mjs');
  const first = await createBackup({root, backupDir, now: NOW});
  const victim = join(backupDir, 'snapshots', first.snapshotId, 'files', 'demo_raw', 'sample.jsonl');
  const bytes = readFileSync(victim);
  bytes[0] ^= 1;
  writeFileSync(victim, bytes);

  const s = await run([], {backup: {root, backupDir}});
  const step = s.steps.find((x) => x.name === '本地数据备份');
  assert.equal(step?.status, 'failed', JSON.stringify(s.steps));
  assert.match(step.error, /上一份快照有 1 个文件哈希不符/);
  assert.equal(s.failed, true);
  const latest = listSnapshots(backupDir)[0];
  assert.notEqual(latest, first.snapshotId, '必须生成一份重抄后的新快照');
  assert.equal((await verifySnapshot({backupDir, snapshotId: latest})).ok, true);
  assert.match(readFileSync(join(s.summaryDir, `${s.day}.md`), 'utf8'), /上一份快照有 1 个文件哈希不符/);
});

test('心跳失败会发失败告警（webhook），送达结果写进汇总，台账不记地址', async () => {
  const root = mkdtempSync(join(tmp, 'hb-alert-root-'));
  mkdirSync(join(root, 'demo_raw'), {recursive: true});
  writeFileSync(join(root, 'demo_raw', 'sample.jsonl'), '{"tool":"sample"}\n');
  const backupDir = mkdtempSync(join(tmp, 'hb-alert-backup-'));
  const ledgerFile = join(mkdtempSync(join(tmp, 'hb-alert-ledger-')), 'alerts.jsonl');
  let seen = null;
  const fetchImpl = async (url, init) => {
    seen = {url: String(url), body: JSON.parse(String(init?.body))};
    return new Response('{"ok":true}', {status: 200, headers: {'content-type': 'application/json'}});
  };
  const s = await run([], {
    backup: {root, backupDir, keep: 0},
    alert: {
      webhook: 'https://alerts.example.invalid/hook?token=secret',
      format: 'slack',
      fetchImpl,
      ledgerFile,
    },
  });
  assert.equal(s.failed, true);
  assert.equal(s.alert?.delivered, true);
  assert.match(seen?.body?.text ?? '', /本地数据备份/);
  const ledger = readFileSync(ledgerFile, 'utf8');
  assert.match(ledger, /"delivered":true/);
  assert.ok(!ledger.includes('alerts.example.invalid'), '台账不能记录 webhook 地址');
  const md = readFileSync(join(s.summaryDir, `${s.day}.md`), 'utf8');
  assert.match(md, /失败告警：已发送/);
});

test('心跳默认清理超过 90 天的 trace；--dry 只登记，不删台账', async () => {
  const traceDir = mkdtempSync(join(tmp, 'hb-trace-'));
  const oldFile = join(traceDir, 'old.jsonl');
  const newFile = join(traceDir, 'new.jsonl');
  writeFileSync(oldFile, '{"event":"old"}\n');
  writeFileSync(newFile, '{"event":"new"}\n');
  const oldDate = new Date('2026-09-01T00:00:00Z');
  const newDate = new Date('2026-12-07T00:00:00Z');
  utimesSync(oldFile, oldDate, oldDate);
  utimesSync(newFile, newDate, newDate);
  const dry = await run(['--dry'], {retention: {traceDir, days: 90}});
  assert.equal(dry.steps.find((x) => x.name === '清理旧 trace')?.status, 'dry');
  assert.equal(existsSync(oldFile), true, '--dry 不能删文件');
  const s = await run([], {retention: {traceDir, days: 90}});
  assert.equal(s.steps.find((x) => x.name === '清理旧 trace')?.status, 'ok', JSON.stringify(s.steps));
  assert.deepEqual(s.traceRetention?.removed, ['old.jsonl']);
  assert.equal(existsSync(oldFile), false);
  assert.equal(existsSync(newFile), true);
});

test('预估超过请示线又没有明确授权：整段不跑，退出码算失败', async () => {
  const calls = board();
  // offlineEnv 为了让大上限的流程测试过预算闸，统一把"已批准"打开；这里测的就是"没批准"，先摘掉再还回去
  const prev = process.env.SORFTIME_APPROVE_CREDITS;
  delete process.env.SORFTIME_APPROVE_CREDITS;
  try {
    // 预估 ≈ 每个平台的调用上限 × 5 个平台 × 粗估单价 2：给到刚好超过硬线的次数
    const overMax = Math.floor(CREDIT_APPROVAL_LIMIT / 10) + 1;
    const s = await run([`--collect`, `--max=${overMax}`]);
    assert.deepEqual(calls, [], '没授权就一次都不能发');
    assert.ok(s.estimate.total > CREDIT_APPROVAL_LIMIT, `预估 ${s.estimate.total} 应超过硬线`);
    assert.equal(s.refused.length, 1);
    assert.match(s.refused[0], new RegExp(`超过请示线 ${CREDIT_APPROVAL_LIMIT}`));
    assert.equal(
      s.steps.some((x) => x.name.startsWith('采集')),
      false,
    );
    assert.equal(s.failed, true);
  } finally {
    process.env.SORFTIME_APPROVE_CREDITS = prev;
  }
});

test('--collect --platforms=walmart：按默认目标真去采（这里用夹具顶上），快照落到快照仓库', async () => {
  const calls = board();
  const s = await run(['--collect', '--platforms=walmart', '--max=3']);
  const step = s.steps.find((x) => x.name === '采集 Walmart');
  assert.equal(step?.status, 'ok', JSON.stringify(s.steps));
  assert.deepEqual(
    calls.map((c) => [c.tool, c.args]),
    [
      ['walmart_category_report_by_node_id', {node_id: '1229749_7431192_3406177'}],
      ['walmart_product_search_from_name', {name: 'storage organizer', page: 1}],
      ['walmart_product_search_from_name', {name: 'storage organizer', page: 2}],
    ],
  );
  assert.equal(existsSync(join(s.series, 'walmart', 'data', 'snapshots', DAY, 'products.jsonl')), true);
  assert.equal(s.failed, false);
});

test('五个平台按默认目标各采一遍（夹具顶上）：每一步都成，哪个工具都没漏登记', async () => {
  const calls = board();
  const s = await run(['--collect', '--max=8']);
  for (const label of ['Amazon', 'TikTok Shop', 'Walmart', 'Shopee', 'Temu']) {
    assert.equal(s.steps.find((x) => x.name === `采集 ${label}`)?.status, 'ok', JSON.stringify(s.steps));
  }
  assert.equal(s.failed, false);
  const tools = new Set(calls.map((c) => c.tool));
  for (const t of [
    'category_report',
    'product_search',
    'keyword_detail',
    'tiktok_category_search',
    'tiktok_product_search',
    'walmart_category_report_by_node_id',
    'walmart_product_search_from_name',
    'shopee_category_trend',
    'shopee_category_request',
    'temu_category_search',
    'temu_category_request',
  ]) {
    assert.ok(tools.has(t), `默认目标该调到 ${t}`);
  }
  assert.equal(tools.has('tiktok_category_tree'), false, '给了类目就不再拉整棵类目树');
  assert.deepEqual(calls.find((c) => c.tool === 'tiktok_category_search').args, {
    node_id: '852744',
    page: 1,
    site: 'US',
  });
  assert.deepEqual(calls.find((c) => c.tool === 'walmart_category_report_by_node_id').args, {
    node_id: '1229749_7431192_3406177',
  });
  assert.deepEqual(calls.find((c) => c.tool === 'temu_category_search').args, {site: 'US', node_id: '1723'});
  // 出日报排在采集之后（日报里才带得上今天的快照）；汇总里的新鲜度按"跑完之后"的状态算
  const names = s.steps.map((x) => x.name);
  assert.ok(names.indexOf('出日报') > names.lastIndexOf('采集 Temu'), '出日报要排在采集之后');
  assert.equal(s.steps.find((x) => x.name === '出日报')?.status, 'ok', JSON.stringify(s.steps));
  for (const p of ['amazon', 'tiktok', 'walmart', 'shopee', 'temu']) {
    const f = s.freshness.find((x) => x.platform === p);
    assert.deepEqual([f.last, f.daysAgo, f.stale], [DAY, 0, false], `${p} 刚采完，汇总里不该再点名"没在更新"`);
  }
});

test('一步失败不拖垮后面的步骤，但退出码算失败；不认识的平台直接拒', async () => {
  const calls = board({fail: ['temu_category_search']});
  const s = await run(['--collect', '--platforms=temu', '--max=2']);
  assert.ok(calls.some((c) => c.tool === 'temu_category_search'));
  assert.equal(s.steps.find((x) => x.name === '出日报')?.status, 'ok');
  await assert.rejects(run(['--collect', '--platforms=venus']), /不认识的平台：venus/);
  await assert.rejects(run(['--collect', '--max=-1']), /--max 要是 ≥ 0 的整数/);
});

test('帮助里给了系统定时任务照抄的命令，但程序自己不建定时任务', async () => {
  const src = readFileSync(here('programs/heartbeat.mjs'), 'utf8');
  // 帮助里那行在源码里是模板字符串：每个反斜杠写成两个
  assert.match(
    src,
    /schtasks \/Create .*\/TN SorftimeHeartbeat \/TR <仓库根目录>\\\\selection-engine\\\\programs\\\\heartbeat\.cmd/,
  );
  const helpLine = src.split('\n').find((l) => l.includes('schtasks /Create'));
  assert.ok(helpLine.includes('\\\\selection-engine\\\\programs\\\\heartbeat.cmd'), '照抄的命令要指向启动器的真实路径');
  assert.match(src, /0 9 \* \* \*/);
  assert.doesNotMatch(src, /child_process|execSync|spawn\(/, '不许在程序里替人注册定时任务');
  // 给任务计划程序用的启动器就在旁边：只做三件事（切到仓库根、保证日志目录在、跑心跳），参数原样透传
  const cmd = readFileSync(here('programs/heartbeat.cmd'), 'latin1');
  assert.match(cmd, /cd \/d "%~dp0\.\.\\\.\."/);
  assert.match(cmd, /node selection-engine\\programs\\heartbeat\.mjs --collect %\* >> out\\heartbeat\\task\.log 2>&1/);
  assert.doesNotMatch(cmd, /approve-credits|--select|--backfill/, '定时任务里不许带花钱的额外开关，也不许自带"已授权"');
  assert.ok(
    [...cmd].every((ch) => ch.codePointAt(0) < 0x80),
    '启动器必须纯 ASCII：cmd 按系统代码页读批处理，中文注释会把命令读乱',
  );
  mkdirSync(join(tmp, 'x'), {recursive: true});
});

// ---------------------------------------------------------------------------
// 出清单（2026-12-09）：今天有选品的输出，心跳就自己并清单 → 登记记分牌 → 下图，不用人再跑一条命令。0 积分。
// ---------------------------------------------------------------------------
const IMG = 'https://img.example.com/a.jpg';
const leadRow = (id, title) => ({
  id,
  title,
  brand: null,
  price: 19.99,
  salesMonthly: 300,
  reviewCount: 50,
  verdict: '可做',
  sources: ['index'],
  pending: [],
  image: IMG,
});
const putRun = (boardsRoot, name, meta = {}) => {
  const dir = join(boardsRoot, DAY, name);
  mkdirSync(dir, {recursive: true});
  writeFileSync(
    join(dir, 'select.json'),
    JSON.stringify({
      meta: {seed: 's1', callsUsed: 5, day: DAY, platform: 'amazon', ...meta},
      picklist: [leadRow('B0ABCDEFGHI', 'Coat Hooks Heavy Duty, 6 Pack')],
    }),
  );
  return dir;
};
const fakeLeads = (root) => ({
  boardsRoot: join(root, 'boards'),
  // 问模型不跑（清单照样出、一条不并）、图是假下的：这一步不许发任何请求
  judgeRun: async () => ({ok: false, errors: ['测试里不问本地模型'], available: false}),
  download: async (url, item) => ({ok: true, buf: Buffer.from(`jpg-${item.id}`)}),
});

test('今天有选品的输出 → 心跳自动出清单、登记进观察名单、下图；图没人看过就写"看完盖章"的命令', async () => {
  const calls = board();
  const root = mkdtempSync(join(tmp, 'hb-leads-'));
  try {
    putRun(join(root, 'boards'), 'select-amazon-a');
    // 两次心跳共用同一份观察名单（默认每次 run 都新建临时名单，测不了"同一个品只登记一次"）
    const shared = {
      leads: fakeLeads(root),
      watchFile: join(root, 'watch', 'watchlist.json'),
      snapFile: join(root, 'watch', 'snaps.jsonl'),
    };
    const s = await run([], shared);
    assert.deepEqual(calls, [], '出清单是 0 积分：一次请求都不许发');
    const st = s.steps.find((x) => x.name === '出清单');
    assert.equal(st?.status, 'ok', JSON.stringify(s.steps));
    assert.equal(s.leads?.counts?.leads, 1, JSON.stringify(s.leads?.counts));
    assert.equal(s.leads?.scoreboard?.added, 1, '线索要登记进观察名单');
    assert.equal(s.leads?.imageReview?.reviewedAt ?? null, null, '没人看图就不许有章');
    assert.ok(existsSync(join(root, 'boards', DAY, 'hidden-profit-picks.md')), '清单要落盘');
    assert.ok(existsSync(join(root, 'boards', DAY, 'images', 'B0ABCDEFGHI.jpg')), '图要下到本地');
    assert.match(s.leads.commands.review, /leads-pipeline.mjs --day=.* --reviewed/);
    const md = readFileSync(join(s.summaryDir, `${s.day}.md`), 'utf8');
    assert.ok(
      md
        .split('\n')
        .includes(
          '- 清单：1 条线索、0 条类目难进、0 条同类目备胎；登记进观察名单 1 条；图还没人看过——看完盖章：node selection-engine/audit/leads-pipeline.mjs --day=2026-12-08 --reviewed',
        ),
      md,
    );
    // 出清单排在出日报前面：日报那一节读的是各轮的 select.json，清单是同一天的交付物，先出清单再出日报
    const names = s.steps.map((x) => x.name);
    assert.ok(names.indexOf('出清单') < names.indexOf('出日报'), names.join(' / '));
    assert.equal(s.failed, false);
    // 同一天再跑一次：输入没变不重并，登记不重复（同一个品只认最早那次）
    const s2 = await run([], shared);
    assert.equal(s2.steps.find((x) => x.name === '出清单')?.status, 'ok');
    assert.equal(s2.leads?.scoreboard?.added, 0, JSON.stringify(s2.leads?.scoreboard));
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('出清单的开关：只有自检轮时跳过（自检不是真选品）；--no-leads 不做；--dry 不落盘', async () => {
  const root = mkdtempSync(join(tmp, 'hb-leads-off-'));
  try {
    putRun(join(root, 'boards'), 'select-selfcheck', {selfcheck: true});
    const a = await run([], {leads: fakeLeads(root)});
    assert.deepEqual([a.steps.find((x) => x.name === '出清单')?.status, a.failed], ['skip', false]);
    putRun(join(root, 'boards'), 'select-amazon-b');
    const b = await run(['--no-leads'], {leads: fakeLeads(root)});
    assert.ok(!b.steps.some((x) => x.name === '出清单'), JSON.stringify(b.steps));
    assert.ok(!existsSync(join(root, 'boards', DAY, 'hidden-profit-picks.md')), '--no-leads 不出清单');
    const c = await run(['--dry'], {leads: fakeLeads(root)});
    assert.ok(!c.steps.some((x) => x.name === '出清单'), '--dry 不出清单');
    assert.ok(!existsSync(join(root, 'boards', DAY, 'hidden-profit-picks.md')), '--dry 不落盘');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('采集有接口报错/没数据时步骤记失败，不再假装成功（F-015）', async () => {
  board({fail: ['temu_category_search']});
  const s = await run(['--collect', '--platforms=temu', '--max=8']);
  const step = s.steps.find((x) => x.name === '采集 Temu');
  assert.equal(step?.status, 'failed', JSON.stringify(s.steps));
  assert.match(step.error, /采集没有全部成功/);
  assert.equal(s.failed, true);
});

test('采集接口把“积分不足”当正文返回：立刻停下并记失败（F-015）', async () => {
  const calls = fakeMcp(() => '积分不足，请升级您的套餐');
  const s = await run(['--collect', '--platforms=temu', '--max=2']);
  const step = s.steps.find((x) => x.name === '采集 Temu');
  assert.equal(step?.status, 'failed', JSON.stringify(s.steps));
  assert.match(step.error, /积分不足|额度/);
  assert.equal(calls.length, 1, '账号额度用尽后不要继续重试别的目标');
  assert.equal(s.failed, true);
  assert.equal(s.freshness.find((x) => x.platform === 'temu').last, null, '当天没有快照');
});

test('没有配置 webhook：如实记未送达并落本地告警台账，给出人工巡检提示', async () => {
  const root = mkdtempSync(join(tmp, 'hb-alert-local-root-'));
  mkdirSync(join(root, 'demo_raw'), {recursive: true});
  writeFileSync(join(root, 'demo_raw', 'sample.jsonl'), '{"tool":"sample"}\n');
  const backupDir = mkdtempSync(join(tmp, 'hb-alert-local-backup-'));
  const ledgerFile = join(mkdtempSync(join(tmp, 'hb-alert-local-ledger-')), 'alerts.jsonl');
  const s = await run([], {
    backup: {root, backupDir, keep: 0},
    alert: {webhook: '', format: 'generic', ledgerFile},
  });
  assert.equal(s.failed, true);
  assert.equal(s.alert?.delivered, false, '没配 webhook 不能假称已送达');
  assert.equal(s.alert?.recorded, true, '必须落本地告警台账');
  assert.match(s.alert?.reason ?? '', /未配置/);
  assert.equal(s.alert?.ledgerFile, ledgerFile);
  assert.match(s.alert?.manualAction ?? '', /人工巡检/);
  const ledger = JSON.parse(readFileSync(ledgerFile, 'utf8').trim().split('\n').at(-1));
  assert.equal(ledger.delivered, false);
  assert.equal(ledger.webhookConfigured, false);
  assert.match(ledger.manualAction ?? '', /人工巡检/);
  const md = readFileSync(join(s.summaryDir, `${s.day}.md`), 'utf8');
  assert.match(md, /失败告警：未送达/);
  assert.match(md, /人工巡检/);
  assert.match(md, /完整错误日志：/);
});
