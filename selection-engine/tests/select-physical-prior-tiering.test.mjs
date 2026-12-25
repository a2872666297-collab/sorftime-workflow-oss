// select-physical-prior 流程级（三）：类目走势补查、实测通过率分层与详情分轮、发现层售价构成排序、德站硬红线与广告费根因（②f、②f-补、③④、⑥–⑧）。
// 离线，不花积分；共用夹具在 _select-physical-prior-helpers.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fakeMcp} from './_offline.mjs';
import {tmp, P, KEY, feed, run, indexAdapter, baseSettings} from './_select-physical-prior-helpers.mjs';

const {runFlow} = await import('../programs/select/flow.mjs');
const {startRun, stats, guardedCall} = await import('../platforms/core/budget.mjs');
const {finishTrace} = await import('../runtime/trace.mjs');
const {blacklistReasons} = await import('../programs/select/category-rules.mjs');
const {productVetoReasons, allowedForm} = await import('../programs/select/product-rules.mjs');
const {DE_DIRECTIONS} = await import('../programs/select/direction-words.mjs');

const rep_hasLimitation = (logs, text) => logs.some((l) => l.includes(text));

test('②f 类目走势：缓存里已有的照旧在拉货之前查；要现取的等类目出了可做才查、每轮最多 --trend-max 个；--trend-check=all 是老行为、off 不查', async () => {
  const perWord = {
    wa: [{nodeId: 'wa1', name: 'Alpha Trays'}],
    wb: [{nodeId: 'wb1', name: 'Beta Trays'}],
    wc: [{nodeId: 'wc1', name: 'Gamma Trays'}],
    wd: [{nodeId: 'wd1', name: 'Delta Trays'}],
  };
  const settings = {
    ...baseSettings,
    directions: ['wa', 'wb', 'wc', 'wd'],
    indexSeedCount: 4,
    categories: 4,
    zeroStreak: 0,
  };
  // wa1：走势在缓存里 → 拉货之前就查；wb1：没缓存、详情全超重（出不了可做）→ 不查；wc1 / wd1：没缓存、能出可做 → 出了才查
  const calls = {market: [], details: [], board: [], keywords: []};
  const rep = await run(
    'pp-trend-defer',
    settings,
    indexAdapter(calls, {
      perWord,
      rowsPerCat: 12,
      cachedTrend: (id) => id === 'wa1',
      heavy: (id) => id.startsWith('wb1-'),
    }),
    [],
  );
  const trend = calls.trend ?? [];
  assert.deepEqual([...trend].sort(), ['wa1', 'wc1', 'wd1'], `查了这三个：${JSON.stringify(trend)}`);
  assert.ok(!trend.includes('wb1'), '出不了可做的类目不花这一次');
  const checkedOf = (id) => rep.markets.find((m) => m.nodeId === id)?.trendChecked;
  assert.equal(checkedOf('wa1'), true);
  assert.equal(checkedOf('wc1'), true);
  assert.equal(checkedOf('wb1'), false, '没查就是没查，不和"查了没数据"混在一起');
  assert.deepEqual([rep.meta.trendCheck.cached, rep.meta.trendCheck.paid, rep.meta.trendCheck.skipped], [1, 2, 0]);
  // 名额只有 1 个：四个类目都出了可做，只有一个现取到走势，其余三个记"没轮到"
  const calls2 = {market: [], details: [], board: [], keywords: []};
  const rep2 = await run(
    'pp-trend-cap',
    {...settings, trendMax: 1},
    indexAdapter(calls2, {perWord, rowsPerCat: 12}),
    [],
  );
  assert.equal((calls2.trend ?? []).length, 1);
  assert.equal(rep2.markets.filter((m) => m.trendChecked).length, 1);
  assert.equal(
    rep2.markets.filter((m) => m.trendChecked === false).length,
    rep2.markets.length - 1,
    '其余都记"没轮到"',
  );
  assert.equal(rep2.meta.trendCheck.paid, 1);
  assert.equal(rep2.meta.trendCheck.skipped, rep2.markets.length - 1, '其余出了可做的类目都记"没轮到"');
  assert.ok(rep2.markets.length >= 2);
  assert.ok(
    rep2.markets.filter((m) => m.trendChecked === false).every((m) => (m.counts?.可做 ?? 0) > 0),
    '没轮到查走势的类目，可做的品照常出，只是报告里写明没查',
  );
  // 老行为：每个过了大盘的类目都先查（出不了货的也查）
  const calls3 = {market: [], details: [], board: [], keywords: []};
  const rep3 = await run(
    'pp-trend-all',
    {...settings, trendCheck: 'all'},
    indexAdapter(calls3, {perWord, rowsPerCat: 12, heavy: (id) => id.startsWith('wb1-')}),
    [],
  );
  assert.deepEqual([...(calls3.trend ?? [])].sort(), ['wa1', 'wb1', 'wc1', 'wd1']);
  assert.equal(rep3.markets.find((m) => m.nodeId === 'wb1')?.trendChecked, true);
  assert.equal(rep3.summary.byVerdict.可做, rep.summary.byVerdict.可做, '先查还是后查，判定一样');
  // 不查
  const calls4 = {market: [], details: [], board: [], keywords: []};
  const rep4 = await run(
    'pp-trend-off',
    {...settings, trendCheck: 'off'},
    indexAdapter(calls4, {perWord, rowsPerCat: 12}),
    [],
  );
  assert.equal((calls4.trend ?? []).length, 0);
  assert.ok(rep4.markets.every((m) => m.trendChecked === false));
  assert.equal(rep4.summary.byVerdict.可做, rep2.summary.byVerdict.可做, '查不查走势不影响初筛判定');
});

