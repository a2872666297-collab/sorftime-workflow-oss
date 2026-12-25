// word-bank.test.mjs — 验证词库 + 按种子随机抽（2026-12-04 用户定调：方向词只用真翻出过货的，每轮随机抽）
//
// 锁住的事：
//   ① 同一种子抽出来一样（能复现）、不重复、够数；换种子换一批；结果跟词库文件的行序无关
//   ② 按大类分层、各层轮流出词 → 首批词摊在不同行业
//   ③ 今天翻过的词少抽、近几天翻过的次之；④ 形态表分带只影响抽到的概率
//   ⑤ 本站没有验证词就借同语言站点的词（英国站借美国站）；德语站不借英语词；没有隐赚榜的站点不借
//   ⑥ 词库没有 / 坏了 / 太少又借不到 → null，调用方退回站点词表
//   ⑦ 读词库、按调用台账算"最近翻过"（上海日）；⑧ 名额按权重分、层不够就让
//   ⑨ 流程照抽样顺序翻，不再轮换；⑩ 入口接线；⑪ 仓库里的词库文件本身是好的
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {offlineEnv} from './_offline.mjs';

const tmp = offlineEnv();
const here = dirname(fileURLToPath(import.meta.url));
const W = await import('../programs/select/direction-words.mjs');
const {NARROW} = await import('../programs/select/rules.mjs');
const {runFlow, stageIndexMarkets} = await import('../programs/select/flow.mjs');
const {startRun} = await import('../platforms/core/budget.mjs');
const {finishTrace} = await import('../runtime/trace.mjs');

/** 词库夹具：{站点: {大类: 几个词}} → 每个词一条战绩（真实词库里的词都是小写，夹具也一样） */
const bankOf = (sites) => ({
  asOf: '2026-12-04',
  minRows: 5,
  sites: Object.fromEntries(
    Object.entries(sites).map(([site, cats]) => [
      site,
      Object.entries(cats).flatMap(([topCat, n]) =>
        Array.from({length: n}, (_, i) => ({
          word: `${site.toLowerCase()}-${topCat.toLowerCase()}-${i}`,
          topCat,
          rows: 20,
          judgeable: 5,
          cats: 5,
          knownCats: 0,
          yieldCats: 0,
          calls: 1,
          lastDay: '2026-12-04',
        })),
      ),
    ]),
  ),
});
const flat = (n, over = {}) => ({
  asOf: '2026-12-04',
  sites: {US: Array.from({length: n}, (_, i) => ({word: `w${i}`, topCat: 'X', ...over}))},
});

test('① 同一种子抽出来一样、不重复、够数；换种子换一批；词库文件的行序不影响结果', () => {
  const bank = bankOf({US: {'Home & Kitchen': 40, 'Pet Supplies': 40, 'Toys & Games': 40}});
  const a = W.sampleDirections({bank, site: 'US', seed: 's1', count: 24});
  assert.deepEqual(a.words, W.sampleDirections({bank, site: 'US', seed: 's1', count: 24}).words, '同一种子要能复现');
  assert.equal(a.words.length, 24);
  assert.equal(new Set(a.words).size, 24, '不许重复');
  assert.deepEqual(
    [a.source, a.site, a.borrowedFrom, a.size, a.asOf],
    ['validated-bank', 'US', null, 120, '2026-12-04'],
  );
  assert.notDeepEqual(a.words, W.sampleDirections({bank, site: 'US', seed: 's2', count: 24}).words, '换种子换一批');
  const shuffled = JSON.parse(JSON.stringify(bank));
  shuffled.sites.US.reverse();
  assert.deepEqual(
    W.sampleDirections({bank: shuffled, site: 'US', seed: 's1', count: 24}).words,
    a.words,
    '结果只跟种子和词库内容有关',
  );
  assert.match(W.describeWordSample(a), /^验证词库随机抽：US 站验证词库 120 个词（词库算于 2026-12-04）$/);
  assert.equal(W.describeWordSample(null), '');
});

