// select-hotword-filter.test.mjs — 亚马逊以外的方向词：热词预筛 + 验证词库（2026-12-08）
//
// 背景钉在这几条测试里：热词榜是"买家在搜什么"，沃尔玛榜上出现过的 26 个词逐词盘过，
// 14 个搜了回 0 类目、10 个搜回来全被共识黑名单剔掉，只有 2 个带出过可用类目（留痕 out/_scratch/hotword-fate.mjs）。
// 所以：① 热词先按词面 + 留痕黑名单预筛再翻（0 调用）；② 日常入口没点名词时，词库词（留痕现算、验证过的）优先，热词只做补充。
// 本文件不发任何真实请求：词库文件写进临时目录，热词接口用假适配器顶上。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {offlineEnv, fakeMcp} from './_offline.mjs';

const tmp = offlineEnv();
const W = await import('../programs/select/direction-words.mjs');
const {buildNonAmazonWordBank} = await import('../audit/nonamazon-word-bank-build.mjs');
const {runFlow} = await import('../programs/select/flow.mjs');
const {startRun} = await import('../platforms/core/budget.mjs');
const {NARROW} = await import('../programs/select/rules.mjs');

const here = (rel) => resolve(fileURLToPath(new URL('.', import.meta.url)), rel);
const NOW = new Date('2026-12-08T00:00:00Z');

// 沃尔玛热词榜 2026-12-08 的 20 个词（留痕 walmart_keyword_list，rank 1–50 第一页）
const HOT_WORDS = [
  'ipad',
  'owala',
  'aa batteries',
  'squishy',
  'medicube',
  'g',
  'airpods',
  'christmas decorations',
  'xxx-videos',
  'apple watch',
  'the hunger games',
  'tv',
  'advent calendar 2026',
  'christmas movies free to me prime video',
  'lego',
  'nintendo switch 2',
  'airpods pro 3',
  'kindle',
  'ps5 controller',
  'the chosen',
];
// 留痕黑名单（真实词库 json 里的 denyWords 全集，见 programs/select/nonamazon-word-bank.json）
const DENY_WORDS = [
  'aa batteries',
  'advent calendar 2026',
  'air purifier',
  'air purifier for room',
  'airpods',
  'children day gift wholesale',
  'christmas movies free to me prime video',
  'g',
  'gta 6',
  'ipad',
  'iphone',
  'iphone 18 pro',
  'iphone 18 pro case',
  'iphone 18 pro max',
  'iphone 18 pro max case',
  'kindle',
  'kn95 mask',
  'luggage',
  'mask',
  'medicube',
  'n95 mask',
  'owala water bottle',
  'paper towels',
  'power bank',
  'squishy',
  'squishy toy',
  'the chosen',
  'the hunger games',
  'tv',
  'water bottle',
  'xiaomi air purifier',
  'xxx-videos',
].map((word) => ({word, reason: `热词翻过 N 轮，没带回过可用类目（walmart）`}));

test('① 词面硬伤：品牌 / 带电 / 食品接触 / 强季节 / 品牌IP / 儿童玩具 / 单字符 / 卖家禁忌该拦的拦', () => {
  const cases = [
    ['aa batteries', '带电电池照明电子'],
    ['apple watch', '带电电池照明电子'],
    ['water bottle', '食品接触餐具炊具'],
    ['owala water bottle', '食品接触餐具炊具'],
    ['christmas decorations', '强季节节日'],
    ['advent calendar 2026', '强季节节日'],
    ['lego', '品牌IP风险'],
    ['nintendo switch 2', '品牌IP风险'],
    ['owala', '品牌词（白牌碰不得）'],
    ['g', '单字符词定不出品类'],
    ['squishy toy', '儿童婴幼儿玩具'],
    ['vape pen', '卖家禁忌（烟具电子烟）'],
  ];
  for (const [word, want] of cases) {
    const reasons = W.hotWordRejectionReasons(word);
    assert.ok(
      reasons.some((r) => r.includes(want)),
      `「${word}」该拦（${want}），实际：${reasons.join('、') || '放行'}`,
    );
  }
});

