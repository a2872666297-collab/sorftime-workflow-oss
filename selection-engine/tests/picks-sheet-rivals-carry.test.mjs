// picks-sheet-rivals-carry.test.mjs — 合并清单：按词找对手、跨平台清单表述、沿用上一份不悄悄变短
// 从 picks-sheet.test.mjs 拆出；共用夹具在 _picks-sheet-helpers.mjs，全程离线。
import './_offline.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {RIVAL_QUIET_HINT, applyRivals, buildSheet, renderHtml, renderMd, rivalText} from '../audit/picks-sheet.mjs';
import {tempDir} from './_tmpdir.mjs';
import {fakeJudge, makeRun, row} from './_picks-sheet-helpers.mjs';

test('按词找的对手：贴到卡片上、格子里写对手数 / 最高评论 / 新面孔卖得动；老人焊死的（老链接评论过千、新面孔卖得动不到 3 个）提醒里写一句、沉到这一档最后；挑不出词的不贴、写"没找"', async () => {
  const root = tempDir('sorftime-sheet-');
  const markets = [
    {nodeId: '1', name: 'Snuffle Mats', headroom: {pct: 41, tier: 'open'}},
    {nodeId: '2', name: 'Needlepoint Kits', headroom: {pct: 21.3, tier: 'workable'}},
  ];
  const r1 = makeRun(
    root,
    'run-1',
    '2026-12-07',
    [
      row('B0AAAAAAAA', 'Snuffle Mat for Dogs 17.7 x 17.7', {nodeId: '1', market: 'Snuffle Mats', salesMonthly: 900}), // 类目松，但对手老人焊死
      row('B0BBBBBBBB', 'Needlepoint Project Bag with Accessories', {nodeId: '2', market: 'Needlepoint Kits'}),
      row('B0CCCCCCCC', 'Backer Rod 1/4 Inch', {nodeId: '2', market: 'Needlepoint Kits'}),
    ],
    {},
    {markets},
  );
  const sheet = await buildSheet({dirs: [r1], dedupe: false});
  assert.deepEqual(
    sheet.leads.map((x) => x.id),
    ['B0AAAAAAAA', 'B0BBBBBBBB', 'B0CCCCCCCC'],
    '没找对手之前：类目余量松的排前面',
  );
  const n = applyRivals(sheet, {
    items: [
      {
        asin: 'B0AAAAAAAA',
        words: [{word: 'snuffle mat', volume: 40000, scanned: 20, onTarget: true}],
        scanned: 22,
        structure: {n: 22, maxReviews: 30393, fresh: 6, freshSelling: 2},
      },
      // 第二个词跑偏了（搜回来的是收纳箱）：局面的数只按对的那个词算，跑偏的词单独带着
      {
        asin: 'B0BBBBBBBB',
        words: [
          {word: 'needlepoint project bag', volume: 1900, scanned: 20, onTarget: true},
          {word: 'storage box', volume: 90000, scanned: 20, onTarget: false},
        ],
        offWords: ['storage box'],
        scanned: 30,
        structure: {n: 37, maxReviews: 4810, fresh: 20, freshSelling: 15},
      },
      {asin: 'B0CCCCCCCC', words: [], structure: {n: 0, maxReviews: null, fresh: 0, freshSelling: 0}}, // 挑不出词：不算找过
      {
        asin: 'B0ZZZZZZZZ',
        words: [{word: 'x', volume: 1}],
        structure: {n: 1, maxReviews: 1, fresh: 0, freshSelling: 0},
      }, // 不在清单里
    ],
  });
  assert.equal(n, 2, '只贴找成的');
  assert.deepEqual(
    sheet.leads.map((x) => x.id),
    ['B0BBBBBBBB', 'B0CCCCCCCC', 'B0AAAAAAAA'],
    '老人焊死的沉到最后，类目余量松也排在后面；其余照旧',
  );
  assert.deepEqual(sheet.leads[0].hints, []);
  assert.equal(sheet.leads[0].rivalHint, undefined);
  assert.deepEqual(
    sheet.leads[0].rivals,
    {
      n: 37,
      maxReviews: 4810,
      freshSelling: 15,
      scanned: 30,
      words: ['needlepoint project bag'],
      offWords: ['storage box'],
      judged: true,
    },
    '跑偏的词不算对手，单独带着',
  );
  assert.deepEqual(sheet.leads[2].hints, [RIVAL_QUIET_HINT]);
  assert.equal(sheet.leads[2].rivalHint, true);
  assert.equal(sheet.leads[1].rivals, undefined);
  assert.equal(rivalText(sheet.leads[2]), '22 个｜最高评论 30393｜新面孔卖得动 2');
  assert.equal(rivalText(sheet.leads[0]), '37 个｜最高评论 4810｜新面孔卖得动 15');
  assert.equal(rivalText(sheet.leads[1]), '没找');
  assert.equal(rivalText(null), '没找');
  assert.deepEqual(sheet.stats.rivals, {found: 2, withRivals: 2, quiet: 1});
  assert.equal(sheet.stats.clean, 2, '提醒里多了一句的不再算"不带提醒"');
  const md = renderMd(sheet);
  assert.match(md, /\*\*按词找过对手的有 2 条线索\*\*/);
  assert.match(md, /其中 1 条老人焊死（老链接评论过千、新面孔卖得动不到 3 个），排在各档最后、提醒里写明/);
  assert.match(md, /对手里新面孔卖得动多的、类目余量松的排前面，不带提醒的排前面；对手老人焊死的排在最后/);
  assert.match(md, /\| B0AAAAAAAA \| 没图 \| Snuffle Mats \| 41% 松 \| 22 个｜最高评论 30393｜新面孔卖得动 2 \|/);
  assert.match(md, /\| 按词找的对手里几乎没有新面孔卖得动 \|/);
  assert.match(
    md,
    /\| B0BBBBBBBB \| 没图 \| Needlepoint Kits \| 21\.3% 有缝 \| 37 个｜最高评论 4810｜新面孔卖得动 15 \|/,
  );
  assert.match(md, /\| B0CCCCCCCC \| 没图 \| Needlepoint Kits \| 21\.3% 有缝\* \| 没找 \|/);
  assert.match(md, /线是我们自己定的、没验证过，所以只排先后，不剔除/);
  const html = renderHtml(sheet);
  assert.match(html, /按词找过对手的 <b>2 条<\/b>（找到对手的 2 条），其中 <b>1 条老人焊死<\/b>/);
  assert.match(html, /<span class="tag rival quiet">对手 22 · 最高评论 30393 · 新面孔卖得动 2<\/span>/);
  assert.match(html, /<span class="tag rival">对手 37 · 最高评论 4810 · 新面孔卖得动 15<\/span>/);
  assert.equal((html.match(/class="tag rival/g) ?? []).length, 2, '没找的不贴');
  // 已经提醒过的再贴一遍不重复
  applyRivals(sheet, {
    items: [
      {asin: 'B0AAAAAAAA', words: [{word: 'snuffle mat'}], structure: {n: 22, maxReviews: 30393, freshSelling: 2}},
    ],
  });
  assert.deepEqual(sheet.leads.at(-1).hints, [RIVAL_QUIET_HINT]);
  // 对手数据后来重算了、这条变成了"词不对口"：重出清单时上一轮贴的提醒要摘掉，不能留着
  applyRivals(sheet, {
    items: [
      {
        asin: 'B0AAAAAAAA',
        words: [{word: 'snuffle mat', onTarget: false}],
        offWords: ['snuffle mat'],
        scanned: 22,
        structure: {n: 0, maxReviews: null, freshSelling: 0},
      },
    ],
  });
  const cleared = sheet.leads.find((x) => x.id === 'B0AAAAAAAA');
  assert.deepEqual(cleared.hints, []);
  assert.equal(cleared.rivalHint, undefined);
  assert.equal(sheet.stats.clean, 3);
  // 老链接评论没过千的不算焊死；新面孔卖得动刚好 3 个的也不算
  const s2 = {
    leads: [
      {id: 'A', hints: [], seen: '从没见过'},
      {id: 'B', hints: [], seen: '从没见过'},
      {id: 'C', hints: [], seen: '从没见过', sales: 500},
      {id: 'D', hints: [], seen: '从没见过', sales: 900},
    ],
    backups: [],
    stats: {},
  };
  applyRivals(s2, {
    items: [
      {asin: 'A', words: [{word: 'a'}], structure: {n: 5, maxReviews: 999, freshSelling: 0}},
      {asin: 'B', words: [{word: 'b'}], structure: {n: 5, maxReviews: 5000, freshSelling: 3}},
      // 搜的词全跑偏了、货名补搜也没搜到：没有对手，照实写，不编数
      {
        asin: 'C',
        words: [
          {word: 'c1', onTarget: false},
          {word: 'c2', onTarget: false},
        ],
        offWords: ['c1', 'c2'],
        scanned: 36,
        structure: {n: 0, maxReviews: null, freshSelling: 0},
      },
      // 本地模型没开：词没判对口，搜回来的都算对手，但写明没判
      {
        asin: 'D',
        words: [{word: 'd'}],
        scanned: 20,
        judge: 'none',
        structure: {n: 20, maxReviews: 12000, freshSelling: 9},
      },
    ],
  });
  assert.deepEqual(
    s2.leads.map((x) => x.hints),
    [[], [], [], []],
  );
  assert.deepEqual(s2.stats.rivals, {found: 4, withRivals: 3, quiet: 0});
  const byId = (id) => s2.leads.find((x) => x.id === id);
  assert.equal(rivalText(byId('C')), '词不对口（搜回 36 条，都不是它的对手）');
  assert.equal(byId('C').rivalHint, undefined, '没有对手就不提醒"老人焊死"');
  assert.deepEqual(
    [byId('C').rivals.words, byId('C').rivals.offWords, byId('C').rivals.freshSelling],
    [[], ['c1', 'c2'], null],
    '没找到对手：数是"不知道"，不写 0',
  );
  assert.equal(rivalText(byId('D')), '20 个｜最高评论 12000｜新面孔卖得动 9（词没判对口）');
  assert.deepEqual(
    s2.leads.map((x) => x.id),
    ['D', 'B', 'A', 'C'],
    '新面孔卖得动多的先；没找到对手的排最后（月销再高也往后）',
  );
  assert.equal(applyRivals({leads: [], backups: null, stats: {}}, null), 0);
});

test('清单里混着别的平台的品：编号不叫 ASIN，品来源那一行不打"不是隐赚榜"的警告（2026-12-08：Temu / 沃尔玛的清单也写着"按 ASIN 去重""来源不是隐赚榜"）', async () => {
  const {foreignTitle, idLabelOf, sourceLineOf} = await import('../audit/picks-sheet.mjs');
  assert.equal(idLabelOf({leads: [{id: 'B0AAAAAAAA', platform: 'amazon', index: true}]}), 'ASIN');
  assert.equal(idLabelOf({leads: [{id: '606547694435389', platform: 'temu', index: false}]}), '商品编号');
  assert.equal(
    idLabelOf({
      leads: [{id: 'B0AAAAAAAA', platform: 'amazon', index: true}],
      crowded: [{id: '606547694435389', platform: 'temu'}],
    }),
    '商品编号',
    '类目难进那组里有别的平台的品也算',
  );
  assert.equal(
    sourceLineOf([{id: 'B0AAAAAAAA', platform: 'amazon', index: true}]),
    '品全部来自隐赚指数榜（potential_product）。',
  );
  assert.equal(
    sourceLineOf([
      {id: '28814859521', platform: 'shopee', index: false},
      {id: '17344168860', platform: 'walmart', index: false},
    ]),
    '亚马逊的品全部来自隐赚榜；另有 2 条来自别的平台的类目畅销榜（那些平台没有隐赚榜）。',
  );
  assert.equal(
    sourceLineOf([
      {id: 'B0XXXXXXXX', platform: 'amazon', index: false},
      {id: '606547694435389', platform: 'temu', index: false},
    ]),
    '⚠️ 有 1 条的来源不是隐赚榜，单列在最后；另有 1 条来自别的平台的类目畅销榜（那些平台没有隐赚榜）。',
  );
  assert.equal(foreignTitle([{id: '606547694435389', platform: 'temu'}]), '别的平台的类目畅销榜（没有隐赚榜）');
  assert.equal(foreignTitle([{id: 'B0XXXXXXXX', platform: 'amazon'}]), '⚠️ 来源不是隐赚榜的');
  assert.equal(foreignTitle([{id: 'B0XXXXXXXX'}]), '⚠️ 来源不是隐赚榜的', '没记平台的按亚马逊算');

  // 渲染出来的清单真的换掉了
  const root = tempDir('sorftime-sheet-platform-');
  const temu = makeRun(
    root,
    'run-temu',
    '2026-12-08',
    [row('606547694435389', '2pcs Stainless Steel Mop Hook Rack', {sources: ['sales']})],
    {platform: 'temu'},
  );
  const sheet = await buildSheet({dirs: [temu], judgeRun: fakeJudge()});
  const md = renderMd(sheet, {image: false});
  assert.match(md, /按商品编号去重/);
  assert.match(md, /亚马逊的品全部来自隐赚榜；另有 1 条来自别的平台的类目畅销榜/);
  assert.match(md, /## 别的平台的类目畅销榜（没有隐赚榜）（1 条）/);
  assert.match(md, /\| 商品编号 \| 类目 \|/);
  assert.ok(
    !/ASIN/.test(md),
    `别的平台的清单里不该再出现 ASIN：\n${md
      .split('\n')
      .filter((l) => l.includes('ASIN'))
      .join('\n')}`,
  );
  assert.match(renderHtml(sheet), /按商品编号去重/);
  // 只有亚马逊的清单照旧
  const amz = makeRun(root, 'run-amz', '2026-12-08', [row('B0AAAAAAAA', 'Storage Boxes with Lids')], {
    platform: 'amazon',
  });
  const mdAmz = renderMd(await buildSheet({dirs: [amz], judgeRun: fakeJudge()}), {image: false});
  assert.match(mdAmz, /按ASIN去重/);
  assert.match(mdAmz, /品全部来自隐赚指数榜（potential_product）。/);
});

test('清单不许悄悄变短：上一份清单里有、这一份没有、又没被规则剔除的，带说明留下来（2026-12-08：当天四条沃尔玛层板线索随着被盖掉的那一轮从清单里掉了）', async () => {
  const {CARRIED_HINT, WATCHLIST_HINT, carryOver, runsLost} = await import('../audit/picks-sheet.mjs');
  // 各轮都在、没换过 → false；少了一轮 / 同一个目录里换了一轮（种子或调用数变了）→ true
  assert.equal(
    runsLost(
      [
        {name: 'a', seed: 's1', calls: 5},
        {name: 'b', seed: 's1', calls: 5},
      ],
      [
        {name: 'a', seed: 's1', calls: 5},
        {name: 'b', seed: 's1', calls: 5},
      ],
    ),
    false,
  );
  assert.equal(
    runsLost(
      [{name: 'a', seed: 's1', calls: 5}],
      [
        {name: 'a', seed: 's1', calls: 5},
        {name: 'b', seed: 's1', calls: 5},
      ],
    ),
    true,
    '少了一轮',
  );
  assert.equal(
    runsLost([{name: 'a', seed: 's2', calls: 9}], [{name: 'a', seed: 's1', calls: 5}]),
    true,
    '同一个目录里重跑了一轮',
  );
  const card = (id, extra = {}) => ({id, platform: 'walmart', title: `${id} t`, hints: [], ...extra});
  // 纯函数：这一份有的排前面，沿用的接在后面；线索 / 类目难进 / 备胎三栏都沿用
  const prev = {leads: [card('A'), card('B'), card('C')], crowded: [card('D')], backups: [card('E')]};
  const out = carryOver({leads: [card('B')], dropped: [card('C')], dupes: [], cut: []}, prev);
  assert.deepEqual(
    out.leads.map((x) => x.id),
    ['B', 'A'],
  );
  assert.equal(out.leads[0].carried, undefined, '这一份自己有的不带沿用的标记');
  assert.equal(out.leads[1].carried, true);
  assert.deepEqual(out.leads[1].hints, [CARRIED_HINT], '带一句说明，所以不算"不带任何提醒"');
  assert.deepEqual(
    out.crowded.map((x) => x.id),
    ['D'],
  );
  assert.deepEqual(
    out.backups.map((x) => x.id),
    ['E'],
  );
  assert.deepEqual(out.carried, {leads: 1, backups: 1, crowded: 1});
  // C 在"中国卖家不碰"里（规则处置过）：不沿用
  assert.ok(!out.leads.some((x) => x.id === 'C'));
  // 并进了别的条（同种货）、被剔除的：都不沿用
  assert.equal(
    carryOver({leads: [card('A')], dupes: [card('B', {dup: {of: 'A'}})]}, {leads: [card('A'), card('B')]}).carried
      .leads,
    0,
  );
  assert.equal(carryOver({leads: [card('A')], cut: [card('B')]}, {leads: [card('A'), card('B')]}).carried.leads, 0);
  // 同一个编号、不同平台的品：各算各的
  assert.deepEqual(
    carryOver({leads: [card('A', {platform: 'amazon'})]}, {leads: [card('A', {platform: 'walmart'})]}).leads.map(
      (c) => c.platform,
    ),
    ['amazon', 'walmart'],
  );
  // 老清单的卡片没记平台：只按编号算，这一份有了就不沿用
  assert.deepEqual(
    carryOver({leads: [card('A')]}, {leads: [card('A', {platform: null})]}).leads.map((c) => c.carried ?? false),
    [false],
  );
  // 上一份里已经是沿用来的：说明不重复加
  assert.deepEqual(carryOver({leads: []}, {leads: out.leads.filter((c) => c.carried)}).leads[0].hints, [CARRIED_HINT]);
  // 没有上一份 / 上一份形状不对：原样
  assert.deepEqual(
    carryOver({leads: [card('B')]}, null).leads.map((c) => c.id),
    ['B'],
  );
  assert.equal(carryOver({leads: [card('B')]}, {foo: 1}).carried.leads, 0);

  // 整条：某一轮的输出被盖掉以后重并
  const root = tempDir('sorftime-sheet-carry-');
  const lost = makeRun(
    root,
    'run-lost',
    '2026-12-08',
    [row('18744320905', 'TAIMASI 3-Tier Foldable Metal Shelf with Wheels', {sources: ['sales']})],
    {platform: 'walmart'},
  );
  const keptDir = makeRun(
    root,
    'run-kept',
    '2026-12-08',
    [row('17344168860', 'RIZZARI 4L Automatic Pet Waterer', {sources: ['sales']})],
    {platform: 'walmart'},
  );
  const first = await buildSheet({dirs: [lost, keptDir], judgeRun: fakeJudge()});
  assert.deepEqual(first.leads.map((x) => x.id).sort(), ['17344168860', '18744320905']);
  assert.equal(first.stats.carried.leads, 0);
  // 层板那一轮的输出没了（被盖掉 / 删了），又给了上一份清单：层板那条留下来
  const logs = [];
  const second = await buildSheet({
    dirs: [keptDir],
    judgeRun: fakeJudge(),
    previous: JSON.parse(JSON.stringify(first)),
    log: (m) => logs.push(String(m)),
  });
  assert.deepEqual(second.leads.map((x) => x.id).sort(), ['17344168860', '18744320905']);
  const keptCard = second.leads.find((x) => x.id === '18744320905');
  assert.equal(keptCard.carried, true);
  assert.equal(keptCard.title, 'TAIMASI 3-Tier Foldable Metal Shelf with Wheels', '照上一份清单原样留着');
  assert.equal(second.stats.carried.leads, 1);
  assert.equal(second.stats.clean, 1, '沿用来的那条带着说明，不算"不带任何提醒"');
  assert.equal(second.stats.bySeen['从没见过'], 2);
  assert.ok(
    logs.some((l) => l.includes('沿用上一份的记录 1 条')),
    logs.join('\n'),
  );
  const md = renderMd(second, {image: false});
  assert.match(md, /\*\*线索 2 条\*\*/);
  assert.match(md, /\*\*有 1 条沿用上一份的记录\*\*/);
  assert.match(md, /沿用上一份清单：来源那一轮的输出已经不在了，没被任何规则剔除/);
  assert.match(renderHtml(second), /沿用上一份的记录/);
  // previous 给函数也行（默认输出路径要到读完各轮、知道是哪天之后才定得下来）
  const third = await buildSheet({
    dirs: [keptDir],
    judgeRun: fakeJudge(),
    previous: (day) => (day === '2026-12-08' ? first : null),
  });
  assert.equal(third.stats.carried.leads, 1);
  // 不给上一份：照旧，清单就是会变短（所以并清单的入口自己会读上一份）
  assert.deepEqual(
    (await buildSheet({dirs: [keptDir], judgeRun: fakeJudge()})).leads.map((x) => x.id),
    ['17344168860'],
  );
  // 那一轮的输出回来了：按新的判，不再沿用
  const back = await buildSheet({dirs: [lost, keptDir], judgeRun: fakeJudge(), previous: first});
  assert.equal(back.stats.carried.leads, 0);
  assert.ok(back.leads.every((x) => !x.carried));
  assert.equal(back.stats.clean, 2);

  // 各轮都还在、没换过：清单变短是规则 / 判定变了，不沿用（同一天改了判据就得照新判据走）；--restore 才强行找回
  const firstJson = JSON.parse(JSON.stringify(first));
  const ruleChanged = {
    ...firstJson,
    leads: [
      ...firstJson.leads,
      {id: 'B0OLDLEAD', platform: 'amazon', title: 'Old Lead', hints: [], seen: '从没见过', index: true, seed: 's1'},
    ],
  };
  const rcLogs = [];
  const rc = await buildSheet({
    dirs: [lost, keptDir],
    judgeRun: fakeJudge(),
    previous: ruleChanged,
    log: (m) => rcLogs.push(String(m)),
  });
  assert.ok(!rc.leads.some((x) => x.id === 'B0OLDLEAD'), '各轮都在：上一份里多出来的那条不沿用');
  assert.ok(
    rcLogs.some((l) => l.includes('规则 / 判定变了，不沿用')),
    rcLogs.join('\n'),
  );
  assert.equal(rc.stats.carried.leads, 0);
  const rcRestored = await buildSheet({
    dirs: [lost, keptDir],
    judgeRun: fakeJudge(),
    previous: ruleChanged,
    restore: true,
  });
  assert.ok(
    rcRestored.leads.some((x) => x.id === 'B0OLDLEAD' && x.carried),
    '--restore：各轮也在，照上一份留着',
  );
  // 从记分牌登记里找回来的卡片（leads-pipeline 的 carriedPrevious 翻出来的）：提醒写"沿用记分牌里的登记"，单独一节、不混进"从没见过"
  const fromWatch = {
    leads: [
      {
        id: '18744320905',
        platform: 'walmart',
        title: 'TAIMASI 3-Tier Foldable Metal Shelf with Wheels',
        market: '（记分牌里没记类目）',
        price: 36.99,
        sales: 400,
        reviews: 80,
        hints: [],
        seen: '没记',
        index: false,
        seed: '?',
        image: null,
        fromWatchlist: true,
      },
    ],
  };
  const ws = await buildSheet({dirs: [keptDir], judgeRun: fakeJudge(), previous: fromWatch, restore: true});
  const w = ws.leads.find((x) => x.id === '18744320905');
  assert.equal(w.carried, true);
  assert.deepEqual(w.hints, [WATCHLIST_HINT]);
  assert.equal(ws.stats.bySeen['从没见过'], 1, '照登记找回来的不混进"从没见过"');
  assert.equal(
    ws.stats.images.without,
    (await buildSheet({dirs: [keptDir], judgeRun: fakeJudge()})).stats.images.without + 1,
    '登记里没有图：多出来的这条记进"没图"，图那一步用之前下到本地的那张',
  );
  const wmd = renderMd(ws, {image: false});
  assert.match(wmd, /另有 1 条是照记分牌登记找回来的（见过没见过没记）/);
  assert.match(wmd, /## 照记分牌登记找回来的线索（1 条）/);
  assert.match(wmd, /沿用记分牌里的登记/);
  assert.ok(!wmd.includes('| 18744320905 | ? |'), '类目写"记分牌里没记类目"，不写问号');
  assert.match(renderHtml(ws), /照记分牌登记找回来的线索/);

  // 并清单的入口自己读上一份：同一份输出路径并第二次，少了的那一轮的线索不掉
  const {main: consolidateMain} = await import('../audit/consolidate-picks.mjs');
  const outMd = join(root, 'sheet', 'hidden-profit-picks.md');
  const clog = [];
  const r1 = await consolidateMain([`--out=${outMd}`, lost, keptDir], {
    log: (m) => clog.push(String(m)),
    judgeRun: fakeJudge(),
    imagesRoots: [],
  });
  assert.equal(r1.ok, true);
  const r2 = await consolidateMain([`--out=${outMd}`, keptDir], {
    log: (m) => clog.push(String(m)),
    judgeRun: fakeJudge(),
    imagesRoots: [],
  });
  assert.equal(r2.ok, true);
  const onDisk = JSON.parse(readFileSync(join(root, 'sheet', 'hidden-profit-picks.json'), 'utf8'));
  assert.deepEqual(onDisk.leads.map((x) => x.id).sort(), ['17344168860', '18744320905']);
  assert.equal(onDisk.stats.carried.leads, 1);
  assert.ok(
    clog.some((l) => l.includes('沿用上一份的记录 1 条')),
    clog.join('\n'),
  );
  // 上一份清单坏了：读不了就不沿用，照样出清单，说一声
  writeFileSync(join(root, 'sheet', 'hidden-profit-picks.json'), '{坏掉的 json');
  const r3 = await consolidateMain([`--out=${outMd}`, keptDir], {
    log: (m) => clog.push(String(m)),
    judgeRun: fakeJudge(),
    imagesRoots: [],
  });
  assert.equal(r3.ok, true);
  assert.ok(
    clog.some((l) => l.includes('上一份清单读不了')),
    clog.join('\n'),
  );
  assert.deepEqual(
    JSON.parse(readFileSync(join(root, 'sheet', 'hidden-profit-picks.json'), 'utf8')).leads.map((x) => x.id),
    ['17344168860'],
  );
  // 同一个目录里重跑了一轮（种子变了）：算丢了一轮，那一轮原先出的线索照上一份留着（显式 --out 盖掉一轮就是这个样子）
  makeRun(root, 'run-kept', '2026-12-08', [row('17399999999', 'Some Other Product Entirely', {sources: ['sales']})], {
    platform: 'walmart',
    seed: 's2',
  });
  const rp = await consolidateMain([`--out=${outMd}`, keptDir], {
    log: () => {},
    judgeRun: fakeJudge(),
    imagesRoots: [],
  });
  assert.equal(rp.ok, true);
  assert.deepEqual(rp.sheet.leads.map((x) => x.id).sort(), ['17344168860', '17399999999']);
  assert.equal(rp.sheet.leads.find((x) => x.id === '17344168860').carried, true);
});