test('② 按大类分层、各层轮流出词：开头几个词来自不同大类，各大类的名额按词数分', () => {
  const bank = bankOf({US: {'Home & Kitchen': 60, 'Pet Supplies': 30, 'Toys & Games': 30}});
  const catOf = (w) => bank.sites.US.find((x) => x.word === w)?.topCat;
  const s = W.sampleDirections({bank, site: 'US', seed: 'layer', count: 30});
  assert.ok(
    s.words.every((w) => catOf(w)),
    `抽出来的词都要能在词库里找到：${s.words.join(', ')}`,
  );
  assert.equal(
    new Set(s.words.slice(0, 3).map(catOf)).size,
    3,
    `开头 3 个词要来自 3 个不同大类：${s.words.slice(0, 3).join(', ')}`,
  );
  const n = {};
  for (const w of s.words) n[catOf(w)] = (n[catOf(w)] ?? 0) + 1;
  assert.equal(n['Home & Kitchen'], 15, '词多一倍的层名额多一倍');
  assert.equal(n['Pet Supplies'] + n['Toys & Games'], 15);
  assert.ok(Math.abs(n['Pet Supplies'] - n['Toys & Games']) <= 1, `同样大的两层名额要齐：${JSON.stringify(n)}`);
  assert.equal(
    Object.values(n).reduce((x, y) => x + y, 0),
    30,
  );
});

test('③ 今天翻过的词少抽（×0.25）、近几天翻过的次之（×0.5）', () => {
  const bank = flat(60);
  const recency = new Map(bank.sites.US.slice(0, 20).map((x, i) => [x.word, i < 10 ? 'today' : 'recent']));
  let today = 0;
  let recent = 0;
  for (let i = 0; i < 40; i += 1) {
    const s = W.sampleDirections({bank, site: 'US', seed: `s${i}`, count: 12, recency});
    today += s.words.filter((w) => recency.get(w) === 'today').length;
    recent += s.words.filter((w) => recency.get(w) === 'recent').length;
  }
  // 40 轮 × 12 个 = 480 个名额；不降权的话各 80 个。降权后 today 约 25、recent 约 50
  assert.ok(today < recent, `今天翻过的要比近几天翻过的更少抽：today ${today} / recent ${recent}`);
  assert.ok(today < 40 && recent < 70, `降权后要明显少于不降权的 80：today ${today} / recent ${recent}`);
  assert.equal(W.wordWeight({word: 'a'}), 1);
  assert.equal(W.wordWeight({word: 'a'}, {recent: 'today'}), W.WORD_WEIGHTS.today);
  assert.equal(W.wordWeight({word: 'a'}, {recent: 'recent'}), W.WORD_WEIGHTS.recent);
  assert.equal(W.wordWeight({word: 'a'}, {band: 'good'}), W.WORD_WEIGHTS.good);
  assert.equal(W.wordWeight({word: 'a'}, {band: 'bad'}), W.WORD_WEIGHTS.bad);
  assert.equal(W.wordWeight({word: 'a'}, {band: 'mid'}), 1);
  assert.equal(W.wordWeight({word: 'a'}, {recent: 'today', band: 'bad'}), W.WORD_WEIGHTS.today * W.WORD_WEIGHTS.bad);
});

test('④ 形态表分带算进权重：说这个词出得了货的多抽、出货少的少抽，但不排除', () => {
  const bank = flat(60);
  const bandOf = (w) => (Number(w.slice(1)) < 20 ? 'good' : Number(w.slice(1)) < 40 ? 'bad' : 'mid');
  const n = {good: 0, mid: 0, bad: 0};
  for (let i = 0; i < 40; i += 1) {
    for (const w of W.sampleDirections({bank, site: 'US', seed: `s${i}`, count: 12, bandOf}).words) n[bandOf(w)] += 1;
  }
  // 权重 1.5 : 1 : 0.5，各 20 个词 → 480 个名额里约 240 / 160 / 80
  assert.ok(n.good > n.mid && n.mid > n.bad, `要多抽 good、少抽 bad：${JSON.stringify(n)}`);
  assert.ok(n.bad > 0, 'bad 只是少抽，不排除');
});

