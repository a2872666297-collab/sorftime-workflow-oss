// 命令行通道 2026-12-09 再接的三样：品牌画像 / 实时刷新 / 平台 AI 解读。离线：call 和 sleep 都注入假的，不发请求。
// 回包形状照 2026-11-27 留痕和 2026-12-09 真跑抄；假 call / sleep 在 _cli-realtime-products-helpers.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AI_REPORT_MIN_MONTHLY_SALES,
  AI_REPORT_SITES,
  BRAND_NUMBER_COLUMNS,
  fetchAiReport,
  fetchBrandProfile,
  parseAiReport,
  parseBrandProfile,
  parseRefreshStatus,
  refreshProductRealtime,
  submitAiReport,
  waitAiReport,
} from '../platforms/amazon/cli.mjs';
import {fakeCli, noSleep} from './_cli-realtime-products-helpers.mjs';

// ── 2026-12-09 再接三样：品牌画像 / 实时刷新 / 平台 AI 解读。回包形状照 2026-11-27 留痕和 2026-12-09 真跑抄 ──
const BRAND_DATA = {
  BrandName: 'Vtopmart',
  Representation: [5, 450, 900000],
  PublishDate: [[1, 100, 100000]],
  Seller: [
    ['Vtopmart Direct', 4, 440, 880000],
    ['', 1, 10, 20000],
  ],
  Category: [
    ['Home & Kitchen', 'home-garden', 4, 440, 880000],
    ['Office Products', 'office-products', 1, 10, 20000],
  ],
  SubCategory: [
    ['Drawer Organizers', 3744461, 3, 300, 600000],
    ['', 21377130011, 1, 10, 20000],
  ],
  Products: [
    ['B0CTF9TYZ4', 100, 200000, '', '', 'Drawer Organizers:3744461'],
    ['B0CTFC1VJS', 100, 200000, '', '', 'Drawer Organizers:3744461;Cups:21377130011'],
    ['B0GX1HKZRN', 200, 400000, '', '', 'Drawer Organizers:3744461'],
    ['B0LOW', 50, 100000, '', '', 'Cups:21377130011'],
    ['B0NONE', 0, 0, '', '', ''],
    ['', 9, 9, '', '', ''],
  ],
};
const UNVERIFIED = {sales: false, amount: false, asOf: null};
const VERIFIED = {sales: true, amount: true, asOf: '2026-12-09'};
const collecting = (endpoint, data) =>
  Object.assign(new Error(`CLI 业务错误 ${endpoint}: code=99 message=Collecting in progress`), {
    code: 99,
    body: {Code: 99, Message: 'Collecting in progress', Data: data},
  });
const at = (iso) => () => new Date(iso);

