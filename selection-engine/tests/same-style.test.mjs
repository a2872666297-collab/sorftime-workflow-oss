// same-style.test.mjs — 同款局面：从类目扫描行里按款式挑出同款、老链接多强、新面孔卖不卖得动；读缓存的扫描行；给深挖的款式词。全程离线
import './_offline.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  headWords,
  loadNodeScan,
  monthsBetween,
  pickRivalWords,
  productPair,
  rivalStructure,
  sameStyleByPhrase,
  sameStyleKind,
  sameStyleRows,
  sameStyleStructure,
  styleRegexOf,
} from '../audit/same-style.mjs';
import {tempDir} from './_tmpdir.mjs';

const asOf = new Date('2026-12-07T00:00:00Z');
const rows = [
  {
    asin: 'A',
    title: 'FYY Over the Door Hooks, Single-Hanger 4 Pack, Fits Doors',
    price: 6.99,
    monthly_sales_volume: 28386,
    rating_count: 14658,
    online_date: '2022-08-20',
  },
  {
    asin: 'B',
    title: 'Optish Over The Door Hook, Towel Rack for Bathroom',
    price: 8.98,
    monthly_sales_volume: 23798,
    rating_count: 8065,
    online_date: '2023-03-10',
  },
  {
    asin: 'C',
    title: 'Over The Door Hook 5 Pack, White',
    price: 7.99,
    monthly_sales_volume: 500,
    rating_count: 90,
    online_date: '2026-10-01',
  },
  {
    asin: 'D',
    title: 'Over The Door Hook Rack, Small',
    price: 9.99,
    monthly_sales_volume: 120,
    rating_count: 30,
    online_date: '2026-09-01',
  },
  {
    asin: 'E',
    title: 'Shower Caddy Stainless Steel, 5 Tier',
    price: 25.99,
    monthly_sales_volume: 9000,
    rating_count: 3000,
    online_date: '2020-01-01',
  },
  {
    asin: 'LEAD',
    title: 'BOF Over The Door Hooks 6 Pack',
    price: 19.99,
    monthly_sales_volume: 188,
    rating_count: 112,
    online_date: '2023-09-01',
  },
];

test('按标题词面挑同款：线索自己不算；老链接多强、新面孔卖不卖得动分开数；月销高的排前面', () => {
  const same = sameStyleRows(rows, 'Over The Door Hooks, 6 hooks', {excludeId: 'LEAD'});
  assert.deepEqual(
    same.map((r) => r.asin),
    ['A', 'B', 'C', 'D'],
  );
  const s = sameStyleStructure(rows, 'Over The Door Hooks, 6 hooks', {asOf, excludeId: 'LEAD'});
  assert.equal(s.n, 4);
  assert.equal(s.maxReviews, 14658);
  assert.equal(s.medianReviews, 4077.5);
  assert.equal(s.fresh, 2, 'C、D 是近 12 个月上架的');
  assert.equal(s.freshSelling, 1, '其中月销过 200 的只有 C');
  assert.equal(s.lowReview, 2);
  assert.equal(s.lowReviewSelling, 1);
  assert.equal(s.top[0].id, 'A');
  assert.equal(s.top[0].title, 'FYY Over the Door Hooks, Single-Hanger 4 Pack, Fits Doors');
  // 没有上架日的行不算新面孔；评论数缺的不进最高评论
  const noDate = sameStyleStructure(
    [
      {asin: 'X', title: 'Over The Door Hooks', monthly_sales_volume: 900},
      {asin: 'Y', title: 'Door Hook Over', rating_count: null},
    ],
    'Over the Door Hooks',
    {asOf},
  );
  assert.equal(noDate.fresh, 0);
  assert.equal(noDate.maxReviews, null);
  assert.equal(sameStyleRows(rows, '').length, 0, '没有标题就不配');
});

