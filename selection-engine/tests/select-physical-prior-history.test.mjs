// select-physical-prior 流程级（二）：老出货类目回锅、节点行归属、大牌降待核、详情只打救得了的、刚扫过跳过、出货类目排前、本地模型禁区审查（②g–②m）。
// 离线，不花积分；共用夹具在 _select-physical-prior-helpers.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmp, run, indexAdapter, baseSettings} from './_select-physical-prior-helpers.mjs';

test('②g 老出货类目回锅：战绩里出过可做的类目直接进池子、排在没查过的前面，货按节点精准捞、不按类目词搜；--from-history=0 关掉；发现层已带回的不重复', async () => {
  // 发现层只撞回 wa1 和 hx2；hx1 往轮出过可做、这轮方向词没撞回来 → 从战绩表直接放进池子
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays'}], wb: [{nodeId: 'hx2', name: 'Delta Racks'}]};
  const historyFile = join(tmp, 'pp-history-seed.json');
  writeFileSync(
    historyFile,
    JSON.stringify({
      hx1: {name: 'Gamma Hooks', day: '2026-12-02', status: '候选', viable: 3, picked: 5, runs: 2},
      hx2: {name: 'Delta Racks', day: '2026-12-02', status: '候选', viable: 1, picked: 2, runs: 1},
      hx3: {name: 'Too Old', day: '2026-10-01', status: '候选', viable: 2, picked: 2, runs: 1},
      hx4: {name: 'Kicked Out', day: '2026-12-02', status: '排除：品牌高度垄断', viable: 1, picked: 1, runs: 1},
    }),
  );
  const calls = {market: [], details: [], board: [], keywords: []};
  const logs = [];
  const rep = await run(
    'pp-history-seed',
    {...baseSettings, categories: 3, zeroStreak: 0, historyFile, fromHistory: 5},
    indexAdapter(calls, {perWord, rowsPerCat: 12, nodeRows: 20, extraNodes: {hx1: 'Gamma Hooks'}}),
    logs,
  );
  assert.ok(
    logs.some((l) => l.includes('老出货类目回锅：1 个往轮出过可做的类目直接进池子（Gamma Hooks）')),
    logs.filter((l) => l.includes('回锅')).join(' | '),
  );
  const scanned = rep.markets.map((m) => m.nodeId);
  assert.deepEqual(scanned, ['hx1', 'hx2', 'wa1'], `回锅的和出过货的排前面，没查过的最后：${JSON.stringify(scanned)}`);
  assert.ok(!scanned.includes('hx3') && !scanned.includes('hx4'), '超过 30 天的、被排除的不回锅');
  assert.ok(
    logs.some((l) => l.includes('细分类目 Gamma Hooks：往轮出过货的类目回锅，货全靠按节点精准捞')),
    '回锅的类目明说是回锅',
  );
  assert.deepEqual(calls.board, ['wb', 'wa'], '只有发现层那两次按词拉榜；回锅的类目没有按类目词搜');
  const seededSales = (calls.sales ?? []).filter((s) => s.nodeId === 'hx1');
  assert.deepEqual(
    seededSales.map((s) => s.page),
    [1, 2],
    '回锅的类目按节点精准捞 2 页',
  );
  assert.equal(rep.markets[0].dropped.indexTotal, 0, '回锅的类目手里没有隐赚行');
  assert.equal(rep.markets[0].fromHistory, true, '报告里标出这是回锅类目');
  assert.ok(
    rep.picklist.some((p) => p.id.startsWith('hx1-') && p.verdict === '可做'),
    '回锅类目按节点捞到的品能出可做',
  );
  const seededPicks = rep.picklist.filter((p) => p.id.startsWith('hx1-'));
  assert.ok(
    seededPicks.length > 0 && seededPicks.every((p) => p.sources.includes('sales') && !p.sources.includes('index')),
    `回锅类目的品来源只记"按节点捞"，不冒充隐赚榜：${JSON.stringify(seededPicks.map((p) => p.sources))}`,
  );
  assert.deepEqual([rep.meta.historySeeded.max, rep.meta.historySeeded.taken], [5, 1]);
  assert.deepEqual(rep.meta.historySeeded.names, ['Gamma Hooks']);
  // 扫完把这一轮的预设 / 站点记进战绩：下一轮回锅才知道这条是哪套规则下出的货
  const stamped = JSON.parse(readFileSync(historyFile, 'utf8')).hx1;
  assert.deepEqual(
    [stamped.preset, stamped.platform, stamped.site, stamped.viable > 0],
    ['selection-low-barrier', 'amazon', 'US', true],
  );

  // 关掉：hx1 不进池子
  const calls2 = {market: [], details: [], board: [], keywords: []};
  const logs2 = [];
  const rep2 = await run(
    'pp-history-off',
    {...baseSettings, categories: 3, zeroStreak: 0, historyFile, fromHistory: 0},
    indexAdapter(calls2, {perWord, rowsPerCat: 12, extraNodes: {hx1: 'Gamma Hooks'}}),
    logs2,
  );
  assert.ok(!rep2.markets.some((m) => m.nodeId === 'hx1'), '--from-history=0 不回锅');
  assert.ok(!logs2.some((l) => l.includes('回锅')));
  // 不给这个参数（老报告 / 别的入口）：默认 0，行为和以前一样
  const calls3 = {market: [], details: [], board: [], keywords: []};
  const rep3 = await run(
    'pp-history-default',
    {...baseSettings, categories: 3, zeroStreak: 0, historyFile},
    indexAdapter(calls3, {perWord, rowsPerCat: 12, extraNodes: {hx1: 'Gamma Hooks'}}),
    [],
  );
  assert.ok(!rep3.markets.some((m) => m.nodeId === 'hx1'));
  // 别的站点不回锅（战绩表不分站点，别的站点的节点号混进来会白验）
  const calls4 = {market: [], details: [], board: [], keywords: []};
  const rep4 = await run(
    'pp-history-site',
    {...baseSettings, site: 'DE', categories: 3, zeroStreak: 0, historyFile, fromHistory: 5},
    indexAdapter(calls4, {perWord, rowsPerCat: 12, site: 'DE', currency: 'EUR', extraNodes: {hx1: 'Gamma Hooks'}}),
    [],
  );
  assert.ok(!rep4.markets.some((m) => m.nodeId === 'hx1'), '德站不回锅');
  assert.equal(rep4.meta.historySeeded.taken, 0);
});