test('品牌画像回包 → 统一形状：两个没说明的数没对上账就不读；对上了读成月销 / 月销额，合计按"数一样的算一家"去掉子体的重复', () => {
  const blind = parseBrandProfile(BRAND_DATA, {site: 'US', numberColumns: UNVERIFIED});
  assert.equal(blind.ok, true);
  assert.equal(blind.brand, 'Vtopmart');
  assert.equal(blind.productCount, 5, '没有 ASIN 的行丢掉');
  assert.ok(
    blind.products.every((p) => p.sales === null && p.amount === null),
    '没对上账：两个数都是 null',
  );
  assert.equal(blind.reported.sales, null);
  assert.equal(blind.families, null);
  assert.deepEqual(blind.sellers, [{name: 'Vtopmart Direct', products: 4}]);
  assert.equal(blind.categories.length, 2);
  assert.deepEqual(
    blind.subCategories.map((s) => [s.name, s.nodeId, s.products]),
    [
      ['Drawer Organizers', '3744461', 3],
      [null, '21377130011', 1],
    ],
  );
  assert.deepEqual(blind.products[0].subCategories, [{name: 'Drawer Organizers', nodeId: '3744461'}]);
  assert.equal(blind.products[1].subCategories.length, 2, '一个品挂在几个细类下');

  const seen = parseBrandProfile(BRAND_DATA, {site: 'US', numberColumns: VERIFIED});
  assert.deepEqual(
    seen.products.map((p) => p.sales),
    [100, 100, 200, 50, 0],
  );
  assert.deepEqual(
    seen.products.map((p) => p.amount),
    [2000, 2000, 4000, 1000, 0],
    '分读成元',
  );
  assert.deepEqual(seen.reported, {products: 5, sales: 450, amount: 9000}, '接口给的合计照抄');
  assert.deepEqual(seen.families, {count: 3, sales: 350, amount: 7000}, '一家人每行带同一个数：去掉重复是 3 家');
  const jp = parseBrandProfile(BRAND_DATA, {site: 'JP', numberColumns: VERIFIED});
  assert.equal(jp.products[0].sales, 100);
  assert.equal(jp.products[0].amount, null, '日本站的金额单位没有留痕可对，不读');
  assert.equal(jp.families.amount, null);
  assert.equal(BRAND_NUMBER_COLUMNS.sales, true, '2026-12-09 真跑对上账了，正式口径是读');
  assert.equal(BRAND_NUMBER_COLUMNS.asOf, '2026-12-09');

  const none = parseBrandProfile({BrandName: 'X', Products: []});
  assert.equal(none.ok, false);
  assert.equal(none.reason, '这个品牌名下没查到品');
  assert.equal(none.productCount, 0);
  assert.equal(parseBrandProfile(null).ok, false, '回包是空的也不抛');
});

test('品牌画像取数：按品牌名调 BrandRequest；没给品牌名直接抛', () => {
  const {calls, call} = fakeCli({BrandRequest: [{Code: 0, Data: BRAND_DATA}]});
  const res = fetchBrandProfile({brand: ' Vtopmart ', site: 'US', call});
  assert.deepEqual(
    calls.map((c) => [c.endpoint, c.params]),
    [['BrandRequest', {Brand: 'Vtopmart'}]],
  );
  assert.equal(res.brand, 'Vtopmart');
  assert.throws(() => fetchBrandProfile({brand: '  ', call}), /需要品牌名/);
});

test('实时刷新的状态行：认"完成时间不早于这次触发"的完成行 → 还在采的行 → 失败的行（失败的不带时间，分不出新旧）', () => {
  const rows = ['B0GX1HKZRN:1:202612091100', 'B0GX1HKZRN:0:--', 'B0OTHER:4:--'];
  assert.deepEqual(
    parseRefreshStatus(rows, 'B0GX1HKZRN'),
    {status: 1, finishedAt: '202612091100'},
    '不给触发时刻：第一条完成行',
  );
  assert.deepEqual(
    parseRefreshStatus(rows, 'b0gx1hkzrn', {sinceStamp: '202612091142'}),
    {status: 0, finishedAt: null},
    '上一次的完成不算，还在采',
  );
  assert.deepEqual(
    parseRefreshStatus(['B0GX1HKZRN:1:202612091143', 'B0GX1HKZRN:0:--'], 'B0GX1HKZRN', {sinceStamp: '202612091142'}),
    {status: 1, finishedAt: '202612091143'},
  );
  assert.deepEqual(
    parseRefreshStatus(['B0GX1HKZRN:3:--'], 'B0GX1HKZRN', {sinceStamp: '202612091142'}),
    {status: 3, finishedAt: null},
    '只有失败的行也认，不干等到超时',
  );
  assert.deepEqual(
    parseRefreshStatus(['B0GX1HKZRN:3:--', 'B0GX1HKZRN:0:--'], 'B0GX1HKZRN', {sinceStamp: '202612091142'}),
    {status: 0, finishedAt: null},
    '有在采的行就先当在采',
  );
  assert.deepEqual(
    parseRefreshStatus(['B0GX1HKZRN:1:20261209114322'], 'B0GX1HKZRN'),
    {status: 1, finishedAt: '202612091143'},
    '多带秒的只比到分',
  );
  assert.equal(parseRefreshStatus(rows, 'B0NOPE'), null);
  assert.equal(parseRefreshStatus(null, 'B0GX1HKZRN'), null);
});

