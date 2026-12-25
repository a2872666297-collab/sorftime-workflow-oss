// picks-sheet.test.mjs — 合并清单（带图、同一种货只留一条、线索不叫可做）和它的同种货判定，全程离线：
// 不连本地模型服务（问模型的函数换成假的）、不发 Sorftime 请求、文件都写进临时目录
import './_offline.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {mainImageOf} from '../programs/select/adapters/common.mjs';
import {briefProduct} from '../programs/select/report.mjs';
import {sameGoods, sameGoodsInput, taskNames} from '../local/tasks.mjs';
import {candidatePairs, groupSameGoods, judgeSameGoods, titleTokens} from '../audit/same-goods.mjs';
import {
  CROWDED_LABEL,
  LEAD_LABEL,
  applyDive,
  buildCards,
  buildSheet,
  collectMainImages,
  crowdedWhy,
  headroomText,
  isMainstream,
  renderHtml,
  renderMd,
  splitByRule,
  thumbUrl,
} from '../audit/picks-sheet.mjs';
import {tempDir} from './_tmpdir.mjs';
import {IMG, backupRow, fakeJudge, makeRun, row} from './_picks-sheet-helpers.mjs';

test('主图：亚马逊的行回包里叫 main_image（字符串或数组），photo 的老行为不变，别的地址不乱认', () => {
  assert.equal(mainImageOf({raw: {main_image: IMG}}), IMG);
  assert.equal(mainImageOf({raw: {main_image: ['not-a-url', IMG]}}), null, '数组里第一张不是网址就不认');
  assert.equal(mainImageOf({main_image: [IMG, 'https://x/y.jpg']}), IMG);
  assert.equal(mainImageOf({raw: {photo: ['https://x/p.jpg']}}), 'https://x/p.jpg');
  assert.equal(mainImageOf({imageUrl: IMG}), IMG);
  assert.equal(mainImageOf({raw: {title: '没有图'}}), null);
  assert.equal(mainImageOf(null), null);
});

test('清单行带出主图：榜上的行有图就透传，没有就是 null，不编', () => {
  const withImg = briefProduct({
    row: {
      id: 'B0AAAAAAAA',
      title: 'Coat Hooks',
      rank: 1,
      sources: ['index'],
      product: {raw: {asin: 'B0AAAAAAAA', main_image: IMG}},
    },
    verdict: '可做',
    index: 0,
    flags: {},
    pending: [],
    hard: [],
  });
  assert.equal(withImg.image, IMG);
  const noImg = briefProduct({
    row: {id: 'B0BBBBBBBB', title: 'Coat Hooks', rank: 1, sources: ['index']},
    verdict: '可做',
    index: 0,
    flags: {},
    pending: [],
    hard: [],
  });
  assert.equal(noImg.image, null);
});

test('词面找候选对：同一种货换几个字也能配上，不相干的配不上；牌子的词不算', () => {
  assert.deepEqual(titleTokens('BOF Heavy Duty Over The Door Hooks, Moving 6 Door Hooks for Towels', {brand: 'BOF'}), [
    'over',
    'door',
    'hook',
    'moving',
    'towel',
  ]);
  const list = [
    {id: 'A', title: '15.4" Snuffle Mat for Small Dogs Cats - Dog Sniff Mat Blue', brand: 'Kolldenn'},
    {id: 'B', title: 'Snuffle Mat for Dogs 17.7 x 17.7, Sniff Mat for Small Medium Dogs'},
    {id: 'C', title: 'Stainless Steel Garden Hose Holder, Heavy Duty'},
    {id: 'D', title: '2 Pack Garden Hose Holder - Heavy Duty Metal Hanger Wall Mount'},
    {id: 'E', title: 'Bamboo Kitchen Drawer Organizer, Set of 2, Nested'},
    {id: 'F', title: 'Wall Mounted Coat Rack, 5 Flip-Down Wood Hooks'},
  ];
  const pairs = candidatePairs(list).map((p) => `${p.a}${p.b}`);
  assert.ok(pairs.includes('AB'), '两条嗅闻垫要配上');
  assert.ok(pairs.includes('CD'), '两条水管架要配上');
  assert.equal(
    pairs.some((k) => k.includes('E') && k.includes('F')),
    false,
    '抽屉收纳格和衣帽钩不相干',
  );
});

