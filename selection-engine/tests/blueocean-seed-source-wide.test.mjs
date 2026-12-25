// tests/blueocean-seed-source-wide.test.mjs — 种子词来源层（宽词不进画像建议、探索位优先未验证新词、探索名额默认 6）离线测试
// 全离线：0 接口调用、0 积分。
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv} from './_offline.mjs';

offlineEnv();

const {suggestDirections} = await import('../programs/blueocean/personalize.mjs');
const {blendProfileDirections, DEFAULT_DIRECTION_EXPLORE_COUNT} =
  await import('../programs/blueocean/direction-diversity.mjs');
const {isBulkyPhrase, pickWeightedWords, WIDE_WORD_CATS} = await import('../programs/blueocean/seed-pick.mjs');

test('suggestDirections 不推宽词（cats ≥ 10）：kitchen appliances / office organization 这类全类大词不进画像建议', () => {
  assert.equal(WIDE_WORD_CATS, 10);
  const words = [
    {word: 'kitchen appliances', topCat: 'Kitchen & Dining', yieldCats: 1, cats: 11},
    {word: 'office organization', topCat: 'Office Products', yieldCats: 1, cats: 12},
    {word: 'onion holder', topCat: 'Kitchen & Dining', yieldCats: 1, cats: 4},
    {word: 'coasters set of 4', topCat: 'Kitchen & Dining', yieldCats: 1, cats: 3},
    {word: 'desk organizer', topCat: 'Office Products', yieldCats: 1, cats: 9},
    {word: 'wide boundary word', topCat: 'Kitchen & Dining', yieldCats: 1, cats: 10},
  ];
  const ds = suggestDirections({site: 'US', capabilities: {certification: true}}, {site: 'US', words});
  const flat = ds.flatMap((d) => d.seedWords);
  assert.ok(!flat.includes('kitchen appliances'), 'cats=11 宽词不进建议');
  assert.ok(!flat.includes('office organization'), 'cats=12 宽词不进建议');
  assert.ok(!flat.includes('wide boundary word'), 'cats=10 正好踩线也算宽词（>= WIDE_WORD_CATS）');
  assert.ok(flat.includes('desk organizer'), 'cats=9 还不算宽词，可进建议');
  assert.ok(flat.includes('onion holder') && flat.includes('coasters set of 4'));
  // 没有 cats 字段（老数据/静态词）不误伤
  const ds2 = suggestDirections(
    {site: 'US', capabilities: {certification: true}},
    {site: 'US', words: [{word: 'onion holder', topCat: 'Kitchen & Dining', yieldCats: 1}]},
  );
  assert.ok(ds2.flatMap((d) => d.seedWords).includes('onion holder'));
});

test('blendProfileDirections：探索位优先抽未验证新词，未验证词不够才退回有战绩词；默认探索名额 6', () => {
  assert.equal(DEFAULT_DIRECTION_EXPLORE_COUNT, 6);
  const groups = [{direction: 'Kitchen', seedWords: ['onion holder', 'coasters set of 4', 'dish drying rack']}];
  const fresh = Array.from({length: 20}, (_, i) => ({word: `fresh seed word${i}`, weight: 1, yieldCats: 0}));
  const proven = Array.from({length: 20}, (_, i) => ({word: `proven seed word${i}`, weight: 1, yieldCats: 2}));
  const r = blendProfileDirections({
    groups,
    bankWords: [...fresh, ...proven],
    seedsCount: 20,
    seedTag: 'wide-source-A',
    isBulky: isBulkyPhrase,
  });
  const bankPart = r.words.filter((w) => w.startsWith('fresh seed word') || w.startsWith('proven seed word'));
  assert.ok(bankPart.length > 0, '有探索词进池');
  assert.ok(
    bankPart.every((w) => w.startsWith('fresh seed word')),
    '未验证词足够时，有战绩词一个都不占探索位',
  );
  assert.equal(r.stats.exploreUnverified, bankPart.length, 'exploreUnverified 统计与实得一致');

  // 未验证词不够 → 退回有战绩词补齐
  const fewFresh = fresh.slice(0, 2);
  const r2 = blendProfileDirections({
    groups,
    bankWords: [...fewFresh, ...proven.slice(0, 4)],
    seedsCount: 6,
    exploreCount: 3,
    seedTag: 'wide-source-B',
    isBulky: isBulkyPhrase,
  });
  const bank2 = r2.words.filter((w) => w.startsWith('fresh seed word') || w.startsWith('proven seed word'));
  assert.equal(bank2.length, 3, '探索位 3 个');
  assert.equal(bank2.filter((w) => w.startsWith('fresh seed word')).length, 2, '先抽完 2 个未验证词');
  assert.equal(bank2.filter((w) => w.startsWith('proven seed word')).length, 1, '不够才用 1 个有战绩词补');
  assert.equal(r2.stats.exploreUnverified, 2);
});