test('实时刷新端到端：窗口内更新过（接口说"无需重复更新" / 直接回详情）→ 没触发，不去查状态', async () => {
  const msg = '在额定时间范围内，该产品已经更新过，无需重复更新。请通过ProductRequest获取产品详情。';
  const a = fakeCli({ProductRealtimeRequest: [{Code: 0, Message: msg}]});
  const fresh = await refreshProductRealtime({asin: 'B0GX1HKZRN', call: a.call, sleep: noSleep});
  assert.deepEqual([fresh.ok, fresh.triggered, fresh.reason, fresh.updateHours], [true, false, msg, 24]);
  assert.equal(a.calls.length, 1);
  assert.deepEqual(a.calls[0].params, {asin: 'B0GX1HKZRN', update: 24});

  const b = fakeCli({ProductRealtimeRequest: [{Code: 0, Data: {asin: 'B0GX1HKZRN', title: 'x'}}]});
  const direct = await refreshProductRealtime({asin: 'B0GX1HKZRN', updateHours: 999, call: b.call, sleep: noSleep});
  assert.equal(direct.triggered, false);
  assert.equal(direct.reason, '接口直接回了商品详情，没重新采');
  assert.equal(b.calls[0].params.update, 120, '窗口最长 120 小时');
});

test('实时刷新端到端：触发了（回"采集中"）→ 按北京时间的日期查状态，等到完成；日期按触发时刻算', async () => {
  const {calls, call} = fakeCli({
    ProductRealtimeRequest: [collecting('ProductRealtimeRequest')],
    ProductRealtimeRequestStatusQuery: [
      {Code: 0, Data: ['B0GX1HKZRN:1:202612091100']},
      {Code: 0, Data: ['B0GX1HKZRN:0:--']},
      {Code: 0, Data: ['B0GX1HKZRN:1:202612091143']},
    ],
  });
  const res = await refreshProductRealtime({asin: 'B0GX1HKZRN', call, sleep: noSleep, now: at('2026-12-09T03:42:00Z')});
  assert.deepEqual(
    [res.ok, res.triggered, res.status, res.statusLabel, res.finishedAt, res.polls, res.message],
    [true, true, 1, '完成', '202612091143', 3, 'Collecting in progress'],
  );
  assert.deepEqual(
    calls.map((c) => c.endpoint),
    [
      'ProductRealtimeRequest',
      'ProductRealtimeRequestStatusQuery',
      'ProductRealtimeRequestStatusQuery',
      'ProductRealtimeRequestStatusQuery',
    ],
  );
  assert.deepEqual(
    [...new Set(calls.slice(1).map((c) => c.params.queryDate))],
    ['2026-12-09'],
    '触发在 11:42（北京时间）：查当天的任务',
  );

  // 刚过零点：零点前提交的任务记在前一天名下，前一天没查到再查当天
  const midnight = fakeCli({
    ProductRealtimeRequest: [collecting('ProductRealtimeRequest')],
    ProductRealtimeRequestStatusQuery: [
      {Code: 0, Data: []},
      {Code: 0, Data: ['B0GX1HKZRN:1:202612090001']},
    ],
  });
  const crossed = await refreshProductRealtime({
    asin: 'B0GX1HKZRN',
    call: midnight.call,
    sleep: noSleep,
    now: at('2026-12-08T16:00:30Z'),
  });
  assert.deepEqual([crossed.ok, crossed.finishedAt, crossed.polls], [true, '202612090001', 1]);
  assert.deepEqual(
    midnight.calls.slice(1).map((c) => c.params.queryDate),
    ['2026-12-08', '2026-12-09'],
  );
});