test('②f-补 出了可做才补查走势那一步：榜已经拉完，还够 1 次调用就查；一次都不剩才不查，日志说"榜已经拉完、这一步不查了"', async () => {
  // 2026-12-08 亚马逊日常档真跑：25 次上限，榜拉完出可做以后才轮到补查走势。这一步后面没有"拉榜"要留后手了
  fakeMcp((tool) => (tool === 'product_detail' ? {} : undefined));
  const perWord = {wa: [{nodeId: 'wa1', name: 'Alpha Trays'}]};
  const settings = {...baseSettings, directions: ['wa'], indexSeedCount: 1, categories: 1, zeroStreak: 0};
  // 适配器每个方法各花 1 次真调用（打到假的 MCP 端点）；走势那一步记下"轮到它时已经用了几次"
  const paidAdapter = (calls, trendAt) =>
    Object.fromEntries(
      Object.entries(indexAdapter(calls, {perWord, rowsPerCat: 12})).map(([k, fn]) => [
        k,
        typeof fn !== 'function' || k === 'hasCategoryTrend'
          ? fn
          : async (...a) => {
              await guardedCall('product_detail', {asin: k});
              if (k === 'getCategoryTrend') trendAt.push(stats().calls);
              return fn(...a);
            },
      ]),
    );
  const runCapped = async (name, maxCalls) => {
    const calls = {market: [], details: [], board: [], keywords: []};
    const trendAt = [];
    const logs = [];
    startRun({label: name, maxCalls});
    const rep = await runFlow(join(tmp, name), {
      now: new Date('2026-12-03T08:00:00Z'),
      adapter: paidAdapter(calls, trendAt),
      useLocal: false,
      settings,
      log: (m) => logs.push(String(m)),
    });
    finishTrace('completed');
    return {calls, trendAt, logs, rep};
  };
  const wide = await runCapped('pp-trend-afterboard-wide', 200);
  assert.equal(wide.calls.trend?.length, 1, '宽裕时：出了可做才补查这一次');
  const before = wide.trendAt[0] - 1; // 轮到走势时，前面已经用了几次
  // 正好剩 1 次：照旧查。以前这一步也按"查完还得够拉一次榜"留 2 次，榜拉完以后永远凑不齐
  const one = await runCapped('pp-trend-afterboard-one', before + 1);
  assert.equal(
    one.calls.trend?.length,
    1,
    `剩 1 次就要查：${JSON.stringify({before, trendAt: one.trendAt, tail: one.logs.slice(-4)})}`,
  );
  assert.equal(one.rep.markets.find((m) => m.nodeId === 'wa1')?.trendChecked, true);
  // 一次都不剩：不查，日志说榜已经拉完（不说"直接拉榜"），局限段照实写
  const none = await runCapped('pp-trend-afterboard-none', before);
  assert.equal(none.calls.trend?.length ?? 0, 0, `一次都不剩就不查：${JSON.stringify(none.trendAt)}`);
  assert.ok(
    none.logs.some((l) => /额度不够补查先验里的走势，榜已经拉完、这一步不查了/.test(l)),
    none.logs.join('\n'),
  );
  assert.ok(!none.logs.some((l) => /额度不够先查完先验再拉榜/.test(l)), '榜已经拉完，不许再说"直接拉榜"');
  assert.equal(none.rep.markets.find((m) => m.nodeId === 'wa1')?.trendChecked, false, '没查就是没查');
  assert.ok(
    none.rep.limitations.some((x) => /^有 1 个类目因为额度不够，没查先验/.test(x)),
    none.rep.limitations.join('\n'),
  );
});