test('②h 按节点精准捞来的行，子类目列表里没有本节点的照样算在本类目（服务端已按节点筛过）；词榜来的行不享受这一条', async () => {
  // 2026-12-04 真跑：粘钩类目按节点捞 40 条，19 条的子类目列表只列了"五金"（在粘钩节点里没排进名次），被当成跨类扔掉——标题全是粘钩 / 挂衣架
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays'}]};
  const calls = {market: [], details: [], board: [], keywords: []};
  const rep = await run(
    'pp-node-server',
    {...baseSettings, categories: 1, zeroStreak: 0},
    indexAdapter(calls, {perWord, rowsPerCat: 12, nodeRows: 20, nodeOffNode: 8}),
    [],
  );
  assert.equal(
    rep.markets[0].dropped.salesCrossCategory,
    0,
    `服务端按节点筛回来的行不算跨类：${JSON.stringify(rep.markets[0].dropped)}`,
  );
  assert.equal(rep.summary.rows, 32, '12 条隐赚行 + 20 条精准捞品行都在');
  assert.ok(
    rep.picklist.every((p) => !(p.pending ?? []).some((x) => String(x).includes('靠名字猜'))),
    '不按"名字猜的"降成待核',
  );
  const judged = rep.markets[0].rankRows.map((r) => r.id);
  for (const k of [100, 107])
    assert.ok(judged.includes(`wa1-${k}`), `子类目只列了别的节点的那 8 条照样进判品：${judged.join(',')}`);
  // 词榜（按类目名补拉）来的行：子类目对不上就是跨类，照旧扔
  const calls2 = {market: [], details: [], board: [], keywords: []};
  const rep2 = await run(
    'pp-board-offnode',
    {...baseSettings, categories: 1, zeroStreak: 0, indexNodePages: 0},
    indexAdapter(calls2, {perWord, rowsPerCat: 3, boardOffNode: 5}),
    [],
  );
  assert.equal(rep2.markets[0].dropped.indexCrossCategory, 5, '词榜里子类目对不上的 5 条照旧算跨类');
  assert.equal(rep2.summary.rows, 18, '3 条发现层 + 20 条补拉 − 5 条跨类');
});