test('同种货任务登记在白名单里；校验器：same 必须是 true / false，kind 缺了补默认名、不因为 kind 丢这一对', () => {
  assert.ok(taskNames().includes('same-goods'));
  const input = sameGoodsInput([
    {a: 'Over the Door Hooks, 6 hooks', b: 'Over the Door Hook Hanger, 5 hooks'},
    {a: 'Snuffle Mat for Dogs', b: 'Dog Snuffle Mat'},
    {a: 'Coat Hooks', b: 'Garden Hose Holder'},
    {a: 'Ice Cube Mold', b: 'Ice Bucket'},
  ]);
  const out = sameGoods.validate(
    {
      pairs: [
        {id: 1, same: true},
        {id: 2, same: 'yes', kind: 'snuffle mat'},
        {id: 3, same: false, kind: 'x'},
        {id: 9, same: true},
      ],
    },
    input,
  );
  assert.equal(out.ok, true);
  assert.deepEqual(out.value.pairs, [
    {id: '1', same: true, kind: '同一种货'},
    {id: '3', same: false, kind: ''},
  ]);
  assert.deepEqual(out.value.untagged, ['2', '4']);
  assert.equal(sameGoods.count(input), 4);
  assert.match(sameGoods.build({pairs: input.pairs})[0].content, /SAME GOODS/);
});

test('问模型：漏答的单独再问一次；一块没跑成只记下这一块、接着问下一块；本地模型没开才整层停', async () => {
  const pairs = (n) =>
    Array.from({length: n}, (_, i) => ({a: `A${i}`, b: `B${i}`, aTitle: `title a${i}`, bTitle: `title b${i}`}));
  // 第一遍只答偶数号，第二遍把剩下的补上
  let call = 0;
  const flaky = async (task, input) => {
    call += 1;
    const answers = input.pairs
      .map((p, i) => ({i, answered: call === 1 ? i % 2 === 0 : true, same: p.a === 'title a1'}))
      .filter((x) => x.answered)
      .map((x) => ({id: x.i + 1, same: x.same, kind: x.same ? 'a1' : ''}));
    return {ok: true, value: {pairs: answers}};
  };
  const one = await judgeSameGoods(pairs(4), {run: flaky, size: 4});
  assert.equal(one.judged.size, 4, '四对都要有结论');
  assert.equal(one.judged.get('A1|B1').same, true);
  assert.equal(one.judged.get('A0|B0').same, false);
  assert.equal(one.stats.unanswered, 0);
  assert.equal(one.stats.calls, 2);

  // 两块：第一块没跑成（HTTP 500 那种），第二块照常
  const failingFirst = async (task, input) =>
    input.pairs[0].a === 'title a0'
      ? {ok: false, errors: ['HTTP 500']}
      : {ok: true, value: {pairs: input.pairs.map((p, i) => ({id: i + 1, same: true, kind: 'k'}))}};
  const two = await judgeSameGoods(pairs(4), {run: failingFirst, size: 2});
  assert.equal(two.stats.failed, 1);
  assert.equal(two.stats.unanswered, 2);
  assert.equal(two.judged.size, 2);
  assert.equal(two.stats.available, true);

  // 本地模型没开：整层停，后面的块不再问
  const off = async () => ({ok: false, errors: ['本地模型没开'], available: false});
  const three = await judgeSameGoods(pairs(6), {run: off, size: 2});
  assert.equal(three.stats.available, false);
  assert.equal(three.stats.calls, 1);
  assert.equal(three.stats.unanswered, 6);
});

