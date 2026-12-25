// select-flow.test.mjs — 选品流程（平台无关）用假适配器离线走通：零次 Sorftime 调用。
// 钉住的行为：模糊匹配的类目不进流程、一次回全部的畅销榜不轮换起页、
// 额度用完/单个类目出错不拖垮整轮、没出可做品的类目判据也进报告、台账让第二轮不重样。
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmp, NOW, P, market, fakeAdapter, settings, outDir, run, standard} from './_select-flow-helpers.mjs';

const {BudgetExceeded, startRun, stats} = await import('../platforms/core/budget.mjs');
const {finalCheckTargets, runFlow, summarizeOps} = await import('../programs/select/flow.mjs');
const {readLedger} = await import('../programs/select/selected-ledger.mjs');

test('整条流程离线走通：零次 Sorftime 调用，报告落盘，可做/不做逐条有原因', async () => {
  const adapter = fakeAdapter({markets: standard()});
  const r = await run(adapter);
  assert.equal(stats().calls, 0);
  const ids = r.picklist.map((x) => x.id);
  assert.deepEqual(ids.sort(), ['P1', 'P4'], 'P2 月销不够、P3 售价出带，都不进清单');
  const m1 = r.passed.find((x) => x.name === 'Desk Organizers');
  const p2 = m1.products.find((x) => x.id === 'P2');
  assert.equal(p2.verdict, '不做');
  assert.ok(p2.hard.some((x) => x.includes('月销 50 低于 100')));
  assert.equal(m1.products.find((x) => x.id === 'P3').hard[0], '售价 $80 不在 15–40');
  assert.ok(r.limitations.some((x) => x.includes('不给子类目名次')));
  assert.ok(r.limitations.some((x) => x.includes('没有接货源报价')));
  assert.equal(r.meta.salesPaging, 'paged');
  assert.ok(r.meta.labels.currency === '$');
});

test('报告落盘：JSON 与 Markdown 都在，Markdown 里不写死"隐赚榜/ASIN/FBA"，用适配器给的叫法', async () => {
  const dir = outDir();
  startRun({label: 'select-flow-test', maxCalls: 5});
  const adapter = fakeAdapter({markets: standard()});
  await runFlow(dir, {now: NOW, useLocal: false, settings: settings(), adapter});
  assert.ok(existsSync(join(dir, 'select.json')) && existsSync(join(dir, 'select.md')));
  const md = (await import('node:fs')).readFileSync(join(dir, 'select.md'), 'utf8');
  assert.ok(md.includes('假适配器：名次口径说明'));
  assert.ok(md.includes('Desk Organizers') && md.includes('P1'));
  assert.ok(!md.includes('undefined'), '不许出现 undefined');
});

test('模糊匹配：平台带出来、跟方向词不沾边的类目不进流程，但留在报告里', async () => {
  const r = await run(fakeAdapter({markets: standard()}));
  assert.deepEqual(
    r.loose.map((x) => x.name),
    ['Wrenches'],
  );
  assert.equal(r.meta.categories.loose, 1);
  assert.ok(!r.markets.some((x) => x.name === 'Wrenches'));
});

test('一次回全部的畅销榜（salesPaging=single）不参与起页轮换：固定读第 1 页、只读一次', async () => {
  const adapter = fakeAdapter({markets: standard(), pageSize: 100, salesPaging: 'single'});
  const r = await run(adapter, {salesPageStart: 3, salesPages: 3});
  assert.deepEqual(
    adapter.calls.filter((c) => c[0] === 'listBestSellers').map((c) => c[2]),
    [1, 1],
  );
  assert.equal(r.meta.salesPaging, 'single');
});

