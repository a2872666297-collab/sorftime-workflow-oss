// pick-scoreboard.test.mjs — 选品记分牌：观察名单怎么建、复查怎么算、三组怎么比、命令行怎么跑。全程离线（接口是假的、文件写进临时目录）
// 2026-12-11 修：以前只写 `import './_offline.mjs'` 这个副作用、从没调 offlineEnv()，
// 留痕落到了仓库根目录（清了留痕之后实测冒出 5 条假 product_detail）。_offline-now 保证环境先就位。
import './_offline-now.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fakeMcp} from './_offline.mjs';
import {startRun} from '../platforms/core/budget.mjs';
import {
  CROWDED_GROUP,
  checkable,
  compareLine,
  diffItem,
  groupStats,
  median,
  mergeWatchlist,
  priceCut,
  renderScoreboard,
  reviewsFast,
  salesMove,
  scoreboard,
  watchItemsFromPicks,
  watchItemsOf,
  watchlistEnvelope,
  wilson,
} from '../audit/pick-scoreboard.mjs';
import {CROWDED_LABEL} from '../audit/picks-sheet.mjs';
import {main} from '../audit/track-picks.mjs';
import {tempDir} from './_tmpdir.mjs';

const picks = {
  day: '2026-11-20',
  leads: [
    {id: 'B0AAAAAAAA', title: 'a', price: 20, sales: 100, reviews: 40},
    {id: 'B0CCCCCCCC', title: 'c', price: 20, sales: 100, reviews: 40},
    // 别的平台也有十位纯数字的编号，长得像 ASIN：得靠平台认，不能拿去查亚马逊详情
    {id: '5123483181', title: 't', platform: 'tiktok', price: 20, sales: 100, reviews: 40},
  ],
  backups: [{id: 'B0BBBBBBBB', title: 'b', price: 20, sales: 100, reviews: 40}],
  dupes: [{id: 'B0DDDDDDDD', title: 'd', price: 20, sales: 100, reviews: 40, was: '备胎'}],
  dropped: [{id: 'B0EEEEEEEE', title: 'e', price: 20, sales: 100, reviews: 40}],
  cut: [{id: 'B0FFFFFFFF', title: 'f', price: 20, sales: 100, reviews: 40}],
  // 过了初筛、但所在类目评论不多的品分不到量：单列一组，以后和线索组比
  crowded: [{id: 'B0HHHHHHHH', title: 'h', price: 20, sales: 100, reviews: 40, headroom: {pct: 15, tier: 'tight'}}],
};

test('观察名单：线索 / 备胎 / 不碰（摘出去的和剔除的都算不碰）/ 类目难进 各就各位；同一种货并掉的按它原来的身份算；带着类目余量的档位', () => {
  assert.equal(CROWDED_GROUP, CROWDED_LABEL, '记分牌里的组名要和清单里的叫法一致');
  const items = watchItemsFromPicks(picks);
  assert.deepEqual(
    items.map((x) => [x.asin, x.group]),
    [
      ['B0AAAAAAAA', '线索'],
      ['B0CCCCCCCC', '线索'],
      ['5123483181', '线索'],
      ['B0BBBBBBBB', '备胎'],
      ['B0HHHHHHHH', '类目难进'],
      ['B0DDDDDDDD', '备胎'],
      ['B0EEEEEEEE', '不碰'],
      ['B0FFFFFFFF', '不碰'],
    ],
  );
  assert.equal(items[0].baselineDay, '2026-11-20');
  assert.equal(items[2].platform, 'tiktok');
  assert.equal(items[4].headroomTier, 'tight');
  assert.equal(items[0].headroomTier, null);
  const mergedAway = watchItemsFromPicks({...picks, dupes: [{id: 'B0IIIIIIII', title: 'i', was: '类目难进'}]});
  assert.equal(mergedAway.find((x) => x.asin === 'B0IIIIIIII').group, '类目难进');
  assert.deepEqual(watchItemsFromPicks(null), []);
});