test('实时刷新端到端：提交没明说触发、状态列表里也没有这个品 → 按没触发收；失败了照实报；等超时抛错；别的业务错误原样抛', async () => {
  // 固定在北京时间白天（2026-12-10 补）：一个轮询跨零点会多查前一天的任务（产品逻辑是对的），
  // 但会让这个测试准备的 StatusQuery 回包数量对不上——每天 00:00–00:59 跑都会挂，跟被测逻辑无关。
  const FIXED_NOW = () => new Date('2026-12-09T10:00:00Z');
  const a = fakeCli({
    ProductRealtimeRequest: [{Code: 0, Message: 'ok'}],
    ProductRealtimeRequestStatusQuery: [
      {Code: 0, Data: []},
      {Code: 0, Data: ['B0OTHER:1:202612091143']},
      {Code: 0, Data: null},
    ],
  });
  const unsure = await refreshProductRealtime({asin: 'B0GX1HKZRN', call: a.call, sleep: noSleep, now: FIXED_NOW});
  assert.deepEqual([unsure.ok, unsure.triggered, unsure.polls], [true, false, 3]);
  assert.equal(unsure.reason, '接口没说触发了刷新（ok），状态列表里也没有这个品的任务');

  const b = fakeCli({
    ProductRealtimeRequest: [collecting('ProductRealtimeRequest')],
    ProductRealtimeRequestStatusQuery: [{Code: 0, Data: ['B0GX1HKZRN:4:--']}],
  });
  const broke = await refreshProductRealtime({asin: 'B0GX1HKZRN', call: b.call, sleep: noSleep, now: FIXED_NOW});
  assert.deepEqual(
    [broke.ok, broke.triggered, broke.statusLabel, broke.reason],
    [false, true, '额度不足', '实时刷新额度不足'],
  );

  const c = fakeCli({
    ProductRealtimeRequest: [collecting('ProductRealtimeRequest')],
    ProductRealtimeRequestStatusQuery: [
      {Code: 0, Data: ['B0GX1HKZRN:0:--']},
      {Code: 0, Data: ['B0GX1HKZRN:0:--']},
      {Code: 0, Data: ['B0GX1HKZRN:0:--']},
    ],
  });
  await assert.rejects(
    refreshProductRealtime({
      asin: 'B0GX1HKZRN',
      call: c.call,
      sleep: noSleep,
      now: FIXED_NOW,
      maxPolls: 2,
      pollMs: 60000,
    }),
    /等了 2 分钟还没采完：平台还在采，重跑会接着等、不重复计费/,
  );
  assert.equal(c.calls.length, 3, '到了上限就停，不多打');

  const d = fakeCli({
    ProductRealtimeRequest: [
      Object.assign(new Error('CLI 业务错误 ProductRealtimeRequest: code=10 message=invalid'), {code: 10}),
    ],
  });
  await assert.rejects(refreshProductRealtime({asin: 'B0GX1HKZRN', call: d.call, sleep: noSleep}), /code=10/);
  await assert.rejects(refreshProductRealtime({call: d.call, sleep: noSleep}), /需要 asin/);
});

const AI_REPORT = '# Vtopmart 6 Pack Bins\n## 此类产品在美国市场概况\n- 场景一\n# 用户满意度分析\n## 满意的方面\n文本';

test('AI 解读回包：suc 是 "1" 且有正文才算生成完；标题拆出来，一级标题 = 报告分几大块', () => {
  const done = parseAiReport({suc: '1', textReport: AI_REPORT, htmlReport: null});
  assert.equal(done.done, true);
  assert.equal(done.html, null);
  assert.deepEqual(done.headings, [
    {level: 1, text: 'Vtopmart 6 Pack Bins'},
    {level: 2, text: '此类产品在美国市场概况'},
    {level: 1, text: '用户满意度分析'},
    {level: 2, text: '满意的方面'},
  ]);
  assert.equal(parseAiReport({suc: '0', textReport: ''}).done, false);
  assert.equal(parseAiReport({suc: '1', textReport: ''}).done, false, '说好了却没正文：接着等');
  assert.equal(parseAiReport(null).done, false);
  assert.equal(parseAiReport({suc: '1', textReport: 'x', htmlReport: '<p>1</p>'}).html, '<p>1</p>');
  assert.deepEqual([...AI_REPORT_SITES], ['US', 'GB', 'DE', 'FR', 'CA', 'JP', 'ES', 'IT', 'MX']);
  assert.equal(AI_REPORT_MIN_MONTHLY_SALES, 500);
});