test('②i 已知大牌的品在判品这里就降成待核：类目可做数、战绩、详情轮次都按"没出货"算（以前到报告阶段才降，战绩记着"出过可做"）', async () => {
  // 2026-12-04 真跑：一个旅行大牌的收纳袋让类目在流程里算"出货"，报告里才被降成待核，战绩表记着"出过可做"，下一轮回锅又白扫
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays'}]};
  const historyFile = join(tmp, 'pp-known-brand-history.json');
  writeFileSync(historyFile, JSON.stringify({}));
  const calls = {market: [], details: [], board: [], keywords: []};
  const rep = await run(
    'pp-known-brand',
    {...baseSettings, categories: 1, zeroStreak: 0, historyFile},
    indexAdapter(calls, {perWord, rowsPerCat: 12, rowOf: () => ({brand: 'Away'})}),
    [],
  );
  assert.equal(rep.summary.byVerdict.可做, 0, '大牌的品不许停在可做');
  assert.equal(rep.markets[0].counts.可做, 0, '类目的可做数也是 0，不和报告口径打架');
  // 查过详情的（重量采到了）都停在待核、带着大牌那条原因；没轮到详情的照旧是"重量没采到"
  assert.ok(
    rep.picklist.length > 0 &&
      rep.picklist.every(
        (p) => p.verdict === '待核' && (!p.weightKg || (p.pending ?? []).some((x) => x.includes('已知大牌'))),
      ),
    JSON.stringify(rep.picklist.map((p) => [p.verdict, p.pending])),
  );
  assert.ok(
    calls.details.length <= 8,
    `盲扫最多查 8 个详情就收手（2026-12-04 从 6 放开）：查了 ${calls.details.length}`,
  );
  assert.equal(
    JSON.parse(readFileSync(historyFile, 'utf8')).wa1.viable,
    0,
    '战绩记 0 可做，下一轮不把它当老出货类目回锅',
  );
  // 卖家自有品牌 / 已授权：大牌的品照常可做
  const calls2 = {market: [], details: [], board: [], keywords: []};
  const rep2 = await run(
    'pp-known-brand-own',
    {...baseSettings, categories: 1, zeroStreak: 0, ownBrand: true},
    indexAdapter(calls2, {perWord, rowsPerCat: 12, rowOf: () => ({brand: 'Away'})}),
    [],
  );
  assert.ok(rep2.summary.byVerdict.可做 >= 1, `自有品牌：大牌的品照常可做（实际 ${rep2.summary.byVerdict.可做}）`);
});

