// leads-pipeline.test.mjs — 出清单之后的一条命令：并清单 → 登记记分牌 → 图落盘 → 看图盖章 →（可选）深挖 → 汇总。
// 全程离线：问模型的函数、下载函数、深挖的子进程全是注入的假件，不碰网络、不碰 Sorftime、不碰本地模型；
// 观察名单和图都写进临时目录，真实的 out/audit/picks-watchlist.json 不动。
import './_offline.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setMaxListeners} from 'node:events';
import {main} from '../audit/leads-pipeline.mjs';
import {tempDir} from './_tmpdir.mjs';

// 这个文件一个用例就要起好几个临时目录（_tmpdir 每次往 process 挂一个 exit 监听器），不放宽会被 10 个的上限误报成内存泄漏
setMaxListeners(40, process);

const DAY = '2026-12-08';
const IMG = 'https://m.media-amazon.com/images/I/aaa.jpg';
const row = (id, title, extra = {}) => ({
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
  ...extra,
});
/** 建一轮假的 select 输出目录 */
const makeRun = (boardsRoot, name, rows, meta = {}) => {
  const dir = join(boardsRoot, DAY, name);
  mkdirSync(dir, {recursive: true});
  writeFileSync(
    join(dir, 'select.json'),
    JSON.stringify({meta: {seed: 's1', callsUsed: 5, day: DAY, platform: 'amazon', ...meta}, picklist: rows}),
  );
  return dir;
};
/** 注入件：问模型不跑（清单照样出、一条不并）、图是假下的、深挖不起子进程 */
const fakeJudge = () => async () => ({ok: false, errors: ['测试里不问本地模型'], available: false});
const fakeDownload = () => {
  const urls = [];
  const download = async (url, item) => {
    urls.push(url);
    return {ok: true, buf: Buffer.from(`jpg-${item.id}`)};
  };
  download.urls = urls;
  return download;
};
const fakeDive = () => {
  const calls = [];
  const runDive = async (args) => {
    calls.push(args);
    return {stdout: '深挖 1 条：判定 为正'};
  };
  runDive.calls = calls;
  return runDive;
};

const opts = (root, over = {}) => ({
  boardsRoot: join(root, 'boards'),
  watchFile: join(root, 'watch', 'picks-watchlist.json'),
  snapFile: join(root, 'watch', 'snaps.jsonl'),
  imagesRoots: [],
  judgeRun: fakeJudge(),
  download: fakeDownload(),
  runDive: fakeDive(),
  now: new Date('2026-12-08T21:00:00+08:00'),
  log: () => {},
  ...over,
});

const stepOf = (r, key) => r.summary.steps.find((s) => s.key === key);

