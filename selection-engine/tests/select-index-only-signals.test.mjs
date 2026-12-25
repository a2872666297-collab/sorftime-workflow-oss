// tests/select-index-only-signals.test.mjs — 隐赚路线的提示与闸门（从 select-index-only.test.mjs 拆出，离线，不花积分）
// 覆盖 ⑪–⑲：类目池空了改翻方向词、广告费/履约费只贴提醒、类目归属靠名字猜只提醒、发现层类目不够、
// --fresh-first、中国卖家常识闸。
import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  AD_HEAVY_HINT,
  FEE_HEAVY_HINT,
  base,
  boardAdapter,
  buildOnePage,
  calls0,
  run,
  tmp,
} from './_select-index-only-helpers.mjs';

test('⑪ 类目池空了：隐赚路线换词也走隐赚榜，不走按类目名搜的老路', async () => {
  const perWord = {
    wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 12}],
    wb: [{nodeId: 'wb1', name: 'Beta Trays', rows: 12}],
    wc: [{nodeId: 'wc1', name: 'Gamma Trays', rows: 12}],
  };
  const calls = calls0();
  const logs = [];
  // 第 1 批只捞 1 个词 → 1 个类目；要 2 个出货类目 → 池子空了 → 再翻没捞过的词
  const rep = await run(
    'io-refill',
    {...base, directions: ['wa', 'wb', 'wc'], indexSeedCount: 1, categories: 2, zeroStreak: 0, markets: 1},
    boardAdapter(calls, {perWord}),
    logs,
  );
  assert.equal(calls.findMarkets ?? 0, 0, '不走按类目名搜的老路');
  assert.ok(
    logs.some((l) => l.includes('换 1 个没捞过的方向词再翻隐赚榜')),
    logs.join(' | '),
  );
  assert.equal(
    new Set(calls.board.filter((x) => ['wa', 'wb', 'wc'].includes(x.term)).map((x) => x.term)).size,
    2,
    `换了 1 个没捞过的词：${JSON.stringify(calls.board)}`,
  );
  assert.equal(
    rep.markets.filter((m) => (m.counts?.['可做'] ?? 0) > 0).length,
    2,
    '换词捞到的新类目照常出货：' + JSON.stringify(rep.markets.map((m) => [m.nodeId, m.counts])),
  );
});

test('⑫ 主词广告费超线只贴提醒、不拦路：品照常查详情、照常判可做，清单行和一页结论里带提醒', async () => {
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 12}]};
  const calls = calls0();
  const logs = [];
  // cpc $0.5 ÷ cvr 2% = 主词每单广告费 $25：$27.99 的品占售价 89%，超了 50% 的线。
  // 2026-12-04 以前这种品被压成"待核"，而待核原因详情救不了，盲扫时连详情都不查，新类目整批出货为 0
  // maxPicksPerCategory 是 No.1 预设自带的"一类一个"：详情一轮查 2 个，两个都能过，留哪个由它定
  const rep = await run(
    'io-ad-heavy',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0, maxPicksPerCategory: 1},
    boardAdapter(calls, {perWord, cvr: 2}),
    logs,
  );
  assert.ok(calls.details.length > 0, '广告费超线的品照常查详情');
  assert.ok(
    logs.some((l) => l.includes('大词广告费偏高') && l.includes('只贴提醒不拦路')),
    logs.join(' | '),
  );
  assert.ok(!logs.some((l) => l.includes('不拉榜')), '类目级的广告闸也不拦路');
  const ok = rep.picklist.filter((p) => p.verdict === '可做');
  assert.equal(ok.length, 1, JSON.stringify(rep.picklist.map((p) => [p.id, p.verdict, p.pending])));
  assert.equal(ok[0].adHeavy, true);
  assert.deepEqual(ok[0].pending, [], '广告费不再压待核');
  assert.ok(
    (ok[0].signal ?? []).some((s) => s.includes(AD_HEAVY_HINT)),
    JSON.stringify(ok[0].signal),
  );
  assert.ok(
    logs.some((l) => l.includes(`可做里 1 个带提醒：${AD_HEAVY_HINT}`)),
    logs.join(' | '),
  );
  // 一页结论：说清可做里有几个带提醒，那一行也带
  const md = buildOnePage({report: rep, stats: {calls: 10, failed: 0}, day: '2026-12-04', creditsEstimate: 20});
  assert.match(md, /可做的品里有 \*\*1 个\*\*带提醒/);
  const row = md.split('\n').find((l) => l.startsWith(`| ${ok[0].id} `)) ?? '';
  // 表里贴短标签（全句在上面那段提醒里），免得"为什么"一栏被截断
  assert.ok(row.includes('⚠ 大词广告打不动'), row);
});