test('② 词面不误伤：核心名词是收纳件的好词、宠物词照常放行（留痕里的验证词一个都不能拦）', () => {
  for (const word of [
    'pot lid organizer',
    'under bed storage',
    'pet bowls',
    'pet toys',
    'bike accessories',
    'pillow',
    'storage organizer',
    'shoe rack',
    'jewelry organizer',
    'sewing supplies',
    'car cleaning tools',
    'desk organizer',
    'laundry hamper',
  ]) {
    const reasons = W.hotWordRejectionReasons(word);
    assert.deepEqual(reasons, [], `「${word}」不该拦（留痕里它带回过可用类目），实际：${reasons.join('、')}`);
  }
});

test('③ 热词预筛：词面 + 留痕黑名单一起拦；留下的词保持榜上顺序；日志带滤掉的数量', () => {
  const logs = [];
  const f = W.filterHotWords(HOT_WORDS, {deny: DENY_WORDS, log: (l) => logs.push(l)});
  // 只剩词面和黑名单都拦不住的（2026-12-08 榜：airpods pro 3 / ps5 controller 没搜过、词面也没有硬伤，
  // 照旧花 1 次搜索——搜完没带回可用类目，下一轮重算词库就进黑名单）
  assert.deepEqual(f.keep, ['airpods pro 3', 'ps5 controller'], `实际留下：${f.keep.join('、')}`);
  assert.equal(f.total, 20);
  // 每个被滤的词都带原因
  for (const d of f.dropped) {
    assert.ok(d.reasons.length >= 1, `「${d.word}」被滤但没写原因`);
    assert.ok(HOT_WORDS.includes(d.word));
  }
  assert.ok(
    logs.some((l) => /热词预筛：20 个里滤掉 18 个/.test(l)),
    logs.join('\n'),
  );
  // 不给日志函数也能用（返回值照旧）
  const quiet = W.filterHotWords(HOT_WORDS, {deny: DENY_WORDS});
  assert.deepEqual(quiet.keep, f.keep);
});

test('④ 词库文件读取：好的能读，缺的 / 坏的 / 结构不对 / off 一律 null 不报错', () => {
  const dir = mkdtempSync(join(tmp, 'bank-'));
  const good = join(dir, 'good.json');
  writeFileSync(
    good,
    JSON.stringify({
      asOf: '2026-12-08',
      note: 'test',
      platforms: {
        walmart: {
          words: [
            {word: 'storage organizer', cats: 1, rounds: 1, names: ['File Organizers in Desk & Workspace Organizers']},
          ],
        },
      },
      denyWords: [{word: 'ipad', reason: '热词翻过 2 轮，没带回过可用类目（walmart）'}],
    }),
  );
  const bank = W.loadNonAmazonWordBank(good);
  assert.equal(bank.asOf, '2026-12-08');
  assert.equal(bank.platforms.walmart.words[0].word, 'storage organizer');
  assert.equal(bank.denyWords[0].word, 'ipad');
  assert.equal(W.loadNonAmazonWordBank(join(dir, 'missing.json')), null, '缺文件 → null');
  writeFileSync(join(dir, 'bad.json'), '{not json');
  assert.equal(W.loadNonAmazonWordBank(join(dir, 'bad.json')), null, '坏 json → null');
  writeFileSync(join(dir, 'wrong.json'), JSON.stringify({asOf: '2026-12-08'}));
  assert.equal(W.loadNonAmazonWordBank(join(dir, 'wrong.json')), null, '没有 platforms → null');
  assert.equal(W.loadNonAmazonWordBank('off'), null, 'off → null');
  assert.equal(W.loadNonAmazonWordBank(null), null);
});

