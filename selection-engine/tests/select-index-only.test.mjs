// tests/select-index-only.test.mjs — "品只从隐赚榜来、不够就多翻页、本地模型排先后"的默认行为（离线，不花积分）
//
// 2026-12-04 用户定调：只要隐赚指数里的品；数量不够就多翻隐赚榜，不找别的路子替代；想清楚翻几页、条件怎么设，
// 用本地模型给候选排序、逐一验证。这里钉住：
//   ① 默认不按节点搜品（--node-pages=0），清单里的品来源全是隐赚榜
//   ② 类目手里能判的货不够时，接着翻喂它那个方向词的下一页
//   ③ 翻页的规矩：命中太少的词不翻、翻了一页新货太少就不再翻这个词、每个词最多翻到 --index-max-pages、最后才试类目的榜词
//   ④ 回锅的老出货类目也从隐赚榜拿货
//   ⑤ 详情的先后由本地模型排；没排成照旧按规则线索排
//   ⑥ 跨类目盲扫每个类目最多查 --blind-detail-cap 个详情
//   ⑦ 整类偏大至少要查满 2 个详情才算
//   ⑧ candidate-rank 任务：只许在输入给过的编号里排序，重量 / 风险只许在给定标签里选；没被排到的接在后面
//   ⑨ 同一层里货多的类目先扫（rankMarkets 的 boostOf）；出过可做的不加
//   ⑩ cheapJudgeable：光凭榜上数字能不能判；star=0 是哨兵
//   ⑪ 类目池空了，隐赚路线换词也走隐赚榜，不走按类目名搜的老路
//   ⑫⑬⑭ 主词广告费超线只贴提醒、不拦路（2026-12-04 用户定调）：品照常查详情判可做并带提醒；同类目里不用贴条的先查先留；
//        类目级的广告闸也不再整类排除，显式 adShareSoft: false 才排除
//   ⑮ 履约费占售价超线只贴提醒、不判死（盲扫查到不用贴条的可做才收手）   ⑯ 类目归属靠名字猜的只提醒、照常查详情

import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  T,
  base,
  boardAdapter,
  calls0,
  cheapJudgeable,
  rankMarkets,
  run,
  stageIndexMarkets,
  tmp,
} from './_select-index-only-helpers.mjs';

test('① 默认不按节点搜品：清单里的品来源全是隐赚榜，报告首屏的品来源不带"类目精准捞品"', async () => {
  const perWord = {
    wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 12}],
    wb: [{nodeId: 'wb1', name: 'Beta Trays', rows: 12}],
  };
  const calls = calls0();
  const rep = await run('io-default', {...base, categories: 2, zeroStreak: 0}, boardAdapter(calls, {perWord}), []);
  assert.equal((calls.sales ?? []).length, 0, '按节点搜品（product_search）一次都没调');
  assert.ok(!rep.meta.productSourceLabel.includes('类目精准捞品'), rep.meta.productSourceLabel);
  assert.ok(rep.meta.productSourceLabel.includes('接着翻页'), rep.meta.productSourceLabel);
  assert.ok(
    rep.picklist.length > 0 && rep.picklist.every((p) => (p.sources ?? []).includes('index')),
    '每条都来自隐赚榜',
  );
  assert.ok(rep.picklist.every((p) => !(p.sources ?? []).includes('sales')));
});