test('哪个品能复查：清单里记了平台的只认亚马逊；没记平台的老清单按那几轮 select.json 补，补不上的只认 B0 开头的编号', () => {
  const byRun = watchItemsFromPicks(
    {
      day: '2026-11-20',
      leads: [
        {id: '5123483181', title: 't'},
        {id: '0345453743', title: '书'},
        {id: 'B0GGGGGGGG', title: 'g'},
      ],
    },
    {
      platforms: new Map([
        ['5123483181', 'walmart'],
        ['0345453743', 'amazon'],
      ]),
    },
  );
  assert.deepEqual(
    byRun.map((x) => [x.asin, x.platform]),
    [
      ['5123483181', 'walmart'],
      ['0345453743', 'amazon'],
      ['B0GGGGGGGG', null],
    ],
  );
  assert.equal(checkable({asin: '5123483181', platform: 'walmart'}), false);
  assert.equal(checkable({asin: '5123483181', platform: 'tiktok'}), false);
  assert.equal(checkable({asin: '0345453743', platform: 'amazon'}), true);
  assert.equal(checkable({asin: 'B0AAAAAAAA', platform: null}), true);
  assert.equal(checkable({asin: '5123483181', platform: null}), false);
  assert.equal(checkable({asin: '601104418958077', platform: null}), false);
});

test('并进观察名单：同一个 ASIN 只认最早的那次基线和组别，后来的不覆盖；同一天出现的取后一条；原来缺的平台补上', () => {
  const merged = mergeWatchlist(
    [
      {asin: 'B0AAAAAAAA', group: '线索', baselineDay: '2026-11-20', title: '', platform: 'amazon'},
      {asin: 'B0BBBBBBBB', group: '备胎', baselineDay: '2026-11-20', title: 'b', platform: null},
    ],
    [
      {asin: 'B0AAAAAAAA', group: '不碰', baselineDay: '2026-12-01', title: '后来被摘了'},
      {asin: 'B0AAAAAAAA', group: '线索', baselineDay: '2026-11-20', title: 'a'},
      {asin: 'B0BBBBBBBB', group: '备胎', baselineDay: '2026-11-20', title: 'b', platform: 'tiktok'},
      {asin: 'B0ZZZZZZZZ', group: '线索', baselineDay: '2026-12-01', title: 'z'},
    ],
  );
  const by = new Map(merged.map((x) => [x.asin, x]));
  assert.equal(by.get('B0AAAAAAAA').group, '线索');
  assert.equal(by.get('B0AAAAAAAA').title, 'a');
  assert.equal(by.get('B0AAAAAAAA').platform, 'amazon');
  assert.equal(by.get('B0BBBBBBBB').platform, 'tiktok');
  assert.equal(by.get('B0ZZZZZZZZ').baselineDay, '2026-12-01');
  assert.equal(merged.length, 3);
});

test('一次复查：月销 / 评论 / 售价的变化；接口答了但没给数算"链接没了"；没满比较期的不比', () => {
  const base = {baselineDay: '2026-11-20', sales: 100, reviews: 40, price: 20};
  const d = diffItem(base, {at: '2026-12-07', ok: true, sales: 150, reviews: 70, price: 17.99});
  assert.deepEqual(d, {days: 17, gone: false, salesPct: 50, reviewsAdded: 30, reviewsPct: 75, pricePct: -10.1});
  assert.equal(salesMove(d), '多了');
  assert.equal(reviewsFast(base, d), true);
  assert.equal(priceCut(d), true);
  assert.equal(salesMove({salesPct: -30}), '少了');
  assert.equal(salesMove({salesPct: 29.9}), '差不多');
  assert.equal(salesMove({salesPct: null}), '算不出');
  const gone = diffItem(base, {at: '2026-12-07', ok: false, missing: true});
  assert.equal(gone.gone, true);
  assert.equal(gone.salesPct, null);
  // 答是答了，但售价、月销、评论全是 0：等于没给数，不能读成"销量跌没了、降到 0 元"
  const empty = diffItem(base, {at: '2026-12-07', ok: true, sales: 0, reviews: 0, price: 0});
  assert.equal(empty.gone, true);
  assert.equal(empty.salesPct, null);
  // 评论少了要写成 -3，不能写成 +-3
  const fewerSnap = {asin: 'B0AAAAAAAA', at: '2026-12-07', ok: true, sales: 100, reviews: 37, price: 20};
  const sb = scoreboard([{...base, asin: 'B0AAAAAAAA', group: '线索', platform: 'amazon'}], [fewerSnap]);
  assert.equal(sb.rows[0].d.reviewsAdded, -3);
  assert.match(renderScoreboard(sb.byGroup, sb.rows, {day: '2026-12-07'}), /40 → 37（-3）/);
});