test('⑬ 同类目里不用贴提醒的先查先留：带提醒的可做排在同样齐的品后面', async () => {
  // cpc $0.5 ÷ cvr 4% = 每单广告费 $12.5：$22 的品占 57%（超线），$27.99 的品占 45%（不超线）
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 12}]};
  const heavyIds = Array.from({length: 6}, (_, i) => `wa1-${i + 1}`);
  const calls = calls0();
  const logs = [];
  const rep = await run(
    'io-ad-clean-first',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0, maxPicksPerCategory: 1},
    boardAdapter(calls, {perWord, cvr: 4, rowOf: (page, i) => (page === 1 && i < 6 ? {price: 22} : {})}),
    logs,
  );
  assert.ok(
    calls.details.length > 0 && calls.details.length <= 2,
    `盲扫出 1 个可做就换类目：${JSON.stringify(calls.details)}`,
  );
  assert.ok(
    calls.details.every((id) => !heavyIds.includes(id)),
    `详情先打在不用贴提醒的品上：${JSON.stringify(calls.details)}`,
  );
  const ok = rep.picklist.filter((p) => p.verdict === '可做');
  assert.equal(ok.length, 1);
  assert.equal(ok[0].adHeavy, false, '留下的是不用靠长尾/自然流的那个');
  assert.ok(!logs.some((l) => l.includes('带提醒：')), logs.join(' | '));
});

test('⑭ 主词广告费高到价格带里没有品付得起：默认也不再整类排除，照旧拉榜判品；显式 adShareSoft: false 才排除', async () => {
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 12}]};
  // cpc $0.5 ÷ cvr 1% = 每单广告费 $50，超过售价上限 $55 的 75%：2026-12-04 以前整个类目"不拉榜"
  const soft = calls0();
  const softLogs = [];
  const rep = await run(
    'io-ad-extreme',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0},
    boardAdapter(soft, {perWord, cvr: 1}),
    softLogs,
  );
  assert.ok(
    soft.board.some((x) => x.term === 'wa'),
    '照旧拉隐赚榜',
  );
  assert.ok(
    soft.details.length > 0 && rep.picklist.some((p) => p.verdict === '可做' && p.adHeavy),
    '品照常判可做、带提醒',
  );
  assert.ok(
    softLogs.some((l) => l.includes('每单广告费 $50') && l.includes('只贴提醒不拦路')),
    softLogs.join(' | '),
  );
  assert.ok(!softLogs.some((l) => l.includes('不拉榜')));
  assert.equal(rep.markets[0]?.adGate?.extreme, true, '报告里记下这个类目的主词广告费高到价格带里没有品付得起');
  const hard = calls0();
  const hardLogs = [];
  await run(
    'io-ad-extreme-hard',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0, adShareSoft: false},
    boardAdapter(hard, {perWord, cvr: 1}),
    hardLogs,
  );
  assert.ok(
    hardLogs.some((l) => l.includes('不拉榜')),
    hardLogs.join(' | '),
  );
  assert.equal(hard.details.length, 0, '硬卡：整类不拉榜，不花详情');
});