test('⑤ 本站没有验证词就借同语言站点的词（英国站借美国站）；德语站不借英语词；没有隐赚榜的站点不借', () => {
  const bank = bankOf({US: {'Home & Kitchen': 30}});
  const gb = W.sampleDirections({bank, platform: 'amazon', site: 'GB', seed: 'x', count: 12});
  assert.equal(gb.borrowedFrom, 'US');
  assert.ok(
    gb.words.every((w) => bank.sites.US.some((e) => e.word === w)),
    '借来的是美国站验证过的词',
  );
  assert.match(W.describeWordSample(gb), /^验证词库随机抽：GB 站自己还没有验证词，借 US 站的词开局/);
  assert.equal(
    W.sampleDirections({bank, platform: 'amazon', site: 'DE', seed: 'x', count: 12}),
    null,
    '德语站的站点词表和英语站不是同一份，不借',
  );
  assert.equal(
    W.sampleDirections({bank, platform: 'shopee', site: 'SG', seed: 'x', count: 12}),
    null,
    '没有隐赚榜的站点不借',
  );
  const own = bankOf({US: {'Home & Kitchen': 30}, DE: {Haustier: 30}});
  const de = W.sampleDirections({bank: own, platform: 'amazon', site: 'DE', seed: 'x', count: 12});
  assert.equal(de.borrowedFrom, null, '本站自己的词够就不借');
  assert.ok(de.words.every((w) => w.startsWith('de-')));
  const mix = bankOf({US: {'Home & Kitchen': 30}, GB: {'Pet Supplies': 3}});
  const m = W.sampleDirections({bank: mix, platform: 'amazon', site: 'GB', seed: 'x', count: 12});
  assert.equal(m.borrowedFrom, 'US');
  assert.equal(m.size, 33, '本站自己那几个词留着，不够的部分借');
});

test('⑥ 词库没有、坏了、本站词太少又借不到 → null（调用方退回站点词表）；够用但不够数 → 全给', () => {
  assert.equal(W.sampleDirections({bank: null, site: 'US', seed: 'x', count: 12}), null);
  assert.equal(W.sampleDirections({bank: {asOf: 'x'}, site: 'US', seed: 'x', count: 12}), null);
  assert.equal(
    W.sampleDirections({bank: {asOf: 'x', sites: {US: [{word: 'a'}, {word: 'b'}]}}, site: 'US', seed: 'x', count: 12}),
    null,
    '少于 WORD_WEIGHTS.minWords 个不算词库',
  );
  assert.equal(
    W.sampleDirections({bank: flat(10), site: 'US', seed: 'x', count: 0}).words.length,
    0,
    '要 0 个就给 0 个，不报错',
  );
  const s = W.sampleDirections({
    bank: {asOf: 'x', sites: {US: [...flat(10).sites.US, {word: ' W3 '}]}},
    site: 'US',
    seed: 'x',
    count: 48,
  });
  assert.equal(s.words.length, 10, '要 48 个只有 10 个就全给；大小写 / 首尾空格不同的同一个词算一个');
  assert.ok(s.words.includes('w3') && !s.words.includes(' W3 '));
});

test('⑦ 读词库：文件没有 / 坏 JSON / 结构不对 → null；按调用台账算"最近翻过"用上海日，只认本站的隐赚榜调用', () => {
  const dir = mkdtempSync(join(tmp, 'wb-'));
  assert.equal(W.loadWordBank(null), null);
  assert.equal(W.loadWordBank(join(dir, 'nope.json')), null);
  writeFileSync(join(dir, 'bad.json'), '{oops');
  assert.equal(W.loadWordBank(join(dir, 'bad.json')), null);
  writeFileSync(join(dir, 'shape.json'), JSON.stringify({asOf: 'x', sites: []}));
  assert.equal(W.loadWordBank(join(dir, 'shape.json')), null);
  writeFileSync(join(dir, 'ok.json'), JSON.stringify({asOf: '2026-12-04', sites: {US: [{word: 'a'}]}}));
  assert.equal(W.loadWordBank(join(dir, 'ok.json')).sites.US[0].word, 'a');

  // 这一轮是上海日 2026-12-05：台账里 UTC 12-04 17:00 = 上海 12-05 01:00，算"今天"
  const line = (tool, site, word, at) => JSON.stringify({tool, args: {amz_site: site, search_name: word}, at});
  writeFileSync(
    join(dir, 'ledger.jsonl'),
    [
      line('potential_product', 'US', 'Today Word', '2026-12-04T17:00:00Z'),
      line('potential_product', 'US', 'recent word', '2026-12-03T10:00:00Z'),
      line('potential_product', 'US', 'old word', '2026-11-20T10:00:00Z'),
      line('potential_product', 'DE', 'other site', '2026-12-05T01:00:00Z'),
      line('product_detail', 'US', 'not index', '2026-12-05T01:00:00Z'),
      '{broken line',
      line('potential_product', 'US', 'both word', '2026-12-04T17:00:00Z'),
      line('potential_product', 'US', 'both word', '2026-12-02T02:00:00Z'),
    ].join('\n'),
  );
  const us = W.recentIndexWords({ledgerFile: join(dir, 'ledger.jsonl'), site: 'us', day: '2026-12-05'});
  assert.deepEqual(Object.fromEntries(us), {'today word': 'today', 'recent word': 'recent', 'both word': 'today'});
  assert.equal(
    W.recentIndexWords({ledgerFile: join(dir, 'ledger.jsonl'), site: 'DE', day: '2026-12-05'}).get('other site'),
    'today',
  );
  assert.equal(
    W.recentIndexWords({ledgerFile: join(dir, 'ledger.jsonl'), site: 'US', day: '2026-12-01'}).size,
    0,
    '窗口外的都算没翻过',
  );
  assert.equal(W.recentIndexWords({ledgerFile: join(dir, 'nope.jsonl'), site: 'US', day: '2026-12-05'}).size, 0);
  assert.equal(W.recentIndexWords({ledgerFile: join(dir, 'ledger.jsonl'), site: 'US', day: null}).size, 0);
});

