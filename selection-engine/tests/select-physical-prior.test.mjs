// tests/select-physical-prior.test.mjs — "实测形态通过率表"与它接进流程后的几处行为（离线，不花积分）
//
// 2026-12-03 夜的体检结论：当天 700 多次详情只有约四分之一过得了重量运费线，而选谁查详情、先扫哪个类目、
// 用哪些方向词，都没用上"以前什么能过"的经验。这里钉住：
//   ① 表本身：只记判得了的；平滑、样本下限、分层线、分带线都按文件头的常量走
//   ② 发现层捞到的品跟着类目走下去（以前排序那一步弄丢，"直接用捞到的品判"一次都没走通）；太少才补 1 页
//   ②b 发现层的品和补拉的品是同一个 ASIN 时不许崩（2026-12-04 真跑里 4 个类目崩了 3 个）
//   ②c 换一批词必须换没捞过的   ②d 验类目先只看大盘，判不死的才补查占比
//   ②e 过了大盘的类目按节点精准捞品   ②f 类目走势只给缓存里有的 / 出了可做的类目查
//   ②g 老出货类目回锅：战绩里出过可做的类目直接进池子，货按节点捞
//   ②h 按节点精准捞来的行，子类目列表里没有本节点的照样算在本类目（服务端已按节点筛过）
//   ②i 已知大牌的品在判品这里就降待核   ②j 详情只打在救得了的待核上
//   ②k 刚扫过又没出货的类目几天内不重复扫   ②l 出过可做的类目整批排在最前面
//   ③ 类目按实测通过率分层、方向词按带取、详情候选同档内按把握排
//   ④ 详情分轮查，出够就停；全栽的照旧查满再判"整批超重"
//   ⑤ 跑完把本轮详情学进表；查过的标记不会被下一轮重置
// 流程级用例（②–⑧）按行为域拆到同目录 select-physical-prior-*.test.mjs，共用夹具在 _select-physical-prior-helpers.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmp, P, KEY, LINES, feed} from './_select-physical-prior-helpers.mjs';

const {applyProductDetails} = await import('../programs/select/rules.mjs');

test('① 过没过：缺重量 / 缺运费 / 哨兵值都判不了（null），判得了的才给 true / false', () => {
  assert.equal(P.physicalPassOf({weightKg: 0.5, fulfillmentShare: 0.2, ...LINES}), true);
  assert.equal(P.physicalPassOf({weightKg: 1.5, fulfillmentShare: 0.2, ...LINES}), false, '超重');
  assert.equal(P.physicalPassOf({weightKg: 0.5, fulfillmentShare: 0.3, ...LINES}), false, '运费占售价超线');
  assert.equal(P.physicalPassOf({weightKg: null, fulfillmentShare: 0.2, ...LINES}), null, '重量没采到');
  assert.equal(P.physicalPassOf({weightKg: 0.5, fulfillmentShare: null, ...LINES}), null, '运费没采到');
  assert.equal(P.physicalPassOf({weightKg: 0, fulfillmentShare: 0.2, ...LINES}), null, '0 是哨兵，不当真重量');
  assert.equal(
    P.physicalPassOf({weightKg: 0.5, fulfillmentShare: 0.2, weightKgMax: null, fulfillmentShareMax: null}),
    null,
    '两条线都没开就不判',
  );
});