test('⑮ 履约费占售价超线只贴提醒、不判死：品照常判可做并带提醒；同类目里有不用贴条的，先留它', async () => {
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 12}]};
  const settings = {
    ...base,
    directions: ['wa'],
    indexSeedCount: 1,
    categories: 1,
    zeroStreak: 0,
    maxPicksPerCategory: 1,
  };
  // 这份夹具的履约费线是 25%（base.product.fulfillmentShareMax）
  // (a) 前 4 条的配送费 $7.5（$27.99 的品占 27%，超线），后面的 $4.8（占 17%，不超线）。
  //     前几条超线的先被查到：只提醒、先记着，名额没用完就接着查，查到不用贴条的才收手
  const mixed = calls0();
  const mixedLogs = [];
  const rep = await run(
    'io-fee-heavy-mixed',
    settings,
    boardAdapter(mixed, {perWord, fee: (id) => (/^wa1-[1-4]$/.test(id) ? 7.5 : 4.8)}),
    mixedLogs,
  );
  const ok = rep.picklist.filter((p) => p.verdict === '可做');
  assert.equal(ok.length, 1, JSON.stringify(rep.picklist.map((p) => [p.id, p.verdict, p.hard, p.pending])));
  assert.equal(ok[0].feeHeavy, false, '留下的是不用贴条的');
  assert.equal(
    mixed.details.length,
    6,
    `前 4 条带提醒不算数，第 5、6 条才是不用贴条的：${JSON.stringify(mixed.details)}`,
  );
  assert.ok(
    mixedLogs.some((l) => l.includes('查了 6 个详情已出够可做')),
    mixedLogs.join(' | '),
  );
  // (b) 整个类目都超线（配送费 $7.5，$27.99 的品占 27%）：以前一票判不做、类目 0 出货；现在照旧出货，行上带提醒
  const all = calls0();
  const allLogs = [];
  const rep2 = await run('io-fee-heavy-all', settings, boardAdapter(all, {perWord, fee: () => 7.5}), allLogs);
  const ok2 = rep2.picklist.filter((p) => p.verdict === '可做');
  assert.equal(ok2.length, 1, JSON.stringify(rep2.picklist.map((p) => [p.id, p.verdict, p.hard, p.pending])));
  assert.equal(ok2[0].feeHeavy, true);
  assert.ok(!(ok2[0].hard ?? []).some((h) => h.includes('履约费占售价')), '不再进硬线');
  assert.ok(
    (ok2[0].signal ?? []).some((s) => s.includes('履约费占售价 26.8%') && s.includes(FEE_HEAVY_HINT)),
    JSON.stringify(ok2[0].signal),
  );
  assert.ok(
    allLogs.some((l) => l.includes(`可做里 1 个带提醒：${FEE_HEAVY_HINT}`)),
    allLogs.join(' | '),
  );
  const md = buildOnePage({report: rep2, stats: {calls: 10, failed: 0}, day: '2026-12-04', creditsEstimate: 20});
  assert.match(md, /可做的品里有 \*\*1 个\*\*带提醒（\*\*配送费占售价偏高，算账时留意\*\*）/);
  assert.ok(
    md
      .split('\n')
      .find((l) => l.startsWith(`| ${ok2[0].id} `))
      ?.includes('⚠ 配送费占售价偏高'),
  );
});

test('⑯ 类目归属靠名字猜的品只提醒、照常查详情：不再压成待核，也不再被当成"详情救不了"', async () => {
  // 第 1 页的货价格出带（判不了）→ 翻第 2 页；第 2 页的品子类目落在别的节点、只靠名字对上本类目
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 4, page2: 12}]};
  const offNode = {
    taxonomy: {
      category: {name: 'Home & Kitchen', nodeId: 'kitchen'},
      subCategory: {name: 'Tray Organizers', nodeId: 'other', rank: 5000},
    },
    subCategories: [{name: 'Tray Organizers', nodeId: 'other', rankInSub: 5000}],
  };
  const calls = calls0();
  const logs = [];
  const rep = await run(
    'io-guessed',
    {...base, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0, maxPicksPerCategory: 1},
    boardAdapter(calls, {perWord, rowOf: (page) => (page === 1 ? {price: 12} : offNode)}),
    logs,
  );
  // 以前：靠名字猜的最多算待核，而待核原因详情救不了 → 盲扫连详情都不查
  assert.ok(!logs.some((l) => l.includes('详情救不了')), logs.join(' | '));
  assert.ok(calls.details.length > 0, '照常查详情');
  const ok = rep.picklist.filter((p) => p.verdict === '可做');
  assert.equal(ok.length, 1, JSON.stringify(rep.picklist.map((p) => [p.id, p.verdict, p.pending])));
  assert.ok(
    (ok[0].signal ?? []).some((s) => s.includes('类目归属靠名字猜的') && s.includes('只提醒')),
    JSON.stringify(ok[0].signal),
  );
});