test('⑤ 取词：本平台的词优先；不够就借其他非亚马逊平台的；借完仍不到门槛、空词库返回 null', () => {
  const bank = {
    asOf: '2026-12-08',
    platforms: {walmart: {words: [{word: 'a'}, {word: 'b'}, {word: 'c'}]}, shopee: {words: [{word: 'd'}, {word: 'e'}]}},
    denyWords: [],
  };
  const own = W.bankDirectionsFor(bank, 'walmart', {minWords: 3});
  assert.deepEqual(own.words, ['a', 'b', 'c']);
  assert.equal(own.borrowedFrom, null, '本平台词够门槛就不借');
  // 本平台只有 3 个词，门槛 5 → 借 shopee 的
  const borrowed = W.bankDirectionsFor(bank, 'walmart', {minWords: 5});
  assert.deepEqual(borrowed.words, ['a', 'b', 'c', 'd', 'e']);
  assert.equal(borrowed.borrowedFrom, 'shopee');
  // 没这个词库的平台 → 全靠借
  const temu = W.bankDirectionsFor(bank, 'temu', {minWords: 5});
  assert.deepEqual(temu.words, ['a', 'b', 'c', 'd', 'e']);
  assert.equal(temu.borrowedFrom, 'walmart、shopee');
  // 默认门槛（8，与亚马逊词库同一条）下这个 5 词的小词库不够格：整体退回"热词预筛 + 站点词表"，不硬凑
  assert.equal(W.bankDirectionsFor(bank, 'walmart'), null);
  assert.equal(W.bankDirectionsFor(bank, 'walmart', {minWords: 10}), null, '借完也不够门槛 → null');
  assert.equal(W.bankDirectionsFor(null, 'walmart'), null);
});

test('⑥ 种子词：词库词在前、预筛过的热词补充；同种子同序、换种子换批；亚马逊路径不受影响', async () => {
  const bank = W.loadNonAmazonWordBank(here('fixtures/nonamazon-word-bank.json'));
  assert.ok(bank, '夹具词库缺失');
  const hotAdapter = {
    async listHotKeywords() {
      return HOT_WORDS;
    },
  };
  // 词库 + 热词：source 是 validated-bank，词库词在前、热词幸存者在后，去重
  const seeded = await W.seedWordsFor({platform: 'walmart', site: 'US', adapter: hotAdapter, seed: 's1', bank});
  assert.equal(seeded.source, 'validated-bank');
  assert.ok(seeded.words.length > 12, `词库词 12 + 热词幸存者，实际 ${seeded.words.length}`);
  const take = W.bankDirectionsFor(bank, 'walmart', {minWords: 0});
  for (const w of seeded.words.slice(0, 12)) assert.ok(take.words.includes(w), `前 12 个应是词库词：${w} 不在词库`);
  assert.ok(
    seeded.words.slice(12).every((w) => HOT_WORDS.includes(w)),
    '词库之后是热词幸存者',
  );
  assert.equal(new Set(seeded.words).size, seeded.words.length, '词有重复');
  assert.equal(seeded.hot.total, 20);
  assert.ok(seeded.hot.dropped.length >= 10, '大部分热词该被滤掉');
  assert.equal(seeded.bank.used, 12, '一轮最多翻 12 个词库词');
  // 同种子同序；换种子换批（词库词 > 12，截取位置会变）
  const again = await W.seedWordsFor({platform: 'walmart', site: 'US', adapter: hotAdapter, seed: 's1', bank});
  assert.deepEqual(again.words, seeded.words, '同种子同词库必须复现');
  const other = await W.seedWordsFor({platform: 'walmart', site: 'US', adapter: hotAdapter, seed: 's2', bank});
  assert.notDeepEqual(other.words.slice(0, 12), seeded.words.slice(0, 12), '换种子该换一批');
  // 没有热词接口的平台（TikTok / Temu）：只有词库就纯词库
  const tiktok = await W.seedWordsFor({platform: 'tiktok', site: 'US', adapter: {}, seed: 't1', bank});
  assert.equal(tiktok.source, 'validated-bank');
  assert.ok(
    tiktok.words.every((w) =>
      [
        ...bank.platforms.tiktok.words,
        ...bank.platforms.walmart.words,
        ...bank.platforms.shopee.words,
        ...bank.platforms.temu.words,
      ].some((x) => x.word === w),
    ),
    '词全是词库里的',
  );
  // 亚马逊：没有热词接口 → 站点词表（词库文件给了也不掺）
  const amazon = await W.seedWordsFor({platform: 'amazon', site: 'US', adapter: {}, seed: 'a1', bank});
  assert.equal(amazon.source, 'direction-words');
  assert.deepEqual(amazon.words, [...W.ENGLISH_DIRECTIONS]);
  assert.equal(amazon.bank, null);
});

