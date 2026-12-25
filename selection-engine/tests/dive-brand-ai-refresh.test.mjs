// dive-brand-ai-refresh.test.mjs — 深挖测试：命令行通道的品牌画像、平台 AI 解读、实时刷新与异步任务缓存。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {fakeAdapter, renderDossierMarkdown, run, tmp} from './_dive-helpers.mjs';

// ── 2026-12-09 再接三样（命令行通道的端点，各带开关才跑）：品牌画像 / 平台 AI 解读 / 实时刷新 ──
const {brandProfileOf} = await import('../programs/dive/flow.mjs');
const {dropCachedDetail} = await import('../programs/select/adapters/common.mjs');
const {writeCache} = await import('../platforms/core/response-cache.mjs');
const {existsSync} = await import('node:fs');
const WMT = {
  platform: 'walmart',
  caps: {supplyQuote: false, patent: false, signals: false, keywords: false},
  getProduct: async () => ({id: '54289321', title: 'Storage Organizer', price: 19.99, currency: 'USD'}),
  getDetail: async () => ({id: '54289321', weightKg: 1, dimsCm: null, fulfillmentFee: 5}),
};
const wmtRun = (over, options) =>
  run(
    fakeAdapter({...WMT, ...over}),
    {...options, manualCost: {cogsUsd: 3, freightUsd: 1, fulfillmentUsd: 5}},
    {id: '54289321', style: null, keyword: null},
  );

