// select-physical-prior 流程级（一）：发现层捞到的品跟着类目走、补拉去重、换词不复用、大盘先验与按节点精准捞品（②–②e）。
// 离线，不花积分；共用夹具在 _select-physical-prior-helpers.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import {run, indexAdapter, baseSettings} from './_select-physical-prior-helpers.mjs';

const {stageIndexMarkets} = await import('../programs/select/flow.mjs');
const {startRun, BudgetExceeded} = await import('../platforms/core/budget.mjs');
const {finishTrace} = await import('../runtime/trace.mjs');

test('② 发现层捞到的品跟着类目走下去：直接拿来判，不再按类目词重搜；货不够时按节点精准捞品（词榜补拉只在关掉精准捞品时才用）', async () => {
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays'}], wb: [{nodeId: 'wb1', name: 'Beta Trays'}]};
  // 每个类目发现层有 12 条（达到默认 indexTopupRows=12，够挑）→ 一次词榜都不该多拉
  const calls = {market: [], details: [], board: [], keywords: []};
  const logs = [];
  const rep = await run(
    'pp-fastpath',
    {...baseSettings, categories: 2, zeroStreak: 0},
    indexAdapter(calls, {perWord, rowsPerCat: 12}),
    logs,
  );
  assert.ok(
    logs.some((l) => l.includes('直接用隐赚榜捞到的 12 条判')),
    logs.filter((l) => l.includes('隐赚榜')).join(' | '),
  );
  assert.deepEqual(calls.board, ['wb', 'wa'], '只有发现层的两次按词拉榜（种子打乱后先 wb）；类目里没有再按词重搜');
  assert.ok(
    rep.markets.every((m) => m.dropped?.indexCrossCategory === 0),
    '发现层的品天生就在本类目里，没有跨类的行',
  );
  assert.equal(rep.meta.scanStop, null);

  // 每个类目只捞到 3 条：默认按节点精准捞品（见 ②e），不再按类目词补词榜
  const calls2 = {market: [], details: [], board: [], keywords: []};
  await run(
    'pp-fastpath-topup',
    {...baseSettings, categories: 1, zeroStreak: 0},
    indexAdapter(calls2, {perWord, rowsPerCat: 3}),
    [],
  );
  assert.deepEqual(calls2.board, ['wb', 'wa'], '没有再按类目词补拉词榜');
  assert.equal(
    (calls2.sales ?? []).length,
    1,
    '给扫到的那个类目按节点捞了 1 页（假端点这一页没给行，就不再要第 2 页）',
  );
  // 关掉精准捞品（--node-pages=0，现在的默认）：货不够时接着翻隐赚榜——先翻喂它那个方向词的第 2 页（假端点第 2 页回的是同一批品，
  // 新货 0 条就不再翻这个词），再试类目的榜词第 1 页（回 20 条新货）
  const calls2b = {market: [], details: [], board: [], keywords: []};
  const logs2b = [];
  await run(
    'pp-fastpath-wordtopup',
    {...baseSettings, categories: 1, zeroStreak: 0, indexNodePages: 0},
    indexAdapter(calls2b, {perWord, rowsPerCat: 3}),
    logs2b,
  );
  const topups = calls2b.board.filter((t) => !['wa', 'wb'].includes(t));
  assert.equal(
    topups.length,
    1,
    `出货 1 个类目就收手，只给它试了 1 次类目的榜词（实际 ${JSON.stringify(calls2b.board)}）`,
  );
  assert.equal(
    calls2b.board.length,
    4,
    `发现层 2 次 + 喂它的词第 2 页 1 次 + 类目榜词第 1 页 1 次（实际 ${JSON.stringify(calls2b.board)}）`,
  );
  assert.ok(
    logs2b.some((l) => l.includes('翻隐赚榜「')),
    logs2b.filter((l) => l.includes('翻隐赚榜')).join(' | '),
  );
  assert.equal((calls2b.sales ?? []).length, 0, '关掉精准捞品后一次都不捞');
  // 两样都关：一条都不补
  const calls3 = {market: [], details: [], board: [], keywords: []};
  await run(
    'pp-fastpath-notopup',
    {...baseSettings, categories: 1, zeroStreak: 0, indexTopupRows: 0, indexNodePages: 0},
    indexAdapter(calls3, {perWord, rowsPerCat: 3}),
    [],
  );
  assert.deepEqual(calls3.board, ['wb', 'wa']);
  assert.equal((calls3.sales ?? []).length, 0);
});

