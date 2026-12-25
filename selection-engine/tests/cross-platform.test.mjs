// cross-platform.test.mjs — 多平台交叉验证的回归测试（**零网络**：不许发真实请求、不花额度）
//
// 只钉四类东西：
//   1. titleToQuery：前 6 个英文词、太短/没英文 → ok:false（不猜）；
//   2. summarizeRecords：命中数去重、价格缺就 null 不补 0、币种跟着站点走；
//   3. summarizePlatforms：写死的判定线（≥20 crowded / ≤5 only-amazon / 0 平台 unknown / 6–19 灰区 unknown）；
//   4. 归一化映射：用各平台**真实的** fromProductSearch 吃合成行，确认本模块没自己重写一遍字段解析。
// 另加一层接线测试：checkCrossPlatform 用注入的假 call 跑，验证一页满才翻页、一个平台挂了不拖垮别人。
//
// 全部是合成数据 —— 真实调用的数字只在冒烟脚本里出现，不进测试（否则测试会随平台数据漂移而红）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv} from './_offline.mjs';

// 离线环境必须在 import platforms/core/* 之前设好（留痕/台账/本地模型全指到临时目录）
offlineEnv();
globalThis.fetch = async () => {
  throw new Error('cross-platform 测试不许发真实请求');
};

const {
  titleToQuery,
  summarizeRecords,
  summarizePlatforms,
  checkCrossPlatform,
  PLATFORM_KEYS,
  CROWDED_MIN_HITS,
  ONLY_AMAZON_MAX_HITS,
} = await import('../analyzers/cross-platform.mjs');
const {fromProductSearch: fromTemuProducts} = await import('../platforms/temu/product.mjs');
const {fromProductSearch: fromWalmartProducts} = await import('../platforms/walmart/product.mjs');
const {fromProductSearch: fromShopeeProducts} = await import('../platforms/shopee/product.mjs');
const {fromProductSearch: fromTiktokProducts} = await import('../platforms/tiktok/product.mjs');

/** 平台摘要的构造器（只写要断言的字段，其余默认 null） */
const entry = (count, over = {}) => ({count, minPrice: null, medianPrice: null, currency: 'USD', note: null, ...over});

/** 假取数：记录调了哪些工具/参数，回包由 responder 给 */
function fakeCall(responder) {
  const calls = [];
  const call = async (tool, args) => {
    calls.push({tool, args});
    return responder(tool, args);
  };
  return {call, calls};
}

// ---------------------------------------------------------------------------
// 1. titleToQuery
// ---------------------------------------------------------------------------

test('titleToQuery：只取前 6 个英文词，后面的长尾不带上', () => {
  const q = titleToQuery('Garlic Press Stainless Steel Mincer and Crusher with Silicone Roller Peeler, Rust Proof');
  assert.equal(q.ok, true);
  assert.equal(q.query, 'Garlic Press Stainless Steel Mincer and');
  assert.equal(q.words.length, 6);
  assert.equal(q.reason, null);
});

test('titleToQuery：两个词的短标题照样能搜（garlic press 是任务给的正例）', () => {
  const q = titleToQuery('garlic press');
  assert.equal(q.ok, true);
  assert.equal(q.query, 'garlic press');
});

test('titleToQuery：跨语言标题只挑英文词，不猜中文', () => {
  const q = titleToQuery('新款 Garlic Press 不锈钢压蒜器');
  assert.equal(q.ok, true);
  assert.equal(q.query, 'Garlic Press');
});

test('titleToQuery：标题太短 → ok:false，且 query 为 null（不猜）', () => {
  const q = titleToQuery('Press');
  assert.equal(q.ok, false);
  assert.equal(q.query, null);
  assert.match(q.reason, /太短|少于/);
  // 一个英文词都不满 2 个，绝不能拿它去搜
  assert.equal(titleToQuery('A').ok, false);
});

test('titleToQuery：没有英文词 → ok:false，且说明不猜中文/日文', () => {
  const q = titleToQuery('圣诞树装饰品 雪花挂件 金色');
  assert.equal(q.ok, false);
  assert.equal(q.query, null);
  assert.match(q.reason, /没有英文词/);
});

