// select-flow-portfolio.test.mjs — 组合视图、试水线与选品回归（从 select-flow.test.mjs 拆出）
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {NOW, fakeAdapter, settings, outDir, standard, ledgerFile, activeEntry} from './_select-flow-helpers.mjs';

const {BudgetExceeded} = await import('../platforms/core/budget.mjs');
const {runFlow, summarizeOps} = await import('../programs/select/flow.mjs');
const {appendLedger} = await import('../programs/select/selected-ledger.mjs');

test('组合视图：没有台账文件直接报错，不静默空跑、不调任何接口', async () => {
  const adapter = fakeAdapter({markets: standard()});
  await assert.rejects(
    runFlow(outDir(), {now: NOW, useLocal: false, settings: settings({portfolio: true, ledgerFile: null}), adapter}),
    /台账文件/,
  );
  assert.deepEqual(adapter.calls, []);
});

test('组合视图：台账里一个品都没有也报错（先跑选品）', async () => {
  const file = ledgerFile('portfolio-empty');
  writeFileSync(file, '');
  const adapter = fakeAdapter({markets: standard()});
  await assert.rejects(
    runFlow(outDir(), {now: NOW, useLocal: false, settings: settings({portfolio: true, ledgerFile: file}), adapter}),
    /没有任何品/,
  );
});