test('品牌画像（--brand-profile，2026-12-09）：本品品牌名下铺了多少品、谁在卖、一个月卖多少、本品排第几，档案里单列一节；默认不跑；没品牌名 / 别的平台如实写', async () => {
  const seen = [];
  const profile = {
    ok: true,
    brand: 'Quilt Co',
    productCount: 6,
    reason: null,
    reported: {products: 6, sales: 1200, amount: 24000},
    families: {count: 3, sales: 700, amount: 14000},
    sellers: [
      {name: 'Quilt Co', products: 5},
      {name: 'Other', products: 1},
    ],
    categories: [{name: 'Home & Kitchen', slug: 'home-garden', products: 6}],
    subCategories: [
      {name: 'Laundry Baskets', nodeId: '3744031', products: 4},
      {name: 'Cups', nodeId: '9', products: 2},
    ],
    products: [
      {asin: 'B0GX1HKZRN', sales: 200, amount: 4000, subCategories: [{name: 'Laundry Baskets', nodeId: '3744031'}]},
      {asin: 'B0A', sales: 200, amount: 4000, subCategories: [{name: 'Laundry Baskets', nodeId: '3744031'}]},
      {asin: 'B0B', sales: 300, amount: 6000, subCategories: [{name: 'Cups', nodeId: '9'}]},
      {asin: 'B0C', sales: 200, amount: 4000, subCategories: []},
      {asin: 'B0D', sales: 0, amount: 0, subCategories: []},
      {asin: 'B0E', sales: null, amount: null, subCategories: []},
    ],
  };
  const product = {
    id: 'B0GX1HKZRN',
    title: 'Quilted Laundry Basket',
    price: 23.96,
    currency: 'USD',
    brand: ' Quilt Co ',
    salesMonthly: 200,
  };
  const over = {
    getProduct: async () => product,
    getBrandProfile: async (name) => {
      seen.push(name);
      return profile;
    },
  };
  const opts = {brandProfile: true, noSocial: true, noPatent: true};
  const r = await run(fakeAdapter(over), opts);
  assert.deepEqual(seen, ['Quilt Co'], '品牌名取自商品记录，去掉首尾空格');
  assert.deepEqual(
    r.brandProfile.rank,
    {position: 2, tied: 3, of: 6, sales: 200, listed: true},
    '一个品比它高；它和另外两个数一样',
  );
  assert.deepEqual(
    r.brandProfile.top.map((p) => p.asin),
    ['B0B', 'B0GX1HKZRN', 'B0A', 'B0C'],
  );
  const md = renderDossierMarkdown(r.dossier);
  assert.ok(md.includes('本品品牌的画像'), md);
  assert.ok(md.includes('- 品牌「Quilt Co」名下 6 个品'), md);
  assert.ok(
    md.includes(
      '- 名下一个月卖多少：约 700 件、约 $14000（3 家；估——一家人在品表里每行带的是同一个数，按"数一样的算一家"去掉重复后的合计）',
    ),
    md,
  );
  assert.ok(md.includes('- 在卖的卖家 2 个：Quilt Co（5 个品）、Other（1 个品）'), md);
  assert.ok(md.includes('- 铺在 1 个类目：Home & Kitchen（6）'), md);
  assert.ok(md.includes('- 本品所在的细类里，这个品牌放了「Laundry Baskets」4 个'), md);
  assert.ok(md.includes('- 本品月销 200，在名下排第 2（3 个品数一样），一共 6 个品'), md);
  assert.ok(md.includes('  - B0B｜月销 300｜月销额 $6000｜Cups'), md);
  assert.ok(md.includes('接口给的合计（1200 件）把每个子体都算了一遍，只当上限看'), md);
  assert.ok(!r.dossier.caveats.some((c) => c.includes('品牌画像')), JSON.stringify(r.dossier.caveats));

  const off = await run(fakeAdapter(over), {noSocial: true, noPatent: true});
  assert.equal(off.brandProfile, null);
  assert.equal(seen.length, 1, '没带开关就不查');
  assert.ok(!renderDossierMarkdown(off.dossier).includes('本品品牌的画像'));

  const noBrand = await run(fakeAdapter({...over, getProduct: async () => ({...product, brand: undefined})}), opts);
  assert.equal(seen.length, 1, '没有品牌名不去查');
  assert.ok(
    noBrand.dossier.caveats.some((c) => c === '品牌画像没出结果：本品没有品牌名，品牌画像没查'),
    JSON.stringify(noBrand.dossier.caveats),
  );

  const empty = await run(
    fakeAdapter({...over, getBrandProfile: async () => ({...profile, ok: false, reason: '这个品牌名下没查到品'})}),
    opts,
  );
  assert.ok(
    empty.dossier.caveats.some((c) => c === '品牌画像没出结果：这个品牌名下没查到品'),
    JSON.stringify(empty.dossier.caveats),
  );
  assert.ok(!renderDossierMarkdown(empty.dossier).includes('本品品牌的画像'));

  const noMethod = await run(fakeAdapter({...over, getBrandProfile: undefined}), opts);
  assert.ok(
    noMethod.dossier.caveats.some((c) => c === '品牌画像没查：适配器没有这个取数'),
    JSON.stringify(noMethod.dossier.caveats),
  );

  const other = await wmtRun({getBrandProfile: over.getBrandProfile}, opts);
  assert.equal(other.brandProfile, null);
  assert.equal(seen.length, 1, '别的平台不调');
  assert.ok(
    other.dossier.caveats.some((c) => c === '品牌画像只有亚马逊有（命令行通道），这个平台没查'),
    JSON.stringify(other.dossier.caveats),
  );
});

