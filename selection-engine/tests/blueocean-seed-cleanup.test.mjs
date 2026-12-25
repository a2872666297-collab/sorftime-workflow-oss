// blueocean-seed-cleanup.test.mjs — 词库清理（2026-12-23 用户定调 A 方案）：
//   硬停用垃圾词 / 软降权（节日、带电、大牌、纯泛词、泛词零产出、近重复）/ 15% 探索池 / 重算保留旧站点。
// 全离线，纯函数 + 读仓库文件，不发请求、不写文件。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  seedDisposition,
  pickWeightedWords,
  duplicateKey,
  wordBankWeight,
  EXPLORE_SHARE,
  DUP_FACTOR,
} from '../programs/blueocean/seed-pick.mjs';
import {mergeLegacySites} from '../programs/select/word-bank-merge.mjs';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
// 给批量夹具生成互不相同的词尾（避免落进同一近重复组）
const tag = (i) => String.fromCharCode(97 + Math.floor(i / 26)) + String.fromCharCode(97 + (i % 26));
const bankUS = () =>
  JSON.parse(readFileSync(join(REPO, 'selection-engine/programs/select/word-bank.json'), 'utf8')).sites.US;

test('硬停用：违规/成人词不管有没有战绩都停；零产出的节日、带电、大牌、单个纯泛词停用', () => {
  assert.deepEqual(seedDisposition('adult novelty', {yieldCats: 2, cats: 3}), {
    action: 'stop',
    factor: 0,
    reason: 'restricted',
  });
  assert.equal(seedDisposition('prop money', {yieldCats: 0, cats: 5}).action, 'stop');
  assert.equal(seedDisposition('christmas cards', {yieldCats: 0, cats: 9}).reason, 'seasonal');
  assert.equal(seedDisposition('christmas cards', {yieldCats: 0, cats: 9}).action, 'stop');
  assert.equal(seedDisposition('clothes steamer', {yieldCats: 0, cats: 6}).reason, 'electric');
  assert.equal(seedDisposition('oxo garlic press', {yieldCats: 0, cats: 4}).reason, 'brand');
  // 单个纯泛词且零产出：停用；零产出的多词窄方向不动
  assert.equal(seedDisposition('basket', {yieldCats: 0, cats: 10}).reason, 'generic');
  assert.equal(seedDisposition('basket', {yieldCats: 0, cats: 10}).action, 'stop');
  assert.equal(seedDisposition('paint brush', {yieldCats: 0, cats: 3}).action, 'keep');
  // 误伤检查：apple corer 不是大牌 apple
  assert.notEqual(seedDisposition('apple corer', {yieldCats: 0, cats: 8}).reason, 'brand');
  // 德语复合词都是一个词：DE 站不能按"单个纯泛词"停用，否则德国站词库会被误杀一大半
  assert.equal(seedDisposition('aufbewahrungsboxen', {yieldCats: 0, cats: 7}, {site: 'DE'}).action, 'keep');
  assert.equal(seedDisposition('aufbewahrungsboxen', {yieldCats: 0, cats: 7}).action, 'stop', '英语站仍按单个泛词停用');
  const deWords = Array.from({length: 30}, (_, i) => ({word: `dewort${tag(i)}`, weight: 1, yieldCats: 0, cats: 4}));
  const deEntries = [{word: 'aufbewahrungsboxen', weight: 1, yieldCats: 0, cats: 7}, ...deWords];
  const dePick = pickWeightedWords(deEntries, {count: 10, seedTag: 'de', site: 'DE'});
  assert.equal(dePick.stopped.length, 0, 'DE 站不该有词被单个泛词规则停用');
});

test('软降权：有战绩的节日/带电/大牌/纯泛词不硬删，只降权；零产出且覆盖 ≥10 个类目的泛词降权', () => {
  const season = seedDisposition('christmas coasters', {yieldCats: 1, cats: 3});
  assert.equal(season.action, 'down');
  assert.equal(season.factor, 0.4);
  const elec = seedDisposition('iron for clothes', {yieldCats: 1, cats: 5});
  assert.equal(elec.action, 'down');
  assert.equal(elec.factor, 0.5);
  const single = seedDisposition('organizer', {yieldCats: 2, cats: 17});
  assert.equal(single.action, 'down');
  assert.equal(single.factor, 0.4);
  const broad = seedDisposition('kitchen storage & organization', {yieldCats: 0, cats: 15});
  assert.equal(broad.action, 'down');
  assert.equal(broad.factor, 0.35);
  assert.equal(broad.reason, 'broad-none');
  assert.equal(DUP_FACTOR, 0.3);
  assert.equal(EXPLORE_SHARE, 0.15);
});