test('同款局面怎么读：有评论过千的老链接 / 有老链接但不到千 / 款式还新 / 类目头部没有同款 / 没盘', () => {
  assert.equal(sameStyleKind(null).kind, 'unknown');
  assert.equal(sameStyleKind({n: 0, maxReviews: null}).kind, 'niche');
  assert.match(sameStyleKind({n: 0, maxReviews: null}).why, /判不了/);
  assert.deepEqual(sameStyleKind({n: 73, maxReviews: 17973}), {
    kind: 'red',
    label: '老链接门槛高',
    why: '同款里有评论 17973 条的老链接',
  });
  assert.equal(sameStyleKind({n: 11, maxReviews: 401}).kind, 'settled');
  assert.equal(sameStyleKind({n: 2, maxReviews: 53}).kind, 'fresh');
  assert.equal(sameStyleKind({n: 3, maxReviews: null}).kind, 'settled', '有同款但都没采到评论数');
  assert.equal(monthsBetween('2026-10-01', asOf), 2);
  assert.equal(monthsBetween('2026-11-30', asOf), 0);
  assert.equal(monthsBetween('坏日期', asOf), null);
});

test('给深挖的款式词：牌子和泛词跳过，词和词之间允许夹 the / with / 数字；材质词不单独成对', () => {
  const re = styleRegexOf('BOF Heavy Duty Over The Door Hooks, Moving 6 Door Hooks', {brand: 'BOF'});
  const matches = (t) => new RegExp(re, 'i').test(t);
  assert.ok(matches('FYY Over the Door Hooks, Single-Hanger 4 Pack'), re);
  assert.ok(matches('Over-the-Door Hook with 5 Hooks'));
  assert.ok(!matches('Shower Caddy Stainless Steel'));
  // "epdm rubber" 门封条和填缝棒都有：不能拿它当填缝棒的同款
  const rod = styleRegexOf('Backer Rod 1/4 Inch, EPDM Rubber Foam Caulk Saver');
  assert.ok(new RegExp(rod, 'i').test('Frost King Backer Rod 1/2 Inch'));
  assert.ok(!new RegExp(rod, 'i').test('Car Door Seal Strip 20 Ft EPDM Rubber Weather Stripping'), rod);
  assert.equal(styleRegexOf('Heavy Duty 2 Pack', {brand: null}), '');
  const mat = styleRegexOf('Snuffle Mat', {brand: null});
  assert.ok(new RegExp(mat, 'i').test('Snuffle Mats for Dogs') && new RegExp(mat, 'i').test('Snuffle-Mat'), mat);
  assert.ok(!new RegExp(mat, 'i').test('Lick Mat for Dogs'), mat);
});

test('按词组配同款局面：只认标题里带着线索词组的行，线索自己不算；正则坏了或没词就是"没盘"', () => {
  const s = sameStyleByPhrase(rows, 'BOF Heavy Duty Over The Door Hooks, Moving 6 Door Hooks', {
    brand: 'BOF',
    asOf,
    excludeId: 'LEAD',
  });
  assert.deepEqual(s.top.map((t) => t.id).sort(), ['A', 'B', 'C', 'D']);
  assert.equal(s.maxReviews, 14658);
  assert.equal(sameStyleKind(s).kind, 'red');
  const none = sameStyleByPhrase(rows, 'Clear Ice Cube Maker 2.5 Inch', {asOf});
  assert.equal(none.n, 0);
  assert.equal(sameStyleKind(none).kind, 'niche', '大类里的小众款：类目头部没有同款，判不了');
  assert.equal(sameStyleByPhrase(rows, '', {asOf}).n, 0);
  assert.equal(sameStyleByPhrase(null, 'Over The Door Hooks', {asOf}).n, 0);
});