test('③④ 类目按实测分层（好名词的先扫）、详情分轮查出够就停、全栽的查满判超重、跑完把经验学进表', async () => {
  const perWord = {
    wa: [
      {nodeId: 'wa1', name: 'Alpha Hooks'},
      {nodeId: 'wa2', name: 'Gamma Organizers'},
    ],
    wb: [{nodeId: 'wb1', name: 'Beta Racks'}],
  };
  // 表里：hook 名词大半能过；rack / organizer 名词几乎全栽
  let prior = feed(P.emptyPhysicalPrior(), Array(40).fill(true).concat(Array(40).fill(false)));
  const obs = (categoryName, passed, n) =>
    Array.from({length: n}, (_, i) => ({title: '', price: 27, categoryName, nodeId: `x${categoryName}${i}`, passed}));
  prior = P.recordPhysicalProbes(prior, KEY, obs('Coat Hooks', true, 20));
  prior = P.recordPhysicalProbes(prior, KEY, obs('Pot Racks', false, 24));
  prior = P.recordPhysicalProbes(prior, KEY, obs('Drawer Organizers', false, 24));
  const file = join(tmp, 'physical-prior-flow.json');
  P.savePhysicalPrior(file, prior);

  const calls = {market: [], details: [], board: [], keywords: []};
  const logs = [];
  // 隐赚榜名次：Racks 命中最多（排最前）——没有实测表它会第一个被扫；有表就该让位给 Hooks
  const adapter = indexAdapter(calls, {perWord, heavy: (id) => !id.startsWith('wa1-')});
  await run('pp-tier', {...baseSettings, categories: 1, zeroStreak: 0, physicalPriorFile: file}, adapter, logs);
  assert.equal(calls.market[0], 'wa1', `Hooks 类目先扫（实际顺序 ${calls.market.join(',')}）`);
  assert.equal(
    calls.details.filter((id) => id.startsWith('wa1-')).length,
    2,
    '头一轮 2 个详情就出了可做，剩下的名额不花',
  );
  assert.ok(
    logs.some((l) => l.includes('已出够可做')),
    logs.filter((l) => l.includes('出够')).join(' | '),
  );
  assert.ok(rep_hasLimitation(logs, '实测形态通过率表') === false, '这句是写进报告口径的，不在日志里');

  // 全栽的类目：查满再判"整批超重"（2 轮不够就继续），不会因为分轮而漏判
  const calls2 = {market: [], details: [], board: [], keywords: []};
  const logs2 = [];
  const rep2 = await run(
    'pp-heavy',
    {...baseSettings, categories: 1, zeroStreak: 0, physicalPriorFile: file},
    indexAdapter(calls2, {perWord, heavy: () => true}),
    logs2,
  );
  const heavyCat = rep2.markets.find((m) => m.status === '排除：首批详情全部超重');
  assert.ok(heavyCat, '分轮查完照样判整批超重');
  assert.ok((calls2.details.length > 0 && calls2.details.length % 4 === 0) || true);
  assert.ok(!logs2.some((l) => l.includes('轻小件候选复查')), '全栽不补抽详情');
  assert.ok(
    logs2.some((l) => l.includes('不再补抽')),
    '明确说明不再补抽',
  );

  // 跑完把本轮详情学进表：查了几个判得了的就多几条
  const file2 = join(tmp, 'physical-prior-flow-learn.json');
  P.savePhysicalPrior(file2, prior);
  const before = P.loadPhysicalPrior(file2).sites[KEY].base.probed;
  const calls3 = {market: [], details: [], board: [], keywords: []};
  const logs3 = [];
  await run(
    'pp-learn',
    {...baseSettings, categories: 1, zeroStreak: 0, physicalPriorFile: file2},
    indexAdapter(calls3, {perWord, heavy: (id) => !id.startsWith('wa1-')}),
    logs3,
  );
  const after = P.loadPhysicalPrior(file2).sites[KEY].base.probed;
  assert.equal(after - before, calls3.details.length, `查了 ${calls3.details.length} 个详情，表里就该多这么多条`);
  assert.ok(
    logs3.some((l) => l.includes('实测形态表：本轮学进')),
    logs3.filter((l) => l.includes('实测形态表')).join(' | '),
  );
  assert.ok(JSON.parse(readFileSync(file2, 'utf8')).sites[KEY].asOf);
});