test('⑰ 发现层捞到的类目不够数：隐赚路线也不拿"按类目名搜"的老路凑数，改成翻没捞过的方向词', async () => {
  // 首批只翻 1 个词 → 发现层最多 1 个类目，少于 markets（2）；要 2 个出货类目，差的那個得靠"再翻没捞过的词"补。
  // 以前：只要适配器有"安全行业直筛"的能力（真亚马逊适配器都有），这里就用按类目名搜的老路补足——
  // 那条路带回来的类目手里没有隐赚行，和"品只从隐赚榜来"冲突（2026-12-04 入口空跑时撞见）
  const perWord = {
    wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 12}],
    wb: [{nodeId: 'wb1', name: 'Beta Trays', rows: 12}],
    wc: [{nodeId: 'wc1', name: 'Gamma Trays', rows: 12}],
    wd: [{nodeId: 'wd1', name: 'Delta Trays', rows: 12}],
  };
  const calls = calls0();
  const logs = [];
  const adapter = {
    ...boardAdapter(calls, {perWord}),
    safeTopNodes: [{id: 'top', name: 'Home'}],
    async discoverTopNodeMarkets() {
      return {total: 0, skipped: [], loose: [], rescued: [], failed: [], stoppedBy: null, topNodesUsed: [], list: []};
    },
  };
  const rep = await run(
    'io-thin-discovery',
    {...base, directions: ['wa', 'wb', 'wc', 'wd'], indexSeedCount: 1, categories: 2, zeroStreak: 0, markets: 2},
    adapter,
    logs,
  );
  assert.ok(
    logs.some((l) => l.includes('隐赚反推类目：1 个种子词、1 个类目命中，留 1 个进入市场验证')),
    `场景要对：发现层只有 1 个类目。${logs.join(' | ')}`,
  );
  assert.equal(calls.findMarkets ?? 0, 0, `类目不够数也不走按类目名搜的老路：${logs.join(' | ')}`);
  assert.ok(!logs.some((l) => l.includes('用跨行业方向词池补足')), logs.join(' | '));
  assert.ok(
    logs.some((l) => l.includes('换 1 个没捞过的方向词再翻隐赚榜')),
    `差的那类要翻没捞过的词补：${logs.join(' | ')}`,
  );
  assert.equal(
    rep.markets.filter((m) => (m.counts?.['可做'] ?? 0) > 0).length,
    2,
    JSON.stringify(rep.markets.map((m) => [m.nodeId, m.counts])),
  );
});