test('额度用完：停在已经拿到的部分，整轮照常出报告，记下"调用上限"', async () => {
  const adapter = fakeAdapter({
    markets: standard(),
  });
  adapter.listBestSellers = async ({nodeId, page}) => {
    adapter.calls.push(['listBestSellers', String(nodeId), page]);
    if (String(nodeId) === '2') throw new BudgetExceeded('上限');
    const m = standard().find((x) => x.id === nodeId);
    return {products: m.rows.map((p) => ({...p, subCategories: [{name: m.name, nodeId}]})), pageCount: 1};
  };
  const r = await run(adapter);
  const m2 = r.markets.find((x) => x.name === 'Shower Caddies');
  assert.equal(m2.stoppedBy, '调用上限');
  assert.ok(
    r.picklist.some((x) => x.id === 'P1'),
    '第一个类目已经判完的品照常进清单',
  );
});

test('类目数据取不到时降级继续，不整轮判"出错"（2026-12-01 改）', async () => {
  const adapter = fakeAdapter({
    markets: standard(),
    hooks: {
      getMarket: (rec) => {
        if (String(rec.id) === '1') throw new Error('boom');
        return standard().find((x) => x.id === rec.id)?.market ?? null;
      },
    },
  });
  const r = await run(adapter);
  assert.ok(!r.markets.some((x) => String(x.stoppedBy ?? '').startsWith('出错')), '单个类目缺数据不拖垮整轮');
  assert.deepEqual(
    r.picklist.map((x) => x.id),
    ['P1', 'P4'],
    '缺数据的类目降级后照常出品，其余类目不受影响',
  );
});

test('履约费：平台给了履约费，占售价超线只贴提醒、不判死（2026-12-04 用户定调）；平台不给（caps 关着）就不查单品', async () => {
  const off = fakeAdapter({markets: standard()});
  await run(off);
  assert.ok(!off.calls.some((c) => c[0] === 'getDetail'), 'caps.fulfillmentShare=false 时不查单品');
  const on = fakeAdapter({markets: standard(), caps: {fulfillmentShare: true}});
  const r = await run(on);
  assert.ok(on.calls.some((c) => c[0] === 'getDetail'));
  const p1 = r.passed.find((x) => x.name === 'Desk Organizers').products.find((x) => x.id === 'P1');
  assert.notEqual(p1.verdict, '不做', '履约费占比超线不再一票否决');
  assert.ok(!(p1.hard ?? []).some((x) => x.includes('履约费占售价')), JSON.stringify(p1.hard));
  assert.equal(p1.feeHeavy, true, '行上带"配送费偏贵"的标记');
  assert.ok(
    (p1.signal ?? []).some((x) => x.includes('履约费占售价 40%')),
    JSON.stringify(p1.signal),
  );
});

test('深挖（平台没有货源报价时）：走势、专利、对手信号照查，行动/停止/待核条件逐条有出处', async () => {
  const adapter = fakeAdapter({markets: standard(), caps: {patent: true, signals: true}});
  const r = await run(adapter, {deep: 2});
  assert.equal(r.finalists.length, 2);
  const f = r.finalists[0];
  assert.equal(typeof f.trend.growthPct, 'number');
  assert.ok(f.decision.check.some((x) => x.includes('专利检索有命中但法律状态核不了')));
  assert.ok(f.decision.check.some((x) => x.includes('只在自然位曝光')));
  assert.ok(f.decision.check.includes('专利未查') === false);
  assert.ok(r.limitations.some((x) => x.includes('利润是条件式模型估算')));
});

test('台账：第一轮选到的品，第二轮标"往轮已选"并排在没选过的后面；同一轮重跑不算新', async () => {
  const ledgerFile = join(tmp, 'ledger.jsonl');
  const first = fakeAdapter({markets: standard()});
  const r1 = await run(first, {ledgerFile});
  assert.equal(r1.summary.unseen, 2);
  assert.equal(readLedger(ledgerFile).entries.length, 2);
  const second = fakeAdapter({
    markets: [
      market('1', 'Desk Organizers', 'desk organizer', [P('P1'), P('P10')]),
      market('2', 'Shower Caddies', 'shower caddy', [P('P4')]),
    ],
  });
  const r2 = await run(second, {ledgerFile});
  assert.equal(r2.summary.unseen, 1);
  assert.equal(r2.picklist[0].id, 'P10', '没选过的排在前面');
  assert.equal(r2.picklist.find((x) => x.id === 'P1').seenBefore.times, 1);
  assert.equal(readLedger(ledgerFile).entries.length, 5, '第二轮 3 个品追加进台账');
});