test('挑哪几个词去找对手：只挑说的是它这种货的流量词（词的实词有一半以上在它标题里），一个词的太泛不要；至少三个词的词组够数就只用它，不够才拿短的补，按搜索量排', () => {
  const title = 'Silicone Freezer Trays with Lids, 2 Pack Soup Molds for Freezing Food';
  const terms = [
    {keyword: 'silicone freezer trays with lids', monthly_search_volume: 1200},
    {keyword: 'freezer trays', monthly_search_volume: 9000},
    {keyword: 'magnetic hooks', monthly_search_volume: 50000}, // 不是它这种货
    {keyword: 'food', monthly_search_volume: 80000}, // 一个词，太泛
    {keyword: 'soup molds', monthlySearchVolume: 500}, // 映射后的字段名也认
    {keyword: 'freezing food', monthly_search_volume: 300},
    {keyword: 'freezer trays', monthly_search_volume: 9000}, // 重复的词只算一次
  ];
  // 只拿一个词：长词组够数，就用最具体的那个，不拿搜索量更高的短词
  assert.deepEqual(pickRivalWords(title, terms, {n: 1}), [{word: 'silicone freezer trays with lids', volume: 1200}]);
  // 拿两个：长词组只有一个，不够数，拿短的补，按搜索量从高到低
  assert.deepEqual(pickRivalWords(title, terms, {n: 2}), [
    {word: 'freezer trays', volume: 9000},
    {word: 'silicone freezer trays with lids', volume: 1200},
  ]);
  // 长词组够两个：只用长词组
  const two = [...terms, {keyword: 'silicone soup molds with lids', monthly_search_volume: 700}];
  assert.deepEqual(
    pickRivalWords(title, two, {n: 2}).map((w) => w.word),
    ['silicone freezer trays with lids', 'silicone soup molds with lids'],
  );
  // 牌子的词不算实词：去掉牌子只剩一个词的不要
  const hooks = [
    {keyword: 'neosmuk hooks', monthly_search_volume: 9000},
    {keyword: 'magnetic hooks strong', monthly_search_volume: 50},
  ];
  assert.deepEqual(
    pickRivalWords('Magnetic Hooks Heavy Duty', hooks, {brand: 'Neosmuk'}).map((w) => w.word),
    ['magnetic hooks strong'],
  );
  assert.deepEqual(
    pickRivalWords('Magnetic Hooks Heavy Duty', hooks).map((w) => w.word),
    ['neosmuk hooks', 'magnetic hooks strong'],
    '不给牌子就不知道哪个词是牌子',
  );
  assert.deepEqual(pickRivalWords(title, [], {n: 2}), []);
  assert.deepEqual(pickRivalWords('', terms, {n: 2}), []);
  assert.deepEqual(
    pickRivalWords('Snuffle Mat', [{keyword: 'snuffle mat'}], {n: 2}),
    [{word: 'snuffle mat', volume: 0}],
    '没给搜索量的按 0',
  );
});

test('按词找的对手的局面：几个词搜到同一个品只算一次，它自己不算；老链接多强、新面孔卖不卖得动分开数；映射后的字段名也认', () => {
  const s = rivalStructure([...rows, rows[0], rows.find((r) => r.asin === 'LEAD')], {asOf, excludeId: 'LEAD'});
  assert.equal(s.n, 5, 'A 重复、LEAD 是它自己：都不算');
  assert.equal(s.maxReviews, 14658);
  assert.equal(s.fresh, 2);
  assert.equal(s.freshSelling, 1);
  assert.equal(s.lowReview, 2);
  assert.equal(s.top[0].id, 'A');
  // 搜回来的行里它自己也在（映射后的字段名）
  const mapped = rivalStructure(
    [
      {id: 'LEAD', title: 'me', salesMonthly: 5000, reviewCount: 99999},
      {id: 'X', title: 'x', salesMonthly: 900, reviewCount: 12, onlineDate: '2026-06-01'},
      {id: 'Y', title: 'y', salesMonthly: 120, reviewCount: null},
    ],
    {asOf, excludeId: 'LEAD'},
  );
  assert.equal(mapped.n, 2);
  assert.equal(mapped.maxReviews, 12);
  assert.equal(mapped.fresh, 1);
  assert.equal(mapped.freshSelling, 1);
  assert.equal(sameStyleKind(mapped).kind, 'fresh');
  assert.equal(rivalStructure([]).n, 0);
  assert.equal(rivalStructure(null).n, 0);
});