test('⑱ --fresh-first 在流程里真管用：老类目在自己行业里是独苗，也不会被"按行业交错"捞回首批；补抽进来的没扫过的排前面；--no-fresh-first 关掉照旧', async () => {
  // wa / wb / wc 是没扫过的类目（同一个行业）；old 是出过可做的老类目（独占一个行业）
  const perWord = {
    wa: [{nodeId: 'n1', name: 'Alpha Trays', rows: 12}],
    wb: [{nodeId: 'n2', name: 'Beta Trays', rows: 12}],
    wc: [{nodeId: 'n3', name: 'Gamma Trays', rows: 12}],
    old: [{nodeId: 'o1', name: 'Omega Racks', rows: 12}],
    seen: [{nodeId: 's1', name: 'Seen Trays', rows: 12}],
  };
  const topOf = {
    wa: 'Home & Kitchen',
    wb: 'Home & Kitchen',
    wc: 'Home & Kitchen',
    old: 'Sports & Outdoors',
    seen: 'Home & Kitchen',
  };
  const historyFile = join(tmp, 'fresh-first-history.json');
  // o1 出过可做；s1 扫过没出货（20 天前，过了"刚扫过又没出货"的窗口）。流程跑完会把战绩写回这个文件，所以每个场景开跑前都重置
  const seedHistory = () =>
    writeFileSync(
      historyFile,
      JSON.stringify({
        o1: {viable: 1, picked: 3, runs: 2, day: '2026-11-30', status: '候选'},
        s1: {viable: 0, picked: 2, runs: 1, day: '2026-11-13', status: '候选'},
      }),
    );
  const mkAdapter = (calls) => {
    const raw = boardAdapter(calls, {perWord});
    return {
      ...raw,
      async listBoard(args) {
        const r = await raw.listBoard(args);
        for (const p of r.products) p.taxonomy = {...p.taxonomy, category: {name: topOf[args.term], nodeId: 'k'}};
        return r;
      },
    };
  };
  const firstLine = (logs) => logs.find((l) => l.includes('进入先验市场')) ?? '';
  // 开了：首批只有没扫过的；老类目不在这批里（以前：行业交错轮询第一圈就把它捞回前排）
  const calls = calls0();
  const logs = [];
  seedHistory();
  await run(
    'io-fresh-first',
    {
      ...base,
      directions: ['old', 'wa', 'wb', 'wc'],
      indexSeedCount: 4,
      categories: 1,
      zeroStreak: 0,
      markets: 2,
      historyFile,
      freshFirst: true,
    },
    mkAdapter(calls),
    logs,
  );
  assert.match(firstLine(logs), /取前 2 个进入先验市场：Alpha Trays、Beta Trays/, logs.join(' | '));
  // --no-fresh-first：关回老顺序时，老类目（出过可做）排最前（2026-12-10 起默认开，要显式关）
  const calls2 = calls0();
  const logs2 = [];
  seedHistory();
  await run(
    'io-fresh-first-off',
    {
      ...base,
      directions: ['old', 'wa', 'wb', 'wc'],
      indexSeedCount: 4,
      categories: 1,
      zeroStreak: 0,
      markets: 2,
      historyFile,
      freshFirst: false,
    },
    mkAdapter(calls2),
    logs2,
  );
  assert.ok(
    firstLine(logs2).indexOf('Omega Racks') < firstLine(logs2).indexOf('Alpha Trays'),
    `不开时老类目在前：${firstLine(logs2)}`,
  );
  // 补抽：首批翻 2 个词都是没扫过的类目，池子空了再翻下面 2 个词（1 个扫过、1 个没扫过）——没扫过的排在前面
  // （补抽一次翻的词数 = --seeds，所以首批也得是 2 个；借验证词库的 keepOrder 固定翻词顺序，场景才稳定）
  const calls3 = calls0();
  const logs3 = [];
  seedHistory();
  await run(
    'io-fresh-first-refill',
    {
      ...base,
      directions: ['wa', 'wb', 'seen', 'wc'],
      directionSample: {source: 'validated-bank', site: 'US', borrowedFrom: null, size: 4, asOf: null, count: 4},
      indexSeedCount: 2,
      categories: 4,
      zeroStreak: 0,
      markets: 2,
      historyFile,
      freshFirst: true,
    },
    mkAdapter(calls3),
    logs3,
  );
  const refill = logs3.find((l) => l.includes('继续跨类目补扫，补下一批')) ?? '';
  assert.ok(refill.includes('Seen Trays'), `场景要对：补抽那批里要有扫过的类目。${logs3.join(' | ')}`);
  const others = refill
    .split('补下一批')[1]
    .split('：')[1]
    .split('、')
    .filter((x) => !x.includes('Seen Trays'));
  assert.ok(
    others.length > 0 && refill.indexOf(others[0]) < refill.indexOf('Seen Trays'),
    `没扫过的要排在扫过的前面：${refill}`,
  );
});