test('brandProfileOf：名下头部 / 本品排名 / 本品所在的细类；月销那两列没读出来时头部和排名都不出；本品不在名下时拿自己的月销比', () => {
  const res = {
    ok: true,
    brand: 'B',
    subCategories: [{name: 'X', nodeId: '1', products: 2}],
    products: [
      {asin: 'A', sales: 50, amount: 100, subCategories: [{name: 'X', nodeId: '1'}]},
      {asin: 'B1', sales: 300, amount: null, subCategories: []},
      {asin: 'C', sales: 0, amount: 0, subCategories: []},
      {asin: 'D', sales: 50, amount: null, subCategories: []},
    ],
  };
  const r = brandProfileOf(res, {selfId: 'A'});
  assert.deepEqual(
    r.top.map((p) => p.asin),
    ['B1', 'A', 'D'],
    '月销是 0 的不进头部',
  );
  assert.deepEqual(
    r.selfSubCategories.map((s) => s.name),
    ['X'],
  );
  assert.deepEqual(r.rank, {position: 2, tied: 2, of: 4, sales: 50, listed: true});
  const away = brandProfileOf(res, {selfId: 'ZZZ', selfSales: 400});
  assert.deepEqual([away.rank.position, away.rank.listed, away.rank.sales, away.self], [1, false, 400, null]);
  const blind = brandProfileOf(
    {...res, products: res.products.map((p) => ({...p, sales: null}))},
    {selfId: 'A', selfSales: 50},
  );
  assert.equal(blind.top.length, 0);
  assert.equal(blind.rank, null);
  assert.equal(brandProfileOf(null), null);
  assert.equal(brandProfileOf({ok: false, reason: 'x'}).reason, 'x');
});

test('平台 AI 解读（--ai-report，2026-12-09）：档案里只列它分几块、全文在哪，不抄正文；月销不到线不提交；默认不跑；别的平台如实写', async () => {
  const seen = [];
  const report = {
    ok: true,
    taskId: 'abc',
    report: '# 品牌解读\n正文很长\n# 用户满意度分析\n更多正文',
    parts: ['品牌解读', '用户满意度分析'],
    chars: 20,
    reason: null,
    note: null,
    polls: 8,
  };
  const product = {id: 'B0GX1HKZRN', title: 'Quilted Laundry Basket', price: 23.96, currency: 'USD', salesMonthly: 900};
  const over = {
    getProduct: async () => product,
    getAiReport: async (id, extra) => {
      seen.push([id, extra]);
      return report;
    },
  };
  const opts = {aiReport: true, noSocial: true, noPatent: true};
  const r = await run(fakeAdapter(over), opts);
  assert.deepEqual(seen, [['B0GX1HKZRN', {monthlySales: 900}]], '月销（当天详情里的）一并给适配器，不到线它不提交');
  const md = renderDossierMarkdown(r.dossier);
  assert.ok(md.includes('平台 AI 解读（全文另存）'), md);
  assert.ok(md.includes('- 平台给这个品写了一份 AI 解读，20 字，分 2 块：品牌解读 ｜ 用户满意度分析'), md);
  assert.ok(md.includes('- 全文：档案同目录下的 .ai-report.md'), md);
  assert.ok(md.includes('- 口径：亚马逊 AI 解读（任务 abc，等了 8 轮才生成）；平台只给月销过线的品做'), md);
  assert.ok(!md.includes('正文很长'), '正文不往一页档案里抄');
  assert.ok(!r.dossier.caveats.some((c) => c.includes('AI 解读')), JSON.stringify(r.dossier.caveats));

  const off = await run(fakeAdapter(over), {noSocial: true, noPatent: true});
  assert.equal(off.aiReport, null);
  assert.equal(seen.length, 1, '没带开关就不查');

  const low = {
    ok: false,
    taskId: null,
    report: null,
    parts: [],
    chars: 0,
    reason: '平台只给月销 500 以上的品做 AI 解读，本品月销 100，没提交',
    note: null,
    polls: 0,
  };
  const skipped = await run(fakeAdapter({...over, getAiReport: async () => low}), opts);
  assert.ok(
    skipped.dossier.caveats.some(
      (c) => c === 'AI 解读没出结果：平台只给月销 500 以上的品做 AI 解读，本品月销 100，没提交',
    ),
    JSON.stringify(skipped.dossier.caveats),
  );
  assert.ok(!renderDossierMarkdown(skipped.dossier).includes('平台 AI 解读（全文另存）'));

  const late = await run(
    fakeAdapter({
      ...over,
      getAiReport: async () => {
        throw new Error('AI 解读任务 abc 等了 10 分钟还没生成：重跑会再提交一次');
      },
    }),
    opts,
  );
  assert.ok(
    late.dossier.caveats.some((c) => c === 'AI 解读没拿到：AI 解读任务 abc 等了 10 分钟还没生成：重跑会再提交一次'),
    JSON.stringify(late.dossier.caveats),
  );

  const other = await wmtRun({getAiReport: over.getAiReport}, opts);
  assert.equal(other.aiReport, null);
  assert.equal(seen.length, 1, '别的平台不调');
  assert.ok(
    other.dossier.caveats.some((c) => c === 'AI 解读只有亚马逊有（命令行通道），这个平台没做'),
    JSON.stringify(other.dossier.caveats),
  );
});