test('⑧ 名额按层内权重和分（最大余数法）；某层词不够就把名额让出来；各层都满了不硬塞', () => {
  assert.deepEqual(
    W.allocateByWeight(
      [
        {size: 100, weight: 1},
        {size: 100, weight: 3},
      ],
      20,
    ),
    [5, 15],
  );
  assert.deepEqual(
    W.allocateByWeight(
      [
        {size: 2, weight: 10},
        {size: 100, weight: 10},
      ],
      20,
    ),
    [2, 18],
    '第一层只有 2 个词，多的名额给第二层',
  );
  assert.deepEqual(
    W.allocateByWeight(
      [
        {size: 3, weight: 1},
        {size: 2, weight: 1},
      ],
      10,
    ),
    [3, 2],
    '都满了就只给 5 个',
  );
  assert.deepEqual(
    W.allocateByWeight(
      [
        {size: 5, weight: 0},
        {size: 5, weight: 1},
      ],
      4,
    ),
    [0, 4],
    '权重 0 的层不抽',
  );
  assert.deepEqual(
    W.allocateByWeight(
      [
        {size: 5, weight: 1},
        {size: 5, weight: 1},
      ],
      0,
    ),
    [0, 0],
  );
  assert.deepEqual(W.allocateByWeight([], 4), []);
});