test('⑲ 中国卖家常识闸（2026-12-06）：查详情前让本地模型按标题判"中国卖家做不做"，判 veto / check 的降待核、不花详情；--no-seller-sense 关掉', async () => {
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays', rows: 12}]};
  // 只有 5 号是轻的；本地模型把 5 号排第一
  const heavy = (id) => id !== 'wa1-5';
  const mkLocal = (verdictOf) => async (name, input) => {
    if (name === 'candidate-rank') {
      // 被闸拦下（待核且详情救不了）的不在排序池里，排不到 5 号时就按原顺序退回
      const first = input.rows.find((r) => r.title.includes('Style 5'));
      const order = first
        ? [first.id, ...input.rows.map((r) => r.id).filter((x) => x !== first.id)]
        : input.rows.map((r) => r.id);
      const notes = first ? {[first.id]: {weight: 'light', risks: ['none'], reason: '小件'}} : {};
      return {ok: true, value: {order, notes}, ms: 1};
    }
    if (name === 'category-screen')
      return {ok: true, value: {items: input.categories.map((c) => ({id: c.id, block: false, reason: '日用品'}))}};
    if (name === 'seller-sense') {
      return {
        ok: true,
        ms: 1,
        value: {
          items: input.items.map((it) => verdictOf(it) ?? {id: it.id, reason: '普货', code: 'none', verdict: 'pass'}),
        },
      };
    }
    return {ok: false, errors: ['这个用例不答这个任务']};
  };
  // 关键词层认不出来的东西（这里用"Style 5"代替枪套这类品）：闸判"涉枪周边 / check" → 待核，详情一次都不花在它身上
  const calls = calls0();
  const logs = [];
  const rep = await run(
    'io-sense-check',
    {
      ...base,
      directions: ['wa'],
      indexSeedCount: 1,
      categories: 1,
      zeroStreak: 0,
      detailRound: 1,
      runLocal: mkLocal((it) =>
        it.title.includes('Style 5')
          ? {id: it.id, reason: '枪套，出口口径有风险', code: 'gun-gear', verdict: 'check'}
          : null,
      ),
    },
    boardAdapter(calls, {perWord, heavy}),
    logs,
    {useLocal: true},
  );
  assert.ok(!calls.details.includes('wa1-5'), `被闸拦下的不查详情：${JSON.stringify(calls.details)}`);
  assert.ok(
    logs.some((l) => l.includes('中国卖家常识闸')),
    logs.join(' | '),
  );
  assert.deepEqual([rep.meta.sellerSense.used, rep.meta.sellerSense.judged, rep.meta.sellerSense.check], [true, 12, 1]);
  assert.ok(
    rep.picklist.every((p) => p.verdict !== '可做'),
    '唯一能过重量线的被闸拦下，这个类目出不了货',
  );
  assert.ok(calls.details.length > 0, `其余候选照常查详情：${JSON.stringify(calls.details)}`);
  // 硬码的 veto（枪械弹药）直接不做
  const callsV = calls0();
  const repV = await run(
    'io-sense-veto',
    {
      ...base,
      directions: ['wa'],
      indexSeedCount: 1,
      categories: 1,
      zeroStreak: 0,
      detailRound: 1,
      runLocal: mkLocal((it) =>
        it.title.includes('Style 5') ? {id: it.id, reason: '弹匣本体', code: 'weapon', verdict: 'veto'} : null,
      ),
    },
    boardAdapter(callsV, {perWord, heavy}),
    [],
    {useLocal: true},
  );
  assert.ok(!callsV.details.includes('wa1-5'));
  assert.equal(repV.meta.sellerSense.veto, 1);
  // 对照：关掉闸（--no-seller-sense），5 号照常查详情、照常出货
  const calls2 = calls0();
  const rep2 = await run(
    'io-sense-off',
    {
      ...base,
      directions: ['wa'],
      indexSeedCount: 1,
      categories: 1,
      zeroStreak: 0,
      detailRound: 1,
      sellerSense: false,
      runLocal: mkLocal(() => ({reason: '枪套', code: 'gun-gear', verdict: 'check'})),
    },
    boardAdapter(calls2, {perWord, heavy}),
    [],
    {useLocal: true},
  );
  assert.deepEqual(calls2.details, ['wa1-5'], `闸关掉：排第一的照查，出了可做就停：${JSON.stringify(calls2.details)}`);
  assert.equal(rep2.meta.sellerSense.used, false);
  assert.equal(rep2.picklist.filter((p) => p.verdict === '可做').length, 1);
});