test('① 记表：只记判得了的；总通过率、售价档、名词、节点、标题词各记各的；按站点分开', () => {
  const prior = P.recordPhysicalProbes(P.emptyPhysicalPrior(), KEY, [
    {title: 'Wooden Storage Box Organizer', price: 19.99, categoryName: 'Storage Boxes', nodeId: 'b1', passed: false},
    {title: 'Stainless Steel Coat Hooks', price: 28, categoryName: 'Coat Hooks', nodeId: 'h1', passed: true},
    {title: ' Coat Hooks ', price: 30, categoryName: 'Robe & Towel Hooks', nodeId: 'h2', passed: true},
    {title: 'x', price: 20, categoryName: 'Coat Hooks', nodeId: 'h1', passed: null},
  ]);
  const s = prior.sites[KEY];
  assert.deepEqual(s.base, {probed: 3, passed: 2}, '判不了的那条不进表');
  assert.deepEqual(s.byPrice['0-22'], {probed: 1, passed: 0});
  assert.deepEqual(s.byPrice['26-30'], {probed: 1, passed: 1});
  assert.deepEqual(s.byPrice['30-36'], {probed: 1, passed: 1});
  assert.deepEqual(s.byNode.h1, {probed: 1, passed: 1}, '判不了的那条也不计入节点');
  assert.deepEqual(s.byNoun.hook, {probed: 2, passed: 2}, '类目名去复数：Hooks → hook，& 两段都算');
  assert.deepEqual(s.byNoun.box, {probed: 1, passed: 0});
  assert.equal(s.byToken.storage.probed, 1);
  assert.equal(P.physicalPriorKey({platform: 'amazon', site: 'DE'}) in prior.sites, false, '别的站点不受影响');
  // 不改入参
  assert.equal(P.emptyPhysicalPrior().sites[KEY], undefined);
});

test('① 平滑与下限：样本少的往总通过率靠；名词不到 8 条、节点不到 5 条不参与', () => {
  const base = P.emptyPhysicalPrior();
  // 60 条全过做底
  let prior = feed(base, Array(60).fill(true));
  // 名词 rack：7 条全栽（不够下限）→ 不给数
  prior = P.recordPhysicalProbes(
    prior,
    KEY,
    Array.from({length: 7}, () => ({
      title: 'Rack',
      price: 30,
      categoryName: 'Storage Racks',
      nodeId: 'r1',
      passed: false,
    })),
  );
  assert.equal(P.nounPassRate(prior, KEY, 'rack'), null, '7 条不够');
  // 再来 1 条：够了，但平滑后不是 0，而是往总通过率靠
  prior = P.recordPhysicalProbes(prior, KEY, [
    {title: 'Rack', price: 30, categoryName: 'Storage Racks', nodeId: 'r1', passed: false},
  ]);
  const r = P.nounPassRate(prior, KEY, 'rack');
  assert.equal(r.probed, 8);
  assert.ok(r.rate > 0.2 && r.rate < 0.7, `8 条全栽也要往总通过率靠，不是 0（实际 ${r.rate}）`);
  // 售价分档的边界
  assert.equal(P.priceBucketOf(21.99), '0-22');
  assert.equal(P.priceBucketOf(22), '22-26');
  assert.equal(P.priceBucketOf(45), '45+');
  assert.equal(P.priceBucketOf(null), null);
});