test('titleToQuery：空标题 / 非字符串 → ok:false，不抛错', () => {
  for (const bad of ['', '   ', null, undefined, 42, {}, []]) {
    const q = titleToQuery(bad);
    assert.equal(q.ok, false, `应判 ok:false：${JSON.stringify(bad)}`);
    assert.equal(q.query, null);
  }
});

test("titleToQuery：撇号/连字符不断词（women's、3-in-1 这类是同一个词）", () => {
  const q = titleToQuery("Women's Winter Gloves, 3-in-1 Touch Screen, Waterproof");
  assert.equal(q.ok, true);
  assert.deepEqual(q.words, ["Women's", 'Winter', 'Gloves', '3-in-1', 'Touch', 'Screen']);
  assert.equal(q.query, "Women's Winter Gloves 3-in-1 Touch Screen");
});

test('titleToQuery：纯数字不当英文词丢掉（年份/件数当搜索词只会拉回噪音）', () => {
  const q = titleToQuery('24 Pcs Velvet Christmas Ornaments');
  assert.equal(q.ok, true);
  assert.deepEqual(q.words, ['Pcs', 'Velvet', 'Christmas', 'Ornaments']);
  // 只剩数字 → 等于没英文词，不许拿 "2026 2025" 去搜
  assert.equal(titleToQuery('2026 2025 100').ok, false);
});

// ---------------------------------------------------------------------------
// 2. summarizeRecords（价格与命中数口径）
// ---------------------------------------------------------------------------

test('summarizeRecords：count / minPrice / medianPrice 三个数算对，币种原样带回', () => {
  const s = summarizeRecords(
    [
      {id: 'a', price: 10},
      {id: 'b', price: 20},
      {id: 'c', price: 30.5},
    ],
    {currency: 'USD'},
  );
  assert.equal(s.count, 3);
  assert.equal(s.minPrice, 10);
  assert.equal(s.medianPrice, 20);
  assert.equal(s.currency, 'USD');
});

test('summarizeRecords：偶数条取中间两条均值（价格中位数的定义写清楚，别偷偷取下侧）', () => {
  const s = summarizeRecords(
    [
      {id: 'a', price: 10},
      {id: 'b', price: 20},
    ],
    {currency: 'USD'},
  );
  assert.equal(s.medianPrice, 15);
});

test('summarizeRecords：价格缺就 null、不补 0；0 和负数都不当"采到价"', () => {
  const s = summarizeRecords(
    [
      {id: 'a', price: null},
      {id: 'b', price: undefined},
      {id: 'c', price: 0},
      {id: 'd', price: -3},
      {id: 'e', price: 9.99},
    ],
    {currency: 'SGD'},
  );
  assert.equal(s.count, 5, '命中数按条算，跟价格有没有采到无关');
  // 只有 9.99 是真价格；0 / -3 是哨兵或脏数，进中位数会把价格带拉塌
  assert.equal(s.minPrice, 9.99);
  assert.equal(s.medianPrice, 9.99);
  assert.equal(s.currency, 'SGD', '币种是站点口径，跟有没有采到价无关');
});

test('summarizeRecords：一个价都没有 → min/median 都是 null（不是 0）', () => {
  const s = summarizeRecords([{id: 'a', price: null}, {id: 'b'}], {currency: 'USD'});
  assert.equal(s.count, 2);
  assert.equal(s.minPrice, null);
  assert.equal(s.medianPrice, null);
});

test('summarizeRecords：两页重叠的同一条 listing 只算一次（命中数不许虚高）', () => {
  const s = summarizeRecords(
    [
      {id: 'dup', price: 5},
      {id: 'dup', price: 5},
      {id: 'x', price: 7},
    ],
    {currency: 'USD'},
  );
  assert.equal(s.count, 2);
  assert.equal(s.minPrice, 5);
  assert.equal(s.medianPrice, 6);
});