test('②j 详情只打在救得了的待核上：专车专用这类查了详情也还是待核的，盲扫时不花详情；每类目要出几个的模式排在后面查', async () => {
  // 2026-12-04 真跑：汽车中控收纳类目 9 次详情全打在"专车专用"的品上，一个可做没出
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays'}]};
  // 发现层的 6 条是专车专用件（待核原因详情救不了）；按节点捞的 2 条是普通品（只缺重量）
  const vehicle = () => ({title: 'Center Console Organizer for Tesla'});
  const calls = {market: [], details: [], board: [], keywords: []};
  const logs = [];
  const rep = await run(
    'pp-detail-fixable',
    {...baseSettings, categories: 1, zeroStreak: 0},
    indexAdapter(calls, {perWord, rowsPerCat: 6, nodeRows: 2, rowOf: (k) => (k < 7 ? vehicle() : {})}),
    logs,
  );
  assert.ok(
    calls.details.length > 0 && calls.details.every((id) => Number(String(id).split('-').pop()) >= 100),
    `盲扫时详情只给救得了的：${JSON.stringify(calls.details)}`,
  );
  assert.ok(
    logs.some((l) => l.includes('6 个待核的原因详情救不了')),
    logs.filter((l) => l.includes('救不了')).join(' | '),
  );
  assert.equal(rep.summary.byVerdict.可做, 2, '两条普通品照常出货');
  // 每类目要出几个的模式（不是盲扫）：救得了的先查，救不了的用剩下的名额查（它们的重量对备胎清单还是有用的）
  const calls2 = {market: [], details: [], board: [], keywords: []};
  await run(
    'pp-detail-fixable-single',
    {...baseSettings, markets: 2, zeroStreak: 0},
    indexAdapter(calls2, {perWord, rowsPerCat: 6, nodeRows: 2, rowOf: (k) => (k < 7 ? vehicle() : {})}),
    [],
  );
  const nums = calls2.details.map((id) => Number(String(id).split('-').pop()));
  assert.deepEqual(nums.slice(0, 2), [100, 101], `救得了的排前面：${JSON.stringify(calls2.details)}`);
  assert.ok(
    nums.slice(2).every((n) => n < 7),
    `剩下的名额才轮到专车专用的：${JSON.stringify(calls2.details)}`,
  );
});

test('②k 刚扫过又没出货的类目这一轮不扫（--flop-skip，默认 2 天）：日志和报告都说清是跳过了；关掉照扫；规则换过的重新看', async () => {
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays'}], wb: [{nodeId: 'wb1', name: 'Beta Trays'}]};
  const historyFile = join(tmp, 'pp-flop-skip-history.json');
  // 先按同一套设置空跑一轮，让流程自己把"这一套规则的指纹"记进战绩表（2026-12-04 起"0 可做"只在同一套规则下才算数）
  await run(
    'pp-flop-skip-seed',
    {...baseSettings, categories: 2, zeroStreak: 0, historyFile, flopSkipDays: 0},
    indexAdapter({market: [], details: [], board: [], keywords: []}, {perWord, rowsPerCat: 12}),
    [],
  );
  const seeded = JSON.parse(readFileSync(historyFile, 'utf8'));
  const sig = seeded.wa1?.scannedSig;
  assert.ok(sig, `上一轮扫完会在战绩里记下规则指纹：${JSON.stringify(seeded.wa1 ?? null).slice(0, 200)}`);
  writeFileSync(
    historyFile,
    JSON.stringify({
      wa1: {
        name: 'Alpha Trays',
        day: '2026-12-02',
        status: '候选',
        viable: 0,
        picked: 9,
        runs: 3,
        probed: 6,
        judged: 40,
        scannedSig: sig,
      },
    }),
  );
  const calls = {market: [], details: [], board: [], keywords: []};
  const logs = [];
  const rep = await run(
    'pp-flop-skip',
    {...baseSettings, categories: 2, zeroStreak: 0, historyFile},
    indexAdapter(calls, {perWord, rowsPerCat: 12}),
    logs,
  );
  assert.ok(!rep.markets.some((m) => m.nodeId === 'wa1'), '昨天刚扫过、0 可做的类目这一轮不扫');
  assert.deepEqual(
    [rep.meta.flopSkipped.days, rep.meta.flopSkipped.count, rep.meta.flopSkipped.names],
    [2, 1, ['Alpha Trays']],
  );
  assert.ok(
    logs.some((l) => l.includes('刚扫过又没出货、2 天内不重复扫的类目 1 个：Alpha Trays')),
    logs.filter((l) => l.includes('不重复扫')).join(' | '),
  );
  assert.ok(
    rep.markets.some((m) => m.nodeId === 'wb1'),
    '没查过的照常扫',
  );
  // 关掉：照扫
  const calls2 = {market: [], details: [], board: [], keywords: []};
  const historyFile2 = join(tmp, 'pp-flop-skip-history2.json');
  writeFileSync(
    historyFile2,
    JSON.stringify({
      wa1: {
        name: 'Alpha Trays',
        day: '2026-12-02',
        status: '候选',
        viable: 0,
        picked: 9,
        runs: 3,
        probed: 6,
        judged: 40,
        scannedSig: sig,
      },
    }),
  );
  const rep2 = await run(
    'pp-flop-skip-off',
    {...baseSettings, categories: 2, zeroStreak: 0, historyFile: historyFile2, flopSkipDays: 0},
    indexAdapter(calls2, {perWord, rowsPerCat: 12}),
    [],
  );
  assert.ok(
    rep2.markets.some((m) => m.nodeId === 'wa1'),
    '--flop-skip=0 照扫',
  );
  assert.equal(rep2.meta.flopSkipped.count, 0);
  // 老记录没带规则指纹（规则改之前记的）、或者带的是别的规则的指纹：那个"0 可做"是旧规则下的结论，这一轮重新看
  for (const [tag, record] of [
    ['legacy', {}],
    ['other-rule', {scannedSig: 'stale'}],
  ]) {
    const calls3 = {market: [], details: [], board: [], keywords: []};
    const file3 = join(tmp, `pp-flop-skip-${tag}.json`);
    writeFileSync(
      file3,
      JSON.stringify({
        wa1: {
          name: 'Alpha Trays',
          day: '2026-12-02',
          status: '候选',
          viable: 0,
          picked: 9,
          runs: 3,
          probed: 6,
          judged: 40,
          ...record,
        },
      }),
    );
    const rep3 = await run(
      `pp-flop-skip-${tag}`,
      {...baseSettings, categories: 2, zeroStreak: 0, historyFile: file3},
      indexAdapter(calls3, {perWord, rowsPerCat: 12}),
      [],
    );
    assert.ok(
      rep3.markets.some((m) => m.nodeId === 'wa1'),
      `${tag}：规则换过了，重新扫`,
    );
    assert.equal(rep3.meta.flopSkipped.count, 0, `${tag}：不算"刚扫过又没出货"`);
  }
});

