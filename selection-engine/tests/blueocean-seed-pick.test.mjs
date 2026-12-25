// blueocean-seed-pick.test.mjs — 种子词加权抽样（2026-12-20 评审返工，离线，0 积分）
import test from 'node:test';
import assert from 'node:assert/strict';
import {pickWeightedWords, wordBankWeight} from '../programs/blueocean/seed-pick.mjs';
import {
  wordFormFactor,
  wordNarrowFactor,
  BULKY_FORM_PHRASES,
  LIGHT_FORM_WORDS,
} from '../programs/blueocean/seed-pick.mjs';

test('种子词抽样：同 seed 可复现、换 seed 换批、重复词去重、禁忌词先剔除并记录', () => {
  const entries = Array.from({length: 30}, (_, i) => ({word: `word ${i}`, weight: 1 + (i % 3)}));
  entries.push({word: 'word 0', weight: 9});
  entries.push({word: 'adult novelty', weight: 5});
  const isTaboo = (w) => /adult/i.test(w);
  const a = pickWeightedWords(entries, {count: 8, seedTag: 'seed-a', isTaboo});
  const b = pickWeightedWords(entries, {count: 8, seedTag: 'seed-a', isTaboo});
  const c = pickWeightedWords(entries, {count: 8, seedTag: 'seed-b', isTaboo});
  assert.deepEqual(a.words, b.words, '同 seed 可复现');
  assert.notDeepEqual(a.words, c.words, '换 seed 换一批');
  assert.equal(new Set(a.words).size, 8, '不重复');
  assert.ok(!a.words.includes('adult novelty'), '禁忌词不能被抽到');
  assert.deepEqual(a.droppedTaboo, ['adult novelty']);
  assert.equal(pickWeightedWords([], {count: 5}).words.length, 0);
  assert.equal(pickWeightedWords(entries, {count: 0}).words.length, 0);
});

test('种子词抽样：画像建议词词库没有也并入候选池，并按权重更常被抽到', () => {
  const entries = Array.from({length: 40}, (_, i) => ({word: `plain ${i}`, weight: 1}));
  const all = pickWeightedWords(entries, {count: 60, seedTag: 'x', suggested: ['profile suggested word']});
  assert.ok(all.words.includes('profile suggested word'), '建议词要并入池子');
  let suggestedHits = 0;
  let otherHits = 0;
  for (let i = 0; i < 300; i += 1) {
    const r = pickWeightedWords(entries, {count: 1, seedTag: `s-${i}`, suggested: ['profile suggested word']});
    if (r.words[0] === 'profile suggested word') suggestedHits += 1;
    else otherHits += 1;
  }
  assert.ok(suggestedHits >= 15, `建议词加权后应能抽到（实际 ${suggestedHits}/${otherHits}）`);
});

test('wordBankWeight：验证产出越多权重越高，没有产出记录保留底权 1', () => {
  assert.equal(wordBankWeight({}), 1);
  assert.ok(wordBankWeight({yieldCats: 3, cats: 5}) > wordBankWeight({yieldCats: 1, cats: 5}));
  assert.ok(wordBankWeight({yieldCats: 1, cats: 5}) > wordBankWeight({}));
});

test('形态配额（2026-12-22）：收纳箱/柜/架降权，垫/托/钩/夹/袋提权，其余不变', () => {
  assert.ok(BULKY_FORM_PHRASES.includes('storage bins') && BULKY_FORM_PHRASES.includes('shelves'));
  assert.ok(LIGHT_FORM_WORDS.has('tray') && LIGHT_FORM_WORDS.has('hooks'));
  assert.equal(wordFormFactor('storage bins with lids'), 0.5);
  assert.equal(wordFormFactor('storage box'), 0.5);
  assert.equal(wordFormFactor('shoe rack for closet'), 0.5);
  // 裸 box 不再算抛货：首饰盒/钥匙盒这类轻小小众方向不能被误伤
  assert.equal(wordFormFactor('jewelry box'), 1);
  assert.equal(wordFormFactor('key lock box'), 1);
  assert.equal(wordFormFactor('jewelry tray'), 1.6);
  assert.equal(wordFormFactor('garage hooks'), 1.6);
  assert.equal(wordFormFactor('herb stripper'), 1, '没形态词就不加权，不硬套');
  assert.equal(wordFormFactor(''), 1);
});

test('宽窄配额：泛词降权、窄词提权，没记录的词保持 1', () => {
  assert.equal(wordNarrowFactor({cats: 0}), 1);
  assert.equal(wordNarrowFactor({cats: 2, yieldCats: 1}), 1.4);
  assert.equal(wordNarrowFactor({cats: 2, yieldCats: 0}), 1.1);
  assert.equal(wordNarrowFactor({cats: 20, yieldCats: 3}), 0.7);
  // 同一份产出：泛词权重被压低，窄词被抬高
  const broad = wordBankWeight({yieldCats: 2, cats: 20});
  const narrow = wordBankWeight({yieldCats: 2, cats: 2});
  assert.ok(narrow > broad, `窄词 ${narrow} 应高于泛词 ${broad}`);
});

test('抽词结果：抛货大词和轻小词同底权时，轻小词更常被抽到', () => {
  const entries = [
    {word: 'storage bins with lids', weight: 1},
    {word: 'jewelry tray', weight: 1},
  ];
  let light = 0;
  let bulky = 0;
  for (let i = 0; i < 400; i += 1) {
    const r = pickWeightedWords(entries, {count: 1, seedTag: `f-${i}`});
    if (r.words[0] === 'jewelry tray') light += 1;
    else bulky += 1;
  }
  assert.ok(light > bulky * 2, `轻小形态应明显更常抽到（轻 ${light} / 抛 ${bulky}）`);
});