test('summarizeRecords：空列表 / 非数组 → count 0，价格 null（不炸）', () => {
  for (const bad of [[], null, undefined, 'nope', 7]) {
    const s = summarizeRecords(bad, {currency: 'USD'});
    assert.equal(s.count, 0);
    assert.equal(s.minPrice, null);
    assert.equal(s.medianPrice, null);
  }
});

// ---------------------------------------------------------------------------
// 3. summarizePlatforms（判定线）
// ---------------------------------------------------------------------------

test('summarizePlatforms：0 个平台成功 → unknown，且 note 明说"缺数据不等于没有竞争"', () => {
  const by = Object.fromEntries(PLATFORM_KEYS.map((k) => [k, entry(null, {note: '超时'})]));
  const s = summarizePlatforms(by);
  assert.equal(s.verdict, 'unknown');
  assert.equal(s.medianCount, null);
  assert.deepEqual(s.platformsOk, []);
  assert.equal(s.platformsFailed.length, PLATFORM_KEYS.length);
  assert.match(s.note, /缺数据不等于没有竞争/);
  assert.match(s.note, /判不了/);
});

test('summarizePlatforms：命中数中位数 30（≥20）→ also-crowded', () => {
  const s = summarizePlatforms({temu: entry(30), walmart: entry(30), shopee: entry(30)});
  assert.equal(s.verdict, 'also-crowded');
  assert.equal(s.medianCount, 30);
  assert.equal(CROWDED_MIN_HITS, 20, '判定线必须写死在常量里，不许散落成魔法数');
  assert.match(s.note, /also-crowded/);
});

test('summarizePlatforms：命中数中位数 3（≤5）→ only-amazon，但 note 不许说成"独家"', () => {
  const s = summarizePlatforms({temu: entry(3), walmart: entry(3), tiktok: entry(3)});
  assert.equal(s.verdict, 'only-amazon');
  assert.equal(s.medianCount, 3);
  assert.equal(ONLY_AMAZON_MAX_HITS, 5);
  assert.match(s.note, /only-amazon/);
  assert.match(s.note, /不等于独家机会/);
});

test('summarizePlatforms：正好卡在两条线上（20 与 5）→ 算命中', () => {
  assert.equal(summarizePlatforms({temu: entry(20)}).verdict, 'also-crowded');
  assert.equal(summarizePlatforms({temu: entry(5)}).verdict, 'only-amazon');
  assert.equal(summarizePlatforms({temu: entry(6)}).verdict, 'unknown');
  assert.equal(summarizePlatforms({temu: entry(19)}).verdict, 'unknown');
});

test('summarizePlatforms：6–19 灰区 → unknown（任务没给线，不硬凑成两边）', () => {
  const s = summarizePlatforms({temu: entry(12), walmart: entry(12)});
  assert.equal(s.verdict, 'unknown');
  assert.equal(s.medianCount, 12);
  assert.match(s.note, /灰区/);
});

test('summarizePlatforms：偶数个平台的命中数中位数取中间两条均值（3,4,30,40 → 17）', () => {
  const s = summarizePlatforms({temu: entry(3), walmart: entry(4), shopee: entry(30), tiktok: entry(40)});
  assert.equal(s.medianCount, 17);
  assert.equal(s.verdict, 'unknown', '17 落在 6–19 灰区');
});

test('summarizePlatforms：没取到的平台不许当 0 进中位数', () => {
  // 若把 null 当 0，中位数会变成 (0+30)/2=15 → 灰区；正确算法只取成功的那个 → 30 → crowded
  const s = summarizePlatforms({temu: entry(30), shopee: entry(null, {currency: 'SGD'}), walmart: entry(null)});
  assert.equal(s.medianCount, 30);
  assert.equal(s.verdict, 'also-crowded');
  assert.deepEqual(s.platformsOk, ['temu']);
  assert.deepEqual(s.platformsFailed.sort(), ['shopee', 'walmart']);
  assert.match(s.note, /不计入中位数/);
});