test('② 类目手里能判的货不够时，接着翻喂它那个方向词的下一页；翻来的行和发现层的行一起判', async () => {
  const perWord = {
    wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 3, page2: 12, page3: 5}],
    wb: [{nodeId: 'wb1', name: 'Beta Trays', rows: 12}],
  };
  // 发现层记下每个类目是哪些词喂的
  const disc = await stageIndexMarkets({
    adapter: boardAdapter({}, {perWord}),
    keywords: ['wa', 'wb'],
    maxKeywords: 2,
    seed: 0,
    today: new Date('2026-12-03T08:00:00Z'),
  });
  const fed = disc.list.find((x) => x.rec.id === 'wa1');
  assert.deepEqual(fed.indexTerms, [{term: 'wa', hits: 3}]);
  const calls = calls0();
  const logs = [];
  const rep = await run(
    'io-paging',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0},
    boardAdapter(calls, {perWord}),
    logs,
  );
  assert.deepEqual(
    calls.board,
    [
      {term: 'wa', page: 1},
      {term: 'wa', page: 2},
    ],
    '只翻了喂它那个词的第 2 页；够了就不再翻',
  );
  assert.ok(
    logs.some((l) => l.includes('直接用隐赚榜捞到的 3 条判（能判的 3 条）')),
    logs.join(' | '),
  );
  assert.ok(
    logs.some((l) => l.includes('能判的货只有 3 条（不足 10），翻隐赚榜「wa」第 2 页 12 条，本类目新货 +12 条')),
    logs.join(' | '),
  );
  assert.equal(rep.summary.rows, 15, '3 条发现层 + 12 条翻来的');
  assert.ok(
    rep.picklist.every((p) => (p.sources ?? []).includes('index')),
    '翻来的行也是隐赚榜的行',
  );
  assert.deepEqual([rep.meta.indexPaging.pages, rep.meta.indexPaging.added, rep.meta.indexPaging.markets], [1, 12, 1]);
  assert.equal((calls.sales ?? []).length, 0);
});

test('③ 翻页的规矩：命中不足 3 条的词不翻；翻了一页新货不足 3 条就不再翻这个词；每个词最多翻到 --index-max-pages；最后才试类目的榜词', async () => {
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 2, page2: 12, page3: 12}]};
  // (a) 第 1 页只带回 2 条（不足 3）：这个词后面不翻，直接试类目的榜词
  const a = calls0();
  const logsA = [];
  await run(
    'io-rule-a',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0},
    boardAdapter(a, {perWord}),
    logsA,
  );
  assert.deepEqual(
    a.board,
    [
      {term: 'wa', page: 1},
      {term: 'alpha trays', page: 1},
    ],
    JSON.stringify(a.board),
  );
  assert.ok(logsA.some((l) => l.includes('翻隐赚榜「alpha trays」第 1 页 20 条')));
  // (b) 第 1 页 4 条（够翻）：第 2 页只带回 1 条新货 → 这个词不再翻第 3 页，转去试榜词
  const b = calls0();
  await run(
    'io-rule-b',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0},
    boardAdapter(b, {perWord: {wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 4, page2: 1, page3: 12}]}}),
    [],
  );
  assert.deepEqual(
    b.board,
    [
      {term: 'wa', page: 1},
      {term: 'wa', page: 2},
      {term: 'alpha trays', page: 1},
    ],
    JSON.stringify(b.board),
  );
  // (c) 每页都带回不少：一直翻到够 10 条，或翻到 --index-max-pages
  const c = calls0();
  const perWordC = {wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 4, page2: 4, page3: 4}]};
  await run(
    'io-rule-c',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0, indexMaxPages: 2},
    boardAdapter(c, {perWord: perWordC}),
    [],
  );
  assert.deepEqual(
    c.board,
    [
      {term: 'wa', page: 1},
      {term: 'wa', page: 2},
      {term: 'alpha trays', page: 1},
    ],
    `只许翻到第 2 页（--index-max-pages=2）：${JSON.stringify(c.board)}`,
  );
  const d = calls0();
  await run(
    'io-rule-d',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0},
    boardAdapter(d, {perWord: perWordC}),
    [],
  );
  assert.deepEqual(
    d.board.map((x) => `${x.term}#${x.page}`),
    ['wa#1', 'wa#2', 'wa#3'],
    JSON.stringify(d.board),
  );
  // (d2) 默认每个词最多翻到第 10 页（2026-12-04 用户问"为啥只翻 3 页，翻 10 页不行"）：每页都带回 3 条、一直不够，就翻到第 10 页为止，
  //      第 11 页不翻；报告首屏写"每个词最多 10 页"。翻页次数把最后试的榜词那一页也算进去；榜词那页 20 条里有 3 条和第 4 页的编号撞上，
  //      按重复并掉（假端点的编号规矩），所以新货是 27 + 17
  const f = calls0();
  const logsF = [];
  const perPage = Object.fromEntries(Array.from({length: 10}, (_, i) => [i + 1, 3]));
  const repF = await run(
    'io-rule-f',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0, indexTopupRows: 40},
    boardAdapter(f, {perWord: {wa: [{nodeId: 'wa1', name: 'Alpha Trays', perPage}]}, pageCount: 30}),
    logsF,
  );
  assert.deepEqual(
    f.board.map((x) => `${x.term}#${x.page}`),
    [...Array.from({length: 10}, (_, i) => `wa#${i + 1}`), 'alpha trays#1'],
    '翻到第 10 页为止，第 11 页不翻，再去试类目的榜词',
  );
  assert.deepEqual(
    [repF.meta.indexPaging.maxPages, repF.meta.indexPaging.pages, repF.meta.indexPaging.added],
    [10, 10, 44],
    logsF.filter((l) => l.includes('翻隐赚榜')).join(' | '),
  );
  assert.ok(repF.meta.productSourceLabel.includes('每个词最多 10 页'), repF.meta.productSourceLabel);
  // (e) --index-topup-rows=0：一条都不翻
  const e = calls0();
  await run(
    'io-rule-e',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0, indexTopupRows: 0},
    boardAdapter(e, {perWord}),
    [],
  );
  assert.deepEqual(e.board, [{term: 'wa', page: 1}]);
});