/** 隐赚路线的最小假端点：每个词翻回一个类目、每页 rows 条（第 2 页起没新货）；listBoard 记进 calls.board */
function boardAdapter(calls, perWord) {
  const nameOf = Object.fromEntries(
    Object.values(perWord)
      .flat()
      .map((c) => [c.nodeId, c.name]),
  );
  const product = (nodeId, name, k) => ({
    id: `${nodeId}-${k}`,
    title: `${name} Style ${k}`,
    price: 27.99,
    salesMonthly: 300,
    reviewCount: 30,
    star: 4.5,
    onlineDate: '2026-04-01',
    taxonomy: {
      category: {name: 'Home & Kitchen', nodeId: 'kitchen'},
      subCategory: {name, nodeId, rank: 120 + (k % 97)},
    },
    subCategories: [{name, nodeId, rankInSub: 120 + (k % 97)}],
  });
  calls.board ??= [];
  return {
    platform: 'amazon',
    site: 'US',
    currency: 'USD',
    pageSize: 20,
    salesPaging: 'paged',
    labels: {id: 'ASIN', fulfillment: 'FBA', currency: '$'},
    caps: {
      opportunityBoard: true,
      bestSellers: true,
      keywords: true,
      keywordCpc: true,
      adData: true,
      fulfillmentShare: true,
      productFacts: true,
      categoryTrend: false,
      chinaSeller: true,
      ownedShare: true,
      seasonFlag: true,
      subCategoryRank: true,
    },
    async findMarkets() {
      calls.findMarkets = (calls.findMarkets ?? 0) + 1;
      return [];
    },
    async getMarket(rec) {
      calls.market.push(String(rec.id));
      return {
        id: rec.id,
        name: rec.name,
        demand: {avgPrice: 27, monthlySalesVolume: 20000},
        competition: {
          chinaSellerShare: 50,
          amazonOwnedShare: 1,
          top3BrandShare: 20,
          avgReviewCount: 150,
          newProduct3mShare: 15,
        },
        platformPeakSeason: '均衡',
        quality: {returnRate: 3.5},
      };
    },
    async listKeywords(nodeId) {
      calls.keywords.push(String(nodeId));
      return [
        {keyword: nameOf[String(nodeId)]?.toLowerCase() ?? 'tray', searchVolume: 18000, cpc: 0.5, purchaseCvr: 15},
      ];
    },
    async listBestSellers(opts) {
      calls.sales ??= [];
      calls.sales.push(String(opts.nodeId));
      return {pageCount: 1, products: []};
    },
    async listBoard({term, page = 1}) {
      calls.board.push({term, page});
      const cats = perWord[term] ?? [];
      return {
        products: cats.flatMap((c) =>
          Array.from({length: page === 1 ? c.rows : 0}, (_, i) => product(c.nodeId, c.name, i + 1)),
        ),
        pageCount: 2,
      };
    },
    async getDetail(id) {
      calls.details.push(id);
      return {id, weightKg: 0.4, fulfillmentFee: 4.8, platformFulfilled: true, sellerCountry: 'CN'};
    },
  };
}
const base = {
  preset: 'selection-low-barrier',
  platform: 'amazon',
  site: 'US',
  usingDefaultDirections: true,
  markets: 1,
  perMarket: 4,
  maxPerType: 2,
  source: 'index',
  indexOnly: true,
  salesPages: 1,
  namesPerMarket: 1,
  pagesPerName: 1,
  adShareMax: 0.5,
  deep: 0,
  patentScreen: false,
  historyFile: null,
  ledgerFile: null,
  physicalPriorFile: null,
  categories: 1,
  zeroStreak: 0,
  product: {...NARROW.product, priceMin: 18, priceMax: 55, reviewMax: 150, fulfillmentShareMax: 0.25, weightKgMax: 1},
  market: {...NARROW.market, priceMin: 18, priceMax: 55},
};
const firstPageTerms = (calls) => calls.board.filter((x) => x.page === 1).map((x) => x.term);

test('⑨ 流程照抽样顺序翻：首批翻的就是抽出来的前几个词，不再轮换、不按形态分带重排；没走验证词库时照旧轮换', async () => {
  const perWord = Object.fromEntries(
    Array.from({length: 6}, (_, i) => [`w${i}`, [{nodeId: `n${i}`, name: `Cat ${i} Trays`, rows: 12}]]),
  );
  const order = ['w3', 'w1', 'w5', 'w0', 'w2', 'w4'];
  const sample = {source: 'validated-bank', site: 'US', borrowedFrom: null, size: 6, asOf: null, count: 6};
  const calls = {market: [], details: [], keywords: []};
  startRun({label: 'wb-flow', maxCalls: 200});
  const rep = await runFlow(join(tmp, 'wb-flow'), {
    now: new Date('2026-12-03T08:00:00Z'),
    adapter: boardAdapter(calls, perWord),
    useLocal: false,
    settings: {...base, directions: order, directionSample: sample, directionsPerRun: 6, indexSeedCount: 3, seed: 5},
    log: () => {},
  });
  finishTrace('completed');
  assert.deepEqual(
    firstPageTerms(calls).slice(0, 3),
    ['w3', 'w1', 'w5'],
    `首批要按抽样顺序翻：${JSON.stringify(calls.board)}`,
  );
  assert.deepEqual(rep.meta.directionSample, sample, '报告口径要能追到词从哪来');
  assert.equal(calls.findMarkets ?? 0, 0, '不走按类目名搜的老路');

  // 对照：没走验证词库，同一批词按种子轮换 → 顺序和给进来的不一样
  const calls2 = {market: [], details: [], keywords: []};
  startRun({label: 'wb-flow-plain', maxCalls: 200});
  await runFlow(join(tmp, 'wb-flow-plain'), {
    now: new Date('2026-12-03T08:00:00Z'),
    adapter: boardAdapter(calls2, perWord),
    useLocal: false,
    settings: {...base, directions: order, directionsPerRun: 6, indexSeedCount: 3, seed: 5},
    log: () => {},
  });
  finishTrace('completed');
  assert.notDeepEqual(firstPageTerms(calls2).slice(0, 3), ['w3', 'w1', 'w5']);

  // stageIndexMarkets 的 keepOrder：直接取词池前几个；跳过已捞过的词后接着往后取
  const calls3 = {market: [], details: [], keywords: []};
  const adapter3 = boardAdapter(calls3, perWord);
  startRun({label: 'wb-stage', maxCalls: 200});
  const kw = {adapter: adapter3, keywords: order, marketNarrow: base.market, priceMin: 18, priceMax: 55};
  assert.deepEqual((await stageIndexMarkets({...kw, maxKeywords: 2, keepOrder: true})).keywordsUsed, ['w3', 'w1']);
  assert.deepEqual(
    (await stageIndexMarkets({...kw, maxKeywords: 2, keepOrder: true, skipWords: ['w3', 'w1']})).keywordsUsed,
    ['w5', 'w0'],
  );
  assert.deepEqual(
    (await stageIndexMarkets({...kw, maxKeywords: 2, keepOrder: true, skipWords: order})).keywordsUsed,
    [],
    '词池都捞过了就是空的，不硬凑',
  );
  finishTrace('completed');
});