test('②l 出过可做的类目整批排在最前面：回锅的不会被一堆没查过的类目挤到后面', async () => {
  const perWord = {
    wa: [
      {nodeId: 'a1', name: 'Alpha One'},
      {nodeId: 'a2', name: 'Alpha Two'},
    ],
    wb: [{nodeId: 'b1', name: 'Beta One'}],
    wc: [{nodeId: 'c1', name: 'Gamma One'}],
    wd: [{nodeId: 'd1', name: 'Delta One'}],
  };
  const historyFile = join(tmp, 'pp-proven-first-history.json');
  writeFileSync(
    historyFile,
    JSON.stringify({
      a1: {name: 'Alpha One', day: '2026-12-02', status: '候选', viable: 1, picked: 2},
      b1: {name: 'Beta One', day: '2026-12-02', status: '候选', viable: 1, picked: 2},
      hx1: {name: 'Gamma Hooks', day: '2026-12-02', status: '候选', viable: 1, picked: 3},
    }),
  );
  const calls = {market: [], details: [], board: [], keywords: []};
  const rep = await run(
    'pp-proven-first',
    {
      ...baseSettings,
      directions: ['wa', 'wb', 'wc', 'wd'],
      indexSeedCount: 4,
      categories: 4,
      zeroStreak: 0,
      historyFile,
      fromHistory: 5,
    },
    indexAdapter(calls, {perWord, rowsPerCat: 12, extraNodes: {hx1: 'Gamma Hooks'}}),
    [],
  );
  const order = rep.markets.map((m) => m.nodeId);
  assert.ok(order.length >= 3, `至少扫到三个：${JSON.stringify(order)}`);
  assert.deepEqual(
    [...order.slice(0, 3)].sort(),
    ['a1', 'b1', 'hx1'],
    `出过货的三个（两个发现的 + 一个回锅的）排在最前面：${JSON.stringify(order)}`,
  );
  assert.ok(
    order.slice(3).every((id) => ['c1', 'd1', 'a2'].includes(id)),
    `没查过的排在后面：${JSON.stringify(order)}`,
  );
});