test('④ 回锅的老出货类目也从隐赚榜拿货：按它的榜词翻隐赚榜，不按节点搜品', async () => {
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 12}]};
  const historyFile = join(tmp, 'io-history.json');
  writeFileSync(
    historyFile,
    JSON.stringify({
      hx1: {
        name: 'Gamma Hooks',
        day: '2026-12-02',
        status: '候选',
        viable: 2,
        picked: 3,
        runs: 1,
        preset: 'selection-low-barrier',
        platform: 'amazon',
        site: 'US',
      },
    }),
  );
  const calls = calls0();
  const logs = [];
  const rep = await run(
    'io-reseed',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0, fromHistory: 1, historyFile},
    boardAdapter(calls, {perWord, extraNodes: {hx1: 'Gamma Hooks'}}),
    logs,
  );
  assert.equal((calls.sales ?? []).length, 0, '不走按节点搜品');
  assert.ok(
    calls.board.some((x) => x.term === 'gamma hooks' && x.page === 1),
    JSON.stringify(calls.board),
  );
  assert.ok(
    logs.some((l) => l.includes('往轮出过货的类目回锅，按它的榜词「gamma hooks」翻隐赚榜')),
    logs.join(' | '),
  );
  const hooks = rep.markets.find((m) => m.nodeId === 'hx1');
  assert.ok(
    hooks && (hooks.counts?.['可做'] ?? 0) >= 1,
    `回锅的类目从隐赚榜拿到货、照常出货：${JSON.stringify(hooks?.counts)}`,
  );
  assert.equal(hooks.fromHistory, true);
  assert.deepEqual([rep.meta.historySeeded.taken, rep.meta.historySeeded.names], [1, ['Gamma Hooks']]);
});