test('⑦ 兜底：热词全被滤掉、词库也没有 → 退回站点词表，日志照实写；词库开着时热词滤完也还有词库词顶着', async () => {
  // 词面就能全拦的一批（没词库时只有词面规则：ipad / the chosen 这类要靠留痕黑名单，那是词库文件里的）
  const badAdapter = {
    async listHotKeywords() {
      return ['christmas decorations', 'aa batteries', 'lego', 'advent calendar 2026', 'owala'];
    },
  };
  const logs = [];
  const noBank = await W.seedWordsFor({
    platform: 'walmart',
    site: 'US',
    adapter: badAdapter,
    seed: 'b1',
    bank: null,
    log: (l) => logs.push(l),
  });
  assert.equal(noBank.source, 'direction-words', '热词滤完没剩几个、没词库：退站点词表');
  assert.deepEqual(noBank.words, [...W.ENGLISH_DIRECTIONS]);
  assert.ok(
    logs.some((l) => /退回站点词表/.test(l)),
    logs.join('\n'),
  );
  // 词库开着：热词滤完了（词面 + 黑名单一起），但词库词还在，这轮照常能出货
  const bank = W.loadNonAmazonWordBank(here('fixtures/nonamazon-word-bank.json'));
  const logs2 = [];
  const badAdapter2 = {
    async listHotKeywords() {
      return ['christmas decorations', 'aa batteries', 'lego', 'ipad', 'the chosen'];
    },
  };
  const withBank = await W.seedWordsFor({
    platform: 'walmart',
    site: 'US',
    adapter: badAdapter2,
    seed: 'b2',
    bank,
    log: (l) => logs2.push(l),
  });
  assert.equal(withBank.source, 'validated-bank');
  assert.ok(withBank.words.length >= 8, `词库词顶着，实际 ${withBank.words.length}`);
  assert.ok(
    logs2.some((l) => /滤掉 5 个/.test(l)),
    logs2.join('\n'),
  );
  // 热词幸存者太少（<5）、没词库：补站点词表
  const fewAdapter = {
    async listHotKeywords() {
      return ['airpods pro 3', 'ps5 controller'];
    },
  };
  const few = await W.seedWordsFor({platform: 'walmart', site: 'US', adapter: fewAdapter, seed: 'b3', bank: null});
  assert.equal(few.source, 'hot-keywords');
  assert.ok(few.words.length >= 5, '补了站点词表');
  assert.deepEqual(few.words.slice(0, 2), ['airpods pro 3', 'ps5 controller']);
});