test('summarizePlatforms：count=0 是"成功且没搜到"，要进中位数', () => {
  const s = summarizePlatforms({temu: entry(0), walmart: entry(0), tiktok: entry(0)});
  assert.equal(s.medianCount, 0);
  assert.equal(s.verdict, 'only-amazon');
  assert.equal(s.platformsOk.length, 3);
});

test('summarizePlatforms：币种各管各的（条数可比、价格不许合并）', () => {
  const by = {
    temu: entry(25, {minPrice: 3.99, medianPrice: 6.5, currency: 'USD'}),
    shopee: entry(22, {minPrice: 6.9, medianPrice: 12.8, currency: 'SGD'}),
  };
  const s = summarizePlatforms(by);
  assert.equal(by.temu.currency, 'USD');
  assert.equal(by.shopee.currency, 'SGD');
  assert.equal(s.medianCount, 23.5, '命中数是条数，跨平台可比');
  assert.equal('medianPrice' in s, false, 'verdict 层不许产出跨币种价格');
  assert.equal('minPrice' in s, false);
});

// ---------------------------------------------------------------------------
// 4. 归一化映射：吃各平台真实 from*，字段陷阱交给它们，本模块不重写解析
// ---------------------------------------------------------------------------

test('归一化映射 temu：product_name/price 走 fromProductSearch，缺价不进中位数', () => {
  const rec = fromTemuProducts(
    {
      data: [
        {product_id: 'tm1', product_name: 'Garlic Press', price: 3.5, store_name: 'A'},
        {product_id: 'tm2', product_name: 'Garlic Press 2', price: 6, store_name: 'B'},
        {product_id: 'tm3', product_name: 'Garlic Press 3'}, // 没有价格字段
      ],
    },
    {site: 'US'},
  );
  assert.equal(rec.count, 3);
  const s = summarizeRecords(rec.products, {currency: 'USD'});
  assert.equal(s.count, 3);
  assert.equal(s.minPrice, 3.5);
  assert.equal(s.medianPrice, 4.75);
  assert.equal(s.currency, 'USD');
});

test('归一化映射 walmart：带 "$" 的字符串价由 money() 归一，N/A 归 null', () => {
  const rec = fromWalmartProducts({
    data: [
      {product_id: 'wm1', title: 'Garlic Press', price: '$19.99'},
      {product_id: 'wm2', title: 'Garlic Press Pro', price: 'N/A'},
    ],
  });
  const s = summarizeRecords(rec.products, {currency: 'USD'});
  assert.equal(s.count, 2);
  assert.equal(s.minPrice, 19.99, '$19.99 不许当成字符串/null');
  assert.equal(s.medianPrice, 19.99);
});

test('归一化映射 shopee：data 是裸数组，空串价归 null，币种是 SGD', () => {
  const rec = fromShopeeProducts(
    {
      data: [
        {product_id: 'sp1', title: 'Garlic Press', price: 8.5, shop_name: 'SG Shop'},
        {product_id: 'sp2', title: 'Garlic Press 2', price: ''},
      ],
    },
    {site: 'SG'},
  );
  const s = summarizeRecords(rec.products, {currency: 'SGD'});
  assert.equal(s.count, 2);
  assert.equal(s.minPrice, 8.5);
  assert.equal(s.medianPrice, 8.5);
  assert.equal(s.currency, 'SGD');
});

test('归一化映射 tiktok：data 是数组，price=0 是哨兵不进中位数', () => {
  const rec = fromTiktokProducts(
    {
      data: [
        {product_id: 'tk1', product_name: 'Garlic Press', price: 12, store_name: 'TK Shop'},
        {product_id: 'tk2', product_name: 'Garlic Press 2', price: 0},
      ],
    },
    {site: 'US', tool: 'tiktok_product_search_from_name', verified: false},
  );
  assert.equal(rec.error, null);
  const s = summarizeRecords(rec.products, {currency: 'USD'});
  assert.equal(s.count, 2);
  assert.equal(s.minPrice, 12);
  assert.equal(s.medianPrice, 12);
});