test('货名词和货名：牌子、泛词、虚词跳过，取过词干；货名 = 标题开头一段的最后两个实词（到第一个逗号、with / for 之前）', () => {
  assert.deepEqual(headWords('BOF Heavy Duty Over The Door Hooks, Moving 6 Door Hooks for', {brand: 'BOF'}), [
    'over',
    'door',
    'hook',
    'moving',
  ]);
  assert.deepEqual(
    headWords('Backer Rod 1/4 Inch, EPDM Rubber Foam Caulk Saver'),
    ['backer', 'rod', 'caulk', 'saver'],
    '尺寸和材质词不算货名词',
  );
  assert.deepEqual(
    headWords('Letskiip Adjustable Speed Jump Rope for Fitness', {brand: 'Letskiip'}),
    ['speed', 'jump', 'rope', 'fitness'],
    'adjustable 是泛词，牌子的词不算',
  );
  assert.deepEqual(headWords('Snuffle Mats for Dogs'), ['snuffle', 'mat', 'dog'], '不够四个有几个算几个');
  assert.deepEqual(headWords('304 Stainless Steel 3 Pack Set'), [], '全是泛词：认不出货名词');
  assert.deepEqual(headWords(''), []);
  // 货名：开头一段的最后两个实词
  assert.deepEqual(
    productPair('Twinkltoast Cornflower-Inspired Resin Trinket Box with Lid, Flower Shaped'),
    ['trinket', 'box'],
    'with 之后不算',
  );
  assert.deepEqual(productPair('Backer Rod 1/4 Inch, EPDM Rubber Foam Caulk Saver 100’ Grey'), ['backer', 'rod']);
  assert.deepEqual(productPair('Clear Ice Cube Maker 2.5 Inch, Sphere Ice Ball Molds for Whiskey'), ['cube', 'maker']);
  assert.deepEqual(productPair('Snuffle Mat', {}), ['snuffle', 'mat']);
  assert.deepEqual(productPair('Heavy Duty 2 Pack'), [], '全是泛词就没有货名');
  assert.deepEqual(productPair('', {}), []);
});

test('读缓存的类目扫描行：往前几天内最新的一天；坏文件跳过；窗口外的、没有的不编', () => {
  const root = tempDir('sorftime-scan-');
  const node = join(root, '2026-12-07', '16412751');
  mkdirSync(node, {recursive: true});
  writeFileSync(
    join(node, 'p1.json'),
    JSON.stringify({
      payload: {
        page: 1,
        data: [
          {asin: 'A', title: 'a'},
          {asin: 'B', title: 'b'},
        ],
      },
    }),
  );
  writeFileSync(join(node, 'p2.json'), JSON.stringify({payload: {page: 2, data: [{asin: 'C', title: 'c'}]}}));
  writeFileSync(join(node, 'p3.json'), '{oops');
  mkdirSync(join(root, '2026-12-03', '16412751'), {recursive: true});
  writeFileSync(
    join(root, '2026-12-03', '16412751', 'p1.json'),
    JSON.stringify({payload: {data: [{asin: 'OLD', title: 'old'}]}}),
  );
  mkdirSync(join(root, '2026-11-20', '16412751'), {recursive: true});
  writeFileSync(
    join(root, '2026-11-20', '16412751', 'p1.json'),
    JSON.stringify({payload: {data: [{asin: 'TOOOLD', title: 'too old'}]}}),
  );
  const got = loadNodeScan({cacheRoot: root, node: '16412751', asOf});
  assert.equal(got.day, '2026-12-07');
  assert.deepEqual(
    got.rows.map((r) => r.asin),
    ['A', 'B', 'C'],
  );
  // 最近几天没有、只有更早的：往前多找几天能找到，默认 7 天窗口里找不到就是 null
  assert.equal(
    loadNodeScan({cacheRoot: root, node: '16412751', asOf: new Date('2026-12-05T00:00:00Z')}).day,
    '2026-12-03',
  );
  assert.equal(loadNodeScan({cacheRoot: root, node: '16412751', asOf: new Date('2026-11-28T00:00:00Z')}), null);
  assert.equal(
    loadNodeScan({cacheRoot: root, node: '16412751', asOf: new Date('2026-11-28T00:00:00Z'), days: 10}).day,
    '2026-11-20',
  );
  assert.equal(loadNodeScan({cacheRoot: root, node: '999', asOf}), null);
  assert.equal(loadNodeScan({cacheRoot: join(root, 'nope'), node: '1', asOf}), null);
  assert.equal(loadNodeScan({cacheRoot: root, node: null, asOf}), null);
});