test('⑤ 详情的先后由本地模型排：排在第一的先查；没排成照旧按规则线索排，不崩', async () => {
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 12}]};
  // 只有 5 号是轻的；本地模型把 5 号排第一 → 一轮 1 个详情就出货
  const heavy = (id) => id !== 'wa1-5';
  const runLocal = async (name, input) => {
    if (name === 'candidate-rank') {
      const first = input.rows.find((r) => r.title.includes('Style 5'));
      const order = [first.id, ...input.rows.map((r) => r.id).filter((x) => x !== first.id)];
      return {ok: true, value: {order, notes: {[first.id]: {weight: 'light', risks: ['none'], reason: '小件'}}}, ms: 1};
    }
    if (name === 'category-screen')
      return {ok: true, value: {items: input.categories.map((c) => ({id: c.id, block: false, reason: '日用品'}))}};
    return {ok: false, errors: ['这个用例不答这个任务']};
  };
  const calls = calls0();
  const logs = [];
  const rep = await run(
    'io-local-rank',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0, detailRound: 1, runLocal},
    boardAdapter(calls, {perWord, heavy}),
    logs,
    {useLocal: true},
  );
  assert.deepEqual(calls.details, ['wa1-5'], `本地模型排第一的先查，出了可做就停：${JSON.stringify(calls.details)}`);
  assert.ok(
    logs.some((l) => l.includes('🟢 本地模型给 12 个候选排了先后')),
    logs.join(' | '),
  );
  assert.deepEqual([rep.meta.localRank.markets, rep.meta.localRank.ranked], [1, 12]);
  // 对照：不开本地模型，按规则线索排，第一个查的不是 5 号
  const calls2 = calls0();
  await run(
    'io-local-off',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0, detailRound: 1},
    boardAdapter(calls2, {perWord, heavy}),
    [],
  );
  assert.notEqual(calls2.details[0], 'wa1-5');
  // 没排成：记一笔，照规则线索往下查
  const failLocal = async (name, input) =>
    name === 'category-screen'
      ? {ok: true, value: {items: input.categories.map((c) => ({id: c.id, block: false, reason: '日用品'}))}}
      : {ok: false, errors: ['本地模型没答上来']};
  const calls3 = calls0();
  const logs3 = [];
  const rep3 = await run(
    'io-local-fail',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0, detailRound: 1, runLocal: failLocal},
    boardAdapter(calls3, {perWord, heavy}),
    logs3,
    {useLocal: true},
  );
  assert.ok(
    logs3.some((l) => l.includes('本地模型排序没跑成（本地模型没答上来），详情按规则线索排')),
    logs3.join(' | '),
  );
  assert.equal(rep3.markets.length, 1);
  assert.equal(rep3.meta.localRank.markets, 0);
});

test('⑥ 跨类目盲扫每个类目最多查 --blind-detail-cap 个详情（默认 8，2026-12-04 从 4 放开）；0 = 不另设上限', async () => {
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 12}]};
  // (a) 默认 8：前 3 个重量没采到（缺数据不算超重，不触发整类偏大的早停）、其余都超重 → 查满 8 个上限才换下一个类目
  const d = calls0();
  const ad = boardAdapter(d, {perWord, heavy: () => true});
  const realDetail = ad.getDetail;
  ad.getDetail = async (id) => (['wa1-1', 'wa1-2', 'wa1-3'].includes(id) ? (d.details.push(id), {id}) : realDetail(id));
  const repD = await run(
    'io-cap-default',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0},
    ad,
    [],
  );
  assert.equal(d.details.length, 8, JSON.stringify(d.details));
  assert.equal(repD.summary.byVerdict.可做, 0);
  // (a2) 全部超重：查满 8 个上限才换下一个类目（不设整类偏大早停——力大飞砖，宁可多花 4 次详情也不漏掉第 5–8 个里能出货的）；只有 9 号才轻也轮不到它
  const e = calls0();
  const repE = await run(
    'io-cap-heavy',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0},
    boardAdapter(e, {perWord, heavy: (id) => id !== 'wa1-9'}),
    [],
  );
  assert.equal(e.details.length, 8, JSON.stringify(e.details));
  assert.equal(repE.summary.byVerdict.可做, 0);
  // (b) 显式给 4：5 号才轻 → 前 4 个查完还没有 → 换下一个类目
  const heavy = (id) => id !== 'wa1-5';
  const a = calls0();
  const repA = await run(
    'io-cap-4',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0, blindDetailCap: 4},
    boardAdapter(a, {perWord, heavy}),
    [],
  );
  assert.equal(a.details.length, 4, JSON.stringify(a.details));
  assert.equal(repA.summary.byVerdict.可做, 0);
  // (c) 0 = 不另设上限
  const b = calls0();
  const repB = await run(
    'io-cap-0',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0, blindDetailCap: 0},
    boardAdapter(b, {perWord, heavy}),
    [],
  );
  assert.equal(b.details.length, 6, `不另设上限时一轮 2 个、第 3 轮里的 5 号出货就停：${JSON.stringify(b.details)}`);
  assert.equal(repB.summary.byVerdict.可做, 1);
});