// ---------------------------------------------------------------------------
// 5. 接线：checkCrossPlatform（注入假 call，零网络）
// ---------------------------------------------------------------------------

test('checkCrossPlatform：标题取不出词 → ok:false，一次请求都不发', async () => {
  const {call, calls} = fakeCall(() => {
    throw new Error('不该发请求');
  });
  const r = await checkCrossPlatform({title: '圣诞树装饰品', call});
  assert.equal(r.ok, false);
  assert.equal(r.query, null);
  assert.equal(calls.length, 0);
  assert.deepEqual(Object.keys(r.platforms).sort(), ['shopee', 'temu', 'tiktok', 'walmart']);
  for (const k of PLATFORM_KEYS) {
    assert.equal(r.platforms[k].count, null, `${k} 没跑就不许有命中数`);
    assert.match(r.platforms[k].note, /没跑/);
  }
  assert.equal(r.verdict, 'unknown');
});

test('checkCrossPlatform：满页才翻第二页，命中数去重后进 verdict（23 条 → also-crowded）', async () => {
  const page1 = Array.from({length: 20}, (_, i) => ({product_id: `t${i}`, product_name: 'Garlic Press', price: 3 + i}));
  const page2 = [
    {product_id: 't18', product_name: 'Garlic Press', price: 3 + 18}, // 跨页重复，去重后不许算两次
    {product_id: 't20', product_name: 'Garlic Press', price: 3 + 20},
    {product_id: 't21', product_name: 'Garlic Press', price: 3 + 21},
  ];
  const {call, calls} = fakeCall((tool, args) => {
    if (tool !== 'temu_product_search_from_name') throw new Error(`没准备 ${tool}`);
    return {data: args.page === 1 ? page1 : page2};
  });
  const r = await checkCrossPlatform({
    title: 'Garlic Press Stainless Steel Mincer',
    asin: 'B0TEST0001',
    only: ['temu'],
    call,
  });
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2, '第一页满 20 条才翻第二页');
  assert.deepEqual(
    calls.map((c) => c.args.page),
    [1, 2],
  );
  assert.equal(calls[0].args.name, 'Garlic Press Stainless Steel Mincer');
  assert.equal(calls[0].args.site, 'US');
  assert.equal(r.platforms.temu.count, 22, '23 条去重掉 1 条重复');
  assert.equal(r.platforms.temu.currency, 'USD');
  assert.equal(r.asin, 'B0TEST0001');
  assert.equal(r.verdict, 'also-crowded');
});

test('checkCrossPlatform：第一页没满就不翻第二页（省额度）', async () => {
  const {call, calls} = fakeCall(() => ({data: [{product_id: 'x1', product_name: 'Garlic Press', price: 9}]}));
  const r = await checkCrossPlatform({title: 'Garlic Press', only: ['temu'], call});
  assert.equal(calls.length, 1);
  assert.equal(r.platforms.temu.count, 1);
  assert.equal(r.verdict, 'only-amazon');
});

test('checkCrossPlatform：一个平台挂了只记它自己的 note，不影响别的平台', async () => {
  const {call} = fakeCall((tool) => {
    if (tool === 'walmart_product_search_from_name') throw new Error('HTTP 500 Internal Server Error');
    if (tool === 'temu_product_search_from_name') {
      return {data: Array.from({length: 5}, (_, i) => ({product_id: `t${i}`, product_name: 'Garlic Press', price: 4}))};
    }
    throw new Error(`没准备 ${tool}`);
  });
  const r = await checkCrossPlatform({title: 'Garlic Press', only: ['temu', 'walmart'], call});
  assert.equal(r.ok, true, '一个平台失败不算整轮失败');
  assert.equal(r.platforms.walmart.count, null);
  assert.match(r.platforms.walmart.note, /没取到/);
  assert.match(r.platforms.walmart.note, /缺数据不等于没有竞争/);
  assert.equal(r.platforms.temu.count, 5);
  assert.equal(r.medianCount, 5, '没取到的平台不许进中位数');
  assert.equal(r.verdict, 'only-amazon');
  assert.match(r.note, /不计入中位数/);
});