test('实时刷新（--refresh，2026-12-09）：让平台重采本品，采完商品记录重取一遍、档案头部写明；没触发 / 没做成 / 旧缓存没作废 / 别的平台如实写', async () => {
  const got = [];
  const product = {id: 'B0GX1HKZRN', title: 'Quilted Laundry Basket', price: 23.96, currency: 'USD'};
  const base = {
    ok: true,
    status: 1,
    statusLabel: '完成',
    finishedAt: '202612091143',
    polls: 2,
    reason: null,
    message: null,
    updateHours: 24,
  };
  const over = {
    getProduct: async () => {
      got.push(1);
      return product;
    },
    refreshDetail: async () => ({...base, triggered: true, cacheCleared: true}),
  };
  const opts = {refresh: true, noSocial: true, noPatent: true};
  const r = await run(fakeAdapter(over), opts);
  assert.equal(got.length, 2, '刷新采完了：第一步读的是刷新前的详情，商品记录重取一遍');
  const md = renderDossierMarkdown(r.dossier);
  assert.ok(md.includes('- 详情：已让平台实时重采（12-09 11:43 采完，北京时间）'), md);
  assert.ok(!r.dossier.caveats.some((c) => c.includes('实时刷新')), JSON.stringify(r.dossier.caveats));

  got.length = 0;
  const fresh = await run(
    fakeAdapter({
      ...over,
      refreshDetail: async () => ({
        ...base,
        triggered: false,
        finishedAt: null,
        polls: 0,
        reason: '在额定时间范围内，该产品已经更新过，无需重复更新。',
      }),
    }),
    opts,
  );
  assert.equal(got.length, 1, '平台的数据是新的：没重新采，不重取');
  assert.ok(renderDossierMarkdown(fresh.dossier).includes('- 详情：平台的数据在 24 小时内更新过，没重新采'));
  assert.ok(!fresh.dossier.caveats.some((c) => c.includes('实时刷新')));

  got.length = 0;
  const off = await run(fakeAdapter(over), {noSocial: true, noPatent: true});
  assert.equal(got.length, 1);
  assert.equal(off.realtimeRefresh, null, '没带开关不做');

  const failed = await run(
    fakeAdapter({...over, refreshDetail: async () => ({...base, ok: false, reason: '实时刷新额度不足'})}),
    opts,
  );
  assert.ok(
    failed.dossier.caveats.some((c) => c === '实时刷新没成：实时刷新额度不足'),
    JSON.stringify(failed.dossier.caveats),
  );

  const late = await run(
    fakeAdapter({
      ...over,
      refreshDetail: async () => {
        throw new Error('实时刷新 B0GX1HKZRN 等了 8 分钟还没采完：平台还在采，重跑会接着等、不重复计费');
      },
    }),
    opts,
  );
  assert.ok(
    late.dossier.caveats.some(
      (c) => c === '实时刷新没做成：实时刷新 B0GX1HKZRN 等了 8 分钟还没采完：平台还在采，重跑会接着等、不重复计费',
    ),
    JSON.stringify(late.dossier.caveats),
  );

  const stale = await run(
    fakeAdapter({...over, refreshDetail: async () => ({...base, triggered: true, cacheCleared: false})}),
    opts,
  );
  assert.ok(
    stale.dossier.caveats.some((c) => c === '实时刷新采完了，但当天缓存的旧详情没作废掉：档案里的详情可能还是刷新前的'),
    JSON.stringify(stale.dossier.caveats),
  );

  const noMethod = await run(fakeAdapter({getProduct: over.getProduct}), opts);
  assert.ok(
    noMethod.dossier.caveats.some((c) => c === '实时刷新没做：适配器没有这个取数'),
    JSON.stringify(noMethod.dossier.caveats),
  );

  const other = await wmtRun({refreshDetail: over.refreshDetail}, opts);
  assert.equal(other.realtimeRefresh, null);
  assert.ok(
    other.dossier.caveats.some((c) => c === '实时刷新只有亚马逊有（命令行通道），这个平台没做'),
    JSON.stringify(other.dossier.caveats),
  );
});