test('pickWeightedWords：15% 探索位优先给未验证新词，不花回验证过的词', () => {
  const entries = [
    ...Array.from({length: 30}, (_, i) => ({word: `fresh pick word ${i}`, yieldCats: 0, cats: 2})),
    ...Array.from({length: 30}, (_, i) => ({word: `proven pick word ${i}`, yieldCats: 2, cats: 3})),
  ];
  const r = pickWeightedWords(entries, {count: 20, seedTag: 'explore-pref'});
  assert.equal(r.words.length, 20);
  const explorePart = r.words.slice(-3);
  assert.ok(
    explorePart.every((w) => w.startsWith('fresh pick word')),
    `探索位必须全是未验证新词，实得：${explorePart}`,
  );
});

test('exploreCount=0 就是不留探索名额：建议词不足 targetTotal 也不拿词库词补（2026-12-24 评审返工）', () => {
  const groups = [{direction: 'Kitchen', seedWords: ['onion holder', 'coasters set of 4', 'dish drying rack']}];
  const bankWords = Array.from({length: 30}, (_, i) => ({word: `fresh long tail ${i}`, weight: 1, yieldCats: 0}));
  const r = blendProfileDirections({
    groups,
    bankWords,
    seedsCount: 20,
    exploreCount: 0,
    seedTag: 'zero-explore',
    isBulky: isBulkyPhrase,
  });
  assert.deepEqual([...r.words].sort(), ['coasters set of 4', 'dish drying rack', 'onion holder'].sort());
  assert.equal(r.stats.exploreUsed, 0);
  assert.equal(r.stats.exploreUnverified, 0);
  assert.equal(r.stats.exploreReserved, 0);
});

test('pickWeightedWords：未验证词不足时退回有战绩词；同 seedTag 可复现；全旧词库也能抽满', () => {
  const entries = [
    ...Array.from({length: 2}, (_, i) => ({word: `fresh pick word ${i}`, yieldCats: 0, cats: 2})),
    ...Array.from({length: 30}, (_, i) => ({word: `proven pick word ${i}`, yieldCats: 2, cats: 3})),
  ];
  const r1 = pickWeightedWords(entries, {count: 20, seedTag: 'explore-fallback'});
  const r2 = pickWeightedWords(entries, {count: 20, seedTag: 'explore-fallback'});
  assert.deepEqual(r1.words, r2.words, '同 seedTag 可复现');
  const explorePart = r1.words.slice(-3);
  assert.equal(explorePart.filter((w) => w.startsWith('fresh pick word')).length, 2, '2 个未验证词先抽');
  assert.equal(explorePart.filter((w) => w.startsWith('proven pick word')).length, 1, '不足才用有战绩词补 1 个');
  const allOld = entries.filter((e) => e.word.startsWith('proven'));
  const r3 = pickWeightedWords(allOld, {count: 20, seedTag: 'only-old'});
  assert.equal(r3.words.length, 20, '全是有战绩词也能抽满');
});

test('用户入口口径一致：--help 与非法参数报错都写默认 6（不再残留默认 4）', async () => {
  const {HELP_TEXT} = await import('../programs/blueocean/run-cli.mjs');
  assert.ok(
    HELP_TEXT.includes(`--direction-explore-count 均匀探索名额，默认 ${DEFAULT_DIRECTION_EXPLORE_COUNT}`),
    'HELP_TEXT 的默认值必须与常量一致',
  );
  assert.ok(!HELP_TEXT.includes('默认 4'), 'HELP_TEXT 不得残留默认 4');
  const {closureCliArgError} = await import('../programs/blueocean/completion-closure.mjs');
  const err = closureCliArgError((n) => (n === 'direction-explore-count' ? 'abc' : null));
  assert.ok(err.includes(`默认 ${DEFAULT_DIRECTION_EXPLORE_COUNT}`), err);
  assert.ok(!err.includes('默认 4'), '报错文案不得残留默认 4');
});