test('⑩ 入口接线：默认方向词 + 走隐赚榜时才从验证词库抽；--word-bank / 环境变量能关；流程里顺序照用', () => {
  const src = readFileSync(resolve(here, '../programs/select.mjs'), 'utf8');
  const probeSrc = readFileSync(resolve(here, '../programs/select-probe.mjs'), 'utf8');
  assert.match(src, /if \(usingDefaultDirections && settings\.source === 'index' && settings\.indexOnly === true\) \{/);
  assert.match(
    src,
    /const bankFile = String\(args\['word-bank'\] \?\? process\.env\.SORFTIME_WORD_BANK \?\? WORD_BANK_FILE\);/,
  );
  assert.match(src, /bankFile === 'off' \? null : loadWordBank\(here\(bankFile\)\)/);
  assert.match(src, /settings\.directionSample = \{/);
  assert.match(src, /recency: recentIndexWords\(/);
  assert.match(probeSrc, /keepOrder: settings\.directionSample\?\.source === 'validated-bank'/, '探路也按抽样顺序翻');
  const flow = readFileSync(resolve(here, '../programs/select/flow.mjs'), 'utf8');
  assert.match(flow, /const sampledDirections = settings\.directionSample\?\.source === 'validated-bank';/);
  assert.match(
    flow,
    /const shuffledDirections = sampledDirections \? \[\.\.\.pool\] : rotateDirections\(pool, \{seed\}\);/,
  );
  assert.match(flow, /keepOrder: sampledDirections,/);
  assert.match(flow, /const picked = keepOrder\s*\?\s*pool\.slice\(0, takeN\)/);
  // --fresh-first：2026-12-10 起默认开（用户定调），发现层的两次排序都要带上；--no-fresh-first 关回老顺序
  assert.match(src, /freshFirst: args\['no-fresh-first'\] !== true && args\['fresh-first'\] !== false,/);
  assert.match(flow, /freshFirst: settings\.freshFirst === true,/);
  assert.equal(process.env.SORFTIME_WORD_BANK, 'off', '离线测试默认关掉验证词库（它跟着仓库走、会变）');
});

test('⑪ 仓库里的验证词库：带算的日期和重算命令；每个词小写、不重复、第 1 页行数够门槛', () => {
  const bank = W.loadWordBank(resolve(here, '../programs/select/word-bank.json'));
  assert.ok(bank, '词库文件缺失或坏了：跑 node selection-engine/audit/word-bank-build.mjs --write');
  assert.match(String(bank.asOf), /^\d{4}-\d{2}-\d{2}$/);
  assert.match(String(bank.note), /word-bank-build\.mjs --write/, '说明里要写清怎么重算');
  for (const [site, list] of Object.entries(bank.sites)) {
    assert.ok(Array.isArray(list) && list.length > 0, `${site} 的词表是空的`);
    for (const x of list) {
      assert.equal(x.word, x.word.trim().toLowerCase(), `坏词：${x.word}`);
      assert.ok(Number(x.rows) >= Number(bank.minRows), `${site}「${x.word}」第 1 页行数不到门槛，不该进词库`);
    }
    assert.equal(new Set(list.map((x) => x.word)).size, list.length, `${site} 的词有重复`);
  }
});