test('① 类目分层只有两档：核心名词实测出货少的沉底；实测好的和没数的都按正常排（留一验证里两者没差别）', () => {
  let prior = feed(P.emptyPhysicalPrior(), Array(40).fill(true).concat(Array(40).fill(false)));
  // hooks 类：20 条过了 16 个
  prior = P.recordPhysicalProbes(
    prior,
    KEY,
    Array.from({length: 20}, (_, i) => ({
      title: '',
      price: 27,
      categoryName: i < 10 ? 'Coat Hooks' : 'Robe Hooks',
      nodeId: `h${i}`,
      passed: i < 16,
    })),
  );
  // racks 类：30 条只过 2 个
  prior = P.recordPhysicalProbes(
    prior,
    KEY,
    Array.from({length: 30}, (_, i) => ({
      title: '',
      price: 35,
      categoryName: i < 15 ? 'Pot Racks' : 'Shoe Racks',
      nodeId: `k${i}`,
      passed: i < 2,
    })),
  );
  const good = P.categoryFormRate(prior, KEY, {name: 'Wall Hooks', nodeId: 'never-probed'});
  const bad = P.categoryFormRate(prior, KEY, {name: 'Bike Racks', nodeId: 'never-probed-2'});
  assert.equal(good.by, 'noun');
  assert.ok(good.rate > bad.rate);
  assert.equal(
    P.categoryFormTier(prior, KEY, {name: 'Wall Hooks', nodeId: 'never-probed'}),
    1,
    '实测好的不单独提前，按正常排',
  );
  assert.equal(P.categoryFormTier(prior, KEY, {name: 'Bike Racks', nodeId: 'never-probed-2'}), 2, '实测出货少的沉底');
  assert.equal(
    P.categoryFormTier(prior, KEY, {name: 'Reading & Writing Materials', nodeId: 'never-probed-3'}),
    1,
    '没数的类目按正常排（老行为）',
  );
  // 自己查过不到 5 条：还是借名词的；补到 5 条再用自己的
  const own1 = P.categoryFormRate(prior, KEY, {name: 'Bike Racks', nodeId: 'k0'});
  assert.equal(own1.by, 'noun', '自己只查过 1 条不够下限，借名词');
  prior = P.recordPhysicalProbes(
    prior,
    KEY,
    Array.from({length: 4}, () => ({title: '', price: 35, categoryName: 'Bike Racks', nodeId: 'k0', passed: true})),
  );
  const own5 = P.categoryFormRate(prior, KEY, {name: 'Bike Racks', nodeId: 'k0'});
  assert.equal(own5.by, 'node');
  assert.equal(own5.probed, 5);
  assert.equal(
    P.categoryFormTier(prior, KEY, {name: 'Bike Racks', nodeId: 'k0'}),
    1,
    '类目名不好听，但自己 5 条里 4 条能过 → 不沉底',
  );
  assert.equal(P.categoryFormRate(P.emptyPhysicalPrior(), KEY, {name: 'X', nodeId: 'y'}), null);
});

test('① 发现层售价构成：便宜品占比低的类目沉底；只在美国站美元、开了线时生效；品不够判不了按正常排', () => {
  const rows = (prices) => prices.map((price) => ({price}));
  const on = {site: 'US', currency: 'USD', enabled: true};
  assert.equal(P.indexPriceTier(rows([19.99, 21, 18.5, 27, 29]), on), 1, '便宜品占 60%：正常');
  assert.equal(P.indexPriceTier(rows([19.99, 21, 27, 29, 31, 33, 35, 36, 38, 40]), on), 2, '便宜品占 20%：沉底');
  assert.equal(P.indexPriceTier(rows(Array(9).fill(35)), on), 1, '只有 9 条，不够 10 条判不了：按正常排');
  assert.equal(P.indexPriceTier([], on), 1);
  assert.equal(P.indexPriceTier(null, on), 1);
  assert.equal(P.indexPriceTier(rows(Array(20).fill(40)), on), 2, '全是贵品：沉底');
  assert.equal(
    P.indexPriceTier(rows(Array(20).fill(40)), {site: 'DE', currency: 'EUR', enabled: true}),
    1,
    '德站没验证过，不生效',
  );
  assert.equal(
    P.indexPriceTier(rows(Array(20).fill(40)), {site: 'GB', currency: 'GBP', enabled: true}),
    1,
    '英站不生效',
  );
  assert.equal(
    P.indexPriceTier(rows(Array(20).fill(40)), {site: 'US', currency: 'USD', enabled: false}),
    1,
    '没开重量 / 履约费线就不生效',
  );
  assert.equal(P.indexPriceTier(rows(Array(20).fill(40)), {enabled: true}), 1, '没给站点币种不生效');
  // 0 / 负数 / 缺价不算条数
  assert.equal(
    P.indexPriceTier([...rows(Array(9).fill(40)), {price: 0}, {price: null}, {price: -1}], on),
    1,
    '坏价不算，只有 9 条有效 → 判不了',
  );
  assert.equal(P.indexPriceTier([{priceUsd: 19}, ...rows(Array(9).fill(40))], on), 2, '折成美元的价也认');
});