test('停用词永远抽不到，也不吃名额；返回值列出停用词与原因', () => {
  const good = Array.from({length: 40}, (_, i) => ({
    word: `plain ${tag(i)}`,
    weight: 1,
    yieldCats: 0,
    cats: 3,
  }));
  const junk = [
    {word: 'christmas cards', weight: 9, yieldCats: 0, cats: 9},
    {word: 'basket', weight: 9, yieldCats: 0, cats: 10},
    {word: 'oxo garlic press', weight: 9, yieldCats: 0, cats: 4},
    {word: 'adult novelty', weight: 9, yieldCats: 3, cats: 3},
  ];
  const r = pickWeightedWords([...good, ...junk], {count: 20, seedTag: 'stop-test'});
  assert.equal(r.words.length, 20, '停用词不占名额，仍抽满 20 个');
  assert.equal(new Set(r.words).size, 20);
  const stoppedWords = r.stopped.map((x) => x.word).sort();
  assert.deepEqual(stoppedWords, ['adult novelty', 'basket', 'christmas cards', 'oxo garlic press']);
  for (const s of r.stopped) assert.ok(!r.words.includes(s.word), `停用词 ${s.word} 不能被抽到`);
  assert.equal(r.stopped.find((x) => x.word === 'adult novelty').reason, 'restricted');
});

test('降权词确实更难被抽到（靠权重，不靠删）', () => {
  // weight 都给 1，只看清理因子：christmas card 是节日降权 0.4，door stop 不降权
  const entries = [
    {word: 'christmas card', weight: 1, yieldCats: 1, cats: 3},
    {word: 'door stop', weight: 1, yieldCats: 1, cats: 3},
  ];
  let down = 0;
  let keep = 0;
  for (let i = 0; i < 400; i += 1) {
    const r = pickWeightedWords(entries, {count: 1, seedTag: `w-${i}`});
    if (r.words[0] === 'christmas card') down += 1;
    else keep += 1;
  }
  assert.ok(keep > down * 1.8, `降权词应明显更少被抽到（keep ${keep} / down ${down}）`);
  assert.ok(down > 0, '降权不等于删掉，仍有抽到的机会');
});

test('近重复：组键归一；同组只留权重最高的那个不降权，其余 ×0.3', () => {
  assert.equal(duplicateKey('dog leash for large dogs'), duplicateKey('retractable dog leash'));
  assert.equal(duplicateKey('dog leash for large dogs'), duplicateKey('dog leash'));
  assert.equal(duplicateKey('storage bins with lids'), duplicateKey('stackable storage bins'));
  assert.notEqual(duplicateKey('jewelry box'), duplicateKey('storage box'), '不同商品不能被并成一组');
  assert.notEqual(duplicateKey('dog leash'), duplicateKey('dog leash holder'), '带 holder 的是另一种商品');

  const entries = [
    {word: 'dog leash', weight: 1, yieldCats: 1, cats: 5},
    {word: 'retractable dog leash', weight: 1, yieldCats: 1, cats: 5},
    {word: 'door stop', weight: 1, yieldCats: 1, cats: 5},
  ];
  let leash = 0;
  let retract = 0;
  for (let i = 0; i < 400; i += 1) {
    const r = pickWeightedWords(entries, {count: 1, seedTag: `dup-${i}`});
    if (r.words[0] === 'dog leash') leash += 1;
    if (r.words[0] === 'retractable dog leash') retract += 1;
  }
  assert.ok(leash > retract * 2, `同组第二个应明显更难抽到（主 ${leash} / 重复 ${retract}）`);
  assert.ok(retract > 0, '重复词只是降权，不是删掉');
});

test('探索池：按占比留名额从全体均匀抽，改占比不影响主抽样，同 seed 可复现', () => {
  const entries = Array.from({length: 60}, (_, i) => ({
    word: `narrow ${tag(i)}`,
    weight: 1,
    yieldCats: 0,
    cats: 2,
  }));
  const opts = {count: 20, seedTag: 'explore-seed', suggested: []};
  const withExplore = pickWeightedWords(entries, opts);
  const again = pickWeightedWords(entries, opts);
  assert.deepEqual(withExplore.words, again.words, '同 seed 可复现');
  assert.equal(withExplore.words.length, 20);
  assert.equal(new Set(withExplore.words).size, 20, '主抽样与探索池不重复');
  const noExplore = pickWeightedWords(entries, {...opts, exploreShare: 0});
  const exploreN = Math.floor(20 * EXPLORE_SHARE);
  assert.equal(exploreN, 3);
  assert.deepEqual(noExplore.words.slice(0, 17), withExplore.words.slice(0, 17), '改探索占比不该动主抽样');
  assert.equal(withExplore.words.slice(17).length, 3, '探索名额 = floor(数量 × 15%)');
});

test('探索池能捞到主抽样几乎抽不到的极低权重词（避免越筛越窄）', () => {
  const entries = Array.from({length: 39}, (_, i) => ({word: `strong ${tag(i)}`, weight: 1, yieldCats: 0, cats: 2}));
  entries.push({word: 'long shot', weight: 0.01, yieldCats: 0, cats: 2});
  let found = null;
  for (let i = 0; i < 300 && !found; i += 1) {
    const r = pickWeightedWords(entries, {count: 10, seedTag: `e-${i}`});
    if (r.words.slice(-1)[0] === 'long shot') found = `e-${i}`;
  }
  assert.ok(found, '探索位应能抽到极低权重词');
  const r = pickWeightedWords(entries, {count: 10, seedTag: found, exploreShare: 0});
  assert.ok(!r.words.includes('long shot'), '同一 seed 关掉探索池就抽不到极低权重词');
});