test('比例带区间、中位数不算 null；样本小的时候区间就是很宽', () => {
  assert.deepEqual(wilson(8, 10), [49, 94.3]);
  assert.deepEqual(wilson(0, 0), [null, null]);
  assert.equal(median([3, 1, null, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([null]), null);
});

test('一组的数：没满比较期的单列；链接没了的不算进涨跌；涨跌按 30% 线数', () => {
  const b = (asin, over = {}) => ({
    asin,
    group: '线索',
    baselineDay: '2026-11-20',
    sales: 100,
    reviews: 40,
    price: 20,
    ...over,
  });
  const rows = [
    {base: b('A'), now: {at: '2026-12-07', ok: true, sales: 150, reviews: 45, price: 20}},
    {base: b('B'), now: {at: '2026-12-07', ok: true, sales: 60, reviews: 41, price: 20}},
    {base: b('C'), now: {at: '2026-12-07', ok: true, sales: 110, reviews: 70, price: 15}},
    {base: b('D'), now: {at: '2026-12-07', ok: false, missing: true}},
    {base: b('E'), now: {at: '2026-11-22', ok: true, sales: 999, reviews: 999, price: 1}},
    {base: b('F'), now: null},
  ];
  const s = groupStats(rows);
  assert.equal(s.registered, 6);
  assert.equal(s.compared, 4);
  assert.equal(s.tooFresh, 1);
  assert.equal(s.gone, 1);
  assert.equal(s.alive, 3);
  assert.equal(s.up, 1);
  assert.equal(s.down, 1);
  assert.equal(s.flat, 1);
  assert.equal(s.upPct, 33.3);
  assert.equal(s.medianSalesPct, 10);
  assert.equal(s.reviewsFast, 1);
  assert.equal(s.priceCut, 1);
});

test('三组怎么比：两组都有满比较期的才比；区间重叠就说"还在噪声里"，不重叠才说站得住（还要看样本）', () => {
  const id = (c) => `B0${c.repeat(8)}`;
  const row = (base, now) => ({base, now});
  const lead = (asin, sales) =>
    row(
      {asin: id(asin), group: '线索', baselineDay: '2026-11-01', sales: 100, reviews: 10, price: 20},
      {at: '2026-12-07', ok: true, sales, reviews: 12, price: 20, asin: id(asin)},
    );
  const drop = (asin, sales) =>
    row(
      {asin: id(asin), group: '不碰', baselineDay: '2026-11-01', sales: 100, reviews: 10, price: 20},
      {at: '2026-12-07', ok: true, sales, reviews: 12, price: 20, asin: id(asin)},
    );
  const noise = scoreboard(
    [lead('A', 150).base, lead('B', 60).base, drop('C', 150).base, drop('D', 50).base],
    [lead('A', 150).now, lead('B', 60).now, drop('C', 150).now, drop('D', 50).now],
  );
  assert.match(compareLine(noise.byGroup), /线索组里月销涨了三成以上的占 50%/);
  assert.match(compareLine(noise.byGroup), /区间重叠：这个差别还在噪声里/);
  const clear = scoreboard(
    ['A', 'B', 'C', 'D', 'E', 'F']
      .map((c) => lead(c, 150).base)
      .concat(['G', 'H', 'I', 'J', 'K', 'L'].map((c) => drop(c, 100).base)),
    ['A', 'B', 'C', 'D', 'E', 'F']
      .map((c) => lead(c, 200).now)
      .concat(['G', 'H', 'I', 'J', 'K', 'L'].map((c) => drop(c, 60).now)),
  );
  assert.match(compareLine(clear.byGroup), /区间不重叠/);
  assert.match(compareLine({}), /都还没有满比较期的品/);
});

test('记分牌：调用失败的快照不算数（接着用上一次的），接口没给数的才算链接没了', () => {
  const watch = [{asin: 'B0AAAAAAAA', group: '线索', baselineDay: '2026-11-20', sales: 100, reviews: 40, price: 20}];
  const sb = scoreboard(watch, [
    {asin: 'B0AAAAAAAA', at: '2026-12-01', ok: true, sales: 120, reviews: 44, price: 20},
    {asin: 'B0AAAAAAAA', at: '2026-12-07', ok: false, error: 'HTTP 500'},
  ]);
  assert.equal(sb.byGroup['线索'].compared, 1);
  assert.equal(sb.byGroup['线索'].gone, 0);
  assert.equal(sb.rows[0].d.salesPct, 20);
  const gone = scoreboard(watch, [{asin: 'B0AAAAAAAA', at: '2026-12-07', ok: false, missing: true}]);
  assert.equal(gone.byGroup['线索'].gone, 1);
});

test('命令行：登记 → 用假接口复查 → 出记分牌；没登记就查会明说；--report 不取数', async () => {
  const root = tempDir('sorftime-score-');
  const watchFile = join(root, 'watchlist.json');
  const snapFile = join(root, 'snaps.jsonl');
  const picksFile = join(root, 'picks.json');
  writeFileSync(picksFile, JSON.stringify(picks));
  const quiet = () => {};
  // 没登记就查
  const none = await main(['--check'], {watchFile, snapFile, log: quiet});
  assert.equal(none.ok, false);
  // 登记
  const base = await main([`--baseline=${picksFile}`], {watchFile, snapFile, log: quiet});
  assert.equal(base.ok, true);
  assert.equal(base.total, 8);
  // 复查：真的适配器 + 假的 MCP（只登记了 product_detail，调了别的工具测试就挂）。别的平台的那 1 个不查
  const calls = fakeMcp((tool, args) => {
    if (tool !== 'product_detail') return undefined;
    if (args.asin === 'B0FFFFFFFF') return {data: {}};
    return {
      data: {
        asin: args.asin,
        price: 19.99,
        monthly_sales_volume: args.asin === 'B0AAAAAAAA' ? 150 : 100,
        review_count: 44,
      },
    };
  });
  const lines = [];
  startRun({label: 'score-test', maxCalls: 10});
  const check = await main(['--check', '--groups=线索,不碰'], {
    watchFile,
    snapFile,
    cacheRoot: join(root, 'cache'),
    boardsDir: join(root, 'boards'),
    now: new Date('2026-12-07T12:00:00Z'),
    log: (l) => lines.push(String(l)),
  });
  assert.equal(check.ok, true);
  assert.equal(calls.length, 4, '线索 2 个 + 不碰 2 个，备胎没点名不查，别的平台的不查');
  assert.ok(!calls.some((c) => c.args.asin === '5123483181'));
  assert.ok(lines.some((l) => /跳过 1 个：不是亚马逊的品/.test(l)));
  assert.ok(calls.every((c) => c.tool === 'product_detail' && c.args.amz_site === 'US'));
  assert.equal(check.byGroup['线索'].up, 1);
  assert.equal(check.byGroup['线索'].registered, 2);
  assert.equal(check.byGroup['不碰'].gone, 1);
  assert.equal(check.byGroup['备胎'].registered, 2);
  const snaps = readFileSync(snapFile, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(snaps.length, 4);
  assert.equal(snaps.filter((s) => s.missing).length, 1);
  assert.ok(existsSync(check.report));
  const report = readFileSync(check.report, 'utf8');
  assert.match(report, /# 选品记分牌/);
  assert.match(report, /亚马逊的 7 个品/);
  assert.match(report, /最近一次复查 2026-12-07，4 次详情调用。另有 1 个别的平台的品没算：复查现在只查亚马逊。/);
  assert.match(report, /\| 线索 \| 2 \| 2 \| 0 \| 50%/);
  assert.match(report, /\| 类目难进 \| 1 \| 0 \| 0 \|/);
  assert.doesNotMatch(report, /5123483181/);
  // 只重出记分牌，不再取数；表头的次数还是最近那一轮的
  const before = calls.length;
  await main(['--report'], {
    watchFile,
    snapFile,
    boardsDir: join(root, 'boards'),
    now: new Date('2026-12-07T12:00:00Z'),
    log: quiet,
  });
  assert.equal(calls.length, before);
  assert.match(readFileSync(check.report, 'utf8'), /最近一次复查 2026-12-07，4 次详情调用/);
  // 类目难进那一组点名才查；查到了就和线索组比一句
  const crowd = await main(['--check', '--groups=类目难进'], {
    watchFile,
    snapFile,
    cacheRoot: join(root, 'cache'),
    boardsDir: join(root, 'boards'),
    now: new Date('2026-12-07T12:00:00Z'),
    log: quiet,
  });
  assert.equal(calls.length, before + 1);
  assert.equal(crowd.byGroup[CROWDED_GROUP].compared, 1);
  const after = readFileSync(check.report, 'utf8');
  assert.match(after, /线索组里月销涨了三成以上的占 50%[^\n]*，类目难进组占 0%/);
});

test('观察名单信封：统一 {updatedAt, items}，早期裸数组读得回来（2026-12-14）', () => {
  const items = [{asin: 'B0AAAAAAAA', group: '线索', platform: 'amazon', title: 'a', baselineDay: '2026-12-11'}];
  const text = watchlistEnvelope(items, {at: new Date('2026-12-14T00:00:00Z')});
  const parsed = JSON.parse(text);
  assert.deepEqual(
    Object.keys(parsed),
    ['updatedAt', 'items'],
    '信封只有 updatedAt 和 items 两栏，和 track-picks 写的一样',
  );
  assert.equal(parsed.updatedAt, '2026-12-14T00:00:00.000Z');
  assert.deepEqual(parsed.items, items);
  assert.ok(text.endsWith('\n'));
  assert.deepEqual(watchItemsOf(parsed), items);
  // 12-11~12-12 blueocean 直接写出的裸数组：读得回来，写回时迁成信封，不能当成空名单把老条目丢掉
  assert.deepEqual(watchItemsOf(items), items);
  assert.equal(watchItemsOf({updatedAt: 'x'}), null);
  assert.equal(watchItemsOf(null), null);
});

test('--baseline 读得懂旧裸数组文件，写回信封格式、旧条目一条不丢（2026-12-14 蓝海覆盖事件）', async () => {
  const root = tempDir('score-legacy-');
  const watchFile = join(root, 'picks-watchlist.json');
  const old = [{asin: 'B0OLDOLD00', group: '线索', platform: 'amazon', title: '老条目', baselineDay: '2026-12-11'}];
  writeFileSync(watchFile, JSON.stringify(old, null, 1));
  const picksFile = join(root, 'picks.json');
  writeFileSync(
    picksFile,
    JSON.stringify({
      day: '2026-12-14',
      leads: [{id: 'B0NEWNEW00', platform: 'amazon', title: '新条目', price: 20, sales: 100, reviews: 10}],
    }),
  );
  const quiet = () => {};
  const r = await main([`--baseline=${picksFile}`], {
    watchFile,
    snapFile: join(root, 'snaps.jsonl'),
    now: new Date('2026-12-14T00:00:00Z'),
    log: quiet,
  });
  assert.equal(r.ok, true);
  const saved = JSON.parse(readFileSync(watchFile, 'utf8'));
  assert.equal(Array.isArray(saved), false, '写回去必须是信封，不能再是裸数组');
  assert.ok(Array.isArray(saved.items));
  const asins = saved.items.map((x) => x.asin);
  assert.ok(asins.includes('B0OLDOLD00'), '旧条目不能在写回时丢掉');
  assert.ok(asins.includes('B0NEWNEW00'), '新登记的条目要在');
});