test('① 把握分：有数的才打；拖后腿的词 / 名词压低分，帮忙的抬高；永远夹在 (0,1) 里', () => {
  let prior = feed(P.emptyPhysicalPrior(), Array(50).fill(true).concat(Array(50).fill(false)));
  const obs = (title, categoryName, passed, n, nodeId) =>
    Array.from({length: n}, (_, i) => ({title, price: 27, categoryName, nodeId: `${nodeId}${i}`, passed}));
  prior = P.recordPhysicalProbes(prior, KEY, obs('Zebra Organizer', 'Drawer Organizers', false, 30, 'o'));
  prior = P.recordPhysicalProbes(prior, KEY, obs('Coat Hooks Alpha', 'Coat Hooks', true, 30, 'h'));
  assert.equal(P.physicalPassScore(P.emptyPhysicalPrior(), KEY, {title: 'x'}), null, '没有表不打分');
  const bad = P.physicalPassScore(prior, KEY, {
    title: 'Zebra Organizer',
    price: 27,
    categoryName: 'Drawer Organizers',
    nodeId: 'o1',
  });
  const good = P.physicalPassScore(prior, KEY, {
    title: 'Coat Hooks Alpha',
    price: 27,
    categoryName: 'Coat Hooks',
    nodeId: 'h1',
  });
  const mid = P.physicalPassScore(prior, KEY, {
    title: 'Unseen Thing',
    price: 27,
    categoryName: 'Unseen Category',
    nodeId: 'u1',
  });
  assert.ok(
    good.score > mid.score && mid.score > bad.score,
    `帮忙 ${good.score} > 没数 ${mid.score} > 拖后腿 ${bad.score}`,
  );
  assert.ok(bad.score > 0 && good.score < 1, '不打到 0 或 1');
  assert.ok(
    good.parts.some((p) => String(p.label).includes('核心名词')),
    '分是哪几块拼的要能看出来',
  );
  // 售价档有数时也参与：高价档全栽 → 同样的标题分数更低
  prior = P.recordPhysicalProbes(
    prior,
    KEY,
    obs('Unseen Thing', 'Unseen Category', false, 40, 'p').map((o) => ({...o, price: 48})),
  );
  const cheap = P.physicalPassScore(prior, KEY, {
    title: 'Unseen Thing',
    price: 27,
    categoryName: 'Unseen Category',
    nodeId: 'u1',
  });
  const pricey = P.physicalPassScore(prior, KEY, {
    title: 'Unseen Thing',
    price: 48,
    categoryName: 'Unseen Category',
    nodeId: 'u1',
  });
  assert.ok(cheap.score > pricey.score, '高价档实测全栽 → 分更低');
});