test('单个方向词取类目失败：记进 failedDirections，别的方向词照常', async () => {
  const adapter = fakeAdapter({markets: standard()});
  const inner = adapter.findMarkets;
  adapter.findMarkets = async ({word}) => {
    if (word === 'shower caddy') throw new Error('网络抖动');
    return inner({word});
  };
  const r = await run(adapter);
  assert.deepEqual(r.failedDirections, [{direction: 'shower caddy', error: '网络抖动'}]);
  assert.deepEqual(
    r.picklist.map((x) => x.id),
    ['P1'],
  );
});

test('本地模型那行：启用了但没干活时不许吐出以"；"开头的残句', async () => {
  const {localeLine} = await import('../programs/select/report.mjs');

  // 启用 + 有实际调用
  const used = localeLine({
    used: true,
    reason: null,
    stats: {byTask: {tagging: {calls: 2}}, promptTokens: 100, evalTokens: 50},
  });
  assert.match(used, /tagging 2 次/);
  assert.match(used, /实测 150 tokens/);

  // 启用 + 一次没调（byTask 空）：2026-11-27 真跑吐过一行"[select] ；实测 0 tokens"
  const idle = localeLine({used: true, reason: null, stats: {byTask: {}, promptTokens: 0, evalTokens: 0}});
  assert.doesNotMatch(idle, /^[；，]/, '不许以标点开头');
  assert.match(idle, /没有需要它加工的内容/);
  assert.match(idle, /0 tokens/);

  // 没启用：说清原因
  const off = localeLine({used: false, reason: '加了 --no-local', stats: {byTask: {}}});
  assert.match(off, /没有用上本地模型/);
  assert.match(off, /--no-local/);

  // byTask 整个缺失也不许崩、不许出残句
  const broken = localeLine({used: true, reason: null, stats: {}});
  assert.doesNotMatch(broken, /^[；，]/);
});

// ───────────────────────── 运营循环接线（2026-11-30） ─────────────────────────

const ledgerFile = (name) => join(tmp, `${name}-${Date.now()}-${Math.random().toString(16).slice(2)}.jsonl`);

test('summary.ops：动作计数 + 取所有品里最早的有效期；没有有效期写 null', () => {
  const ops = summarizeOps([
    {action: {kind: 'new'}, validUntil: '2027-03-01'},
    {action: {kind: 'watch'}, validUntil: null},
    {action: {kind: 'cut'}, validUntil: '2027-02-01'},
    {action: {kind: 'hold'}},
  ]);
  assert.deepEqual(ops, {newCount: 1, scaleCount: 0, cutCount: 1, watchCount: 1, validUntil: '2027-02-01'});
  assert.deepEqual(summarizeOps([]), {newCount: 0, scaleCount: 0, cutCount: 0, watchCount: 0, validUntil: null});
});

test('入围复检按层触发：测试层与没判层的跳过，secondary/core 才做，finalChecks 仍是总上限', () => {
  const list = [
    {id: 'a', layer: 'test'},
    {id: 'b', layer: 'secondary'},
    {id: 'c', layer: 'core'},
    {id: 'd', layer: null},
    {id: 'e', layer: 'core'},
  ];
  assert.deepEqual(
    finalCheckTargets(list, {finalChecks: 10}).map((x) => x.id),
    ['b', 'c', 'e'],
  );
  assert.deepEqual(
    finalCheckTargets(list, {finalChecks: 2}).map((x) => x.id),
    ['b', 'c'],
    '总上限照旧生效',
  );
  assert.deepEqual(finalCheckTargets(list, {finalChecks: 0}), [], '没开复检就一个都不查');
});