test('⑧ 词库构建：从假的留痕现算——验证词进词库、翻过没结果的热词进黑名单、词面硬伤的不进', async () => {
  const dir = mkdtempSync(join(tmp, 'build-'));
  const boards = join(dir, 'boards', '2026-12-08', 'select-walmart-blue-ocean');
  mkdirSync(boards, {recursive: true});
  const round = {
    meta: {
      platform: 'walmart',
      day: '2026-12-08',
      directions: ['storage organizer'],
      directionsUsed: ['storage organizer', 'ipad', 'lego', 'owala'],
      categories: {directionsUsed: ['storage organizer', 'ipad', 'lego', 'owala']},
    },
    markets: [
      {name: 'File Organizers in Desk & Workspace Organizers', direction: 'storage organizer'},
      {name: 'Camping Clearance in Sports & Outdoors Clearance', direction: 'owala'},
    ],
    rescued: [{name: 'Camping Clearance in Sports & Outdoors Clearance', direction: 'owala', reason: '运动户外'}],
    blacklisted: [{name: 'All Apple iPad in Apple iPad', direction: 'ipad', reasons: ['配件类目']}],
  };
  writeFileSync(join(boards, 'select.json'), JSON.stringify(round));
  // 假留痕：热词榜一行（walmart）+ 一行关键词明细（shopee 带 keyword，不算热词榜）
  const raw = join(dir, 'demo_raw.jsonl');
  writeFileSync(
    raw,
    [
      JSON.stringify({
        collectedAt: '2026-12-08T00:00:00Z',
        tool: 'walmart_keyword_list',
        args: {rank_min: 1, rank_max: 50, page: 1},
        response: {data: [{keyword: 'ipad'}, {keyword: 'lego'}, {keyword: 'owala'}, {keyword: 'storage organizer'}]},
      }),
      JSON.stringify({
        collectedAt: '2026-12-08T00:00:00Z',
        tool: 'shopee_keyword_search',
        args: {site: 'SG', keyword: 'bag', page: 1},
        response: {data: [{keyword: 'bag'}]},
      }),
    ].join('\n') + '\n',
  );
  const out = await buildNonAmazonWordBank({
    rawFile: raw,
    boardsDir: join(dir, 'boards'),
    asOf: '2026-12-08',
    log: null,
  });
  // storage organizer：带回词面沾边的可用类目 → 词库；owala：类目不沾边、只有本地模型捞回 → 也算验证过，但词面是品牌 → 不进
  // （buildNonAmazonWordBank 返回的 platforms.<平台> 是词数组；--write 落盘时才包成 {words:[…]}）
  const walmart = out.platforms.walmart ?? [];
  assert.deepEqual(
    walmart.map((x) => x.word),
    ['storage organizer'],
    `词库词：${walmart.map((x) => x.word).join('、')}`,
  );
  assert.equal(walmart[0].cats, 1);
  assert.ok(
    out.excluded.some((x) => x.word === 'owala'),
    '品牌词就算捞回过类目也不进词库',
  );
  assert.ok(out.excluded.some((x) => x.word === 'lego') === false, 'lego 没验证过，走黑名单不走排除');
  // ipad / lego / owala 都是热词、翻过、没验证过（owala 的"捞回"算验证，但被词面排除了——它不该再出现在黑名单里）
  const deny = out.denyWords.map((x) => x.word);
  assert.ok(deny.includes('ipad') && deny.includes('lego'), `黑名单：${deny.join('、')}`);
  assert.ok(!deny.includes('owala'), 'owala 验证过（捞回算数），不该进黑名单');
  assert.ok(!deny.includes('storage organizer'), '验证过的词不进黑名单');
  // shopee 带 keyword 的行不算热词榜：bag 不在热词集合里
  assert.ok(!deny.includes('bag'));
  assert.equal(out.hotWords, 4);
  // --write 的落盘结构：写文件、loadNonAmazonWordBank 读回来能直接用
  const outFile = join(dir, 'bank.json');
  const payload = {
    asOf: '2026-12-08',
    note: 'test',
    platforms: Object.fromEntries(Object.entries(out.platforms).map(([p, list]) => [p, {words: list}])),
    denyWords: out.denyWords,
  };
  writeFileSync(outFile, JSON.stringify(payload, null, 1));
  const loaded = W.loadNonAmazonWordBank(outFile);
  assert.equal(loaded.platforms.walmart.words[0].word, 'storage organizer');
  rmSync(dir, {recursive: true, force: true});
});