test('归堆：三条是一种货只留排最前面的那条，备胎并给线索；货名取模型给过的名字', () => {
  const list = [
    {id: 'A', title: 'a'},
    {id: 'B', title: 'b'},
    {id: 'C', title: 'c'},
    {id: 'D', title: 'd'},
  ];
  const judged = new Map([
    ['A|B', {same: true, kind: 'over the door hook'}],
    ['B|C', {same: true, kind: ''}],
    ['A|D', {same: false, kind: ''}],
  ]);
  const {dupOf, groups} = groupSameGoods(list, judged);
  assert.deepEqual([...dupOf.keys()], ['B', 'C']);
  assert.deepEqual(dupOf.get('C'), {of: 'A', kind: 'over the door hook'});
  assert.equal(groups.length, 1);
  assert.deepEqual(
    groups[0].map((x) => x.id),
    ['A', 'B', 'C'],
  );
  // 没有判定 = 一条都不并
  assert.equal(groupSameGoods(list, new Map()).dupOf.size, 0);
});

test('合并：可做优先于备胎、按 ASIN 去重；按现在的禁忌规则重判；老结果的主图从缓存补；同一种货并掉并单列', async () => {
  const root = tempDir('sorftime-sheet-');
  const cache = join(root, 'cache', 'boards', '2026-12-04', 'undefined');
  mkdirSync(cache, {recursive: true});
  writeFileSync(
    join(cache, 'index-x-p1.json'),
    JSON.stringify({
      savedAt: '2026-12-04T00:00:00Z',
      schema: 4,
      payload: {
        data: [
          {asin: 'B0AAAAAAAA', main_image: IMG},
          {asin: 'B0CCCCCCCC', main_image: ['https://x/c.jpg']},
        ],
      },
    }),
  );
  const r1 = makeRun(root, 'run-1', '2026-12-04', [
    row('B0AAAAAAAA', '15.4" Snuffle Mat for Small Dogs Cats - Dog Sniff Mat Blue'),
    row('B0BBBBBBBB', 'Snuffle Mat for Dogs 17.7 x 17.7, Sniff Mat for Small Medium Dogs'),
    backupRow('B0CCCCCCCC', 'Stainless Steel Garden Hose Holder'),
    backupRow('B0DDDDDDDD', '2 Pack Garden Hose Holder - Heavy Duty'),
    row('B0EEEEEEEE', '9mm Pistol Cleaning Kit for Handgun'),
    row('B0GGGGGGGG', 'AR-15 Magazine'),
    row('B0FFFFFFFF', 'Hallmark Sympathy Greeting Cards', {brand: 'Hallmark'}),
  ]);
  // 第二轮：B0AAAAAAAA 是备胎、B0DDDDDDDD 是可做 —— 以可做为准，不重复
  const r2 = makeRun(root, 'run-2', '2026-12-04', [
    backupRow('B0AAAAAAAA', '15.4" Snuffle Mat for Small Dogs Cats - Dog Sniff Mat Blue'),
    row('B0DDDDDDDD', '2 Pack Garden Hose Holder - Heavy Duty'),
  ]);
  const judge = fakeJudge([
    ['Snuffle Mat for Small Dogs', 'Sniff Mat for Small Medium', 'snuffle mat'],
    ['Garden Hose Holder -', 'Stainless Steel Garden Hose Holder', 'garden hose holder'],
  ]);
  const sheet = await buildSheet({dirs: [r1, r2], imagesRoots: [join(root, 'cache', 'boards')], judgeRun: judge});
  assert.equal(sheet.error, undefined);
  assert.deepEqual(
    sheet.leads.map((x) => x.id),
    ['B0AAAAAAAA', 'B0DDDDDDDD'],
    '两条嗅闻垫留一条、两条水管架留一条（第二轮里是可做的那条，备胎并给它）',
  );
  assert.deepEqual(
    sheet.dupes.map((x) => [x.id, x.dup.of, x.was]),
    [
      ['B0BBBBBBBB', 'B0AAAAAAAA', LEAD_LABEL],
      ['B0CCCCCCCC', 'B0DDDDDDDD', '备胎'],
    ],
  );
  assert.equal(sheet.leads.find((x) => x.id === 'B0AAAAAAAA').image, IMG, '老结果的清单行没带图，从缓存补上');
  assert.deepEqual(
    sheet.dropped.map((x) => x.id).sort(),
    ['B0EEEEEEEE', 'B0FFFFFFFF'],
    '枪械清洁包是涉枪周边、大牌是牌子货：都降为中国卖家不碰',
  );
  assert.match(sheet.dropped.find((x) => x.id === 'B0EEEEEEEE').why, /涉枪周边/);
  assert.deepEqual(
    sheet.cut.map((x) => x.id),
    ['B0GGGGGGGG'],
    '弹匣是平台禁售的枪械弹药：剔除',
  );
  assert.equal(sheet.sameStats.merged, 2);
  assert.equal(judge.asked.length, 2);
  // 关掉同种货判定：一条都不并
  const plain = await buildSheet({dirs: [r1, r2], dedupe: false});
  assert.equal(plain.leads.length, 3);
  assert.equal(plain.dropped.length + plain.cut.length, 3);
  assert.equal(plain.dupes.length, 0);
  assert.equal(plain.sameStats, null);
});