test('⑫ 默认出够 10 个出货类目才收手（2026-12-04 从 3 放开）：4 个类目都出货时 4 个都扫，不出到 3 个就停', async () => {
  const perWord = {
    wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 12}],
    wb: [{nodeId: 'wb1', name: 'Beta Trays', rows: 12}],
    wc: [{nodeId: 'wc1', name: 'Gamma Trays', rows: 12}],
    wd: [{nodeId: 'wd1', name: 'Delta Trays', rows: 12}],
  };
  const calls = calls0();
  const logs = [];
  const rep = await run(
    'io-target-default',
    {...base, directions: ['wa', 'wb', 'wc', 'wd'], indexSeedCount: 4, zeroStreak: 0, maxPicksPerCategory: 1},
    boardAdapter(calls, {perWord}),
    logs,
  );
  assert.equal(
    calls.market.length,
    4,
    `默认目标是 10 个出货类目，不该在第 3 个之后收手：${JSON.stringify(calls.market)}`,
  );
  assert.equal(rep.summary.byVerdict.可做, 4, '一类一个，4 个类目各出 1 个');
  assert.ok(!logs.some((l) => l.includes('本批提前收手')), logs.filter((l) => l.includes('收手')).join(' | '));
});

test('⑦ 整类偏大至少要查满 2 个详情才算：只查了 1 个超重，不判"整类偏大"', async () => {
  const vehicle = {title: 'Center Console Organizer for Tesla'};
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 12}]};
  // 除了 1 号全是专车专用件（详情救不了，盲扫不查）：只查 1 个 → 不算数
  const a = calls0();
  const repA = await run(
    'io-heavy-1',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0},
    boardAdapter(a, {perWord, heavy: () => true, rowOf: (page, i) => (i >= 1 ? vehicle : {})}),
    [],
  );
  assert.equal(a.details.length, 1);
  assert.notEqual(
    repA.markets[0].status,
    '排除：首批详情全部超重',
    JSON.stringify([repA.markets[0].status, a.details]),
  );
  // 两个普通品都超重 → 判
  const b = calls0();
  const repB = await run(
    'io-heavy-2',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0},
    boardAdapter(b, {perWord, heavy: () => true, rowOf: (page, i) => (i >= 2 ? vehicle : {})}),
    [],
  );
  assert.equal(b.details.length, 2);
  assert.equal(repB.markets[0].status, '排除：首批详情全部超重');
});

test('⑧ candidate-rank：只许在输入给过的编号里排序；重量 / 风险只许在给定标签里选；没被排到的接在后面、不许消失；哨兵值列 missing_fields', async () => {
  const task = T.candidateRank;
  const input = T.candidateRankInput(
    [
      {
        title: 'Coat Hooks 5 Pack',
        price: 27.99,
        reviewCount: 22,
        star: 0,
        salesMonthly: 300,
        ageMonths: 6.2,
        brand: 'ACME',
      },
      {title: 'Heavy Duty Storage Bin', price: 19.99, reviewCount: 140, star: 4.1, salesMonthly: -1, ageMonths: null},
      {title: 'Desk Organizer', price: 0, reviewCount: 10, star: 4.6},
    ],
    {category: 'Coat Hooks', narrow: {weightKgMax: 1, priceMin: 18, priceMax: 55}},
  );
  assert.deepEqual(
    input.rows.map((r) => Object.keys(r).sort()),
    [
      ['brand', 'id', 'missing_fields', 'months_since_launch', 'price', 'reviews', 'sales_per_month', 'title'],
      ['id', 'missing_fields', 'price', 'reviews', 'star', 'title'],
      ['id', 'missing_fields', 'reviews', 'star', 'title'],
    ],
    'star=0 / 月销 -1 / 价格 0 / 上架月数 null 是哨兵或缺数，不能冒充成数值，也不能被静默丢掉',
  );
  assert.deepEqual(input.rows[0].missing_fields, ['star']);
  assert.deepEqual(input.rows[1].missing_fields, ['sales_per_month', 'months_since_launch']);
  assert.deepEqual(input.rows[2].missing_fields, ['price', 'sales_per_month', 'months_since_launch']);
  assert.equal('price' in input.rows[2], false, '0 价不能被写成价格 0 给模型');
  assert.match(task.build(input)[0].content, /missing_fields/);
  assert.deepEqual(input.limits, {weight_kg_max: 1, price_min: 18, price_max: 55});
  const [messages, user] = task.build(input);
  assert.ok(messages.content.includes('Output JSON only') && user.content.includes('"weight_kg_max":1'));
  const ok = task.validate(
    {
      order: [3, 1, 99, 3],
      items: [
        {id: 3, weight: 'light', risks: ['none'], reason: '小件'},
        {id: 1, weight: 'heavy', risks: ['oversized', 'made-up'], reason: '大'},
        {id: 2, weight: 'tiny', risks: [], reason: ''},
      ],
    },
    input,
  );
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.order, ['3', '1', '2'], '编出来的 99 丢弃、重复的 3 只认一次、没排到的 2 接在后面');
  assert.equal(ok.dropped.length, 2 + 2, `重复 / 编出来的 id 各一条，标签不合规的两条：${JSON.stringify(ok.dropped)}`);
  assert.deepEqual(ok.value.notes, {3: {weight: 'light', risks: ['none'], reason: '小件'}});
  assert.equal(task.validate({order: ['x'], items: []}, input).ok, false, '一条有效编号都没有算失败');
  assert.equal(task.count(input), 3);
  assert.ok(T.taskNames().includes('candidate-rank'));
});