test('⑨ 仓库里的非亚马逊词库：带算的日期和重算命令；词小写、不重复；黑名单词不在词库里', () => {
  const bank = W.loadNonAmazonWordBank(here('../programs/select/nonamazon-word-bank.json'));
  assert.ok(bank, '词库文件缺失或坏了：跑 node selection-engine/audit/nonamazon-word-bank-build.mjs --write');
  assert.match(String(bank.asOf), /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(Object.keys(bank.platforms).length > 0, '词库是空的：先跑一轮沃尔玛 / Shopee 选品再重算');
  const denySet = new Set(bank.denyWords.map((d) => d.word));
  for (const [platform, entry] of Object.entries(bank.platforms)) {
    assert.ok(Array.isArray(entry.words) && entry.words.length > 0, `${platform} 的词表是空的`);
    for (const x of entry.words) {
      assert.equal(x.word, x.word.trim().toLowerCase(), `坏词：${x.word}`);
      assert.ok(!denySet.has(x.word), `${platform}「${x.word}」同时在词库和黑名单里`);
      assert.ok(
        W.hotWordRejectionReasons(x.word).length === 0,
        `${platform}「${x.word}」词面有硬伤，不该进词库：${W.hotWordRejectionReasons(x.word).join('、')}`,
      );
    }
    assert.equal(new Set(entry.words.map((x) => x.word)).size, entry.words.length, `${platform} 的词有重复`);
  }
});

// ── 流程集成：flow 的热词分支（预设 75 那条路）预筛后照实记账 ──
const settings = (over = {}) => ({
  preset: 'test',
  platform: 'walmart',
  site: 'US',
  directions: ['storage organizer'],
  markets: 1,
  namesPerMarket: 1,
  pagesPerName: 1,
  perMarket: 6,
  maxPerType: 3,
  source: 'sales',
  salesFloor: 100,
  salesCeiling: 3000,
  salesPages: 1,
  salesPageStart: 1,
  adShareMax: 0.5,
  showRows: 20,
  deep: 0,
  qty: 150,
  maxOffers: 2,
  hts: null,
  origin: 'CN',
  seed: 'hotword-filter',
  directionsPerRun: 20,
  directionsFrom: null,
  ledgerFile: null,
  historyFile: null,
  product: {...NARROW.product},
  market: {...NARROW.market},
  detailLookup: null,
  returnRate: null,
  returnBenchmark: true,
  assumeWeightKg: null,
  assumeFulfillmentUsd: null,
  assumeAdShare: null,
  vertical: 'off',
  ...over,
});
const P = (id) => ({
  id,
  title: `${id} Clear Storage Organizer Bin`,
  price: 25,
  salesMonthly: 500,
  reviewCount: 120,
  star: 4.5,
  onlineDate: '2026-03-01',
});
const hotFlowAdapter = (hotWords, onFind) => ({
  platform: 'walmart',
  site: 'US',
  currency: 'USD',
  cacheRoot: join(tmp, 'cache-hotword'),
  day: '2026-12-08',
  pageSize: 20,
  labels: {id: '商品 ID', product: '商品', fulfillment: 'WFS', currency: '$'},
  boardNote: '假适配器：畅销榜口径说明',
  rankNote: '假适配器：类目口径说明',
  caps: {
    opportunityBoard: false,
    bestSellers: true,
    keywords: false,
    keywordCpc: false,
    adData: false,
    fulfillmentShare: false,
    productFacts: false,
    chinaSeller: false,
    ownedShare: false,
    launchDate: true,
    seasonFlag: false,
    subCategoryRank: false,
    supplyQuote: false,
    patent: false,
    signals: false,
  },
  async listHotKeywords() {
    return hotWords;
  },
  async findMarkets({word}) {
    onFind?.(word);
    return [{id: '1', name: 'File Organizers in Desk & Workspace Organizers', direction: word}];
  },
  async getMarket(rec) {
    return {
      platform: 'walmart',
      kind: 'category',
      id: rec.id,
      name: rec.name,
      currency: 'USD',
      locale: 'US',
      demand: {avgPrice: 25, monthlySalesVolume: 8000},
      competition: {
        top3BrandShare: 20,
        top3ProductShare: 15,
        amazonOwnedShare: 1,
        chinaSellerShare: 40,
        avgReviewCount: 300,
        newProduct3mShare: 12,
      },
      quality: {returnRate: null},
      economics: {},
      growth: {},
      keywords: null,
      raw: null,
      provenance: null,
      notes: null,
    };
  },
  async listBestSellers({nodeId}) {
    return {
      products: [P(`P-${nodeId}`)].map((p) => ({
        ...p,
        subCategories: [{name: 'File Organizers in Desk & Workspace Organizers', nodeId}],
      })),
      pageCount: 1,
    };
  },
  async getTrend() {
    return ['03', '04', '05', '06', '07', '08', '09', '10'].map((m, k) => ({period: `2026-${m}`, sales: 100 + k * 50}));
  },
});

test('⑩ 流程热词分支（预设 75 那条路）：预筛挡掉品牌/影视词，翻的只有幸存者；滤掉的账写进 settings.hotWords', async () => {
  fakeMcp(() => undefined);
  const asked = [];
  const logs = [];
  const bankFile = here('fixtures/nonamazon-word-bank.json');
  startRun({label: 'select-hotword-filter', maxCalls: 40});
  const report = await runFlow(mkdtempSync(join(tmp, 'out-')), {
    now: NOW,
    useLocal: false,
    log: (l) => logs.push(String(l)),
    settings: settings({directionsFrom: 'hotKeywords', directions: undefined, nonAmazonWordBankFile: bankFile}),
    adapter: hotFlowAdapter(HOT_WORDS, (w) => asked.push(w)),
  });
  assert.ok(asked.length > 0, '翻词确实发生了');
  for (const w of [
    'ipad',
    'owala',
    'aa batteries',
    'christmas decorations',
    'xxx-videos',
    'lego',
    'kindle',
    'the chosen',
  ]) {
    assert.ok(!asked.includes(w), `「${w}」该被预筛挡住，不该花搜索调用（实际翻了：${asked.join('、')}）`);
  }
  for (const w of asked) assert.ok(W.filterHotWords([w], {deny: DENY_WORDS}).keep.length === 1, `翻了不该翻的词：${w}`);
  assert.ok(
    logs.some((l) => /热词预筛：20 个里滤掉/.test(l)),
    logs.join('\n'),
  );
  assert.equal(report.meta.settings.hotWords.total, 20);
  assert.ok(report.meta.settings.hotWords.dropped.length >= 10);
  assert.ok(report.meta.settings.hotWords.kept >= 1);
});

test('⑩-2 流程热词分支：热词全被滤掉 → 退回站点词表，这轮照常翻词出货', async () => {
  fakeMcp(() => undefined);
  const asked = [];
  const logs = [];
  const bankFile = here('fixtures/nonamazon-word-bank.json');
  startRun({label: 'select-hotword-filter', maxCalls: 40});
  await runFlow(mkdtempSync(join(tmp, 'out-')), {
    now: NOW,
    useLocal: false,
    log: (l) => logs.push(String(l)),
    // 全是黑名单词：热词一个不剩
    settings: settings({directionsFrom: 'hotKeywords', directions: undefined, nonAmazonWordBankFile: bankFile}),
    adapter: hotFlowAdapter(['ipad', 'kindle', 'the chosen', 'xxx-videos', 'g'], (w) => asked.push(w)),
  });
  assert.ok(asked.length > 0, '退回站点词表后照常翻词');
  assert.ok(
    asked.every((w) => W.ENGLISH_DIRECTIONS.includes(w)),
    `翻的该是站点词表的词：${asked.join('、')}`,
  );
  assert.ok(
    logs.some((l) => /热词全被预筛滤掉.*退回站点词表/.test(l)),
    logs.join('\n'),
  );
});