test('Markdown：章节叫"线索"不叫"可做"，写明还没算账；每行带小图；ASIN 在第一列（溯源脚本按它认）；重复和不碰的单列并写原因', async () => {
  const root = tempDir('sorftime-sheet-');
  const r1 = makeRun(root, 'run-1', '2026-12-05', [
    row('B0AAAAAAAA', 'Over the Door Hooks, 6 hooks', {image: IMG}),
    row('B0BBBBBBBB', 'Over the Door Hook Hanger, 5 hooks'),
    row('B0EEEEEEEE', '9mm Pistol Cleaning Kit'),
    row('B0GGGGGGGG', 'AR-15 Magazine'),
  ]);
  const judge = fakeJudge([['Over the Door Hooks, 6', 'Over the Door Hook Hanger', 'door hook']]);
  const sheet = await buildSheet({dirs: [r1], judgeRun: judge});
  const md = renderMd(sheet);
  assert.match(md, /## 线索 · 从没见过/);
  assert.doesNotMatch(md, /## 可做/);
  assert.match(md, /它不是"值得做"，只是"没被排除"/);
  assert.match(
    md,
    /\| B0AAAAAAAA \| !\[主图\]\(https:\/\/m\.media-amazon\.com\/images\/I\/abc123\._AC_SX120_\.jpg\) \|/,
  );
  assert.match(md, /## 同一种货（1 条/);
  assert.match(md, /\| B0BBBBBBBB \| 没图 \| Over the Door Hook Hanger, 5 hooks \| B0AAAAAAAA/);
  assert.match(md, /## 中国卖家不碰（1 个/);
  assert.match(md, /涉枪周边/);
  assert.match(md, /## 已剔除（1 个）/);
  assert.match(md, /枪械弹药/);
  assert.equal((md.match(/^\| (B0[A-Z0-9]{8}) \|/gm) ?? []).length, 4);
  // 不带图的版本
  assert.doesNotMatch(renderMd(sheet, {image: false}), /!\[主图\]/);
});

test('网页版：图片墙 + 小图地址 + 指向商品页的链接；标题里的尖括号要转义，不能把页面写坏', async () => {
  const root = tempDir('sorftime-sheet-');
  const r1 = makeRun(root, 'run-1', '2026-12-05', [
    row('B0AAAAAAAA', 'Coat <Hooks> & Racks "Heavy"', {image: IMG}),
    row('not-an-asin', '别的平台的品', {adHeavy: true}),
  ]);
  const sheet = await buildSheet({dirs: [r1], dedupe: false});
  const html = renderHtml(sheet);
  assert.match(html, /src="https:\/\/m\.media-amazon\.com\/images\/I\/abc123\._AC_SX300_\.jpg"/);
  assert.match(html, /href="https:\/\/www\.amazon\.com\/dp\/B0AAAAAAAA"/);
  assert.match(html, /Coat &lt;Hooks&gt; &amp; Racks &quot;Heavy&quot;/);
  assert.doesNotMatch(html, /<Hooks>/);
  assert.doesNotMatch(html, /href="https:\/\/www\.amazon\.com\/dp\/not-an-asin"/);
  assert.match(html, /大词广告打不动/);
});

test('小图地址：亚马逊主图换成指定宽度，带修饰符的也能换；别的地址原样', () => {
  assert.equal(thumbUrl(IMG, 300), 'https://m.media-amazon.com/images/I/abc123._AC_SX300_.jpg');
  assert.equal(
    thumbUrl('https://m.media-amazon.com/images/I/abc123._AC_SX679_.jpg', 120),
    'https://m.media-amazon.com/images/I/abc123._AC_SX120_.jpg',
  );
  assert.equal(thumbUrl('https://example.com/a.jpg'), 'https://example.com/a.jpg');
  assert.equal(thumbUrl(null), null);
});

test('从缓存补主图：榜单行和详情的原始回包都认，大小写不敏感，没有的条目不编', () => {
  const root = tempDir('sorftime-img-');
  mkdirSync(join(root, 'boards'), {recursive: true});
  mkdirSync(join(root, 'detail', '2026-12-04'), {recursive: true});
  writeFileSync(
    join(root, 'boards', 'a.json'),
    JSON.stringify({payload: {data: [{asin: 'B0AAAAAAAA', main_image: IMG}]}}),
  );
  writeFileSync(
    join(root, 'detail', '2026-12-04', 'b.json'),
    JSON.stringify({payload: {data: {asin: 'b0bbbbbbbb', main_image: [IMG]}}}),
  );
  writeFileSync(join(root, 'detail', '2026-12-04', 'broken.json'), '{oops');
  const found = collectMainImages(
    ['b0aaaaaaaa', 'B0BBBBBBBB', 'B0CCCCCCCC'],
    [join(root, 'boards'), join(root, 'detail')],
  );
  assert.equal(found.get('b0aaaaaaaa'), IMG);
  assert.equal(found.get('b0bbbbbbbb'), IMG);
  assert.equal(found.has('b0cccccccc'), false);
  const file = readFileSync(join(root, 'boards', 'a.json'), 'utf8');
  assert.ok(file.length > 0, '只读缓存，不动缓存文件');
});

test('卡片：进过清单的按"见过"分档排，不带提醒的、月销高的排前面', () => {
  const runs = [
    {
      name: 'r',
      seed: 's',
      calls: 1,
      day: '2026-12-07',
      rows: [
        row('B0AAAAAAAA', 'a', {salesMonthly: 100, adHeavy: true}),
        row('B0BBBBBBBB', 'b', {salesMonthly: 50}),
        row('B0CCCCCCCC', 'c', {salesMonthly: 900, seenBefore: {firstDay: '2026-12-01'}}),
        row('B0DDDDDDDD', 'd', {salesMonthly: 900, seenBefore: {firstDay: '2026-12-07'}}),
      ],
    },
  ];
  const {picks} = buildCards(runs);
  assert.deepEqual(
    picks.map((x) => [x.id, x.seen]),
    [
      ['B0BBBBBBBB', '从没见过'],
      ['B0AAAAAAAA', '从没见过'],
      ['B0DDDDDDDD', '今天前几轮见过'],
      ['B0CCCCCCCC', '往日见过'],
    ],
  );
  assert.deepEqual(picks[0].hints, []);
  assert.deepEqual(picks[1].hints, ['大词广告打不动']);
  assert.equal(splitByRule(picks).keep.length, 4);
});

test('类目余量：品名和类目名对不对得上；哪条要从线索里拿出来单列；格子里怎么写', () => {
  assert.equal(
    isMainstream('BOF Heavy Duty Over The Door Hooks, Moving 6 Door Hooks', 'Over-the-Door Hooks'),
    true,
    '连字符的类目名也认',
  );
  assert.equal(isMainstream('Adjustable Speed Jump Rope for Fitness', 'Jump Ropes'), true);
  assert.equal(
    isMainstream('Silicone Freezer Trays with Lids, Soup Molds', 'Letter Trays & Stacking Supports'),
    false,
    '大类里的小众款',
  );
  assert.equal(isMainstream('Cruise Ship Magnetic Door Organizer', 'Hanging Shoe Organizers'), false);
  assert.equal(isMainstream('x', ''), null);
  const card = (over = {}) => ({headroom: {pct: 19.6, tier: 'tight'}, mainstream: false, ...over});
  // 偏紧 / 被焊死：只有类目的主流款才拿出来；大类里的小众款不按类目的数拿
  assert.equal(crowdedWhy(card()), '', '品名和类目名对不上：类目的数说的不是它的对手');
  assert.equal(crowdedWhy(card({mainstream: null})), '', '判不出是不是主流款就不拿');
  assert.match(
    crowdedWhy(card({mainstream: true})),
    /^所在类目评论 ≤500 的品只分到 19.6% 的销量（偏紧），而它就是这个类目的主流款$/,
  );
  assert.match(
    crowdedWhy(card({headroom: {pct: 9.9, tier: 'sealed'}, mainstream: true})),
    /（被焊死），而它就是这个类目的主流款$/,
  );
  // 有缝 / 松：主流款也不拿（"有缝"是正常竞争，留在线索里排在"松"的后面）
  assert.equal(crowdedWhy(card({headroom: {pct: 21.3, tier: 'workable'}, mainstream: true})), '');
  assert.equal(crowdedWhy(card({headroom: {pct: 66, tier: 'open'}, mainstream: true})), '');
  // 没有数就不判，不猜
  assert.equal(crowdedWhy(card({headroom: null, mainstream: true})), '');
  assert.equal(crowdedWhy({}), '');
  assert.equal(headroomText(card()), '19.6% 偏紧*');
  assert.equal(headroomText(card({mainstream: true})), '19.6% 偏紧');
  assert.equal(headroomText({headroom: null}), '缺');
});

test('合并：所在类目的进入余量按节点号贴到线索上；类目的主流款、类目又偏紧的从线索里拿出来单列；线索按余量松的排前面，没有数的不判', async () => {
  const root = tempDir('sorftime-sheet-');
  const markets = [
    {nodeId: '1', name: 'Jump Ropes', headroom: {pct: 21.3, tier: 'workable'}},
    {nodeId: '2', name: 'Decorative Bookends', headroom: {pct: 66, tier: 'open'}},
    {nodeId: '3', name: 'Letter Trays & Stacking Supports', headroom: {pct: 30.3, tier: 'workable'}},
    {nodeId: '4', name: 'Over-the-Door Hooks', headroom: {pct: null, tier: null}}, // 没算出来
    {nodeId: '5', name: 'Coat Hooks', headroom: {pct: 11.4, tier: 'tight'}},
  ];
  const r1 = makeRun(
    root,
    'run-1',
    '2026-12-07',
    [
      row('B0AAAAAAAA', 'Adjustable Speed Jump Rope for Fitness', {nodeId: '1', market: 'Jump Ropes'}), // 有缝的主流款：留着
      row('B0BBBBBBBB', 'Decorative Book for Home Decor, Set of 4 Stylish Fake Books', {
        nodeId: '2',
        market: 'Decorative Bookends',
      }),
      row('B0CCCCCCCC', 'Clear Ice Cube Maker 2.5 Inch', {nodeId: '3', market: 'Letter Trays & Stacking Supports'}),
      row('B0DDDDDDDD', 'Backer Rod 1/4 Inch, EPDM Rubber Foam Caulk Saver', {market: 'Automotive Weather Stripping'}), // 老结果：没有节点号也没有这一项
      row('B0EEEEEEEE', 'Over the Door Hooks, 6 hooks', {nodeId: '4', market: 'Over-the-Door Hooks'}), // 验类目时没算出来
      row('B0IIIIIIII', 'TUNNY Coat Hooks 3 Pack, Matte Black', {nodeId: '5', market: 'Coat Hooks'}), // 偏紧的主流款：拿出来
    ],
    {},
    {markets},
  );
  const sheet = await buildSheet({dirs: [r1], dedupe: false});
  assert.deepEqual(
    sheet.leads.map((x) => [x.id, x.headroom, x.mainstream]),
    [
      ['B0BBBBBBBB', {pct: 66, tier: 'open'}, true],
      ['B0AAAAAAAA', {pct: 21.3, tier: 'workable'}, true],
      ['B0CCCCCCCC', {pct: 30.3, tier: 'workable'}, false],
      ['B0DDDDDDDD', null, false],
      ['B0EEEEEEEE', null, true],
    ],
    '松的排前面、有缝的其次、没有数的最后；没有数的不判',
  );
  assert.deepEqual(
    sheet.crowded.map((x) => [x.id, x.why]),
    [['B0IIIIIIII', '所在类目评论 ≤500 的品只分到 11.4% 的销量（偏紧），而它就是这个类目的主流款']],
  );
  assert.deepEqual(sheet.stats.tiers, {open: 1, workable: 2, 缺: 2});
  assert.equal(sheet.stats.crowded, 1);
  assert.equal(sheet.stats.clean, 5, '干净只数线索里的');
  const md = renderMd(sheet);
  assert.match(md, /另有 1 条类目难进/);
  assert.match(md, /## ⚠️ 所在类目新人难进（1 条，从线索里拿出来的）/);
  assert.match(md, /\| B0IIIIIIII \| 没图 \| Coat Hooks \| 11\.4% 偏紧 \|/);
  assert.match(md, /\| B0AAAAAAAA \| 没图 \| Jump Ropes \| 21\.3% 有缝 \|/, '有缝的主流款还在线索里');
  assert.match(md, /\| B0CCCCCCCC \| 没图 \| Letter Trays & Stacking Supports \| 30\.3% 有缝\* \|/);
  assert.match(md, /\| B0DDDDDDDD \| 没图 \| Automotive Weather Stripping \| 缺 \|/);
  assert.match(md, /档位线是按样本定的自定线，没验证过/);
  // 数过账的那一组也贴得上
  const html = renderHtml(sheet);
  assert.match(html, /id="crowded"/);
  assert.match(html, /类目余量 30\.3% 有缝\*/);
  assert.match(html, /类目余量 21\.3% 有缝/);
  assert.match(html, /类目余量 11\.4% 偏紧/);
  assert.doesNotMatch(html, /类目余量 缺/);
  // 算过账：线索里的和类目难进那组的分开数
  applyDive(sheet, {
    rows: [
      {asin: 'B0BBBBBBBB', klass: '为正'},
      {asin: 'B0IIIIIIII', klass: '为正但类目难进'},
    ],
  });
  assert.equal(sheet.diveStats.leads, 1);
  assert.equal(sheet.diveStats.crowded, 1);
  assert.match(renderMd(sheet), /类目难进的那一组里算过账的 1 条/);
});

test('类目难进的那条和一条线索是同一种货：并给线索（写明它原来是类目难进），省得线索被它并掉', async () => {
  const root = tempDir('sorftime-sheet-');
  const r1 = makeRun(
    root,
    'run-1',
    '2026-12-07',
    [
      row('B0AAAAAAAA', 'Snuffle Mat for Dogs 17.7 x 17.7', {nodeId: '9', market: 'Feeding Mats'}),
      row('B0BBBBBBBB', 'Snuffle Mat for Cats, Dog Sniff Mat', {nodeId: '8', market: 'Pet Supplies'}),
    ],
    {},
    {
      markets: [
        {nodeId: '9', headroom: {pct: 15.7, tier: 'tight'}},
        {nodeId: '8', headroom: {pct: 40, tier: 'workable'}},
      ],
    },
  );
  // 候选对谁先谁后看词面，这里一律答"是同一种货"
  const judge = async (task, input) => ({
    ok: true,
    value: {pairs: input.pairs.map((p, i) => ({id: i + 1, same: true, kind: 'snuffle mat'})), ms: 1},
  });
  const sheet = await buildSheet({dirs: [r1], judgeRun: judge});
  assert.deepEqual(
    sheet.leads.map((x) => x.id),
    ['B0BBBBBBBB'],
  );
  assert.deepEqual(sheet.crowded, []);
  assert.deepEqual(
    sheet.dupes.map((x) => [x.id, x.dup.of, x.was]),
    [['B0AAAAAAAA', 'B0BBBBBBBB', CROWDED_LABEL]],
  );
});