test('②b 补拉的货里有和发现层重复的：合成一条、来源都记着，类目不许崩（2026-12-04 真跑里 4 个类目崩了 3 个）', async () => {
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays'}], wb: [{nodeId: 'wb1', name: 'Beta Trays'}]};
  // 只认隐赚榜那条路（--node-pages=0）：货不够时试类目的榜词，重复的行两张榜的名次都留着
  const calls = {market: [], details: [], board: [], keywords: []};
  const logs = [];
  const rep = await run(
    'pp-fastpath-dup',
    {...baseSettings, categories: 1, zeroStreak: 0, indexNodePages: 0},
    indexAdapter(calls, {perWord, rowsPerCat: 3, topupOverlap: 3}),
    logs,
  );
  assert.ok(
    !logs.some((l) => l.includes('出错')),
    logs.filter((l) => l.includes('出错')).join(' | ') || '没有出错日志',
  );
  assert.equal(rep.markets.length, 1, '扫了 1 个类目');
  assert.ok(
    rep.markets.every((m) => !String(m.stoppedBy ?? '').startsWith('出错')),
    JSON.stringify(rep.markets.map((m) => m.stoppedBy)),
  );
  assert.ok(
    logs.some((l) => /机会榜 20 条（跨类 0、月销缺 0）.*合并剩 20 条/.test(l)),
    `3 条发现层 + 榜词那页里 17 条新的 = 20，重复的 3 条并回原来的行：${logs.filter((l) => l.includes('机会榜')).join(' | ')}`,
  );
  assert.equal(rep.summary.rows, 20);
  assert.equal(rep.markets[0].dropped.indexCrossCategory, 0, '重复的品合成一条，不算跨类');
  const both = rep.picklist.filter((p) => Array.isArray(p.boards) && p.boards.length === 2);
  assert.equal(both.length, 3, '补拉页里前 3 条与发现层重复，两张榜都在');
  for (const p of both) {
    assert.match(p.boards[0].name, /^隐赚榜「/, '第一张榜是发现层那个方向词');
    assert.equal(p.bestRank, Math.min(...p.boards.map((b) => b.rank)));
  }
  // 只在补拉那页出现的行：只有词榜这一张
  assert.deepEqual(rep.picklist.find((p) => p.id.endsWith('-103'))?.boards, [{name: 'alpha trays', rank: 4}]);

  // 按节点精准捞品那条路（默认）：同一个品又是隐赚榜捞到、又是精准捞到 → 一条，来源两路都记
  const calls2 = {market: [], details: [], board: [], keywords: []};
  const logs2 = [];
  const rep2 = await run(
    'pp-node-dup',
    {...baseSettings, categories: 1, zeroStreak: 0},
    indexAdapter(calls2, {perWord, rowsPerCat: 3, nodeRows: 20, topupOverlap: 3}),
    logs2,
  );
  assert.ok(
    !logs2.some((l) => l.includes('出错')),
    logs2.filter((l) => l.includes('出错')).join(' | ') || '没有出错日志',
  );
  assert.ok(
    logs2.some((l) => /机会榜 3 条（跨类 0、月销缺 0），畅销榜 20 条（跨类 0、月销缺 0），合并剩 20 条/.test(l)),
    logs2.filter((l) => l.includes('机会榜')).join(' | '),
  );
  assert.equal(rep2.summary.rows, 20);
  const bothSources = rep2.picklist.filter(
    (p) => (p.sources ?? []).includes('sales') && (p.sources ?? []).includes('index'),
  );
  assert.equal(bothSources.length, 3, '重复的 3 条来源两路都在');
  for (const p of bothSources)
    assert.deepEqual(
      p.boards.map((b) => b.name),
      [p.boards[0].name],
      '榜还是隐赚榜那一张（精准捞品不算榜）',
    );
  assert.equal(rep2.markets[0].dropped.salesCrossCategory, 0);
});