test('②m 本地模型的禁区审查拦到"往轮出过可做"的类目时不丢：保留并记下疑虑；没出过货的照旧拦', async () => {
  // 2026-12-04 冷启动回放：本地模型这次把握力器、腕托（连出三轮货）判成了禁区——它每次审得不完全一样
  const perWord = {
    wa: [
      {nodeId: 'wa1', name: 'Alpha Trays'},
      {nodeId: 'wa2', name: 'Beta Trays'},
    ],
    wb: [{nodeId: 'wb1', name: 'Legacy Pans'}],
  };
  const historyFile = join(tmp, 'pp-screen-proven-history.json');
  writeFileSync(
    historyFile,
    JSON.stringify({
      wa1: {
        name: 'Alpha Trays',
        day: '2026-12-02',
        status: '候选',
        viable: 1,
        picked: 2,
        preset: 'selection-low-barrier',
        platform: 'amazon',
        site: 'US',
      },
      // 没带预设标记的老记录：别的规则下出的货，本地模型说它是禁区照旧拦
      wb1: {name: 'Legacy Pans', day: '2026-12-02', status: '候选', viable: 4, picked: 8},
    }),
  );
  // 假的本地模型：类目全判禁区；别的任务（打标 / 分词）回"没跑成"，流程按没开本地模型继续
  const runLocal = async (task, input) =>
    task === 'category-screen'
      ? {ok: true, value: {items: (input.categories ?? []).map((c) => ({id: c.id, block: true, reason: '像餐具'}))}}
      : {ok: false, reason: '离线测试不跑本地模型'};
  const calls = {market: [], details: [], board: [], keywords: []};
  const logs = [];
  const rep = await run(
    'pp-screen-proven',
    {...baseSettings, directions: ['wa', 'wb'], categories: 3, zeroStreak: 0, historyFile, useLocal: true, runLocal},
    indexAdapter(calls, {perWord, rowsPerCat: 12}),
    logs,
    {useLocal: true},
  );
  assert.ok(
    rep.markets.some((m) => m.nodeId === 'wa1'),
    '这套预设下出过可做的类目被保留',
  );
  assert.ok(!rep.markets.some((m) => m.nodeId === 'wa2'), '没出过货的照旧被拦');
  assert.ok(!rep.markets.some((m) => m.nodeId === 'wb1'), '老记录（没带预设标记）不替它背书，照旧被拦');
  assert.ok(
    logs.some((l) => l.includes('本地模型觉得像禁区、但往轮在这套预设下出过可做的 1 个保留（Alpha Trays）')),
    logs.filter((l) => l.includes('禁区审查')).join(' | '),
  );
  assert.ok(
    logs.some((l) => l.includes('本地模型拦掉 2 个词表漏网禁区（Beta Trays、Legacy Pans）')),
    logs.filter((l) => l.includes('禁区审查')).join(' | '),
  );
  // 别的预设下出的货不算：照旧拦
  const historyFile2 = join(tmp, 'pp-screen-proven-history2.json');
  writeFileSync(
    historyFile2,
    JSON.stringify({
      wa1: {
        name: 'Alpha Trays',
        day: '2026-12-02',
        status: '候选',
        viable: 1,
        picked: 2,
        preset: 'selection-home',
        platform: 'amazon',
        site: 'US',
      },
    }),
  );
  const rep2 = await run(
    'pp-screen-proven-other',
    {
      ...baseSettings,
      directions: ['wa', 'wb'],
      categories: 3,
      zeroStreak: 0,
      historyFile: historyFile2,
      useLocal: true,
      runLocal,
    },
    indexAdapter({market: [], details: [], board: [], keywords: []}, {perWord, rowsPerCat: 12}),
    [],
    {useLocal: true},
  );
  assert.ok(!rep2.markets.some((m) => m.nodeId === 'wa1'), '别的预设出的货不替它背书');
});