test('AI 解读端到端：提交纯文字版 → 轮询取结果（没生成完的回包和"采集中"都当还没好）→ 拿到正文；任务号是字符串', async () => {
  const {calls, call} = fakeCli({
    ProductAssistant: [{Code: 0, RequestConsumed: 25, Data: 'a04f95ae902b4cc0adece10d5b333a83'}],
    AIResult: [
      collecting('AIResult'),
      {Code: 0, Data: {suc: '0'}},
      {Code: 0, Data: {suc: '1', textReport: AI_REPORT, htmlReport: null}},
    ],
  });
  const res = await fetchAiReport({asin: 'B0GX1HKZRN', site: 'US', monthlySales: 501, call, sleep: noSleep});
  assert.deepEqual(
    [res.ok, res.taskId, res.polls, res.chars, res.parts, res.reason, res.note],
    [
      true,
      'a04f95ae902b4cc0adece10d5b333a83',
      3,
      AI_REPORT.length,
      ['Vtopmart 6 Pack Bins', '用户满意度分析'],
      null,
      null,
    ],
  );
  assert.equal(res.report, AI_REPORT);
  assert.deepEqual(calls[0], {
    endpoint: 'ProductAssistant',
    params: {asin: 'B0GX1HKZRN', type: 0},
    opts: {platform: 'amazon', site: 'US'},
  });
  assert.deepEqual(
    calls.slice(1).map((c) => [c.endpoint, c.params]),
    [
      ['AIResult', {taskId: 'a04f95ae902b4cc0adece10d5b333a83'}],
      ['AIResult', {taskId: 'a04f95ae902b4cc0adece10d5b333a83'}],
      ['AIResult', {taskId: 'a04f95ae902b4cc0adece10d5b333a83'}],
    ],
  );

  // 提交时已经有解读在生成（code=99，回包里带着任务号）：接着等那一个，不重复提交
  const busy = fakeCli({
    ProductAssistant: [collecting('ProductAssistant', 'abc123def456')],
    AIResult: [{Code: 0, Data: {suc: '1', textReport: '# A\n正文', htmlReport: null}}],
  });
  const reused = await fetchAiReport({asin: 'B0GX1HKZRN', call: busy.call, sleep: noSleep});
  assert.deepEqual([reused.ok, reused.taskId, reused.polls, reused.parts], [true, 'abc123def456', 1, ['A']]);
  assert.equal(busy.calls.filter((c) => c.endpoint === 'ProductAssistant').length, 1);
  assert.match(reused.note, /已经在生成/);
});

test('AI 解读端到端：月销不到线不提交、不支持的站点不做、等超时抛错并带上最后一次的回包、别的业务错误原样抛', async () => {
  const none = fakeCli({});
  const low = await fetchAiReport({asin: 'B0GX1HKZRN', monthlySales: 500, call: none.call, sleep: noSleep});
  assert.equal(low.ok, false);
  assert.equal(low.reason, '平台只给月销 500 以上的品做 AI 解读，本品月销 500，没提交');
  assert.equal(none.calls.length, 0);
  const far = await fetchAiReport({asin: 'B0GX1HKZRN', site: 'IN', call: none.call, sleep: noSleep});
  assert.match(far.reason, /AI 解读只支持 US \/ GB/);

  const slow = fakeCli({
    ProductAssistant: [{Code: 0, Data: 'abc'}],
    AIResult: [{Code: 0, Data: {suc: '0'}}, new Error('CLI 业务错误 AIResult: code=10 message=task not found')],
  });
  await assert.rejects(
    fetchAiReport({asin: 'B0GX1HKZRN', call: slow.call, sleep: noSleep, maxPolls: 2, pollMs: 60000}),
    /等了 2 分钟还没生成（最后一次取结果：CLI 业务错误 AIResult: code=10/,
  );

  const bad = fakeCli({ProductAssistant: [new Error('CLI 业务错误 ProductAssistant: code=10 message=invalid')]});
  await assert.rejects(fetchAiReport({asin: 'B0GX1HKZRN', call: bad.call, sleep: noSleep}), /code=10/);
  const noTask = fakeCli({ProductAssistant: [{Code: 0, Data: ''}]});
  assert.equal(
    (await fetchAiReport({asin: 'B0GX1HKZRN', call: noTask.call, sleep: noSleep})).reason,
    '提交没返回任务号',
  );
  await assert.rejects(fetchAiReport({call: bad.call, sleep: noSleep}), /需要 asin/);
});