test('清单行与候选行接上 stage/layer/action/exitRules/capital/validUntil，summary.ops 汇总', async () => {
  const adapter = fakeAdapter({markets: standard(), caps: {patent: true, signals: true}});
  const r = await run(adapter, {deep: 2});
  assert.equal(r.picklist.length, 2);
  for (const pick of r.picklist) {
    for (const key of ['stage', 'layer', 'action', 'exitRules', 'validUntil', 'capital', 'seenBefore']) {
      assert.ok(key in pick, `清单行缺 ${key}`);
    }
    assert.equal(pick.stage, 'candidate', '台账里没有这个品 → 候选');
    // 2026-11-30 改：没有货源报价就算不出到岸成本，进不了试水线，动作是"观察"不是"上新"——
    // 不能一边推荐一边说别碰。
    assert.equal(pick.action.kind, 'watch');
    assert.match(pick.action.reason, /没进试水.*成本/);
    assert.match(pick.validUntil, /^\d{4}-\d{2}-\d{2}$/, '有效期 = 跑批日 + 规则保质期');
    assert.ok(pick.capital && typeof pick.capital === 'object', 'capital 是 capital-cycle 的完整结果');
    assert.equal(pick.capital.cashRequiredUsd, null, '没算到岸成本 → 首单占用算不出，不补 0');
    assert.equal(pick.seenBefore, null, '本轮没有台账 → 没被选过，写 null 不写 0');
  }
  // 深挖候选行同一组字段名（报告按 id 合并两张表的字段）
  for (const c of r.candidates) {
    for (const key of ['stage', 'layer', 'action', 'exitRules', 'validUntil', 'capital', 'seenBefore']) {
      assert.ok(key in c, `候选行缺 ${key}`);
    }
    assert.equal(c.stage, 'candidate');
  }
  const ops = r.summary.ops;
  assert.deepEqual(Object.keys(ops).sort(), ['cutCount', 'newCount', 'scaleCount', 'validUntil', 'watchCount'].sort());
  assert.equal(ops.newCount, 0, '这批没有算得出成本的品 → 一个都不上新');
  assert.equal(ops.cutCount, 0);
  assert.equal(ops.watchCount, r.picklist.length, '全部是"观察：没进试水"');
  assert.equal(
    ops.validUntil,
    r.picklist
      .map((x) => x.validUntil)
      .filter(Boolean)
      .sort()[0],
    'summary.ops.validUntil 取所有品里最早的',
  );
});

test('台账追加行：老字段全留，另写 stage/layer/action + 资金摘要（不存整份 econ）', async () => {
  const file = ledgerFile('ops-ledger');
  const adapter = fakeAdapter({markets: standard(), caps: {patent: true, signals: true}});
  await run(adapter, {deep: 2, ledgerFile: file});
  const {entries} = readLedger(file);
  assert.equal(entries.length, 2);
  for (const e of entries) {
    for (const key of ['day', 'runId', 'seed', 'id', 'platform', 'title', 'market', 'nodeId', 'verdict']) {
      assert.ok(key in e, `老字段 ${key} 不许丢`);
    }
    for (const key of [
      'stage',
      'layer',
      'action',
      'price',
      'unitCost',
      'qty',
      'itemsPerPackage',
      'packages',
      'capital',
    ]) {
      assert.ok(key in e, `台账缺新字段 ${key}`);
    }
    assert.equal(e.stage, 'candidate');
    assert.ok(e.action && typeof e.action.kind === 'string', 'action.kind 要写');
    assert.equal(e.qty, 150);
    assert.equal(e.unitCost, null, '没深挖算账 → 成本 null，不补 0');
    assert.ok(e.capital && typeof e.capital === 'object');
    assert.equal(e.capital.cashRequiredUsd, null);
  }
});