test('checkCrossPlatform：tiktok 默认与仓库现有调用一致（不传 query_type），显式传参才切严格模式', async () => {
  // 2026-12-01 真机实测：默认模式当天整批回 "No data available."，query_type=3 能拿回带价格的真实 listing；
  // 但 3 是"标题必须含全部词"的严格模式，6 词搜索词大多 0 条 → 默认不切，只留一个显式开关。
  const made = [];
  const {call} = fakeCall((tool, args) => {
    made.push(args);
    return 'No data available.';
  });
  await checkCrossPlatform({title: 'garlic press', only: ['tiktok'], call});
  assert.equal('query_type' in made[0], false, '默认必须和 platforms/tiktok/index.mjs 的调用一模一样');

  made.length = 0;
  await checkCrossPlatform({title: 'garlic press', only: ['tiktok'], call, tiktokQueryType: 3});
  assert.equal(made[0].query_type, 3);
});

test('checkCrossPlatform：开了 TikTok 严格模式，平台 note 必须写明"命中数是下限"', async () => {
  const {call} = fakeCall(() => ({data: [{product_id: 'k1', product_name: 'Garlic Press', price: 9}]}));
  const r = await checkCrossPlatform({title: 'garlic press', only: ['tiktok'], call, tiktokQueryType: 3});
  assert.match(r.platforms.tiktok.note, /严格模式 query_type=3/);
  assert.match(r.platforms.tiktok.note, /下限/);
});

test('summarizePlatforms：只有 1 个平台取到数时必须点明"不是多平台共识"', () => {
  const s = summarizePlatforms({tiktok: entry(20), temu: entry(null), walmart: entry(null), shopee: entry(null)});
  assert.equal(s.verdict, 'also-crowded');
  assert.match(s.note, /只有 1 个平台取到数/);
});

test('checkCrossPlatform：maxWords 可调小（默认仍是 6 词，任务口径不变）', async () => {
  const made = [];
  const {call} = fakeCall((tool, args) => {
    made.push(args);
    return 'No data available.';
  });
  await checkCrossPlatform({title: 'Cooling Bed Pillows King Size Set of 2', only: ['temu'], call});
  assert.equal(made[0].name, 'Cooling Bed Pillows King Size Set', '默认 6 词，与任务口径一致');
  made.length = 0;
  await checkCrossPlatform({title: 'Cooling Bed Pillows King Size Set of 2', only: ['temu'], call, maxWords: 3});
  assert.equal(made[0].name, 'Cooling Bed Pillows');
});

test('checkCrossPlatform：服务端回一句 "No data available." 时，note 要带原文，且不许算 0 条', async () => {
  // 2026-12-01 真机实测：四个 from_name 搜索接口整批回的就是这句话。
  // 这是"没拿到"，不是"0 条在卖"——必须 count=null + note 带服务端原文。
  const {call} = fakeCall(() => 'No data available.');
  const r = await checkCrossPlatform({title: 'garlic press', only: ['temu', 'shopee'], call});
  assert.equal(r.platforms.temu.count, null);
  assert.match(r.platforms.temu.note, /服务端原文：No data available\./);
  assert.match(r.platforms.shopee.note, /服务端原文：No data available\./);
  assert.equal(r.verdict, 'unknown', '没拿到数据一律 unknown，不许当 only-amazon');
  assert.equal(r.medianCount, null);
});

test('checkCrossPlatform：超时按"没取到"处理，不把超时当 0 条', async () => {
  const {call} = fakeCall(
    () =>
      new Promise((resolve) => {
        // 2026-12-23：不能 unref——事件循环空了会被 node:test 取消（cancelled），改成短句柄自然回收
        setTimeout(() => resolve({data: []}), 100);
      }),
  );
  const r = await checkCrossPlatform({title: 'Garlic Press', only: ['temu'], call, timeoutMs: 10});
  assert.equal(r.platforms.temu.count, null);
  assert.match(r.platforms.temu.note, /超时/);
  assert.equal(r.verdict, 'unknown');
});