test('一条命令走完：并清单 → 登记 → 图落盘 → 盖章前状态 → 汇总，退出码 0；每步都照实落在汇总里', async () => {
  const root = tempDir('pipeline-1-');
  const o = opts(root);
  makeRun(o.boardsRoot, 'select-run-a', [
    row('B0AAAAAAAA', 'Coat Hooks Heavy Duty, 6 Pack'),
    row('B0BBBBBBBB', 'Snuffle Mat for Dogs, Blue'),
  ]);
  const r = await main(['--day=' + DAY], o);
  assert.equal(r.code, 0);
  // 1) 清单三件套都在
  const dayDir = join(o.boardsRoot, DAY);
  for (const f of ['hidden-profit-picks.md', 'hidden-profit-picks.html', 'hidden-profit-picks.json'])
    assert.ok(existsSync(join(dayDir, f)), f);
  const picks = JSON.parse(readFileSync(join(dayDir, 'hidden-profit-picks.json'), 'utf8'));
  assert.equal(picks.leads.length, 2);
  // 2) 记分牌登记了（写进注入的观察名单，不是真实那份）
  const watch = JSON.parse(readFileSync(o.watchFile, 'utf8'));
  assert.deepEqual(watch.items.map((x) => x.asin).sort(), ['B0AAAAAAAA', 'B0BBBBBBBB']);
  assert.equal(
    watch.items.every((x) => x.baselineDay === DAY),
    true,
  );
  // 3) 图落盘了
  assert.equal(existsSync(join(dayDir, 'images', 'B0AAAAAAAA.jpg')), true);
  assert.ok(existsSync(join(dayDir, 'lead-images.html')));
  // 4) 没给 --reviewed：头部写"图还没人看过"
  const md = readFileSync(join(dayDir, 'hidden-profit-picks.md'), 'utf8');
  assert.match(md, /> 图还没人看过：/);
  assert.equal(picks.imageReview.reviewedAt, null);
  // 5) 深挖没给 --dive：跳过，退出码还是 0
  // 6) 汇总两件套都在，步骤顺序对（登记排在深挖前面）
  const sumMd = readFileSync(join(dayDir, 'leads-pipeline.md'), 'utf8');
  assert.match(sumMd, /# 线索管线（2026-12-08）/);
  assert.match(sumMd, /没重并|重并了/);
  assert.match(sumMd, /最早可复查日期：\*\*2026-12-15\*\*/, '基线 + 7 天');
  assert.match(sumMd, /track-picks\.mjs --check --before=2026-12-08/);
  const keys = r.summary.steps.map((s) => s.key);
  assert.deepEqual(keys, ['consolidate', 'baseline', 'images', 'review', 'dive']);
  assert.equal(r.summary.steps.find((s) => s.key === 'dive').status, 'skipped');
  assert.equal(r.summary.scoreboard.earliestCheckDay, '2026-12-15', '天数以 pick-scoreboard.mjs 的 MIN_DAYS 为准');
  assert.equal(r.summary.imageReview.reviewedAt, null);
  // 汇总 json 也在
  assert.ok(existsSync(join(dayDir, 'leads-pipeline.json')));
});

test('重跑：输入没变就不重并、不重下图；登记照做（同一个品只认最早的基线，added 为 0）', async () => {
  const root = tempDir('pipeline-2-');
  const o = opts(root);
  makeRun(o.boardsRoot, 'select-run-a', [row('B0AAAAAAAA', 'Coat Hooks Heavy Duty, 6 Pack')]);
  await main(['--day=' + DAY], o);
  const firstDownloadN = o.download.urls.length;
  const watchBefore = JSON.parse(readFileSync(o.watchFile, 'utf8'));
  const r = await main(['--day=' + DAY], o);
  assert.equal(r.code, 0);
  assert.equal(stepOf(r, 'consolidate').status, 'skipped');
  assert.match(stepOf(r, 'consolidate').reason, /输入没变/);
  assert.equal(o.download.urls.length, firstDownloadN, '图没重下');
  assert.equal(stepOf(r, 'images').stats.kept, 1);
  assert.equal(stepOf(r, 'baseline').status, 'done');
  assert.equal(stepOf(r, 'baseline').added, 0, '都是老面孔，没有新登记');
  assert.equal(stepOf(r, 'baseline').total, watchBefore.items.length);
  // 基线没有被后来的登记改掉（越早越好）
  const watchAfter = JSON.parse(readFileSync(o.watchFile, 'utf8'));
  assert.equal(watchAfter.items[0].baselineDay, watchBefore.items[0].baselineDay);
});

test('改了输入就重并（--force 也行）；重并会把上一次的章洗掉，照实写回"还没人看过"', async () => {
  const root = tempDir('pipeline-3-');
  const o = opts(root);
  const runDir = makeRun(o.boardsRoot, 'select-run-a', [row('B0AAAAAAAA', 'Coat Hooks Heavy Duty, 6 Pack')]);
  await main(['--day=' + DAY, '--reviewed'], o);
  const dayDir = join(o.boardsRoot, DAY);
  assert.match(readFileSync(join(dayDir, 'hidden-profit-picks.md'), 'utf8'), /图已看过/);
  // 改输入：往 select.json 里再放一个品
  const rep = JSON.parse(readFileSync(join(runDir, 'select.json'), 'utf8'));
  rep.picklist.push(row('B0BBBBBBBB', 'Snuffle Mat for Dogs, Blue'));
  writeFileSync(join(runDir, 'select.json'), JSON.stringify(rep));
  const r = await main(['--day=' + DAY], o);
  assert.equal(r.code, 0);
  assert.equal(stepOf(r, 'consolidate').status, 'done', '输入变了要重并');
  assert.equal(JSON.parse(readFileSync(join(dayDir, 'hidden-profit-picks.json'), 'utf8')).leads.length, 2);
  const md = readFileSync(join(dayDir, 'hidden-profit-picks.md'), 'utf8');
  assert.match(md, /图还没人看过/, '清单重出过，章没了，得重新看图');
});

test('--force：输入没变也重并', async () => {
  const root = tempDir('pipeline-4-');
  const o = opts(root);
  makeRun(o.boardsRoot, 'select-run-a', [row('B0AAAAAAAA', 'Coat Hooks Heavy Duty, 6 Pack')]);
  await main(['--day=' + DAY], o);
  const r = await main(['--day=' + DAY, '--force'], o);
  assert.equal(stepOf(r, 'consolidate').status, 'done');
});

test('--dry：只打印计划，盘上一个新文件都不落', async () => {
  const root = tempDir('pipeline-5-');
  const o = opts(root);
  makeRun(o.boardsRoot, 'select-run-a', [row('B0AAAAAAAA', 'Coat Hooks Heavy Duty, 6 Pack')]);
  const logs = [];
  const r = await main(['--day=' + DAY, '--dry'], {...o, log: (m) => logs.push(m)});
  assert.equal(r.code, 0);
  assert.equal(r.dry, true);
  assert.equal(r.needConsolidate, true);
  const dayDir = join(o.boardsRoot, DAY);
  assert.equal(existsSync(join(dayDir, 'hidden-profit-picks.json')), false);
  assert.equal(existsSync(o.watchFile), false);
  assert.equal(existsSync(join(dayDir, 'leads-pipeline.json')), false);
  assert.ok(logs.join('\n').includes('计划'));
  // 清单已在时的 --dry：会说"不会重并"
  const o2 = opts(root);
  await main(['--day=' + DAY], o2);
  const logs2 = [];
  const r2 = await main(['--day=' + DAY, '--dry'], {...o2, log: (m) => logs2.push(m)});
  assert.equal(r2.needConsolidate, false);
  assert.ok(logs2.join('\n').includes('不会——当天的输入没变'));
});

test('--dive=N：亚马逊的清单会深挖（挑的规矩和 dive-leads 一样：不带提醒的先、月销高的先）；登记先于深挖', async () => {
  const root = tempDir('pipeline-6-');
  const o = opts(root);
  makeRun(o.boardsRoot, 'select-run-a', [
    row('B0AAAAAAAA', 'Coat Hooks Heavy Duty, 6 Pack', {salesMonthly: 100, adHeavy: true}),
    row('B0BBBBBBBB', 'Snuffle Mat for Dogs, Blue', {salesMonthly: 500}),
    row('B0CCCCCCCC', 'Garden Hose Holder Wall Mount', {salesMonthly: 900}),
  ]);
  let watchExisted = null;
  const diveCalls = [];
  o.runDive = async (args) => {
    diveCalls.push(args);
    watchExisted = existsSync(o.watchFile);
    return {stdout: '判定 为正'};
  };
  const r = await main(['--day=' + DAY, '--dive=2'], o);
  assert.equal(r.code, 0);
  const dive = stepOf(r, 'dive');
  assert.equal(dive.status, 'done');
  assert.deepEqual(dive.ids, ['B0CCCCCCCC', 'B0BBBBBBBB'], '不带提醒的先、月销高的先；挂了广告提醒的靠后');
  const args = diveCalls[0];
  assert.match(args[0], /dive-leads\.mjs$/);
  assert.ok(args.some((a) => a.startsWith('--picks=')));
  assert.ok(args.includes('--pick=2'));
  assert.equal(watchExisted, true, '登记排在深挖前面');
});

test('--dive 且清单是别的平台：五个平台的线索都能深挖（2026-12-09），平台由 dive-leads 按线索自己带的定；同一个平台的清单用 --pick', async () => {
  const root = tempDir('pipeline-7-');
  const o = opts(root);
  makeRun(
    o.boardsRoot,
    'select-run-a',
    [row('1234567890', '硅胶冷冻盒带盖 两个装', {image: 'https://img.example.com/a.jpg'})],
    {platform: 'temu'},
  );
  const r = await main(['--day=' + DAY, '--dive=3'], o);
  assert.equal(r.code, 0);
  const dive = stepOf(r, 'dive');
  assert.equal(dive.status, 'done', JSON.stringify(dive));
  assert.deepEqual(dive.ids, ['1234567890']);
  assert.ok(
    o.runDive.calls[0].some((a) => a === '--pick=1'),
    '全是记了平台的线索：用 --pick，平台由 dive-leads 按线索自己带的定',
  );
});

test('混合平台：五个平台的线索都挑；有一条没记平台的才按 --ids 点名、跳过它并写明', async () => {
  const root = tempDir('pipeline-8-');
  const o = opts(root);
  makeRun(o.boardsRoot, 'select-run-a', [row('B0AAAAAAAA', 'Coat Hooks Heavy Duty, 6 Pack', {salesMonthly: 900})], {
    platform: 'amazon',
  });
  makeRun(
    o.boardsRoot,
    'select-run-b',
    [row('9876543210', '硅胶冷冻盒带盖 两个装', {image: 'https://img.example.com/b.jpg'})],
    {platform: 'walmart'},
  );
  const r = await main(['--day=' + DAY, '--dive=5'], o);
  assert.equal(r.code, 0);
  const dive = stepOf(r, 'dive');
  assert.equal(dive.status, 'done');
  assert.deepEqual(dive.ids, ['B0AAAAAAAA', '9876543210'], '亚马逊和沃尔玛的都挑（不带提醒的先、月销高的先）');
  assert.ok(
    o.runDive.calls[0].some((a) => a === '--pick=2'),
    '都记了平台就用 --pick',
  );
});

test('并清单失败（这天没有 select 输出）：退出码 1，登记和图都不做', async () => {
  const root = tempDir('pipeline-9-');
  const o = opts(root);
  const logs = [];
  const r = await main(['--day=' + DAY], {...o, log: (m) => logs.push(m)});
  assert.equal(r.code, 1);
  assert.equal(existsSync(o.watchFile), false, '登记没做');
  assert.ok(logs.join('\n').includes('没有 select 输出目录'));
  // --runs 指到一个空地方：并清单这步在汇总里记 failed（照实报）
  const root2 = tempDir('pipeline-9b');
  const o2 = opts(root2);
  const r2 = await main(['--day=' + DAY, '--runs=' + join(root2, 'nowhere')], o2);
  assert.equal(r2.code, 1);
  assert.equal(r2.summary.steps.find((s) => s.key === 'consolidate').status, 'failed');
  assert.equal(r2.summary.steps.find((s) => s.key === 'baseline').status, 'skipped');
  const root3 = tempDir('pipeline-9c');
  const o3 = opts(root3);
  const emptyDir = join(root3, 'select-empty');
  mkdirSync(emptyDir, {recursive: true});
  const r3 = await main(['--day=' + DAY, '--runs=' + emptyDir], o3);
  assert.equal(r3.code, 1);
  const con = r3.summary.steps.find((s) => s.key === 'consolidate');
  assert.equal(con.status, 'failed');
  assert.equal(r3.summary.steps.find((s) => s.key === 'baseline').status, 'skipped');
});

test('登记失败（观察名单写不进）：退出码 1，图照下、汇总照写', async () => {
  const root = tempDir('pipeline-10');
  const o = opts(root);
  makeRun(o.boardsRoot, 'select-run-a', [row('B0AAAAAAAA', 'Coat Hooks Heavy Duty, 6 Pack')]);
  mkdirSync(o.watchFile, {recursive: true}); // 占住观察名单的路径：写文件必炸
  const r = await main(['--day=' + DAY], o);
  assert.equal(r.code, 1);
  const base = r.summary.steps.find((s) => s.key === 'baseline');
  assert.equal(base.status, 'failed');
  assert.equal(r.summary.steps.find((s) => s.key === 'images').status, 'done', '图不因为登记失败而不下');
  assert.equal(r.summary.steps.find((s) => s.key === 'dive').status, 'skipped');
});

test('--reviewed：盖了章写进 json 和 md 头部；没盖章的汇总写"图还没人看过"和盖章命令', async () => {
  const root = tempDir('pipeline-11');
  const o = opts(root);
  makeRun(o.boardsRoot, 'select-run-a', [row('B0AAAAAAAA', 'Coat Hooks Heavy Duty, 6 Pack')]);
  await main(['--day=' + DAY], o);
  const r = await main(['--day=' + DAY, '--reviewed'], o);
  assert.equal(r.code, 0);
  const dayDir = join(o.boardsRoot, DAY);
  const md = readFileSync(join(dayDir, 'hidden-profit-picks.md'), 'utf8');
  assert.match(md, /> 图已看过：\d{4}-\d{2}-\d{2}T/);
  assert.equal(
    JSON.parse(readFileSync(join(dayDir, 'hidden-profit-picks.json'), 'utf8')).imageReview.reviewedAt != null,
    true,
  );
  assert.equal(r.summary.imageReview.reviewedAt != null, true);
  assert.doesNotMatch(readFileSync(join(dayDir, 'leads-pipeline.md'), 'utf8'), /图还没人看过/);
  // 没盖章的那次汇总：有盖章命令
  const before = readFileSync(join(dayDir, 'leads-pipeline.json'), 'utf8');
  assert.ok(before.includes('--reviewed'), '接下来那节里给得出盖章命令');
});

test('--help：出用法，退出码 0', async () => {
  const logs = [];
  const r = await main(['--help'], {log: (m) => logs.push(m)});
  assert.equal(r.code, 0);
  assert.match(logs.join('\n'), /--dive=N/);
  assert.match(logs.join('\n'), /--reviewed/);
});

test('--day 格式不对：拒绝，退出码 1；--dive 没给数或给了 0：当没给，不炸', async () => {
  const root = tempDir('pipeline-12');
  const o = opts(root);
  const r = await main(['--day=20261208'], o);
  assert.equal(r.code, 1);
  makeRun(o.boardsRoot, 'select-run-a', [row('B0AAAAAAAA', 'Coat Hooks Heavy Duty, 6 Pack')]);
  const logs = [];
  const r2 = await main(['--day=' + DAY, '--dive'], {...o, log: (m) => logs.push(m)});
  assert.equal(r2.code, 0);
  assert.equal(r2.summary.steps.find((s) => s.key === 'dive').status, 'skipped');
  assert.ok(logs.join('\n').includes('要给条数'));
  const logs3 = [];
  const r3 = await main(['--day=' + DAY, '--dive=0', '--force'], {...o, log: (m) => logs3.push(m)});
  assert.equal(r3.code, 0);
  assert.equal(r3.summary.steps.find((s) => s.key === 'dive').status, 'skipped');
  assert.ok(logs3.join('\n').includes('正整数'));
});

test('自检轮（select --selfcheck 落的目录）不并进清单：自动扫目录时跳过并写明；--runs 点名了才按点名的算', async () => {
  const root = tempDir('pipeline-13-');
  const o = opts(root);
  // 自检轮里也放一个品：并进去就是拿自检样例充数
  makeRun(o.boardsRoot, 'select-selfcheck', [row('B0SELFCHK1', '自检样例，不是真选的品')], {selfcheck: true});
  makeRun(o.boardsRoot, 'select-run-a', [row('B0AAAAAAAA', 'Coat Hooks Heavy Duty, 6 Pack')]);
  const logs = [];
  const r = await main(['--day=' + DAY], {...o, log: (m) => logs.push(m)});
  assert.equal(r.code, 0);
  assert.ok(logs.join('\n').includes('跳过自检轮'), '日志里写明跳过了');
  assert.ok(logs.join('\n').includes('select-selfcheck'));
  assert.deepEqual(r.summary.steps.find((s) => s.key === 'consolidate').inputs, ['select-run-a']);
  const picks = JSON.parse(readFileSync(join(o.boardsRoot, DAY, 'hidden-profit-picks.json'), 'utf8'));
  assert.equal(picks.leads.length, 1);
  assert.equal(
    picks.leads.some((x) => x.asin === 'B0SELFCHK1' || x.id === 'B0SELFCHK1'),
    false,
    '自检样例没进清单',
  );
  const watch = JSON.parse(readFileSync(o.watchFile, 'utf8'));
  assert.deepEqual(watch.items.map((x) => x.asin).sort(), ['B0AAAAAAAA'], '自检样例也没登记进观察名单');

  // 只有自检轮的一天：等于这天没有真选品可并
  const root2 = tempDir('pipeline-14-');
  const o2 = opts(root2);
  makeRun(o2.boardsRoot, 'select-selfcheck', [row('B0SELFCHK1', '自检样例，不是真选的品')], {selfcheck: true});
  const logs2 = [];
  const r2 = await main(['--day=' + DAY], {...o2, log: (m) => logs2.push(m)});
  assert.equal(r2.code, 1);
  assert.ok(logs2.join('\n').includes('没有 select 输出目录可并'));

  // --runs 点名了就按点名的算（点名是人的决定，不替人滤）
  const root3 = tempDir('pipeline-15-');
  const o3 = opts(root3);
  const named = makeRun(o3.boardsRoot, 'select-selfcheck', [row('B0SELFCHK1', '自检样例，不是真选的品')], {
    selfcheck: true,
  });
  const r3 = await main([`--day=${DAY}`, `--runs=${named}`], o3);
  assert.equal(r3.code, 0);
  assert.deepEqual(r3.summary.steps.find((s) => s.key === 'consolidate').inputs, ['select-selfcheck']);
});

test('盖了章之后再跑（没给 --reviewed、清单没重并）：章留着，汇总不写回"还没人看过"；别的平台的清单"接下来"也给深挖命令', async () => {
  const root = tempDir('pipeline-16-');
  const o = opts(root);
  makeRun(
    o.boardsRoot,
    'select-run-a',
    [row('18744320905', 'TAIMASI 3-Tier Foldable Metal Shelf', {image: 'https://i5.walmartimages.com/seo/a.jpg'})],
    {platform: 'walmart'},
  );
  await main(['--day=' + DAY, '--reviewed'], o);
  const dayDir = join(o.boardsRoot, DAY);
  const stamped = JSON.parse(readFileSync(join(dayDir, 'hidden-profit-picks.json'), 'utf8')).imageReview.reviewedAt;
  assert.ok(stamped);
  // 再跑一遍、没带 --reviewed：真跑时这里把汇总写回了"还没人看过"，和清单头部对不上
  const r = await main(['--day=' + DAY], o);
  assert.equal(r.code, 0);
  assert.equal(r.summary.steps.find((s) => s.key === 'review').kept, true);
  assert.equal(r.summary.imageReview.reviewedAt, stamped, '原章留着');
  const sumMd = readFileSync(join(dayDir, 'leads-pipeline.md'), 'utf8');
  assert.match(sumMd, /已盖章 /);
  assert.doesNotMatch(sumMd, /图还没人看过/);
  // 沃尔玛的清单：线索记了平台，五个平台都能深挖（2026-12-09），"接下来"里照给深挖命令
  assert.match(sumMd, /dive-leads\.mjs/);
  assert.doesNotMatch(sumMd, /深挖现在做不了/);
  // 重并之后章就该没了（新清单得重新看）
  const r3 = await main(['--day=' + DAY, '--force'], o);
  assert.equal(r3.summary.imageReview.reviewedAt, null);
  assert.match(readFileSync(join(dayDir, 'leads-pipeline.md'), 'utf8'), /图还没人看过/);
});

test('清单不许悄悄变短：某一轮的输出被盖掉 / 删了，重并时那一轮出的线索照上一份清单留着、带说明；记分牌不重复登记（2026-12-08）', async () => {
  const root = tempDir('pipeline-carry-');
  const o = opts(root);
  const shelf = makeRun(
    o.boardsRoot,
    'select-walmart-a',
    [row('18744320905', 'TAIMASI 3-Tier Foldable Metal Shelf with Wheels', {sources: ['sales']})],
    {platform: 'walmart'},
  );
  makeRun(
    o.boardsRoot,
    'select-walmart-b',
    [row('17344168860', 'RIZZARI 4L Automatic Pet Waterer', {sources: ['sales']})],
    {platform: 'walmart'},
  );
  const r1 = await main([`--day=${DAY}`], o);
  assert.equal(r1.code, 0);
  const dayDir = join(o.boardsRoot, DAY);
  const picksOf = () => JSON.parse(readFileSync(join(dayDir, 'hidden-profit-picks.json'), 'utf8'));
  assert.deepEqual(
    picksOf()
      .leads.map((x) => x.id)
      .sort(),
    ['17344168860', '18744320905'],
  );
  assert.deepEqual(picksOf().stats.carried, {leads: 0, backups: 0, crowded: 0}, '第一次并，没有可沿用的');
  // 层板那一轮的输出被盖掉了（目录里没有它的 select.json 了）
  rmSync(shelf, {recursive: true, force: true});
  const r2 = await main([`--day=${DAY}`], o);
  assert.equal(r2.code, 0);
  assert.equal(stepOf(r2, 'consolidate').status, 'done', '输入变了要重并');
  const after = picksOf();
  assert.deepEqual(after.leads.map((x) => x.id).sort(), ['17344168860', '18744320905'], '层板那条照上一份清单留着');
  const kept = after.leads.find((x) => x.id === '18744320905');
  assert.equal(kept.carried, true);
  assert.ok(
    kept.hints.some((h) => String(h).includes('沿用上一份清单')),
    JSON.stringify(kept.hints),
  );
  assert.deepEqual(after.stats.carried, {leads: 1, backups: 0, crowded: 0});
  assert.deepEqual(r2.summary.counts.carried, {leads: 1, backups: 0, crowded: 0}, '汇总统计数里带着');
  assert.match(readFileSync(join(dayDir, 'hidden-profit-picks.md'), 'utf8'), /\*\*有 1 条沿用上一份的记录\*\*/);
  assert.match(readFileSync(join(dayDir, 'hidden-profit-picks.html'), 'utf8'), /沿用上一份的记录/);
  assert.match(readFileSync(join(dayDir, 'leads-pipeline.md'), 'utf8'), /其中 1 条沿用上一份的记录/);
  // 记分牌：同一个品只认最早那次，不重复登记
  const watch = JSON.parse(readFileSync(o.watchFile, 'utf8'));
  assert.equal(watch.items.length, 2);
  // 沿用来的那条照样进图墙
  assert.ok(existsSync(join(dayDir, 'images', '18744320905.jpg')));
  // 再跑一次（输入没变）：不重并，清单原样
  const r3 = await main([`--day=${DAY}`], o);
  assert.equal(stepOf(r3, 'consolidate').status, 'skipped');
  assert.deepEqual(
    picksOf()
      .leads.map((x) => x.id)
      .sort(),
    ['17344168860', '18744320905'],
  );
});

test('--restore：上一份清单里也没有了（清单重并过、json 也没了），照记分牌今天的登记把掉出去的线索找回来，带说明；图用之前下到本地的那张', async () => {
  const root = tempDir('pipeline-restore-');
  const o = opts(root);
  const shelf = makeRun(
    o.boardsRoot,
    'select-walmart-a',
    [row('18744320905', 'TAIMASI 3-Tier Foldable Metal Shelf with Wheels', {sources: ['sales']})],
    {platform: 'walmart'},
  );
  makeRun(
    o.boardsRoot,
    'select-walmart-b',
    [row('17344168860', 'RIZZARI 4L Automatic Pet Waterer', {sources: ['sales']})],
    {platform: 'walmart'},
  );
  // 第一次：两条都在，登记进记分牌、图也下了
  assert.equal((await main([`--day=${DAY}`], o)).code, 0);
  const dayDir = join(o.boardsRoot, DAY);
  const picksOf = () => JSON.parse(readFileSync(join(dayDir, 'hidden-profit-picks.json'), 'utf8'));
  assert.deepEqual(
    picksOf()
      .leads.map((x) => x.id)
      .sort(),
    ['17344168860', '18744320905'],
  );
  // 那一轮被盖掉，清单也重并过、上一份清单 json 跟着没了（当天真实发生过的样子）
  rmSync(shelf, {recursive: true, force: true});
  rmSync(join(dayDir, 'hidden-profit-picks.json'), {force: true});
  assert.equal((await main([`--day=${DAY}`], o)).code, 0);
  assert.deepEqual(
    picksOf().leads.map((x) => x.id),
    ['17344168860'],
    '上一份清单没了：默认找不回来（各轮都在时清单变短多半是规则变了，不能乱找回）',
  );
  // --restore
  const dryLines = [];
  const dry = await main([`--day=${DAY}`, '--restore', '--dry'], {...o, log: (m) => dryLines.push(String(m))});
  assert.ok(
    dryLines.some((l) => l.includes('--restore：会从上一份清单 / 记分牌的登记里把掉出去的线索找回来')),
    dryLines.join(' | '),
  );
  assert.equal(dry.dry, true);
  const r = await main([`--day=${DAY}`, '--restore'], o);
  assert.equal(r.code, 0);
  assert.equal(stepOf(r, 'consolidate').status, 'done');
  const after = picksOf();
  assert.deepEqual(after.leads.map((x) => x.id).sort(), ['17344168860', '18744320905']);
  const w = after.leads.find((x) => x.id === '18744320905');
  assert.equal(w.carried, true);
  assert.equal(w.fromWatchlist, true);
  assert.ok(
    w.hints.some((h) => String(h).includes('沿用记分牌里的登记')),
    JSON.stringify(w.hints),
  );
  assert.equal(w.market, '（记分牌里没记类目）');
  assert.equal(w.price, 19.99, '照登记里存的数');
  assert.equal(w.sales, 300);
  assert.equal(w.image, null, '登记里没有图');
  assert.deepEqual(after.stats.carried, {leads: 1, backups: 0, crowded: 0});
  const md = readFileSync(join(dayDir, 'hidden-profit-picks.md'), 'utf8');
  assert.match(md, /另有 1 条是照记分牌登记找回来的（见过没见过没记）/);
  assert.match(md, /## 照记分牌登记找回来的线索（1 条）/);
  assert.match(readFileSync(join(dayDir, 'leads-pipeline.md'), 'utf8'), /其中 1 条沿用上一份的记录/);
  // 图：登记里没有图，用之前下到本地的那张，图墙上照样有，不算"没图"
  const imgs = stepOf(r, 'images');
  assert.equal(imgs.stats.missing, 0);
  assert.ok(imgs.stats.kept >= 1, JSON.stringify(imgs.stats));
  assert.match(readFileSync(join(dayDir, 'lead-images.html'), 'utf8'), /images\/18744320905\.jpg/);
  // 记分牌不重复登记
  assert.equal(JSON.parse(readFileSync(o.watchFile, 'utf8')).items.length, 2);
});

test('--image-similar / --buyer-questions / --brand-profile / --ai-report / --refresh：原样带给深挖那一步（只对亚马逊的线索生效，由 dive-leads 按平台加）；不带就不带', async () => {
  const mk = (name) => {
    const root = tempDir(name);
    const o = opts(root);
    makeRun(o.boardsRoot, 'select-run-a', [row('B0AAAAAAAA', 'Coat Hooks Heavy Duty, 6 Pack', {salesMonthly: 100})]);
    return o;
  };
  const withFlags = mk('pipeline-6b-');
  const r = await main(
    ['--day=' + DAY, '--dive=1', '--image-similar', '--buyer-questions', '--brand-profile', '--ai-report', '--refresh'],
    withFlags,
  );
  assert.equal(r.code, 0);
  assert.ok(withFlags.runDive.calls[0].includes('--image-similar'));
  assert.ok(withFlags.runDive.calls[0].includes('--buyer-questions'));
  for (const flag of ['--brand-profile', '--ai-report', '--refresh'])
    assert.ok(withFlags.runDive.calls[0].includes(flag), `${flag} 要带下去`);
  assert.ok(stepOf(r, 'dive').command.includes('--image-similar'), '照抄的命令里也要有');
  assert.ok(stepOf(r, 'dive').command.includes('--ai-report'), '照抄的命令里也要有');
  const plain = mk('pipeline-6c-');
  await main(['--day=' + DAY, '--dive=1'], plain);
  assert.ok(
    !plain.runDive.calls[0].some((a) =>
      ['--image-similar', '--buyer-questions', '--brand-profile', '--ai-report', '--refresh'].includes(a),
    ),
    '没带开关就不带下去',
  );
});