test('① 方向词按带取：出得了货的先取、没数的居中、出货少的最后；同一带里按种子轮换', () => {
  // 底率贴近实测（约 25%）：hook 20/20 算"出得了货"，rack 0/30 算"出货少"
  let prior = feed(P.emptyPhysicalPrior(), Array(20).fill(true).concat(Array(60).fill(false)));
  const obs = (categoryName, passed, n) =>
    Array.from({length: n}, (_, i) => ({title: '', price: 27, categoryName, nodeId: `${categoryName}${i}`, passed}));
  prior = P.recordPhysicalProbes(prior, KEY, obs('Coat Hooks', true, 20));
  prior = P.recordPhysicalProbes(prior, KEY, obs('Storage Racks', false, 30));
  const pool = ['coat hooks', 'wall hooks', 'pot rack', 'shoe rack', 'yoga strap', 'picnic blanket'];
  assert.deepEqual(P.directionWordBand(prior, KEY, 'coat hooks'), {
    band: 'good',
    rate: P.nounPassRate(prior, KEY, 'hook').rate,
    probed: 20,
    noun: 'hook',
  });
  assert.equal(P.directionWordBand(prior, KEY, 'pot rack').band, 'bad');
  assert.equal(P.directionWordBand(prior, KEY, 'yoga strap').band, 'mid', '没数的词算中间');
  // 取 4 个：两个 hooks 必进，剩下两个从"没数"里按种子轮换；rack 最后才轮到
  const a = P.pickDirectionWords(pool, {seed: 0, take: 4, prior, key: KEY});
  assert.deepEqual(a.slice(0, 2).sort(), ['coat hooks', 'wall hooks']);
  assert.ok(a.includes('yoga strap') && a.includes('picnic blanket'), '没数的两个都取到');
  assert.ok(!a.includes('pot rack') && !a.includes('shoe rack'), '出货少的没轮到');
  // 取 6 个：rack 排在最后
  const all = P.pickDirectionWords(pool, {seed: 3, take: 6, prior, key: KEY});
  assert.deepEqual(all.slice(0, 2).sort(), ['coat hooks', 'wall hooks']);
  assert.deepEqual(all.slice(4).sort(), ['pot rack', 'shoe rack']);
  // 没有表 / 全是没数的词：老行为，整个池子按种子轮换
  assert.deepEqual(P.pickDirectionWords(pool, {seed: 2, take: 3}), ['pot rack', 'shoe rack', 'yoga strap']);
  assert.deepEqual(P.pickDirectionWords(pool, {seed: 2, take: 3, prior: P.emptyPhysicalPrior(), key: KEY}), [
    'pot rack',
    'shoe rack',
    'yoga strap',
  ]);
  assert.deepEqual(P.pickDirectionWords(pool, {seed: 0, take: 99, prior, key: KEY}).length, 6);
});

test('① 表的读写：存得下读得回；版本不对 / 文件坏了 / 没给路径 → 空表，不拦路', () => {
  const file = join(tmp, 'physical-prior-test.json');
  const prior = feed(P.emptyPhysicalPrior(), [true, true, false]);
  assert.equal(P.savePhysicalPrior(file, prior), true);
  assert.deepEqual(P.loadPhysicalPrior(file), prior);
  assert.equal(P.savePhysicalPrior(null, prior), false);
  assert.deepEqual(P.loadPhysicalPrior(null), P.emptyPhysicalPrior());
  assert.deepEqual(P.loadPhysicalPrior(join(tmp, 'not-there.json')), P.emptyPhysicalPrior());
  const broken = join(tmp, 'physical-prior-broken.json');
  writeFileSync(broken, '{not json');
  assert.deepEqual(P.loadPhysicalPrior(broken), P.emptyPhysicalPrior());
  const old = join(tmp, 'physical-prior-old.json');
  writeFileSync(old, JSON.stringify({...prior, version: 999}));
  assert.deepEqual(P.loadPhysicalPrior(old), P.emptyPhysicalPrior(), '旧版本的表作废');
});

test('⑤ 查过的标记不会被下一批重置：分轮查详情时前几轮的事实要留着', () => {
  const rows = [
    {id: 'a', price: 20},
    {id: 'b', price: 20},
    {id: 'c', price: 20},
  ];
  const round1 = applyProductDetails(
    rows,
    new Map([['a', {fulfillmentFee: 4, weightKg: 0.5, platformFulfilled: true}]]),
  );
  const round2 = applyProductDetails(
    round1,
    new Map([['b', {fulfillmentFee: 9, weightKg: 2, platformFulfilled: true}]]),
  );
  assert.equal(round2.find((r) => r.id === 'a').detailLookedUp, true, '第一轮查过的不能被标回"没查过"');
  assert.equal(round2.find((r) => r.id === 'a').weightKg, 0.5, '采到的事实也留着');
  assert.equal(round2.find((r) => r.id === 'b').detailLookedUp, true);
  assert.equal(round2.find((r) => r.id === 'c').detailLookedUp, false, '没查过的仍是没查过');
});