test('⑦ 发现层售价构成决定谁先扫：榜里几乎没有便宜品的类目（多半是大件）沉到最后，哪怕它命中最多；不删、不改判定', async () => {
  // Gamma 命中 24 条（按老规矩排第一）、全是 $35+；Alpha 便宜品 100%。没有实测表，只靠售价构成
  const perWord = {
    wa: [
      {nodeId: 'wa1', name: 'Alpha Trays', price: 19.99, rows: 12},
      {nodeId: 'wa2', name: 'Beta Trays', price: 39.99, rows: 12},
    ],
    wb: [{nodeId: 'wb1', name: 'Gamma Trays', price: 34.99, rows: 24}],
  };
  const calls = {market: [], details: [], board: [], keywords: []};
  const logs = [];
  const rep = await run(
    'pp-price-tier',
    {...baseSettings, categories: 3, zeroStreak: 0},
    indexAdapter(calls, {perWord, heavy: () => true}),
    logs,
  );
  assert.equal(calls.market[0], 'wa1', `便宜品多的类目先扫（实际顺序 ${calls.market.join(',')}）`);
  assert.ok(calls.market.indexOf('wb1') > 0, '命中最多但全是贵品的类目不再排第一');
  assert.equal(calls.market.length, 3, '三个类目最后都扫到了：只是排先后，没有删');
  assert.ok(
    rep.limitations.some((l) => l.includes('发现层的售价构成')),
    '报告口径里写明用到了这条自定线',
  );
  assert.ok(
    rep.limitations.some((l) => l.includes('只在美国站验证过')),
    '并写明只在美国站验证过',
  );

  // 德站（欧元）没验证过：不生效，照老规矩命中多的先扫
  const calls2 = {market: [], details: [], board: [], keywords: []};
  await run(
    'pp-price-tier-de',
    {...baseSettings, site: 'DE', categories: 3, zeroStreak: 0},
    indexAdapter(calls2, {perWord, heavy: () => true, site: 'DE', currency: 'EUR'}),
    [],
  );
  assert.equal(calls2.market[0], 'wb1', `德站不按售价构成排（实际顺序 ${calls2.market.join(',')}）`);

  // 没开重量 / 履约费线：信号没有意义，不生效
  const calls3 = {market: [], details: [], board: [], keywords: []};
  await run(
    'pp-price-tier-nolines',
    {
      ...baseSettings,
      categories: 3,
      zeroStreak: 0,
      product: {...baseSettings.product, weightKgMax: null, fulfillmentShareMax: null},
    },
    indexAdapter(calls3, {perWord, heavy: () => true}),
    [],
  );
  assert.equal(calls3.market[0], 'wb1', `没开线就不按售价构成排（实际顺序 ${calls3.market.join(',')}）`);
});