test('②c 换一批词必须换没捞过的：上一批捞过的词不再捞（2026-12-04 真跑：换词那批 8 个里 3 个是上一批的）', async () => {
  const words = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6'];
  const fetched = [];
  const adapter = {
    async listBoard({term}) {
      fetched.push(term);
      return {products: []};
    },
  };
  startRun({label: 'pp-skipwords', maxCalls: 50});
  const today = new Date('2026-12-04T08:00:00Z');
  const first = await stageIndexMarkets({adapter, keywords: words, maxKeywords: 3, seed: 0, today});
  assert.deepEqual(first.keywordsUsed, ['w1', 'w2', 'w3']);
  // 不告诉它哪些捞过：换个种子还是会撞回旧词（老行为，正是真跑里浪费名额的那种）
  const naive = await stageIndexMarkets({adapter, keywords: words, maxKeywords: 3, seed: 1, today});
  assert.ok(
    naive.keywordsUsed.some((w) => first.keywordsUsed.includes(w)),
    '换个种子照样撞回上一批的词',
  );
  // 告诉它哪些捞过：换的一批全是新词
  const second = await stageIndexMarkets({
    adapter,
    keywords: words,
    maxKeywords: 3,
    seed: 1,
    skipWords: first.keywordsUsed,
    today,
  });
  assert.deepEqual([...second.keywordsUsed].sort(), ['w4', 'w5', 'w6']);
  assert.equal(new Set(fetched).size, 6, '两批各捞各的，没有重复');
  // 词池全捞过了：不再花调用，回空
  const before = fetched.length;
  const third = await stageIndexMarkets({adapter, keywords: words, maxKeywords: 3, seed: 2, skipWords: words, today});
  assert.equal(third.total, 0);
  assert.equal(fetched.length, before);
  finishTrace('completed');
});

test('②d 验类目先只看大盘：大盘已判死的不再多查那一次占比；判不死的才补查，补完再判一遍（2026-12-04 真跑：60 次里有 5 次这么白花）', async () => {
  const perWord = {
    wa: [{nodeId: 'wa1', name: 'Alpha Trays'}],
    wb: [{nodeId: 'wb1', name: 'Beta Trays'}],
    wc: [{nodeId: 'wc1', name: 'Gamma Trays'}],
  };
  const calls = {market: [], details: [], board: [], keywords: []};
  const base = indexAdapter(calls, {perWord, rowsPerCat: 12});
  // 大盘：Alpha 自营 64.6%（大盘自己就判死）；Beta / Gamma 大盘没事
  const owned = {wa1: 64.6, wb1: 1, wc1: 1};
  base.getMarket = async (rec) => {
    calls.market.push(String(rec.id));
    return {
      id: rec.id,
      name: rec.name,
      demand: {avgPrice: 27, monthlySalesVolume: 20000},
      // 中国卖家 / 类目平均评论 / 新品占比：大盘不返回，要另搜一次才知道
      competition: {
        chinaSellerShare: null,
        amazonOwnedShare: owned[rec.id],
        top3BrandShare: 20,
        avgReviewCount: null,
        newProduct3mShare: null,
      },
      platformPeakSeason: '均衡',
      quality: {returnRate: 3.5},
    };
  };
  const completed = [];
  base.completeMarket = async (rec, market) => {
    completed.push(String(rec.id));
    // Beta 补查出来是超级红海（平均评论 5000）→ 补完才判死；Gamma 没事
    return {
      ...market,
      competition: {
        ...market.competition,
        chinaSellerShare: 50,
        avgReviewCount: rec.id === 'wb1' ? 5000 : 150,
        newProduct3mShare: 15,
      },
    };
  };
  const logs = [];
  const rep = await run(
    'pp-defer-search',
    {...baseSettings, directions: ['wa', 'wb', 'wc'], indexSeedCount: 3, categories: 3, zeroStreak: 0},
    base,
    logs,
  );
  assert.deepEqual([...completed].sort(), ['wb1', 'wc1'], '大盘判死的 Alpha 没有多查那一次');
  assert.ok(
    logs.some((l) => l.includes('先验市场即跳过（平台自营占 64.6%')),
    logs.filter((l) => l.includes('先验市场')).join(' | '),
  );
  assert.ok(
    logs.some((l) => l.includes('先验市场即跳过（类目平均评论 5000 条')),
    '补查后才判死的 Beta 要在补查后被跳过',
  );
  assert.deepEqual(calls.keywords, ['wc1'], '只有两关都过的 Gamma 往下查了关键词');
  assert.ok(
    !logs.some((l) => l.includes('出错')),
    logs.filter((l) => l.includes('出错')).join(' | ') || '没有出错日志',
  );
  assert.equal(rep.summary.rows, 12, 'Gamma 的 12 条品照常判了');
  // 补查那一步撞调用上限：整轮照常收尾，不崩
  const calls2 = {market: [], details: [], board: [], keywords: []};
  const capped = indexAdapter(calls2, {perWord, rowsPerCat: 12});
  capped.getMarket = base.getMarket;
  capped.completeMarket = async () => {
    throw new BudgetExceeded('上限');
  };
  await run(
    'pp-defer-search-cap',
    {...baseSettings, directions: ['wa', 'wb', 'wc'], indexSeedCount: 3, categories: 3, zeroStreak: 0},
    capped,
    [],
  );
});