test('⑨ 同一层里手里货多的类目先扫（只排先后）；出过可做的不加分；不传 boostOf 是老行为', () => {
  const item = (id, judgeable, over = {}) => ({
    rec: {id, name: id, ...over},
    score: null,
    indexRows: Array.from({length: judgeable}, () => ({
      price: 27.99,
      salesMonthly: 300,
      reviewCount: 30,
      star: 4.5,
      subCategories: [{nodeId: id}],
    })),
  });
  const boostOf = (x) => Math.min(30, (x.indexRows ?? []).length * 3);
  const list = [item('thin', 2), item('thick', 12), item('mid', 5)];
  assert.deepEqual(
    rankMarkets(list, {take: 3, history: {}, boostOf}).map((x) => x.rec.id),
    ['thick', 'mid', 'thin'],
  );
  assert.deepEqual(
    rankMarkets(list, {take: 3, history: {}}).map((x) => x.rec.id),
    ['thin', 'thick', 'mid'],
    '不传 boostOf：按原来的顺序',
  );
  // 往轮战绩照旧管用：出过可做的排前面（加分函数自己决定给不给加）
  const history = {thin: {viable: 2, picked: 3}};
  const onlyNew = (x) => (history[x.rec.id]?.viable > 0 ? 0 : boostOf(x));
  assert.deepEqual(
    rankMarkets(list, {take: 3, history, boostOf: onlyNew, tierOf: (rec) => (history[rec.id]?.viable > 0 ? 0 : 1)}).map(
      (x) => x.rec.id,
    ),
    ['thin', 'thick', 'mid'],
    '出过可做的照旧在最前（流程里它们单独一层），加分只在新类目之间比',
  );
});

test('⑩ cheapJudgeable：售价带 / 评论上限 / 评分下限 / 月销下限都看；star=0 是"没采到"的哨兵，不当低分', () => {
  const narrow = {priceMin: 18, priceMax: 55, reviewMax: 150, starMin: 4, salesMin: 100};
  const row = (over) => ({price: 27.99, salesMonthly: 300, reviewCount: 30, star: 4.5, ...over});
  assert.equal(cheapJudgeable(row({}), narrow), true);
  assert.equal(cheapJudgeable(row({price: 17.99}), narrow), false, '低于售价带');
  assert.equal(cheapJudgeable(row({price: 56}), narrow), false, '超过售价带');
  assert.equal(cheapJudgeable(row({reviewCount: 151}), narrow), false, '评论超线');
  assert.equal(cheapJudgeable(row({star: 0}), narrow), true, 'star=0 是哨兵');
  assert.equal(cheapJudgeable(row({star: 3.9}), narrow), false, '评分低于下限');
  assert.equal(cheapJudgeable(row({salesMonthly: 99}), narrow), false, '月销低于下限');
  assert.equal(cheapJudgeable(row({salesMonthly: null}), narrow), false, '没月销判不了');
  assert.equal(cheapJudgeable(row({price: 0}), narrow), false, '价格 0 是哨兵');
  assert.equal(cheapJudgeable(row({price: 10}), {priceMin: null, priceMax: null}), true, '没设线就不卡');
});