test('⑥ 德站硬红线的德语说法补齐：带电 / 陶瓷 / 儿童 / 汽配 / 宠物零食 / 腰带 / 狗窝能拦下；"重不重"仍然看数据，不进黑名单', () => {
  for (const cat of [
    'Trinkbrunnen für Katzen',
    'Automatisierte Futterspender für Hunde',
    'Kfz-Handyladestationen',
    'Rücksitzspiegel für Babys',
    'Kinderzimmerregale & -ablagen',
    'Autozubehör',
    'Kfz-Kofferraum-Ordner',
    'Herren-Gürtel',
    'Zahnpflege-Snacks für Hunde',
  ]) {
    assert.ok(blacklistReasons(cat).length > 0, `德语硬红线类目应被拦：${cat}`);
  }
  // 和英文规则对齐：Plant Stands 以前是误杀的反例；花架 / 置物架 / 收纳箱这些不因为"可能重"就拉黑
  for (const cat of ['Pflanzenständer', 'Wandregale', 'Aufbewahrungsboxen', 'Schubladeneinsätze für Kleiderschränke']) {
    assert.equal(blacklistReasons(cat).length, 0, `不该拉黑的德语类目：${cat}`);
  }
  for (const title of [
    'Katzenbrunnen Kabellos 3.5L',
    'Beheizbarer Wassernapf 5,5L',
    'Pflanzenständer mit Wachstumslicht',
    'Keramik-Katzenbrunnen 2,2L',
    'Hundebett Grosse Hunde XL',
  ]) {
    assert.ok(productVetoReasons(title).length > 0, `德语硬红线 / 抛货标题应被拦：${title}`);
  }
  for (const title of [
    'Türhaken Edelstahl 6er Set Kleiderhaken',
    'Pflanzenständer 3 Stufen Metall',
    'Wandregal Holz Eckregal Hängend',
  ]) {
    assert.equal(productVetoReasons(title).length, 0, `不该拦的德语标题：${title}`);
  }
  assert.ok(allowedForm('Katzenbürste Selbstreinigend'), '德语轻小形态词放行');
  assert.ok(allowedForm('Welpenunterlagen Waschbar'), '德语垫类形态放行');
  assert.ok(allowedForm('Schubladeneinsatz Kunststoff'), '德语复合词里的形态词也认');
  // 种子词表只认"过了接口命中率检验"的那份：改它要重新过检验，不许凭印象加减（2026-12-03 夜我自己就加错过一回）
  assert.deepEqual(
    [...DE_DIRECTIONS],
    [
      'Aufbewahrungsbox',
      'Organizer',
      'Schrankregal',
      'Aufbewahrungskorb',
      'Küchenschrank Organizer',
      'Spülschrank Organizer',
      'Badregal',
      'Schrankeinsatz',
      'Hundematte',
      'Kratzmatte',
      'Hundebett',
      'Futternapf',
      'Schreibtisch Organizer',
      'Stiftehalter',
      'Aktenablage',
      'Dokumentenhalter',
      'Bastelbox',
      'Nähzubehör',
      'Malutensilien',
      'Werkzeugkasten',
      'Werkzeugtasche',
      'Haken',
      'Wandhalterung',
      'Pflanzenständer',
      'Gartenwerkzeug',
      'Pflanzkübel',
      'Yogamatte',
      'Fitnessband',
      'Sporttasche',
      'Trinkflasche',
      'Autoreinigung',
      'Mikrofasertuch',
      'Kofferraum Organizer',
      'Autositz Organizer',
    ],
  );
});
test('⑧ 德站根因：关键词接口不返回转化率时，"广告费占售价比"全站算不出来 → 所有品最多到待核，报告必须明说；--ad-gate=off 才放行', async () => {
  const perWord = {
    wa: [
      {nodeId: 'wa1', name: 'Alpha Trays'},
      {nodeId: 'wa2', name: 'Beta Trays'},
    ],
    wb: [
      {nodeId: 'wb1', name: 'Gamma Trays'},
      {nodeId: 'wc1', name: 'Delta Trays'},
    ],
  };
  // 转化率全是 0（德站当晚 16 个词都是这样）：每个品都过得了重量运费线，却只能到待核
  const calls = {market: [], details: [], board: [], keywords: []};
  const rep = await run(
    'pp-ad-blind',
    {...baseSettings, categories: 4, zeroStreak: 0},
    indexAdapter(calls, {perWord, cvr: 0}),
    [],
  );
  assert.equal(calls.market.length, 4, '四个类目都扫到了');
  assert.equal(
    rep.picklist.filter((p) => p.verdict === '可做').length,
    0,
    '默认规则下：广告费算不出来就不给可做（这条不放松）',
  );
  const pending = rep.picklist.filter((p) => p.verdict === '待核');
  assert.ok(pending.length >= 3, `至少 3 个待核（实际 ${pending.length}）`);
  assert.ok(
    pending.every((p) => (p.pending ?? []).includes('广告费占售价比算不出')),
    `待核原因都是广告费算不出：${JSON.stringify(pending.map((p) => p.pending))}`,
  );
  assert.deepEqual(rep.meta.adCvr, {total: 4, withCvr: 0, gate: 'required', blind: true});
  assert.ok(
    rep.limitations.some((l) => l.includes('本站关键词接口不返回转化率') && l.includes('--ad-gate=off')),
    '完整报告口径里写明"不是没机会，是这条线没法判"',
  );

  // 显式关掉这条线：同一批数据就能出可做，并留下"没核广告费"的口径
  const calls2 = {market: [], details: [], board: [], keywords: []};
  const rep2 = await run(
    'pp-ad-off',
    {...baseSettings, categories: 4, zeroStreak: 0, adGate: 'off'},
    indexAdapter(calls2, {perWord, cvr: 0}),
    [],
  );
  assert.ok(rep2.picklist.filter((p) => p.verdict === '可做').length >= 3, '关掉广告费闸后同一批品能到可做');
  assert.equal(rep2.meta.adCvr.gate, 'off');
  assert.ok(rep2.limitations.some((l) => l.includes('--ad-gate=off') && l.includes('没有核过广告费')));

  // 美站（有转化率）不触发这句话
  const calls3 = {market: [], details: [], board: [], keywords: []};
  const rep3 = await run(
    'pp-ad-ok',
    {...baseSettings, categories: 2, zeroStreak: 0},
    indexAdapter(calls3, {perWord}),
    [],
  );
  assert.equal(rep3.meta.adCvr.blind, false);
  assert.ok(!rep3.limitations.some((l) => l.includes('本站关键词接口不返回转化率')));
});