test('dropCachedDetail：实时刷新采完以后作废当天缓存的详情；本来就没有也算删成（删没删成都照实回）', () => {
  const dir = mkdtempSync(join(tmp, 'detail-'));
  writeCache(join(dir, 'b0gx1hkzrn.json'), {asin: 'B0GX1HKZRN'});
  assert.equal(existsSync(join(dir, 'b0gx1hkzrn.json')), true);
  assert.equal(dropCachedDetail(dir, 'B0GX1HKZRN'), true);
  assert.equal(existsSync(join(dir, 'b0gx1hkzrn.json')), false, '当天的旧详情删掉了，后面的取数重新拉');
  assert.equal(dropCachedDetail(dir, 'B0GX1HKZRN'), true, '本来就没有');
  assert.equal(dropCachedDetail(join(dir, 'no-such-dir'), 'B0GX1HKZRN'), true);
});

test('cachedTask（2026-12-09）：提交一步计费的异步任务——任务号按天落盘，这一轮等不到，下一轮拿同一个任务号接着等、不重新提交', async () => {
  const {makeCache} = await import('../programs/select/adapters/common.mjs');
  const {cachedTask} = makeCache(mkdtempSync(join(tmp, 'task-')));
  let submitted = 0;
  const submit = () => {
    submitted += 1;
    return {ok: true, taskId: 'abc', reason: null, note: 'n'};
  };
  // 第一轮：等不到（抛错），结果不落盘
  await assert.rejects(
    cachedTask('2026-12-09', 'ai-report', 'B0GX1HKZRN', submit, async () => {
      throw new Error('还没生成');
    }),
    /还没生成/,
  );
  assert.equal(submitted, 1);
  // 第二轮：不重新提交，接着等同一个任务（提交时记下的话也带过来）
  const second = await cachedTask('2026-12-09', 'ai-report', 'B0GX1HKZRN', submit, async (task) => ({
    ok: true,
    taskId: task.taskId,
    note: task.note,
  }));
  assert.deepEqual(second, {ok: true, taskId: 'abc', note: 'n'});
  assert.equal(submitted, 1, '提交只发生一次');
  // 第三轮：结果已经落盘，不等也不提交
  let waited = 0;
  const third = await cachedTask('2026-12-09', 'ai-report', 'B0GX1HKZRN', submit, async () => {
    waited += 1;
    return null;
  });
  assert.deepEqual(third, second);
  assert.equal(waited, 0);
  // 换了一天：任务号不跨天，重新提交
  await cachedTask('2026-12-10', 'ai-report', 'B0GX1HKZRN', submit, async () => ({ok: true, taskId: 'abc'}));
  assert.equal(submitted, 2);
  // 没提交成：原样回、也落盘，一天内不再反复判
  let judged = 0;
  const no = () => {
    judged += 1;
    return {ok: false, taskId: null, reason: '月销不到线', note: null};
  };
  const a = await cachedTask('2026-12-09', 'ai-report', 'B0OTHER', no, async () => null);
  const b = await cachedTask('2026-12-09', 'ai-report', 'B0OTHER', no, async () => null);
  assert.deepEqual([a.ok, b.reason, judged], [false, '月销不到线', 1]);
});