test('AI 解读拆成两步（2026-12-09 真跑：生成十来分钟还没好，重跑不许再提交）：提交拿任务号、等结果另算；没生成完的回包是 suc=2', async () => {
  // 真跑抄来的回包：提交那步实扣 125、任务号是一串十六进制；没生成完时 suc 是数字 2、正文是空串
  const submit = fakeCli({
    ProductAssistant: [
      {
        RequestLeft: 247036,
        RequestConsumed: 125,
        Code: 0,
        Message: 'Success',
        Data: '3c6a587b8e624f3bba70eedd6b39de67',
      },
    ],
  });
  const task = submitAiReport({asin: 'B0GX1HKZRN', site: 'US', monthlySales: 15722, call: submit.call});
  assert.deepEqual(task, {ok: true, taskId: '3c6a587b8e624f3bba70eedd6b39de67', reason: null, note: null});
  assert.equal(parseAiReport({suc: 2, textReport: '', htmlReport: null}).done, false, 'suc=2 是还在生成');
  const wait = fakeCli({
    AIResult: [
      {Code: 0, Data: {suc: 2, textReport: '', htmlReport: null}},
      {Code: 0, Data: {suc: 1, textReport: '# A\n正文', htmlReport: null}},
    ],
  });
  const report = await waitAiReport({taskId: task.taskId, site: 'US', call: wait.call, sleep: noSleep});
  assert.deepEqual(
    [report.ok, report.taskId, report.polls, report.parts, report.note],
    [true, '3c6a587b8e624f3bba70eedd6b39de67', 2, ['A'], null],
  );
  assert.deepEqual(
    wait.calls.map((c) => [c.endpoint, c.params]),
    [
      ['AIResult', {taskId: '3c6a587b8e624f3bba70eedd6b39de67'}],
      ['AIResult', {taskId: '3c6a587b8e624f3bba70eedd6b39de67'}],
    ],
  );

  const low = fakeCli({});
  assert.deepEqual(submitAiReport({asin: 'B0GX1HKZRN', monthlySales: 300, call: low.call}), {
    ok: false,
    taskId: null,
    reason: '平台只给月销 500 以上的品做 AI 解读，本品月销 300，没提交',
    note: null,
  });
  assert.equal(low.calls.length, 0);
  await assert.rejects(waitAiReport({taskId: '', call: wait.call, sleep: noSleep}), /需要 taskId/);
});

test('AI 解读的解析器对一遍留痕 2026-11-27 的真实正文形状：标题行尾带两个空格要去掉，一级标题是报告分几大块', () => {
  const body = [
    '# Vtopmart 6 Pack Clear Stackable Storage Bins with Lids and Handles, Large  ',
    '## 此类产品在美国市场概况',
    '### 1）产品使用场景  ',
    '- 家庭厨房台面收纳',
    '# 用户满意度分析',
    '正文',
  ].join('\n');
  const real = parseAiReport({suc: '1', textReport: body, htmlReport: null});
  assert.equal(real.done, true);
  assert.deepEqual(real.headings, [
    {level: 1, text: 'Vtopmart 6 Pack Clear Stackable Storage Bins with Lids and Handles, Large'},
    {level: 2, text: '此类产品在美国市场概况'},
    {level: 3, text: '1）产品使用场景'},
    {level: 1, text: '用户满意度分析'},
  ]);
});