test('真实词库演练：停用词按规则命中、绝不出现在结果里，抽满 120 个', () => {
  const bank = bankUS();
  const entries = bank.map((x) => ({
    word: x.word,
    weight: wordBankWeight(x),
    yieldCats: Math.max(0, Number(x.yieldCats) || 0),
    cats: Math.max(0, Number(x.cats) || 0),
  }));
  const expectedStops = entries.filter((e) => seedDisposition(e.word, e).action === 'stop').length;
  const r = pickWeightedWords(entries, {count: 120, seedTag: '20261223'});
  assert.equal(r.words.length, 120);
  assert.equal(new Set(r.words).size, 120, '不重复');
  assert.ok(expectedStops > 30, `重算后的词库应能停用一批垃圾词（实际 ${expectedStops}）`);
  assert.equal(r.stopped.length + r.droppedTaboo.length, expectedStops + r.droppedTaboo.length);
  assert.equal(r.stopped.length, expectedStops, '不该有正常词被误停');
  for (const s of r.stopped) {
    const entry = entries.find((e) => e.word === s.word);
    // 只有违规词允许带战绩被停
    if (s.reason !== 'restricted') assert.equal(entry.yieldCats, 0, `${s.word} 有战绩不该被硬停`);
    assert.ok(!r.words.includes(s.word), `停用词 ${s.word} 出现在结果里`);
  }
});

test('重算词库：按词并集保留重算不出的旧词，整站算不出的站点沿用旧词库（评审重要-1）', () => {
  const sites = {US: [{word: 'new-us'}, {word: 'both', yieldCats: 1}]};
  const oldUs = [
    {word: 'both', yieldCats: 0},
    {word: 'old-us', yieldCats: 1},
  ];
  const de = [{word: 'alt'}, {word: 'neu'}];
  const kept = mergeLegacySites(sites, {US: oldUs, DE: de});
  assert.deepEqual(kept, [
    {site: 'US', added: 1, keptWhole: false, total: 3},
    {site: 'DE', added: 2, keptWhole: true, total: 2},
  ]);
  assert.deepEqual(sites.US[0], {word: 'new-us'}, '重算到的词用新战绩');
  assert.equal(sites.US.find((x) => x.word === 'both').yieldCats, 1, '同名词不拿旧战绩覆盖新战绩');
  assert.ok(
    sites.US.some((x) => x.word === 'old-us' && x.yieldCats === 1),
    '重算不出的旧词按并集保留',
  );
  assert.equal(sites.DE.length, 2, '重算不出的站点沿用旧词库');
  assert.deepEqual(mergeLegacySites({US: []}, {}), [], '旧词库为空不报错');
  assert.deepEqual(mergeLegacySites({US: [{word: 'a'}]}, {US: [{word: 'a'}]}), [], '旧词全都在新结果里就不动');
});

test('画像建议词不经过清理（评审重要-2）：在词库内、零产出、单个词也保留并吃 ×2.5', () => {
  const entries = [
    {word: 'bookend', weight: 1, yieldCats: 0, cats: 0},
    {word: 'linocut', weight: 1, yieldCats: 0, cats: 0},
    {word: 'plain ab', weight: 1, yieldCats: 1, cats: 3},
    {word: 'basket', weight: 1, yieldCats: 0, cats: 9},
  ];
  const guarded = pickWeightedWords(entries, {count: 4, seedTag: 'sugg', suggested: ['bookend', 'linocut']});
  assert.deepEqual(
    guarded.stopped.map((x) => x.word),
    ['basket'],
    '只有非建议的零产出单词被停',
  );
  assert.ok(guarded.words.includes('bookend') && guarded.words.includes('linocut'), '建议词即使在词库内也不能被停用');
  const plain = pickWeightedWords(entries, {count: 4, seedTag: 'sugg'});
  assert.deepEqual(plain.stopped.map((x) => x.word).sort(), ['basket', 'bookend', 'linocut']);
});

test('接线：run-setup 把战绩字段传进抽词，并打印停用词数', () => {
  const src = readFileSync(join(REPO, 'selection-engine/programs/blueocean/run-setup-directions.mjs'), 'utf8');
  assert.match(src, /yieldCats:\s*Math\.max\(0,\s*Number\(x\?\.yieldCats\)/);
  assert.match(src, /cats:\s*Math\.max\(0,\s*Number\(x\?\.cats\)/);
  assert.match(src, /词库清理：停用 \$\{picked\.stopped\.length\}/);
  assert.match(src, /site:\s*SITE/, '站点要传给抽词，DE 站不套英语单个泛词规则');
});