test('组合视图：只读台账、不选品，走势现取，动作/退出线/资金进 report.portfolio', async () => {
  const file = ledgerFile('portfolio-ok');
  appendLedger(file, [
    activeEntry('B1', {
      title: '淋浴架',
      price: 25,
      unitCost: 6,
      qty: 150,
      capital: {cashRequiredUsd: 900, paybackMonths: 3.2, cashCycleDays: 60},
    }),
    activeEntry('B2', {
      title: '已砍的品',
      market: 'Desk Organizers',
      stage: 'exit',
      layer: 'test',
      source: 'portfolio',
    }),
  ]);
  const adapter = fakeAdapter({markets: standard()});
  const dir = outDir();
  const r = await runFlow(dir, {
    now: NOW,
    useLocal: false,
    settings: settings({portfolio: true, ledgerFile: file}),
    adapter,
  });

  assert.equal(r.meta.note, '本轮只读台账，不选品');
  assert.equal(r.meta.portfolio, true);
  assert.deepEqual(
    adapter.calls.map((c) => c[0]),
    ['getTrend'],
    '组合视图只取走势：不选市场、不拉榜',
  );
  assert.deepEqual(r.markets, []);
  assert.deepEqual(r.picklist, []);

  assert.equal(r.portfolio.length, 1, '已清退的品不进组合');
  const row = r.portfolio[0];
  assert.equal(row.id, 'B1');
  assert.equal(row.title, '淋浴架');
  assert.equal(row.layer, 'secondary', '台账里判过的层照旧带出来');
  assert.equal(row.cashRequiredUsd, 900, '资金占用取台账摘要');
  assert.equal(row.action.kind, 'watch', '退出线缺数据 → 观察，不砍');
  assert.match(row.action.reason, /缺数据/);
  assert.ok(Array.isArray(row.exitRules) && row.exitRules.length, '退出线来自规则表');
  assert.match(row.validUntil, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(row.note, null);

  assert.equal(r.summary.ops.watchCount, 1);
  assert.equal(r.summary.ops.cutCount, 0, '缺数据不砍');
  assert.equal(r.summary.ops.validUntil, row.validUntil);
  assert.ok(r.summary.stageCounts === undefined, '阶段统计放 meta，不混进 summary.ops 契约');
  assert.equal(r.meta.stageCounts.trial, 1);
  assert.equal(r.meta.stageCounts.exit, 1);
  assert.ok(existsSync(join(dir, 'select.json')) && existsSync(join(dir, 'select.md')), '仍走原有落盘路径');
});

test('组合视图：portfolioLimit 截断在组合里的品数，也限住了走势调用', async () => {
  const file = ledgerFile('portfolio-limit');
  appendLedger(file, [activeEntry('B1'), activeEntry('B2'), activeEntry('B3')]);
  const adapter = fakeAdapter({markets: standard()});
  const r = await runFlow(outDir(), {
    now: NOW,
    useLocal: false,
    settings: settings({portfolio: true, ledgerFile: file, portfolioLimit: 2}),
    adapter,
  });
  assert.deepEqual(
    r.portfolio.map((x) => x.id),
    ['B1', 'B2'],
  );
  assert.equal(adapter.calls.filter((c) => c[0] === 'getTrend').length, 2);
});

test('首单资金占用：到岸成本是整包价，首批数量按整包数传，不许放大 itemsPerPackage 倍', async () => {
  const {capitalOf} = await import('../programs/select/flow.mjs');
  let got = null;
  const cycle = (input) => {
    got = input;
    return {ok: true, components: {}};
  };
  const base = {econ: {landedCost: 7.6944, grossProfit: 3, adCostPerOrder: 1}, price: 25.99, salesMonthly: 500};

  // 真实样例：6 件一包、整包到岸 $7.6944、--qty 150 → 25 包，不是 150
  capitalOf(
    {...base, itemsPerPackage: 6, packagesWanted: 25},
    {settings: {qty: 150, platform: 'amazon'}, cycle, currency: 'USD'},
  );
  assert.equal(got.unitCost, 7.6944, '到岸成本按整包价传');
  assert.equal(got.firstOrderQty.value, 25, '首批数量必须是整包数，与成本同单位');
  assert.match(got.firstOrderQty.basis, /整包/);

  // 没有 packagesWanted 时按 floor(qty ÷ 每包件数) 兜底
  capitalOf(
    {...base, itemsPerPackage: 6, packagesWanted: null},
    {settings: {qty: 150, platform: 'amazon'}, cycle, currency: 'USD'},
  );
  assert.equal(got.firstOrderQty.value, 25);

  // 单件装：整包数 = qty（行为不变）
  capitalOf(
    {...base, itemsPerPackage: 1, packagesWanted: 150},
    {settings: {qty: 150, platform: 'amazon'}, cycle, currency: 'USD'},
  );
  assert.equal(got.firstOrderQty.value, 150);

  // 没有成本就没法确定整包：不给，不拿散件数冒充
  capitalOf({}, {settings: {qty: 150, platform: 'amazon'}, cycle, currency: 'USD'});
  assert.equal(got.firstOrderQty, null);
});

test('资金占用口径闸门：非美元站不给净利，mercado / ali1688 不给月销', async () => {
  const {capitalOf} = await import('../programs/select/flow.mjs');
  let got = null;
  const cycle = (input) => {
    got = input;
    return {};
  };
  const c = {
    econ: {landedCost: 5, grossProfit: 10, adCostPerOrder: 4},
    price: 25,
    salesMonthly: 500,
    itemsPerPackage: 1,
    packagesWanted: 30,
  };

  capitalOf(c, {settings: {qty: 30, platform: 'shopee'}, cycle, currency: 'SGD'});
  assert.equal(got.netProfitPerUnit, null, 'capital-cycle 全按 USD 出数，非美元站不给净利');
  capitalOf(c, {settings: {qty: 30, platform: 'amazon'}, cycle, currency: 'USD'});
  assert.equal(got.netProfitPerUnit, 6, '毛利 $10 − 每单广告 $4 = 净利 $6');

  capitalOf(c, {settings: {qty: 30, platform: 'mercado'}, cycle, currency: 'USD'});
  assert.equal(got.monthlyUnits, null, 'mercado 的销量是累计值，不是月销');
  capitalOf(c, {settings: {qty: 30, platform: 'ali1688'}, cycle, currency: 'USD'});
  assert.equal(got.monthlyUnits, null, '1688 没有月销概念');
  capitalOf(c, {settings: {qty: 30, platform: 'amazon'}, cycle, currency: 'USD'});
  assert.equal(got.monthlyUnits, 500);
});

test('组合视图：单个品走势失败记 note 不中断；BudgetExceeded 立即停止调用但品照样进清单', async () => {
  const file = ledgerFile('portfolio-trend');
  appendLedger(file, [activeEntry('B1'), activeEntry('B2')]);

  // 单次失败：B1 报错，B2 照常取
  const flaky = fakeAdapter({markets: standard()});
  flaky.getTrend = async (id) => {
    flaky.calls.push(['getTrend', id]);
    if (id === 'B1') throw new Error('网络抖动');
    return ['03', '04', '05', '06', '07', '08', '09', '10'].map((m, i) => ({period: `2026-${m}`, sales: 100 + i * 50}));
  };
  const r1 = await runFlow(outDir(), {
    now: NOW,
    useLocal: false,
    settings: settings({portfolio: true, ledgerFile: file}),
    adapter: flaky,
  });
  assert.equal(r1.portfolio.length, 2, '单次失败不中断，两个品都在');
  assert.match(r1.portfolio[0].note, /走势取数失败/);
  assert.equal(r1.portfolio[1].note, null);
  assert.ok(r1.portfolio[1].action, '第二个品照常算出动作');

  // 额度用完：第一次就 BudgetExceeded，后面的品不再取走势（不许继续烧额度），但照样进清单
  const boom = fakeAdapter({markets: standard()});
  boom.getTrend = async (id) => {
    boom.calls.push(['getTrend', id]);
    throw new BudgetExceeded('上限');
  };
  const r2 = await runFlow(outDir(), {
    now: NOW,
    useLocal: false,
    settings: settings({portfolio: true, ledgerFile: file}),
    adapter: boom,
  });
  assert.equal(r2.portfolio.length, 2, '额度停调用，但不许静默丢品');
  assert.equal(boom.calls.filter((c) => c[0] === 'getTrend').length, 1, '到上限后不再取走势');
  assert.match(r2.portfolio[0].note, /调用上限/);
  assert.match(r2.portfolio[1].note, /调用上限/);
  assert.ok(r2.limitations.some((x) => x.includes('调用上限')));
});

test('深挖名额跨类目轮次分配：15 个名额不会被前两个类目吃掉', async () => {
  const {deepQueue} = await import('../programs/select/flow.mjs');
  const markets = ['A', 'B', 'C', 'D'].map((name) => ({name, picks: [1, 2, 3, 4].map((i) => ({id: `${name}${i}`}))}));
  const q = deepQueue(markets, 8);
  assert.equal(q.length, 8);
  assert.deepEqual(
    q.slice(0, 4).map((x) => x.market.name),
    ['A', 'B', 'C', 'D'],
    '第一轮每类各一个',
  );
  const per = q.reduce((acc, x) => {
    acc[x.market.name] = (acc[x.market.name] ?? 0) + 1;
    return acc;
  }, {});
  assert.deepEqual(per, {A: 2, B: 2, C: 2, D: 2}, '名额平均分，不按类目填满');
  assert.equal(deepQueue(markets, 99).length, 16, '取完了就停，不重复凑数');
  assert.deepEqual(deepQueue([], 5), []);
});

test('试水线：成本算不出/毛利为负/广告打不正/大幅暴跌/类目退潮不进；常青稳销与新品基数小放行并给提示', async () => {
  const {trialReadiness} = await import('../programs/select/flow.mjs');
  const up = {growthPct: 18, priorAvg: 400};
  const ok = {trend: up, econ: {status: 'ok', landedCost: 10, marginPct: 40, gapPt: 12.3}};
  assert.equal(trialReadiness(ok).ready, true);
  assert.equal(trialReadiness(ok).caution, null);
  assert.match(trialReadiness({econ: null}).reason, /成本/);
  assert.match(trialReadiness({trend: up, econ: null}).reason, /成本/);
  assert.match(
    trialReadiness({trend: up, econ: {status: 'ok', landedCost: null, marginPct: 40, gapPt: 1}}).reason,
    /成本/,
  );
  assert.match(
    trialReadiness({trend: up, econ: {status: 'ok', landedCost: 10, marginPct: null, gapPt: 1}}).reason,
    /毛利/,
  );
  assert.match(
    trialReadiness({trend: up, econ: {status: 'ok', landedCost: 10, marginPct: -3, gapPt: 1}}).reason,
    /毛利为负/,
  );
  assert.match(
    trialReadiness({trend: up, econ: {status: 'ok', landedCost: 10, marginPct: 40, gapPt: null}}).reason,
    /判不了/,
  );
  assert.match(
    trialReadiness({trend: up, econ: {status: 'ok', landedCost: 10, marginPct: 40, gapPt: -6.6}}).reason,
    /打不正/,
  );

  const goodEcon = {status: 'ok', landedCost: 10, marginPct: 45, gapPt: 20};
  // 明确塌方式暴跌（≤-30% 且基数 ≥30）或类目腰斩退潮：照常拦死
  assert.match(trialReadiness({trend: {growthPct: -35, priorAvg: 200}, econ: goodEcon}).reason, /大幅下滑/);
  assert.match(trialReadiness({trend: up, marketTrend: {severe: true, pct: -45}, econ: goodEcon}).reason, /类目在退潮/);

  // 全年常青稳销品（微跌 -8% 或持平）、新品基数小、走势缺失：放行但给风险提示，不再逼系统只选圣诞季节品
  const steady = trialReadiness({trend: {growthPct: -8, priorAvg: 300}, econ: goodEcon});
  assert.equal(steady.ready, true);
  assert.match(steady.caution, /平稳\/微调/);
  const smallBase = trialReadiness({trend: {growthPct: 3203, priorAvg: 3}, econ: goodEcon});
  assert.equal(smallBase.ready, true);
  assert.match(smallBase.caution, /基数较小/);
  const noTrend = trialReadiness({
    trend: {points: 0, growthPct: null, note: '完整月不足 4 个，判断不了稳定性'},
    econ: goodEcon,
  });
  assert.equal(noTrend.ready, true);
  assert.match(noTrend.caution, /走势待核/);
});

test('没到试水线的品，动作不能写"上新"', async () => {
  const {opsFields} = await import('../programs/select/flow.mjs');
  const row = {id: 'B1', price: 20, salesMonthly: 100, trial: {ready: false, reason: '广告打不正（余量 -6.6pt）'}};
  const f = opsFields(row, null, {today: '2026-11-30', settings: {qty: 150}});
  assert.equal(f.action.kind, 'watch');
  assert.match(f.action.reason, /没进试水.*打不正/);
});

test('待核的品，动作不能写"上新"：一页结论的"上新 N 个"只能数可做的', async () => {
  // 2026-12-03 夜真跑：可做 3、待核 14，一页结论却写"上新 12 个"，里面还有白牌退路倒贴的品
  const {opsFields} = await import('../programs/select/flow.mjs');
  const base = {id: 'B2', price: 20, salesMonthly: 100};
  const opts = {today: '2026-12-03', settings: {qty: 150}};
  const doable = opsFields({...base, verdict: '可做'}, null, opts);
  const borderline = opsFields({...base, verdict: '擦线'}, null, opts);
  const pending = opsFields({...base, verdict: '待核', pending: ['重量没采到，判不了轻小件/重大件']}, null, opts);
  const legacy = opsFields({...base}, null, opts);
  assert.equal(doable.action.kind, 'new');
  assert.equal(borderline.action.kind, 'new');
  assert.equal(pending.action.kind, 'watch');
  assert.match(pending.action.reason, /待核.*重量没采到/);
  assert.equal(legacy.action.kind, 'new', '没写判定的行照旧（老调用方）');
  // 1 个可做 + 3 个待核 → 上新 1、观察 3（以前写上新 4）
  const ops = summarizeOps([
    {action: doable.action},
    {action: pending.action},
    {action: pending.action},
    {action: pending.action},
  ]);
  assert.equal(ops.newCount, 1);
  assert.equal(ops.watchCount, 3);
});

test('走势解析抛错只影响这个品，不许让整轮崩（Temu 奇数长度数组踩过）', async () => {
  const a = fakeAdapter({markets: standard()});
  a.getTrend = async () => {
    throw new Error('temu_product_trend.review_count_trend 数组长度为奇数（15），无法成对解析');
  };
  const r = await runFlow(outDir(), {now: NOW, useLocal: false, settings: settings({deep: 2}), adapter: a});
  assert.ok(r.summary.markets > 0, '一个格式异常不该把整轮做废');
  const withNote = (r.candidates ?? []).filter((c) => /走势取数失败/.test(String(c.trend?.note ?? '')));
  assert.ok(withNote.length > 0, '取不到的走势要如实记在品上，不是静默丢掉');
});

test('自动垂类 + 没有类目树的平台：种子路径不许让整轮崩（TikTok/Temu/Walmart 都会走到）', async () => {
  // 2026-12-01 实测崩过：seed 路径往 cats.list 塞的是裸 rec，后面按 {rec, score} 拆包 → rec undefined
  const a = fakeAdapter({markets: standard()});
  assert.equal(typeof a.topCategories, 'undefined', '这个平台没有类目树');
  const r = await runFlow(outDir(), {
    now: NOW,
    useLocal: false,
    settings: settings({vertical: 'auto', spread: true}),
    adapter: a,
  });
  assert.ok(r.summary.markets > 0, '一个类目都没进去 = 崩了或全被过滤掉');
});

test('单品事实：没有履约费占比的平台也要为重量查详情（沃尔玛的重量在 listing 内容里）', async () => {
  const a = fakeAdapter({markets: standard(), caps: {productFacts: true}});
  assert.equal(a.caps.fulfillmentShare, false, '这个平台没有履约费占比判据');
  await runFlow(outDir(), {now: NOW, useLocal: false, settings: settings(), adapter: a});
  assert.ok(
    a.calls.some((c) => c[0] === 'getDetail'),
    '没查单品详情 = 拿不到重量 = 到岸成本与毛利永远算不出',
  );
});

test('单品事实：接口根本没有重量的平台，不许白花调用去查详情', async () => {
  const a = fakeAdapter({markets: standard(), caps: {productFacts: false}});
  await runFlow(outDir(), {now: NOW, useLocal: false, settings: settings(), adapter: a});
  assert.ok(!a.calls.some((c) => c[0] === 'getDetail'), 'productFacts=false 还去查详情 = 每个候选白烧一次调用');
});

test('试水线：-1.3pt 属"勉强"可以试但要盯 ACOS，-6.6pt 才是打不正', async () => {
  const {trialReadiness} = await import('../programs/select/flow.mjs');
  const up = {growthPct: 15, priorAvg: 400};
  const near = trialReadiness({trend: up, econ: {status: 'ok', landedCost: 10, marginPct: 40, gapPt: -1.3}});
  assert.equal(near.ready, true);
  assert.match(near.caution, /勉强/);
  const bad = trialReadiness({trend: up, econ: {status: 'ok', landedCost: 10, marginPct: 40, gapPt: -6.6}});
  assert.equal(bad.ready, false);
  assert.match(bad.reason, /打不正/);
});

test('深挖前补重量：缺重量的品要补 1 次详情，否则到岸成本永远算不出', async () => {
  const a = fakeAdapter({markets: standard(), caps: {productFacts: true}});
  // 让"逐品详情"这条路关掉（只靠深挖前补取），确认补取真的发生
  const r = await runFlow(outDir(), {
    now: NOW,
    useLocal: false,
    settings: settings({deep: 2, detailLookup: 0}),
    adapter: a,
  });
  const withWeight = (r.candidates ?? []).filter((c) => Number.isFinite(c.weightKg));
  assert.ok(withWeight.length > 0, '深挖品没有重量 = 到岸成本算不出 = 分档永远空');
  assert.ok(a.calls.filter((c) => c[0] === 'getDetail').length > 0, '重量只能从详情里来，没调用就是没补');
});

test('方向性排除：季节性/抛货词按类目名挡掉，并写清是按什么挡的', async () => {
  const {excludeCategory} = await import('../programs/select/rules.mjs');
  const words = ['christmas', 'bedding', 'comforter'];
  const hit = excludeCategory({name: 'Christmas Tree Skirts'}, words);
  assert.equal(hit.excluded, true);
  assert.ok(
    hit.reasons.some((r) => /按方向排除（christmas）/.test(r)),
    hit.reasons.join('；'),
  );
  const bulky = excludeCategory({name: 'Bedding Comforters & Sets'}, words);
  assert.ok(bulky.reasons.some((r) => /按方向排除/.test(r)));
  // 不传词就不该出现"按方向排除"的理由（内置黑名单是另一回事，不许混进来）
  assert.ok(!excludeCategory({name: 'Christmas Tree Skirts'}).reasons.some((r) => /按方向排除/.test(r)));
  assert.equal(excludeCategory({name: 'Kitchen Storage'}, words).excluded, false);
});

test('接线（2026-12-18 B级报价）：Select 中 similar-listing 报价标 similar-estimate，不冒充 same-offer；规则文案按 B 级写', async () => {
  const {readFile} = await import('node:fs/promises');
  const flow = await readFile(new URL('../programs/select/flow.mjs', import.meta.url), 'utf8');
  assert.match(flow, /row\.priceBasis === 'similar-listing'[\s\S]{0,240}row\.costBasis = 'similar-estimate'/);
  const batchDir = new URL('../analyzers/', import.meta.url);
  const {readdir} = await import('node:fs/promises');
  const batchParts = (await readdir(batchDir)).filter((f) => /^supply-batch\.part-\d+\.mjs$/.test(f));
  const batch = (
    await Promise.all(['supply-batch.mjs', ...batchParts].map((f) => readFile(new URL(f, batchDir), 'utf8')))
  ).join('\n');
  assert.match(batch, /priceBasis: res\?\.quote\?\.priceBasis \?\? null/);
  const rules = await readFile(new URL('../programs/select/rules.mjs', import.meta.url), 'utf8');
  assert.match(rules, /costBasis === 'similar-estimate'[\s\S]{0,260}B 级相似品挂牌价/);
});