test('②e 显式开了按节点精准捞品（--node-pages=2，非隐赚货源、默认关）：评论上限 / 评分 / FBA / 价带 / 销量带在服务端筛，条条在本类目，和隐赚榜的行合并着判', async () => {
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays'}], wb: [{nodeId: 'wb1', name: 'Beta Trays'}]};
  const calls = {market: [], details: [], board: [], keywords: []};
  const logs = [];
  const rep = await run(
    'pp-node-topup',
    {...baseSettings, categories: 2, zeroStreak: 0},
    indexAdapter(calls, {perWord, rowsPerCat: 3, nodeRows: 20}),
    logs,
  );
  const sales = calls.sales ?? [];
  assert.equal(
    sales.length,
    4,
    `两个类目各要 2 页（显式 --node-pages=2）：${JSON.stringify(sales.map((s) => `${s.nodeId}#${s.page}`))}`,
  );
  for (const node of ['wa1', 'wb1'])
    assert.deepEqual(
      sales.filter((s) => s.nodeId === node).map((s) => s.page),
      [1, 2],
      `${node} 先第 1 页再第 2 页`,
    );
  for (const s of sales) {
    assert.equal(s.reviewMax, 150, '评论上限跟着预设的品级线走');
    assert.equal(s.starMin, 4, '评分下限跟着预设的品级线走');
    assert.equal(s.shippingType, 'FBA', '开了履约费线就只要 FBA');
    assert.deepEqual([s.priceMin, s.priceMax], [18, 55]);
  }
  assert.equal(rep.summary.rows, 46, '每个类目 3 条隐赚榜 + 20 条精准捞品');
  assert.ok(
    rep.meta.productSourceLabel.includes('类目精准捞品'),
    '报告首屏"品从哪来"如实写：' + rep.meta.productSourceLabel,
  );
  assert.ok(
    logs.some((l) => /按节点精准捞品 20 条（评论≤150、FBA，和隐赚榜的 3 条合并判）/.test(l)),
    logs.filter((l) => l.includes('精准捞品')).join(' | '),
  );
  assert.ok(
    rep.picklist.some((p) => (p.sources ?? []).includes('sales')),
    '精准捞到的品进了清单',
  );
  assert.ok(
    rep.picklist.some((p) => (p.sources ?? []).includes('index')),
    '隐赚榜捞到的品也在清单里',
  );
  assert.ok(
    rep.markets.every((m) => m.dropped.salesCrossCategory === 0),
    '精准捞品的行都在本类目',
  );
  // 只要 1 页：第 2 页不去要
  const calls2 = {market: [], details: [], board: [], keywords: []};
  await run(
    'pp-node-topup-1page',
    {...baseSettings, categories: 2, zeroStreak: 0, indexNodePages: 1},
    indexAdapter(calls2, {perWord, rowsPerCat: 3, nodeRows: 20}),
    [],
  );
  assert.ok(
    (calls2.sales ?? []).every((s) => s.page === 1) && (calls2.sales ?? []).length === 2,
    JSON.stringify(calls2.sales),
  );
});
